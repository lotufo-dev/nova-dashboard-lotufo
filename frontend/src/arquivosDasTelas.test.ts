// @vitest-environment node
import { describe, expect, it } from "vitest";
import { arquivosDasTelas } from "../vite.config";

// A lista de arquivos de cada tela que a construcao escreve no index.html, para a folga do navegador (sobDemanda.ts, `guardarNaFolga`).

const chunk = (fileName: string, tamanho: number, imports: string[] = [], css: string[] = [], tela?: string) =>
  [fileName, { type: "chunk", fileName, name: tela ?? fileName, isDynamicEntry: !!tela, code: "x".repeat(tamanho), imports, viteMetadata: { importedCss: new Set(css) } }];
const folha = (fileName: string, tamanho: number) => [fileName, { type: "asset", fileName, source: "x".repeat(tamanho) }];

describe("os arquivos de cada tela no index.html", () => {
  it("o da tela, o que ela divide com outras e as folhas, do maior para o menor; o da entrada fica de fora", () => {
    const bundle = Object.fromEntries([
      chunk("assets/index-1.js", 900, ["assets/base-1.js"]), chunk("assets/base-1.js", 800),
      chunk("assets/Obra-1.js", 300, ["assets/index-1.js", "assets/base-1.js", "assets/comum-1.js"], ["assets/Obra-1.css"], "ObraPagina"),
      chunk("assets/comum-1.js", 20, ["assets/base-1.js"], ["assets/comum-1.css"]), chunk("assets/Conta-1.js", 10, ["assets/base-1.js"], [], "MinhaConta"),
      folha("assets/Obra-1.css", 50), folha("assets/comum-1.css", 5),
    ]);
    const html = '<head><script src="/assets/index-1.js"></script><link href="/assets/base-1.js"></head><body>\n</body>';
    const escrito = (arquivosDasTelas.transformIndexHtml as { handler: (html: string, ctx: unknown) => string }).handler(html, { bundle });
    expect(JSON.parse(/id="arquivos-das-telas">(.*)<\/script>\n {2}<\/body>/.exec(escrito)![1])).toEqual({
      ObraPagina: ["/assets/Obra-1.js", "/assets/Obra-1.css", "/assets/comum-1.js", "/assets/comum-1.css"], MinhaConta: ["/assets/Conta-1.js"],
    });
  });
});

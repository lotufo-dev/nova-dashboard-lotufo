// @vitest-environment node
import { describe, expect, it } from "vitest";
import { folhaSemSegurar } from "../vite.config";

// A folha de estilo da entrada baixa sem segurar a primeira pintura (vite.config.ts), e sem sair do lugar no <head>.

const aplicar = (html: string) => (folhaSemSegurar.transformIndexHtml as { handler: (html: string) => string }).handler(html);
const DEPOIS = '<link rel="stylesheet" crossorigin href="/assets/outra.css">';
const PAGINA = `<head><script type="module" src="/assets/index.js"></script>\n    <link rel="stylesheet" crossorigin href="/assets/index-Abc.css">\n    ${DEPOIS}</head>`;

describe("a folha de estilo da entrada", () => {
  it("é pedida com pressa e só passa a valer quando chega (ou falha), no mesmo lugar da ordem", () => {
    const html = aplicar(PAGINA);
    const folha = '<link rel="stylesheet" crossorigin href="/assets/index-Abc.css" data-entrada media="print" onload="this.media=\'all\'" onerror="this.media=\'all\'">';
    expect(html).toContain('<link rel="preload" as="style" crossorigin href="/assets/index-Abc.css">');
    expect(html.indexOf(folha)).toBeGreaterThan(html.indexOf("/assets/index.js"));
    expect(html.indexOf(folha)).toBeLessThan(html.indexOf(DEPOIS));
    expect(html.match(/rel="stylesheet"/g)).toHaveLength(2);
  });

  it("página sem a folha para a construção, em vez de sair com a janela branca", () => {
    expect(() => aplicar("<head></head>")).toThrow("folha de estilo da entrada");
  });
});

/// <reference types="node" />
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A producao roda no Windows, onde o nome do arquivo nao diferencia maiuscula de minuscula: `licitacoes.ts` ao lado de
// `Licitacoes.tsx` quebrou o build do deploy de 04/12/2026, e a CI, no Linux, nao viu. O import sem extensao
// ("./nome") resolve .ts e .tsx; dois modulos so' podem diferir em mais que a caixa das letras.
describe("nomes de arquivo", () => {
  it("nenhum par de módulos em src difere só por maiúscula e minúscula", () => {
    const vistos = new Map<string, string>();
    const repetidos: string[] = [];
    for (const nome of readdirSync(join(process.cwd(), "src"))) {
      const m = /^(.*)\.(ts|tsx)$/.exec(nome);
      if (!m) continue;
      const chave = m[1].toLowerCase();
      const outro = vistos.get(chave);
      if (outro && outro !== m[1]) repetidos.push(`${outro} e ${m[1]}`);
      vistos.set(chave, m[1]);
    }
    expect(repetidos).toEqual([]);
  });
});

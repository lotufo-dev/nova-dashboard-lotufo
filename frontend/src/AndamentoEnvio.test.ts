import { describe, expect, it } from "vitest";
import { fraseDoAndamento, type Andamento } from "./AndamentoEnvio";

const a = (extra: Partial<Andamento>): Andamento =>
  ({ fase: "anexos", anexo: 1, anexos: 1, nome: null, enviados: 0, total: 0, segundos: 0, ...extra });

describe("issue #1018: a frase do andamento do envio", () => {
  it("diz o passo: preparando, o anexo que sobe, o envio e o registro", () => {
    expect(fraseDoAndamento(null)).toBe("Preparando os anexos…");
    expect(fraseDoAndamento(a({ fase: "lendo" }))).toBe("Preparando os anexos…");
    expect(fraseDoAndamento(a({ anexo: 5, anexos: 7, nome: "assinados.zip" }))).toBe("Subindo anexo 5 de 7: assinados.zip");
    expect(fraseDoAndamento(a({ fase: "enviando" }))).toBe("Enviando o e-mail…");
    expect(fraseDoAndamento(a({ fase: "registrando" }))).toBe("E-mail enviado. Registrando o envio…");
  });
});

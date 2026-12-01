import { describe, expect, it } from "vitest";
import { contratanteDe } from "./filaMedicoes";

describe("filaMedicoes (#805)", () => {
  it("o contratante com a superintendência ao lado; sem ela, só a sigla", () => {
    expect(contratanteDe({ contratante: "SINFRA", orgao_sub: "SUEF II" })).toBe("SINFRA · SUEF II");
    expect(contratanteDe({ contratante: "MTPAR", orgao_sub: null })).toBe("MTPAR");
    expect(contratanteDe({ contratante: null, orgao_sub: null })).toBe("");
  });
});

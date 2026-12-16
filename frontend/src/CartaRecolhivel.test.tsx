import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CartaRecolhivel } from "./Checklist";

// Issue #1082, item 6: o "# 1. HISTÓRICO" no texto da carta e' a marca do titulo de secao (carta.py); a ajuda diz isso.
afterEach(cleanup);

describe("Texto da carta", () => {
  it("com título de seção, explica o #", () => {
    render(<CartaRecolhivel id="c" linhas={4} valor={"Abertura.\n\n# 1. HISTÓRICO\n\nTexto."} desabilitado={false} aoMudar={() => {}} montada={false} />);
    expect(screen.getByText(/A linha que começa com # sai na carta como título de seção/)).toBeTruthy();
    expect(document.getElementById("c")?.getAttribute("aria-describedby")).toBe("c-ajuda");
  });

  it("sem título, sem a ajuda", () => {
    render(<CartaRecolhivel id="c" linhas={4} valor="Texto sem seção. Item #3." desabilitado={false} aoMudar={() => {}} montada={false} />);
    expect(screen.queryByText(/A linha que começa com #/)).toBeNull();
  });
});

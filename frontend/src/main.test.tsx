import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// O primeiro instante da pagina (main.tsx): o adiantamento e' so' pressa, e a falha dele nao pode segurar a tela.
vi.mock("./App.tsx", () => ({ default: () => <p>a tela</p> }));
vi.mock("./adiantar.ts", () => ({ adiantar: () => { throw new Error("falha do adiantamento"); } }));

afterEach(() => { document.body.innerHTML = ""; });

describe("o primeiro instante", () => {
  it("adianta já na abertura; se isso falhar, a tela abre do mesmo jeito", async () => {
    document.body.innerHTML = '<div id="root"><div class="abertura"></div></div>';
    await expect(import("./main")).rejects.toThrow("falha do adiantamento");
    expect(await screen.findByText("a tela")).toBeTruthy();
    expect(document.querySelector(".abertura")).toBeNull();
  });
});

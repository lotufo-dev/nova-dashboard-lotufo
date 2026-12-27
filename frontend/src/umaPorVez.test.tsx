import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ESPERA_ENTRE_REMOCOES, useUmaPorVez } from "./umaPorVez";

afterEach(() => { vi.restoreAllMocks(); });

function Lista() {
  const [itens, setItens] = useState(["a", "b", "c"]);
  const umaPorVez = useUmaPorVez();
  return <>{itens.map(i => <button key={i} type="button" onClick={() => umaPorVez(() => setItens(l => l.filter(x => x !== i)))}>{i}</button>)}</>;
}

it("o segundo clique, que cai na linha de baixo, não a remove; depois da espera, remove", () => {
  let agora = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => agora);
  render(<Lista />);
  const primeiro = () => screen.getAllByRole("button")[0];
  const lista = () => screen.queryAllByRole("button").map(b => b.textContent).join("");
  fireEvent.click(primeiro());
  for (const espera of [200, ESPERA_ENTRE_REMOCOES - 1]) {        // a espera conta do ultimo clique
    agora += espera;
    fireEvent.click(primeiro());
    expect(lista()).toBe("bc");
  }
  agora += ESPERA_ENTRE_REMOCOES;
  fireEvent.click(primeiro());
  expect(lista()).toBe("c");
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ESPERA_ENTRE_REMOCOES, useUmaPorVez } from "./umaPorVez";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Lista() {
  const [itens, setItens] = useState(["a", "b", "c"]);
  const umaPorVez = useUmaPorVez();
  return <>{itens.map(i => <button key={i} type="button" onClick={() => umaPorVez(() => setItens(l => l.filter(x => x !== i)))}>{i}</button>)}</>;
}

let agora = 1000;
const primeiro = () => screen.getAllByRole("button")[0];
const lista = () => screen.queryAllByRole("button").map(b => b.textContent).join("");
/** Clica no X que está no alto, `depois` ms depois do clique anterior. */
const clicar = (depois = 0) => { agora += depois; fireEvent.click(primeiro()); };
beforeEach(() => { agora = 1000; vi.spyOn(performance, "now").mockImplementation(() => agora); });

it("o segundo clique, que cai na linha de baixo, não a remove; depois da espera, remove", () => {
  render(<Lista />);
  clicar();
  clicar(200);
  expect(lista()).toBe("bc");
  clicar(ESPERA_ENTRE_REMOCOES - 201);        // 599 ms depois da remoção
  expect(lista()).toBe("bc");
  clicar(1);
  expect(lista()).toBe("c");
});

it("a espera conta da última remoção, e não do último clique: quem limpa vários em seguida não para no primeiro", () => {
  render(<Lista />);
  clicar();
  for (let i = 0; i < 4; i++) clicar(500);      // um clique a cada meio segundo, no mesmo lugar
  expect(lista()).toBe("");
});

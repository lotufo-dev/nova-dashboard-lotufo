import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import EspelhoEntradas, { arrumarEntradas, centavosDoTexto, pontoDoRotulo } from "./EspelhoEntradas";
import type { Entrada } from "./Espelho";

afterEach(cleanup);

// como a regra dos Terminais BRT: tres terminais, projeto e reajuste digitados por terminal
const TERMINAIS = ["Terminal A", "Terminal B", "Terminal C"];
const BRT: Entrada[] = [
  ...TERMINAIS.map((t, i) => ({ chave: `projeto-${i}`, rotulo: `Valor do projeto (${t})`, natureza: "projeto" })),
  ...TERMINAIS.map((t, i) => ({ chave: `reajuste-${i}`, rotulo: `Valor do reajuste do projeto (${t})`, natureza: "reajuste" })),
];
const SIMPLES: Entrada[] = [
  { chave: "medicao", rotulo: "Valor da medição", natureza: "medicao" },
  { chave: "reajuste", rotulo: "Valor do reajuste", natureza: "reajuste" }];

function Montado({ entradas, tipo }: { entradas: Entrada[]; tipo?: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  return <EspelhoEntradas entradas={entradas} tipoMedicao={tipo} valores={v} aoMudar={(c, x) => setV(a => ({ ...a, [c]: x }))} />;
}

describe("valores do Gerar espelho (#1084)", () => {
  it("lê o local no fim do rótulo", () => {
    expect(pontoDoRotulo("Valor do projeto (Terminal do CPA)")).toBe("Terminal do CPA");
    expect(pontoDoRotulo("Valor da medição")).toBeNull();
    expect(centavosDoTexto("1.234,56")).toBe(123456);
    expect(centavosDoTexto("-10,01")).toBe(-1001);
    expect(centavosDoTexto("")).toBe(0);
  });

  it("separa medição e reajuste, cada um com título", () => {
    render(<Montado entradas={SIMPLES} />);
    const med = screen.getByRole("region", { name: "Medição de execução" });
    const reaj = screen.getByRole("region", { name: "Reajuste" });
    expect(within(med).getByLabelText("Valor da medição")).toBeTruthy();
    expect(within(med).queryByLabelText("Valor do reajuste")).toBeNull();
    expect(within(reaj).getByLabelText("Valor do reajuste")).toBeTruthy();
  });

  it("com vários locais, uma linha por local, colunas Medição de projeto e Reajuste, e o total embaixo", () => {
    render(<Montado entradas={BRT} />);
    const tabela = screen.getByRole("table");
    const cab = within(tabela).getAllByRole("columnheader").map(c => c.textContent);
    expect(cab).toEqual(["Local", "Medição de projeto", "Reajuste"]);
    const linhas = within(tabela).getAllByRole("row").slice(1);
    expect(linhas.map(l => within(l).getByRole("rowheader").textContent)).toEqual([...TERMINAIS, "Total"]);
    fireEvent.change(screen.getByLabelText("Valor do projeto (Terminal A)"), { target: { value: "100,00" } });
    fireEvent.change(screen.getByLabelText("Valor do projeto (Terminal C)"), { target: { value: "1.000,50" } });
    fireEvent.change(screen.getByLabelText("Valor do reajuste do projeto (Terminal B)"), { target: { value: "-10,01" } });
    expect(screen.getByLabelText("Total Medição de projeto").textContent).toMatch(/1\.100,50/);
    expect(screen.getByLabelText("Total Reajuste").textContent).toMatch(/^−R\$\s10,01$/);
  });

  it("a medição que é só reajuste mostra só o reajuste", () => {
    render(<Montado entradas={BRT} tipo="reajuste" />);
    expect(screen.queryByLabelText(/Valor do projeto/)).toBeNull();
    expect(within(screen.getByRole("table")).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Local", "Reajuste"]);
    cleanup();
    render(<Montado entradas={SIMPLES} tipo="reajuste" />);
    expect(screen.queryByLabelText("Valor da medição")).toBeNull();
    expect(screen.getByLabelText("Valor do reajuste")).toBeTruthy();
  });

  it("na medição de reajuste, o grupo da medição que já tem valor (Gerar novamente) continua à vista", () => {
    const l = arrumarEntradas(SIMPLES, "reajuste", { medicao: "50.000,00", reajuste: "" });
    expect(l.grupos.map(g => g.natureza)).toEqual(["medicao", "reajuste"]);
    expect(arrumarEntradas(SIMPLES, "reajuste", { medicao: "" }).grupos.map(g => g.natureza)).toEqual(["reajuste"]);
  });

  it("natureza desconhecida ganha grupo próprio, nenhum campo some", () => {
    const l = arrumarEntradas([...SIMPLES, { chave: "x", rotulo: "Outro valor", natureza: "outra" }]);
    expect(l.grupos.flatMap(g => g.entradas.map(e => e.chave))).toEqual(["medicao", "reajuste", "x"]);
  });

  it("parêntese que não é local (cheio do consórcio) fica nos grupos", () => {
    const l = arrumarEntradas([
      { chave: "a", rotulo: "Valor da medição (cheio do consórcio)", natureza: "medicao" },
      { chave: "b", rotulo: "Valor do reajuste (cheio do consórcio)", natureza: "reajuste" }]);
    expect(l.tipo).toBe("grupos");
    // medicao com dois locais e reajuste total: nao fecham uma tabela
    expect(arrumarEntradas([
      { chave: "a", rotulo: "Valor da medição (Cáceres)", natureza: "medicao" },
      { chave: "b", rotulo: "Valor da medição (Porto)", natureza: "medicao" },
      { chave: "c", rotulo: "Valor do reajuste (total)", natureza: "reajuste" }]).tipo).toBe("grupos");
  });
});

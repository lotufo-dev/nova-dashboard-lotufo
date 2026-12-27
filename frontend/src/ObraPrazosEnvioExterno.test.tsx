import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cabecalho } from "./obraDados";
import { JanelaEnvioExterno } from "./JanelaEnvioExterno";
import ObraPrazos, { JanelaCartaExterna, JanelaRespostaProrrogacao, type PleitoObra } from "./ObraPrazos";

// Issue #1082, item 1: a carta de prazo protocolada antes de existir na dashboard entra com a data real e a
// justificativa. O servidor e' simulado; o dado, inventado.

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// criado em 10/12 as 13h UTC (10/12 local); hoje e' 16/12
const PLEITO = { id: 5, rotulo: "Pedido de prorrogação", numero_oficio: "CT-001-EX-2026", criado_em: "2026-12-10 13:00:00" } as PleitoObra;

function abrir() {
  const aoGravar = vi.fn();
  render(<JanelaEnvioExterno p={PLEITO} hoje="2026-12-16" aoFechar={() => {}} aoGravar={aoGravar} />);
  fireEvent.click(screen.getByLabelText("SIGA/SEI"));
  return aoGravar;
}
const data = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
const botao = () => screen.getByRole("button", { name: "Registrar envio" });

afterEach(() => { cleanup(); apiForm.mockReset(); api.mockReset(); });

describe("Registrar envio externo da carta", () => {
  it("data no dia da criação ou depois: sem justificativa", () => {
    abrir();
    fireEvent.change(data(), { target: { value: "2026-12-10" } });
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    expect(botao().hasAttribute("disabled")).toBe(false);
  });

  it("ano digitado com dois números (vira 0026): pede o ano, não a justificativa, e não registra", () => {
    abrir();
    fireEvent.change(data(), { target: { value: "0026-12-10" } });
    expect(screen.getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    fireEvent.click(botao());                    // ligado: o clique leva à data
    expect(document.activeElement).toBe(data());
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("data anterior à criação: pede a justificativa e a envia junto", async () => {
    apiForm.mockResolvedValue({});
    const aoGravar = abrir();
    fireEvent.change(data(), { target: { value: "2026-11-03" } });
    expect(screen.getByText(/anterior à criação do ofício na dashboard \(10\/12\/2026\)/)).toBeTruthy();
    fireEvent.click(botao());                    // ligado: o clique diz o que falta, no campo
    expect(screen.getByText("Escreva a justificativa, com pelo menos 10 caracteres.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Justificativa/));
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Justificativa/), { target: { value: "Protocolada no SIGA antes da dashboard" } });
    expect(botao().hasAttribute("disabled")).toBe(false);
    fireEvent.click(botao());
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    const f = apiForm.mock.calls[0][1] as FormData;
    expect([f.get("data"), f.get("meio"), f.get("justificativa")]).toEqual(["2026-11-03", "siga_sei", "Protocolada no SIGA antes da dashboard"]);
  });
});

// Issue #1082, item 2: o processo de aditivo que so' esta' no SIGA aparece em Pedidos e cartas, com o caminho para
// registrar a carta.
const CAB = { id: 7, obra: "001/2026 · Obra de Exemplo", execucao_fim: "2026-11-30", dias_execucao: -16, vigencia_fim: "2027-06-30",
  dias_vigencia: 196, status: "ativo" } as Cabecalho;
const SITUACAO = { execucao_fim: "2026-11-30", dias_execucao: -16, vigencia_fim: "2027-06-30", dias_vigencia: 196, vigencia_automatica: false,
  folga: { exigida: null, real: null, quebrada: false }, paralisacao: null, pedido: null, endosso: null, encerramento: null, instrumentos: [] };

describe("Pedidos e cartas com processo só no SIGA", () => {
  it("lista o processo com o código e o selo \"só no SIGA\"", async () => {
    api.mockImplementation(async (url: string) => {
      if (url === "/api/contratos/7/prazos") return { situacao: SITUACAO, historico: "", pleitos: [],
        siga_sem_carta: [{ id: 3, codigo: "Abc123Prazo", numero: null, nome: "Obra de Exemplo · Aditivo de prazo", link: null }] };
      throw new Error(`sem dado: ${url}`);
    });
    render(<ObraPrazos c={CAB} ficha={null} contratoId={7} podeEditar versao={0} aoMudar={() => {}} hoje="2026-12-16" ir={() => {}} />);
    const item = (await screen.findByText("Obra de Exemplo · Aditivo de prazo")).closest("li")!;
    expect(item.textContent).toContain("Abc123Prazo");
    expect(item.textContent).toContain("com este código no nº do protocolo");
    expect(item.textContent).toContain("só no SIGA");
    expect(screen.queryByText("Nenhum pedido nem carta.")).toBeNull();
  });
});

// Issue #1082, item 7: a carta que nao e' pedido de prazo nem conclusao entra so' registrada.
describe("Registrar carta enviada", () => {
  it("pede o tipo e o meio; Outra carta pede o assunto; envia o que foi preenchido", async () => {
    apiForm.mockResolvedValue({ id: 1, rotulo: "Outra carta", numero_oficio: "CT-438-LT-2026", enviado_em: "2026-11-24", oficio_repetido: ["pleito de prazo 3 (Obra)"] });
    const aoGravar = vi.fn();
    render(<JanelaCartaExterna contratoId={7} hoje="2026-12-16" aoFechar={() => {}} aoGravar={aoGravar} />);
    const registrar = () => screen.getByRole("button", { name: "Registrar carta" });
    // o botao fica ligado: o clique leva ao campo que falta, que pode estar fora da vista, e a frase aparece nele
    expect(registrar().hasAttribute("disabled")).toBe(false);
    fireEvent.click(registrar());
    expect(screen.getByText("Escolha o que é a carta.")).toBeTruthy();
    expect(screen.getByText("Escolha por onde a carta foi enviada.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Pedido de reequilíbrio"));
    fireEvent.click(screen.getByLabelText("Outra carta"));
    expect(screen.queryByText("Escolha o que é a carta.")).toBeNull();
    fireEvent.click(registrar());
    expect(screen.getByText("Escreva o assunto da carta.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/^Assunto/));
    fireEvent.click(screen.getByLabelText("SIGA/SEI"));
    expect(screen.queryByText("Escolha por onde a carta foi enviada.")).toBeNull();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Assunto/), { target: { value: "Pedido de vistoria parcial" } });
    fireEvent.change(screen.getByLabelText(/Nº do ofício/), { target: { value: "438" } });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: "2026-11-24" } });
    fireEvent.click(registrar());
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    const [url, f] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/contratos/7/cartas-externas");
    expect([f.get("tipo"), f.get("meio"), f.get("data"), f.get("numero_oficio"), f.get("assunto")])
      .toEqual(["outro", "siga_sei", "2026-11-24", "438", "Pedido de vistoria parcial"]);
    // o numero repetido espera ser lido: o alerta nao some sozinho
    expect(aoGravar.mock.calls[0][0]).toEqual({ titulo: "Carta registrada, com nº de ofício repetido.", tom: "alerta", permanente: true,
      texto: "Outra carta CT-438-LT-2026, enviada em 24/11/2026. O nº também está em: pleito de prazo 3 (Obra)." });
  });
});

describe("Ano de dois números na carta enviada e na resposta do órgão", () => {
  it.each([
    ["Registrar carta", () => {
      render(<JanelaCartaExterna contratoId={7} hoje="2026-12-16" aoFechar={() => {}} aoGravar={() => {}} />);
      fireEvent.click(screen.getByLabelText("Pedido de reequilíbrio"));
      fireEvent.click(screen.getByLabelText("SIGA/SEI"));
    }],
    ["Registrar resposta", () => {
      render(<JanelaRespostaProrrogacao p={PLEITO} hoje="2026-12-16" aoFechar={() => {}} aoGravar={() => {}} />);
      fireEvent.change(screen.getByLabelText("Resposta"), { target: { value: "deferido" } });
    }],
  ])("%s: a frase aparece na hora, o clique leva à data e nada vai ao servidor", (nome, abrirEPreencher) => {
    abrirEPreencher();
    fireEvent.change(data(), { target: { value: "0026-12-10" } });
    expect(screen.getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: nome }));
    expect(document.activeElement).toBe(data());
    expect([api, apiForm].some(f => f.mock.calls.length > 0)).toBe(false);
  });
});

describe("Registrar resposta do órgão", () => {
  it("sem a resposta escolhida, o clique diz o que falta no campo e nada vai ao servidor", () => {
    render(<JanelaRespostaProrrogacao p={PLEITO} hoje="2026-12-16" aoFechar={() => {}} aoGravar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Registrar resposta" }));
    expect(screen.getByText("Escolha a resposta do órgão.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Resposta"));
    fireEvent.change(screen.getByLabelText("Resposta"), { target: { value: "deferido" } });
    fireEvent.change(data(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar resposta" }));
    expect(screen.getByText("Informe a data da resposta.")).toBeTruthy();
    expect(document.activeElement).toBe(data());
    expect(api).not.toHaveBeenCalled();
  });
});

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Cabecalho } from "./obraDados";
import ObraPrazos, { JanelaCartaExterna, JanelaEnvioExterno, type PleitoObra } from "./ObraPrazos";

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

  it("data anterior à criação: pede a justificativa e a envia junto", async () => {
    apiForm.mockResolvedValue({});
    const aoGravar = abrir();
    fireEvent.change(data(), { target: { value: "2026-11-03" } });
    expect(screen.getByText(/anterior à criação do ofício na dashboard \(10\/12\/2026\)/)).toBeTruthy();
    expect(botao().hasAttribute("disabled")).toBe(true);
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

// A aba le os prazos, o calendario do reajuste e o cadastro: juntos, e nao um depois do outro (cada espera era uma ida e volta a
// mais ao servidor).
describe("as leituras da aba Prazos e reajuste", () => {
  const LIDO: Record<string, unknown> = { "/api/contratos/7/prazos": { situacao: SITUACAO, historico: "", pleitos: [] },
    "/api/contratos/7/reajuste": { ciclos: [], pleitos: [] }, "/api/contratos/7/cadastro": { instrumentos: [] } };
  const abrirAba = () => render(<ObraPrazos c={CAB} ficha={null} contratoId={7} podeEditar versao={0} aoMudar={() => {}} hoje="2026-12-16" ir={() => {}} />);

  it("as três saem na abertura, antes de qualquer resposta", () => {
    api.mockImplementation(() => new Promise(() => {}));
    abrirAba();
    expect(api.mock.calls.map(c => c[0])).toEqual(Object.keys(LIDO));
  });

  it.each(["reajuste", "cadastro"])("com a falha de /%s, os prazos ficam e o cartão do reajuste diz o motivo e lê de novo", async rota => {
    let falha = true;
    api.mockImplementation(async (url: string) => { if (falha && url.endsWith(`/${rota}`)) throw new ApiErro(500, "Servidor indisponível"); return LIDO[url]; });
    abrirAba();
    const cartao = (await screen.findByText("Não foi possível ler o reajuste")).closest("section")!;
    expect(cartao.textContent).toContain("Servidor indisponível");
    expect(screen.getByRole("heading", { name: "Prazo" })).toBeTruthy();
    falha = false;
    fireEvent.click(within(cartao).getByRole("button", { name: /^Tentar/ }));
    expect(await screen.findByText("Nenhuma data-base.")).toBeTruthy();
    expect(screen.queryByText("Não foi possível ler o reajuste")).toBeNull();
  });

  it("com a falha das três, um clique em Tentar novamente refaz as três e a aba volta inteira", async () => {
    let falha = true;
    api.mockImplementation(async (url: string) => { if (falha) throw new ApiErro(401, "Sessão expirada: entre novamente para continuar."); return LIDO[url]; });
    abrirAba();
    const tentar = await screen.findByRole("button", { name: "Tentar novamente" });
    falha = false;
    api.mockClear();
    fireEvent.click(tentar);
    expect(await screen.findByRole("heading", { name: "Prazo" })).toBeTruthy();
    expect(await screen.findByText("Nenhuma data-base.")).toBeTruthy();
    expect(screen.queryByText(/Sessão expirada/)).toBeNull();
    expect(api.mock.calls.map(c => c[0]).sort()).toEqual(Object.keys(LIDO).sort());
  });

  it("com a falha dos prazos, a aba diz que não leu os prazos", async () => {
    api.mockImplementation(async (url: string) => { if (url.endsWith("/prazos")) throw new ApiErro(500, "Servidor indisponível"); return LIDO[url]; });
    abrirAba();
    expect(await screen.findByText("Não foi possível ler os prazos")).toBeTruthy();
    expect(screen.queryByText("Nenhuma data-base.")).toBeNull();
  });
});

// Issue #1082, item 7: a carta que nao e' pedido de prazo nem conclusao entra so' registrada.
describe("Registrar carta enviada", () => {
  it("pede o tipo e o meio; Outra carta pede o assunto; envia o que foi preenchido", async () => {
    apiForm.mockResolvedValue({ id: 1, rotulo: "Outra carta", numero_oficio: "CT-438-LT-2026", oficio_repetido: ["pleito de prazo 3 (Obra)"] });
    const aoGravar = vi.fn();
    render(<JanelaCartaExterna contratoId={7} hoje="2026-12-16" aoFechar={() => {}} aoGravar={aoGravar} />);
    const registrar = () => screen.getByRole("button", { name: "Registrar carta" });
    expect(registrar().hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByLabelText("Outra carta"));
    fireEvent.click(screen.getByLabelText("SIGA/SEI"));
    expect(registrar().hasAttribute("disabled")).toBe(true);          // sem o assunto
    fireEvent.change(screen.getByLabelText(/^Assunto/), { target: { value: "Pedido de vistoria parcial" } });
    fireEvent.change(screen.getByLabelText(/Nº do ofício/), { target: { value: "438" } });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: "2026-11-24" } });
    fireEvent.click(registrar());
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    const [url, f] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/contratos/7/cartas-externas");
    expect([f.get("tipo"), f.get("meio"), f.get("data"), f.get("numero_oficio"), f.get("assunto")])
      .toEqual(["outro", "siga_sei", "2026-11-24", "438", "Pedido de vistoria parcial"]);
    expect(aoGravar.mock.calls[0][0]).toContain("também está em: pleito de prazo 3 (Obra)");
  });
});

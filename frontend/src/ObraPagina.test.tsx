import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Cabecalho } from "./obraDados";
import ObraPagina from "./ObraPagina";
import { useRota } from "./rota";

// A pagina da obra no kit (prototipo aprovado de 03/12/2026): o cabecalho, o caminho com o contratante (que leva a'
// lista de Obras no chip dele), as tres abas e os erros. O servidor e' simulado; o dado, inventado. O resto da pagina
// (lateral, abas) le o que precisa e, sem dado neste teste, mostra a falha de leitura dele.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const usuario = (perfil: string): Usuario => ({ id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.com.br", perfil });
const CAB: Cabecalho = { id: 7, obra: "082/2025 · Ponte do Rio Exemplo", obra_numero: "082/2025", orgao: "SINFRA - SUEF II", contratante: "SINFRA",
  contratante_chave: "sinfra", instrumento: "IC 7/2026", percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 100,
  vigencia_fim: "2027-06-30", dias_vigencia: 200, status: "ativo" };

function Pagina({ perfil = "engenharia" }: { perfil?: string }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "obra") return <p data-testid="fora">{rota.tela}</p>;
  return <ObraPagina contratoId={rota.id} usuario={usuario(perfil)} aba={rota.aba} busca={busca} ir={ir} />;
}
function abrir(url: string, cab: Cabecalho | Error = CAB, dados: Record<string, unknown> = {}) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/contratos/7/cabecalho") { if (cab instanceof Error) throw cab; return cab; }
    if (c in dados) return dados[c];
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", url);
  return render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
}

beforeEach(() => { api.mockReset(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

describe("a página da obra no kit", () => {
  it("o título leva o número e o nome; o caminho leva o contratante à lista de Obras no chip dele", async () => {
    abrir("/obras/7");
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("082/2025 · Ponte do Rio Exemplo");
    const nav = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(nav).getByRole("link", { name: "Obras" }).getAttribute("href")).toBe("/obras");
    expect(within(nav).getByRole("link", { name: "SINFRA" }).getAttribute("href")).toBe("/obras?contratante=sinfra");
    await waitFor(() => expect(document.title).toBe("082/2025 · Ponte do Rio Exemplo · Medições · grupolotufo"));
  });

  it.each([
    ["/obras/7", "Medições"],
    ["/obras/7/prazos", "Prazos e reajuste"],
    ["/obras/7/reajuste", "Prazos e reajuste"],
    ["/obras/7/contrato", "Contrato"],
  ])("as três abas: %s abre %s", async (url, aba) => {
    abrir(url);
    await screen.findByRole("heading", { level: 1 });
    const abas = screen.getByRole("navigation", { name: "Abas da obra" });
    expect(within(abas).getAllByRole("link").filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent)).toEqual([aba]);
  });

  it("a obra paralisada leva o selo no alto", async () => {
    abrir("/obras/7", { ...CAB, status: "suspenso", paralisada_desde: "2026-08-03" });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText(/^Paralisada/)).toBeTruthy();
  });

  it("o Em aberto vem da leitura dele e é a porta do Financeiro da obra", async () => {
    abrir("/obras/7", CAB, { "/api/contratos/7/em-aberto": { valor_centavos: 123457, linhas: 2, a_parte_centavos: 1001 } });
    const porta = await screen.findByRole("link", { name: /^Em aberto/ });
    expect(porta.getAttribute("href")).toBe("/financeiro?obra=7");
    expect(porta.textContent?.replace(/\s/g, " ")).toBe("Em abertoR$ 1.234,572 cobranças · mais R$ 10,01 à parteAbrir no Financeiro ›");
  });

  it.each([
    ["o total não liberado", { "/api/contratos/7/em-aberto": null }],
    ["a falha da leitura", {}],
  ])("com %s, o Em aberto fica com o traço e sem porta", async (_caso, dados) => {
    abrir("/obras/7", CAB, dados);
    const resumo = await screen.findByRole("region", { name: "Resumo do contrato" });
    const celula = await within(resumo).findByText("Em aberto");
    await waitFor(() => expect(celula.parentElement!.textContent).toBe("Em aberto—"));
    expect(within(resumo).queryByRole("link", { name: /Em aberto/ })).toBeNull();
  });

  it.each([
    [404, "Obra não encontrada"],
    [403, "Você não tem acesso a esta obra"],
  ])("o servidor responde %s: a página diz por quê e volta para Obras", async (status, titulo) => {
    abrir("/obras/7", new ApiErro(status, "x", {}));
    const alerta = await screen.findByRole("alert");
    expect(within(alerta).getByRole("heading", { name: titulo })).toBeTruthy();
    expect(within(alerta).getByRole("link", { name: "Voltar para Obras" }).getAttribute("href")).toBe("/obras");
  });

  it("a falha de leitura mostra Tentar de novo", async () => {
    abrir("/obras/7", new Error("falhou"));
    expect(await screen.findByText("Não foi possível abrir a obra")).toBeTruthy();
  });
});

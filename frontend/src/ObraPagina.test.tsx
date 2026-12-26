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

function Pagina({ perfil = "engenharia", permissoes }: { perfil?: string; permissoes?: string[] }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "obra") return <p data-testid="fora">{rota.tela}</p>;
  return <ObraPagina contratoId={rota.id} usuario={{ ...usuario(perfil), permissoes }} aba={rota.aba} busca={busca} ir={ir} />;
}
function abrir(url: string, cab: Cabecalho | Error = CAB) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/contratos/7/cabecalho") { if (cab instanceof Error) throw cab; return cab; }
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

  it("Processos no SIGA pede só os da obra, e não o painel inteiro do SIGA", async () => {
    const processo = (id: number, contrato_id: number | null, o_que_e: string, encerrado: string | null = null) => ({ id, contrato_id, o_que_e, encerrado,
      medicao_id: null, setor: "COFIN", com_quem: "", link: null, movimentacoes: [], situacao_tempo: null, hoje: 0, dias_sem_movimentacao: null });
    // o servidor manda junto os sem medicao de qualquer obra, para a pagina da medicao; aqui so' entram os vivos da obra
    const recorte = { lido_em: "2026-12-01T18:10:00Z", processos: [processo(1, 7, "Aditivo de prazo"), processo(2, null, "Licença"),
      processo(3, 7, "1ª Medição", "recebida")] };
    api.mockImplementation(async (c: string) => {
      if (c === "/api/contratos/7/cabecalho") return CAB;
      if (c === "/api/siga?obra=7") return recorte;
      throw new Error(`sem dado: ${c}`);
    });
    window.history.replaceState(null, "", "/obras/7");
    render(<ProvedorMensagens><Pagina permissoes={["ver_siga"]} /></ProvedorMensagens>);
    const cartao = (await screen.findByRole("heading", { name: "Processos no SIGA · 1" })).closest("section") as HTMLElement;
    expect(within(cartao).getByRole("link", { name: "Aditivo de prazo" }).getAttribute("href")).toBe("/siga/processos/1");
    expect(within(cartao).getByText("Ainda sem movimentações")).toBeTruthy();
    expect(within(cartao).queryByText(/Licença|1ª Medição/)).toBeNull();
    expect(api.mock.calls.map(c => c[0]).filter(c => String(c).startsWith("/api/siga"))).toEqual(["/api/siga?obra=7"]);
  });
});

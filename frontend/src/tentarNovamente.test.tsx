import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Admin from "./Admin";
import Licitacoes from "./Licitacoes";
import type { Usuario } from "./Login";
import { ProvedorMensagens } from "./mensagemFlutuante";
import ObraPagina from "./ObraPagina";
import ObrasLista from "./ObrasLista";
import Sino from "./Sino";

// "Tentar novamente" mostra que esta' tentando e nao aceita outro clique ate' a resposta: cada clique a mais fazia outro
// pedido, e a espera crescia. E le de novo so' o bloco que falhou. O servidor e' simulado; o dado, inventado.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const usuario: Usuario = { id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.invalid", perfil: "admin" };
const ir = vi.fn();
const CAB = { id: 7, obra: "082/2025 · Ponte do Rio Exemplo", obra_numero: "082/2025", orgao: "SINFRA", contratante: "SINFRA",
  contratante_chave: "sinfra", instrumento: "IC 7/2026", percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 100,
  vigencia_fim: "2027-06-30", dias_vigencia: 200, status: "ativo" };
const RESPONDE: Record<string, unknown> = { "/api/contratos/7/cabecalho": CAB, "/api/contratos": [], "/api/admin/usuarios": [] };

let parado = false;       // depois da falha, o servidor aceita o pedido e demora
beforeEach(() => {
  parado = false;
  api.mockImplementation((c: string) => c in RESPONDE ? Promise.resolve(RESPONDE[c]) : parado ? new Promise(() => {}) : Promise.reject(new Error("caiu")));
});
afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

const licitacoes = (aba: Parameters<typeof Licitacoes>[0]["aba"], extra = {}) => <Licitacoes aba={aba} usuario={usuario as never} busca={{}} ir={ir} {...extra} />;
const obra = (aba: "medicoes" | "prazos" = "medicoes") => <ObraPagina contratoId={7} usuario={usuario} aba={aba} busca={{}} ir={ir} />;

const LUGARES: [string, ReactElement, RegExp, string[]][] = [
  ["Licitações › Triagem", licitacoes("triagem"), /Não foi possível ler a Triagem/, ["/api/licitacoes/triagem", "/api/licitacoes/fontes"]],
  ["Licitações › Todas", licitacoes("todas"), /Não foi possível ler as licitações/, ["/api/licitacoes/todas?vista=novas"]],
  ["Licitações › Favoritas", licitacoes("favoritas"), /Não foi possível ler as favoritas/, ["/api/licitacoes/favoritas"]],
  ["Licitações › Resultados", licitacoes("resultados"), /Não foi possível ler os resultados/, ["/api/licitacoes/resultados"]],
  ["Sino", <Sino ir={ir} />, /Não foi possível carregar as notificações/, ["/api/sino"]],
  ["Obra › Medições", obra(), /Não foi possível ler as medições da obra/, ["/api/contratos/7/medicoes"]],
  ["Obra › Medições em andamento", obra(), /Não foi possível ler as medições em andamento/, ["/api/medicoes/andamento?contrato_id=7"]],
  ["Obra › Prazos", obra("prazos"), /Não foi possível ler os prazos/, ["/api/contratos/7/prazos"]],
  ["Obras, o farol", <ObrasLista busca={{}} ir={ir} />, /O farol não foi carregado/, ["/api/diretoria"]],
  ["Usuários, as contas Microsoft", <Admin aba="usuarios" eu={1} busca={{}} ir={ir} />, /Não foi possível ler as contas Microsoft/, ["/api/admin/contas-microsoft"]],
];

describe("Tentar novamente", () => {
  it.each(LUGARES)("%s: gira, ignora o segundo clique e lê só o que falhou", async (_nome, tela, falha, rotas) => {
    render(<ProvedorMensagens>{tela}</ProvedorMensagens>);
    const caixa = (await screen.findByText(falha)).closest<HTMLElement>(".k-falha, .k-aviso")!;
    await act(async () => {});
    const botao = () => within(caixa).getByRole("button", { name: "Tentar novamente", hidden: true });
    parado = true;
    api.mockClear();
    fireEvent.click(botao());
    await act(async () => {});
    expect(botao().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao());
    await act(async () => {});
    expect(api.mock.calls.map(c => String(c[0])).sort()).toEqual([...rotas].sort());
  });
});

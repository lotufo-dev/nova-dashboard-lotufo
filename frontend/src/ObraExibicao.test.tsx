import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "./Login";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { medidoDoMes, situacaoDaCompetencia, type PontoCurva } from "./ObraMedicoes";
import { aguardaPagamento, type Cabecalho, type LinhaAndamentoObra } from "./obraDados";
import ObraPagina from "./ObraPagina";
import { useRota } from "./rota";

// #1081: itens de exibicao da pagina da obra conferidos contra o dado da producao em 16/12/2026 (o dado aqui e'
// inventado). A obra que so' mede projeto tinha o Previsto x medido zerado; o cartao "Medições em andamento" dizia
// "Nenhuma" com a tabela mostrando duas aguardando pagamento; a reajuste prevista aparecia com o passo em traco.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const ponto = (p: Partial<PontoCurva>): PontoCurva => ({ competencia: "2026-09", previsto_centavos: 0, medido_execucao_centavos: 0,
  medido_reajuste_centavos: 0, medido_projeto_centavos: 0, pedido_execucao_centavos: null, aprovado_execucao_centavos: null,
  atestado_pendente: false, ...p });

describe("Previsto × medido com medição de projeto", () => {
  it("o medido do mês soma execução e projeto, sem o reajuste", () => {
    expect(medidoDoMes(ponto({ medido_execucao_centavos: 100, medido_projeto_centavos: 50 }))).toBe(150);
    expect(medidoDoMes(ponto({ medido_projeto_centavos: 18411996, medido_reajuste_centavos: 999 }))).toBe(18411996);
  });

  it("a competência que só mediu projeto não é 'sem medição'", () => {
    const so = ponto({ competencia: "2026-08", medido_projeto_centavos: 500 });
    expect(situacaoDaCompetencia(so, "2026-11")).toEqual({ texto: "Aprovado" });
    expect(situacaoDaCompetencia({ ...so, pendente_por_tipo: { projeto: true } }, "2026-11")).toEqual({ tom: "info", texto: "provisório" });
    expect(situacaoDaCompetencia(ponto({ competencia: "2026-08" }), "2026-11")).toEqual({ texto: "sem medição" });
  });
});

const linha = (l: Partial<LinhaAndamentoObra>): LinhaAndamentoObra => ({ id: 1, titulo: "9ª Medição", competencia: "2026-11",
  estado: "protocolada", valor_centavos: 100, tipo: "execucao", numero: 9, passo: { numero: 6, nome: "Pagamento" }, com_quem: "orgao", ...l });

describe("aguardaPagamento", () => {
  it("vai pelo passo Pagamento, também na nota emitida da obra sem Envio da nota", () => {
    expect(aguardaPagamento(linha({}))).toBe(true);
    expect(aguardaPagamento(linha({ estado: "nota_emitida" }))).toBe(true);
    expect(aguardaPagamento(linha({ estado: "nota_emitida", passo: { numero: 5, nome: "Envio da nota" }, com_quem: "lotufo" }))).toBe(false);
    expect(aguardaPagamento(linha({ estado: "planilha_enviada", passo: { numero: 2, nome: "Análise do órgão" } }))).toBe(false);
  });
});

const usuario: Usuario = { id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.com.br", perfil: "engenharia" };
const CAB: Cabecalho = { id: 7, obra: "082/2025 · Ponte do Rio Exemplo", obra_numero: "082/2025", orgao: "SINFRA - SUEF II", contratante: "SINFRA",
  contratante_chave: "sinfra", instrumento: "IC 7/2026", percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 100,
  vigencia_fim: "2027-06-30", dias_vigencia: 200, status: "ativo" };
const med = (id: number, numero: number, tipo: string, estado: string, competencia = "2026-11") => ({
  id, numero, tipo, competencia, estado, valor_protocolado_centavos: 1000, valor_protocolado_origem: null, valor_atestado_centavos: null,
  valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0, protocolos: [], notas: [] });

function Pagina() {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "obra") return null;
  return <ObraPagina contratoId={rota.id} usuario={usuario} aba={rota.aba} busca={busca} ir={ir} />;
}
function abrir(dados: Record<string, unknown>) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/contratos/7/cabecalho") return CAB;
    if (c in dados) return dados[c];
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", "/obras/7");
  return render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
}

beforeEach(() => { api.mockReset(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

describe("o cartão Medições em andamento", () => {
  it("com as duas abertas aguardando pagamento, não diz 'Nenhuma medição em andamento' e leva às duas", async () => {
    abrir({
      "/api/contratos/7/medicoes": [med(932, 9, "execucao", "protocolada"), med(933, 9, "reajuste", "protocolada")],
      "/api/medicoes/andamento?contrato_id=7": [linha({ id: 932 }), linha({ id: 933, tipo: "reajuste", titulo: "Reajuste da 9ª Medição" })],
    });
    const cartao = (await screen.findByRole("heading", { name: "Medições em andamento" })).closest("section") as HTMLElement;
    expect(await within(cartao).findByText("Nenhuma medição antes do pagamento.")).toBeTruthy();
    expect(within(cartao).queryByText("Nenhuma medição em andamento.")).toBeNull();
    expect(within(cartao).getByRole("link", { name: "2 aguardando pagamento na aba Medições" })).toBeTruthy();
  });

  it("a nota emitida que já está no Pagamento sai do cartão como a protocolada", async () => {
    abrir({
      "/api/contratos/7/medicoes": [med(652, 3, "execucao", "nota_emitida"), med(811, 5, "execucao", "planilha_enviada")],
      "/api/medicoes/andamento?contrato_id=7": [
        linha({ id: 652, estado: "nota_emitida", titulo: "3ª Medição", numero: 3 }),
        linha({ id: 811, estado: "planilha_enviada", titulo: "5ª Medição", numero: 5, passo: { numero: 3, nome: "Espelhos" }, com_quem: "lotufo", acao: "gerar_espelho" }),
      ],
    });
    const cartao = (await screen.findByRole("heading", { name: "Medições em andamento" })).closest("section") as HTMLElement;
    expect(await within(cartao).findByRole("link", { name: "1 aguardando pagamento na aba Medições" })).toBeTruthy();
    expect(within(cartao).getByText(/5ª Medição/)).toBeTruthy();
    expect(within(cartao).queryByText(/3ª Medição/)).toBeNull();
  });
});

describe("a tabela da aba Medições", () => {
  it("uma aprovação zero mostra o encerramento na obra, sem alegar recebimento", async () => {
    abrir({
      "/api/contratos/7/medicoes": [{ ...med(15, 3, "execucao", "recebida"), encerrada_por_zero: true,
        recebida_em: "2026-11-10", valor_atestado_centavos: 0 }],
      "/api/medicoes/andamento?contrato_id=7": [],
    });
    const tabela = await screen.findByRole("table", { name: "Medições da obra" });
    expect(within(tabela).getByText("Encerrada sem valor")).toBeTruthy();
    expect(within(tabela).getByText("encerrada em 10/11/2026")).toBeTruthy();
  });

  it("a reajuste prevista diz Prevista no passo, sem o traço", async () => {
    abrir({
      "/api/contratos/7/medicoes": [med(819, 3, "reajuste", "prevista", "2026-10")],
      "/api/medicoes/andamento?contrato_id=7": [],
    });
    const tabela = await screen.findByRole("table", { name: "Medições da obra" });
    const linhaReaj = within(tabela).getByRole("row", { name: /Reajuste da 3ª Medição/ });
    expect(within(linhaReaj).getByText("Prevista")).toBeTruthy();
  });
});

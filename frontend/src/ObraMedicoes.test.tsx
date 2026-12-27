import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Cabecalho } from "./obraDados";
import ObraMedicoes from "./ObraMedicoes";

// O Exportar CSV da aba Medicoes da obra: o retorno do clique ao fim, com a peca de baixar do kit (arquivosKit.tsx).

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));

const CAB: Cabecalho = { id: 7, obra: "001/2025 · Rodovia Obra Própria", obra_numero: "001/2025", orgao: "SINFRA", contratante: "SINFRA",
  contratante_chave: "sinfra", instrumento: "IC 7/2026", percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 100,
  vigencia_fim: "2027-06-30", dias_vigencia: 200, status: "ativo" };
const MEDICAO: Medicao = { id: 3, numero: 3, tipo: "execucao", competencia: "2025-06", estado: "planilha_enviada", valor_protocolado_centavos: 60125000,
  valor_protocolado_origem: null, valor_atestado_centavos: null, valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null,
  congelada: 0, protocolos: [] };

const abrir = (medicoes: Medicao[] = [MEDICAO]) => render(
  <ProvedorMensagens>
    <ObraMedicoes c={CAB} contratoId={7} podeEditar medicoes={medicoes} andamento={[]} busca={{}} versao={0} tentarMedicoes={{ emCurso: false, agora: () => {} }} ir={() => {}} />
  </ProvedorMensagens>);

beforeEach(() => { api.mockRejectedValue(new ApiErro(404, "sem dado neste teste")); });
afterEach(() => { cleanup(); api.mockReset(); baixarArquivo.mockReset(); });

describe("Medições da obra", () => {
  it("o Aprovado do reajuste que o espelho descontou sai com o sinal", () => {
    abrir([{ ...MEDICAO, estado: "espelho_gerado", valor_protocolado_centavos: 100001, valor_atestado_centavos: 100001, aprovado_com_sinal_centavos: 100001 },
      { ...MEDICAO, id: 4, tipo: "reajuste", estado: "espelho_gerado", valor_protocolado_centavos: 1001, aprovado_com_sinal_centavos: -1001 }]);
    const aprovado = (nome: string) => screen.getByRole("link", { name: nome }).closest("tr")!.querySelector("[data-rotulo='Aprovado (R$)']")!.textContent;
    expect([aprovado("3ª Medição"), aprovado("Reajuste da 3ª Medição")]).toEqual(["1.000,01", "−10,01"]);
  });
});

describe("Exportar CSV das medições da obra", () => {
  it("em repouso é o mesmo botão de antes: um link para o arquivo; sem medição, não há o que exportar", () => {
    abrir();
    const csv = screen.getByRole("link", { name: "Exportar CSV" });
    expect(csv.className).toBe("k-botao k-botao--contorno k-botao--pequeno");
    expect(csv.getAttribute("href")).toBe("/api/contratos/7/medicoes.csv");
    cleanup();
    abrir([]);
    expect(screen.queryByRole("link", { name: "Exportar CSV" })).toBeNull();
  });

  it("“Baixando…” no clique e, no fim, “Baixado” com o nome do arquivo", async () => {
    let entregar!: (nome: string) => void;
    baixarArquivo.mockReturnValue(new Promise<string>(ok => { entregar = ok; }));
    abrir();
    fireEvent.click(screen.getByRole("link", { name: "Exportar CSV" }));
    const csv = screen.getByRole("link", { name: "Baixando…" });
    fireEvent.click(csv);
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([["/api/contratos/7/medicoes.csv", "medicoes-contrato-7.csv"]]);
    await act(async () => { entregar("medicoes-contrato-7.csv"); });
    expect(await screen.findByText("Baixado: medicoes-contrato-7.csv")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("link", { name: "Exportar CSV" })).toBeTruthy());
  });

  it("na falha, o motivo e “Tentar novamente” acima da tabela, que continua na tela", async () => {
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Contrato não encontrado")).mockResolvedValueOnce("medicoes-contrato-7.csv");
    abrir();
    fireEvent.click(screen.getByRole("link", { name: "Exportar CSV" }));
    const falha = await screen.findByText("Não foi possível baixar.");
    const alerta = falha.closest<HTMLElement>(".k-falha")!;
    expect(alerta.textContent).toContain("Contrato não encontrado.");
    expect(alerta.nextElementSibling).toBe(screen.getByRole("region", { name: "Medições" }));
    expect(screen.getByRole("link", { name: "3ª Medição" })).toBeTruthy();
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.queryByText("Não foi possível baixar.")).toBeNull();
    expect(await screen.findByText("Baixado: medicoes-contrato-7.csv")).toBeTruthy();
  });
});

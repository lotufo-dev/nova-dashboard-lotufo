import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaixaBoletim } from "./Boletim";
import { NovoPleito } from "./FluxoOficio";
import PassoAnalise from "./PassoAnalise";
import type { DetalhePlanilha } from "./PlanilhaCarta";
import PleitoPrevisao from "./PleitoPrevisao";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Medicao } from "./Medicoes";
import { haRascunho } from "./rascunho";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(async () => ({})), apiForm: vi.fn(async () => ({ reconhecida: false })) }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// O formulario com coisa digitada declara o rascunho: sem isso, trocar de aba, de passo ou de tela o apaga sem perguntar.
const MEDICAO = { id: 5, contrato_id: 1, numero: 4, tipo: "execucao", estado: "planilha_enviada", valor_protocolado_centavos: 1000000,
  valor_atestado_centavos: null, boletins: [], protocolos: [] } as unknown as Medicao;

describe("formulário preenchido e não salvo", () => {
  afterEach(cleanup);
  const escrever = (rotulo: string | RegExp, valor: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });

  it("ofício novo: a justificativa escrita; o número de dias sugerido não conta", () => {
    render(<ProvedorMensagens><NovoPleito contratoId={7} tipo="prazo" aoCriar={() => {}} aoCancelar={() => {}} /></ProvedorMensagens>);
    escrever("Dias de prorrogação", "90");
    expect(haRascunho()).toBe(false);
    escrever("Justificativa", "Chuva acima da média");
    expect(haRascunho()).toBe(true);
    cleanup();
    expect(haRascunho()).toBe(false);
  });

  it("previsão do reajuste digitada: a linha em branco não conta, a preenchida sim", () => {
    render(<PleitoPrevisao pleitoId={9} dataBase="2024-06" ciclo={2026} aoGravar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Digitar a previsão" }));
    expect(haRascunho()).toBe(false);
    fireEvent.change(screen.getAllByLabelText(/^Valor/)[0], { target: { value: "1.500,00" } });
    expect(haRascunho()).toBe(true);
  });

  it("boletim no passo Análise do órgão: o número digitado", () => {
    render(<ProvedorMensagens><CaixaBoletim m={MEDICAO} agir={async () => true} salvando={false} erro="" aoConcluir={() => {}} /></ProvedorMensagens>);
    expect(haRascunho()).toBe(false);
    escrever(/^Nº no órgão/, "12/2026");
    expect(haRascunho()).toBe(true);
  });

  it("solicitação de revisão no passo Análise do órgão: o motivo, o arquivo, o período ou o valor; voltar ao boletim solta", () => {
    const vigente = { id: 1, versao: 1, periodo_inicio: "2026-07-01", periodo_fim: "2026-07-31", valor_pedido_centavos: 1000000, motivo: null, criado_em: "2026-10-19", usuario: null };
    const planilha = { contrato_id: 1, planilhas: [vigente], envio_planilha: { envios: [] } } as unknown as DetalhePlanilha;
    render(<ProvedorMensagens><PassoAnalise m={MEDICAO} planilha={planilha} podeEditar comSiga={false} aoMudar={() => {}} /></ProvedorMensagens>);
    const abrir = () => fireEvent.click(screen.getByRole("button", { name: "Registrar solicitação de revisão" }));
    const mexer: [string, () => void][] = [
      ["motivo", () => escrever(/^Motivo/, "O fiscal pediu a retirada de um item")],
      ["período", () => escrever("Período de", "2026-07-05")],
      ["valor", () => escrever(/^Valor solicitado/, "9.000,00")],
      ["arquivo", () => fireEvent.change(document.querySelectorAll("#form-revisao input[type=file]")[0], { target: { files: [new File(["%PDF"], "carta.pdf", { type: "application/pdf" })] } })],
    ];
    for (const [campo, fazer] of mexer) {
      abrir();
      expect(haRascunho(), `aberta, antes do ${campo}`).toBe(false);
      fazer();
      expect(haRascunho(), campo).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Voltar ao boletim" }));
      expect(haRascunho(), `depois do ${campo}`).toBe(false);
    }
  });
});

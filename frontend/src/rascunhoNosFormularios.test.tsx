import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaixaBoletim } from "./Boletim";
import { NovoPleito } from "./FluxoOficio";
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
});

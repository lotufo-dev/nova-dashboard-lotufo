import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BaixarCartaEnviada, CartaoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

// O que sai no papel e' a carta montada: o cartao nao deixa baixar, assinar nem enviar uma carta que nao e' a da tela.

const PLEITO: Pleito = {
  id: 4, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "CT-301-EX-2026",
  data_base_mes: null, ciclo: null, dias: 90, justificativa: "Interferências na via", situacao: "assinado",
  corpo_carta: "Pedimos 90 dias a mais.", montado_paginas: 3, assinado_arquivo: "pleitos/x.pdf", nome_documento: "Oficio 301.pdf",
  conferencia: { ok: true, avisos: [], paginas_montado: 3, certificado: 0 }, pendencias: [],
  enviado_em: null, envio_justificativa: null, anexos: [], exigidos: [],
};
const PREVIA = { para: ["orgao@exemplo.com"], copia: [], assunto: "Ofício 301/2026", corpo: "Bom dia.",
  anexos: [{ nome: "Oficio 301.pdf", tamanho: 2048 }], total: 2048, limite: 26214400, pendencias: [] };

const naTela = (p: Pleito, aoMudar: () => void = () => {}) =>
  render(<ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
const botao = (nome: string) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const texto = () => document.getElementById("carta-pleito-4") as HTMLTextAreaElement;
const escrever = (valor: string) => fireEvent.change(texto(), { target: { value: valor } });
const chamou = (rota: string) => api.mock.calls.some(c => c[0] === rota);
const pdf = () => screen.queryByRole("link", { name: /^Baixar/ });

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

describe("Texto da carta mudado e ainda não montado", () => {
  it("diz que falta montar de novo e que o assinado deixa de valer, e para o Baixar, o Anexar e a Prévia até montar", () => {
    const { rerender } = naTela(PLEITO);
    expect(pdf()).not.toBeNull();
    escrever("Pedimos 120 dias a mais.");
    const falta = screen.getByText("O que falta").parentElement!;
    expect(falta.textContent).toContain("O texto da carta mudou e ainda não está no PDF: monte a carta de novo");
    expect(falta.textContent).toContain("o PDF assinado deixa de valer e a carta nova precisa ser assinada");
    expect(pdf()).toBeNull();
    expect(botao("Baixar (3 páginas)").disabled).toBe(true);
    expect((screen.getByLabelText("Anexar o PDF assinado") as HTMLInputElement).disabled).toBe(true);
    expect(botao("Prévia do e-mail").disabled).toBe(true);
    expect(botao("Montar carta").disabled).toBe(false);
    escrever("Pedimos 90 dias a mais.");                       // voltou ao texto do PDF: nada falta
    expect(screen.queryByText("O que falta")).toBeNull();
    expect(botao("Prévia do e-mail").disabled).toBe(false);
    escrever("Pedimos 120 dias a mais.");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null,
      corpo_carta: "Pedimos 120 dias a mais." }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    expect(screen.queryByText(/ainda não está no PDF/)).toBeNull();
    expect(pdf()).not.toBeNull();
  });

  it("sem assinado, não fala em assinar de novo; o rascunho ainda sem PDF não tem o que remontar", () => {
    const { rerender } = naTela({ ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null });
    escrever("Pedimos 120 dias a mais.");
    expect(screen.getByText(/ainda não está no PDF/).textContent).not.toContain("assinado");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, situacao: "rascunho", assinado_arquivo: null, conferencia: null,
      nome_documento: null, corpo_carta: null, corpo_padrao: "Pedimos 90 dias a mais." }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    escrever("Pedimos 120 dias a mais.");
    expect(screen.queryByText(/ainda não está no PDF/)).toBeNull();
  });

  it("com a prévia já aberta, o Enviar não manda a carta de antes e diz por quê", async () => {
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa" ? PREVIA : {}));
    naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    await waitFor(() => expect(botao("Enviar")).toBeTruthy());
    escrever("Pedimos 120 dias a mais.");
    fireEvent.click(botao("Enviar"));
    expect((await screen.findByRole("alert")).textContent).toContain("O texto da carta mudou e ainda não está no PDF: monte a carta de novo");
    expect(chamou("/api/pleitos/4/enviar")).toBe(false);
  });
});

describe("A carta que foi ao órgão", () => {
  it("se baixa na linha do ofício enviado: a do sistema e o PDF do registro por fora; sem arquivo, não há botão", () => {
    const enviado = (mais: Partial<Pleito>): Pleito => ({ ...PLEITO, situacao: "enviado", enviado_em: "2026-12-20", ...mais });
    const { rerender } = render(<BaixarCartaEnviada p={enviado({ envio_id: 7 })} />);
    const link = screen.getByRole("link", { name: "Baixar a carta CT-301-EX-2026" });
    expect(link.getAttribute("href")).toBe("/api/pleitos/4/documento");
    rerender(<BaixarCartaEnviada p={enviado({ envio_id: null, envio_externo_arquivo: "pleitos/y.pdf", nome_documento: null })} />);
    expect(pdf()).not.toBeNull();
    rerender(<BaixarCartaEnviada p={enviado({ envio_id: null })} />);
    expect(pdf()).toBeNull();
    rerender(<BaixarCartaEnviada p={{ ...PLEITO, envio_id: null }} />);
    expect(pdf()).toBeNull();
  });
});

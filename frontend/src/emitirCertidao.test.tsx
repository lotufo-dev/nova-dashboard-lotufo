import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BotaoEmitir } from "./emitirCertidao";
import { ProvedorMensagens } from "./mensagemFlutuante";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, "execCommand"); });

const emitir = () => render(
  <ProvedorMensagens>
    <BotaoEmitir link="https://emissor.exemplo.gov.br/cnd" empresa="Construtora Alfa Ltda" cnpj="31200101000130" certidao="FGTS" cheio />
  </ProvedorMensagens>,
);

it("Emitir abre o site do emissor em outra aba e diz que copia o CNPJ", () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
  emitir();
  const link = screen.getByRole("link", { name: "Emitir FGTS de Construtora Alfa Ltda (abre o site do emissor e copia o CNPJ)" });
  expect(link.getAttribute("href")).toBe("https://emissor.exemplo.gov.br/cnd");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(link.className).toBe("k-botao k-botao--cheio k-botao--pequeno");
});

it("o clique copia o CNPJ formatado e a mensagem manda colar no site do emissor", async () => {
  const copiar = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: copiar } });
  emitir();
  fireEvent.click(screen.getByRole("link", { name: /Emitir FGTS/ }));
  const toast = await screen.findByRole("status");
  expect(copiar).toHaveBeenCalledWith("31.200.101/0001-30");
  expect(toast.textContent).toContain("CNPJ copiado");
  expect(toast.textContent).toContain("Construtora Alfa Ltda · 31.200.101/0001-30. Cole no site do emissor.");
});

it("em http (sem navigator.clipboard) copia pelo caminho antigo, dentro do clique", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
  const comando = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { value: comando, configurable: true });
  emitir();
  fireEvent.click(screen.getByRole("link", { name: /Emitir FGTS/ }));
  expect(comando).toHaveBeenCalledWith("copy");
  expect((await screen.findByRole("status")).textContent).toContain("CNPJ copiado");
});

it("sem cópia possível, o alerta diz o número para digitar e fica até a pessoa fechar", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
  Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
  // o relogio falso desde antes do clique: o tempo da mensagem nasce nele (senao o teste passaria sem o `permanente`)
  vi.useFakeTimers();
  try {
    emitir();
    fireEvent.click(screen.getByRole("link", { name: /Emitir FGTS/ }));
    await act(async () => {});      // a copia e' assincrona: a mensagem entra depois dela
    const toast = screen.getByRole("alert");
    expect(toast.className).toBe("k-toast k-toast--alerta");
    expect(toast.textContent).toContain("Não foi possível copiar o CNPJ");
    expect(toast.textContent).toContain("Construtora Alfa Ltda · 31.200.101/0001-30. Digite o número no site do emissor.");
    for (let i = 0; i < 30; i++) act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole("alert")).toBe(toast);
    fireEvent.click(screen.getByRole("button", { name: "Fechar a mensagem" }));
    expect(screen.queryByRole("alert")).toBeNull();
  } finally { vi.useRealTimers(); }
});

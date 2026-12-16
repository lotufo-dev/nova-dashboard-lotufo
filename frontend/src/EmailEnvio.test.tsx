import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

import EmailEnvio, { EmailLido } from "./EmailEnvio";

afterEach(cleanup);

describe("EmailLido", () => {
  it("o corpo em HTML passa pela lista fechada: script, atributo de evento e imagem não entram na leitura", () => {
    const corpo = '<p onclick="alert(1)">Segue a <b>planilha</b>.</p><script>alert(2)</script><img src="x" onerror="alert(3)">';
    render(<EmailLido m={{ para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], assunto: "Planilha", corpo }} />);
    const caixa = screen.getByRole("article", { name: "E-mail ao órgão" }).querySelector(".k-mensagem__corpo")!;
    expect(caixa.innerHTML).toBe("<p>Segue a <b>planilha</b>.</p>");
  });

  it("o corpo em texto vira parágrafos, como antes", () => {
    render(<EmailLido m={{ para: [], copia: [], assunto: "Planilha", corpo: "Linha um\n\nLinha <dois>" }} />);
    const caixa = screen.getByRole("article", { name: "E-mail ao órgão" }).querySelector(".k-mensagem__corpo")!;
    expect(caixa.textContent).toContain("Linha <dois>");
    expect(caixa.querySelector("script")).toBeNull();
  });

  it("issue #1094: os anexos ficam depois do corpo, para o texto não sumir embaixo deles; sem anexos, nada aparece", () => {
    const m = { para: [], copia: [], assunto: "Nota fiscal 2318", corpo: "Prezados," };
    const { rerender } = render(<EmailLido m={m} anexos={<ul><li>NFS 2318.pdf</li></ul>} />);
    const cartao = screen.getByRole("article", { name: "E-mail ao órgão" });
    const anexos = screen.getByRole("group", { name: "Anexos do e-mail" });
    const assunto = screen.getByText("Nota fiscal 2318");
    const corpo = cartao.querySelector(".k-mensagem__corpo")!;
    expect(assunto.compareDocumentPosition(corpo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(corpo.compareDocumentPosition(anexos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    rerender(<EmailLido m={m} />);
    expect(screen.queryByRole("group", { name: "Anexos do e-mail" })).toBeNull();
  });
});

describe("EmailEnvio", () => {
  it("#1090: o destinatário sai pelo nome, sem olhar caixa, mesmo quando a 1ª leitura dos contatos falha", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let vez = 0;
      api.mockImplementation((caminho: string) => {
        if (caminho.startsWith("/api/correio/contatos")) {
          vez += 1;
          return vez === 1 ? Promise.reject(new Error("ocupado"))
            : Promise.resolve([{ nome: "Fiscal A", email: "fiscal@orgao-a.exemplo.com.br" }]);
        }
        return Promise.resolve({ remetente: null });
      });
      render(<EmailEnvio inicial={{ para: ["Fiscal@Orgao-A.exemplo.com.br"], copia: [], cco: [], assunto: "Nota", corpo: "Prezados," }}
        aoEnviar={() => {}} pe={() => null} />);
      expect(screen.getByText("Fiscal@Orgao-A.exemplo.com.br")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(1600);
      expect(await screen.findByText("Fiscal A")).toBeTruthy();
      expect(vez).toBe(2);
    } finally { vi.useRealTimers(); api.mockReset(); }
  });
});

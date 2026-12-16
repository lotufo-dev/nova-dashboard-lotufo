import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EmailLido } from "./EmailEnvio";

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

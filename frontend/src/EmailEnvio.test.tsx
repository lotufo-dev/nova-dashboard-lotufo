import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  const CORPO = "Prezados,\n\nSeguem, em anexo, a nota fiscal e certidões.\n\nAtenciosamente,";
  const SUGERIDO = { para: ["protocolo@orgao-a.exemplo.com.br"], copia: ["gestor@orgao-a.exemplo.com.br"], cco: [], assunto: "Nota 2318", corpo: CORPO };
  const editor = () => screen.getByRole("textbox", { name: "Corpo do e-mail" });
  const linhas = () => [...editor().children].map(x => x.textContent);
  function abrir(inicial = SUGERIDO) {
    api.mockResolvedValue([]);
    const aoEnviar = vi.fn(), props = { aoEnviar, pe: (enviar: () => void) => <button onClick={enviar}>Enviar</button> };
    const tela = render(<EmailEnvio inicial={inicial} {...props} />);
    return { aoEnviar, sugerir: (agora: Partial<typeof SUGERIDO>) => tela.rerender(<EmailEnvio inicial={{ ...inicial, ...agora }} {...props} />) };
  }

  it("a sugestão muda com o e-mail escrito: o recado, o assunto e a cópia da pessoa ficam, e a frase dos anexos e o link acompanham", () => {
    const { aoEnviar, sugerir } = abrir();
    editor().children[2].insertAdjacentHTML("afterend", "<div>O empenho vence dia 30.</div>");
    fireEvent.input(editor());
    fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: "URGENTE: Nota 2318" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Cc" }), { target: { value: "diretor@orgao-a.exemplo.com.br;" } });
    fireEvent.blur(screen.getByRole("combobox", { name: "Cc" }));
    const corpo = editor();
    sugerir({ copia: ["gestora@orgao-a.exemplo.com.br"], corpo: CORPO.replace("e certidões", ", certidões e documento complementar")
      .replace("\n\nAtenc", "\n\nArquivos por link (OneDrive):\nDiário: https://exemplo.sharepoint.com/d\n\nAtenc") });
    expect(editor()).toBe(corpo);
    expect(linhas()).toEqual(["Prezados,", "", "Seguem, em anexo, a nota fiscal , certidões e documento complementar.", "O empenho vence dia 30.", "",
      "Arquivos por link (OneDrive):", "Diário: https://exemplo.sharepoint.com/d", "", "Atenciosamente,"]);
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    const vai = aoEnviar.mock.calls[0][0];
    expect([vai.assunto, vai.copia]).toEqual(["URGENTE: Nota 2318", ["gestora@orgao-a.exemplo.com.br", "diretor@orgao-a.exemplo.com.br"]]);
    expect(vai.corpo).toBe(editor().innerHTML);
    expect(screen.queryByText(/O e-mail sugerido mudou/)).toBeNull();
  });

  it("o segundo link entra na lista dos links, logo abaixo do primeiro", () => {
    const comLinks = (...nomes: string[]) => CORPO.replace("\n\nAtenc", `\n\nArquivos por link (OneDrive):\n${nomes.map(n => `${n}: https://exemplo.sharepoint.com/${n}`).join("\n")}\n\nAtenc`);
    const { sugerir } = abrir({ ...SUGERIDO, corpo: comLinks("a") });
    editor().children[2].insertAdjacentHTML("afterend", "<div>Recado.</div>");
    fireEvent.input(editor());
    sugerir({ corpo: comLinks("a", "b") });
    expect(linhas().slice(3)).toEqual(["Recado.", "", "Arquivos por link (OneDrive):", "a: https://exemplo.sharepoint.com/a", "b: https://exemplo.sharepoint.com/b", "", "Atenciosamente,"]);
    sugerir({ corpo: comLinks("b") });
    expect(linhas().slice(3)).toEqual(["Recado.", "", "Arquivos por link (OneDrive):", "b: https://exemplo.sharepoint.com/b", "", "Atenciosamente,"]);
  });

  it("a frase que a pessoa reescreveu fica, com o pedido para conferir; sem nada escrito, o e-mail é o sugerido de agora", () => {
    const { aoEnviar, sugerir } = abrir();
    sugerir({ corpo: CORPO.replace("Prezados", "Boa tarde") });
    expect(linhas()[0]).toBe("Boa tarde,");
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(aoEnviar.mock.calls[0][0].corpo).toBe(CORPO.replace("Prezados", "Boa tarde"));
    editor().children[2].textContent = "Vai só a nota.";
    fireEvent.input(editor());
    sugerir({ assunto: "Notas 2318 e 2319", corpo: CORPO.replace("a nota fiscal", "notas fiscais") });
    expect(linhas()[2]).toBe("Vai só a nota.");
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Notas 2318 e 2319");
    expect(screen.getByRole("status").textContent).toBe("O e-mail sugerido mudou. Confira o que ficou como você escreveu: texto.");
  });

  const comLink = (nome: string, url: string) => CORPO.replace("\n\nAtenc", `\n\nArquivos por link (OneDrive):\n${nome}: ${url}\n\nAtenc`);
  const VIZINHA = "https://exemplo.sharepoint.com/vizinha?a=1&b=2", PROPRIA = "https://exemplo.sharepoint.com/propria";
  const avisos = () => screen.queryAllByRole("status").map(x => x.textContent);

  it("o link tirado sai do texto também com o recado escrito na linha em branco logo abaixo dele", () => {
    const { sugerir } = abrir({ ...SUGERIDO, corpo: comLink("Diário", VIZINHA) });
    editor().children[6].textContent = "Favor juntar ao processo.";
    fireEvent.input(editor());
    sugerir({ corpo: CORPO });
    expect(linhas()).toEqual(["Prezados,", "", "Seguem, em anexo, a nota fiscal e certidões.", "", "Favor juntar ao processo.", "Atenciosamente,"]);
    sugerir({ corpo: comLink("Diário", PROPRIA) });
    expect(editor().textContent).not.toContain(VIZINHA);
    expect(editor().textContent).toContain(`Arquivos por link (OneDrive):Diário: ${PROPRIA}`);
    expect(avisos()).toEqual([]);
  });

  it("o endereço tirado que continua no texto, porque a pessoa mexeu na linha dele, aparece no aviso até sair", () => {
    const { sugerir } = abrir({ ...SUGERIDO, corpo: comLink("Diário", VIZINHA) });
    editor().children[5].textContent = `Diário de obra: ${VIZINHA}, com as fotos`;
    fireEvent.input(editor());
    sugerir({ corpo: CORPO });
    const aviso = `O link removido continua no texto: ${VIZINHA}`;
    expect(avisos()).toEqual([aviso]);
    sugerir({ corpo: comLink("Diário", PROPRIA) });
    expect(avisos()).toEqual([aviso]);
    [...editor().children].find(x => x.textContent!.includes(VIZINHA))!.remove();
    fireEvent.input(editor());
    expect(avisos()).toEqual([]);
  });

  it("o pedido para conferir o texto fica até a pessoa mexer nele, mesmo com outra mudança no meio", () => {
    const { sugerir } = abrir();
    editor().children[2].textContent = "Vai só a nota.";
    fireEvent.input(editor());
    sugerir({ corpo: CORPO.replace("a nota fiscal", "notas fiscais") });
    const aviso = "O e-mail sugerido mudou. Confira o que ficou como você escreveu: texto.";
    expect(avisos()).toEqual([aviso]);
    sugerir({ corpo: comLink("Diário", PROPRIA).replace("a nota fiscal", "notas fiscais") });
    expect(avisos()).toEqual([aviso]);
    editor().children[2].textContent = "Vão as notas.";
    fireEvent.input(editor());
    expect(avisos()).toEqual([]);
  });

  // o servidor tira do corpo a tabela, a imagem e o endereco do link: o editor mostra o que sai
  it("colar tabela, link e imagem: entra só o que o órgão recebe, e a tela diz que a imagem não vai", () => {
    abrir();
    const exec = vi.fn(() => true);
    document.execCommand = exec as never;
    const colar = (tipos: Record<string, string>, files: File[] = []) => fireEvent.paste(editor(), { clipboardData: { getData: (t: string) => tipos[t] ?? "", files } });
    const foto = new File(["x"], "image.png", { type: "image/png" });
    colar({ "text/html": '<table><tr><td>Serviço</td><td>Nota</td></tr><tr><td>Terraplenagem</td><td>153</td></tr></table><a href="https://x.exemplo.com.br/d">diário</a>' }, [foto]);
    expect(exec.mock.calls.at(-1)).toEqual(["insertHTML", false, "<div><div>Serviço | Nota</div><div>Terraplenagem | 153</div></div>diário: https://x.exemplo.com.br/d "]);
    expect(screen.queryByText(/Imagem não vai/)).toBeNull();          // a foto da tabela, que o Excel manda junto
    colar({}, [foto]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Imagem não vai no corpo do e-mail. Para mandar, anexe o arquivo.")).toBeTruthy();
    fireEvent.input(editor());
    expect(screen.queryByText(/Imagem não vai/)).toBeNull();
    fireEvent.drop(editor(), { dataTransfer: { getData: (t: string) => (t === "text/html" ? '<b>Prazo</b><img src="https://x.exemplo.com.br/a.png">' : "") } });
    expect(exec.mock.calls.at(-1)).toEqual(["insertHTML", false, "<b>Prazo</b>"]);
    expect(screen.getByText(/Imagem não vai/)).toBeTruthy();
    Reflect.deleteProperty(document, "execCommand");
  });

  it("dois cliques no X de um destinatário tiram só ele, e não o que veio para o lugar", () => {
    const { aoEnviar } = abrir({ ...SUGERIDO, para: ["a@orgao-a.exemplo.com.br", "b@orgao-a.exemplo.com.br", "c@orgao-a.exemplo.com.br"] });
    fireEvent.click(screen.getByRole("button", { name: "Remover a@orgao-a.exemplo.com.br" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover b@orgao-a.exemplo.com.br" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(aoEnviar.mock.calls[0][0].para).toEqual(["b@orgao-a.exemplo.com.br", "c@orgao-a.exemplo.com.br"]);
  });
});

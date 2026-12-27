import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AncorasDocusign from "./AncorasDocusign";
import { ApiErro, type ProgressoAoBaixar, type ProgressoDoEnvio } from "./api";
import { demorar, sairDaVista } from "./arquivosTeste";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { apiForm, baixarArquivoForm } = vi.hoisted(() => ({ apiForm: vi.fn(), baixarArquivoForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), apiForm, baixarArquivoForm }));

const PAGINAS = [
  { pagina: 1, motivo: "nome", papeis: ["fiscal", "supervisor"] },
  { pagina: 2, motivo: "diario", papeis: ["fiscal", "supervisor", "executora"] },
  { pagina: 3, motivo: null, papeis: [] },
];
const pdf = (nome: string) => new File(["%PDF-1.4"], nome, { type: "application/pdf" });

async function analisado() {
  apiForm.mockResolvedValue({ paginas: PAGINAS });
  render(<AncorasDocusign />);
  fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });
  fireEvent.change(screen.getByLabelText("Fiscal do órgão"), { target: { value: "Ana Souza" } });
  fireEvent.click(screen.getByRole("button", { name: "Ver as páginas com âncora" }));
  await screen.findByText("2 com âncora");
}

describe("AncorasDocusign", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); baixarArquivoForm.mockReset(); });

  it("formulário com os cinco papéis, a opção de conferência e o botão de baixar", () => {
    render(<AncorasDocusign />);
    for (const r of ["Fiscal do órgão", "Supervisor (supervisora)", "Responsável técnico da executora", "Segundo responsável da executora",
      "Superior imediato do fiscal"]) {
      expect(screen.getByLabelText(r)).toBeTruthy();
    }
    expect(screen.getByLabelText(/Mostrar âncoras/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Baixar PDF com âncoras/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/anchor/i);
  });

  it("lista as páginas com e sem âncora, com o motivo e os papéis", async () => {
    await analisado();
    const form = apiForm.mock.calls[0][1] as FormData;
    expect(apiForm.mock.calls[0][0]).toBe("/api/ancoras-docusign/paginas");
    expect(form.getAll("arquivos")).toHaveLength(2);
    expect(JSON.parse(form.get("papeis") as string)).toEqual({ fiscal: "Ana Souza" });
    const linhas = screen.getAllByRole("row");
    expect(within(linhas[1]).getByText("Nome impresso")).toBeTruthy();
    expect(within(linhas[1]).getByText("Fiscal, Supervisor")).toBeTruthy();
    expect(within(linhas[2]).getByText("Diário de Obra (rodapé)")).toBeTruthy();
    // a pagina sem ancora fica na mesma tabela, em ordem, com traco no lugar do motivo
    expect(screen.getByText("1 sem âncora")).toBeTruthy();
    expect(within(linhas[3]).getAllByText("—")).toHaveLength(2);
    expect(screen.getByLabelText("Pôr âncoras no rodapé da página 3")).toBeTruthy();
  });

  it("marcar e desmarcar páginas vão no download, e a tela acompanha", async () => {
    await analisado();
    fireEvent.click(screen.getByLabelText("Manter a âncora da página 1"));
    fireEvent.click(screen.getByLabelText("Pôr âncoras no rodapé da página 3"));
    expect(screen.getByText("2 com âncora")).toBeTruthy();       // sai a 1, entra a 3
    expect(screen.getByText("Rodapé (marcada por você)")).toBeTruthy();
    expect(screen.getByLabelText("Restaurar a âncora da página 1")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Mostrar âncoras/));
    fireEvent.click(screen.getByRole("button", { name: /Baixar PDF com âncoras/ }));
    await waitFor(() => expect(baixarArquivoForm).toHaveBeenCalled());
    const [caminho, dados] = baixarArquivoForm.mock.calls[0] as [string, FormData];
    expect(caminho).toBe("/api/ancoras-docusign/pdf");
    expect(JSON.parse(dados.get("marcar") as string)).toEqual([3]);
    expect(JSON.parse(dados.get("desmarcar") as string)).toEqual([1]);
    expect(dados.get("mostrar")).toBe("true");
  });

  it("durante o download, só o botão de baixar mostra que está trabalhando", async () => {
    let terminar: () => void = () => {};
    baixarArquivoForm.mockReturnValue(new Promise<void>(r => { terminar = r; }));
    render(<AncorasDocusign />);
    fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: [pdf("a.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: /Baixar PDF com âncoras/ }));
    expect(await screen.findByRole("button", { name: /Montando o PDF…/ })).toBeTruthy();
    expect(screen.queryByText("Lendo o pacote…")).toBeNull();
    expect(screen.getByRole("button", { name: "Ver as páginas com âncora" })).toBeTruthy();
    terminar();
    await waitFor(() => expect(screen.getByRole("button", { name: /Baixar PDF com âncoras/ })).toBeTruthy());
  });

  it("mostra a recusa do servidor em português", async () => {
    apiForm.mockRejectedValue(new ApiErro(413, "Arquivo acima do limite de 40 MB"));
    render(<AncorasDocusign />);
    fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: [pdf("a.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Ver as páginas com âncora" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Arquivo acima do limite de 40 MB");
  });

  it("avisa o nome que sobrou na linha de assinatura e o nome impresso com pouca âncora (#1024)", async () => {
    apiForm.mockResolvedValue({ paginas: [
      { pagina: 1, motivo: "nome", papeis: ["fiscal"], sobras: ["Gina Rocha"], impressos: ["fiscal"] },
      { pagina: 2, motivo: null, papeis: [], sobras: [], impressos: ["fiscal"] },
      { pagina: 3, motivo: null, papeis: [], sobras: [], impressos: ["fiscal"] },
      { pagina: 4, motivo: "nome", papeis: ["executora"], sobras: ["Gina Rocha"], impressos: ["executora"] },
    ] });
    render(<AncorasDocusign />);
    fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: [pdf("a.pdf")] } });
    fireEvent.change(screen.getByLabelText("Fiscal do órgão"), { target: { value: "Ana Souza" } });
    fireEvent.change(screen.getByLabelText("Responsável técnico da executora"), { target: { value: "Eduardo Mota" } });
    fireEvent.change(screen.getByLabelText("Superior imediato do fiscal"), { target: { value: "Davi Prado" } });
    fireEvent.click(screen.getByRole("button", { name: "Ver as páginas com âncora" }));
    expect(await screen.findByText("Fiscal do órgão: o nome está impresso em 3 páginas e só 1 recebeu a âncora.")).toBeTruthy();
    expect(screen.getByText("Superior imediato do fiscal: o nome informado não aparece impresso no pacote. Confira a grafia como está no documento.")).toBeTruthy();
    expect(screen.getByText("Gina Rocha está na linha de assinatura (2 páginas) e fica sem âncora: informe o nome no papel de quem assina.")).toBeTruthy();
    expect(screen.queryByText(/Responsável técnico da executora:/)).toBeNull();
    // a pessoa poe o rodape nas paginas 2 e 3: o aviso do fiscal some
    fireEvent.click(screen.getByLabelText("Pôr âncoras no rodapé da página 2"));
    fireEvent.click(screen.getByLabelText("Pôr âncoras no rodapé da página 3"));
    expect(screen.queryByText(/Fiscal do órgão: o nome está impresso/)).toBeNull();
  });

  it("uma ação principal por vez: ver as páginas antes da leitura, baixar o PDF depois (#1012)", async () => {
    render(<AncorasDocusign />);
    const cheios = () => [...document.querySelectorAll(".k-botao--cheio")].map(b => b.textContent);
    expect(cheios()).toEqual(["Ver as páginas com âncora"]);
    cleanup();
    await analisado();
    expect(cheios()).toEqual(["Baixar PDF com âncoras"]);
    expect(screen.getByRole("button", { name: "Ler de novo" })).toBeTruthy();
    // a lista mostra os PDFs na ordem em que serão juntados, cada um com o Tirar
    const lista = screen.getByRole("list", { name: "PDFs do pacote, na ordem em que serão juntados" });
    expect(within(lista).getAllByRole("listitem").map(li => li.textContent)).toEqual(["1a.pdfTirar", "2b.pdfTirar"]);
    // mudou o nome: a leitura perde o sentido e o principal volta a ser ver as páginas
    fireEvent.change(screen.getByLabelText("Fiscal do órgão"), { target: { value: "Ana Souza Lima" } });
    expect(cheios()).toEqual(["Ver as páginas com âncora"]);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("pacote sem âncora nenhuma é avisado", async () => {
    apiForm.mockResolvedValue({ paginas: [{ pagina: 1, motivo: null, papeis: [], sobras: [], impressos: [] }] });
    render(<AncorasDocusign />);
    fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: [pdf("a.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Ver as páginas com âncora" }));
    expect(await screen.findByText("Nenhuma página recebeu âncora: o PDF sairia sem campo de assinatura no DocuSign.")).toBeTruthy();
  });
});

// Montar o PDF de um pacote grande leva perto de um minuto (#1093): a tela diz o que esta' fazendo e o fim, tambem a quem
// ja' saiu dela.
describe("AncorasDocusign: o retorno de ler e de montar", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); baixarArquivoForm.mockReset(); });

  const pagina = (dentro = true) => <ProvedorMensagens>{dentro ? <AncorasDocusign /> : <p>Outra página</p>}</ProvedorMensagens>;
  const escolher = (...nomes: string[]) =>
    fireEvent.change(screen.getByLabelText("Escolher PDFs", { selector: "input" }), { target: { files: nomes.map(pdf) } });
  const botao = (name: string | RegExp) => screen.getByRole("button", { name });
  /** O servidor que responde quando o teste manda, com o andamento. */
  function pendente<P, R>(falso: typeof apiForm, vez: number) {
    let responder!: (r: R) => void, recusar!: (e: unknown) => void, andar!: (p: P) => void;
    falso.mockImplementationOnce((...args: unknown[]) => new Promise<R>((ok, erro) => { responder = ok; recusar = erro; andar = args[vez] as (p: P) => void; }));
    return { responde: (r: R) => act(async () => { responder(r); }), recusa: (e: unknown) => act(async () => { recusar(e); }), anda: (p: P) => act(() => { andar(p); }) };
  }

  it("ler o pacote: a porcentagem do que sobe, com a barra, e depois “Lendo o pacote…”", async () => {
    const s = pendente<ProgressoDoEnvio, { paginas: typeof PAGINAS }>(apiForm, 2);
    render(pagina());
    escolher("a.pdf", "b.pdf");
    fireEvent.click(botao("Ver as páginas com âncora"));
    const ler = botao("Enviando…");
    expect(ler.getAttribute("aria-busy")).toBe("true");
    expect((ler as HTMLButtonElement).disabled).toBe(false);          // quem age mantem a cor e o foco
    s.anda({ enviados: 4, total: 10 });
    expect(ler.textContent).toBe("Enviando… 40%");
    await demorar();
    expect(screen.getByRole("progressbar", { name: "Envio dos arquivos" }).getAttribute("aria-valuenow")).toBe("40");
    s.anda({ enviados: 10, total: 10 });
    expect(ler.textContent).toBe("Lendo o pacote…");
    fireEvent.click(ler);
    expect(apiForm).toHaveBeenCalledTimes(1);
    await s.responde({ paginas: PAGINAS });
    expect(screen.getByText("2 com âncora")).toBeTruthy();
    await sairDaVista();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("montar: “Montando o PDF…” até o arquivo começar a chegar, e no fim “Baixado” com o pacote que foi nele", async () => {
    const s = pendente<ProgressoAoBaixar, string>(baixarArquivoForm, 3);
    render(pagina());
    escolher("13ª medição - Rodovia Obra Própria.pdf", "fotos.pdf");
    fireEvent.click(botao("Baixar PDF com âncoras"));
    const montar = botao("Montando o PDF…");
    fireEvent.click(montar);
    expect(baixarArquivoForm).toHaveBeenCalledTimes(1);
    expect(baixarArquivoForm.mock.calls[0][2]).toBe("13ª medição - Rodovia Obra Própria com âncoras.pdf");
    s.anda({ recebidos: 1, total: 10 });
    expect(montar.textContent).toBe("Baixando…");
    await s.responde("pacote-com-ancoras.pdf");
    const fim = await screen.findByRole("status");
    expect(fim.textContent).toBe("Baixado: pacote-com-ancoras.pdf13ª medição - Rodovia Obra Própria.pdf e mais 1");
    expect(botao("Baixar PDF com âncoras")).toBe(montar);
  });

  it("a recusa ao montar fica no cartão, e “Tentar novamente” manda o que está na tela agora; mudou o pacote, ela sai", async () => {
    apiForm.mockResolvedValue({ paginas: PAGINAS });
    render(pagina());
    escolher("a.pdf");
    fireEvent.click(botao("Ver as páginas com âncora"));
    await screen.findByText("2 com âncora");
    baixarArquivoForm.mockRejectedValue(new ApiErro(422, "Nenhuma página recebeu âncora"));
    fireEvent.click(botao("Baixar PDF com âncoras"));
    const falha = await screen.findByRole("alert");
    expect(falha.className).toBe("k-falha");
    expect(falha.textContent).toContain("Não foi possível baixar. Nenhuma página recebeu âncora.");
    fireEvent.click(screen.getByLabelText("Pôr âncoras no rodapé da página 3"));
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(botao("Montando o PDF…"));
    expect(JSON.parse((baixarArquivoForm.mock.lastCall![1] as FormData).get("marcar") as string)).toEqual([3]);
    await screen.findByRole("alert");
    fireEvent.change(screen.getByLabelText("Fiscal do órgão"), { target: { value: "Ana Souza" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("quem saiu da página fica sabendo que o PDF não veio, e pode tentar de novo dali", async () => {
    const s = pendente<ProgressoAoBaixar, string>(baixarArquivoForm, 3);
    const { rerender } = render(pagina());
    escolher("a.pdf");
    fireEvent.click(botao("Baixar PDF com âncoras"));
    rerender(pagina(false));
    await s.recusa(new ApiErro(0, "Sem conexão com o servidor."));
    const falha = await screen.findByRole("alert");
    expect(falha.textContent).toContain("Não foi possível baixar a com âncoras.pdfSem conexão com o servidor.");
    baixarArquivoForm.mockResolvedValueOnce("pacote-com-ancoras.pdf");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: pacote-com-ancoras.pdf")).toBeTruthy();
  });

  it("o arquivo que não é PDF é dito pelo nome; o PDF solto junto entra, e a frase sai no próximo", () => {
    render(pagina());
    const soltar = (...files: File[]) => fireEvent.drop(screen.getByLabelText("Escolher PDFs", { selector: "input" }).closest("label")!, { dataTransfer: { files } });
    soltar(new File(["x"], "ata.docx"), pdf("a.pdf"), new File(["x"], "fotos.zip"));
    expect(screen.getByRole("alert").textContent).toBe("Somente PDF: ata.docx, fotos.zip");
    expect(screen.getByRole("list", { name: /PDFs do pacote/ }).textContent).toBe("1a.pdfTirar");
    soltar(pdf("b.pdf"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a conexão que cai com o pacote todo entregue: ler não grava nada, e a frase não manda conferir se entrou", async () => {
    const s = pendente<ProgressoDoEnvio, { paginas: typeof PAGINAS }>(apiForm, 2);
    render(pagina());
    escolher("a.pdf");
    fireEvent.click(botao("Ver as páginas com âncora"));
    s.anda({ enviados: 8, total: 8 });
    await s.recusa(new ApiErro(0, "Sem conexão com o servidor."));
    expect((await screen.findByRole("alert")).textContent).toBe("Sem conexão com o servidor.Tentar novamente");
  });

  it.each([["a conexão caiu", new ApiErro(0, "Sem conexão com o servidor.")], ["o PDF foi recusado", new ApiErro(422, "PDF inválido")]])(
    "quem saiu no meio da leitura não é avisado de um envio que não existe: %s", async (_caso, erro) => {
      let acabar!: (e: unknown) => void;
      apiForm.mockImplementation((_c: string, _d: FormData, p: (x: ProgressoDoEnvio) => void) => new Promise((_ok, nao) => { p({ enviados: 4, total: 4 }); acabar = nao; }));
      const { rerender } = render(<ProvedorMensagens><AncorasDocusign /></ProvedorMensagens>);
      fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [pdf("contrato.pdf")] } });
      fireEvent.click(await screen.findByRole("button", { name: "Ver as páginas com âncora" }));
      rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
      await act(async () => acabar(erro));
      expect(document.querySelector(".k-toast")).toBeNull();
    });

  it("o pacote que muda durante a leitura: as páginas do anterior não aparecem", async () => {
    const s = pendente<ProgressoDoEnvio, { paginas: typeof PAGINAS }>(apiForm, 2);
    render(pagina());
    escolher("a.pdf");
    fireEvent.click(botao("Ver as páginas com âncora"));
    escolher("b.pdf");
    await s.responde({ paginas: PAGINAS });
    expect(screen.queryByRole("table")).toBeNull();
    expect(botao("Ver as páginas com âncora")).toBeTruthy();
  });
});

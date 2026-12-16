import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AncorasDocusign from "./AncorasDocusign";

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
    const { ApiErro } = await import("./api");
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

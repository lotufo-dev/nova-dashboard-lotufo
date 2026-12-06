import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { CartasDaMedicao, usaCartas, type CartaDoPasso, type CartaMontada, type EstadoCartas } from "./CartasDaMedicao";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm, baixarArquivoJson } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivoJson: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivoJson }));

// Issue #953 (parte B): o bloco "Cartas" do passo Planilha e carta. Obra, orgao e numeros inventados; as respostas imitam
// GET /api/medicoes/{id}/cartas (`cartas_medicao.estado`).
const MONTADA: CartaMontada = { id: 41, origem: "montada", numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", data: "2026-12-06", paginas: 12,
  montada_em: "2026-12-06T13:00:00Z", assinada: false, assinada_em: null, desatualizada: false };
const carta = (papel: string, rotulo: string, extra: Partial<CartaDoPasso> = {}): CartaDoPasso => ({ papel, rotulo, data: "2026-12-06",
  destinatario: ["À Secretaria de Exemplo"], ac: ["Sr. Fiscal Exemplo"], referencia: "Contrato 045/2025", assunto: `${rotulo} da 13ª medição`,
  vocativo: "Prezados,", corpo: "Encaminhamos a 13ª medição.", numero_oficio: null, na_carta: null, montada: null, faltam: [], ...extra });
const ESTADO: EstadoCartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: true, carta_da_versao: false, com_envio: true, pronta: null,
  cartas: [carta("medicao", "Carta da medição", { montada: MONTADA, numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026",
    faltam: [{ rotulo: "Memória de cálculo", exigido: true }, { rotulo: "Croqui de localização", exigido: false }] }),
  carta("reajuste", "Carta do reajuste")],
  arquivos: [{ tipo: "planilha_pdf", rotulo: "PDF da planilha", ext: "pdf",
    atual: { id: 8, nome: "planilha.pdf", tamanho: 2048, usuario: "Engenharia", criado_em: "2026-12-06T12:00:00Z", desatualizado: false } },
  { tipo: "reajuste_xlsx", rotulo: "Planilha de reajuste", ext: "xlsx", atual: null }] };

const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const pdf = (nome: string) => new File(["%PDF-1.4"], nome, { type: "application/pdf" });
function montar(e: EstadoCartas = ESTADO, editavel = true) {
  const aoMudar = vi.fn();
  render(<ProvedorMensagens><CartasDaMedicao e={e} editavel={editavel} aoMudar={aoMudar} /></ProvedorMensagens>);
  return aoMudar;
}
const arquivo = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

describe("Cartas da medição (#953)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivoJson.mockReset(); });

  it("usaCartas: só a medição que envia pelo sistema e não tem a carta assinada na versão", () => {
    expect(usaCartas(ESTADO)).toBe(true);
    expect(usaCartas({ ...ESTADO, carta_da_versao: true })).toBe(false);
    expect(usaCartas({ ...ESTADO, com_envio: false })).toBe(false);
    expect(usaCartas(null)).toBe(false);
  });

  it("a tabela das cartas: nº, situação e ações; o que falta e é exigido avisa; os arquivos da planilha com Anexar, Trocar e Remover", () => {
    montar();
    const linhas = within(screen.getByRole("table", { name: "Cartas da medição" })).getAllByRole("row").slice(1);
    expect(linhas.map(l => [...l.querySelectorAll("th, td")].slice(0, 3).map(texto))).toEqual([
      ["Carta da medição", "CT/404/LT/2026", "Sem assinatura"], ["Carta do reajuste", "—", "Não montada"]]);
    expect(within(linhas[0]).getByRole("link", { name: "Baixar carta da medição" }).getAttribute("href")).toBe("/api/medicoes/5/cartas/41/montado");
    expect(within(linhas[0]).getByRole("button", { name: "Montar de novo" })).toBeTruthy();
    expect(within(linhas[0]).getByRole("button", { name: "Anexar carta da medição assinada" })).toBeTruthy();
    expect(within(linhas[1]).getByRole("button", { name: "Montar PDF" })).toBeTruthy();
    expect(within(linhas[1]).queryByRole("button", { name: /assinada/ })).toBeNull();
    expect(screen.getByText("Carta da medição sem memória de cálculo")).toBeTruthy();
    expect(screen.queryByText(/sem croqui/)).toBeNull();                     // nao exigido: nao avisa
    expect(screen.getByText("planilha.pdf · 2 KB")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar PDF da planilha" }).getAttribute("href")).toBe("/api/medicoes/5/planilha-arquivos/8");
    expect(screen.getByRole("button", { name: "Trocar PDF da planilha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Anexar Planilha de reajuste" })).toBeTruthy();
  });

  it("as situações: assinada baixa o assinado; desatualizada pede montar de novo", () => {
    montar({ ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...MONTADA, assinada: true, assinada_em: "2026-12-06T14:00:00Z" } }),
      carta("reajuste", "Carta do reajuste", { montada: { ...MONTADA, id: 42, desatualizada: true } })] });
    const linhas = within(screen.getByRole("table", { name: "Cartas da medição" })).getAllByRole("row").slice(1);
    expect(linhas.map(l => texto(l.querySelectorAll("td")[1]))).toEqual(["Assinada", "Desatualizada"]);
    expect(within(linhas[0]).getByRole("link", { name: "Baixar carta da medição assinada" }).getAttribute("href")).toBe("/api/medicoes/5/cartas/41/assinado");
  });

  it("anexar a carta assinada sobe o arquivo na rota do papel e devolve o estado novo à página", async () => {
    apiForm.mockResolvedValue(ESTADO);
    const aoMudar = montar();
    fireEvent.click(screen.getByRole("button", { name: "Anexar carta da medição assinada" }));
    await act(async () => { fireEvent.change(arquivo(), { target: { files: [pdf("assinada.pdf")] } }); });
    expect(apiForm.mock.calls[0][0]).toBe("/api/medicoes/5/cartas/medicao/assinada");
    expect(((apiForm.mock.calls[0][1] as FormData).get("arquivo") as File).name).toBe("assinada.pdf");
    expect(aoMudar).toHaveBeenCalledWith(ESTADO);
    expect(await screen.findByText("Carta assinada anexada.")).toBeTruthy();
  });

  it("anexar a planilha de reajuste manda o tipo e aceita só .xlsx; a recusa do servidor aparece no bloco", async () => {
    apiForm.mockRejectedValue(new ApiErro(422, "A planilha de reajuste é um .xlsx"));
    const aoMudar = montar();
    fireEvent.click(screen.getByRole("button", { name: "Anexar Planilha de reajuste" }));
    expect(arquivo().accept).toBe(".xlsx");
    await act(async () => { fireEvent.change(arquivo(), { target: { files: [new File(["PK"], "reajuste.xlsx")] } }); });
    expect(apiForm.mock.calls[0][0]).toBe("/api/medicoes/5/planilha-arquivos");
    expect((apiForm.mock.calls[0][1] as FormData).get("tipo")).toBe("reajuste_xlsx");
    expect(screen.getByText(/A planilha de reajuste é um \.xlsx/)).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("remover o arquivo da planilha", async () => {
    api.mockResolvedValue(ESTADO);
    const aoMudar = montar();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remover PDF da planilha" })); });
    const confirma = screen.queryByRole("button", { name: /^Remover$|^Confirmar$/ });
    if (confirma) await act(async () => { fireEvent.click(confirma); });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/planilha-arquivos/8/remover", { method: "POST", body: "{}" }));
    expect(aoMudar).toHaveBeenCalledWith(ESTADO);
  });

  it("Montar PDF: o texto para conferir, o nº obrigatório, o aviso do nº já usado sem travar, e a montagem com o que foi editado", async () => {
    api.mockImplementation(async (url: string) => {
      if (url.includes("/cartas/numero")) return { numero_oficio: "CT-405-LT-2026", na_carta: "CT/405/LT/2026", usos: ["carta da 12ª medição (045/2025)"] };
      if (url.endsWith("/cartas/reajuste/montar")) return { ...ESTADO, numero_oficio: "CT-405-LT-2026" };
      throw new Error(`sem resposta: ${url}`);
    });
    const aoMudar = montar();
    const linhas = within(screen.getByRole("table", { name: "Cartas da medição" })).getAllByRole("row").slice(1);
    fireEvent.click(within(linhas[1]).getByRole("button", { name: "Montar PDF" }));
    const janela = screen.getByRole("dialog");
    expect(texto(within(janela).getByRole("heading", { level: 2 }))).toBe("Montar carta do reajuste");
    expect((within(janela).getByLabelText(/Assunto/) as HTMLInputElement).value).toBe("Carta do reajuste da 13ª medição");
    expect((within(janela).getByLabelText(/Data/) as HTMLInputElement).value).toBe("2026-12-06");

    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Montar PDF" })); });
    expect(within(janela).getByText("Informe o nº da carta.")).toBeTruthy();
    expect(api.mock.calls.some(([u]) => String(u).endsWith("/montar"))).toBe(false);

    fireEvent.change(within(janela).getByLabelText(/Nº da carta/), { target: { value: "405" } });
    await waitFor(() => expect(within(janela).getByText("Nº CT/405/LT/2026 já usado")).toBeTruthy());
    expect(within(janela).getByText("carta da 12ª medição (045/2025)")).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText(/Texto/), { target: { value: "Texto corrigido." } });
    fireEvent.change(within(janela).getByLabelText(/A\/C/), { target: { value: "Sra. Fiscal Exemplo\n\n" } });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Montar PDF" })); });
    const pedido = api.mock.calls.find(([u]) => String(u).endsWith("/cartas/reajuste/montar"))!;
    expect(pedido[1].method).toBe("POST");
    expect(JSON.parse(pedido[1].body)).toEqual({ numero_oficio: "405", data: "2026-12-06", destinatario: ["À Secretaria de Exemplo"],
      ac: ["Sra. Fiscal Exemplo"], referencia: "Contrato 045/2025", assunto: "Carta do reajuste da 13ª medição", vocativo: "Prezados,", corpo: "Texto corrigido." });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Carta CT/405/LT/2026.")).toBeTruthy();
  });

  it("Montar de novo a carta assinada: a data de hoje, o aviso de que a assinatura deixa de valer; Baixar prévia baixa só a carta", async () => {
    api.mockResolvedValue({ numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] });
    baixarArquivoJson.mockResolvedValue(undefined);
    // Q13: a carta montada em 01/12 e remontada hoje sai com a data de hoje (a sugerida), nao a da montagem anterior
    montar({ ...ESTADO, cartas: [carta("medicao", "Carta da medição", { numero_oficio: "CT-404-LT-2026",
      montada: { ...MONTADA, data: "2026-12-01", assinada: true } })] });
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = screen.getByRole("dialog");
    expect((within(janela).getByLabelText("Data") as HTMLInputElement).value).toBe("2026-12-06");
    expect(within(janela).getByText("A carta assinada deixa de valer: o PDF novo precisa ser assinado de novo.")).toBeTruthy();
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Baixar prévia" })); });
    expect(baixarArquivoJson.mock.calls[0][0]).toBe("/api/medicoes/5/cartas/medicao/previa");
    expect(JSON.parse(baixarArquivoJson.mock.calls[0][1]).numero_oficio).toBe("CT-404-LT-2026");
    fireEvent.click(within(janela).getByRole("button", { name: "Descartar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("obra sem texto cadastrado (Q14): o aviso e a carta pronta, anexada na rota própria", async () => {
    apiForm.mockResolvedValue({ ...ESTADO, cadastrado: false });
    montar({ ...ESTADO, cadastrado: false, aviso: "Texto da carta não cadastrado para esta obra", cartas: [], arquivos: [] });
    expect(screen.getByText("Texto da carta não cadastrado para esta obra")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Cartas da medição" })).toBeNull();
    expect(screen.getByText("faltando")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Anexar" }));
    await act(async () => { fireEvent.change(arquivo(), { target: { files: [pdf("carta.pdf")] } }); });
    expect(apiForm.mock.calls[0][0]).toBe("/api/medicoes/5/cartas/pronta");
  });

  it("quem só consulta vê as cartas e baixa, sem botão", () => {
    montar(ESTADO, false);
    expect(screen.getByRole("table", { name: "Cartas da medição" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar carta da medição" })).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

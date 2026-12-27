import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { FrcConsorcio } from "./Frc";
import { ItensEnvio } from "./NotasAEnviar";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));
const DESATUALIZADA = "As notas mudaram depois desta FRC: gere de novo na etapa 3 (Nota fiscal) antes de baixar";
// o passo mora dentro da Moldura, que traz o provedor da mensagem flutuante
const montar = (el: ReactElement) => render(<ProvedorMensagens>{el}</ProvedorMensagens>);

const item = (empresa: string, municipio: string, extra: Record<string, unknown> = {}) => ({
  chave: `${empresa}-${municipio}`, empresa, municipio, esperado_centavos: 100000000, situacao: "falta", documento_id: null,
  nome: null, numero: null, problema: null, valores: null, ...extra });
const anexada = (empresa: string, municipio: string, numero: string) => item(empresa, municipio, {
  situacao: "anexada", documento_id: 1, nome: "x.pdf", numero,
  valores: { bruto: 100000000, inss: 4000000, irrf: 1000000, iss: 2000000, retencoes: 7000000, liquido: 93000000 } });

describe("FRC do consórcio (passo Notas)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

  it("incompleta: o que falta, a nota lida com o nº, a que não conta, o número sugerido e a geração travada", async () => {
    api.mockResolvedValue({
      disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, completa: false, ultima: 21, sugerido: 22,
      itens: [anexada("Construtora Alfa", "Várzea Grande", "2026204"), item("Construtora Beta", "Várzea Grande")],
      nao_lidas: [{ documento_id: 9, nome: "NFSE 2026205 - ALFA.pdf", motivo: "sem-numero" }], sobras: [],
      bloqueio: "Falta 1 nota: Construtora Beta · Várzea Grande", frc: null, assinada: false });
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    const cartao = await screen.findByRole("region", { name: "Fatura do consórcio" });
    const marcos = within(cartao).getByRole("list", { name: "Situação da fatura" });
    expect(within(marcos).getAllByRole("listitem").map(l => l.textContent)).toEqual(
      ["Notas das 2 consorciadas 1 de 2", "FRC gerada: falta", "FRC assinada: falta"]);
    const [, alfa, beta, naoLida] = within(screen.getByRole("table", { name: "Notas das consorciadas" })).getAllByRole("row");
    expect(within(alfa).getByText("Nota 2026204")).toBeTruthy();
    expect(within(alfa).queryByText("anexada")).toBeNull();     // a que chegou não leva selo (protótipo)
    expect(within(beta).getByText("aguardando").className).toContain("k-selo--alerta");
    expect(naoLida.className).toContain("k-tabela__linha--cancelada");
    expect(within(naoLida).getByText("não conta: nota sem número (rascunho?)")).toBeTruthy();
    expect((screen.getByLabelText("Número da FRC") as HTMLInputElement).value).toBe("22");
    expect(screen.getByText("sugerido")).toBeTruthy();
    // o bloqueio do servidor diz por que nao gera
    expect(screen.getByText("Falta 1 nota: Construtora Beta · Várzea Grande")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Gerar a FRC" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("link", { name: "Baixar PDF" })).toBeNull();
    expect(screen.queryByText("assinada")).toBeNull();
  });

  const gerada = (desatualizada: boolean) => ({
    disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, completa: true, ultima: 22, sugerido: 22,
    itens: [anexada("Lotufo", "Cuiabá", "2284")], nao_lidas: [], sobras: [], bloqueio: null, assinada: false,
    frc: { numero: 22, data_geracao: "2026-10-09", gerada_em: "", gerada_por: "Engenharia", bruto_centavos: 1200000000,
           liquido_centavos: 1100000000, desatualizada } });

  it("a impressão que sobra diz se é outra via da nota que vale ou se nenhuma nota esperada corresponde", async () => {
    const sobra = (documento_id: number, numero: string, mesma_nota: boolean) => ({ documento_id, nome: `${numero}.pdf`, numero, empresa: "Lotufo", mesma_nota });
    api.mockResolvedValue({ ...gerada(false), sobras: [sobra(8, "2284", true), sobra(9, "2285", false)] });
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    const [via, outra] = within(await screen.findByRole("table", { name: "Notas das consorciadas" })).getAllByRole("row").slice(2);
    expect(within(via).getByText("outra impressão da mesma nota")).toBeTruthy();
    expect(within(outra).getByText("não corresponde a nenhuma nota esperada")).toBeTruthy();
  });

  it("FRC assinada no envio ganha o selo e o marco", async () => {
    api.mockResolvedValue({ ...gerada(false), assinada: true });
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    expect((await screen.findByText("assinada")).className).toContain("k-selo--bom");
    expect(screen.getByText("FRC assinada").textContent).toBe("FRC assinada: feito");
  });

  it("FRC gerada: gerar novamente e os dois arquivos, cada um com o seu link", async () => {
    api.mockResolvedValue(gerada(false));
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    expect((await screen.findByRole("button", { name: "Gerar novamente" }) as HTMLButtonElement).disabled).toBe(false);
    expect(["Baixar PDF", "Baixar planilha"].map(name => screen.getByRole("link", { name }).getAttribute("href")))
      .toEqual(["/api/medicoes/7/frc/pdf", "/api/medicoes/7/frc/xlsx"]);
    expect(screen.getByText(/00022/).closest("p")!.textContent).toContain("gerada em 09/10/2026 por Engenharia");
  });

  it("baixar diz “Baixando…” no clique, ignora o segundo e, no fim, “Baixado” com o nome do servidor; o arquivo ao lado não muda", async () => {
    api.mockResolvedValue(gerada(false));
    let entregar!: (nome: string) => void;
    baixarArquivo.mockReturnValue(new Promise<string>(ok => { entregar = ok; }));
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    const pdf = await screen.findByRole("link", { name: "Baixar PDF" });
    fireEvent.click(pdf);
    expect(pdf.textContent).toBe("Baixando…");
    fireEvent.click(pdf);
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([["/api/medicoes/7/frc/pdf", "FRC 22.pdf"]]);
    expect(screen.getByRole("link", { name: "Baixar planilha" })).toBeTruthy();
    await act(async () => { entregar("FRC 22 - CONSÓRCIO ALFA-BETA (3ª MEDIÇÃO).pdf"); });
    expect(await screen.findByText("Baixado: FRC 22 - CONSÓRCIO ALFA-BETA (3ª MEDIÇÃO).pdf")).toBeTruthy();
    expect(pdf.textContent).toBe("Baixar PDF");
  });

  it("gerar manda o número e a mensagem confirma", async () => {
    api.mockResolvedValueOnce({ ...gerada(false), frc: null }).mockResolvedValueOnce(gerada(false));
    const aoMudar = vi.fn();
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={aoMudar} />);
    fireEvent.change(await screen.findByLabelText("Número da FRC"), { target: { value: "0x22" } });
    fireEvent.click(screen.getByRole("button", { name: "Gerar a FRC" }));
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("/api/medicoes/7/frc", expect.objectContaining({
      method: "POST", body: JSON.stringify({ numero: 22 }) })));
    expect(await screen.findByText("FRC nº 22 gerada.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("gerar novamente com a assinada valendo e nada diferente: diz que nada mudou e que ela continua valendo", async () => {
    api.mockResolvedValueOnce({ ...gerada(false), assinada: true }).mockResolvedValueOnce({ ...gerada(false), assinada: true, mantida: true });
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novamente" }));
    expect(await screen.findByText("Nada mudou na FRC nº 22.")).toBeTruthy();
    expect(screen.getByText("A assinada continua valendo.")).toBeTruthy();
    expect(screen.getByText("FRC assinada").textContent).toBe("FRC assinada: feito");
  });

  it("issue #169: FRC desatualizada não oferece download", async () => {
    api.mockResolvedValue(gerada(true));
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    expect(await screen.findByText("As notas foram alteradas depois desta FRC: gere novamente.")).toBeTruthy();
    expect(screen.getByText("desatualizada").className).toContain("k-selo--alerta");
    expect(screen.queryByRole("link", { name: "Baixar PDF" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Baixar planilha" })).toBeNull();
  });

  it("issue #169: a FRC que ficou desatualizada depois de a tela carregar: o motivo na mensagem, e a tela relê", async () => {
    api.mockResolvedValueOnce(gerada(false)).mockResolvedValueOnce(gerada(true));
    baixarArquivo.mockRejectedValue(new ApiErro(409, DESATUALIZADA));
    const aoMudar = vi.fn();
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("link", { name: "Baixar PDF" }));
    const falha = await screen.findByRole("alert");
    expect(falha.textContent).toContain("Não foi possível baixar FRC 22.pdf");
    expect(falha.textContent).toContain(DESATUALIZADA);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Baixar PDF" })).toBeNull());
    expect(api).toHaveBeenCalledTimes(2);
    expect(aoMudar.mock.calls).toEqual([[{ gravou: false }]]);      // a pagina rele, e sabe que nada foi salvo aqui
  });

  // sem rede ou sem sessao nada mudou no servidor: a pagina relida falharia tambem
  it.each([["sem rede", 0, "Sem conexão com o servidor."], ["sessão vencida", 401, "Sessão expirada: entre novamente para continuar."]])(
    "download que não chega ao fim (%s) não mexe no resto da tela: o motivo e “Tentar novamente”, sem reler nada", async (_, status, motivo) => {
    api.mockResolvedValue(gerada(false));
    baixarArquivo.mockRejectedValueOnce(new ApiErro(status, motivo)).mockResolvedValueOnce("FRC 22.xlsx");
    const aoMudar = vi.fn();
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("link", { name: "Baixar planilha" }));
    const falha = await screen.findByRole("alert");
    expect(falha.textContent).toContain(`Não foi possível baixar FRC 22.xlsx${motivo}`);
    expect(api).toHaveBeenCalledTimes(1);
    expect(aoMudar).not.toHaveBeenCalled();
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: FRC 22.xlsx")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("quem só consulta vê a fatura e baixa, sem número nem gerar", async () => {
    api.mockResolvedValue(gerada(false));
    montar(<FrcConsorcio medicaoId={7} podeEditar={false} versao={0} aoMudar={() => {}} />);
    expect(await screen.findByRole("link", { name: "Baixar PDF" })).toBeTruthy();
    expect(screen.queryByLabelText("Número da FRC")).toBeNull();
    expect(screen.queryByRole("button", { name: /Gerar/ })).toBeNull();
    expect(document.querySelector(".k-soltar")).toBeNull();
  });

  it("a área de soltar própria lê as notas e avisa a FRC gerada; no passo Notas ela não se repete", async () => {
    api.mockResolvedValue({ ...gerada(false), frc: null });
    apiForm.mockResolvedValue({ frc_gerada: 22 });
    const { unmount } = montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    await screen.findByRole("region", { name: "Fatura do consórcio" });
    fireEvent.drop(document.querySelector(".k-soltar")!, { dataTransfer: { files: [new File(["x"], "n.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledWith("/api/medicoes/7/notas", expect.any(FormData)));
    expect((apiForm.mock.lastCall![1] as FormData).get("tipo_doc")).toBe("nfs");
    expect(await screen.findByText("FRC nº 22 gerada.")).toBeTruthy();
    unmount();
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} semSoltar />);
    await screen.findByRole("region", { name: "Fatura do consórcio" });
    expect(document.querySelector(".k-soltar")).toBeNull();
  });

  it("consórcio sem formulário: avisa que a geração não está disponível", async () => {
    api.mockResolvedValue({ disponivel: false, consorcio: "Consórcio Alfa-Beta",
                            motivo: "Geração da FRC ainda não disponível para este consórcio" });
    montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} />);
    expect((await screen.findByText(/ainda não disponível/)).textContent).toContain("Consórcio Alfa-Beta");
  });

  it("obra sem consórcio: nada aparece", async () => {
    api.mockResolvedValue({ disponivel: false, consorcio: null, motivo: null });
    const aoLer = vi.fn();
    const { container } = montar(<FrcConsorcio medicaoId={7} podeEditar versao={0} aoMudar={() => {}} aoLer={aoLer} />);
    await waitFor(() => expect(aoLer).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("FRC assinada no envio (etapa 4)", () => {
  it("o item que falta tem onde anexar", () => {
    render(<ItensEnvio aoMudar={() => {}} itens={[{ chave: "frc:7", rotulo: "FRC assinada", estado: "falta",
      detalhe: "Falta a FRC assinada", acao: "anexar_frc", medicao_id: 7 }]} />);
    expect(screen.getByLabelText("Anexar FRC assinada")).toBeTruthy();
    expect(screen.getByText(/Arraste a FRC assinada/)).toBeTruthy();
    cleanup();
  });

  it("issue #169: baixar a FRC gerada que ficou desatualizada mostra o motivo e recarrega", async () => {
    baixarArquivo.mockRejectedValue(new ApiErro(409, DESATUALIZADA));
    const aoMudar = vi.fn();
    render(<ItensEnvio aoMudar={aoMudar} itens={[{ chave: "frc:7", rotulo: "FRC assinada", estado: "falta",
      detalhe: "Falta a assinada", acao: "anexar_frc", medicao_id: 7, frc_gerada: 22 }]} />);
    const link = screen.getByRole("link", { name: "Baixar a FRC gerada (nº 22)" });
    expect(link.getAttribute("href")).toBe("/api/medicoes/7/frc/pdf");
    fireEvent.click(link);
    expect((await screen.findByRole("alert")).textContent).toContain(DESATUALIZADA);
    expect(baixarArquivo).toHaveBeenCalledWith("/api/medicoes/7/frc/pdf", "FRC.pdf");
    expect(aoMudar).toHaveBeenCalled();
    baixarArquivo.mockReset();
    cleanup();
  });
});

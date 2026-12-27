import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { demorar } from "./arquivosTeste";
import { CartasDaMedicao, useCartas, usaCartas, type CartaDoPasso, type CartaMontada, type EstadoCartas } from "./CartasDaMedicao";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { MS_PERGUNTA } from "./pedidoConferido";

const { api, apiForm, baixarArquivo, baixarArquivoJson } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn(), baixarArquivoJson: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo, baixarArquivoJson }));

// Issue #953 (parte B): o bloco "Cartas" do passo Planilha e carta. Obra, orgao e numeros inventados; as respostas imitam
// GET /api/medicoes/{id}/cartas (`cartas_medicao.estado`).
const MONTADA: CartaMontada = { id: 41, origem: "montada", numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", data: "2026-12-06", paginas: 12,
  montada_em: "2026-12-06T13:00:00Z", assinada: false, assinada_em: null, desatualizada: false };
const ASSINADA: CartaMontada = { ...MONTADA, assinada: true, assinada_em: "2026-12-06T14:00:00Z" };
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
/** O que foi trazido para a vista (o jsdom não tem scrollIntoView). */
function vigiarAVista(): Element[] {
  const trazidos: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
  return trazidos;
}

describe("Cartas da medição (#953)", () => {
  afterEach(() => {
    cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); baixarArquivoJson.mockReset();
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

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
    montar({ ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "terminou", ok: true, avisos: [] } } }),
      carta("reajuste", "Carta do reajuste", { montada: { ...MONTADA, id: 42, desatualizada: true } })] });
    const linhas = within(screen.getByRole("table", { name: "Cartas da medição" })).getAllByRole("row").slice(1);
    expect(linhas.map(l => texto(l.querySelectorAll("td")[1]))).toEqual(["Conferida", "Desatualizada"]);
    expect(screen.queryByRole("button", { name: /Conferir de novo/ })).toBeNull();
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

  it("a carta assinada mostra quanto já subiu; recusada, “Tentar novamente” a manda para a mesma carta", async () => {
    let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: Error) => void;
    apiForm.mockImplementationOnce((_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => new Promise((_, erro) => { andar = aoProgresso; recusar = erro; }))
      .mockResolvedValueOnce(ESTADO);
    const trazidos = vigiarAVista();
    const aoMudar = montar({ ...ESTADO, cartas: [ESTADO.cartas[0], carta("reajuste", "Carta do reajuste", { montada: { ...MONTADA, id: 42 } })] });
    fireEvent.click(screen.getByRole("button", { name: "Anexar carta da medição assinada" }));
    fireEvent.change(arquivo(), { target: { files: [pdf("assinada.pdf")] } });
    act(() => andar({ enviados: 8 * 1024, total: 10 * 1024 }));
    // parado sem `disabled`, que tiraria o foco de quem acabou de escolher o arquivo
    const anexar = screen.getByRole("button", { name: "Anexar carta da medição assinada" }) as HTMLButtonElement;
    expect([anexar.disabled, anexar.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await demorar();
    expect(document.querySelector(".k-anexo-arquivo")!.textContent).toMatch(/^assinada\.pdfEnviando… 80% de 10\sKB$/);
    expect(trazidos).toEqual([document.querySelector(".k-anexo-arquivo")]);       // a ficha nasce embaixo do bloco
    act(() => andar({ enviados: 10 * 1024, total: 10 * 1024 }));
    expect(document.querySelector(".k-anexo-arquivo")!.textContent).toBe("assinada.pdfConferindo…");
    await act(async () => { recusar(new ApiErro(422, "O PDF não abre")); });
    expect(screen.getByRole("alert").textContent).toContain("O PDF não abre");
    fireEvent.click(screen.getByRole("button", { name: "Anexar carta do reajuste assinada" }));       // abre a escolha e desiste
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
    expect(apiForm.mock.calls.map(c => c[0])).toEqual(["/api/medicoes/5/cartas/medicao/assinada", "/api/medicoes/5/cartas/medicao/assinada"]);
    expect(aoMudar).toHaveBeenCalledWith(ESTADO);
    expect(await screen.findByText("Carta assinada anexada.")).toBeTruthy();
  });

  // o servidor fazia, a resposta se perdia, e o bloco dizia "Sem conexão com o servidor" ou mandava conferir nas cartas de antes
  describe("a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });
    const comCarta = (montada: CartaMontada | null, extra: Partial<CartaDoPasso> = {}): EstadoCartas => ({ ...ESTADO, cartas: [{ ...ESTADO.cartas[0], ...extra, montada }, ESTADO.cartas[1]] });
    const comPlanilha = (atual: { id: number; nome: string } | null): EstadoCartas => ({ ...ESTADO, arquivos: [{ ...ESTADO.arquivos[0],
      atual: atual && { ...ESTADO.arquivos[0].atual!, tamanho: 8, ...atual } }, ESTADO.arquivos[1]] });
    const semTexto = (pronta: CartaMontada | null): EstadoCartas => ({ ...ESTADO, cadastrado: false, cartas: [], arquivos: [], pronta });
    const NAO_TERMINOU: CartaMontada = { ...ASSINADA, conferencia: { situacao: "nao_terminou", motivo: "O servidor reiniciou" } };
    const clicar = (nome: string) => act(async () => { fireEvent.click(screen.getAllByRole("button", { name: nome }).at(-1)!); });
    const anexar = (botao: string) => async () => { await clicar(botao); await act(async () => { fireEvent.change(arquivo(), { target: { files: [pdf("nova.pdf")] } }); }); };

    type Caso = [string, { antes: EstadoCartas; depois: EstadoCartas; agir: () => Promise<unknown>; naoSabe: string; feito: string }];
    it.each<Caso>([
      ["Montar PDF", { antes: ESTADO, depois: comCarta({ ...MONTADA, id: 45 }, { corpo: "Texto corrigido." }), naoSabe: "Não foi possível confirmar se a carta foi montada. Sem conexão com o servidor.", feito: "PDF montado.",
        agir: async () => { await clicar("Montar de novo"); fireEvent.change(screen.getByLabelText(/Texto/), { target: { value: "Texto corrigido." } }); await clicar("Montar PDF"); } }],
      // o fiscal trocado no cadastro no meio: a leitura traz o A/C e o vocativo de agora, e a carta que entrou e' a que se mandou
      ["Montar PDF, com o fiscal trocado no cadastro", { antes: ESTADO, depois: comCarta({ ...MONTADA, id: 45, ac_mudou: "O A/C da carta mudou no cadastro" }, { corpo: "Texto corrigido.", ac: ["Sra. Fiscal Nova"], vocativo: "Prezada Senhora," }),
        naoSabe: "Não foi possível confirmar se a carta foi montada. Sem conexão com o servidor.", feito: "PDF montado.",
        agir: async () => { await clicar("Montar de novo"); fireEvent.change(screen.getByLabelText(/Texto/), { target: { value: "Texto corrigido." } }); await clicar("Montar PDF"); } }],
      ["anexar a carta assinada", { antes: ESTADO, depois: comCarta(ASSINADA), agir: anexar("Anexar carta da medição assinada"), naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Carta assinada anexada." }],
      ["trocar a carta assinada", { antes: comCarta(ASSINADA), depois: comCarta({ ...ASSINADA, assinada_em: "2026-12-07T09:00:00Z" }), agir: anexar("Anexar carta da medição assinada"), naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Carta assinada anexada." }],
      ["anexar a carta pronta", { antes: semTexto(null), depois: semTexto({ ...ASSINADA, id: 50, origem: "pronta" }), agir: anexar("Anexar"), naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Carta anexada." }],
      ["trocar o PDF da planilha", { antes: ESTADO, depois: comPlanilha({ id: 9, nome: "nova.pdf" }), agir: anexar("Trocar PDF da planilha"), naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Arquivo anexado." }],
      ["remover o PDF da planilha", { antes: ESTADO, depois: comPlanilha(null), agir: () => clicar("Remover PDF da planilha"), naoSabe: "Não foi possível confirmar se o arquivo foi removido. Sem conexão com o servidor.", feito: "Arquivo removido." }],
      ["conferir de novo", { antes: comCarta(NAO_TERMINOU), depois: comCarta({ ...ASSINADA, conferencia: { situacao: "conferindo" } }), agir: () => clicar("Conferir de novo carta da medição"),
        naoSabe: "Não foi possível confirmar se a conferência da carta recomeçou. Sem conexão com o servidor.", feito: "Conferência iniciada." }],
    ])("%s: sem servidor, diz que não sabe; com ele de volta, termina como sempre, com as cartas de agora", async (_nome, { antes, depois, agir, naoSabe, feito }) => {
      const s = { fora: false, agora: antes, pedidos: 0 };
      const gravar = (): never => { s.pedidos += 1; s.agora = depois; s.fora = true; throw QUEDA; };
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (s.fora) throw QUEDA;
        if (url.includes("/cartas/numero")) return { numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] };
        return op ? gravar() : s.agora;
      });
      apiForm.mockImplementation(async (_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => { aoProgresso({ enviados: 8, total: 8 }); return gravar(); });
      const aoMudar = montar(antes);
      await agir();
      const alerta = () => { const x = screen.queryByRole("alert"); return x?.querySelector(".k-anexo-arquivo__detalhe")?.textContent ?? x?.textContent; };
      expect([alerta(), aoMudar.mock.calls.length]).toEqual([naoSabe, 0]);
      s.fora = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      expect(screen.getByText(feito)).toBeTruthy();
      expect(aoMudar.mock.calls.map(c => (c[0] as EstadoCartas).cartas)).toEqual([depois.cartas]);
      expect([alerta(), screen.queryByRole("dialog"), s.pedidos]).toEqual([undefined, null, 1]);
    });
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
      if (url.endsWith("/cartas/reajuste/montar")) return { ...ESTADO, numero_oficio: "CT-405-LT-2026", usos: ["carta da 12ª medição (045/2025)"],
        cartas: [ESTADO.cartas[0], { ...ESTADO.cartas[1], montada: { ...MONTADA, id: 60, numero_oficio: "CT-405-LT-2026", na_carta: "CT/405/LT/2026" } }] };
      throw new Error(`sem resposta: ${url}`);
    });
    const aoMudar = montar({ ...ESTADO, cartas: [ESTADO.cartas[0], { ...ESTADO.cartas[1], ac_sugerido: ["Sr. Fiscal do Cadastro"] }] });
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
    // o servidor precisa saber qual das duas cartas se numera, para avisar do numero igual ao da outra
    expect(api.mock.calls.some(([u]) => String(u).includes("/cartas/numero?papel=reajuste&numero=405"))).toBe(true);
    // o ano com dois numeros e a data futura param aqui, na previa e na montagem
    for (const [dia, frase] of [["0026-12-06", "Confira o ano: digite os quatro números."], ["2999-01-01", "A data da carta não pode ser futura."]]) {
      fireEvent.change(within(janela).getByLabelText(/Data/), { target: { value: dia } });
      expect(within(janela).getByText(frase)).toBeTruthy();
      await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Montar PDF" })); });
      await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Baixar prévia" })); });
    }
    expect(api.mock.calls.some(([u]) => String(u).endsWith("/montar"))).toBe(false);
    fireEvent.change(within(janela).getByLabelText(/Data/), { target: { value: "2026-12-06" } });
    fireEvent.change(within(janela).getByLabelText(/Texto/), { target: { value: "Texto corrigido." } });
    fireEvent.change(within(janela).getByLabelText(/A\/C/), { target: { value: "Sra. Fiscal Exemplo\n\n" } });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Montar PDF" })); });
    const pedido = api.mock.calls.find(([u]) => String(u).endsWith("/cartas/reajuste/montar"))!;
    expect(pedido[1].method).toBe("POST");
    expect(JSON.parse(pedido[1].body)).toEqual({ numero_oficio: "405", data: "2026-12-06", destinatario: ["À Secretaria de Exemplo"],
      ac: ["Sra. Fiscal Exemplo"], referencia: "Contrato 045/2025", assunto: "Carta do reajuste da 13ª medição", vocativo: "Prezados,", corpo: "Texto corrigido.",
      ac_sugerido: ["Sr. Fiscal do Cadastro"] });         // o do cadastro quando a janela abriu, nao o editado
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
    // depois de montar, o aviso do nº repetido fica na mensagem: nenhuma outra etapa volta a dizer
    expect(await screen.findByText("Carta CT/405/LT/2026, com o nº já usado: carta da 12ª medição (045/2025).")).toBeTruthy();
  });

  it("trocar o nº e montar logo em seguida: o aviso do nº de antes sai na hora, e a mensagem diz o que foi gravado", async () => {
    api.mockImplementation((url: string) => {
      if (url.includes("numero=10&")) return Promise.resolve({ numero_oficio: "CT-010-EX-2026", na_carta: "CT/010/EX/2026", usos: ["carta da 1ª medição"] });
      if (url.includes("/cartas/numero")) return new Promise(() => {});          // a consulta do nº novo ainda não voltou
      return Promise.resolve({ ...ESTADO, numero_oficio: "CT-001-EX-2026", usos: [],
        cartas: [{ ...ESTADO.cartas[0], montada: { ...MONTADA, id: 61, numero_oficio: "CT-001-EX-2026", na_carta: "CT/001/EX/2026" } }, ESTADO.cartas[1]] });
    });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = within(screen.getByRole("dialog"));
    fireEvent.change(janela.getByLabelText(/Nº da carta/), { target: { value: "10" } });
    expect(await janela.findByText("Nº CT/010/EX/2026 já usado")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/Nº da carta/), { target: { value: "1" } });
    expect(janela.queryByText("Nº CT/010/EX/2026 já usado")).toBeNull();
    await act(async () => { fireEvent.click(janela.getByRole("button", { name: "Montar PDF" })); });
    expect(await screen.findByText("Carta CT/001/EX/2026.")).toBeTruthy();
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

  it("Baixar prévia: “Baixando…” só nela; a falha fica na janela, e tentar de novo leva o texto de agora", async () => {
    api.mockResolvedValue({ numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] });
    baixarArquivoJson.mockRejectedValueOnce(new ApiErro(422, "O texto passa de uma página")).mockResolvedValueOnce("carta-previa.pdf");
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = screen.getByRole("dialog");
    const trazidos = vigiarAVista();
    fireEvent.click(within(janela).getByRole("button", { name: "Baixar prévia" }));
    expect(within(janela).getByRole("button", { name: "Baixando…" })).toBeTruthy();
    expect(within(janela).getByRole("button", { name: "Montar PDF" }).getAttribute("aria-busy")).toBeNull();
    const falha = (await within(janela).findByText("Não foi possível baixar.")).closest<HTMLElement>(".k-falha")!;
    expect(falha.textContent).toContain("O texto passa de uma página.");
    expect(trazidos).toEqual([falha]);       // o corpo da janela rola e o botão está no rodapé
    fireEvent.change(within(janela).getByLabelText(/Texto/), { target: { value: "Texto curto." } });
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: carta-previa.pdf")).toBeTruthy();
    expect(baixarArquivoJson.mock.calls.map(c => JSON.parse(c[1]).corpo)).toEqual(["Encaminhamos a 13ª medição.", "Texto curto."]);
  });

  it("Montar PDF: o texto colado não se corta; o campo diz quantas letras tem e quantas cabem, e segura a montagem e a prévia", async () => {
    api.mockResolvedValue({ numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = within(screen.getByRole("dialog"));
    for (const [nome, cabem, colado] of [[/Referência/, "1.000", 1200], [/Assunto/, "300", 460], [/Vocativo/, "300", 301]] as const) {
      const campo = janela.getByLabelText(nome) as HTMLInputElement;
      const antes = campo.value;
      expect(campo.maxLength).toBe(-1);                       // com teto, o navegador cortaria calado o que se cola
      fireEvent.change(campo, { target: { value: "x".repeat(colado) } });
      const frase = `${colado.toLocaleString("pt-BR")} letras; cabem ${cabem}.`;
      expect(janela.getByText(frase)).toBeTruthy();
      expect(campo.getAttribute("aria-invalid")).toBe("true");
      fireEvent.click(janela.getByRole("button", { name: "Montar PDF" }));
      expect(document.activeElement).toBe(campo);
      fireEvent.click(janela.getByRole("button", { name: "Baixar prévia" }));
      fireEvent.change(campo, { target: { value: antes } });
      expect(janela.queryByText(frase)).toBeNull();
    }
    expect(api.mock.calls.some(([u]) => String(u).endsWith("/montar"))).toBe(false);
    expect(baixarArquivoJson).not.toHaveBeenCalled();
  });

  it("Montar PDF: o que falta aparece no próprio campo, com o cursor nele", async () => {
    api.mockResolvedValue({ numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = within(screen.getByRole("dialog"));
    for (const [nome, frase] of [[/Destinatário/, "Informe o destinatário."], [/Referência/, "Informe a referência."], [/Assunto/, "Informe o assunto."],
      [/Vocativo/, "Informe o vocativo."], [/Texto/, "Escreva o texto da carta."]] as const) {
      const campo = janela.getByLabelText(nome) as HTMLInputElement;
      const antes = campo.value;
      fireEvent.change(campo, { target: { value: "  " } });
      fireEvent.click(janela.getByRole("button", { name: "Montar PDF" }));
      expect(janela.getByText(frase)).toBeTruthy();
      expect(document.activeElement).toBe(campo);
      fireEvent.change(campo, { target: { value: antes } });
      expect(janela.queryByText(frase)).toBeNull();
    }
    fireEvent.change(janela.getByLabelText(/Destinatário/), { target: { value: `À Secretaria\n${"x".repeat(301)}` } });
    expect(janela.getByText("Linha com 301 letras; cabem 300.")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/Destinatário/), { target: { value: Array.from({ length: 13 }, (_, i) => `linha ${i}`).join("\n") } });
    expect(janela.getByText("13 linhas; cabem 12.")).toBeTruthy();
    expect(api.mock.calls.some(([u]) => String(u).endsWith("/montar"))).toBe(false);
  });

  it("Montar PDF: “Montando…” enquanto grava, sem fechar a janela no meio; a recusa a solta", async () => {
    let recusar!: (e: Error) => void;
    api.mockImplementation(async (url: string) => url.endsWith("/montar") ? new Promise((_, erro) => { recusar = erro; })
      : { numero_oficio: "CT-404-LT-2026", na_carta: "CT/404/LT/2026", usos: [] });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Montar de novo" }));
    const janela = screen.getByRole("dialog");
    fireEvent.click(within(janela).getByRole("button", { name: "Montar PDF" }));
    const trazidos = vigiarAVista();
    expect(within(janela).getByRole("button", { name: "Montando…" }).getAttribute("aria-busy")).toBe("true");
    expect(within(janela).getByLabelText(/^Texto/).matches(":disabled")).toBe(true);        // o que se corrigisse agora nao iria no PDF
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
    fireEvent(janela, new Event("cancel", { cancelable: true }));          // o Esc
    expect(screen.getByRole("dialog")).toBe(janela);
    await act(async () => { recusar(new ApiErro(422, "O PDF da planilha não abre")); });
    expect(within(janela).getByLabelText(/^Texto/).matches(":disabled")).toBe(false);
    expect(within(janela).getByRole("alert").textContent).toBe("O PDF da planilha não abre");
    expect(trazidos).toEqual([within(janela).getByRole("alert")]);
    expect(within(janela).getByRole("button", { name: "Fechar" })).toBeTruthy();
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

  it("conferência do assinado (parte C): rodando, com divergência e sem terminar; só a que não terminou tenta de novo", async () => {
    api.mockResolvedValue(ESTADO);
    const aviso = { codigo: "ancora_sem_assinatura", mensagem: "Página 2 sem a assinatura na âncora da diretoria." };
    const aoMudar = montar({ ...ESTADO, cartas: [
      carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "terminou", ok: false, avisos: [aviso] } } }),
      carta("reajuste", "Carta do reajuste", { montada: { ...ASSINADA, id: 42, conferencia: { situacao: "nao_terminou", motivo: "O PDF demorou mais de 300 s para ser lido" } } }),
      carta("medicao_reajuste", "Carta da medição e do reajuste", { montada: { ...ASSINADA, id: 43, conferencia: { situacao: "conferindo" } } })] });
    const linhas = within(screen.getByRole("table", { name: "Cartas da medição" })).getAllByRole("row").slice(1);
    expect(linhas.map(l => texto(l.querySelectorAll("td")[1]))).toEqual([
      "Divergente", "Não conferida", "Conferindo"]);
    expect(screen.getByText("Carta da medição: Página 2 sem a assinatura na âncora da diretoria.")).toBeTruthy();
    expect(screen.queryByText(/O PDF demorou/)).toBeNull();        // o selo e o botao ja' dizem que nao terminou
    expect(within(linhas[0]).queryByRole("button", { name: /Conferir de novo/ })).toBeNull();
    expect(within(linhas[2]).queryByRole("button", { name: /Conferir de novo/ })).toBeNull();
    await act(async () => { fireEvent.click(within(linhas[1]).getByRole("button", { name: "Conferir de novo carta do reajuste" })); });
    expect(api).toHaveBeenCalledWith("/api/medicoes/5/cartas/42/conferir", { method: "POST", body: "{}" });
    expect(aoMudar).toHaveBeenCalledWith(ESTADO);
  });

  it("a conferência de carta desatualizada não aparece: o aviso é montar de novo", () => {
    montar({ ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, desatualizada: true,
      conferencia: { situacao: "nao_terminou", motivo: "A conferência não terminou" } } })] });
    expect(screen.queryByText(/não terminou/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Conferir de novo/ })).toBeNull();
  });

  it("carta pronta (Q14): o resultado da conferência ao lado e Tentar novamente quando não terminou", async () => {
    api.mockResolvedValue(ESTADO);
    const pronta: CartaMontada = { ...ASSINADA, id: 50, origem: "pronta", conferencia: { situacao: "nao_terminou", motivo: "A conferência não terminou" } };
    montar({ ...ESTADO, cadastrado: false, aviso: "Texto da carta não cadastrado para esta obra", cartas: [], arquivos: [], pronta });
    expect(screen.getByText("Não conferida")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir de novo carta assinada" })); });
    expect(api).toHaveBeenCalledWith("/api/medicoes/5/cartas/50/conferir", { method: "POST", body: "{}" });
    cleanup();
    montar({ ...ESTADO, cadastrado: false, cartas: [], arquivos: [], pronta: { ...pronta, conferencia: { situacao: "terminou", ok: true, avisos: [] } } });
    expect(screen.getByText("Conferida")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Conferir de novo/ })).toBeNull();
  });

  it("useCartas lê de novo a cada 3 s enquanto a conferência roda, e para quando termina", async () => {
    vi.useFakeTimers();
    try {
      const rodando = { ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "conferindo" } } })] };
      const pronto = { ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "terminou", ok: true, avisos: [] } } })] };
      api.mockResolvedValueOnce(rodando).mockResolvedValueOnce(rodando).mockResolvedValue(pronto);
      function Sonda() {
        const [e] = useCartas(5, 1);
        return <span>{e?.cartas[0].montada?.conferencia?.situacao ?? "—"}</span>;
      }
      render(<Sonda />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText("conferindo")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(api).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByText("terminou")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(api).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("useCartas: a releitura que falha (servidor reiniciando) guarda o bloco e segue tentando", async () => {
    vi.useFakeTimers();
    try {
      const rodando = { ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "conferindo" } } })] };
      const parou = { ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "nao_terminou", motivo: "A conferência não terminou" } } })] };
      api.mockResolvedValueOnce(rodando).mockRejectedValueOnce(new Error("rede")).mockResolvedValue(parou);
      function Sonda() {
        const [e] = useCartas(5, 1);
        return <span>{e?.cartas[0].montada?.conferencia?.situacao ?? "sem bloco"}</span>;
      }
      render(<Sonda />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(api).toHaveBeenCalledTimes(2);
      expect(screen.getByText("conferindo")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByText("nao_terminou")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(api).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("useCartas: sessão vencida ou sem permissão para a releitura na hora", async () => {
    vi.useFakeTimers();
    try {
      const rodando = { ...ESTADO, cartas: [carta("medicao", "Carta da medição", { montada: { ...ASSINADA, conferencia: { situacao: "conferindo" } } })] };
      api.mockResolvedValueOnce(rodando).mockRejectedValue(new ApiErro(401, "Sessão expirada"));
      function Sonda() {
        const [e] = useCartas(5, 1);
        return <span>{e?.cartas[0].montada?.conferencia?.situacao ?? "sem bloco"}</span>;
      }
      render(<Sonda />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(api).toHaveBeenCalledTimes(2);
      expect(screen.getByText("conferindo")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("Baixar a carta e o arquivo da planilha: “Baixando…” no link e “Baixado” no fim, sem sair da página", async () => {
    baixarArquivo.mockResolvedValue("CT-404-LT-2026.pdf");
    montar();
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="/api/"]')];
    expect(links.map(a => fireEvent.click(a))).toEqual([false, false]);
    expect(links.map(a => a.textContent)).toEqual(["Baixando…", "Baixando…"]);
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([
      ["/api/medicoes/5/cartas/41/montado", "Carta da medição"], ["/api/medicoes/5/planilha-arquivos/8", "planilha.pdf"]]);
    await waitFor(() => expect(screen.getAllByText("Baixado: CT-404-LT-2026.pdf")).toHaveLength(2));
  });

  it("revisão com o PDF da planilha de outra versão: a carta diz que falta o desta", () => {
    montar({ ...ESTADO, cartas: [{ ...ESTADO.cartas[0], faltam: [{ rotulo: "PDF da planilha desta versão", exigido: true }] }] });
    expect(screen.getByText("Carta da medição sem PDF da planilha desta versão")).toBeTruthy();
  });

  it("o símbolo do texto que o PDF não desenha aparece embaixo das cartas", () => {
    montar({ ...ESTADO, cartas: [{ ...ESTADO.cartas[0], montada: { ...MONTADA, letra: "O PDF da carta sai sem estes símbolos, que a letra dela não tem: ✓" } }] });
    expect(screen.getByText("Carta da medição: O PDF da carta sai sem estes símbolos, que a letra dela não tem: ✓")).toBeTruthy();
  });

  it("página com o nome da diretoria e sem o campo de assinatura: o aviso do servidor aparece na carta", () => {
    montar({ ...ESTADO, cartas: [{ ...ESTADO.cartas[0], montada: { ...MONTADA, sem_campo: "Página 2 com o nome da diretoria e sem o campo de assinatura" } }] });
    expect(screen.getByText("Carta da medição: Página 2 com o nome da diretoria e sem o campo de assinatura")).toBeTruthy();
  });

  it("carta com o A/C que o cadastro trocou: o aviso do servidor aparece no bloco", () => {
    const aviso = "Carta da medição diz A/C: Fiscal A, e o cadastro agora diz A/C: Fiscal B: confira e monte a carta de novo";
    montar({ ...ESTADO, cartas: [{ ...ESTADO.cartas[0], montada: { ...MONTADA, ac_mudou: aviso } }] });
    expect(screen.getByText(aviso)).toBeTruthy();
  });

  it("A/C escrito no texto da obra com o fiscal de antes: o aviso aparece no bloco e na janela de montar", () => {
    const aviso = "Carta da medição aos cuidados de Fiscal A, e o fiscal da obra agora é Fiscal B: confira o A/C";
    montar({ ...ESTADO, cartas: [carta("medicao", "Carta da medição", { ac_aviso: aviso })] });
    expect(screen.getByText(aviso)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Montar PDF" }));
    expect(within(screen.getByRole("dialog")).getByText(aviso)).toBeTruthy();
  });

  it("quem só consulta vê as cartas e baixa, sem botão", () => {
    montar({ ...ESTADO, cartas: [...ESTADO.cartas, carta("medicao_reajuste", "Carta da medição e do reajuste",
      { montada: { ...ASSINADA, id: 43, conferencia: { situacao: "nao_terminou", motivo: "A conferência não terminou" } } })] }, false);
    expect(screen.getByRole("table", { name: "Cartas da medição" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar carta da medição" })).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

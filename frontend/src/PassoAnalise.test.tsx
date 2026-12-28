import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Medicao } from "./Medicoes";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { demorar } from "./arquivosTeste";
import { ProvedorMensagens } from "./mensagemFlutuante";
import PassoAnalise from "./PassoAnalise";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import type { DetalhePlanilha } from "./PlanilhaCarta";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(async (_caminho: string, _opts?: RequestInit): Promise<unknown> => ({ processos: [] })),
  apiForm: vi.fn(async (_caminho: string, _fd: FormData, _aoProgresso?: (p: ProgressoDoEnvio) => void): Promise<unknown> => ({ versao: 2 })),
  baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

const M = { id: 5, numero: 7, tipo: "execucao", competencia: "2026-07", estado: "boletim_recebido",
  valor_protocolado_centavos: 1234567, valor_protocolado_origem: "manual", valor_atestado_centavos: 1200001,
  valor_atestado_origem: "manual", atestado_em: "2026-08-10", nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [], boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1200001, atestado_em: "2026-08-10", numero_orgao: "123/2026", meio: "smo" }] } as Medicao;
const ENVIADA = { ...M, estado: "planilha_enviada", planilha_enviada_em: "2026-10-20", boletins: [], valor_atestado_centavos: null } as Medicao;
const PLANILHA = { planilha_enviada_em: "2026-10-20", planilha_siga: { data: "2026-10-20", numero: "ORGAO-PRO-2026/00077" },
  planilhas: [{ id: 1, versao: 1, periodo_inicio: "2026-07-01", periodo_fim: "2026-07-31", valor_pedido_centavos: 1234567,
    acumulado_anterior_centavos: 0, motivo: null, criado_em: "2026-10-19", usuario: null }],
  envio_planilha: { envios: [{ planilha_id: 1, versao: 1, numero_oficio: "301/2026", enviado_em: "2026-10-20", usuario: null, origem: "externo" }] },
} as unknown as DetalhePlanilha;
const SEM_NUMERO = { ...PLANILHA, planilha_siga: null } as unknown as DetalhePlanilha;
const PROCESSO = { id: 3, codigo: "AbCdEf1234", link: "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234",
  numero: "ORGAO-PRO-2026/00077", medicao_id: 5, setor: "COFIN", com_quem: "Fiscal do contrato", desde: "2026-10-22 09:00:00",
  dias_uteis: 4, movimentacoes: [{ data: "2026-10-22 09:00:00", evento: "Encaminhado à fiscalização", tipo: "Tramitação" }],
  ultima: { data: "2026-10-22 09:00:00", evento: "Encaminhado à fiscalização", tipo: "Tramitação" } };

function ver(m: Medicao, planilha: DetalhePlanilha | null = PLANILHA, extra: Partial<Parameters<typeof PassoAnalise>[0]> = {}) {
  const aoMudar = vi.fn();
  const r = render(<PassoAnalise m={m} planilha={planilha} podeEditar aoMudar={aoMudar} {...extra} />);
  return { ...r, aoMudar };
}
const respondeSiga = (processos: unknown[]) => api.mockImplementation(async (caminho: string) =>
  caminho === "/api/siga" ? { processos, lido_em: "2026-12-01T18:10:00Z" } : []);

describe("passo feito: o boletim registrado e a diferença (issue #288)", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); });

  it("passou da Análise sem boletim (espelho direto, #955): Não feito pelo sistema e Registrar boletim", () => {
    const ESCAPE = { ...M, estado: "espelho_gerado", boletins: [], atestado_em: null, valor_atestado_centavos: null } as Medicao;
    ver(ESCAPE, null, { naoFeito: true, atual: "Espelhos", aoIrAtual: vi.fn() });
    expect(screen.getByText("Não feito pelo sistema")).toBeTruthy();
    expect(screen.queryByText(/Feito em/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Registrar boletim" }));
    expect(screen.getByRole("region", { name: "Boletim novo" })).toBeTruthy();
  });

  it("o boletim (nº, data, valor, meio, PDF) e a diferença \"não aceita\" com o Aceitar", () => {
    ver(M, PLANILHA, { atual: "Espelhos", aoIrAtual: vi.fn() });
    // #1072: sem o aviso "Feito em … Ir ao passo atual" (pedido do dono)
    expect(screen.queryByText(/Feito em/)).toBeNull();
    const linha = screen.getByText(/Boletim nº/);
    expect(linha.textContent).toMatch(/Boletim nº 123\/2026 · 10\/08\/2026 · R\$\s12\.000,01 · SMO · Abrir o PDF/);
    expect(within(linha).getByRole("link", { name: "Abrir o PDF" }).getAttribute("href")).toBe("/api/medicoes/5/boletins/9");
    expect(screen.getByText("não aceita")).toBeTruthy();
    expect(screen.getByText(/^−R\$\s345,66$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Aceitar a diferença" }));
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // boletim novo: o formulario abre no passo, com Cancelar
    fireEvent.click(screen.getByRole("button", { name: "Registrar boletim novo" }));
    expect(screen.getByRole("region", { name: "Boletim novo" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("region", { name: "Boletim novo" })).toBeNull();
  });

  it("diferença aceita: o selo e o motivo, sem o Aceitar; sem diferença, nada", () => {
    const { unmount } = ver({ ...M, diferenca_aceita: { atesto_id: 9, justificativa: "glosa de itens", usuario: "Eng",
      criado_em: "2026-11-08 10:00:00", diferenca_centavos: -34566 } });
    expect(screen.getByText("aceita")).toBeTruthy();
    expect(screen.getByText("glosa de itens")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aceitar a diferença" })).toBeNull();
    unmount();
    ver({ ...M, valor_atestado_centavos: 1234567 });
    expect(screen.queryByText(/^Diferença/)).toBeNull();
  });

  it("aceitar pela janela do passo grava e pede a releitura", async () => {
    api.mockImplementation(async (caminho: string) => (caminho.endsWith("/diferenca-aceita") ? { id: 1 } : { processos: [] }));
    const { aoMudar } = ver(M);
    fireEvent.click(screen.getByRole("button", { name: "Aceitar a diferença" }));
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "glosa de itens não executados" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Aceitar a diferença" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/5/diferenca-aceita",
      { method: "POST", body: JSON.stringify({ justificativa: "glosa de itens não executados",
        visto: { boletim_id: M.boletins![0].id, aprovado_centavos: M.valor_atestado_centavos, pedido_centavos: M.valor_protocolado_centavos } }) });
  });
});

describe("passo da vez: fatos, boletim, revisão e assinatura", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); });

  it("os fatos do envio e a caixa Boletim com os dois atos do pé", async () => {
    ver(ENVIADA);
    expect(screen.getByText("Enviada em").nextElementSibling!.textContent).toBe("20/10/2026");
    expect(screen.getByText("Ofício", { selector: "dt" }).nextElementSibling!.textContent).toBe("301/2026");
    expect(screen.getByText("Versão").nextElementSibling!.textContent).toBe("Versão 1");
    const caixa = await screen.findByRole("region", { name: "Boletim" });
    expect(caixa.id).toBe("form-boletim");
    expect(within(caixa).getByText(/Arraste o PDF do boletim/)).toBeTruthy();
    expect(within(caixa).getByRole("button", { name: "Registrar boletim" })).toBeTruthy();
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    expect(screen.queryByRole("region", { name: "Boletim" })).toBeNull();
    expect((within(revisao).getByLabelText(/Valor solicitado/) as HTMLInputElement).value).toBe("12.345,67");
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar revisão" }));
    expect(within(revisao).getByText("Informe o motivo da revisão.")).toBeTruthy();
    expect(within(revisao).getByText("Anexe a carta de ofício assinada.")).toBeTruthy();
    fireEvent.click(within(revisao).getByRole("button", { name: "Voltar ao boletim" }));
    expect(screen.getByRole("region", { name: "Boletim" })).toBeTruthy();
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/siga"));
  });

  it("obra com a carta montada pelo sistema: a revisão não pede a carta assinada (#954, parte D)", async () => {
    const montada = { ...PLANILHA, envio_planilha: { ...PLANILHA.envio_planilha, carta_montada: true } } as DetalhePlanilha;
    const aoRevisar = vi.fn();
    ver(ENVIADA, montada, { aoRevisar });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    expect(within(revisao).queryByText("Carta de Ofício assinada (PDF)")).toBeNull();
    fireEvent.change(within(revisao).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    const [entrada] = revisao.querySelectorAll<HTMLInputElement>("input[type=file]");
    fireEvent.change(entrada, { target: { files: [new File(["PK"], "planilha-rev01.xlsx")] } });
    // o valor colado que o campo recusa nao vai calado com o antigo
    const valor = within(revisao).getByLabelText(/Valor solicitado/);
    fireEvent.paste(valor, { clipboardData: { getData: () => "11000.00" } });
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar revisão" }));
    expect(apiForm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(valor);
    fireEvent.paste(valor, { clipboardData: { getData: () => "11.000,01" } });
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar revisão" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/planilhas");
    expect(fd.get("oficio")).toBeNull();
    expect((fd.get("planilha") as File).name).toBe("planilha-rev01.xlsx");
    await waitFor(() => expect(aoRevisar).toHaveBeenCalled());
    apiForm.mockClear();
  });

  it("a revisão com outra versão no meio: diz de quem é, sem levar a página embora, e o segundo clique registra no lugar dela", async () => {
    const AVISO = "A versão 2 chegou na resposta do órgão em 05/11/2026, às 10:12, com R$ 30.000,01, depois de esta página abrir. Confira antes: a sua entra no lugar dela";
    apiForm.mockImplementation(async (_url: string, fd: FormData) => {
      if (!fd.has("versao_vista")) return {};
      if (fd.get("versao_vista") === "1") throw new ApiErro(409, AVISO, { codigo: "REVISAO_MAIS_NOVA", mensagem: AVISO, versao: 2 });
      return { versao: 3 };
    });
    const montada = { ...PLANILHA, envio_planilha: { ...PLANILHA.envio_planilha, carta_montada: true } } as DetalhePlanilha, aoRecusar = vi.fn(), aoRevisar = vi.fn();
    render(<ProvedorMensagens><PassoAnalise m={ENVIADA} planilha={montada} podeEditar aoMudar={vi.fn()} aoRecusar={aoRecusar} aoRevisar={aoRevisar} /></ProvedorMensagens>);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    fireEvent.change(within(revisao).getByLabelText(/^Motivo/), { target: { value: "O fiscal pediu" } });
    fireEvent.change(revisao.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "v2.pdf")] } });
    fireEvent.change(within(revisao).getByLabelText(/Valor solicitado/), { target: { value: "50.000,01" } });
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar revisão" }));
    expect(await within(revisao).findByText(AVISO)).toBeTruthy();
    expect(aoRecusar).not.toHaveBeenCalled();
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar como Versão 3" }));
    expect(await screen.findByText("Versão 3 registrada.")).toBeTruthy();
    expect(aoRevisar).toHaveBeenCalledTimes(1);
    apiForm.mockReset();
    apiForm.mockResolvedValue({ versao: 2 });
  });

  it("a planilha da revisão é lida na hora: o valor antigo sai enquanto lê, o lido entra e o registro diz para esperar", async () => {
    let chegar!: (r: unknown) => void;
    apiForm.mockImplementationOnce(() => new Promise(ok => { chegar = ok; }));
    ver(ENVIADA, { ...PLANILHA, contrato_id: 1 });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    const valor = () => (within(revisao).getByLabelText(/Valor solicitado/) as HTMLInputElement).value;
    fireEvent.change(within(revisao).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    fireEvent.change(revisao.querySelectorAll("input[type=file]")[1], { target: { files: [new File(["PK"], "planilha-rev01.xlsx")] } });
    expect(valor()).toBe("");
    fireEvent.click(within(revisao).getByRole("button", { name: "Registrar revisão" }));
    expect(within(revisao).getByText("A planilha ainda está sendo lida: espere o valor ou digite.")).toBeTruthy();
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect(apiForm.mock.calls[0][0]).toBe("/api/contratos/1/planilhas/leitura");
    expect((apiForm.mock.calls[0][1] as FormData).get("medicao_id")).toBe(String(ENVIADA.id));       // o servidor sabe o nº dela no orgao
    const vazio = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "sem aba", avisos: [] };
    await act(async () => { chegar({ medicao: { ...vazio, valor_centavos: 1100001, arquivo: "planilha-rev01.xlsx", origem: "Resumo!E10", confirmou: "Medição!H6", motivo: null }, reajuste: vazio }); });
    expect(valor()).toBe("11.000,01");
    expect(within(revisao).getByText("Lido de Resumo!E10, conferido com Medição!H6 (planilha-rev01.xlsx).")).toBeTruthy();
    apiForm.mockClear();
  });

  it("a revisão da planilha do reajuste recebe o total do reajuste, e não o da medição", async () => {
    const lido = { arquivo: "reajuste-v2.xlsx", confirmou: "Controle!F8", motivo: null, avisos: [] };
    apiForm.mockImplementationOnce(async () => ({ medicao: { ...lido, valor_centavos: 888_888_87, origem: "Resumo!E10" },
      reajuste: { ...lido, valor_centavos: 41_000_03, origem: "Reajuste!H12" } }));
    ver({ ...ENVIADA, tipo: "reajuste" }, { ...PLANILHA, contrato_id: 1, pedido_da_principal_centavos: 888_888_87 });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    fireEvent.change(revisao.querySelectorAll("input[type=file]")[1], { target: { files: [new File(["PK"], "reajuste-v2.xlsx")] } });
    expect(await within(revisao).findByText(/Lido de Reajuste!H12/)).toBeTruthy();
    expect((within(revisao).getByLabelText(/Valor solicitado/) as HTMLInputElement).value).toBe("41.000,03");
    expect((apiForm.mock.calls[0][1] as FormData).get("medicao_valor")).toBe("888.888,87");
    apiForm.mockClear();
  });

  it("a revisão diz quanto dos arquivos já subiu e que o servidor confere; a recusa deixa os arquivos na caixa", async () => {
    let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: Error) => void;
    apiForm.mockImplementationOnce((_url, _fd, aoProgresso) => new Promise((_, erro) => { andar = aoProgresso!; recusar = erro; }));
    ver(ENVIADA);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const revisao = screen.getByRole("region", { name: "Solicitação de revisão" });
    fireEvent.change(within(revisao).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    const [oficio, planilha] = revisao.querySelectorAll<HTMLInputElement>("input[type=file]");
    fireEvent.change(oficio, { target: { files: [new File(["%PDF"], "oficio.pdf", { type: "application/pdf" })] } });
    fireEvent.change(planilha, { target: { files: [new File(["PK"], "planilha-rev01.pdf")] } });
    const registrar = within(revisao).getByRole("button", { name: "Registrar revisão" });
    fireEvent.click(registrar);
    expect(registrar.textContent).toBe("Registrando…");
    act(() => andar({ enviados: 6 * 1024, total: 10 * 1024 }));
    expect(registrar.textContent).toBe("Enviando… 60%");
    await demorar();
    expect(within(revisao).getByRole("progressbar", { name: "Envio dos arquivos" }).textContent).toMatch(/^Enviando 2 arquivos, 10\sKB: 60%$/);
    act(() => andar({ enviados: 10 * 1024, total: 10 * 1024 }));
    expect(registrar.textContent).toBe("Conferindo…");
    await act(async () => { recusar(new ApiErro(422, "A planilha não abre")); });
    expect(within(revisao).getByRole("alert").textContent).toBe("A planilha não abre");
    expect(registrar.textContent).toBe("Registrar revisão");
    expect(within(revisao).getByText("planilha-rev01.pdf")).toBeTruthy();
    apiForm.mockClear();
  });

  it("sem a planilha lida, a revisão não se oferece", async () => {
    ver(ENVIADA, null);
    await screen.findByRole("region", { name: "Boletim" });
    expect(screen.queryByRole("button", { name: "Registrar solicitação de revisão" })).toBeNull();
  });

  it("o pé do passo abre o Preparar PDF para assinatura", async () => {
    ver(ENVIADA);
    expect(await screen.findByText("Para o fiscal assinar no DocuSign, a Lotufo prepara o PDF com as âncoras.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preparar PDF para assinatura" }));
    expect(screen.getByRole("dialog", { name: "Preparar PDF para assinatura" })).toBeTruthy();
  });

  it("#boletim: o foco vai para dentro da caixa do boletim, e a âncora só se gasta quando a caixa aparece", async () => {
    let chegar = (_: unknown) => {};
    api.mockImplementation(async (caminho: string) => (caminho === "/api/siga" ? new Promise(r => { chegar = r; }) : []));
    const aoFocar = vi.fn();
    const { container } = ver(ENVIADA, PLANILHA, { focarBoletim: true, aoFocar });
    expect(aoFocar).not.toHaveBeenCalled();
    chegar({ processos: [] });
    await waitFor(() => expect(container.querySelector("#form-boletim")!.contains(document.activeElement)).toBe(true));
    expect(aoFocar).toHaveBeenCalled();
  });

  // o bloco do processo fica acima do formulario: chegando depois, empurrava a caixa do boletim (de 126 a 256 px)
  it("a caixa do boletim aparece junto com o processo do SIGA; os fatos do envio não esperam", async () => {
    let chegar = (_: unknown) => {};
    api.mockImplementation(async (caminho: string) => (caminho === "/api/siga" ? new Promise(r => { chegar = r; }) : []));
    ver(ENVIADA);
    expect(screen.getByText("Enviada em").nextElementSibling!.textContent).toBe("20/10/2026");
    await new Promise(r => setTimeout(r, 30));
    expect(screen.queryByRole("region", { name: "Boletim" })).toBeNull();
    chegar({ processos: [PROCESSO], lido_em: "2026-12-01T18:10:00Z" });
    const caixa = await screen.findByRole("region", { name: "Boletim" });
    expect(screen.getByText("Localização do processo").compareDocumentPosition(caixa) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("o SIGA que demora não segura o boletim além de meio segundo, nem o esconde quando enfim chega", async () => {
    let chegar = (_: unknown) => {};
    api.mockImplementation(async (caminho: string) => (caminho === "/api/siga" ? new Promise(r => { chegar = r; }) : []));
    ver(ENVIADA);
    const antes = performance.now();
    const caixa = await screen.findByRole("region", { name: "Boletim" }, { timeout: 2000 });
    expect(performance.now() - antes).toBeGreaterThan(400);
    fireEvent.change(within(caixa).getByLabelText(/Nº no órgão/), { target: { value: "15/2026" } });
    chegar({ processos: [PROCESSO], lido_em: "2026-12-01T18:10:00Z" });
    expect(await screen.findByText("Localização do processo")).toBeTruthy();
    expect((screen.getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("15/2026");
  });

  it("quem só consulta: a espera do órgão e os fatos, sem formulário nem botão", async () => {
    render(<PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar={false} aoMudar={() => {}} />);
    expect(screen.getByText("Responsável: órgão")).toBeTruthy();
    expect(screen.getByText("Ofício")).toBeTruthy();
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/siga"));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("Localização do processo (issues #508 e #668)", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); });

  const campoProcesso = () => screen.findByRole("textbox", { name: "Processo ou link do SIGA" });

  it("o processo ligado: setor, pessoa, desde, última movimentação e os dois links", async () => {
    respondeSiga([PROCESSO]);
    ver(ENVIADA);
    expect(await screen.findByText("COFIN")).toBeTruthy();
    expect(screen.getByText("Pessoa no órgão").nextElementSibling!.textContent).toBe("Fiscal do contrato");
    expect(screen.getByText("No setor desde").nextElementSibling!.textContent).toBe("22/10/2026 · 4 dias úteis");
    expect(screen.getByText("Última movimentação").nextElementSibling!.textContent).toBe("22/10/2026: Encaminhado à fiscalização");
    expect(screen.getByRole("link", { name: /Abrir no SIGA/ }).getAttribute("href")).toBe(PROCESSO.link);
    expect(screen.getByRole("link", { name: "Ver as movimentações" })).toBeTruthy();
    expect(screen.getByText(/Lido do SIGA às/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Processo ou link do SIGA" })).toBeNull();
  });

  it("sem processo ligado, o campo único já vem com o nº digitado; o link grava o acompanhamento", async () => {
    let gravado = false;
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/siga/medicoes/5/link") { gravado = true; return { id: 3 }; }
      return caminho === "/api/siga" ? { processos: gravado ? [PROCESSO] : [] } : [];
    });
    const { aoMudar } = ver(ENVIADA);
    const campo = await campoProcesso() as HTMLInputElement;
    expect(campo.value).toBe("ORGAO-PRO-2026/00077");
    expect(screen.getByText("Nenhum processo vinculado a esta medição")).toBeTruthy();
    fireEvent.change(campo, { target: { value: ` ${PROCESSO.link} ` } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/siga/medicoes/5/link",
      { method: "POST", body: JSON.stringify({ link: PROCESSO.link }) }));
    expect(await screen.findByText("COFIN")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalled();
  });

  it("o nº (sem link) vai para o nº do SIGA da planilha", async () => {
    api.mockImplementation(async (caminho: string) => (caminho === "/api/siga" ? { processos: [] } : { ok: true }));
    ver(ENVIADA, SEM_NUMERO);
    fireEvent.change(await campoProcesso(), { target: { value: "0041872-33.2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/planilhas/numero-siga",
      { method: "POST", body: JSON.stringify({ numero: "0041872-33.2026" }) }));
  });

  it("link recusado pelo servidor: o erro aparece no campo, que continua aberto", async () => {
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/siga/medicoes/5/link") throw new ApiErro(422, "Link do SIGA inválido: cole o link que o órgão mandou");
      return caminho === "/api/siga" ? { processos: [] } : [];
    });
    ver(ENVIADA);
    fireEvent.change(await campoProcesso(), { target: { value: "https://outro.exemplo.com.br/x" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Link do SIGA inválido: cole o link que o órgão mandou")).toBeTruthy();
    const campo = screen.getByRole("textbox", { name: "Processo ou link do SIGA" });
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(campo.getAttribute("aria-describedby")!)!.textContent).toContain("Link do SIGA inválido");
  });

  it("vazio: o clique diz o que falta, sem gravar", async () => {
    ver(ENVIADA, SEM_NUMERO);
    await campoProcesso();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(screen.getByText("Informe o nº do processo ou o link do SIGA.")).toBeTruthy();
    expect(api).not.toHaveBeenCalledWith("/api/medicoes/5/planilhas/numero-siga", expect.anything());
  });

  it("quem só consulta não vê o campo; vê o nº digitado", async () => {
    render(<PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar={false} aoMudar={() => {}} />);
    expect(await screen.findByText("ORGAO-PRO-2026/00077")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Processo ou link do SIGA" })).toBeNull();
  });

  it("a leitura do SIGA falhou: Falha com Tentar novamente, que lê de novo", async () => {
    api.mockImplementation(async (caminho: string) => { if (caminho === "/api/siga") throw new ApiErro(500, "erro"); return []; });
    ver(ENVIADA);
    expect(await screen.findByText("Não foi possível ler o SIGA agora.")).toBeTruthy();
    respondeSiga([PROCESSO]);
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("COFIN")).toBeTruthy();
  });

  it("obra sem SIGA: o bloco não aparece e o SIGA não é lido", async () => {
    ver(ENVIADA, PLANILHA, { comSiga: false });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/respostas-orgao"));
    expect(api).not.toHaveBeenCalledWith("/api/siga");
    expect(screen.queryByText("Localização do processo")).toBeNull();
  });
});

describe("Respostas do órgão por e-mail (issue #644)", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); });

  const R = (id: number, recebida_em: string, trecho: string) => ({ id, medicao_id: 5, remetente: "fiscal@orgao-a.exemplo.com.br",
    remetente_nome: id === 1 ? "Fiscal do contrato" : null, recebida_em, assunto: "RES: medição", trecho, anexos: [] as string[] });

  it("a leitura que falha diz a falha (não some com o bloco), e Tentar novamente traz as respostas", async () => {
    let caido = true;
    api.mockImplementation(async (caminho: string) => {
      if (caminho !== "/api/medicoes/5/respostas-orgao") return { processos: [] };
      if (caido) throw new Error("fora do ar");
      return [R(1, "2026-11-10T14:00:00Z", "Favor corrigir.")];
    });
    ver(ENVIADA);
    expect(await screen.findByText("Não foi possível ler as respostas por e-mail.")).toBeTruthy();
    caido = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Favor corrigir.")).toBeTruthy();
    expect(screen.queryByText("Não foi possível ler as respostas por e-mail.")).toBeNull();
  });

  it("lista remetente, data, trecho e anexos, na ordem que o servidor mandou", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...R(2, "2026-11-11T13:00:00Z", "Segue o parecer."), anexos: ["BM-123-2026.pdf"] }, R(1, "2026-11-10T14:00:00Z", "Recebido.")]
      : { processos: [] });
    ver(ENVIADA);
    const itens = within(await screen.findByRole("list", { name: "Respostas por e-mail" })).getAllByRole("listitem")
      .filter(li => li.parentElement?.getAttribute("aria-label") === "Respostas por e-mail");
    expect(itens).toHaveLength(2);
    expect(itens[0].textContent).toContain("fiscal@orgao-a.exemplo.com.br");
    expect(itens[0].textContent).toContain("11/11");
    expect(itens[0].textContent).toContain("Segue o parecer.");
    expect(itens[0].textContent).toContain("BM-123-2026.pdf");
    expect(itens[1].textContent).toContain("Fiscal do contrato");
    expect(itens[1].textContent).toContain("Recebido.");
  });

  it("#1016: o corpo guarda as quebras de linha: a linha em branco abre parágrafo, a quebra simples vira <br>", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [R(1, "2026-11-10T14:00:00Z", "Bom dia,\n\nFavor enviar a certidão.\nObrigado.")]
      : { processos: [] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    const corpo = lista.querySelector(".k-mensagem__corpo")!;
    const paragrafos = [...corpo.querySelectorAll("p.k-texto")];
    expect(paragrafos.map(p => p.textContent)).toEqual(["Bom dia,", "Favor enviar a certidão.Obrigado."]);
    expect(paragrafos[1].querySelectorAll("br")).toHaveLength(1);
  });

  it("#996: a resposta do faturamento ao e-mail do espelho não entra na Análise do órgão (vai para o passo Notas)", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...R(2, "2026-11-11T13:00:00Z", "Segue a nota."), envio_tipo: "espelho" }, R(1, "2026-11-10T14:00:00Z", "Recebido.")]
      : { processos: [] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(lista.textContent).toContain("Recebido.");
    expect(lista.textContent).not.toContain("Segue a nota.");
  });

  it("a mensagem de um colega e a resposta automática dizem o que são, e não passam por resposta do órgão", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...R(2, "2026-11-11T13:00:00Z", "Vou conferir."), da_empresa: true }, { ...R(1, "2026-11-10T14:00:00Z", "Estou fora."), ausencia: true }] : { processos: [] });
    ver(ENVIADA);
    const [colega, fora] = within(await screen.findByRole("list", { name: "Respostas por e-mail" })).getAllByRole("listitem");
    expect(within(colega).getByText("Da empresa")).toBeTruthy();
    expect(within(fora).getByText("Resposta automática")).toBeTruthy();
  });

  it("sem resposta registrada a lista não aparece; chega uma leitura nova e a lista é relida", async () => {
    ver(ENVIADA);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/respostas-orgao"));
    expect(screen.queryByRole("list", { name: "Respostas por e-mail" })).toBeNull();
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [R(1, "2026-11-10T14:00:00Z", "Recebido.")] : { processos: [] });
    act(() => { window.dispatchEvent(new Event("respostas-orgao-lidas")); });
    expect(await screen.findByText("Recebido.")).toBeTruthy();
  });

  it("issue #667: a resposta que trouxe o protocolo do SIGA vem marcada e mostra o processo e a posição dele", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...R(2, "2026-11-11T13:00:00Z", "Segue o protocolo."), siga_processo_id: 3 },
         { ...R(1, "2026-11-10T14:00:00Z", "Recebido."), siga_processo_id: null }] : { processos: [PROCESSO] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    const itens = Array.from(lista.children) as HTMLElement[];
    expect(await within(itens[0]).findByText("Protocolo do SIGA")).toBeTruthy();
    expect(itens[0].textContent).toContain("ORGAO-PRO-2026/00077");
    expect(itens[0].textContent).toContain("COFIN");
    expect(within(itens[0]).getByRole("link", { name: /Abrir no SIGA/ }).getAttribute("href")).toBe(PROCESSO.link);
    expect(within(itens[1]).queryByText("Protocolo do SIGA")).toBeNull();
  });

  it("issue #667: a leitura que registra a resposta com o protocolo relê a tela SIGA, e o processo criado aparece", async () => {
    ver(ENVIADA);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/siga"));
    expect(screen.queryByText("COFIN")).toBeNull();
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...R(1, "2026-11-10T14:00:00Z", "Segue o protocolo."), siga_processo_id: 3 }]
      : { processos: [{ ...PROCESSO, link: null, numero: null, ultima: null, movimentacoes: [] }] });
    act(() => { window.dispatchEvent(new Event("respostas-orgao-lidas")); });
    expect(await screen.findByText("Protocolo do SIGA")).toBeTruthy();
    expect((await screen.findAllByText("COFIN")).length).toBeGreaterThan(0);
  });
});

describe("Planilha na resposta do órgão (issue #954)", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); });

  const PL = { tamanho: 20_000, valor_lido_centavos: null, motivo: null, recusa: null, baixada: true };
  const resposta = (planilhas: unknown[]) => [{ id: 1, medicao_id: 5, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: null,
    recebida_em: "2026-11-10T14:00:00Z", assunto: "RES: medição", trecho: "Segue a planilha corrigida.",
    anexos: ["Planilha revisada.xlsx", "Outra.xlsx", "parecer.pdf"], planilhas }];

  it("a lida virou versão; a não lida tem Usar como versão, que grava o total e relê", async () => {
    let usada = false;
    api.mockImplementation(async (caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/medicoes/5/respostas-orgao") return resposta([
        { ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: 2, valor_lido_centavos: 1_234_567 },
        { ...PL, id: 8, nome: "Outra.xlsx", versao: usada ? 3 : null, motivo: "nenhum total da medição reconhecido em aba visível" }]);
      if (caminho === "/api/medicoes/5/respostas-orgao/planilhas/8/usar") {
        expect(JSON.parse(String(opts?.body))).toEqual({ valor: "12.000,01" });
        usada = true;
        return { versao: 3 };
      }
      return { processos: [] };
    });
    const { aoMudar } = ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("parecer.pdf")).toBeTruthy();
    expect(within(lista).getAllByText("Planilha revisada.xlsx")).toHaveLength(1);    // uma vez so', com o arquivo guardado
    expect(within(lista).getByText("Versão 2")).toBeTruthy();
    expect(within(lista).getByText("Não lido: nenhum total da medição reconhecido em aba visível")).toBeTruthy();
    const baixar = within(lista).getAllByRole("link", { name: "Baixar" }).map(a => a.getAttribute("href"));
    expect(baixar).toEqual(["/api/medicoes/5/respostas-orgao/planilhas/7", "/api/medicoes/5/respostas-orgao/planilhas/8"]);
    fireEvent.click(within(lista).getByRole("button", { name: "Usar como versão" }));
    const janela = await screen.findByRole("dialog", { name: "Usar como versão" });
    fireEvent.click(within(janela).getAllByRole("button", { name: "Usar como versão" }).at(-1)!);
    expect(await within(janela).findByText("Informe o total da medição nesta planilha.")).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText(/Total da medição nesta planilha/), { target: { value: "12.000,01" } });
    fireEvent.click(within(janela).getAllByRole("button", { name: "Usar como versão" }).at(-1)!);
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(await within(lista).findByText("Versão 3")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Usar como versão" })).toBeNull();
  });

  it("Usar como versão: enquanto grava, não dá para cancelar", async () => {
    api.mockImplementation((caminho: string) => (caminho.endsWith("/usar") ? new Promise(() => {})
      : Promise.resolve(caminho === "/api/medicoes/5/respostas-orgao" ? resposta([{ ...PL, id: 8, nome: "Outra.xlsx", versao: null }]) : { processos: [] })));
    ver(ENVIADA);
    fireEvent.click(await screen.findByRole("button", { name: "Usar como versão" }));
    const janela = screen.getByRole("dialog", { name: "Usar como versão" });
    fireEvent.change(within(janela).getByLabelText(/Total da medição nesta planilha/), { target: { value: "12.000,01" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Usar como versão" }));
    expect((within(janela).getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
  });

  it("a recusa do servidor (igual a uma versão) aparece no lugar do botão; quem só consulta não vê o botão", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao" ? resposta([
      { ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: null, recusa: "É a mesma planilha da versão 1" },
      { ...PL, id: 8, nome: "Outra.xlsx", versao: null }]) : { processos: [] });
    ver(ENVIADA, PLANILHA, { podeEditar: false });
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("É a mesma planilha da versão 1")).toBeTruthy();
    expect(within(lista).queryByRole("button", { name: "Usar como versão" })).toBeNull();
  });

  it("Baixar a planilha do órgão e o documento anexado: “Baixando…” no link; a recusa diz qual e não troca a página", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao"
      ? [{ ...resposta([{ ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: 2 }])[0], classificacao: "outros", arquivos: [{ id: 8, nome: "ata.pdf", tamanho: 2048 }] }]
      : { processos: [] });
    baixarArquivo.mockResolvedValueOnce("Planilha revisada.xlsx").mockRejectedValueOnce(new ApiErro(404, "Arquivo não encontrado"));
    render(<ProvedorMensagens><PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    const links = within(await screen.findByRole("list", { name: "Respostas por e-mail" })).getAllByRole("link", { name: "Baixar" });
    expect(links.map(a => fireEvent.click(a))).toEqual([false, false]);        // o navegador não abre a rota do arquivo
    expect(links.map(a => a.textContent)).toEqual(["Baixando…", "Baixando…"]);
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([
      ["/api/medicoes/5/respostas-orgao/planilhas/7", "Planilha revisada.xlsx"], ["/api/medicoes/5/respostas-orgao/arquivos/8", "ata.pdf"]]);
    expect(await screen.findByText("Baixado: Planilha revisada.xlsx")).toBeTruthy();
    expect((await screen.findByText("Não foi possível baixar ata.pdf")).closest(".k-toast")!.textContent).toContain("Arquivo não encontrado.");
  });

  it("a de resposta anterior à versão que vale diz isso e mantém o Usar como versão", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao" ? resposta([
      { ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: null, valor_lido_centavos: 1_234_567, chegou_antes_da: 2 }]) : { processos: [] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("Chegou antes da versão 2, que continua valendo")).toBeTruthy();
    expect(within(lista).getByRole("button", { name: "Usar como versão" })).toBeTruthy();
  });

  it("a do dia em que a versão saiu por fora não diz que chegou antes: pede para conferir", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao" ? resposta([
      { ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: null, valor_lido_centavos: 1_234_567, chegou_antes_da: null, mesmo_dia_da: 2 }]) : { processos: [] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("Chegou no dia do envio da versão 2: confira qual vale")).toBeTruthy();
    expect(within(lista).queryByText(/Chegou antes/)).toBeNull();
    expect(within(lista).getByRole("button", { name: "Usar como versão" })).toBeTruthy();
  });

  it("a que não foi baixada (grande demais) fica só com o nome e o motivo, sem Baixar e sem botão", async () => {
    api.mockImplementation(async (caminho: string) => caminho === "/api/medicoes/5/respostas-orgao" ? resposta([
      { ...PL, id: 7, nome: "Planilha revisada.xlsx", versao: null, baixada: false, tamanho: 0,
        motivo: "maior que 25 MB: não foi baixada", recusa: "A planilha não foi baixada do e-mail" }]) : { processos: [] });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("maior que 25 MB: não foi baixada")).toBeTruthy();
    expect(within(lista).queryByRole("link", { name: "Baixar" })).toBeNull();
    expect(within(lista).queryByRole("button", { name: "Usar como versão" })).toBeNull();
  });
});

describe("Classificar a resposta com um clique (issue #957, P13)", () => {
  afterEach(() => { cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); apiForm.mockReset(); });

  const R = { id: 4, medicao_id: 5, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: "Fiscal do contrato",
    recebida_em: "2026-11-10T14:00:00Z", assunto: "RES: medição", trecho: "Falta a certidão.", anexos: [] as string[],
    envio_tipo: "planilha", classificacao: null, arquivos: [], pedido_aberto: false };
  const responde = (r: unknown) => api.mockImplementation(async (caminho: string) =>
    caminho === "/api/medicoes/5/respostas-orgao" ? [r] : { processos: [] });

  it("o aviso do servidor de e-mail diz que não chegou e não pede classificação", async () => {
    responde({ ...R, remetente: "postmaster@orgao-a.exemplo.com.br", remetente_nome: "Correio", assunto: "Não entregue: nota fiscal",
      aviso_automatico: "nao_entregue" });
    ver(ENVIADA);
    const lista = await screen.findByRole("list", { name: "Respostas por e-mail" });
    expect(within(lista).getByText("E-mail não entregue")).toBeTruthy();
    expect(within(lista).getByText("Confira o endereço do destinatário.")).toBeTruthy();
    expect(within(lista).queryByRole("button", { name: "Pediu documento" })).toBeNull();
  });

  it("seis escolhas; o clique grava, relê a lista e a página", async () => {
    responde(R);
    apiForm.mockImplementation(async () => ({}));
    const { aoMudar } = ver(ENVIADA);
    const grupo = await screen.findByRole("group", { name: "Classificar a resposta" });
    expect(within(grupo).getAllByRole("button").map(b => b.textContent)).toEqual(
      ["Pediu documento", "Pediu revisão", "Aprovou", "Informou protocolo", "Nada a fazer", "Outros"]);
    responde({ ...R, classificacao: "pediu_documento", pedido_aberto: true, classificada_por: "Engenheira da obra",
      classificada_em: "2026-11-10 15:00:00" });
    fireEvent.click(within(grupo).getByRole("button", { name: "Pediu documento" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [caminho, fd] = apiForm.mock.calls[0];
    expect(caminho).toBe("/api/medicoes/5/respostas-orgao/4/classificacao");
    expect(fd.get("classificacao")).toBe("pediu_documento");
    expect(await screen.findByText("Pediu documento")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Classificar a resposta" })).toBeNull();
    expect(aoMudar).toHaveBeenCalled();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    expect(screen.getByRole("group", { name: "Classificar a resposta" })).toBeTruthy();
  });

  it("enquanto grava, a escolha clicada gira e as outras esperam; recusada, voltam todas com o motivo", async () => {
    responde(R);
    let recusar!: (e: Error) => void;
    apiForm.mockImplementation(() => new Promise((_, erro) => { recusar = erro; }));
    ver(ENVIADA);
    const grupo = await screen.findByRole("group", { name: "Classificar a resposta" });
    const botao = (nome: string) => within(grupo).getByRole("button", { name: nome });
    fireEvent.click(botao("Aprovou"));
    expect(within(grupo).getAllByRole("button").filter(b => b.getAttribute("aria-busy") === "true")).toEqual([botao("Aprovou")]);
    fireEvent.click(botao("Pediu revisão"));
    expect(apiForm).toHaveBeenCalledTimes(1);
    await act(async () => { recusar(new ApiErro(0, "Sem conexão com o servidor.")); });
    expect(screen.getByRole("alert").textContent).toBe("Sem conexão com o servidor.");
    expect(within(grupo).getAllByRole("button").some(b => b.getAttribute("aria-busy") ?? b.getAttribute("aria-disabled"))).toBe(false);
  });

  const LISTA = "/api/medicoes/5/respostas-orgao";
  const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");

  // a lista de antes ainda na tela, com os botoes soltos: o segundo clique gravava outra escolha por cima
  it("gravada a escolha, os botões só destravam com a lista relida", async () => {
    let reler!: () => void;
    responde(R);
    apiForm.mockImplementation(async () => ({}));
    ver(ENVIADA);
    const grupo = await screen.findByRole("group", { name: "Classificar a resposta" });
    api.mockImplementation((caminho: string) => (caminho === LISTA ? new Promise(ok => { reler = () => ok([{ ...R, classificacao: "aprovou" }]); }) : Promise.resolve({ processos: [] })));
    await act(async () => { fireEvent.click(within(grupo).getByRole("button", { name: "Aprovou" })); });
    fireEvent.click(within(grupo).getByRole("button", { name: "Pediu revisão" }));
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(within(grupo).getByRole("button", { name: "Aprovou" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => reler());
    expect(screen.queryByRole("group", { name: "Classificar a resposta" })).toBeNull();
    expect(screen.getByText("Aprovou")).toBeTruthy();
  });

  it.each([
    ["recusou", new ApiErro(409, "A medição foi cancelada"), "Não foi possível classificar a resposta do órgão", "RES: medição. A medição foi cancelada."],
    ["não respondeu", QUEDA, "Confira se a classificação da resposta do órgão foi salva", "RES: medição. A resposta do servidor não chegou."],
  ])("quem saiu da página enquanto a escolha se gravava lê na mensagem quando o servidor %s", async (_caso, erro, titulo, texto) => {
    responde(R);
    let recusar!: (e: Error) => void;
    apiForm.mockImplementation(() => new Promise((_ok, r) => { recusar = r; }));
    const { rerender } = render(<ProvedorMensagens><PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    fireEvent.click(await screen.findByRole("button", { name: "Aprovou" }));
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await act(async () => recusar(erro));
    const alerta = await screen.findByRole("alert");
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => alerta.querySelector(c)!.textContent)).toEqual([titulo, texto]);
  });

  // cancelar fechava a janela, e a resposta era classificada assim mesmo
  it("Outros: enquanto grava, não dá para cancelar nem mudar o que foi; quem sai da página lê a recusa", async () => {
    responde(R);
    let recusar!: (e: Error) => void;
    apiForm.mockImplementation(() => new Promise((_ok, erro) => { recusar = erro; }));
    const { rerender } = render(<ProvedorMensagens><PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    fireEvent.click(await screen.findByRole("button", { name: "Outros" }));
    const janela = within(screen.getByRole("dialog", { name: "Outros" }));
    fireEvent.change(janela.getByRole("textbox", { name: "O que o órgão disse" }), { target: { value: "Pediu reunião na obra." } });
    fireEvent.click(janela.getByRole("button", { name: "Salvar" }));
    expect((janela.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(janela.queryByRole("button", { name: "Fechar" })).toBeNull();
    expect(janela.getByRole("textbox").matches(":disabled")).toBe(true);
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await act(async () => recusar(new ApiErro(409, "A medição foi cancelada")));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível registrar a classificação da respostaA medição foi cancelada.");
  });

  it("Outros abre a janela; sem texto nem arquivo não grava; com texto grava", async () => {
    responde(R);
    apiForm.mockImplementation(async () => ({}));
    ver(ENVIADA);
    fireEvent.click(await screen.findByRole("button", { name: "Outros" }));
    const janela = screen.getByRole("dialog", { name: "Outros" });
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    expect(await within(janela).findByText("Escreva o que o órgão disse ou anexe o documento.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(within(janela).getByRole("textbox", { name: "O que o órgão disse" }), { target: { value: "Pediu reunião na obra." } });
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const fd = apiForm.mock.calls[0][1];
    expect([fd.get("classificacao"), fd.get("texto")]).toEqual(["outros", "Pediu reunião na obra."]);
  });

  it("Outros com documento diz quanto dele já subiu; a recusa deixa o texto e o documento na janela", async () => {
    responde(R);
    let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: Error) => void;
    apiForm.mockImplementation((_url, _fd, aoProgresso) => new Promise((_, erro) => { andar = aoProgresso!; recusar = erro; }));
    ver(ENVIADA);
    fireEvent.click(await screen.findByRole("button", { name: "Outros" }));
    const janela = screen.getByRole("dialog", { name: "Outros" });
    const salvar = within(janela).getByRole("button", { name: "Salvar" });
    fireEvent.change(janela.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "ata.pdf", { type: "application/pdf" })] } });
    fireEvent.click(salvar);
    expect(salvar.textContent).toBe("Salvando…");
    act(() => andar({ enviados: 5 * 1024, total: 10 * 1024 }));
    expect(salvar.textContent).toBe("Enviando… 50%");
    await demorar();
    expect(within(janela).getByRole("progressbar", { name: "Envio dos arquivos" })).toBeTruthy();
    await act(async () => { recusar(new ApiErro(422, "O PDF não abre")); });
    expect(within(janela).getByRole("alert").textContent).toBe("O PDF não abre");
    expect(within(janela).getByText("ata.pdf")).toBeTruthy();
  });

  it("a classificada em Outros mostra o texto e o documento; quem só consulta não vê os botões", async () => {
    responde({ ...R, envio_tipo: "protocolo", classificacao: "outros", classificacao_texto: "Pediu reunião.",
      arquivos: [{ id: 8, nome: "ata.pdf", tamanho: 2048 }] });
    render(<PassoAnalise m={ENVIADA} planilha={PLANILHA} podeEditar={false} aoMudar={vi.fn()} />);
    expect(await screen.findByText("Pediu reunião.")).toBeTruthy();
    expect(screen.getByText("E-mail da nota")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar" }).getAttribute("href")).toBe("/api/medicoes/5/respostas-orgao/arquivos/8");
    expect(screen.queryByRole("button", { name: "Trocar" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Classificar a resposta" })).toBeNull();
  });

  it("corrigir o texto de Outros mantém o documento, que a janela mostra; o X o tira", async () => {
    responde({ ...R, classificacao: "outros", classificacao_texto: "Pediu reunao.", arquivos: [{ id: 8, nome: "ata.pdf", tamanho: 2048 }] });
    apiForm.mockImplementation(async () => ({}));
    ver(ENVIADA);
    const abrir = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Trocar" }));
      fireEvent.click(screen.getByRole("button", { name: "Outros" }));
      return within(screen.getByRole("dialog", { name: "Outros" }));
    };
    let janela = await abrir();
    expect(janela.getByText("ata.pdf")).toBeTruthy();
    fireEvent.change(janela.getByRole("textbox"), { target: { value: "Pediu reunião." } });
    fireEvent.click(janela.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(["texto", "arquivo", "sem_arquivo"].map(k => apiForm.mock.calls[0][1].get(k))).toEqual(["Pediu reunião.", null, null]);
    janela = await abrir();
    fireEvent.click(janela.getByRole("button", { name: "Tirar ata.pdf" }));
    expect(janela.queryByText("ata.pdf")).toBeNull();
    fireEvent.click(janela.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(2));
    expect(apiForm.mock.calls[1][1].get("sem_arquivo")).toBe("true");
  });

  it("no passo feito as respostas continuam, com a classificação para quem opera", async () => {
    responde(R);
    ver(M, PLANILHA, { atual: "Espelhos", aoIrAtual: vi.fn() });
    expect(await screen.findByRole("group", { name: "Classificar a resposta" })).toBeTruthy();
  });
});

// o servidor gravava, a resposta se perdia, e o passo dizia "Sem conexão com o servidor" ou mandava conferir na lista de antes
describe("a resposta que se perde", () => {
  const QUEDA = new ApiErro(0, "Sem conexão com o servidor."), LISTA = "/api/medicoes/5/respostas-orgao";
  const PDF = "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027", XLSX = "fcab7fcc2b4cffd9bb45003bfc2e468a04ef6f77ca8200a7341f027631584d25";
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); cleanup(); api.mockReset(); api.mockImplementation(async () => ({ processos: [] })); apiForm.mockReset(); });

  /** Grava o que recebe; so' a primeira resposta se perde, e o servidor fica `fora` depois dela. */
  function servidor() {
    const s = { fora: false, pedidos: 0, numero: null as string | null, planilhas: [...PLANILHA.planilhas] as object[],
      resposta: { id: 4, medicao_id: 5, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: null, recebida_em: "2026-11-10T14:00:00Z", assunto: "RES: medição",
        trecho: "Segue.", anexos: ["Outra.xlsx"], envio_tipo: "planilha", classificacao: null, arquivos: [] as object[],
        planilhas: [{ id: 8, nome: "Outra.xlsx", tamanho: 2, versao: null as number | null, valor_lido_centavos: null, motivo: null, recusa: null, baixada: true }] } as Record<string, unknown> };
    const responder = (r: unknown) => { s.pedidos += 1; if (s.pedidos === 1) { s.fora = true; throw QUEDA; } return r; };
    const nova = (fd: { motivo: string | null; inicio: string; fim: string; valor: string; sha256: string | null }) => {
      const versao = s.planilhas.length + 1;
      s.planilhas.push({ id: versao, versao, periodo_inicio: fd.inicio, periodo_fim: fd.fim, motivo: fd.motivo, valor_pedido_centavos: Number(fd.valor.replace(/\D/g, "")),
        sha256: fd.sha256, sha256_planilha: XLSX });
      return versao;
    };
    api.mockImplementation(async (url: string, op?: RequestInit) => {
      if (s.fora) throw QUEDA;
      const corpo = op?.body ? JSON.parse(String(op.body)) : null;
      if (url.endsWith("/usar")) {
        const versao = nova({ motivo: null, inicio: "2026-07-01", fim: "2026-07-31", valor: corpo.valor, sha256: null });
        s.resposta = { ...s.resposta, planilhas: [{ ...(s.resposta.planilhas as object[])[0], versao }] };
        return responder({ versao });
      }
      if (url.endsWith("/numero-siga")) { s.numero = corpo.numero; return responder({}); }
      if (url === LISTA) return [s.resposta];
      return url === "/api/medicoes/5" ? { ...PLANILHA, planilhas: s.planilhas, planilha_siga: { data: null, numero: s.numero } } : { processos: [] };
    });
    apiForm.mockImplementation(async (url, fd, aoProgresso) => {
      aoProgresso?.({ enviados: 9, total: 9 });
      const texto = (k: string) => String(fd.get(k) ?? "");
      if (url.endsWith("/planilhas")) return responder({ versao: nova({ motivo: texto("motivo"), inicio: texto("periodo_inicio"), fim: texto("periodo_fim"), valor: texto("valor"), sha256: PDF }) });
      const f = fd.get("arquivo") as File | null;
      s.resposta = { ...s.resposta, classificacao: texto("classificacao"), classificacao_texto: texto("texto") || null,
        arquivos: [...s.resposta.arquivos as object[], ...(f ? [{ id: 30 + s.pedidos, nome: f.name, tamanho: f.size }] : [])] };
      return responder({});
    });
    return s;
  }
  const naJanela = (nome: string) => within(screen.getByRole("dialog", { name: nome }));
  const escolher = (dentro: HTMLElement, i: number, f: File) => fireEvent.change(dentro.querySelectorAll<HTMLInputElement>("input[type=file]")[i], { target: { files: [f] } });
  async function preencherRevisao() {
    fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
    const caixa = screen.getByRole("region", { name: "Solicitação de revisão" });
    fireEvent.change(within(caixa).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    escolher(caixa, 0, new File(["%PDF"], "oficio.pdf", { type: "application/pdf" }));
    escolher(caixa, 0, new File(["PK"], "planilha-rev01.pdf"));       // a .xlsx e' lida na hora, e a leitura e' de outro teste
  }
  async function preencherOutros() {
    fireEvent.click(await screen.findByRole("button", { name: "Outros" }));
    fireEvent.change(naJanela("Outros").getByRole("textbox", { name: "O que o órgão disse" }), { target: { value: "Pediu reunião na obra." } });
    escolher(screen.getByRole("dialog", { name: "Outros" }), 0, new File(["%PDF"], "ata.pdf", { type: "application/pdf" }));
  }
  const clicar = (nome: string) => act(async () => { fireEvent.click(screen.getAllByRole("button", { name: nome }).at(-1)!); });
  const segundo = () => act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
  const alerta = () => screen.queryByRole("alert")?.textContent ?? "";
  const passo = (planilha: DetalhePlanilha, aoRevisar?: () => void) =>
    <ProvedorMensagens><PassoAnalise m={ENVIADA} planilha={planilha} podeEditar aoMudar={() => {}} aoRevisar={aoRevisar} /></ProvedorMensagens>;

  type Caso = [string, { preencher: () => Promise<void>; botao: string; naoSabe: string; feito: string; planilha?: DetalhePlanilha }];
  it.each<Caso>([
    ["a revisão", { preencher: preencherRevisao, botao: "Registrar revisão", naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Versão 2 registrada." }],
    ["a classificação", { preencher: async () => { await screen.findByRole("button", { name: "Aprovou" }); }, botao: "Aprovou",
      naoSabe: "Não foi possível confirmar se a classificação da resposta do órgão foi salva. Sem conexão com o servidor.", feito: "Resposta classificada: Aprovou." }],
    ["Outros, com documento", { preencher: preencherOutros, botao: "Salvar", naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Resposta classificada: Outros." }],
    ["Usar como versão", { botao: "Usar como versão", naoSabe: "Não foi possível confirmar se a planilha foi registrada como versão. Sem conexão com o servidor.", feito: "Versão 2 registrada.",
      preencher: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Usar como versão" }));
        fireEvent.change(naJanela("Usar como versão").getByLabelText(/Total da medição nesta planilha/), { target: { value: "12.000,01" } });
      } }],
    ["o processo do SIGA", { botao: "Salvar", planilha: SEM_NUMERO, naoSabe: "Não foi possível confirmar se o processo foi salvo. Sem conexão com o servidor.", feito: "Processo salvo.",
      preencher: async () => { fireEvent.change(await screen.findByLabelText("Processo ou link do SIGA"), { target: { value: "ORGAO-PRO-2026/00077" } }); } }],
  ])("%s: sem servidor, diz que não sabe; com ele de volta, termina como sempre, sem gravar de novo", async (_nome, { preencher, botao, naoSabe, feito, planilha = PLANILHA }) => {
    const s = servidor();
    render(passo(planilha));
    await preencher();
    await clicar(botao);
    expect([alerta() || document.querySelector(".k-campo__mensagem")?.textContent, s.pedidos]).toEqual([naoSabe, 1]);
    s.fora = false;
    await segundo();
    expect(await screen.findByText(feito)).toBeTruthy();
    expect([alerta(), screen.queryByRole("dialog"), screen.queryByRole("region", { name: "Solicitação de revisão" }), s.pedidos]).toEqual(["", null, null, 1]);
  });

  it("corrigir o valor da revisão e registrar de novo leva o valor corrigido", async () => {
    const s = servidor(), aoRevisar = vi.fn();
    render(passo(PLANILHA, aoRevisar));
    await preencherRevisao();
    await clicar("Registrar revisão");
    s.fora = false;
    fireEvent.change(screen.getByLabelText(/Valor solicitado/), { target: { value: "13.000,00" } });
    await clicar("Registrar revisão");
    await waitFor(() => expect(aoRevisar).toHaveBeenCalled());
    expect(s.planilhas.slice(1).map(v => (v as { valor_pedido_centavos: number }).valor_pedido_centavos)).toEqual([1234567, 1300000]);
  });

  it("“Outros” com o texto corrigido, sem resposta outra vez: só o texto que entrou vale como salvo", async () => {
    const s = servidor();
    render(passo(PLANILHA));
    await preencherOutros();
    await clicar("Salvar");
    s.fora = false;
    fireEvent.change(naJanela("Outros").getByRole("textbox"), { target: { value: "Pediu reunião no escritório." } });
    apiForm.mockImplementation(async () => { throw QUEDA; });
    await clicar("Salvar");
    expect(alerta()).toBe("Sem conexão com o servidor.");
    expect(screen.queryByText("Resposta classificada: Outros.")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * MS_PERGUNTA); });
    expect(alerta()).toBe(JA_ENTROU);
    expect(screen.getByRole("alert").className).toContain("k-aviso--alerta");
  });
});

// #1079 (A34): o nº do SIGA gravado com espaco ou noutra caixa e' o mesmo processo da tela SIGA
describe("processoDa", () => {
  it("acha o processo solto pelo nº sem olhar espaços nem caixa", async () => {
    const { processoDa } = await import("./PassoAnalise");
    const p = { id: 3, numero: "SINFRAPRO 202626303", medicao_id: null } as unknown as Parameters<typeof processoDa>[0][number];
    expect(processoDa([p], 5, "sinfrapro202626303")).toBe(p);
    expect(processoDa([p], 5, "SINFRAPRO202626304")).toBeNull();
    expect(processoDa([p], 5, null)).toBeNull();
    const envio = { numero: "sinfrapro202626303", codigo: null };
    const anterior = { ...p, medicao_id: 5, numero: "OUTRO" };
    expect(processoDa([anterior, p], 5, envio.numero, envio)).toBe(p);
    const par = { ...p, medicao_id: 6, medicao_ids: [5, 6], codigo: "EXEMPLO" };
    expect(processoDa([par], 5, null, { numero: null, codigo: "EXEMPLO" })).toBe(par);
    expect(processoDa([par], 7, null, { numero: null, codigo: "EXEMPLO" })).toBeNull();
    expect(processoDa([{ ...p, medicao_id: 6, codigo: "EXEMPLO" }], 5, null, { numero: null, codigo: "EXEMPLO" })).toBeNull();
  });
});

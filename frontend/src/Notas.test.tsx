import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { Notas } from "./Notas";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// o passo mora dentro da Moldura, que traz o provedor da mensagem flutuante
const montar = (el: ReactElement) => render(<ProvedorMensagens>{el}</ProvedorMensagens>);
const texto = (el: Element | null) => (el?.textContent ?? "").replace(/\s/g, " ");
const soltarEm = (raiz: HTMLElement | Document, arquivos: File[]) =>
  fireEvent.drop(raiz.querySelector(".k-soltar")!, { dataTransfer: { files: arquivos } });
const pdf = (nome = "nota.pdf") => new File(["x"], nome, { type: "application/pdf" });

const medicao = { id: 1, numero: 27, tipo: "execucao", competencia: "2026-08", estado: "espelho_enviado" } as any;

const DADOS = {
  esperadas: [
    { chave: "medicao", natureza: "medicao", emissor: "lotufo", municipio: "Cuiabá", valor: 50000000,
      iss: 1000000, inss: 2000000, irrf: 500000, ibs: null, cbs: null, liquido: 46500000, nota_id: null },
  ],
  notas: [],
  faltam: 1,
  pode_declarar: true,
};
const nota = (extra: Record<string, unknown> = {}) => ({
  alocacao_id: 77, nota_id: 5, coligada: 1, numero: "2288", serie: null, emissao: "2026-09-14", valor_centavos: 50000000,
  valor_pdf_centavos: 50000000, origem_nota: "pdf", confirmacao: "aguardando_rm", documento_id: 3, conferencia: [],
  justificativa: null, leitura: "cuiaba", municipio: "Cuiabá", regra: "pdf", recebido_centavos: 0, ...extra });
const comNota = (n: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  ...DADOS, faltam: 0, pode_declarar: false, esperadas: [{ ...DADOS.esperadas[0], nota_id: 5 }], notas: [nota(n)], ...extra });
const ISS_DIVERGE = { conferencia: [{ campo: "iss", espelho: 1000000, nota: 1000200, grau: "divergente" }] };

describe("Notas: a tabela das notas esperadas", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("a nota que falta: natureza, empresa e município, valor, “aguardando” e o Anexar da linha", async () => {
    api.mockResolvedValueOnce(DADOS);
    const aoContar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} aoContar={aoContar} />);
    const tabela = await screen.findByRole("table", { name: "Notas esperadas da medição" });
    expect(within(tabela).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Nota esperada", "Valor", "Nota fiscal", "Com o espelho", "No RM", "Ação"]);
    const linha = within(tabela).getAllByRole("row")[1];
    expect(within(linha).getByRole("rowheader").textContent).toBe("MediçãoLotufo · Cuiabá");
    expect(texto(linha)).toContain("R$ 500.000,00");
    expect(within(linha).getByText("aguardando").className).toContain("k-selo--alerta");
    expect(within(linha).getByRole("button", { name: "Anexar a nota de Lotufo · Cuiabá" })).toBeTruthy();
    // a nota que falta tambem espera o RM, que a importa sozinho (protótipo)
    expect(within(linha).getByText("aguardando o RM").className).toContain("k-selo--neutro");
    // a contagem sobe para o selo "n de N" do passo
    await waitFor(() => expect(aoContar).toHaveBeenLastCalledWith({ feitas: 0, total: 1 }));
    // sem nota vinculada, declarar completas nao aparece
    expect(screen.queryByRole("button", { name: "Declarar as notas completas" })).toBeNull();
  });

  it("a nota que chegou: nº, data, como entrou, “confere” com o espelho e a situação no RM", async () => {
    const rm = nota({ alocacao_id: 78, nota_id: 6, numero: "2290", documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "confirmada" });
    api.mockResolvedValueOnce({ ...comNota({}), esperadas: [{ ...DADOS.esperadas[0], nota_id: 5 }, { ...DADOS.esperadas[0], chave: "b", nota_id: 6 }],
      notas: [nota(), rm] });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const [, pdfLinha, rmLinha] = within(await screen.findByRole("table")).getAllByRole("row");
    expect(texto(within(pdfLinha).getAllByRole("cell")[1])).toBe("nº 2288 · 14/09/2026PDF anexado");
    expect(within(pdfLinha).getByText("confere").className).toContain("k-selo--bom");
    expect(within(pdfLinha).getByText("aguardando o RM").className).toContain("k-selo--neutro");
    expect(texto(within(rmLinha).getAllByRole("cell")[1])).toContain("vinculada pelo RM");
    expect(within(rmLinha).getByText("confirmada").className).toContain("k-selo--bom");
  });

  it("a nota digitada (sem leitura) diz “digitada”; só no RM e divergente do RM têm selo próprio", async () => {
    api.mockResolvedValueOnce({ ...comNota({ leitura: null, confirmacao: "so_rm" }) });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    expect(await screen.findByText("digitada")).toBeTruthy();
    expect(screen.getByText("somente no RM").className).toContain("k-selo--alerta");
    cleanup(); api.mockReset();
    api.mockResolvedValueOnce({ ...comNota({ confirmacao: "divergente" }) });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    expect((await screen.findByText("divergente do RM")).className).toContain("k-selo--ruim");
  });

  it("a nota divergente: a linha em vermelho, “diverge” e a linha de detalhe com o espelho e a nota (G3-11)", async () => {
    api.mockResolvedValueOnce(comNota({ conferencia: [...ISS_DIVERGE.conferencia, { campo: "irrf", espelho: 500000, nota: 500001, grau: "arredondamento" }] }));
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar aoMudar={() => {}} />);
    const linhas = within(await screen.findByRole("table")).getAllByRole("row");
    expect(linhas).toHaveLength(3);                       // cabecalho, a nota e o detalhe
    expect(linhas[1].className).toContain("k-tabela__linha--ruim");
    expect(within(linhas[1]).getByText("diverge").className).toContain("k-selo--ruim");
    expect(linhas[2].className).toContain("k-tabela__detalhe");
    expect(texto(linhas[2].querySelector("p"))).toBe("ISS: espelho R$ 10.000,00 · nota R$ 10.002,00");
    // o arredondamento de 1 centavo nao vira frase
    expect(screen.queryByText(/IRRF/)).toBeNull();
    expect(screen.getByLabelText("Justificativa da divergência da Nota 2288")).toBeTruthy();
  });

  it("líquido e município divergentes nomeiam o campo; o município mostra os dois nomes", async () => {
    api.mockResolvedValueOnce(comNota({ conferencia: [{ campo: "liquido", espelho: 46500000, nota: 46505000, grau: "divergente" },
      { campo: "municipio", espelho: "Cuiabá", nota: "Várzea Grande", grau: "divergente" }] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const detalhe = (await screen.findByRole("table")).querySelector(".k-tabela__detalhe")!;
    const frases = Array.from(detalhe.querySelectorAll("p")).map(texto);
    expect(frases).toEqual(["Líquido: espelho R$ 465.000,00 · nota R$ 465.050,00", "Município: espelho Cuiabá · nota Várzea Grande"]);
  });

  it("conferência antiga que hoje bate com o espelho (versão nova) não mostra diferença", async () => {
    api.mockResolvedValueOnce({ ...comNota(ISS_DIVERGE), esperadas: [{ ...DADOS.esperadas[0], iss: 1000200, nota_id: 5 }] });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    expect(await screen.findByText("confere")).toBeTruthy();
    expect(screen.getByRole("table").querySelector(".k-tabela__detalhe")).toBeNull();
  });

  it("salvar a justificativa: vazia não vai; com texto vai ao servidor, com o girador no botão, e a mensagem confirma", async () => {
    let gravar: (v: unknown) => void = () => {};
    api.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") return new Promise(r => { gravar = r; });
      return Promise.resolve(url.endsWith("/notas") ? comNota(ISS_DIVERGE) : {});
    });
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Salvar justificativa" }));
    expect(screen.getByText("Escreva a justificativa.")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Justificativa da divergência da Nota 2288"), { target: { value: " Alíquota nova do município " } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar justificativa" }));
    expect(screen.getByRole("button", { name: "Salvar justificativa" }).getAttribute("aria-busy")).toBe("true");
    expect(api).toHaveBeenCalledWith("/api/notas/5/justificar", expect.objectContaining({
      method: "POST", body: JSON.stringify({ justificativa: "Alíquota nova do município" }) }));
    gravar({ ok: true });
    expect(await screen.findByText("Justificativa salva.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a nota justificada mostra o selo e o texto, sem o campo", async () => {
    api.mockResolvedValueOnce(comNota({ ...ISS_DIVERGE, justificativa: "Alíquota nova do município" }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const linhas = within(await screen.findByRole("table")).getAllByRole("row");
    expect(linhas[1].className).not.toContain("--ruim");
    expect(within(linhas[1]).getByText("justificada").className).toContain("k-selo--neutro");
    expect(texto(linhas[2])).toContain("justificada “Alíquota nova do município”");
    expect(screen.queryByLabelText(/Justificativa da divergência/)).toBeNull();
  });

  it("a leitura que falha diz o motivo e tenta de novo", async () => {
    api.mockRejectedValueOnce(new ApiErro(500, "Serviço indisponível")).mockResolvedValueOnce(DADOS);
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Serviço indisponível");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table")).toBeTruthy();
  });

  it("as notas que o RM vinculou fora das esperadas ficam num bloco próprio", async () => {
    const solta = nota({ alocacao_id: 90, nota_id: 9, numero: "2301", documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "so_rm", valor_centavos: 412000 });
    api.mockResolvedValueOnce({ ...DADOS, notas: [solta] });
    montar(<Notas medicao={medicao} podeEditar podeDesfazer aoMudar={() => {}} />);
    const fora = await screen.findByRole("table", { name: "Notas vinculadas fora das esperadas" });
    expect(texto(fora)).toContain("Nota 2301 · 14/09/2026");
    expect(texto(fora)).toContain("R$ 4.120,00");
    expect(texto(fora)).toContain("vinculada pelo RM a esta medição");
    expect(screen.getByText(/use ⋯ › Desfazer vínculo/)).toBeTruthy();
    expect(within(fora).getByRole("button", { name: "Mais ações da Nota 2301" })).toBeTruthy();
  });
});

describe("Notas: soltar os PDFs", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const LIDA = { documento_id: 9, repetido: false, nota_id: 4, conferencia: [], faltam: 0, estado: "nota_emitida",
    leitura: { ok: true, motivo: null, leiaute: "cuiaba", numero: 2301 } };

  it("o PDF solto é anexado e lido contra o espelho; o que não é PDF é dito", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValue(LIDA);
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    await screen.findByText("O RM importa a nota automaticamente. Em caso de demora, solte o PDF aqui.");
    soltarEm(document, [pdf(), new File(["x"], "leia.txt", { type: "text/plain" })]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));   // o que nao e' PDF nao vai
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/1/notas");
    expect((apiForm.mock.lastCall![1] as FormData).get("tipo_doc")).toBe("nfs");
    const lida = await screen.findByText("Nota 2301 lida e vinculada; confere com o espelho");
    expect(lida.closest("li")!.textContent).toContain("nota.pdf · notas completas: medição em Nota emitida");
    expect(screen.getByText("leia.txt: não é PDF, não foi anexado.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("enquanto lê, a área de soltar dá lugar ao “Lendo…” e o Anexar da linha fica preso", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockReturnValue(new Promise(() => {}));      // o primeiro anexo nunca termina
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("a.pdf"), pdf("b.pdf")]);
    expect(await screen.findByText("Lendo…")).toBeTruthy();
    expect(screen.getByText("Na fila")).toBeTruthy();
    expect(document.querySelector(".k-soltar")).toBeNull();
    expect(screen.getByRole("button", { name: "Anexar a nota de Lotufo · Cuiabá" }).getAttribute("aria-disabled")).toBe("true");
    expect(apiForm).toHaveBeenCalledTimes(1);
  });

  it("o Anexar da linha manda nota fiscal mesmo com a marca da FRC; a área de soltar segue a marca", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValue(LIDA);
    montar(<Notas medicao={medicao} rotulo="Execução · 27ª Medição" podeEditar comFrc aoMudar={() => {}} />);
    await screen.findByRole("table");
    fireEvent.click(screen.getByLabelText("É a fatura do consórcio (FRC)"));
    const campo = screen.getByLabelText("Anexar a nota: Execução · 27ª Medição") as HTMLInputElement;
    const clique = vi.spyOn(campo, "click");
    fireEvent.click(screen.getByRole("button", { name: "Anexar a nota de Lotufo · Cuiabá" }));
    expect(clique).toHaveBeenCalled();
    fireEvent.change(campo, { target: { files: [pdf()] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect((apiForm.mock.lastCall![1] as FormData).get("tipo_doc")).toBe("nfs");
    await waitFor(() => expect(document.querySelector(".k-soltar")).not.toBeNull());
    soltarEm(document, [pdf("frc.pdf")]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(2));
    expect((apiForm.mock.lastCall![1] as FormData).get("tipo_doc")).toBe("fatura");
  });

  it("sem consórcio, a marca da FRC não aparece", async () => {
    api.mockResolvedValue(DADOS);
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    expect(screen.queryByLabelText("É a fatura do consórcio (FRC)")).toBeNull();
  });

  it("quem só consulta vê só o “aguardando”: sem Anexar, sem área de soltar", async () => {
    api.mockResolvedValue(DADOS);
    montar(<Notas medicao={medicao} podeEditar={false} aoMudar={() => {}} />);
    expect(await screen.findByText("aguardando")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.querySelector(".k-soltar")).toBeNull();
  });

  it("espelho sem nota há 7 dias úteis: a área de soltar chama a atenção", async () => {
    api.mockResolvedValue(DADOS);
    const { unmount } = montar(<Notas medicao={medicao} podeEditar forte aoMudar={() => {}} />);
    await screen.findByRole("table");
    expect(document.querySelector(".k-soltar")!.getAttribute("data-estado")).toBe("passar");
    unmount();
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    expect(document.querySelector(".k-soltar")!.getAttribute("data-estado")).toBeNull();
  });

  it("no passo feito, a área de soltar só aparece se ainda falta nota", async () => {
    api.mockResolvedValue(comNota({}));
    const { unmount } = montar(<Notas medicao={medicao} podeEditar feito aoMudar={() => {}} />);
    await screen.findByText("nº 2288");
    expect(document.querySelector(".k-soltar")).toBeNull();
    unmount();
    api.mockResolvedValue(DADOS);
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={() => {}} />);
    await screen.findByRole("table");
    expect(document.querySelector(".k-soltar")).not.toBeNull();
  });

  // issue #188: a execucao e o reajuste em dois blocos; cada um anexa na sua medicao
  it("dois blocos: o título e o anexo de cada um vão para a medição do bloco", async () => {
    api.mockImplementation(async (url: string) => url === "/api/medicoes/1/notas" ? DADOS : { ...DADOS, faltam: 2,
      esperadas: [DADOS.esperadas[0], { ...DADOS.esperadas[0], chave: "reajuste-2", municipio: "Várzea Grande" }] });
    apiForm.mockResolvedValue(LIDA);
    const reajuste = { ...medicao, id: 2, tipo: "reajuste" };
    montar(<>
      <Notas medicao={medicao} rotulo="Execução · 27ª Medição" podeEditar aoMudar={() => {}} />
      <Notas medicao={reajuste} rotulo="Reajuste da 27ª Medição" podeEditar aoMudar={() => {}} />
    </>);
    const bloco = await screen.findByRole("region", { name: "Reajuste da 27ª Medição" });
    expect(within(bloco).getByRole("heading", { name: "Reajuste da 27ª Medição" })).toBeTruthy();
    await within(bloco).findByRole("table", { name: "Notas esperadas: Reajuste da 27ª Medição" });
    soltarEm(bloco, [pdf()]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledWith("/api/medicoes/2/notas", expect.any(FormData)));
    expect(apiForm).toHaveBeenCalledTimes(1);
  });
});

// issue #190: o valor da nota manual se digita como em caixa registradora e vai ao servidor no mesmo formato
describe("Notas: a nota que não se lê (número, data e valor)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const SEM_LEITURA = { documento_id: 9, repetido: false, nota_id: null, conferencia: [], faltam: 1,
    estado: "espelho_enviado", leitura: { ok: false, motivo: "sem-texto" } };

  it("o PDF sem texto abre o formulário na linha dele; vazio não vai; digitar 5000000 manda \"50.000,00\"", async () => {
    apiForm.mockResolvedValue(SEM_LEITURA);
    let registrar: (v: unknown) => void = () => {};
    api.mockImplementation((_url: string, opts?: { method?: string }) =>
      opts?.method === "POST" ? new Promise(r => { registrar = r; }) : Promise.resolve(DADOS));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = (await screen.findByText("scan.pdf: o PDF não tem texto: informe número, data e valor")).closest("li")!;
    expect(item.className).toContain("medicao-lista__item--quebra");
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(within(item).getByText("Informe o número da nota, só com algarismos.")).toBeTruthy();
    expect(within(item).getByText("Informe a data de emissão.")).toBeTruthy();
    expect(within(item).getByText("Informe o valor bruto.")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(2);                 // as duas leituras; nada gravado
    fireEvent.change(within(item).getByLabelText(/Número da nota/), { target: { value: "2290" } });
    fireEvent.change(within(item).getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    const valor = within(item).getByLabelText(/Valor bruto/) as HTMLInputElement;
    for (const c of "5000000") fireEvent.input(valor, { target: { value: valor.value + c }, inputType: "insertText", data: c });
    expect(valor.value).toBe("50.000,00");
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(within(item).getByRole("button", { name: "Registrar nota" }).getAttribute("aria-busy")).toBe("true");
    expect(api).toHaveBeenCalledWith("/api/medicoes/1/notas/manual", expect.objectContaining({
      method: "POST", body: JSON.stringify({ documento_id: 9, numero: 2290, emissao: "2026-09-14", valor: "50.000,00" }) }));
    registrar({ nota_id: 5, conferencia: [], faltam: 0, estado: "nota_emitida" });
    expect(await screen.findByText("Nota 2290 registrada manualmente e vinculada; medição em Nota emitida")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Registrar nota" })).toBeNull();
  });

  it("a recusa do registro fica no formulário, sem perder o digitado; “Manter somente o arquivo” fecha", async () => {
    apiForm.mockResolvedValue(SEM_LEITURA);
    api.mockImplementation((_url: string, opts?: { method?: string }) =>
      opts?.method === "POST" ? Promise.reject(new ApiErro(422, "Número e valor da nota têm que ser positivos")) : Promise.resolve(DADOS));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = (await screen.findByText(/scan\.pdf: o PDF não tem texto/)).closest("li")!;
    fireEvent.change(within(item).getByLabelText(/Número da nota/), { target: { value: "2290" } });
    fireEvent.change(within(item).getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    fireEvent.input(within(item).getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect((await within(item).findByRole("alert")).textContent).toBe("Número e valor da nota têm que ser positivos");
    expect((within(item).getByLabelText(/Número da nota/) as HTMLInputElement).value).toBe("2290");
    fireEvent.click(within(item).getByRole("button", { name: "Manter somente o arquivo" }));
    expect(screen.queryByRole("button", { name: "Registrar nota" })).toBeNull();
  });

  it("o PDF já anexado sem leitura oferece informar número, data e valor", async () => {
    api.mockResolvedValue({ ...DADOS, documentos_sem_nota: [{ documento_id: 12, nome: "antigo.pdf" }] });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const lista = await screen.findByRole("list", { name: "PDFs sem leitura" });
    expect(within(lista).getByRole("link", { name: "antigo.pdf" }).getAttribute("href")).toBe("/api/medicoes/1/documentos/12");
    fireEvent.click(within(lista).getByRole("button", { name: "Informar número, data e valor" }));
    expect(screen.getByText("antigo.pdf: PDF sem leitura")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Registrar nota" })).toBeTruthy();
  });
});

describe("Notas: declarar completas e desfazer o vínculo", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("declarar as notas completas pede a justificativa numa janela", async () => {
    const parcial = { ...comNota({}), faltam: 1, pode_declarar: true,
      esperadas: [{ ...DADOS.esperadas[0], nota_id: 5 }, { ...DADOS.esperadas[0], chave: "reajuste" }] };
    let declarar: (v: unknown) => void = () => {};
    api.mockImplementation((_url: string, opts?: { method?: string }) =>
      opts?.method === "POST" ? new Promise(r => { declarar = r; }) : Promise.resolve(parcial));
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Declarar as notas completas" }));
    const janela = within(screen.getByRole("dialog", { name: "Declarar as notas completas" }));
    expect(janela.getByText(/Falta 1 nota esperada/)).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Declarar completas" }));
    expect(janela.getByText("Informe a justificativa.")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "Sem reajuste nesta competência" } });
    fireEvent.click(janela.getByRole("button", { name: "Declarar completas" }));
    expect(janela.getByRole("button", { name: "Declarar completas" }).getAttribute("aria-busy")).toBe("true");
    expect(api).toHaveBeenCalledWith("/api/medicoes/1/notas/completa", expect.objectContaining({
      method: "POST", body: JSON.stringify({ justificativa: "Sem reajuste nesta competência" }) }));
    declarar({ ok: true });
    expect(await screen.findByText("Notas declaradas completas.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  // issue #71: so' o admin desfaz o vinculo, e com motivo
  const DO_RM = comNota({ documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "so_rm" });

  it("sem ser admin, não oferece desfazer o vínculo da nota", async () => {
    api.mockResolvedValueOnce(DO_RM);
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByText("nº 2288");
    expect(screen.queryByRole("button", { name: /Mais ações/ })).toBeNull();
  });

  it("nota que veio do PDF anexado na medição não oferece desfazer o vínculo (o servidor recusa)", async () => {
    api.mockResolvedValueOnce(comNota({}));
    montar(<Notas medicao={medicao} podeEditar podeDesfazer aoMudar={() => {}} />);
    await screen.findByText("nº 2288");
    expect(screen.queryByRole("button", { name: /Mais ações/ })).toBeNull();
  });

  it("o admin desfaz o vínculo pelo ⋯ da linha, numa janela com o motivo", async () => {
    api.mockResolvedValueOnce(DO_RM);
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar={false} podeDesfazer aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Mais ações da Nota 2288" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desfazer vínculo" }));
    const dialogo = screen.getByRole("dialog", { name: "Desfazer vínculo" });
    const janela = within(dialogo);
    expect(texto(dialogo)).toContain("Nota 2288 · R$ 500.000,00 · vinculada pelo RM");
    expect(janela.getByText("A nota deixa de faturar esta medição e volta para a Conferência com o RM.")).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Desfazer vínculo" }));
    expect(janela.getByText("Informe o motivo.")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.change(janela.getByLabelText(/Motivo/), { target: { value: "NF de outra obra" } });
    api.mockResolvedValueOnce({ ok: true, estado: "nota_emitida" });
    api.mockResolvedValueOnce({ ...DADOS });
    fireEvent.click(janela.getByRole("button", { name: "Desfazer vínculo" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/1/notas/alocacoes/77/desfazer", expect.objectContaining({
      method: "POST", body: JSON.stringify({ motivo: "NF de outra obra" }) })));
    expect(await screen.findByText("Vínculo desfeito.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a recusa do desfazer fica na janela", async () => {
    api.mockResolvedValueOnce(DO_RM);
    montar(<Notas medicao={medicao} podeEditar={false} podeDesfazer aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Mais ações da Nota 2288" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desfazer vínculo" }));
    const janela = within(screen.getByRole("dialog", { name: "Desfazer vínculo" }));
    fireEvent.change(janela.getByLabelText(/Motivo/), { target: { value: "NF de outra obra" } });
    api.mockRejectedValueOnce(new ApiErro(409, "A nota já foi enviada ao órgão"));
    fireEvent.click(janela.getByRole("button", { name: "Desfazer vínculo" }));
    expect((await janela.findByRole("alert")).textContent).toBe("A nota já foi enviada ao órgão");
  });
});

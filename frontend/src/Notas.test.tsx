import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { demorar, sairDaVista } from "./arquivosTeste";
import { Notas } from "./Notas";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { hojeLocal } from "./tempo";
import { MS_PERGUNTA } from "./pedidoConferido";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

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

  it("a nota que falta: natureza, empresa e município, valor, “aguardando”; com a área de envio, sem o Anexar da linha", async () => {
    api.mockResolvedValueOnce(DADOS);
    const aoContar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} aoContar={aoContar} />);
    const tabela = await screen.findByRole("table", { name: "Notas esperadas da medição" });
    expect(within(tabela).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Nota esperada", "Valor", "Nota fiscal", "Com o espelho", "No RM", "Ação"]);
    const linha = within(tabela).getAllByRole("row")[1];
    expect(within(linha).getByRole("rowheader").textContent).toBe("MediçãoLotufo · Cuiabá");
    expect(texto(linha)).toContain("R$ 500.000,00");
    expect(within(linha).getByText("aguardando").className).toContain("k-selo--alerta");
    // pedido do dono (16/12/2026, #1072): a área de envio faz o que o Anexar fazia
    expect(within(linha).queryByRole("button", { name: /Anexar/ })).toBeNull();
    expect(document.querySelector(".k-soltar")).not.toBeNull();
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

  it.each([true, false])("a nota que a impressão mostra cancelada não diz “confere”, e a que a substitui ainda falta: %s", async (falta) => {
    const aoContar = vi.fn();
    api.mockResolvedValueOnce(comNota({ cancelada: true, falta_a_nova: falta }));
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar feito aoMudar={() => {}} aoContar={aoContar} />);
    const linha = within(await screen.findByRole("table")).getAllByRole("row")[1];
    expect(texto(within(linha).getAllByRole("cell")[2])).toBe(falta ? "canceladafalta a nova" : "cancelada");
    expect(within(linha).getByText("cancelada").className).toContain("k-selo--ruim");
    await waitFor(() => expect(aoContar).toHaveBeenLastCalledWith({ feitas: falta ? 0 : 1, total: 1 }));
    // no passo já feito, a área de soltar volta para a nova
    expect(document.querySelector(".k-soltar") !== null).toBe(falta);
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
    // #996: sem campo de justificativa escrita na linha; a nota espera o "Validar"
    expect(screen.queryByLabelText(/Justificativa da divergência/)).toBeNull();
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

  // #996: o "Validar" com a regra dos tres grupos (o servidor confere o mesmo)
  const aValidar = (grupo: number, diferencas: unknown[] = []) => ({ nota_id: 5, numero: 2288, emissao: "2026-09-14",
    valor_centavos: 50000000, grupo, pela_resposta: true, diferencas });
  const ISS_ACIMA = [{ campo: "iss", espelho: 1000000, nota: 1000200, grau: "divergente" }];
  const VALOR_DIFERENTE = [{ campo: "valor", espelho: 50000000, nota: 50000001, grau: "divergente" }];
  const responderValidar = (dados: unknown, resposta: unknown = { validadas: [5], estado: "nota_emitida", faltam: 0 }) =>
    api.mockImplementation((url: string, opts?: { method?: string }) =>
      Promise.resolve(opts?.method === "POST" ? resposta : url.endsWith("/notas") ? dados : {}));
  const posts = () => api.mock.calls.filter(c => (c[1] as { method?: string } | undefined)?.method === "POST");

  it("grupo 1 (confere ou só arredondamento): o Validar segue direto, sem janela, e a mensagem confirma", async () => {
    responderValidar(comNota({}, { a_validar: [aValidar(1)] }));
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    await waitFor(() => expect(posts()).toEqual([["/api/medicoes/1/notas/validar",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ confirmar: false, vistas: [{ nota_id: 5, diferencas: [] }] }) })]]));
    expect(await screen.findByText("Notas validadas.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalled();
  });

  it("grupo 2 (retenção acima do arredondamento): a janela mostra espelho e nota campo a campo e confirma sem texto", async () => {
    responderValidar(comNota(ISS_DIVERGE, { a_validar: [aValidar(2, ISS_ACIMA)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(within(janela).getByRole("heading", { name: "Validar as notas" })).toBeTruthy();
    const t = within(janela).getByRole("table", { name: "Nota 2288: espelho e nota" });
    expect(texto(within(t).getAllByRole("row")[1])).toBe("ISSR$ 10.000,00R$ 10.002,00");
    expect(within(janela).queryByRole("textbox")).toBeNull();         // nenhum texto a escrever
    expect(posts()).toEqual([]);
    fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(posts()).toEqual([["/api/medicoes/1/notas/validar",
      expect.objectContaining({ body: JSON.stringify({ confirmar: true, vistas: [{ nota_id: 5, diferencas: ISS_ACIMA }] }) })]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a nota que chega com a janela aberta não se valida junto: a recusa diz qual, e a janela passa a mostrá-la", async () => {
    const MUDOU = "As notas a validar mudaram enquanto esta página estava aberta: chegou a NF 2289. Confira e valide de novo";
    let dados = comNota(ISS_DIVERGE, { a_validar: [aValidar(2, ISS_ACIMA)] });
    api.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") throw new ApiErro(409, MUDOU);
      return url.endsWith("/notas") ? dados : {};
    });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    dados = comNota(ISS_DIVERGE, { a_validar: [aValidar(2, ISS_ACIMA), { ...aValidar(2, ISS_ACIMA), nota_id: 6, numero: 2289 }] });
    fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" }));
    expect(await within(janela).findByText(MUDOU)).toBeTruthy();
    expect(await within(janela).findByRole("table", { name: "Nota 2289: espelho e nota" })).toBeTruthy();
  });

  it("grupo 3 (valor bruto, tomador ou município): a janela não deixa seguir e diz o que fazer", async () => {
    responderValidar(comNota({ conferencia: VALOR_DIFERENTE }, { a_validar: [aValidar(3, VALOR_DIFERENTE)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(within(janela).getByRole("heading", { name: "A nota não segue" })).toBeTruthy();
    expect(texto(janela)).toContain("Reemita a nota com o valor, o tomador e o município do espelho, ou gere o espelho de novo");
    expect(texto(within(janela).getByRole("table", { name: "Nota 2288: espelho e nota" }))).toContain("R$ 500.000,01");
    expect(within(janela).queryByRole("button", { name: "Confirmar" })).toBeNull();
    fireEvent.click(within(janela).getAllByRole("button", { name: "Fechar" }).at(-1)!);      // o do pé
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("sem espelho no sistema, a janela compara a soma das notas com a medição e não manda reemitir pelo espelho", async () => {
    const FALTA_NOTA = [{ campo: "valor", espelho: 40_000_001, nota: 30_000_000, grau: "divergente", sem_espelho: true }];
    responderValidar(comNota({ conferencia: FALTA_NOTA }, { a_validar: [aValidar(3, FALTA_NOTA)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(texto(janela)).toContain("As notas não somam o valor da medição");
    expect(texto(janela)).toContain("Anexe a nota que falta ou reemita a que está errada.");
    expect(texto(janela)).not.toContain("espelho");
    expect(texto(within(janela).getByRole("table", { name: "Nota 2288: medição e soma das notas" }))).toMatch(/MediçãoSoma das notas.*400\.000,01.*300\.000,00/);
  });

  it("sem espelho no sistema, as notas que passam da medição dizem quanto e não pedem outra nota; no consórcio, a conta é com a parte da empresa", async () => {
    const PASSOU = [{ campo: "valor", espelho: 40_000_001, nota: 45_000_002, grau: "divergente", sem_espelho: true }];
    responderValidar(comNota({ conferencia: PASSOU }, { a_validar: [aValidar(3, PASSOU)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(texto(janela)).toMatch(/As notas passam da medição em R\$\s50\.000,01/);
    expect(texto(janela)).toContain("Se uma delas é de outra medição, a correção de cadastro do dono a desliga desta.");
    expect(texto(janela)).not.toContain("nota que falta");
    cleanup(); api.mockReset();

    const COTA = [{ campo: "valor", espelho: 50_000_004, nota: 30_000_000, grau: "divergente", sem_espelho: true, da_empresa: true }];
    responderValidar(comNota({ conferencia: COTA }, { a_validar: [aValidar(3, COTA)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    expect(texto(document.body.querySelector(".k-tabela__detalhe") ?? await screen.findByText(/parte da empresa na medição/))).toMatch(/parte da empresa na medição/);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const outra = await screen.findByRole("dialog");
    expect(texto(outra)).toContain("As notas não somam a parte da empresa na medição");
    expect(within(outra).getByRole("columnheader", { name: "Parte da empresa na medição" })).toBeTruthy();
  });

  it("grupo 3 com o valor digitado: a janela diz também como acertar a digitação", async () => {
    for (const digitada of [true, false]) {
      responderValidar(comNota({ conferencia: VALOR_DIFERENTE }, { a_validar: [{ ...aValidar(3, VALOR_DIFERENTE), digitada }] }));
      montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
      fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
      expect(texto(await screen.findByRole("dialog")).includes("Se o valor foi digitado errado, solte o PDF de novo e informe os dados.")).toBe(digitada);
      cleanup(); api.mockReset();
    }
  });

  it("grupo 3 na nota emitida: o texto não manda gerar o espelho de novo (o espelho não se gera mais)", async () => {
    responderValidar(comNota({ conferencia: VALOR_DIFERENTE }, { a_validar: [aValidar(3, VALOR_DIFERENTE)] }));
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(texto(janela)).toContain("Reemita a nota com o valor, o tomador e o município do espelho.");
    expect(texto(janela)).not.toContain("espelho de novo");
  });

  it("a nota a mais (sem nota esperada no espelho): o texto do caso, sem a tabela espelho × nota", async () => {
    const SEM = [{ campo: "sem_saida", espelho: null, nota: 50000000, grau: "divergente", ocupada_por: 2280 }];
    responderValidar(comNota({ conferencia: SEM }, { a_validar: [aValidar(3, SEM)] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const linhas = within(await screen.findByRole("table")).getAllByRole("row");
    expect(texto(linhas[2])).toContain("A NF 2288 não corresponde a nenhuma nota esperada pelo espelho (a nota esperada já está com a NF 2280)");
    expect(texto(linhas[2])).not.toContain("espelho R$");
    fireEvent.click(screen.getByRole("button", { name: "Validar" }));
    const janela = await screen.findByRole("dialog");
    expect(texto(janela)).toContain("cancelada no RM");
    expect(texto(janela)).not.toContain("Valor, tomador ou município diferente do espelho");
    expect(within(janela).queryByRole("table")).toBeNull();
    expect(within(janela).queryByRole("button", { name: "Confirmar" })).toBeNull();
  });

  it("sem nota esperando, nem botão Validar; a nota validada com diferença de retenção diz “validada”", async () => {
    api.mockResolvedValueOnce(comNota({ ...ISS_DIVERGE, validada_em: "2026-09-15 10:00:00" }));
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar aoMudar={() => {}} />);
    const linhas = within(await screen.findByRole("table")).getAllByRole("row");
    expect(within(linhas[1]).getByText("validada").className).toContain("k-selo--neutro");
    expect(linhas[1].className).not.toContain("--ruim");
    expect(screen.queryByRole("button", { name: "Validar" })).toBeNull();
  });

  it("a nota só do RM, sem o PDF: “falta o PDF” e o Anexar ali mesmo", async () => {
    api.mockResolvedValueOnce(comNota({ documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "confirmada" }));
    // o passo feito, sem área de envio: o Anexar fica na linha
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar feito aoMudar={() => {}} />);
    const linha = within(await screen.findByRole("table")).getAllByRole("row")[1];
    expect(within(linha).getByText("falta o PDF").className).toContain("k-selo--alerta");
    expect(within(linha).getByRole("button", { name: "Anexar o PDF da Nota 2288" })).toBeTruthy();
    cleanup(); api.mockReset();
    api.mockResolvedValueOnce(comNota({ documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "confirmada" }));
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar={false} aoMudar={() => {}} />);
    const sem = within(await screen.findByRole("table")).getAllByRole("row")[1];
    expect(within(sem).getByText("falta o PDF")).toBeTruthy();
    expect(within(sem).queryByRole("button", { name: /Anexar o PDF/ })).toBeNull();
  });

  it("sem espelho, a nota ligada sem o PDF também mostra “falta o PDF” e o Anexar no passo feito", async () => {
    const semEspelho = { ...DADOS, esperadas: [], faltam: 0, notas: [nota({ numero: "2288", documento_id: null, leitura: null, confirmacao: "confirmada" })] };
    api.mockResolvedValueOnce(semEspelho);
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar feito aoMudar={() => {}} />);
    const linha = within(await screen.findByRole("table")).getAllByRole("row")[0];
    expect(within(linha).getByText("falta o PDF")).toBeTruthy();
    expect(within(linha).getByRole("button", { name: "Anexar o PDF da Nota 2288" })).toBeTruthy();
  });

  it.each(["protocolada", "recebida"])("na medição %s o PDF que não há não é mais pendência: sem alerta, e nada para quem não anexa", async estado => {
    const semPdf = { documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "confirmada" };
    for (const dados of [comNota(semPdf), { ...DADOS, esperadas: [], faltam: 0, notas: [nota(semPdf)] }]) {
      api.mockResolvedValueOnce(dados);
      montar(<Notas medicao={{ ...medicao, estado }} podeEditar feito aoMudar={() => {}} />);
      const linha = within(within(await screen.findByRole("table")).getAllByRole("row").at(-1)!);
      expect(linha.queryByText("falta o PDF")).toBeNull();
      expect(linha.getByText("sem o PDF").className).toContain("k-selo--neutro");
      expect(linha.getByRole("button", { name: "Anexar o PDF da Nota 2288" })).toBeTruthy();
      cleanup(); api.mockReset();
      api.mockResolvedValueOnce(dados);
      montar(<Notas medicao={{ ...medicao, estado }} podeEditar={false} feito aoMudar={() => {}} />);
      expect(texto(await screen.findByRole("table"))).not.toMatch(/o PDF/);
      cleanup(); api.mockReset();
    }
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
    await screen.findByRole("table");
    // pedido do dono (16/12/2026, #1072): a frase "O RM importa a nota automaticamente…" saiu
    expect(screen.queryByText(/O RM importa a nota automaticamente/)).toBeNull();
    soltarEm(document, [pdf(), new File(["x"], "leia.txt", { type: "text/plain" })]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));   // o que nao e' PDF nao vai
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/1/notas");
    expect((apiForm.mock.lastCall![1] as FormData).get("tipo_doc")).toBe("nfs");
    const lida = await screen.findByText("Nota 2301 lida e vinculada; confere com o espelho");
    expect(lida.closest("li")!.textContent).toContain("nota.pdf · notas completas: medição em Nota emitida");
    expect(screen.getByText("leia.txt: não é PDF, não foi anexado.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("a impressão da nota cancelada é dita, também no arquivo já anexado (repetido: %s)", async (repetido) => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValue({ ...LIDA, repetido, nota_id: null, conferencia: [], leitura: { ...LIDA.leitura, cancelada: true } });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf()]);
    expect(await screen.findByText("Nota 2301 está cancelada: não conta e não vai ao órgão")).toBeTruthy();
  });

  /** O servidor que responde quando o teste manda: um envio pendente por vez, com o andamento. */
  function servidor() {
    const envios: { arquivo: string; tipo: string; anda: (p: ProgressoDoEnvio) => void; responde: (r: unknown) => Promise<void>; recusa: (e: unknown) => Promise<void> }[] = [];
    apiForm.mockImplementation((_c: string, fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => new Promise((ok, erro) => {
      envios.push({ arquivo: (fd.get("arquivo") as File).name, tipo: fd.get("tipo_doc") as string, anda: p => act(() => { aoProgresso(p); }),
        responde: r => act(async () => { ok(r); }), recusa: e => act(async () => { erro(e); }) });
    }));
    return envios;
  }
  const ficha = () => document.querySelector<HTMLElement>(".k-anexo-arquivo")!;
  const leituras = () => api.mock.calls.filter(c => c[0] === "/api/medicoes/1/notas" && !c[1]).length;

  it("o PDF que sobe mostra a porcentagem com a barra e depois “Lendo…”; os outros esperam na fila, e cada resultado aparece na hora", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("a.pdf"), pdf("b.pdf")]);
    await demorar();
    expect(texto(ficha())).toBe("a.pdfEnviando…");
    expect(document.querySelector(".k-soltar")).toBeNull();
    expect(screen.getByText("Na fila").closest(".k-anexo-arquivo")!.textContent).toBe("b.pdfNa fila");
    envios[0].anda({ enviados: 1024 * 1024, total: 4 * 1024 * 1024 });
    expect(texto(ficha())).toBe("a.pdfEnviando… 25% de 4,0 MB");
    envios[0].anda({ enviados: 10, total: 10 });
    expect(texto(ficha())).toBe("a.pdfLendo…");
    await envios[0].responde(LIDA);
    expect(screen.getByText("Nota 2301 lida e vinculada; confere com o espelho")).toBeTruthy();
    expect(texto(ficha())).toBe("b.pdfEnviando…");
    expect(aoMudar).not.toHaveBeenCalled();               // a pagina so' muda (e pode ir ao proximo passo) no fim da fila
    await envios[1].responde({ ...LIDA, leitura: { ...LIDA.leitura, numero: 2302 } });
    expect(await screen.findByText("Nota 2302 lida e vinculada; confere com o espelho")).toBeTruthy();
    await waitFor(() => expect(aoMudar).toHaveBeenCalledTimes(1));
    await sairDaVista();
    expect(document.querySelector(".k-anexo-arquivo")).toBeNull();
    expect(document.querySelector(".k-soltar")).not.toBeNull();
  });

  // o recusado parava a fila: os outros ficavam "Na fila" para sempre, e ninguém descobria que era preciso tentar ou desistir
  it("o recusado fica na ficha dele com o motivo e não segura os outros; “Tentar novamente” manda o mesmo, com a marca de quando foi solto", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar comFrc aoMudar={aoMudar} />);
    await screen.findByRole("table");
    fireEvent.click(screen.getByLabelText("É a fatura do consórcio (FRC)"));
    soltarEm(document, [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    await envios[0].responde(LIDA);
    await envios[1].recusa(new ApiErro(415, "O PDF está protegido por senha"));
    const recusado = screen.getByRole("alert");
    expect(recusado.textContent).toContain("b.pdfO PDF está protegido por senha");
    expect(envios.map(e => e.arquivo)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    await envios[2].responde(LIDA);
    expect(document.querySelector(".k-soltar")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("É a fatura do consórcio (FRC)"));     // a marca vale para o que se soltar agora
    fireEvent.click(within(recusado).getByRole("button", { name: "Tentar novamente" }));
    await envios[3].responde(LIDA);
    expect(envios.map(e => `${e.arquivo} ${e.tipo}`)).toEqual(["a.pdf fatura", "b.pdf fatura", "c.pdf fatura", "b.pdf fatura"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // a nota certa entrava, e a pagina so' ficava sabendo quando alguem tirasse da tela a ficha da errada
  it("a página fica sabendo assim que uma nota entra, mesmo com outro PDF recusado à vista; sem nenhuma, não", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("nota 171.pdf")]);
    await envios[0].recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(aoMudar).not.toHaveBeenCalled();               // nada mudou no servidor
    const antes = leituras();
    soltarEm(document, [pdf("nota 171 (certa).pdf"), pdf("outra.pdf")]);
    await envios[1].responde(LIDA);
    await envios[2].recusa(new ApiErro(415, "Arquivo corrompido"));
    expect(screen.getAllByRole("alert").map(texto).map(t => t.split(".pdf")[0])).toEqual(["nota 171", "outra"]);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(leituras()).toBe(antes + 1);                   // o que entrou aparece na tabela
    for (const nome of ["nota 171.pdf", "outra.pdf"]) fireEvent.click(screen.getByRole("button", { name: `Desistir de ${nome}` }));
    await act(async () => {});
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("completas as notas, a página troca de passo, e a recusa que veio junto vai com a pessoa", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    function Pagina() {
      const [passo, setPasso] = useState("Notas");
      return passo === "Notas" ? <Notas medicao={medicao} podeEditar aoMudar={() => setPasso("Envio da nota")} /> : <p>{passo}</p>;
    }
    montar(<Pagina />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("a.pdf"), pdf("b.pdf")]);
    await envios[0].responde(LIDA);
    await envios[1].recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(await screen.findByText("Envio da nota")).toBeTruthy();
    const mensagem = document.querySelector<HTMLElement>(".k-toast")!;
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => mensagem.querySelector(c)!.textContent)).toEqual(["Não foi possível enviar b.pdf", "O PDF está protegido por senha."]);
  });

  // uma queda so' acendia dois avisos vermelhos, e a tabela ficava velha ate' alguem recarregar a pagina
  it("a resposta que se perde: um aviso só; com o servidor de volta, a nota aparece lida e a página fica sabendo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.mockResolvedValue(DADOS);
      const envios = servidor();
      const aoMudar = vi.fn();
      montar(<Notas medicao={medicao} podeEditar aoMudar={aoMudar} />);
      await screen.findByRole("table");
      soltarEm(document, [pdf("d.pdf")]);
      const queda = new ApiErro(0, "Sem conexão com o servidor.");
      envios[0].anda({ enviados: 10, total: 10 });
      await envios[0].recusa(queda);
      await envios[1].recusa(queda);                       // a pergunta, na hora
      expect(screen.getAllByRole("alert").map(texto)).toEqual([expect.stringContaining(SEM_RESPOSTA_DO_ENVIO)]);
      expect(aoMudar).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      await envios[2].responde({ ...LIDA, repetido: true });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("Nota 2301 lida e vinculada; confere com o espelho")).toBeTruthy();
      expect(aoMudar).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("os PDFs soltos no meio da fila entram nela, em vez de sumir calados", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("a.pdf")]);
    soltarEm(document, [pdf("b.pdf"), new File(["x"], "foto.jpg", { type: "image/jpeg" })]);
    expect(screen.getByText("foto.jpg: não é PDF, não foi anexado.")).toBeTruthy();
    await envios[0].responde(LIDA);
    await envios[1].responde(LIDA);
    expect(envios.map(e => e.arquivo)).toEqual(["a.pdf", "b.pdf"]);
  });

  it("no passo feito, sem a área de soltar, o Anexar da linha também mostra o envio e a recusa", async () => {
    api.mockResolvedValue(comNota({ documento_id: null, origem_nota: "rm", leitura: null, confirmacao: "confirmada" }));
    const envios = servidor();
    montar(<Notas medicao={{ ...medicao, estado: "nota_emitida" }} podeEditar feito aoMudar={() => {}} />);
    const anexar = await screen.findByRole("button", { name: "Anexar o PDF da Nota 2288" });
    fireEvent.change(screen.getByLabelText("Anexar a nota: 27ª Medição"), { target: { files: [pdf("NF 2288.pdf")] } });
    await demorar();
    expect(texto(ficha())).toBe("NF 2288.pdfEnviando…");
    expect(anexar.getAttribute("aria-disabled")).toBe("true");
    await envios[0].recusa(new ApiErro(409, "A nota já foi enviada ao órgão"));
    expect(screen.getByRole("alert").textContent).toContain("A nota já foi enviada ao órgão");
    expect(anexar.getAttribute("aria-disabled")).toBeNull();
  });

  it("quem sai da página no meio: a fila segue, e o recusado é dito na mensagem", async () => {
    api.mockResolvedValue(DADOS);
    const envios = servidor();
    const { rerender } = montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("a.pdf"), pdf("b.pdf")]);
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await envios[0].recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível enviar a.pdfO PDF está protegido por senha.");
    expect(envios.map(e => e.arquivo)).toEqual(["a.pdf", "b.pdf"]);
    await envios[1].responde(LIDA);
  });

  it("o Anexar da linha manda nota fiscal mesmo com a marca da FRC; a área de soltar segue a marca", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValue(LIDA);
    montar(<Notas medicao={medicao} rotulo="Execução · 27ª Medição" podeEditar comFrc comBalao={false} aoMudar={() => {}} />);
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

  it("a FRC assinada com outro número diz que a FRC foi gerada de novo com o número dela (issue #1027)", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValue({ ...LIDA, nota_id: null, frc_renumerada: 43, leitura: { ok: false, motivo: "fatura", leiaute: null } });
    montar(<Notas medicao={medicao} rotulo="Execução · 27ª Medição" podeEditar comFrc aoMudar={() => {}} />);
    await screen.findByRole("table");
    fireEvent.click(screen.getByLabelText("É a fatura do consórcio (FRC)"));
    soltarEm(document, [pdf("frc 43.pdf")]);
    expect(await screen.findByText("FRC assinada nº 43 anexada; FRC gerada de novo com o nº 43")).toBeTruthy();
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

  it("no passo feito, a área de soltar volta quando o aviso pede o PDF de novo; quem só consulta não a vê", async () => {
    api.mockResolvedValue(comNota({}, { anexar_de_novo: true }));
    const { unmount } = montar(<Notas medicao={medicao} podeEditar feito aoMudar={() => {}} />);
    await screen.findByText("nº 2288");
    expect(document.querySelector(".k-soltar")).not.toBeNull();
    unmount();
    montar(<Notas medicao={medicao} podeEditar={false} feito aoMudar={() => {}} />);
    await screen.findByText("nº 2288");
    expect(document.querySelector(".k-soltar")).toBeNull();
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
    await waitFor(() => expect(apiForm).toHaveBeenCalledWith("/api/medicoes/2/notas", expect.any(FormData), expect.any(Function)));
    expect(apiForm).toHaveBeenCalledTimes(1);
  });
});

// issue #190: o valor da nota manual se digita como em caixa registradora e vai ao servidor no mesmo formato
describe("Notas: a nota que não se lê (número, data e valor)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const SEM_LEITURA = { documento_id: 9, repetido: false, nota_id: null, conferencia: [], faltam: 1,
    estado: "espelho_enviado", leitura: { ok: false, motivo: "sem-texto" } };

  it("o PDF com duas notas não lê nenhuma e pede um PDF para cada uma", async () => {
    apiForm.mockResolvedValue({ ...SEM_LEITURA, leitura: { ok: false, motivo: "campos-ausentes:numero" } });
    api.mockResolvedValue(DADOS);
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("duas.pdf")]);
    expect(await screen.findByText("duas.pdf: o PDF traz mais de uma nota: anexe um PDF para cada uma")).toBeTruthy();
  });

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

  it("o arquivo já anexado só pede os dados outra vez quando o servidor diz; no par, vão para a metade que o tem", async () => {
    api.mockImplementation((_url: string, opts?: { method?: string }) => Promise.resolve(opts?.method === "POST"
      ? { nota_id: 5, conferencia: [], faltam: 0, estado: "nota_emitida", medicao_id: 4 } : comNota({ leitura: null }, { anexar_de_novo: true })));
    apiForm.mockResolvedValueOnce({ ...SEM_LEITURA, repetido: true, digitar_de_novo: false });
    montar(<Notas medicao={medicao} podeEditar feito nomes={{ 4: "Execução" }} aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    expect(await screen.findByText("Arquivo já anexado a esta medição")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Registrar nota" })).toBeNull();
    // o aviso pede os dois PDFs: um formulário por vez, e o segundo se abre pelo botão da linha dele
    for (const id of [9, 10]) apiForm.mockResolvedValueOnce({ ...SEM_LEITURA, documento_id: id, repetido: true, digitar_de_novo: true, medicao_id: 4 });
    soltarEm(document, [pdf("scan 1.pdf"), pdf("scan 2.pdf")]);
    const digitar = async (nome: RegExp, numero: string) => {
      const item = (await screen.findByText(nome)).closest("li")!;
      fireEvent.change(within(item).getByLabelText(/Número da nota/), { target: { value: numero } });
      fireEvent.change(within(item).getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
      fireEvent.input(within(item).getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
      fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
      expect(await screen.findByText(`Nota ${numero} registrada manualmente e vinculada (Execução); medição em Nota emitida`)).toBeTruthy();
    };
    await digitar(/^scan 1\.pdf: o PDF não tem texto/, "155");
    fireEvent.click(await screen.findByRole("button", { name: "Informar número, data e valor" }));
    await digitar(/^scan 2\.pdf: o PDF não tem texto/, "154");
    expect(screen.queryByRole("button", { name: "Informar número, data e valor" })).toBeNull();
    const posts = api.mock.calls.filter(c => (c[1] as { method?: string } | undefined)?.method === "POST");
    expect(posts.map(c => [c[0], JSON.parse((c[1] as { body: string }).body).documento_id])).toEqual([
      ["/api/medicoes/4/notas/manual", 9], ["/api/medicoes/4/notas/manual", 10]]);
  });

  it("o arquivo já anexado cuja nota foi digitada oferece o formulário, sem abri-lo", async () => {
    api.mockImplementation((_url: string, opts?: { method?: string }) => Promise.resolve(opts?.method === "POST"
      ? { nota_id: 5, conferencia: [], faltam: 0, estado: "nota_emitida" } : comNota({ leitura: "manual" })));
    apiForm.mockResolvedValue({ ...SEM_LEITURA, repetido: true, digitar_de_novo: false, pode_corrigir: true });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = within((await screen.findByText("Arquivo já anexado a esta medição")).closest("li")!);
    expect(screen.queryByRole("button", { name: "Registrar nota" })).toBeNull();
    fireEvent.click(await item.findByRole("button", { name: "Informar número, data e valor" }));
    fireEvent.change(item.getByLabelText(/Número da nota/), { target: { value: "2290" } });
    fireEvent.change(item.getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    fireEvent.input(item.getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(item.getByRole("button", { name: "Registrar nota" }));
    expect(await screen.findByText(/^Nota 2290 registrada manualmente e vinculada/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Informar número, data e valor" })).toBeNull();
  });

  it("a recusa manda soltar outro PDF de novo: o formulário dele se abre pela linha, com o primeiro ainda aberto", async () => {
    api.mockImplementation((_url: string, opts?: { method?: string }) => opts?.method === "POST"
      ? Promise.reject(new ApiErro(422, "A nota 4101 já está nesta medição")) : Promise.resolve(DADOS));
    apiForm.mockResolvedValueOnce(SEM_LEITURA).mockResolvedValueOnce({ ...SEM_LEITURA, documento_id: 10, repetido: true, digitar_de_novo: true });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("NFS 4101.pdf"), pdf("NFS 4102.pdf")]);
    const form = within(await screen.findByRole("form", { name: "Informar número, data e valor de NFS 4101.pdf" }));
    const outro = within((await screen.findByText(/^NFS 4102\.pdf: o PDF não tem texto/)).closest("li")!);
    fireEvent.change(form.getByLabelText(/Número da nota/), { target: { value: "4101" } });
    fireEvent.change(form.getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    fireEvent.input(form.getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(form.getByRole("button", { name: "Registrar nota" }));
    expect((await form.findByRole("alert")).textContent).toBe("A nota 4101 já está nesta medição");
    fireEvent.click(await outro.findByRole("button", { name: "Informar número, data e valor" }));
    expect(outro.getByRole("form", { name: "Informar número, data e valor de NFS 4102.pdf" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Registrar nota" })).toHaveLength(1);
    expect(screen.queryByText("A nota 4101 já está nesta medição")).toBeNull();          // a recusa era do outro
  });

  it("ao corrigir um PDF que trocou de número com outro, a tela diz qual foi o outro", async () => {
    api.mockImplementation((_url: string, opts?: { method?: string }) => Promise.resolve(opts?.method === "POST"
      ? { nota_id: 5, conferencia: [], faltam: 0, estado: "espelho_enviado", trocou: { nome: "NFS 4102.pdf", numero: 4102 } }
      : { ...DADOS, documentos_sem_nota: [{ documento_id: 9, nome: "NFS 4101.pdf", numero: "4102" }] }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Informar número, data e valor" }));
    fireEvent.change(screen.getByLabelText(/Número da nota/), { target: { value: "4101" } });
    fireEvent.change(screen.getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    fireEvent.input(screen.getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(screen.getByRole("button", { name: "Registrar nota" }));
    const outro = (await screen.findByText("NFS 4102.pdf ficou com o número 4102")).closest("li")!;
    expect(texto(outro)).toContain("Os dois PDFs trocaram de número: confira o dele");
    expect(screen.getByText("Nota 4101 registrada manualmente e vinculada")).toBeTruthy();
  });

  it("o mesmo PDF sem leitura solto outra vez não abre um segundo formulário, e o digitado fica", async () => {
    api.mockResolvedValue(DADOS);
    apiForm.mockResolvedValueOnce(SEM_LEITURA).mockResolvedValueOnce({ ...SEM_LEITURA, repetido: true, digitar_de_novo: true })
      .mockResolvedValueOnce({ ...SEM_LEITURA, documento_id: 10 });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    fireEvent.change(await screen.findByLabelText(/Número da nota/), { target: { value: "2290" } });
    soltarEm(document, [pdf("scan.pdf")]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(2));
    soltarEm(document, [pdf("outra.pdf")]);
    expect(await screen.findByText(/^outra\.pdf: o PDF não tem texto/)).toBeTruthy();
    expect(screen.getAllByText(/^scan\.pdf: o PDF não tem texto/)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Registrar nota" })).toHaveLength(1);
    expect((screen.getByLabelText(/Número da nota/) as HTMLInputElement).value).toBe("2290");
  });

  it("em consórcio a tela pergunta quem emitiu: a de outra empresa fica só como arquivo; a da Lotufo é registrada", async () => {
    apiForm.mockResolvedValue(SEM_LEITURA);
    api.mockImplementation((_url: string, opts?: { method?: string }) => Promise.resolve(opts?.method === "POST"
      ? { nota_id: 5, conferencia: [], faltam: 0, estado: "espelho_enviado" } : { ...DADOS, consorcio: true }));
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = (await screen.findByText(/scan\.pdf: o PDF não tem texto/)).closest("li")!;
    fireEvent.change(within(item).getByLabelText(/Número da nota/), { target: { value: "555" } });
    fireEvent.change(within(item).getByLabelText(/Emissão/), { target: { value: "2026-09-14" } });
    fireEvent.input(within(item).getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(within(item).getByText("Diga quem emitiu a nota.")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(2);                 // as duas leituras; nada gravado
    fireEvent.click(within(item).getByRole("radio", { name: "Outra empresa do consórcio" }));
    expect(within(item).queryByLabelText(/Número da nota/)).toBeNull();
    expect(within(item).queryByRole("button", { name: "Registrar nota" })).toBeNull();
    expect(within(item).getByText("A nota de outra empresa fica só como arquivo, sem entrar nas notas da Lotufo.")).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Manter somente o arquivo" })).toBeTruthy();
    fireEvent.click(within(item).getByRole("radio", { name: "Lotufo" }));
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(api).toHaveBeenCalledWith("/api/medicoes/1/notas/manual", expect.objectContaining({
      body: JSON.stringify({ documento_id: 9, numero: 555, emissao: "2026-09-14", valor: "0,01", emissor: "lotufo" }) }));
    expect(await screen.findByText("Nota 555 registrada manualmente e vinculada")).toBeTruthy();
  });

  it("a resposta “outra empresa” fica guardada: o arquivo para de pedir os dados, e “É nota da Lotufo” volta atrás", async () => {
    apiForm.mockResolvedValue(SEM_LEITURA);
    let dita = false;
    api.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") { dita = url.endsWith("/notas/de-outra-empresa"); return Promise.resolve({ ok: true }); }
      return Promise.resolve({ ...DADOS, consorcio: true, documentos_sem_nota: [{ documento_id: 9, nome: "scan.pdf", outra_empresa: dita }] });
    });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = (await screen.findByText(/scan\.pdf: o PDF não tem texto/)).closest("li")!;
    fireEvent.click(within(item).getByRole("radio", { name: "Outra empresa do consórcio" }));
    fireEvent.click(within(item).getByRole("button", { name: "Manter somente o arquivo" }));
    const lista = await screen.findByRole("list", { name: "PDFs sem leitura" });
    expect(api).toHaveBeenCalledWith("/api/medicoes/1/notas/de-outra-empresa", { method: "POST", body: JSON.stringify({ documento_id: 9 }) });
    expect(within(lista).getByText("Nota de outra empresa do consórcio")).toBeTruthy();
    expect(screen.queryByText(/informe número, data e valor/i)).toBeNull();
    expect(screen.queryByText("Informar número, data e valor")).toBeNull();
    fireEvent.click(within(lista).getByRole("button", { name: "É nota da Lotufo" }));
    expect((screen.getByRole("radio", { name: "Lotufo" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Registrar nota" })).toBeTruthy();
  });

  // o período quebrado começa antes do mês da competência (08/2026); sem ele, vale o mês
  it.each([[undefined, "2026-08-01", "2026-07-31"], ["2026-07-16", "2026-07-16", "2026-07-15"]])(
    "data de emissão depois de hoje ou antes do período medido não vai ao servidor e a tela diz o que conferir: %s", async (periodo_inicio, minimo, vespera) => {
    apiForm.mockResolvedValue(SEM_LEITURA);
    api.mockResolvedValue(DADOS);
    montar(<Notas medicao={{ ...medicao, periodo_inicio }} podeEditar aoMudar={() => {}} />);
    await screen.findByRole("table");
    soltarEm(document, [pdf("scan.pdf")]);
    const item = (await screen.findByText(/scan\.pdf: o PDF não tem texto/)).closest("li")!;
    const emissao = within(item).getByLabelText(/Emissão/) as HTMLInputElement;
    expect(emissao.max).toBe(hojeLocal());
    fireEvent.change(within(item).getByLabelText(/Número da nota/), { target: { value: "2290" } });
    fireEvent.change(emissao, { target: { value: "2062-09-14" } });
    fireEvent.input(within(item).getByLabelText(/Valor bruto/), { target: { value: "1" }, inputType: "insertText", data: "1" });
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(within(item).getByText("A data de emissão não pode ser futura.")).toBeTruthy();
    // nem antes do que se mediu: o ano passado, ou o ano com dois algarismos, que o campo guarda como 0026
    expect(emissao.min).toBe(minimo);
    for (const antiga of [vespera, "2025-09-14"]) {
      fireEvent.change(emissao, { target: { value: antiga } });
      expect(within(item).getByText(`A data de emissão é anterior ao início do período da medição (${minimo.split("-").reverse().join("/")}): confira a data.`)).toBeTruthy();
    }
    fireEvent.change(emissao, { target: { value: "0026-09-14" } });
    expect(within(item).getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: "Registrar nota" }));
    expect(api).toHaveBeenCalledTimes(2);                 // as duas leituras; nada gravado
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
    const antigo = within(lista).getByRole("link", { name: "antigo.pdf" });
    expect(antigo.getAttribute("href")).toBe("/api/medicoes/1/documentos/12");
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Documento não encontrado"));
    fireEvent.click(antigo);
    expect(antigo.textContent).toBe("Baixando…");
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível baixar antigo.pdfDocumento não encontrado.");
    expect(antigo.textContent).toBe("antigo.pdf");
    fireEvent.click(within(lista).getByRole("button", { name: "Informar número, data e valor" }));
    expect(screen.getByText("antigo.pdf: PDF sem leitura")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Registrar nota" })).toBeTruthy();
  });

  it("o PDF que a pessoa já digitou e ficou sem nota diz com que número foi informado", async () => {
    api.mockResolvedValue({ ...DADOS, documentos_sem_nota: [{ documento_id: 12, nome: "NFS 4102.pdf", numero: "4101" }] });
    montar(<Notas medicao={medicao} podeEditar aoMudar={() => {}} />);
    const lista = within(await screen.findByRole("list", { name: "PDFs sem leitura" }));
    expect(lista.getByText("Informado como NF 4101: confira o número")).toBeTruthy();
    expect(lista.queryByText("PDF sem leitura")).toBeNull();
    expect(lista.getByRole("button", { name: "Informar número, data e valor" })).toBeTruthy();
  });

  it("o PDF de empresa fora do contrato aparece com o botão que o tira das notas", async () => {
    let fora = [{ documento_id: 13, nome: "NFS 7788.pdf" }];
    api.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") { fora = []; return Promise.resolve({ ok: true }); }
      return Promise.resolve({ ...DADOS, documentos_de_fora: fora });
    });
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={aoMudar} />);
    const lista = within(await screen.findByRole("list", { name: "Notas de empresa fora do contrato" }));
    expect(lista.getByRole("link", { name: "NFS 7788.pdf" }).getAttribute("href")).toBe("/api/medicoes/1/documentos/13");
    fireEvent.click(lista.getByRole("button", { name: "Tirar NFS 7788.pdf das notas" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Notas de empresa fora do contrato" })).toBeNull());
    expect(api.mock.calls.filter(c => c[1]?.method === "POST").map(c => c[0])).toEqual(["/api/medicoes/1/notas/documentos/13/tirar"]);
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("pelo teclado, tirar o PDF das notas não perde o lugar: o foco fica no bloco das notas, e não no corpo da página", async () => {
    let fora = [{ documento_id: 13, nome: "NFS 7788.pdf" }];
    api.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") { fora = []; return Promise.resolve({ ok: true }); }
      return Promise.resolve({ ...DADOS, documentos_de_fora: fora });
    });
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={() => {}} />);
    const botao = await screen.findByRole("button", { name: "Tirar NFS 7788.pdf das notas" });
    const bloco = botao.closest("section")!;
    botao.focus();
    fireEvent.click(botao);
    await waitFor(() => expect(botao.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(bloco));
  });

  it("o Desfazer da mensagem devolve o PDF às notas; a recusa do servidor aparece na mensagem", async () => {
    const FORA = { documento_id: 13, nome: "NFS 7788.pdf" };
    let fora = [FORA], recusar = true;
    api.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method !== "POST") return Promise.resolve({ ...DADOS, documentos_de_fora: fora });
      if (url.endsWith("/desfazer-remocao") && recusar) return Promise.reject(new ApiErro(409, "O prazo para desfazer passou"));
      fora = url.endsWith("/tirar") ? [] : [FORA];
      return Promise.resolve({ ok: true });
    });
    const aoMudar = vi.fn();
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={aoMudar} />);
    const tirar = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Tirar NFS 7788.pdf das notas" }));
      expect(await screen.findByText("PDF tirado das notas.")).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("list", { name: "Notas de empresa fora do contrato" })).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: /^Desfazer/ }));
    };
    await tirar();
    expect(await screen.findByText("Não foi possível trazer NFS 7788.pdf de volta")).toBeTruthy();
    expect(screen.getByText("O prazo para desfazer passou.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Notas de empresa fora do contrato" })).toBeNull();
    cleanup(); aoMudar.mockClear(); fora = [FORA]; recusar = false;
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={aoMudar} />);
    await tirar();
    expect(await screen.findByText("PDF de volta às notas.")).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Notas de empresa fora do contrato" })).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(2);                // tirou e devolveu
    expect(api.mock.calls.filter(c => c[1]?.method === "POST").at(-1)![0]).toBe("/api/medicoes/1/notas/documentos/13/desfazer-remocao");
  });

  it("devolver o PDF com a resposta perdida: a tela pergunta ao servidor e diz que ele voltou, e não que não deu", async () => {
    const FORA = { documento_id: 13, nome: "NFS 7788.pdf" };
    let fora = [FORA];
    api.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method !== "POST") return Promise.resolve({ ...DADOS, documentos_de_fora: fora });
      fora = url.endsWith("/tirar") ? [] : [FORA];
      return url.endsWith("/tirar") ? Promise.resolve({ ok: true }) : Promise.reject(new ApiErro(0, "Sem conexão com o servidor."));
    });
    montar(<Notas medicao={medicao} podeEditar feito aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Tirar NFS 7788.pdf das notas" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Desfazer/ }));
    expect(await screen.findByText("PDF de volta às notas.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await screen.findByRole("list", { name: "Notas de empresa fora do contrato" })).toBeTruthy();
  });

  it("o Desfazer clicado depois de ir a outro passo e voltar: o PDF aparece no bloco que está aberto", async () => {
    const FORA = { documento_id: 13, nome: "NFS 7788.pdf" };
    let fora = [FORA];
    api.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method !== "POST") return Promise.resolve({ ...DADOS, documentos_de_fora: fora });
      fora = url.endsWith("/tirar") ? [] : [FORA];
      return Promise.resolve({ ok: true });
    });
    const passo = (aberto: boolean) => <ProvedorMensagens>{aberto ? <Notas medicao={medicao} podeEditar feito aoMudar={() => {}} /> : <p>Espelhos</p>}</ProvedorMensagens>;
    const { rerender } = render(passo(true));
    fireEvent.click(await screen.findByRole("button", { name: "Tirar NFS 7788.pdf das notas" }));
    await screen.findByText("PDF tirado das notas.");
    rerender(passo(false));
    rerender(passo(true));
    await waitFor(() => expect(api.mock.calls.filter(c => !c[1]).length).toBeGreaterThan(2));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /^Desfazer/ }));
    expect(await screen.findByText("PDF de volta às notas.")).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Notas de empresa fora do contrato" })).toBeTruthy();
  });

  it("quem só lê vê o PDF de empresa fora do contrato, sem o botão", async () => {
    api.mockResolvedValue({ ...DADOS, documentos_de_fora: [{ documento_id: 13, nome: "NFS 7788.pdf" }] });
    montar(<Notas medicao={medicao} podeEditar={false} aoMudar={() => {}} />);
    expect(await screen.findByRole("link", { name: "NFS 7788.pdf" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Tirar/ })).toBeNull();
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

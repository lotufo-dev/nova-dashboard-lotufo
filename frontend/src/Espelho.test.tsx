import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { SEM_RESPOSTA_DO_REGISTRO } from "./arquivosKit";
import { demorar, sairDaVista } from "./arquivosTeste";
import Espelho from "./Espelho";
import { PassoEspelhos } from "./PassoEspelhos";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import { ir } from "./rota";
import { TEMPO_DE_VER } from "./tempoDeVer";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

// o passo mora dentro da Moldura, que traz o provedor da mensagem flutuante
const montar = (el: ReactElement) => render(<ProvedorMensagens>{el}</ProvedorMensagens>);
const MEDICAO = { id: 1, tipo: "execucao" };
/** O próximo envio de arquivo fica pendente até o teste mandar: o andamento e a recusa. */
function envioPendente() {
  let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: unknown) => void;
  apiForm.mockImplementationOnce((_c: string, _fd: FormData, aoProgresso: typeof andar) => new Promise((_ok, erro) => { andar = aoProgresso; recusar = erro; }));
  return { anda: (p: ProgressoDoEnvio) => act(() => { andar(p); }), recusa: (e: unknown) => act(async () => { recusar(e); }) };
}

const REGRA = { situacao: "ativa", saidas: 4, entradas: [
  { chave: "medicao", rotulo: "Valor da medição", natureza: "medicao" },
  { chave: "reajuste", rotulo: "Valor do reajuste", natureza: "reajuste" }] };

const saida = (chave: string, natureza: string, municipio: string, valor: number) => ({
  chave, natureza, rotulo: natureza === "medicao" ? "Medição" : "Reajuste", emissor: "lotufo", municipio,
  valor, mo: 1, material: 1, inss: 1, iss: 1, irrf: 1, ibs: null, cbs: null, liquido: valor - 3 });

const PREVIA = { medicoes: [{ tipo: "execucao", valor_centavos: 60000001, existente: null },
                            { tipo: "reajuste", valor_centavos: 3000000, existente: null }], avisos: [], periodo: "01/05/2026 A 31/05/2026",
  saidas: [saida("caceres-medicao", "medicao", "Cáceres", 50000001), saida("porto-medicao", "medicao", "Porto Esperidião", 10000000),
           saida("caceres-reajuste", "reajuste", "Cáceres", 2500000), saida("porto-reajuste", "reajuste", "Porto Esperidião", 500000)] };

const ESPELHO = { id: 7, numero: 10, competencia: "2026-05", versao: 1, situacao: "vigente", criado_em: "2026-09-22 14:00:00",
  entradas: { medicao: 60000001, reajuste: 3000000 }, periodo_inicio: null, periodo_fim: null,
  criado_por_nome: "Engenharia", motivo: null, saidas: PREVIA.saidas, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado" }],
  arquivos: [{ documento_id: 3, saida: "caceres-medicao", nome: "ESPELHO - Obra Alfa - 10ª Medição (05.2026) - Cáceres.docx", tamanho: 29000 }],
  envio: null };

// abre o formulario pelo vazio do passo ("Nenhum espelho." com "Gerar espelho")
const abrirFormulario = async () => fireEvent.click(await screen.findByRole("button", { name: "Gerar espelho" }));
const preencher = (numero: string, competencia: string) => {
  fireEvent.change(screen.getByLabelText(/Nº da medição/), { target: { value: numero } });
  fireEvent.change(screen.getByLabelText(/Competência/), { target: { value: competencia } });
};

describe("Espelho", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

  it("medição sem regra ativa mostra só \"Nenhum espelho.\"", async () => {
    api.mockResolvedValueOnce({ regra: null, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    expect(await screen.findByText("Nenhum espelho.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a leitura que falha diz o motivo e tenta de novo", async () => {
    api.mockRejectedValueOnce(new ApiErro(500, "Serviço indisponível")).mockResolvedValueOnce({ regra: null, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Serviço indisponível");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Nenhum espelho.")).toBeTruthy();
  });

  it("quem só consulta não ganha o formulário aberto, mesmo com abrirForm (gate Sol, PR #528)", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar={false} aoMudar={() => {}} medicao={MEDICAO} abrirForm />);
    expect(await screen.findByText("Aguardando o espelho da engenharia")).toBeTruthy();
    expect(screen.queryByLabelText(/Nº da medição/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("o formulário só conta como rascunho depois de preenchido (guarda de saída)", async () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    window.history.replaceState(null, "", "/obras/1");
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} abrirForm />);
    await screen.findByLabelText(/Nº da medição/);
    ir({ tela: "avisos" });                       // aberto e vazio: sai sem perguntar
    expect(confirmar).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "/obras/1");
    fireEvent.change(screen.getByLabelText(/Nº da medição/), { target: { value: "10" } });
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/obras/1");
    confirmar.mockRestore();
  });

  it("conferir manda número, competência e valores e renderiza o extrato, com uma coluna por nota", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce(PREVIA);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("10", "052026");
    fireEvent.change(screen.getByLabelText("Valor da medição"), { target: { value: "600.000,01" } });
    fireEvent.change(screen.getByLabelText("Valor do reajuste"), { target: { value: "30.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    await waitFor(() => expect(screen.getAllByText(/500\.000,01/).length).toBeGreaterThan(0));
    expect(api).toHaveBeenLastCalledWith("/api/contratos/1/espelho/previa", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ numero: 10, competencia: "2026-05", entradas: { medicao: "600.000,01", reajuste: "30.000,00" } }) }));
    // #722: a conferencia e' um extrato -- uma coluna por nota e uma linha por valor, fechando no liquido
    const extrato = screen.getByRole("table", { name: "Notas do espelho" });
    expect(within(extrato).getAllByRole("columnheader")).toHaveLength(1 + PREVIA.saidas.length);
    expect(within(extrato).getAllByRole("rowheader").map(x => x.textContent)).toEqual(["Valor", "Mão de obra", "Material", "INSS", "ISS", "IRRF", "Líquido"]);
    const liquido = within(extrato).getByRole("rowheader", { name: "Líquido" }).closest("tr")!;
    expect(within(liquido).getAllByRole("cell")).toHaveLength(PREVIA.saidas.length);
    expect(screen.getByText("01/05/2026 A 31/05/2026")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gerar espelho" })).toBeTruthy();
    // voltar devolve o formulario com o que foi digitado
    fireEvent.click(screen.getByRole("button", { name: "Voltar para o formulário" }));
    expect((screen.getByLabelText("Valor da medição") as HTMLInputElement).value).toBe("600.000,01");
  });

  it("sem número nem competência o formulário não vai ao servidor e diz o que falta", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    expect(api).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Informe o nº da medição (até 3 algarismos).")).toBeTruthy();
    expect(screen.getByText("Informe a competência (MM/AAAA).")).toBeTruthy();
    expect(document.activeElement?.id).toBe("esp-numero");
  });

  it("período vem com o mês da competência e só vai ao servidor quando muda", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce({ ...PREVIA, periodo: "05/02/2026 A 28/02/2026" });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("15", "2026-02");
    expect((screen.getByLabelText("Período de") as HTMLInputElement).value).toBe("2026-02-01");
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe("2026-02-28");
    fireEvent.change(screen.getByLabelText("Período de"), { target: { value: "2026-02-05" } });
    fireEvent.change(screen.getByLabelText("Valor da medição"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    expect(await screen.findByText("05/02/2026 A 28/02/2026")).toBeTruthy();
    expect(JSON.parse(api.mock.lastCall![1].body)).toMatchObject({ periodo_inicio: "2026-02-05", periodo_fim: "2026-02-28" });
  });

  // a medicao que cobre dois meses: o espelho so' do ultimo pediria a nota com o periodo errado
  const DOIS_MESES = { regra: REGRA, espelhos: [], periodos: { 1: ["2026-09-01", "2026-10-31"] } };
  const periodoNaTela = () => ["Período de", "até"].map(r => (screen.getByLabelText(r) as HTMLInputElement).value);

  it("abre com o período da medição, e o manda ao servidor", async () => {
    api.mockResolvedValueOnce(DOIS_MESES).mockResolvedValueOnce(PREVIA);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} abrirForm inicial={{ numero: 2, competencia: "2026-10" }} />);
    await screen.findByLabelText("Período de");
    expect(periodoNaTela()).toEqual(["2026-09-01", "2026-10-31"]);
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(JSON.parse(api.mock.lastCall![1].body)).toMatchObject({ periodo_inicio: "2026-09-01", periodo_fim: "2026-10-31" });
  });

  it("noutra competência o período é o mês dela, e volta ao da medição na competência da medição", async () => {
    api.mockResolvedValueOnce(DOIS_MESES);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} abrirForm inicial={{ numero: 2, competencia: "2026-10" }} />);
    fireEvent.change(await screen.findByLabelText(/Competência/), { target: { value: "2026-11" } });
    expect(periodoNaTela()).toEqual(["2026-11-01", "2026-11-30"]);
    fireEvent.change(screen.getByLabelText(/Competência/), { target: { value: "2026-10" } });
    expect(periodoNaTela()).toEqual(["2026-09-01", "2026-10-31"]);
  });

  it("gerar novamente um espelho que saiu com o mês inteiro abre com o período da medição; o período próprio do espelho fica", async () => {
    const inicial = { numero: 10, competencia: "2026-05" }, periodos = { 1: ["2026-04-01", "2026-05-31"] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [ESPELHO], periodos });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} inicial={inicial} />);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novamente" }));
    expect(periodoNaTela()).toEqual(["2026-04-01", "2026-05-31"]);
    cleanup();
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [{ ...ESPELHO, periodo_inicio: "2026-04-10", periodo_fim: "2026-05-31" }], periodos });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} inicial={inicial} />);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novamente" }));
    expect(periodoNaTela()).toEqual(["2026-04-10", "2026-05-31"]);
  });

  it("o aprovado mudou: gerar novamente abre com o aprovado de agora e diz o de antes; a outra medição fica com o dela", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, aprovado_mudou: { 1: { aprovado_centavos: 55000003, espelho_centavos: 60000001 } },
      espelhos: [{ ...ESPELHO, medicoes: [...ESPELHO.medicoes, { id: 2, tipo: "reajuste", estado: "espelho_gerado" }] }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novamente" }));
    expect((screen.getByLabelText("Valor da medição") as HTMLInputElement).value).toBe("550.000,03");
    expect((screen.getByLabelText("Valor do reajuste") as HTMLInputElement).value).toBe("30.000,00");
    expect(screen.getByText(/O aprovado mudou depois do espelho \(execução\): ele leva R\$\s600\.000,01, e o aprovado agora é R\$\s550\.000,03\./)).toBeTruthy();
  });

  it("o aprovado mudou e a medição tem mais de um local: os valores antigos saem, para dividir o aprovado de agora", async () => {
    const entradas = ["Terminal A", "Terminal B"].map((l, i) => ({ chave: `m${i}`, rotulo: `Valor da medição (${l})`, natureza: "medicao" }));
    api.mockResolvedValueOnce({ regra: { ...REGRA, entradas }, aprovado_mudou: { 1: { aprovado_centavos: 55000003, espelho_centavos: 60000001 } },
      espelhos: [{ ...ESPELHO, entradas: { m0: 60000000, m1: 1 } }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novamente" }));
    expect(entradas.map(e => (screen.getByLabelText(e.rotulo) as HTMLInputElement).value)).toEqual(["", ""]);
    expect(screen.getByText(/o aprovado agora é R\$\s550\.000,03\. Divida o valor entre os campos\./)).toBeTruthy();
  });

  // issue #190: valor como em caixa registradora; o que vai ao servidor e' o mesmo texto de antes
  it("digitar 5000000 no valor mostra 50.000,00 e manda \"50.000,00\"; o campo vazio segue vazio (vale zero)", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce(PREVIA);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("10", "2026-05");
    const valor = screen.getByLabelText("Valor da medição") as HTMLInputElement;
    for (const c of "5000000") fireEvent.input(valor, { target: { value: valor.value + c }, inputType: "insertText", data: c });
    expect(valor.value).toBe("50.000,00");
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    await screen.findByRole("button", { name: "Gerar espelho" });
    expect(JSON.parse(api.mock.lastCall![1].body).entradas).toEqual({ medicao: "50.000,00", reajuste: "" });
  });

  it("issue #589: o reajuste aceita o “-” e vai negativo; a medição não aceita o sinal", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce(PREVIA);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("10", "2026-05");
    const digitar = (el: HTMLInputElement, texto: string) => {
      for (const c of texto) fireEvent.input(el, { target: { value: el.value + c }, inputType: "insertText", data: c });
    };
    const medicao = screen.getByLabelText("Valor da medição") as HTMLInputElement;
    const reajuste = screen.getByLabelText("Valor do reajuste") as HTMLInputElement;
    digitar(medicao, "-100001");
    digitar(reajuste, "-1001");
    expect([medicao.value, reajuste.value]).toEqual(["1.000,01", "-10,01"]);
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    await screen.findByRole("button", { name: "Gerar espelho" });
    expect(JSON.parse(api.mock.lastCall![1].body).entradas).toEqual({ medicao: "1.000,01", reajuste: "-10,01" });
  });

  // rodada 2 da PR #193 (C3): colar invalido segura o Conferir; o campo vazio nao vira zero calado
  it("colar em formato inválido bloqueia o Conferir", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("10", "2026-05");
    fireEvent.paste(screen.getByLabelText("Valor da medição"), { clipboardData: { getData: () => "8900000.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    expect(api).toHaveBeenCalledTimes(1);   // so' a carga da regra
    expect(screen.getByRole("alert").textContent).toContain("formato inválido");
  });

  it("trocar a competência volta o período ao mês inteiro dela", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await abrirFormulario();
    fireEvent.change(screen.getByLabelText(/Competência/), { target: { value: "2026-08" } });
    fireEvent.change(screen.getByLabelText("Período de"), { target: { value: "2026-07-01" } });
    fireEvent.change(screen.getByLabelText(/Competência/), { target: { value: "2026-07" } });
    expect((screen.getByLabelText("Período de") as HTMLInputElement).value).toBe("2026-07-01");
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe("2026-07-31");
  });

  it("o espelho gerado e não enviado: o .docx de cada nota e os dois envios lado a lado, do mesmo tamanho", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [ESPELHO] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    expect(await screen.findByText("Não enviado")).toBeTruthy();
    expect(screen.getByRole("link", { name: /ESPELHO - Obra Alfa/ }).getAttribute("href")).toBe("/api/espelhos/7/arquivos/3");
    const externo = screen.getByRole("button", { name: "Registrar envio externo" });
    const sistema = screen.getByRole("button", { name: "Enviar ao faturamento" });
    expect(externo.className).toContain("k-botao--contorno");
    expect(sistema.className).toContain("k-botao--cheio");
    for (const b of [externo, sistema]) expect(b.className).toContain("medicao-botao--igual");
    // o externo vem antes (a' esquerda), com o lapis; o do sistema com o envelope
    expect(externo.compareDocumentPosition(sistema) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/versão 1 · gerado em 22\/09\/2026 às 10:00 por Engenharia/)).toBeTruthy();
    // "Gerar novamente" parte dos valores da versao vigente
    fireEvent.click(screen.getByRole("button", { name: "Gerar novamente" }));
    expect((screen.getByLabelText("Valor da medição") as HTMLInputElement).value).toBe("600.000,01");
    expect((screen.getByLabelText(/Nº da medição/) as HTMLInputElement).value).toBe("10");
  });

  it("o .docx da nota, o arquivo solto e o da versão anterior: “Baixando…” no clique e “Baixado” no fim", async () => {
    const DA_NOTA = ESPELHO.arquivos[0].nome;
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [
      { ...ESPELHO, versao: 2, arquivos: [...ESPELHO.arquivos, { documento_id: 9, saida: "sem-nota", nome: "ESPELHO - avulso.docx", tamanho: 2048 }] },
      { ...ESPELHO, id: 6, situacao: "substituido", arquivos: [{ documento_id: 2, saida: "caceres-medicao", nome: "ESPELHO - versão 1.docx", tamanho: 1 }] }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    await screen.findByText("Não enviado");
    fireEvent.click(screen.getByText("Versões anteriores (1)"));
    for (const [rotulo, href, nome] of [[`Baixar o espelho ${DA_NOTA}`, "/api/espelhos/7/arquivos/3", DA_NOTA],
      ["Baixar ESPELHO - avulso.docx", "/api/espelhos/7/arquivos/9", "ESPELHO - avulso.docx"],
      ["Baixar a versão 1 (.docx)", "/api/espelhos/6/arquivos/2", "ESPELHO - versão 1.docx"]]) {
      baixarArquivo.mockResolvedValueOnce(nome);
      const link = screen.getByRole("link", { name: rotulo });
      expect(link.getAttribute("href")).toBe(href);
      fireEvent.click(link);
      expect(screen.getByRole("link", { name: `Baixando…: ${rotulo}` })).toBe(link);
      expect(baixarArquivo).toHaveBeenLastCalledWith(href, nome, expect.any(Function));
      expect(await screen.findByText(`Baixado: ${nome}`)).toBeTruthy();
    }
  });

  it("com a nota da execução emitida, o projeto e o reajuste do mesmo espelho se geram de novo na página deles", async () => {
    const TRES = { ...REGRA, entradas: [...REGRA.entradas, { chave: "projeto", rotulo: "Valor do projeto", natureza: "projeto" }] };
    const doEspelho = (daExecucao: string) => ({ ...ESPELHO, entradas: { medicao: 60000001, projeto: 6000001, reajuste: 123457 }, medicoes: [
      { id: 1, tipo: "execucao", estado: daExecucao }, { id: 2, tipo: "projeto", estado: "espelho_gerado" }, { id: 3, tipo: "reajuste", estado: "espelho_gerado" }] });
    const noProjeto = (daExecucao: string) => {
      api.mockResolvedValueOnce({ regra: TRES, espelhos: [doEspelho(daExecucao)] });
      montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={{ id: 2, tipo: "projeto" }} />);
      return screen.findByRole("link", { name: "Abrir o espelho na 10ª Medição" });
    };
    await noProjeto("espelho_enviado");                 // antes da nota, os tres se geram juntos, na pagina da execucao
    expect(screen.queryByRole("button", { name: "Gerar novamente" })).toBeNull();
    cleanup();
    await noProjeto("nota_emitida");
    fireEvent.click(screen.getByRole("button", { name: "Gerar novamente" }));
    const valor = (rotulo: string) => (screen.getByLabelText(rotulo) as HTMLInputElement).value;
    // o valor da execucao nao vai: o espelho dela fica como esta'
    expect(["Valor da medição", "Valor do projeto", "Valor do reajuste"].map(valor)).toEqual(["", "60.000,01", "1.234,57"]);
  });

  it("versões anteriores: cada linha diz o motivo da versão que a substituiu, como o servidor o guarda", async () => {
    const versao = (v: number, motivo: string | null) => ({ ...ESPELHO, id: 10 + v, versao: v, situacao: "substituido", motivo });
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [{ ...ESPELHO, versao: 4 }, versao(3, null), versao(2, "faltou o CNO"), versao(1, "período certo")] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByText("Versões anteriores (3)"));
    const linha = (v: number) => screen.getByText(new RegExp(`^Versão ${v} ·`)).closest("li")!.textContent;
    expect(linha(1)).toContain("Motivo da versão 2: período certo");
    expect(linha(2)).toContain("Motivo da versão 3: faltou o CNO");
    expect(linha(3)).not.toContain("Motivo");
  });

  it("versões anteriores: o motivo pula a versão que é da outra medição de mesmo nº", async () => {
    // a numeracao das versoes e' do nº: a 2 e' do Projeto, e quem substituiu a 1 da execucao foi a 3
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [{ ...ESPELHO, versao: 3 },
      { ...ESPELHO, id: 12, versao: 2, medicoes: [{ id: 8, tipo: "projeto", estado: "espelho_gerado" }] },
      { ...ESPELHO, id: 11, versao: 1, situacao: "substituido", motivo: "período certo" }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByText("Versões anteriores (1)"));
    expect(screen.getByText(/^Versão 1 ·/).closest("li")!.textContent).toContain("Motivo da versão 3: período certo");
  });

  it("o .docx recusado: o motivo e “Tentar novamente” na mensagem, com o espelho na tela", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [ESPELHO] });
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Arquivo não encontrado"));
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("link", { name: /Baixar o espelho/ }));
    const falha = await screen.findByRole("alert");
    expect(falha.textContent).toContain(`Não foi possível baixar ${ESPELHO.arquivos[0].nome}Arquivo não encontrado.`);
    expect(within(falha).getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Notas do espelho nº 10" })).toBeTruthy();
  });

  it("depois da emissão da nota, o espelho não oferece gerar novamente", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [{ ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "nota_emitida" }],
      envio: { id: 9, remetente: "eng@exemplo.com.br", para: ["fat@exemplo.com.br"], copia: [], assunto: "A", enviado_em: "2026-10-10 13:00:00" } }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    expect(await screen.findByText("Enviado ao faturamento em 10/10/2026")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reenviar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar novamente" })).toBeNull();
  });

  // issue #208: na medicao de Projeto, o misto antigo (superado para ela) nao aparece nem como "mora na execucao"
  it("na medição, o espelho superado por uma versão mais nova dela não aparece", async () => {
    const misto = { ...ESPELHO, id: 7, versao: 1, medicoes: [{ id: 1, tipo: "execucao", estado: "protocolada" },
      { id: 2, tipo: "projeto", estado: "espelho_gerado", superado: true }] };
    const novo = { ...ESPELHO, id: 8, versao: 2, medicoes: [{ id: 2, tipo: "projeto", estado: "espelho_gerado" }],
      saidas: [saida("projeto", "medicao", "Cáceres", 100)],
      arquivos: [{ documento_id: 4, saida: "projeto", nome: "ESPELHO - Obra Alfa - 10ª Medição de Projeto.docx", tamanho: 1 }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [novo, misto] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={{ id: 2, tipo: "projeto" }} />);
    expect(await screen.findByRole("link", { name: /Medição de Projeto/ })).toBeTruthy();
    expect(screen.queryByText(/mora/)).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  // issue #208: desmembramento inverso, a execucao tem espelho novo e o misto antigo mora no Projeto protocolado
  it("na medição de Projeto, o misto superado para a execução mora nela, sem aviso de lar", async () => {
    const misto = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado", superado: true },
      { id: 2, tipo: "projeto", estado: "protocolada" }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [misto] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={{ id: 2, tipo: "projeto" }} />);
    expect(await screen.findByRole("link", { name: /ESPELHO - Obra Alfa/ })).toBeTruthy();
    expect(screen.queryByText(/mora/)).toBeNull();
  });

  // issue #212: o misto superado para a execucao fica so' para leitura na pagina do Projeto, e o anexo vai para o Projeto
  it("misto com a execução superada: na medição de Projeto, sem enviar nem gerar de novo, e o anexo vai para o Projeto", async () => {
    const misto = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado", superado: true },
      { id: 2, tipo: "projeto", estado: "protocolada" }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [misto] });
    apiForm.mockResolvedValueOnce({ documento_id: 50, repetido: false });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={{ id: 2, tipo: "projeto" }} />);
    expect(await screen.findByText(/só para leitura/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Enviar|Reenviar|Registrar envio/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Gerar novamente" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Anexar o que o órgão mandou (PDF)" }));
    const arquivo = new File(["%PDF"], "oficio.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Anexar evidência do órgão/), { target: { files: [arquivo] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/2/documentos");
    // a confirmacao e' a mensagem flutuante
    expect((await screen.findByText("Evidência do órgão anexada.")).closest(".k-toast")!.textContent).toContain("oficio.pdf em: 10ª Medição de Projeto.");
  });

  it("misto com o Projeto superado: na medição de execução, só leitura com o link para o Projeto e o anexo na execução", async () => {
    const misto = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "protocolada" },
      { id: 2, tipo: "projeto", estado: "espelho_gerado", superado: true }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [misto] });
    apiForm.mockResolvedValueOnce({ documento_id: 51, repetido: false });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    const nota = await screen.findByText(/só para leitura/);
    expect(nota.querySelector("a")?.textContent).toBe("10ª Medição de Projeto");
    expect(screen.queryByRole("button", { name: /Enviar|Reenviar/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Gerar novamente" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Anexar o que o órgão mandou (PDF)" }));
    const arquivo = new File(["%PDF"], "oficio.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Anexar evidência do órgão/), { target: { files: [arquivo] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/1/documentos");
  });

  it("anexar o que o órgão mandou: a porcentagem na ficha do arquivo; recusado, o motivo e tentar de novo com o mesmo", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [ESPELHO] });
    const envio = envioPendente();
    const aoMudar = vi.fn();
    montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} medicao={MEDICAO} />);
    const anexar = await screen.findByRole("button", { name: "Anexar o que o órgão mandou (PDF)" });
    fireEvent.click(anexar);
    fireEvent.change(screen.getByLabelText(/Anexar evidência do órgão/), { target: { files: [new File(["%PDF"], "oficio.pdf", { type: "application/pdf" })] } });
    envio.anda({ enviados: 1024 * 1024, total: 4 * 1024 * 1024 });
    await demorar();
    expect(document.querySelector(".k-anexo-arquivo")!.textContent!.replace(/\s/g, " ")).toBe("oficio.pdfEnviando… 25% de 4,0 MB");
    expect(anexar.getAttribute("aria-disabled")).toBe("true");
    await envio.recusa(new ApiErro(415, "O PDF está protegido por senha"));
    const recusada = screen.getByRole("alert");
    expect(recusada.textContent).toContain("oficio.pdfO PDF está protegido por senha");
    expect(aoMudar).not.toHaveBeenCalled();
    apiForm.mockResolvedValueOnce({ documento_id: 50, repetido: false });
    fireEvent.click(within(recusada).getByRole("button", { name: "Tentar novamente" }));
    expect((await screen.findByText("Evidência do órgão anexada.")).closest(".k-toast")!.textContent).toContain("oficio.pdf em: 10ª Medição.");
    expect(apiForm.mock.calls.map(c => [c[0], (c[1] as FormData).get("arquivo") as File].map(x => (x instanceof File ? x.name : x))))
      .toEqual([["/api/medicoes/1/documentos", "oficio.pdf"], ["/api/medicoes/1/documentos", "oficio.pdf"]]);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    await sairDaVista();
    expect(document.querySelector(".k-anexo-arquivo")).toBeNull();
  });

  // o PDF subia, a pessoa abria o "Gerar novamente", e a recusa nao aparecia em lugar nenhum
  it("a recusa do que o órgão mandou aparece também com o formulário do espelho aberto", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [ESPELHO] });
    const envio = envioPendente();
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Anexar o que o órgão mandou (PDF)" }));
    fireEvent.change(screen.getByLabelText(/Anexar evidência do órgão/), { target: { files: [new File(["%PDF"], "oficio.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Gerar novamente" }));
    expect(screen.getByLabelText(/Nº da medição/)).toBeTruthy();
    await envio.recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(screen.getByRole("alert").textContent).toContain("oficio.pdfO PDF está protegido por senha");
  });

  // nascia embaixo do espelho, fora da vista, e o link clicado so' ficava cinza
  it("o arquivo que o órgão mandou: o andamento no link clicado, e a ficha dele vem à vista", async () => {
    const aVista = vi.fn();
    Element.prototype.scrollIntoView = aVista;
    api.mockResolvedValue({ regra: REGRA, espelhos: [ESPELHO] });
    const envio = envioPendente();
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    const anexar = await screen.findByRole("button", { name: "Anexar o que o órgão mandou (PDF)" }), campo = screen.getByLabelText(/Anexar evidência do órgão/);
    expect(campo.nextElementSibling!.className).toBe("k-so-leitor");       // sem arquivo, nada ocupa lugar embaixo do espelho
    fireEvent.click(anexar);
    fireEvent.change(campo, { target: { files: [new File(["%PDF"], "oficio.pdf", { type: "application/pdf" })] } });
    expect([anexar.textContent, anexar.getAttribute("aria-busy")]).toEqual(["Enviando…", "true"]);
    expect(anexar.querySelector(".k-girador")).not.toBeNull();
    await envio.recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(anexar.textContent).toBe("Anexar o que o órgão mandou (PDF)");
    const recusa = screen.getByRole("alert");
    expect(aVista.mock.instances.some(el => (el as unknown as Element).contains(recusa))).toBe(true);
  });

  // ela ficava no alto do passo, atras da barra, e o Reenviar no pe' do espelho: parecia que o clique nao tinha feito nada
  it("a recusa do Reenviar fica junto do botão e vem à vista", async () => {
    const aVista = vi.fn();
    Element.prototype.scrollIntoView = aVista;
    api.mockImplementation((caminho: string) => (caminho.endsWith("/envio") ? Promise.reject(new ApiErro(422, "O espelho não tem arquivo"))
      : Promise.resolve({ regra: REGRA, espelhos: [{ ...ESPELHO, envio: { enviado_em: "2026-08-20 12:00:00" } }] })));
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    const reenviar = await screen.findByRole("button", { name: "Reenviar" });
    fireEvent.click(reenviar);
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("O espelho não tem arquivo");
    expect(reenviar.closest(".k-botao-lista")!.nextElementSibling!.contains(recusa)).toBe(true);
    expect(aVista.mock.instances.some(el => (el as unknown as Element).contains(recusa))).toBe(true);
  });

  // rodada 1 do revisor da PR #236: "Reajuste da 10ª Medição" e' masculino; as frases nao levam artigo antes do titulo
  it("misto com o reajuste superado: a nota nomeia o reajuste sem artigo de gênero", async () => {
    const misto = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "protocolada" },
      { id: 3, tipo: "reajuste", estado: "espelho_gerado", superado: true }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [misto] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    const nota = await screen.findByText(/só para leitura/);
    expect(nota.textContent).toContain("já existe espelho mais novo para Reajuste da 10ª Medição.");
    expect(nota.textContent).not.toMatch(/\b(a|à) Reajuste|dela\b/);
  });

  it("misto com a execução superada: na página do reajuste, o anexo vai para o reajuste e a mensagem o nomeia", async () => {
    const misto = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado", superado: true },
      { id: 3, tipo: "reajuste", estado: "protocolada" }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [misto] });
    apiForm.mockResolvedValueOnce({ documento_id: 52, repetido: true });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={{ id: 3, tipo: "reajuste" }} />);
    await screen.findByText(/só para leitura/);
    fireEvent.click(screen.getByRole("button", { name: "Anexar o que o órgão mandou (PDF)" }));
    const arquivo = new File(["%PDF"], "oficio.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Anexar evidência do órgão/), { target: { files: [arquivo] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/3/documentos");
    expect((await screen.findByText("Arquivo já anexado.")).closest(".k-toast")!.textContent).toContain("oficio.pdf já estava anexado a esta medição.");
  });

  const MUDOU = (aprovado: number) => [{ medicao_id: 1, medicao: "Medição 10 de execução", aprovado_centavos: aprovado, espelho_centavos: 60000001 }];
  /** O servidor do envio: a prévia com `mudou`, e o POST que só aceita o aprovado `atual` confirmado. */
  function envioComAprovado(mudou: ReturnType<typeof MUDOU>, atual: number) {
    const posts: Record<string, unknown>[] = [];
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [ESPELHO],
        aprovado_mudou: { 1: { aprovado_centavos: atual, espelho_centavos: 60000001 } } });
      if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF",
        corpo: "Bom dia.", anexos: [], total: 0, limite: 1, avisos: [], aprovado_mudou: mudou });
      if (caminho === "/api/espelhos/7/enviar") {
        const corpo = JSON.parse(String(opts?.body));
        posts.push(corpo);
        return corpo.aprovado_visto?.[1] === atual ? Promise.resolve({ envio_id: 10 })
          : Promise.reject(new ApiErro(409, "O e-mail não foi enviado: o aprovado mudou", { codigo: "APROVADO_MUDOU", aprovado_mudou: MUDOU(atual) }));
      }
      return Promise.resolve([]);
    });
    return posts;
  }
  const CONFIRMO = "Confirmo o envio com o valor do espelho, diferente do aprovado";

  it("o aprovado mudou com a janela aberta: o e-mail não sai, a janela diz os dois valores e só segue com a confirmação do de agora", async () => {
    const posts = envioComAprovado([], 55000003);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    expect(janela.queryByLabelText(CONFIRMO)).toBeNull();
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(await janela.findByText("O aprovado mudou depois do espelho.")).toBeTruthy();
    expect(janela.getByText(/^O espelho leva R\$\s600\.000,01, e o aprovado agora é R\$\s550\.000,03\.$/)).toBeTruthy();
    expect(posts[0].aprovado_visto).toBeUndefined();
    fireEvent.click(janela.getByLabelText(CONFIRMO));
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByText("E-mail enviado ao faturamento.")).toBeTruthy();
    expect(posts[1].aprovado_visto).toEqual({ 1: 55000003 });
  });

  it("aberta a janela do e-mail, o clique impaciente não o manda sem a pessoa ver", async () => {
    TEMPO_DE_VER.ms = 1000;
    const posts = envioComAprovado([], 55000003);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const enviar = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" })).getByRole("button", { name: "Enviar" });
    fireEvent.click(enviar);
    await act(async () => {});
    expect(posts).toHaveLength(0);
    await waitFor(() => expect(enviar.matches(":disabled, [aria-disabled=true]")).toBe(false), { timeout: 3000 });
    fireEvent.click(enviar);
    await waitFor(() => expect(posts).toHaveLength(1));
  });

  it("com o e-mail ao faturamento saindo, a janela não se descarta nem aceita mudança, e diz que se pode sair da página", async () => {
    envioComAprovado([], 55000003);
    const servidor = api.getMockImplementation()!;
    api.mockImplementation((...a: unknown[]) => (String(a[0]).endsWith("/enviar") ? new Promise(() => {}) : servidor(...a)));
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    const descartar = janela.getByRole("button", { name: "Descartar" }) as HTMLButtonElement;
    expect([descartar.disabled, janela.getByLabelText(/^Assunto/).matches(":disabled")]).toEqual([false, false]);
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(await janela.findByText(/^Pode sair desta página/)).toBeTruthy();
    expect([descartar.disabled, janela.getByLabelText(/^Assunto/).matches(":disabled"), janela.getByLabelText(/^Corpo/).matches(":disabled")]).toEqual([true, true, true]);
  });

  it("o aprovado mudou antes de abrir a janela: ela já avisa, e Gerar novamente abre o formulário com o de agora", async () => {
    envioComAprovado(MUDOU(55000003), 55000003);
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    fireEvent.click(janela.getByRole("button", { name: "Gerar novamente" }));
    expect((await screen.findByLabelText("Valor da medição") as HTMLInputElement).value).toBe("550.000,03");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a conferência de antes não gera: a recusa diz o que mudou e volta ao formulário com o digitado", async () => {
    const conferido = { medicoes: { execucao: 1 }, valores: { execucao: null }, espelhos: [] };
    const MSG = "O espelho não foi gerado: Engenharia gerou a versão 1 deste espelho às 13:27. Confira de novo antes de gerar.";
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] }).mockResolvedValueOnce({ ...PREVIA, conferido })
      .mockRejectedValueOnce(new ApiErro(409, MSG, { codigo: "CONFERENCIA_MUDOU", medicao_id: 1 })).mockResolvedValue({ regra: REGRA, espelhos: [ESPELHO] });
    const aoMudar = vi.fn(), aoRecusar = vi.fn();
    montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} aoRecusar={aoRecusar} medicao={MEDICAO} />);
    await abrirFormulario();
    preencher("10", "2026-05");
    fireEvent.change(screen.getByLabelText("Valor da medição"), { target: { value: "600.000,01" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Gerar espelho" }));
    expect(await screen.findByText(MSG)).toBeTruthy();
    expect(JSON.parse(api.mock.calls[2][1].body).conferido).toEqual(conferido);
    expect((screen.getByLabelText("Valor da medição") as HTMLInputElement).value).toBe("600.000,01");
    // quem se rele, e leva a frase se o passo sair da tela, e' a pagina (MedicaoPaginaEspelhoRecusado.test.tsx)
    expect(aoRecusar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: MSG }), "O espelho não foi gerado");
    expect(aoMudar).not.toHaveBeenCalled();
  });

  // o servidor gerava, a resposta se perdia, e o passo dizia "Sem conexão com o servidor"; no clique seguinte (ou no pedido que o
  // próprio navegador repete), dizia que o espelho não tinha sido gerado, porque a própria pessoa o gerou
  describe("gerar com a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor."), USADAS = { medicao: 60000001, reajuste: 0 };
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });

    async function gerarCom(aoGerar: (s: { fora: boolean; espelhos: object[] }) => never) {
      const s = { fora: false, espelhos: [] as object[], pedidos: 0 }, aoMudar = vi.fn(), aoRecusar = vi.fn();
      api.mockImplementation(async (caminho: string, opts?: RequestInit) => {
        if (s.fora) throw QUEDA;
        if (caminho.endsWith("/previa")) return { ...PREVIA, entradas: USADAS };
        if (opts?.method === "POST") { s.pedidos += 1; aoGerar(s); }
        return { regra: REGRA, espelhos: s.espelhos };
      });
      montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} aoRecusar={aoRecusar} medicao={MEDICAO} />);
      await abrirFormulario();
      preencher("10", "2026-05");
      fireEvent.change(screen.getByLabelText("Valor da medição"), { target: { value: "600.000,01" } });
      fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
      const gerar = await screen.findByRole("button", { name: "Gerar espelho" });
      await act(async () => { fireEvent.click(gerar); });
      return { s, aoMudar, aoRecusar };
    }
    const NOVO = { ...ESPELHO, competencia: "2026-05", entradas: USADAS };

    it("o servidor diz na hora que ele foi gerado; com o servidor fora, quando ele volta", async () => {
      for (const fora of [false, true]) {
        const { s, aoMudar } = await gerarCom(x => { x.espelhos = [NOVO]; x.fora = fora; throw QUEDA; });
        if (fora) {
          expect(screen.getByRole("alert").textContent).toBe("Não foi possível confirmar se o espelho nº 10 foi gerado. Sem conexão com o servidor.");
          expect(aoMudar).not.toHaveBeenCalled();
          s.fora = false;
          await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
        }
        expect(await screen.findByText("Espelho nº 10 gerado.")).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("button", { name: "Gerar espelho" })).toBeNull();
        expect([s.pedidos, aoMudar.mock.calls.length]).toEqual([1, 1]);
        cleanup();
      }
    });

    it("a recusa do pedido repetido, com o espelho já gerado por este clique: ele foi gerado, e nada é recusado", async () => {
      const { aoRecusar } = await gerarCom(x => { x.espelhos = [NOVO];
        throw new ApiErro(409, "O espelho não foi gerado: Engenharia gerou a versão 1 deste espelho às 13:27.", { codigo: "CONFERENCIA_MUDOU", medicao_id: 1 }); });
      expect(await screen.findByText("Espelho nº 10 gerado.")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(aoRecusar).not.toHaveBeenCalled();
    });

    it("o do colega, com outros valores, não passa por este: a recusa fica, com o digitado", async () => {
      const { aoRecusar } = await gerarCom(x => { x.espelhos = [{ ...NOVO, entradas: { medicao: 55000003, reajuste: 0 } }];
        throw new ApiErro(409, "O espelho não foi gerado: Engenharia gerou a versão 1 deste espelho às 13:27.", { codigo: "CONFERENCIA_MUDOU", medicao_id: 1 }); });
      expect((await screen.findByRole("alert")).textContent).toContain("O espelho não foi gerado");
      expect((screen.getByLabelText("Valor da medição") as HTMLInputElement).value).toBe("600.000,01");
      expect(aoRecusar).toHaveBeenCalledTimes(1);
    });
  });

  it("versão já enviada: reenvio só com a confirmação marcada (S8)", async () => {
    const enviado = { ...ESPELHO, envio: { id: 9, remetente: "eng@exemplo.com.br", para: ["fat@exemplo.com.br"], copia: [], assunto: "A",
      enviado_em: "2026-10-10 13:00:00" } };
    const posts: Record<string, unknown>[] = [];
    const MSG = "Esta versão do espelho já foi enviada ao faturamento (às 10:05 por Engenharia). Para mandar de novo, confirme o reenvio.";
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [enviado] });
      if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF",
        corpo: "Bom dia.", anexos: [{ nome: "a.docx", tamanho: 2048 }], total: 0, limite: 1,
        avisos: ["a versão 1 deste espelho já foi enviada ao faturamento; este envio substitui"] });
      if (caminho === "/api/espelhos/7/enviar") {
        const corpo = JSON.parse(String(opts?.body));
        posts.push(corpo);
        return corpo.reenviar ? Promise.resolve({ envio_id: 10 })
          : Promise.reject(new ApiErro(409, MSG, { mensagem: MSG, codigo: "ESPELHO_JA_ENVIADO" }));
      }
      if (caminho.startsWith("/api/correio/remetente")) return Promise.resolve({ remetente: "eng@exemplo.com.br" });
      return Promise.resolve([]);
    });
    const aoMudar = vi.fn();
    montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} medicao={MEDICAO} />);
    const reenviar = await screen.findByRole("button", { name: "Reenviar" });
    fireEvent.click(reenviar);
    expect(reenviar.textContent).toBe("Abrindo…");             // a previa ainda vem do servidor
    expect(reenviar.getAttribute("aria-busy")).toBe("true");
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    expect(janela.getByText("a versão 1 deste espelho já foi enviada ao faturamento; este envio substitui")).toBeTruthy();
    expect((janela.getByLabelText(/^Para/) as HTMLInputElement).value).toBe("fat@exemplo.com.br");
    expect((janela.getByLabelText("Corpo") as HTMLTextAreaElement).value).toBe("Bom dia.");
    expect(janela.getByText("a.docx")).toBeTruthy();
    await waitFor(() => expect((janela.getByLabelText("De") as HTMLInputElement).value).toBe("eng@exemplo.com.br"));
    const caixa = janela.getByLabelText("Confirmo o reenvio desta versão") as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));          // sem marcar: nao pede reenvio
    expect(await janela.findByText(MSG)).toBeTruthy();
    expect(posts[0].reenviar).toBeUndefined();
    expect(posts[0]).toMatchObject({ para: ["fat@exemplo.com.br"], copia: [], cco: [], assunto: "Emissão NF", corpo: "Bom dia." });
    expect(screen.queryByRole("button", { name: "Liberar envio" })).toBeNull();   // nao ha reserva a liberar
    fireEvent.click(janela.getByLabelText("Confirmo o reenvio desta versão"));
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].reenviar).toBe(true);
    // enviado: a janela sai e a mensagem flutuante fecha a tarefa com o marco (#1006): o que saiu e para quem
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const toast = (await screen.findByText("E-mail enviado ao faturamento.")).closest(".k-toast")!;
    expect(toast.textContent).toContain("Para fat@exemplo.com.br, com 1 arquivo .docx.");
    expect(toast.querySelector(".k-marco")).not.toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  // ---- o envio que saiu sem o registro final, e o que nao se sabe se saiu: o aviso vem da leitura
  const SAIU = "Este e-mail já saiu em 12/11 às 10:05, pela conta engenharia@exemplo.com.br, com o assunto “Emissão NF”. Não envie de novo: conclua o registro do envio.";
  const retido = (ja_saiu: string | null) => ({ ...ESPELHO, reserva: { tabela: "espelhos", id: 7, envio_reservado_em: "2026-11-12 14:05:00",
    reservado_por: "Engenharia", ja_saiu } });

  it("o e-mail que saiu sem o registro final aparece no passo, sem os botões de enviar, e se conclui dali", async () => {
    let atual: object = retido(SAIU);
    api.mockImplementation((caminho: string) => {
      if (caminho === "/api/envios/liberar") { atual = ESPELHO; return Promise.resolve({ ok: true, concluido: "Registro concluído." }); }
      return Promise.resolve(caminho === "/api/contratos/1/espelho" ? { regra: REGRA, espelhos: [atual] } : []);
    });
    const aoMudar = vi.fn();
    montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} medicao={MEDICAO} />);
    expect(await screen.findByText(SAIU)).toBeTruthy();
    expect(screen.getByText("Falta concluir o registro")).toBeTruthy();
    for (const ato of ["Enviar ao faturamento", "Registrar envio externo"]) expect(screen.queryByRole("button", { name: ato })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Concluir registro" }));
    const janela = within(screen.getByRole("dialog", { name: "Concluir o registro do envio" }));
    fireEvent.click(janela.getByRole("button", { name: "Concluir registro" }));
    expect(await screen.findByText("Registro concluído.")).toBeTruthy();
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/envios/liberar")![1].body)).toMatchObject({ tabela: "espelhos", id: 7 });
    await waitFor(() => expect(screen.queryByText(SAIU)).toBeNull());
    expect(aoMudar).toHaveBeenCalled();
  });

  it("o envio que não se sabe se saiu oferece liberar; quem só consulta não vê o aviso", async () => {
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/contratos/1/espelho" ? { regra: REGRA, espelhos: [retido(null)] } : []));
    const { unmount } = montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    expect(screen.getByRole("dialog", { name: "Liberar o envio retido" })).toBeTruthy();
    unmount();
    montar(<Espelho contratoId={1} podeEditar={false} aoMudar={() => {}} medicao={MEDICAO} />);
    expect(await screen.findByText(/Espelho nº 10/)).toBeTruthy();
    expect(screen.queryByText(/não concluído/)).toBeNull();
  });

  it("depois do erro no envio o passo se lê de novo, e a janela diz uma vez só que o e-mail saiu", async () => {
    let enviou = false;
    api.mockImplementation((caminho: string) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [enviou ? retido(SAIU) : ESPELHO] });
      if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF", corpo: "Bom dia.",
        anexos: [], total: 0, limite: 1, avisos: [] });
      if (caminho === "/api/envios/liberar") return Promise.resolve({ ok: true, concluido: "Registro concluído." });
      if (caminho === "/api/espelhos/7/enviar") {
        const vez = enviou; enviou = true;
        return Promise.reject(vez ? new ApiErro(409, SAIU, { mensagem: SAIU, codigo: "ENVIO_RESERVADO", ja_saiu: true })
          : new ApiErro(500, "O e-mail SAIU, mas o registro no sistema falhou."));
      }
      return Promise.resolve([]);
    });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(await janela.findByText(/O e-mail SAIU/)).toBeTruthy();
    expect(await screen.findByText(SAIU)).toBeTruthy();                       // o aviso do passo, atras da janela
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(janela.getAllByText(SAIU)).toHaveLength(1));
    fireEvent.click(janela.getByRole("button", { name: "Concluir registro" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());     // concluido: a janela nao tem mais o que enviar
    expect(await screen.findByText("Registro concluído.")).toBeTruthy();
  });

  // sem resposta, a janela segue perguntando se o e-mail saiu; resolvido por outro caminho, a pergunta dizia o fim de novo, ou mandava enviar outra vez
  it.each(["concluído no aviso do passo", "concluído na janela do envio", "registrado por fora"])("o envio sem resposta, %s: ninguém mais pergunta por ele", async caso => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const QUEDA = new ApiErro(0, "Sem conexão com o servidor."), fora = caso === "registrado por fora";
      let atual: object = ESPELHO, envios = 0;
      api.mockImplementation(async (caminho: string) => {
        if (caminho === "/api/contratos/1/espelho") return { regra: REGRA, espelhos: [atual] };
        if (caminho === "/api/espelhos/7/envio") return { para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF", corpo: "Bom dia.", anexos: [], total: 0, limite: 1, avisos: [] };
        if (caminho === "/api/espelhos/7/enviar") {
          if (++envios > 1) throw new ApiErro(409, SAIU, { mensagem: SAIU, codigo: "ENVIO_RESERVADO", ja_saiu: true });
          atual = retido(fora ? null : SAIU);
          throw QUEDA;
        }
        if (caminho === "/api/envios/liberar") {
          atual = { ...ESPELHO, envio: { id: 90, remetente: "eng@exemplo.com.br", para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF", enviado_em: "2026-11-12 14:05:00" } };
          return { ok: true, concluido: "Registro concluído." };
        }
        if (caminho.endsWith("/envio-externo")) { atual = { ...ESPELHO, envio_externo: { enviado_em: "2026-11-12", observacao: null } }; return { desfaz: false, envio_auditoria_id: 5 }; }
        return [];
      });
      montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
      const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
      fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
      await act(() => vi.advanceTimersByTimeAsync(fora ? 121_000 : 3000));
      expect(janela.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      if (caso === "concluído na janela do envio") {
        // o segundo clique pergunta antes de mandar: o servidor diz que ficou retido, e a janela oferece concluir ali mesmo
        fireEvent.change(janela.getByLabelText(/Assunto/), { target: { value: "Emissão NF, 2ª via" } });
        fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
        fireEvent.click(await janela.findByRole("button", { name: "Concluir registro" }));
      } else {
        fireEvent.click(janela.getByRole("button", { name: "Descartar" }));
        fireEvent.click(await screen.findByRole("button", { name: fora ? "Registrar envio externo" : "Concluir registro" }));
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: fora ? "Registrar" : "Concluir registro" }));
      }
      expect(await screen.findByText(fora ? "Envio registrado." : "Registro concluído.")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByText("E-mail enviado ao faturamento.")).toBeNull();
      expect(screen.queryByText(/Não foi possível enviar o espelho/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("a recusa do envio nasce no fim da janela, embaixo do e-mail: vem para a vista, com o que resolve o envio retido", async () => {
    const trazidos: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
    try {
      const NAO_CONFIRMADO = "Não deu para confirmar se o e-mail saiu. NÃO envie de novo agora: confira a caixa de Enviados do Outlook.";
      let tentativas = 0;
      api.mockImplementation((caminho: string) => {
        if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [ESPELHO] });
        if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF", corpo: "Bom dia.",
          anexos: [], total: 0, limite: 1, avisos: [] });
        if (caminho === "/api/espelhos/7/enviar") return Promise.reject(++tentativas === 1 ? new ApiErro(500, NAO_CONFIRMADO)
          : new ApiErro(409, "Este envio está em andamento.", { mensagem: "Este envio está em andamento.", codigo: "ENVIO_RESERVADO", reservado_em: null,
            reservado_por_nome: "Engenharia", liberavel_a_partir_de: null }));
        return Promise.resolve([]);
      });
      montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
      const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
      const aVista = (el: HTMLElement) => trazidos.some(t => t.contains(el));
      fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
      expect(aVista(await janela.findByText(NAO_CONFIRMADO))).toBe(true);
      trazidos.length = 0;
      fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
      const liberar = await janela.findByRole("button", { name: "Liberar envio" });
      expect(aVista(liberar) && aVista(janela.getByRole("alert"))).toBe(true);
    } finally { Reflect.deleteProperty(Element.prototype, "scrollIntoView"); }
  });

  it("o e-mail ao faturamento sem destinatário ou com endereço inválido não sai", async () => {
    api.mockImplementation((caminho: string) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [ESPELHO] });
      if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: [], copia: [], assunto: "", corpo: "", anexos: [], total: 0, limite: 1, avisos: [] });
      return Promise.resolve({});
    });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
    const janela = within(await screen.findByRole("dialog", { name: "Enviar ao faturamento" }));
    expect(janela.queryByLabelText("Confirmo o reenvio desta versão")).toBeNull();     // primeira vez: sem confirmação
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(janela.getByText("Informe ao menos um destinatário.")).toBeTruthy();
    expect(janela.getByText("Informe o assunto.")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/^Para/), { target: { value: "fat@exemplo" } });
    fireEvent.click(janela.getByRole("button", { name: "Enviar" }));
    expect(janela.getByText("Endereço inválido: fat@exemplo")).toBeTruthy();
    expect(api.mock.calls.some(c => c[0] === "/api/espelhos/7/enviar")).toBe(false);
  });

  // issue #284: a prevista (ou planilha/carta) sem boletim so' gera o espelho com a justificativa
  it("medição sem boletim pede a justificativa e a manda ao gerar; o valor da medição aparece com a origem", async () => {
    const previa = { ...PREVIA,
      medicoes: [{ tipo: "execucao", valor_centavos: 60000001, existente: "prevista", sem_boletim: true }],
      travados: [{ tipo: "execucao", valor_centavos: 60000001, fonte: "pedido", opcional: true, sem_boletim: true }] };
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce(previa);
    const aoMudar = vi.fn();
    montar(<Espelho contratoId={1} podeEditar aoMudar={aoMudar} medicao={MEDICAO} abrirForm inicial={{ numero: 10, competencia: "2026-05" }} />);
    fireEvent.change(await screen.findByLabelText("Valor da medição"), { target: { value: "600.000,01" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    await screen.findByRole("button", { name: "Gerar espelho" });
    expect(screen.getByText(/Sem o boletim do órgão: Medição 10 de execução/)).toBeTruthy();
    expect(screen.getByText(/Medição 10 de execução \(solicitado\)/)).toBeTruthy();
    expect(screen.queryByText("Versão nova")).toBeNull();          // a prevista ganha o 1o espelho
    fireEvent.click(screen.getByRole("button", { name: "Gerar espelho" }));
    expect(await screen.findByText(/Informe a justificativa/)).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(2);                          // nada foi ao servidor
    fireEvent.change(screen.getByLabelText(/Justificativa para seguir sem boletim/), { target: { value: "NF vai junto com o ofício" } });
    api.mockResolvedValueOnce({ espelho_id: 7 });
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [ESPELHO] });
    fireEvent.click(screen.getByRole("button", { name: "Gerar espelho" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/contratos/1/espelho", expect.objectContaining({ method: "POST" })));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/contratos/1/espelho" && c[1]?.method === "POST")![1].body);
    expect(corpo.justificativa_sem_boletim).toBe("NF vai junto com o ofício");
    expect(await screen.findByText("Espelho nº 10 gerado.")).toBeTruthy();
    expect(await screen.findByText("Não enviado")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a origem do valor diz boletim só quando há boletim; o atestado digitado aparece como aprovado (#284)", async () => {
    const com = (fonte: string, sem_boletim: boolean) => ({ ...PREVIA,
      medicoes: [{ tipo: "execucao", valor_centavos: 60000001, existente: sem_boletim ? "planilha_enviada" : "boletim_recebido", sem_boletim }],
      travados: [{ tipo: "execucao", valor_centavos: 60000001, fonte, opcional: sem_boletim, sem_boletim }] });
    for (const [fonte, sem, rotulo] of [["atestado", true, "(aprovado)"], ["boletim", false, "(aprovado do boletim)"]] as const) {
      cleanup(); api.mockReset();
      api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
      api.mockResolvedValueOnce(com(fonte, sem));
      montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} abrirForm inicial={{ numero: 10, competencia: "2026-05" }} />);
      fireEvent.change(await screen.findByLabelText("Valor da medição"), { target: { value: "600.000,01" } });
      fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
      await screen.findByRole("button", { name: "Gerar espelho" });
      const linha = screen.getByText(/Medição 10 de execução \(/).textContent ?? "";
      expect(linha).toContain(rotulo);
      if (sem) expect(linha).not.toContain("do boletim");
      expect(!!screen.queryByText("Todos os valores vieram do boletim")).toBe(!sem);
    }
  });

  it("o valor digitado diferente do aprovado não trava: a prévia mostra a diferença (#955)", async () => {
    api.mockResolvedValueOnce({ regra: REGRA, espelhos: [] });
    api.mockResolvedValueOnce({ ...PREVIA,
      medicoes: [{ tipo: "execucao", valor_centavos: 59999999, existente: "boletim_recebido", sem_boletim: false }],
      travados: [{ tipo: "execucao", valor_centavos: 60000001, fonte: "boletim", opcional: false, sem_boletim: false,
                   diferenca_centavos: -2 }] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} abrirForm inicial={{ numero: 10, competencia: "2026-05" }} />);
    fireEvent.change(await screen.findByLabelText("Valor da medição"), { target: { value: "599.999,99" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir antes de gerar" }));
    expect(await screen.findByRole("button", { name: "Gerar espelho" })).toBeTruthy();
    const rotulo = screen.getByText(/Diferença para o aprovado do boletim/);
    expect(rotulo.textContent).toContain("600.000,01");
    expect(rotulo.parentElement?.textContent).toMatch(/\u2212R\$\s0,02/);
    expect(screen.queryByText("Todos os valores vieram do boletim")).toBeNull();
  });
});

// #514: o total do espelho conferido com o aprovado das medicoes dele
describe("Espelho: a pré-nota e o total conferido (#514)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });
  // total das saidas: 50.000.001 + 10.000.000 + 2.500.000 + 500.000 = 63.000.001 (centavo impar)
  const comDuas = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado" }, { id: 2, tipo: "reajuste", estado: "espelho_gerado" }] };

  it("uma linha por nota (natureza · empresa, município, valores, .docx) e o total igual ao aprovado das medições do espelho", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [comDuas] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO}
      referencias={{ 1: { valor: 60000001, fonte: "aprovado" }, 2: { valor: 3000000, fonte: "aprovado" } }}
      tomador={{ orgao: "Secretaria de Obras", instrumento: "001/2026", medicao: "10ª medição e reajuste" }} />);
    const tabela = await screen.findByRole("table", { name: "Notas do espelho nº 10" });
    const linhas = within(tabela).getAllByRole("row");
    expect(linhas).toHaveLength(5);                        // cabecalho e as 4 notas
    expect(within(linhas[1]).getByText("Medição · Lotufo")).toBeTruthy();
    expect(within(linhas[1]).getByText("Cáceres")).toBeTruthy();
    expect(within(linhas[1]).getByText("500.000,01")).toBeTruthy();
    // so' a saida com arquivo tem o .docx
    expect(within(linhas[1]).getByRole("link", { name: /Baixar o espelho/ }).getAttribute("href")).toBe("/api/espelhos/7/arquivos/3");
    expect(within(linhas[2]).queryByRole("link")).toBeNull();
    const t = within(screen.getByLabelText("Total do espelho"));
    expect(t.getByText("Total")).toBeTruthy();
    expect(t.getAllByText("R$ 630.000,01")).toHaveLength(2);     // o total e o aprovado
    expect(t.getByText("Aprovado no boletim")).toBeTruthy();
    expect(t.getByText("Igual ao aprovado")).toBeTruthy();
    expect(t.queryByText("Total das notas")).toBeNull();
    expect(screen.getByText("Secretaria de Obras")).toBeTruthy();
    expect(screen.getByText("Contrato 001/2026 · 10ª medição e reajuste")).toBeTruthy();
  });

  it("total diferente diz o valor de referência; no misto (execução aprovada, reajuste solicitado) a referência diz as duas", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [comDuas] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO}
      referencias={{ 1: { valor: 60000000, fonte: "aprovado" }, 2: { valor: 3000000, fonte: "pedido" } }} />);
    expect(await screen.findByText("Diferente da referência")).toBeTruthy();
    const t = within(screen.getByLabelText("Total do espelho"));
    expect(t.getByText("Referência (aprovado + solicitado)")).toBeTruthy();
    expect(t.getByText("R$ 630.000,00")).toBeTruthy();
    expect(screen.queryByText(/Igual/)).toBeNull();
  });

  it("os três casos da referência: tudo solicitado, misto e tudo aprovado (gate Sol, PR #555)", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [comDuas] });
    const ver = async (r1: "aprovado" | "pedido", r2: "aprovado" | "pedido", texto: string) => {
      const { unmount } = montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO}
        referencias={{ 1: { valor: 60000001, fonte: r1 }, 2: { valor: 3000000, fonte: r2 } }} />);
      expect(await screen.findByText(texto)).toBeTruthy();
      unmount();
    };
    await ver("pedido", "pedido", "Igual ao solicitado");
    await ver("aprovado", "pedido", "Igual à referência");
    await ver("aprovado", "aprovado", "Igual ao aprovado");
  });

  it("sem referência de uma das medições, o total aparece sem conferência", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [comDuas] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO}
      referencias={{ 1: { valor: 60000001, fonte: "aprovado" } }} />);
    await screen.findByRole("table", { name: "Notas do espelho nº 10" });
    expect(screen.queryByText(/Igual ao|Diferente d/)).toBeNull();
  });

  it("consórcio que emite só a cota: as notas somam a cota e o espelho confere pelo valor cheio da medição (code-review)", async () => {
    const cota = { ...ESPELHO, entradas: { medicao: 1000001 }, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_gerado" }],
      saidas: [saida("cuiaba-medicao", "medicao", "Cuiabá", 180000)] };
    api.mockResolvedValue({ regra: REGRA, espelhos: [cota] });
    montar(<Espelho contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO}
      referencias={{ 1: { valor: 1000001, fonte: "aprovado" } }} />);
    expect(await screen.findByText("Igual ao aprovado")).toBeTruthy();
    // duas linhas (#558): a soma das notas e o valor da medição, com a conferência junto dela
    const t = within(screen.getByLabelText("Total do espelho"));
    expect(t.getByText("Total das notas").nextElementSibling!.textContent!.replace(/\s/g, " ")).toBe("R$ 1.800,00");
    expect(t.getByText("Valor da medição").nextElementSibling!.textContent!.replace(/\s/g, " ")).toBe("R$ 10.000,01");
    expect(t.queryByText("Total")).toBeNull();
  });
});

// issue #798 e Frente 1b: o espelho que foi ao faturamento por e-mail, fora do sistema, com Desfazer de 15 s
describe("Espelho: o envio externo", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });
  const POR_FORA = { ...ESPELHO, medicoes: [{ id: 1, tipo: "execucao", estado: "espelho_enviado" }],
    envio_externo: { enviado_em: "2026-10-20", observacao: "pelo Outlook", registrado_em: "2026-10-22 13:00:00", registrado_por_nome: "Engenharia" } };
  const passo = (podeEditar = true, aoMudar = () => {}, extra: Record<string, unknown> = {}) =>
    montar(<PassoEspelhos contratoId={1} podeEditar={podeEditar} aoMudar={aoMudar} medicao={MEDICAO} {...extra} />);

  it("registra a data e a observação, confirma na mensagem com Desfazer e o passo passa a mostrar o envio externo", async () => {
    const posts: { caminho: string; corpo: unknown }[] = [];
    let registrado = false;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [registrado ? POR_FORA : ESPELHO] });
      if (opts?.method === "POST") {
        posts.push({ caminho, corpo: opts.body ? JSON.parse(String(opts.body)) : null });
        registrado = !caminho.endsWith("/desfazer");
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve([]);
    });
    const aoMudar = vi.fn();
    passo(true, aoMudar);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const janela = within(screen.getByRole("dialog", { name: "Registrar envio externo do espelho" }));
    const data = janela.getByLabelText(/Data do envio/) as HTMLInputElement;
    expect(data.required).toBe(true);
    expect(data.max).toBe(data.value);                      // abre em hoje, e o futuro nao se escolhe
    expect(janela.getByText("Hoje; não aceita data futura")).toBeTruthy();
    fireEvent.change(data, { target: { value: "2026-10-20" } });
    // #1079 (A18): trocada a data, a ajuda deixa de dizer "Hoje"
    expect(janela.queryByText(/^Hoje/)).toBeNull();
    expect(janela.getByText("Não aceita data futura")).toBeTruthy();
    fireEvent.change(janela.getByLabelText("Observação"), { target: { value: "  pelo Outlook " } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect(await screen.findByText("Entregue ao faturamento fora do sistema em 20/10/2026")).toBeTruthy();
    expect(posts).toEqual([{ caminho: "/api/espelhos/7/envio-externo", corpo: { enviado_em: "2026-10-20", observacao: "pelo Outlook" } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Registrado por Engenharia: “pelo Outlook”.")).toBeTruthy();
    expect(screen.queryByText("Não enviado")).toBeNull();
    expect(screen.queryByRole("button", { name: "Registrar envio externo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar ao faturamento" })).toBeNull();
    // o envio pelo sistema continua possivel, em link
    expect(screen.getByRole("button", { name: "Reenviar" }).className).toContain("k-link");
    expect(aoMudar).toHaveBeenCalledTimes(1);
    // a mensagem flutuante: "Envio registrado." com o Desfazer, que desfaz no servidor e relê
    const toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    fireEvent.click(within(toast).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(posts.at(-1)).toEqual({ caminho: "/api/espelhos/7/envio-externo/desfazer", corpo: null }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(await screen.findByText("Não enviado")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(2);
  });

  it("com o envio retido, a janela avisa que o registro não se desfaz, e a mensagem sai sem o Desfazer", async () => {
    let registrado = false;
    const retido = { ...ESPELHO, reserva: { tabela: "espelhos", id: 7, envio_reservado_em: "2026-10-20 14:05:00", reservado_por: "Engenharia", ja_saiu: null, saida: "por_fora" } };
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [registrado ? POR_FORA : retido] });
      if (opts?.method === "POST") { registrado = true; return Promise.resolve({ espelho_id: 7, desfaz: false }); }
      return Promise.resolve([]);
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const janela = within(screen.getByRole("dialog", { name: "Registrar envio externo do espelho" }));
    expect(janela.getByText("Este registro encerra o envio retido, iniciado por Engenharia, e não se desfaz depois.")).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    const toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    expect(within(toast).queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  it("o Desfazer recusado mostra a frase do servidor no passo, nunca na mensagem flutuante", async () => {
    const MSG = "Passou o prazo para desfazer o registro do envio.";
    let registrado = false;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [registrado ? POR_FORA : ESPELHO] });
      if (caminho.endsWith("/desfazer")) return Promise.reject(new ApiErro(409, MSG));
      if (opts?.method === "POST") { registrado = true; return Promise.resolve({ ok: true }); }
      return Promise.resolve([]);
    });
    const aoMudar = vi.fn();
    passo(true, aoMudar);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    const toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    fireEvent.click(within(toast).getByRole("button", { name: "Desfazer" }));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe(MSG);
    expect(recusa.closest(".k-toast")).toBeNull();
    expect(document.querySelector(".k-toast")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("o Desfazer diz qual registro desfazer: o que outra pessoa fez no meio fica, e a tela diz por quê", async () => {
    const OUTRO = "Outro envio por fora deste espelho foi registrado depois deste: ele fica como está";
    const corpos: unknown[] = [];
    let registrado = false;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [registrado ? POR_FORA : ESPELHO] });
      if (caminho.endsWith("/desfazer")) {
        corpos.push(JSON.parse(String(opts!.body)));
        return Promise.reject(corpos.length === 1 ? new ApiErro(0, "Sem conexão com o servidor.") : new ApiErro(409, OUTRO));
      }
      if (opts?.method === "POST") { registrado = true; return Promise.resolve({ espelho_id: 7, envio_auditoria_id: 90, desfaz: true }); }
      return Promise.resolve([]);
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    fireEvent.click(within((await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement).getByRole("button", { name: "Desfazer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText(OUTRO, { exact: false })).toBeTruthy();
    expect(corpos).toEqual([{ envio_auditoria_id: 90 }, { envio_auditoria_id: 90 }]);
    expect(screen.getByText("Entregue ao faturamento fora do sistema em 20/10/2026")).toBeTruthy();
    expect(screen.queryByText("Registro do envio desfeito.")).toBeNull();
  });

  it("com a página já em Notas, o Desfazer sem resposta vai para quem chama, com a segunda chance", async () => {
    let vezes = 0, registrado = false;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") {
        return Promise.resolve({ regra: REGRA, espelhos: [{ ...ESPELHO, ...(registrado ? { envio_externo: { enviado_em: "2026-12-04" } } : {}) }] });
      }
      if (caminho.endsWith("/desfazer")) { vezes += 1; return vezes === 1 ? Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")) : Promise.resolve({}); }
      if (opts?.method === "POST") { registrado = true; return Promise.resolve({ ok: true }); }
      return Promise.resolve([]);
    });
    const aoFalharDesfazer = vi.fn();
    const { rerender } = montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} aoFalharDesfazer={aoFalharDesfazer} />);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await screen.findByText("Envio registrado.");
    rerender(<ProvedorMensagens><p>Notas</p></ProvedorMensagens>);
    fireEvent.click(within(screen.getByText("Envio registrado.").closest(".k-toast") as HTMLElement).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(aoFalharDesfazer).toHaveBeenCalledWith(expect.stringContaining("Não foi possível desfazer o registro do envio"), expect.anything()));
    await act(async () => { await aoFalharDesfazer.mock.calls[0][1].agora(); });
    expect(vezes).toBe(2);
    expect(aoFalharDesfazer).toHaveBeenLastCalledWith("");       // o recado da pagina sai
    expect(screen.getByText("Registro do envio desfeito.")).toBeTruthy();
  });

  it("com a página já em Notas (o passo saiu da tela), o Desfazer recusado vai para quem chama", async () => {
    const MSG = "Passou o prazo para desfazer o registro do envio.";
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [ESPELHO] });
      if (caminho.endsWith("/desfazer")) return Promise.reject(new ApiErro(409, MSG));
      if (opts?.method === "POST") return Promise.resolve({ ok: true });
      return Promise.resolve([]);
    });
    const aoFalharDesfazer = vi.fn();
    const { rerender } = montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} aoFalharDesfazer={aoFalharDesfazer} />);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await screen.findByText("Envio registrado.");
    // o passo sai da tela; o provedor (da Moldura) fica, e a mensagem com o Desfazer junto
    rerender(<ProvedorMensagens><p>Notas</p></ProvedorMensagens>);
    expect(screen.queryByRole("article")).toBeNull();
    const toast = screen.getByText("Envio registrado.").closest(".k-toast") as HTMLElement;
    fireEvent.click(within(toast).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(aoFalharDesfazer).toHaveBeenCalledWith(MSG));
  });

  it("com a pessoa em outra página, o Desfazer sem resposta fica no canto, com a obra, e tenta de novo dali", async () => {
    let vezes = 0;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [{ ...ESPELHO, ...(vezes === 1 ? { envio_externo: { enviado_em: "2026-12-04" } } : {}) }] });
      if (caminho.endsWith("/desfazer")) { vezes += 1; return vezes === 1 ? Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")) : Promise.resolve({}); }
      return Promise.resolve(opts?.method === "POST" ? { ok: true } : []);
    });
    const { rerender } = montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} obra="Obra de Exemplo" aoFalharDesfazer={() => false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await screen.findByText("Envio registrado.");
    rerender(<ProvedorMensagens><p>Medições</p></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/Não foi possível desfazer o registro do envioObra de Exemplo, \d+ª Medição.*Sem conexão com o servidor\./);
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(vezes).toBe(2);
  });

  it("com o passo reaberto, o registro desfeito de fora sai da lista sem recarregar a página", async () => {
    let externo: object = { envio_externo: { enviado_em: "2026-12-04" } };
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/contratos/1/espelho" ? { regra: REGRA, espelhos: [{ ...ESPELHO, ...externo }] } : []));
    const com = (desfeitos: number) => <PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={MEDICAO} desfeitos={desfeitos} />;
    const { rerender } = montar(com(0));
    await screen.findByText(/04\/12\/2026/);
    externo = {};
    rerender(<ProvedorMensagens>{com(1)}</ProvedorMensagens>);
    await waitFor(() => expect(screen.queryByText(/04\/12\/2026/)).toBeNull());
  });

  describe("com a conexão que cai", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const segundo = (n = 1) => act(async () => { await vi.advanceTimersByTimeAsync(n * MS_PERGUNTA); });
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });

    /** O servidor que grava, perde a primeira resposta e fica fora ate' `volta`; `espelho`: como ele o tem. */
    function comQueda(espelho: () => object, aoGravar: (caminho: string, corpo: Record<string, string>) => void) {
      const s = { fora: false, pedidos: 0, volta() { s.fora = false; } };
      api.mockImplementation(async (caminho: string, opts?: RequestInit) => {
        if (s.fora) throw QUEDA;
        if (opts?.method === "POST") {
          s.pedidos += 1;
          aoGravar(caminho, JSON.parse(String(opts.body)));
          if (s.pedidos === 1) { s.fora = true; throw QUEDA; }
          return { ok: true };
        }
        return caminho === "/api/contratos/1/espelho" ? { regra: REGRA, espelhos: [{ ...ESPELHO, ...espelho() }] }
          : caminho.endsWith("/envio") ? { para: ["fat@exemplo.com.br"], copia: [], assunto: "Espelho", corpo: "Bom dia.", anexos: [{ nome: "a.docx", tamanho: 1 }], total: 1, limite: 9, avisos: [] } : [];
      });
      return s;
    }

    it("o registro que entrou se confirma quando o servidor volta, com o Desfazer", async () => {
      let gravado: Record<string, string> | null = null;
      const servidor = comQueda(() => ({ envio_externo: gravado && { observacao: null, ...gravado } }), (_c, corpo) => { gravado = corpo; });
      const aoMudar = vi.fn();
      passo(true, aoMudar);
      fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
      expect((await screen.findByRole("alert")).textContent).toBe("Não foi possível confirmar se o envio externo do espelho foi registrado. Sem conexão com o servidor.");
      expect(aoMudar).not.toHaveBeenCalled();
      servidor.volta();
      await segundo();
      expect(within(screen.getByText("Envio registrado.").closest<HTMLElement>(".k-toast")!).getByRole("button", { name: "Desfazer" })).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect([servidor.pedidos, aoMudar.mock.calls.length]).toEqual([1, 1]);
    });

    // a tela dizia para conferir os Enviados e nunca mostrava o aviso que resolve o envio: só recarregando a página
    it("o servidor volta e o envio ao faturamento ficou retido: o aviso dele aparece no passo sozinho", async () => {
      const reserva = { tabela: "espelhos", id: 7, envio_reservado_em: "2026-10-20 14:05:00", reservado_por: "Engenharia", ja_saiu: null };
      const servidor = comQueda(() => (servidor.pedidos ? { reserva } : {}), () => {});
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
      fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
      await segundo(6);
      expect(screen.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      expect(screen.queryByText("Envio iniciado e não concluído por Engenharia.")).toBeNull();
      servidor.volta();
      await segundo(2);
      expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    });

    it("o registro que encerra o envio retido não se desfaz, também quando a resposta que o diria se perdeu", async () => {
      const reserva = { tabela: "espelhos", id: 7, envio_reservado_em: "2026-10-20 14:05:00", reservado_por: "Engenharia", ja_saiu: null };
      let gravado: Record<string, string> | null = null;
      const servidor = comQueda(() => (gravado ? { envio_externo: { observacao: null, ...gravado } } : { reserva }), (_c, corpo) => { gravado = corpo; });
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
      await screen.findByRole("alert");
      servidor.volta();
      await segundo();
      expect(within(screen.getByText("Envio registrado.").closest<HTMLElement>(".k-toast")!).queryByRole("button", { name: "Desfazer" })).toBeNull();
    });

    it("a data corrigida antes de ele voltar vai de verdade; recusada, a janela não a confirma", async () => {
      let gravado: Record<string, string> | null = null;
      const servidor = comQueda(() => ({ envio_externo: gravado && { observacao: null, ...gravado } }), (_c, corpo) => {
        if (gravado) throw new ApiErro(409, "O envio externo já está registrado");
        gravado = corpo;
      });
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
      await screen.findByRole("alert");
      servidor.volta();
      fireEvent.change(screen.getByLabelText(/Data do envio/), { target: { value: "2026-10-20" } });
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
      await segundo(0);
      expect(screen.getByRole("alert").textContent).toBe(`O envio externo já está registrado. ${JA_ENTROU}`);
      expect(screen.queryByText("Envio registrado.")).toBeNull();
    });

    it("o e-mail ao faturamento: a janela espera o servidor acabar de enviar, e então diz que saiu", async () => {
      let saindo = true;
      const servidor = comQueda(() => (servidor.pedidos === 0 ? {} : saindo ? { reserva: { tabela: "espelhos", id: ESPELHO.id, envio_reservado_em: "2026-12-25 14:05:00", reservado_por: "Engenharia" } }
        : { envio: { id: 90, remetente: "eng@exemplo.com.br", para: ["fat@exemplo.com.br"], copia: [], assunto: "Espelho", enviado_em: "2026-12-25 14:06:00" } }), () => {});
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao faturamento" }));
      fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
      await segundo(0);
      servidor.volta();
      await segundo(8);
      expect(screen.getByRole("button", { name: "Enviando…" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      saindo = false;
      await segundo();
      expect(screen.getByText("E-mail enviado ao faturamento.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(servidor.pedidos).toBe(1);
    });
  });

  it("sem observação, o registro manda só a data; data futura não sai", async () => {
    const corpos: unknown[] = [];
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (opts?.method === "POST") { corpos.push(JSON.parse(String(opts.body))); return Promise.resolve({}); }
      return Promise.resolve(caminho === "/api/contratos/1/espelho" ? { regra: REGRA, espelhos: [ESPELHO] } : []);
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const data = screen.getByLabelText(/Data do envio/) as HTMLInputElement;
    const hoje = data.value;
    fireEvent.change(data, { target: { value: "2999-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    expect(screen.getByText("Não aceita data futura.")).toBeTruthy();
    expect(corpos).toEqual([]);
    fireEvent.change(data, { target: { value: hoje } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(corpos).toEqual([{ enviado_em: hoje }]));
  });

  it("quem só consulta não vê os envios, e o espelho já enviado não oferece o registro externo", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [ESPELHO] });
    const { unmount } = passo(false);
    expect(await screen.findByText("Não enviado")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    api.mockResolvedValue({ regra: REGRA, espelhos: [{ ...ESPELHO, envio: { id: 9, remetente: "eng@exemplo.com.br", para: ["fat@exemplo.com.br"],
      copia: [], assunto: "A", enviado_em: "2026-10-10 13:00:00" } }] });
    passo();
    expect(await screen.findByRole("button", { name: "Reenviar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Registrar envio externo" })).toBeNull();
  });

  it("a recusa do registro aparece na janela; no 409 a lista é lida de novo", async () => {
    const MSG_DATA = "A data do envio é anterior ao período do espelho (início em 01/05/2026)";
    const MSG_JA = "O envio externo desta versão do espelho já está registrado (em 20/10/2026, por Engenharia).";
    let recusa: ApiErro = new ApiErro(422, MSG_DATA);
    let leituras = 0;
    api.mockImplementation((caminho: string, opts?: RequestInit) => {
      if (opts?.method === "POST") return Promise.reject(recusa);
      if (caminho === "/api/contratos/1/espelho") { leituras += 1; return Promise.resolve({ regra: REGRA, espelhos: [leituras > 1 ? POR_FORA : ESPELHO] }); }
      return Promise.resolve([]);
    });
    const aoMudar = vi.fn(), aoRecusar = vi.fn();
    passo(true, aoMudar, { aoRecusar });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    expect(await within(screen.getByRole("dialog")).findByText(MSG_DATA)).toBeTruthy();
    expect(leituras).toBe(1);
    expect(aoRecusar).not.toHaveBeenCalled();
    recusa = new ApiErro(409, MSG_JA, { mensagem: MSG_JA, codigo: "ESPELHO_ENVIO_EXTERNO_JA_REGISTRADO" });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    expect(await within(screen.getByRole("dialog")).findByText(MSG_JA)).toBeTruthy();
    expect(await screen.findByText("Entregue ao faturamento fora do sistema em 20/10/2026")).toBeTruthy();    // o que ja' vale, atras da janela
    expect(aoRecusar).toHaveBeenCalledExactlyOnceWith(recusa, "O envio não foi registrado");
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("depois do registro externo, enviar pelo sistema pede a confirmação do reenvio", async () => {
    api.mockImplementation((caminho: string) => {
      if (caminho === "/api/contratos/1/espelho") return Promise.resolve({ regra: REGRA, espelhos: [POR_FORA] });
      if (caminho === "/api/espelhos/7/envio") return Promise.resolve({ para: ["fat@exemplo.com.br"], copia: [], assunto: "Emissão NF",
        corpo: "Bom dia.", anexos: [], total: 0, limite: 1, avisos: [] });
      return Promise.resolve([]);
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Reenviar" }));
    const caixa = await screen.findByLabelText("Confirmo o reenvio desta versão") as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    // quem age depois do envio depende das notas que já chegaram: a janela não promete, a página diz
    const janela = screen.getByRole("dialog", { name: "Enviar ao faturamento" });
    expect(janela.textContent).toContain("O e-mail é enviado pela sua conta.");
    expect(janela.textContent).not.toMatch(/passa a Notas|responsável/i);
  });

  it("enquanto o envio externo se registra, não dá para cancelar: ele seria feito assim mesmo", async () => {
    let responder!: (v: unknown) => void;
    api.mockImplementation((_caminho: string, opts?: RequestInit) => (opts?.method === "POST" ? new Promise(ok => { responder = ok; })
      : Promise.resolve({ regra: REGRA, espelhos: [ESPELHO] })));
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const janela = within(screen.getByRole("dialog"));
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect((janela.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(janela.queryByRole("button", { name: "Fechar" })).toBeNull();
    expect(janela.getByLabelText(/Data do envio/).matches(":disabled")).toBe(true);
    await act(async () => responder({}));
    expect(await screen.findByText("Envio registrado.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("no passo feito, sem o aviso “Feito em” nem o atalho (pedido do dono, #1072)", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [POR_FORA] });
    passo(true, () => {}, { feito: true, atual: "Notas", aoIrAtual: vi.fn() });
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByText(/Feito em/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Ir ao passo atual/ })).toBeNull();
  });
});

describe("Espelho: o espelho feito fora do sistema (#1029)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });
  const COM_BOLETIM = { id: 1, tipo: "execucao", estado: "boletim_recebido", espelhoFora: null };
  const FEITO = { feito_em: "2026-08-12", justificativa: "espelho e notas emitidos por fora", nome: "espelho.pdf",
    tamanho: 2048, criado_em: "2026-12-15 12:00:00", usuario: "Engenharia" };

  it("registra a data, a justificativa e o PDF pelo vazio do passo e diz quem passa a Notas", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    apiForm.mockResolvedValue({ medicoes: [{ id: 1, tipo: "execucao", numero: 10 }, { id: 2, tipo: "reajuste", numero: 10 }] });
    const aoMudar = vi.fn();
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={aoMudar} medicao={COM_BOLETIM}
      alcanceFora={["10ª Medição", "Reajuste da 10ª Medição"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    expect(janela.getByText("Passa a Notas: 10ª Medição e Reajuste da 10ª Medição")).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect(janela.getByText("Informe a data do espelho.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "curta" } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect(janela.getByText("Informe a justificativa (ao menos 10 caracteres).")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "  espelho e notas emitidos por fora " } });
    const pdf = new File(["%PDF-1.4"], "espelho.pdf", { type: "application/pdf" });
    fireEvent.change(janela.getByLabelText(/Arquivo do espelho/), { target: { files: [pdf] } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    const [caminho, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(caminho).toBe("/api/medicoes/1/espelho-fora");
    expect([fd.get("feito_em"), fd.get("justificativa"), (fd.get("arquivo") as File).name]).toEqual(
      ["2026-08-12", "espelho e notas emitidos por fora", "espelho.pdf"]);
    expect(await screen.findByText("Espelho feito fora do sistema registrado.")).toBeTruthy();
    expect(screen.getByText("Em Notas: 10ª Medição e Reajuste da 10ª Medição.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("com o formulário aberto logo, a saída fica no pé dele; a recusa do servidor aparece na janela", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    apiForm.mockRejectedValue(new ApiErro(422, "A data do espelho não pode ser futura"));
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} abrirForm />);
    await screen.findByLabelText(/Nº da medição/);
    fireEvent.click(screen.getByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect(await janela.findByText("A data do espelho não pode ser futura")).toBeTruthy();
  });

  it("o PDF que sobe: a porcentagem no botão e a barra; na recusa, o arquivo escolhido fica; fechada a janela, a recusa vai na mensagem", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    const pdf = janela.getByLabelText(/Arquivo do espelho/) as HTMLInputElement;
    fireEvent.change(pdf, { target: { files: [new File(["%PDF-1.4"], "espelho.pdf", { type: "application/pdf" })] } });
    let envio = envioPendente();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    envio.anda({ enviados: 3, total: 10 });
    expect(janela.getByRole("button", { name: "Enviando… 30%" }).getAttribute("aria-busy")).toBe("true");
    await demorar();
    expect(janela.getByRole("progressbar", { name: "Envio dos arquivos" }).getAttribute("aria-valuenow")).toBe("30");
    await envio.recusa(new ApiErro(415, "O PDF está protegido por senha"));
    expect(janela.getByRole("alert").textContent).toBe("O PDF está protegido por senha");
    expect(pdf.files![0].name).toBe("espelho.pdf");
  });

  // cancelar fechava a janela, e o registro era feito assim mesmo: a medição ia para Notas sem ninguém saber por quê
  it("enquanto registra, não dá para cancelar nem mudar os campos; quem sai da página lê a recusa na mensagem", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    const { rerender } = montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    const envio = envioPendente();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect((janela.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(janela.queryByRole("button", { name: "Fechar" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" })).toBeTruthy();
    for (const campo of [/Data do espelho/, /Justificativa/, /Arquivo do espelho/]) expect(janela.getByLabelText(campo).matches(":disabled")).toBe(true);
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await envio.recusa(new ApiErro(422, "A data do espelho não pode ser futura"));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível registrar o espelho feito fora do sistemaA data do espelho não pode ser futura.");
  });

  it("sem arquivo, o registro diz “Registrando…”, sem barra", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    const envio = envioPendente();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    envio.anda({ enviados: 1, total: 1 });
    expect(janela.getByRole("button", { name: "Registrando…" })).toBeTruthy();
    expect(janela.queryByRole("progressbar")).toBeNull();
  });

  const REGISTRADO = { feito_em: "2026-08-12", justificativa: "espelho emitido por fora", nome: null, tamanho: null, usuario: "Engenharia" };
  it.each([["o servidor registrou", REGISTRADO], ["o servidor não registrou", null],
    ["o que o servidor tem é outro", { ...REGISTRADO, justificativa: "outro motivo, de outra pessoa" }]])("a resposta que se perde, sem arquivo: %s", async (_caso, espelho_fora) => {
    api.mockImplementation(async (rota: string) => (rota === "/api/medicoes/1" ? { espelho_fora } : { regra: REGRA, espelhos: [] }));
    const aoMudar = vi.fn();
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={aoMudar} medicao={COM_BOLETIM} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    const envio = envioPendente();
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    envio.anda({ enviados: 1, total: 1 });
    await envio.recusa(new ApiErro(0, "Sem conexão com o servidor."));
    if (espelho_fora === REGISTRADO) {
      expect(await screen.findByText("Espelho feito fora do sistema registrado.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(aoMudar).toHaveBeenCalledTimes(1);
    } else {
      expect((await janela.findByRole("alert")).textContent).toBe(SEM_RESPOSTA_DO_REGISTRO);
      expect(aoMudar).not.toHaveBeenCalled();
    }
  });

  // a tela dizia "registrado" com a justificativa nova, e o servidor tinha ficado com a de antes
  it("corrigir a justificativa depois da resposta perdida vai de verdade; recusada, diz que a primeira tentativa entrou", async () => {
    let fora = false, espelho_fora: object | null = null;
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    api.mockImplementation(async (rota: string) => { if (fora) throw QUEDA; return rota === "/api/medicoes/1" ? { espelho_fora } : { regra: REGRA, espelhos: [] }; });
    apiForm.mockImplementation(async () => { if (espelho_fora) throw new ApiErro(422, "Medição 1 já tem o espelho feito fora do sistema registrado"); espelho_fora = REGISTRADO; fora = true; throw QUEDA; });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} />);
    fireEvent.click(await screen.findByRole("button", { name: "Espelho feito fora do sistema" }));
    const janela = within(screen.getByRole("dialog", { name: "Espelho feito fora do sistema" }));
    fireEvent.change(janela.getByLabelText(/Data do espelho/), { target: { value: "2026-08-12" } });
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido por fora" } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    await janela.findByRole("alert");
    fora = false;
    fireEvent.change(janela.getByLabelText(/Justificativa/), { target: { value: "espelho emitido pelo sistema antigo" } });
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(janela.getByRole("alert").textContent).toBe(`Medição 1 já tem o espelho feito fora do sistema registrado. ${JA_ENTROU}`));
    expect(apiForm.mock.calls.map(c => (c[1] as FormData).get("justificativa"))).toEqual(["espelho emitido por fora", "espelho emitido pelo sistema antigo"]);
    expect(screen.queryByText("Espelho feito fora do sistema registrado.")).toBeNull();
  });

  it("na obra sem regra de espelho ativa, o espelho feito fora é a saída do passo", async () => {
    api.mockResolvedValue({ regra: null, espelhos: [] });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={COM_BOLETIM} />);
    expect(await screen.findByText("Nenhum espelho.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Espelho feito fora do sistema" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar espelho" })).toBeNull();
  });

  it("fora do boletim recebido, ou para quem só consulta, não aparece", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} medicao={{ ...COM_BOLETIM, estado: "planilha_enviada" }} />);
    await screen.findByRole("button", { name: "Gerar espelho" });
    expect(screen.queryByRole("button", { name: "Espelho feito fora do sistema" })).toBeNull();
    cleanup();
    montar(<PassoEspelhos contratoId={1} podeEditar={false} aoMudar={() => {}} medicao={COM_BOLETIM} />);
    await screen.findByText("Aguardando o espelho da engenharia");
    expect(screen.queryByRole("button", { name: "Espelho feito fora do sistema" })).toBeNull();
  });

  const registrado = (espelhoFora: object, props: object = {}) => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    const aoMudar = vi.fn();
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={aoMudar} feito
      medicao={{ id: 1, tipo: "execucao", estado: "espelho_enviado", espelhoFora: { ...FEITO, ...espelhoFora } }} {...props} />);
    return aoMudar;
  };
  const escolher = (nome: string) => fireEvent.change(screen.getByLabelText("Arquivo do espelho feito fora do sistema"),
    { target: { files: [new File(["%PDF"], nome, { type: "application/pdf" })] } });

  it("com o espelho feito fora, ainda se gera o do sistema enquanto a nota não saiu, já com o nº e a competência", async () => {
    registrado({}, { inicial: { numero: 10, competencia: "2026-08" } });
    fireEvent.click(await screen.findByRole("button", { name: "Gerar espelho pelo sistema" }));
    expect((screen.getByLabelText(/Nº da medição/) as HTMLInputElement).value).toBe("10");
    expect(screen.getByRole("button", { name: "Conferir antes de gerar" })).toBeTruthy();
    cleanup();
    registrado({}, { podeEditar: false });
    await screen.findByRole("link", { name: "Baixar espelho.pdf" });
    expect(screen.queryByRole("button", { name: "Gerar espelho pelo sistema" })).toBeNull();
    cleanup();
    registrado({}, { medicao: { id: 1, tipo: "execucao", estado: "nota_emitida", espelhoFora: FEITO } });
    await screen.findByRole("link", { name: "Baixar espelho.pdf" });
    expect(screen.queryByRole("button", { name: "Gerar espelho pelo sistema" })).toBeNull();
  });

  it("o PDF errado se troca no passo; a recusa fica na ficha do arquivo, com o motivo", async () => {
    const aoMudar = registrado({});
    expect(await screen.findByRole("button", { name: "Trocar o arquivo" })).toBeTruthy();
    apiForm.mockRejectedValueOnce(new ApiErro(415, "senha.pdf: O PDF está protegido por senha"));
    escolher("senha.pdf");
    expect(await screen.findByText(/protegido por senha/)).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
    apiForm.mockResolvedValueOnce({ repetido: false });
    escolher("certo.pdf");
    expect((await screen.findByText("Arquivo do espelho trocado.")).closest(".k-toast")!.textContent).toContain("certo.pdf no lugar de espelho.pdf.");
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/1/espelho-fora/arquivo");
    expect((apiForm.mock.lastCall![1].get("arquivo") as File).name).toBe("certo.pdf");
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a troca cuja resposta se perdeu: tentar de novo diz que trocou, e não que o arquivo já era esse", async () => {
    const aoMudar = registrado({});
    await screen.findByRole("button", { name: "Trocar o arquivo" });
    apiForm.mockImplementation(async (_url: string, _fd: FormData, andar: (p: { enviados: number; total: number }) => void) => {
      andar({ enviados: 4, total: 4 });
      throw new ApiErro(0, "Sem conexão com o servidor.");
    });
    escolher("certo.pdf");
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }).then(b => { apiForm.mockResolvedValue({ repetido: true }); return b; }));
    expect((await screen.findByText("Arquivo do espelho trocado.")).closest(".k-toast")!.textContent).toContain("certo.pdf no lugar de espelho.pdf.");
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("o registro sem arquivo oferece anexar; quem só consulta não troca nem anexa", async () => {
    registrado({ nome: null, tamanho: null });
    expect(await screen.findByRole("button", { name: "Anexar o arquivo do espelho (PDF)" })).toBeTruthy();
    cleanup();
    registrado({}, { podeEditar: false });
    await screen.findByRole("link", { name: "Baixar espelho.pdf" });
    expect(screen.queryByRole("button", { name: "Trocar o arquivo" })).toBeNull();
  });

  it("registrado, o passo mostra o feito em, a justificativa e o PDF para baixar", async () => {
    api.mockResolvedValue({ regra: REGRA, espelhos: [] });
    montar(<PassoEspelhos contratoId={1} podeEditar aoMudar={() => {}} feito
      medicao={{ id: 1, tipo: "execucao", estado: "espelho_enviado", espelhoFora: FEITO }} />);
    expect(await screen.findByText(/registrado por Engenharia: “espelho e notas emitidos por fora”/)).toBeTruthy();
    const pdf = screen.getByRole("link", { name: "Baixar espelho.pdf" });
    expect(pdf.getAttribute("href")).toBe("/api/medicoes/1/espelho-fora/arquivo");
    baixarArquivo.mockResolvedValueOnce("espelho.pdf");
    fireEvent.click(pdf);
    expect(pdf.textContent).toBe("Baixando…");
    expect(await screen.findByText("Baixado: espelho.pdf")).toBeTruthy();
    expect(screen.queryByText("Nenhum espelho.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Espelho feito fora do sistema" })).toBeNull();
  });
});

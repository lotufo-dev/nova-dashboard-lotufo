import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, RecusaDaTela } from "./api";
import { demorar } from "./arquivosTeste";
import type { Usuario } from "./Login";
import MedicaoNova from "./MedicaoNova";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import { ir } from "./rota";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// Obra e valores inventados. As respostas imitam GET /cabecalho, /espelho, /planilhas/sugestao, /planilhas/avisos e
// /reajuste/sugestao (`medicao_planilhas` e `reajuste`).
const usuario = { id: 1, nome: "Admin Exemplo", email: "admin@exemplo.com.br", perfil: "admin" } as Usuario;
const CAB = { obra: "045/2025 · Escola Alfa", obra_numero: "045/2025", orgao: "SINFRA", contratante: "SINFRA", contratante_chave: "sinfra",
  percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 117, status: "ativo", sem_fluxo_medicao: false, passos_medicao: [1, 2, 3, 4, 5] };
const ANTERIOR = { medicao_id: 55, numero: 12, competencia: "2026-10", periodo_inicio: "2026-10-01", periodo_fim: "2026-10-31", pedido_centavos: 128465040 };
const SUG = { tipo: "execucao", numero: 13, numero_orgao: 13, competencia: "2026-11", periodo_inicio: "2026-11-01", periodo_fim: "2026-11-30",
  anterior: ANTERIOR, vigente_centavos: 2400000000, acumulado_anterior_centavos: 1486230418, saldo_centavos: 913769582, saldo_apos_pedido_centavos: null };
const AVISOS = { avisos: [] as string[], numero_existente: null, prevista_de_outra_competencia: null, obra: { situacao: null, desde: null },
  prazo_execucao: "2027-03-31", anterior: ANTERIOR, acumulado_anterior_centavos: 1486230418, saldo_centavos: 913769582 };
const SEM_REAJUSTE = { competencia: "2026-11", bases: [], data_base_mes: null };

type Respostas = { cab?: object; regra?: string | null; sug?: object; avisos?: object; reajuste?: object };
function responder({ cab = CAB, regra = "ativa", sug = SUG, avisos = AVISOS, reajuste = SEM_REAJUSTE }: Respostas = {}) {
  api.mockImplementation(async (url: string) => {
    if (url.endsWith("/cabecalho")) return cab;
    if (url.endsWith("/espelho")) return { regra: regra ? { situacao: regra } : null, espelhos: [] };
    if (url.includes("/planilhas/sugestao")) return sug;
    if (url.includes("/planilhas/avisos")) return avisos;
    if (url.includes("/reajuste/sugestao")) return reajuste;
    if (url.endsWith("/medicoes")) return { id: 77 };
    throw new Error(`sem resposta: ${url}`);
  });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const pdf = (nome: string) => new File(["%PDF-1.4"], nome, { type: "application/pdf" });

async function abrir(p: { perfil?: string; busca?: Record<string, string> } = {}) {
  // sem busca, a porta Protocolar (#952): os testes do formulario partem dela
  const r = render(<MedicaoNova contratoId={7} usuario={{ ...usuario, perfil: p.perfil ?? "admin" } as Usuario} origem={null} busca={p.busca ?? { porta: "protocolar" }} />);
  return r;
}
/** Espera a sugestao chegar (o nº preenchido) e a conferencia do servidor (o saldo da 13ª). */
async function formularioPronto() {
  await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
  await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("/planilhas/avisos"))).toBe(true));
}
function preencher(valor = "1.300.000,00", { semCarta = false } = {}) {
  fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: valor } });
  // #953 (Q4): a porta Protocolar nao tem a linha da carta
  const carta = document.getElementById("nm-oficio");
  if (!semCarta && carta) fireEvent.change(carta, { target: { files: [pdf("oficio.pdf")] } });
  fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [pdf("planilha.pdf")] } });
}
/** O Registrar e, se a janela de confirmacao abriu (o formulario passou), o Confirmar. */
const registrar = async () => {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
  const confirmar = screen.queryByRole("button", { name: "Confirmar" });
  if (confirmar) await act(async () => { fireEvent.click(confirmar); });
};
const enviado = () => apiForm.mock.calls[0][1] as FormData;

describe("Nova medição no kit (#925)", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/obras/7/medicoes/nova"); apiForm.mockResolvedValue({ medicao_id: 99, versao: 1, estado: "planilha", avisos: [] }); });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); window.history.replaceState(null, "", "/"); });

  it("preenchida pela anterior: título, caminho, Saldo a executar e Contrato ao lado, sem o formulário antigo", async () => {
    responder();
    const { container } = await abrir();
    await formularioPronto();
    // o titulo chega depois do render (a sugestao e a conferencia): espera, como na master
    await waitFor(() => expect(texto(screen.getByRole("heading", { level: 1 }))).toMatch(/^13ª medição ?· nova, competência novembro de 2026$/));
    expect(within(screen.getByRole("navigation", { name: "Caminho" })).getAllByRole("listitem").map(texto)).toEqual(["Obras", "045/2025 · Escola Alfa", "Nova medição"]);
    expect(container.querySelector(".ta-legado")).toBeNull();
    expect((screen.getByLabelText("Competência") as HTMLInputElement).value).toBe("11/2026");
    expect((screen.getByLabelText("Início do período") as HTMLInputElement).value).toBe("2026-11-01");
    expect(screen.getByRole("button", { name: "Outro número no órgão" })).toBeTruthy();
    expect(screen.getByText("A planilha é obrigatória")).toBeTruthy();

    const saldo = screen.getByRole("region", { name: "Saldo a executar" });
    expect(texto(saldo.querySelector(".k-apoio"))).toBe("pela 13ª medição");
    expect([...saldo.querySelectorAll("dt")].map(texto)).toEqual(["Acumulado anterior", "Saldo antes desta medição", "Valor solicitado", "Saldo após esta medição"]);
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.284.650,40" } });
    expect([...saldo.querySelectorAll("dd")].map(texto)).toEqual(["R$ 14.862.304,18", "R$ 9.137.695,82", "R$ 1.284.650,40", "R$ 7.853.045,42"]);

    const contrato = screen.getByRole("region", { name: "Contrato" });
    const link = within(contrato).getByRole("link", { name: /12ª · outubro de 2026/ });
    expect(link.getAttribute("href")).toBe("/obras/7/medicoes/55");
    expect(texto(contrato)).toContain("01/10 a 31/10/2026 · solicitado R$ 1.284.650,40");
    expect(texto(contrato)).toContain("Prazo de execuçãoaté 31/03/2027");
    expect(within(contrato).queryByText(/Venceu há/)).toBeNull();
    expect(document.title).toBe("045/2025 · Escola Alfa · Nova medição · grupolotufo");
  });

  it("Protocolar: a janela de confirmação diz o que vai; Voltar não grava; Confirmar grava a planilha e abre a medição", async () => {
    responder();
    await abrir();
    await formularioPronto();
    expect(screen.getByRole("heading", { name: "Protocolar medição" })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Envio feito por fora" })).toBeNull();
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const janela = screen.getByRole("dialog");
    expect(texto(within(janela).getByRole("heading", { level: 2 }))).toBe("Registrar a 13ª medição?");
    expect([...janela.querySelectorAll("dt")].map(texto)).toEqual(["Competência", "Valor solicitado", "Planilha (.xlsx ou PDF)"]);
    expect([...janela.querySelectorAll("dd")].map(texto)).toEqual(["novembro de 2026", "R$ 1.300.000,00", "planilha.pdf"]);
    expect(within(janela).queryByRole("heading", { name: "Falta" })).toBeNull();
    fireEvent.click(within(janela).getByRole("button", { name: "Voltar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiForm).not.toHaveBeenCalled();
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(apiForm.mock.calls[0][0]).toBe("/api/contratos/7/planilhas");
    const fd = enviado();
    expect(Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string"))).toEqual({
      numero: "13", tipo: "execucao", competencia: "2026-11", periodo_inicio: "2026-11-01", periodo_fim: "2026-11-30", valor: "1.300.000,00",
      numero_orgao: "13", enviada: "nao" });
    expect(fd.has("oficio")).toBe(false);
    expect(window.location.pathname).toBe("/obras/7/medicoes/99");
  });

  it("enquanto registra, a janela fica presa, sem o X que não responderia, e o botão gira", async () => {
    responder();
    apiForm.mockReturnValue(new Promise(() => {}));
    await abrir();
    await formularioPronto();
    preencher();
    fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" }));
    const janela = within(screen.getByRole("dialog"));
    expect(janela.getByRole("button", { name: "Fechar" })).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Confirmar" }));
    const gravando = janela.getByRole("button", { name: "Registrando…" });
    expect([gravando.getAttribute("aria-busy"), !!gravando.querySelector(".k-girador")]).toEqual(["true", true]);
    expect(janela.queryByRole("button", { name: "Fechar" })).toBeNull();
  });

  it("envio externo: os arquivos são obrigatórios e, escolhidos, aparecem com Trocar e Remover", async () => {
    responder();
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    await registrar();
    expect(screen.getByText("Informe o valor solicitado.")).toBeTruthy();
    expect(screen.getByText("Anexe a carta de ofício assinada.")).toBeTruthy();
    expect(screen.getByText("Anexe a planilha.")).toBeTruthy();
    expect(document.activeElement?.id).toBe("nm-valor");
    fireEvent.change(document.getElementById("nm-oficio")!, { target: { files: [pdf("oficio.pdf")] } });
    expect(screen.getByText("oficio.pdf")).toBeTruthy();
    expect(screen.queryByText("Anexe a carta de ofício assinada.")).toBeNull();
    expect(screen.getByRole("button", { name: "Trocar: Carta de Ofício assinada (PDF)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Anexar: Planilha (.xlsx ou PDF)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remover: Carta de Ofício assinada (PDF)" }));
    expect(screen.queryByText("oficio.pdf")).toBeNull();
    expect(screen.getByText("Anexe a carta de ofício assinada.")).toBeTruthy();
  });

  it("competência com o ano de dois números (12/0026) pede o ano na própria tela, nas três portas", async () => {
    const ano = "Confira o ano: digite os quatro números.";
    responder();
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, op?: { method?: string }) => (url.endsWith("/espelho") && !op?.method
      ? { regra: { situacao: "ativa", entradas: [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }] }, espelhos: [] } : normal(url)));
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    preencher();
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "12/0026" } });
    await registrar();
    expect(document.querySelector("#nm-competencia")!.closest(".k-campo")!.textContent).toContain(ano);
    expect(document.activeElement?.id).toBe("nm-competencia");
    cleanup();
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "12/0026" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    expect(document.querySelector("#nm-e-competencia")!.closest(".k-campo")!.textContent).toContain(ano);
    cleanup();
    responder({ regra: null });
    await abrir();
    await screen.findByRole("heading", { name: "Lançamento manual" });
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "12/0026" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(screen.getByText(ano)).toBeTruthy();
    expect(api.mock.calls.some(([u, o]) => o?.method === "POST" || String(u).endsWith("/espelho/previa"))).toBe(false);
  });

  it("envio externo: data obrigatória e não futura, meio com “Qual?”, o link do SIGA escolhe o meio, e a linha do efeito", async () => {
    responder();
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    expect(screen.getByRole("heading", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Envio feito por fora" })).toBeTruthy();
    preencher();
    const data = screen.getByLabelText("Data do envio") as HTMLInputElement;
    expect(data.value).toBe("");
    await registrar();
    expect(screen.getByText("Informe a data do envio.")).toBeTruthy();
    expect(screen.getByText("Informe o meio do envio.")).toBeTruthy();
    fireEvent.change(data, { target: { value: "2999-01-01" } });
    expect(screen.getByText("A data do envio não pode ser futura.")).toBeTruthy();
    fireEvent.change(data, { target: { value: "0026-11-20" } });
    expect(screen.getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    fireEvent.change(data, { target: { value: "2026-11-20" } });
    expect(screen.getByText("Antes do fim do período, 30/11/2026. Não impede o registro.")).toBeTruthy();
    fireEvent.change(data, { target: { value: "2026-10-28" } });              // antes do periodo: avisa, nao trava
    expect(screen.getByText("Antes do início do período, 01/11/2026. Não impede o registro.")).toBeTruthy();
    fireEvent.change(data, { target: { value: "2026-12-01" } });

    const meio = screen.getByLabelText("Meio") as HTMLSelectElement;
    expect([...meio.options].map(o => o.textContent)).toEqual(["Escolha…", "E-mail", "SIGA", "Protocolo no balcão", "Outro"]);
    fireEvent.change(screen.getByLabelText(/Nº do protocolo ou link do SIGA/), { target: { value: "https://siga.exemplo.gov.br/processo/123" } });
    expect(meio.value).toBe("SIGA");
    expect(screen.getByText("Escolhido pelo link do SIGA; altere se o envio foi feito por outro meio.")).toBeTruthy();
    expect(screen.getByText("Registrado como link do SIGA: o processo passa a ser acompanhado.")).toBeTruthy();
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Registra também o envio ao órgão em 01/12/2026, pelo SIGA; a medição é criada em Análise do órgão.");

    fireEvent.change(meio, { target: { value: "Outro" } });
    expect(screen.queryByText(/Escolhido pelo link do SIGA/)).toBeNull();
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(screen.getByText("Informe o meio utilizado.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Qual?"), { target: { value: "Malote" } });
    expect(texto(document.querySelector(".nm-efeito"))).toContain("por outro meio (“Malote”)");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const janela = screen.getByRole("dialog");
    expect(texto(within(janela).getByRole("heading", { level: 2 }))).toBe("Registrar a 13ª medição e o envio externo?");
    expect(texto(janela)).toContain("Enviada em 01/12/2026, por outro meio (“Malote”).");
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" })); });
    const fd = enviado();
    expect([fd.get("enviada"), fd.get("enviado_em"), fd.get("meio"), fd.get("numero_protocolo")]).toEqual(["sim", "2026-12-01", "Malote", "https://siga.exemplo.gov.br/processo/123"]);
  });

  it("meio E-mail: o .eml é opcional, preenche a data vazia pelo cabeçalho Date e pode ser removido", async () => {
    responder();
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    fireEvent.change(screen.getByLabelText("Meio"), { target: { value: "E-mail" } });
    const eml = new File(["From: obra@exemplo.com.br\r\nDate: Tue, 01 Dec 2026 10:15:00 -0400\r\nSubject: Medição\r\n\r\nSegue."], "envio.eml", { type: "message/rfc822" });
    await act(async () => { fireEvent.change(document.getElementById("nm-eml")!, { target: { files: [eml] } }); });
    await waitFor(() => expect((screen.getByLabelText("Data do envio") as HTMLInputElement).value).toBe("2026-12-01"));
    expect(screen.getByText("Lida do e-mail anexado; corrija se necessário.")).toBeTruthy();
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Registra também o envio ao órgão em 01/12/2026, por e-mail; a medição é criada em Análise do órgão.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(screen.getByText("Nenhum arquivo escolhido")).toBeTruthy();
  });

  it("obra cujo fluxo não tem o envio pela tela (MT-PAR): a porta Registrar planilha, e o registro não manda o envio", async () => {
    responder({ cab: { ...CAB, passos_medicao: [2, 3, 4, 5] } });
    await abrir({ busca: { porta: "registrar" } });
    await formularioPronto();
    expect(screen.getByRole("heading", { name: "Registrar planilha" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Envio feito por fora" })).toBeNull();
    preencher();
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(enviado().has("enviada")).toBe(false);
  });

  it("Registrar planilha (#953, Q8): a carta é opcional; sem ela o registro vai só com a planilha", async () => {
    responder({ cab: { ...CAB, passos_medicao: [2, 3, 4, 5] } });
    await abrir({ busca: { porta: "registrar" } });
    await formularioPronto();
    preencher("1.300.000,00", { semCarta: true });
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(enviado().has("oficio")).toBe(false);
    expect(enviado().has("planilha")).toBe(true);
  });

  it("Protocolar medição (#953, Q4): a carta não se anexa na abertura; o registro vai só com a planilha", async () => {
    responder();
    await abrir();
    await formularioPronto();
    expect(document.getElementById("nm-oficio")).toBeNull();
    expect(screen.queryByText(/Carta de Ofício/)).toBeNull();
    preencher("1.300.000,00");
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(enviado().has("oficio")).toBe(false);
    expect(screen.queryByText("Anexe a carta de ofício assinada.")).toBeNull();
  });

  it("a carta anexada no envio externo não vai quando a pessoa troca para Protocolar", async () => {
    responder();
    const { rerender } = render(<MedicaoNova contratoId={7} usuario={usuario} origem={null} busca={{ porta: "externo" }} />);
    await formularioPronto();
    preencher();
    rerender(<MedicaoNova contratoId={7} usuario={usuario} origem={null} busca={{ porta: "protocolar" }} />);
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(enviado().has("oficio")).toBe(false);
  });

  it("valor abaixo de 10% do anterior: o primeiro clique pede a conferência e não grava; o segundo grava", async () => {
    responder();
    await abrir();
    await formularioPronto();
    preencher("12.846,50");
    const msg = "O valor solicitado é inferior a 10% do solicitado na 12ª medição (R$ 1.284.650,40). Confira os centavos: os dígitos entram pela direita, e R$ 12.846,50 é o valor que será enviado ao órgão.";
    expect(texto(document.getElementById("nm-valor-m"))).toBe(msg);
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(texto(document.getElementById("nm-valor-m"))).toBe(`${msg} Se o valor estiver correto, clique novamente em Registrar e abrir a medição.`);
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
  });

  it("valor acima do saldo: o aviso, a linha negativa e “ultrapassa o saldo em”, sem impedir", async () => {
    responder();
    await abrir();
    await formularioPronto();
    preencher("9.237.695,82");
    expect(texto(document.getElementById("nm-valor-m"))).toBe("O valor solicitado ultrapassa o saldo a executar em R$ 100.000,00. Não impede o registro.");
    const saldo = screen.getByRole("region", { name: "Saldo a executar" });
    const ultima = saldo.querySelector(".k-total__linha--resultado")!;
    expect(ultima.className).toContain("k-total__linha--negativo");
    expect(texto(ultima)).toBe("Saldo após esta medição−R$ 100.000,00ultrapassa o saldo em R$ 100.000,00");
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
  });

  it("recusa do servidor: o aviso no topo, e os dados e os arquivos ficam", async () => {
    responder();
    apiForm.mockRejectedValue(new ApiErro(409, "A 13ª medição já existe nesta obra"));
    await abrir();
    await formularioPronto();
    preencher();
    await registrar();
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta)).toBe("O servidor recusou o registroA 13ª medição já existe nesta obra. Os dados preenchidos e os arquivos foram mantidos.");
    expect(screen.getByText("planilha.pdf")).toBeTruthy();
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.300.000,00");
    expect(screen.getByRole("button", { name: "Registrar e abrir a medição" })).toBeTruthy();
  });

  it("o arquivo que mudou no computador nem sai dele: a página não culpa o servidor nem diz que os arquivos foram mantidos", async () => {
    responder();
    apiForm.mockRejectedValue(new RecusaDaTela("O arquivo planilha.pdf mudou no computador depois de escolhido. Escolha-o de novo."));
    await abrir();
    await formularioPronto();
    preencher();
    await registrar();
    expect(texto(await screen.findByRole("alert")))
      .toBe("O registro não foi enviadoO arquivo planilha.pdf mudou no computador depois de escolhido. Escolha-o de novo.");
  });

  // o servidor registrava, a resposta se perdia, e a página dizia "O servidor recusou o registro"
  describe("a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const SHA_PLANILHA = "4b6de8dd89ed4e0c0f4cc4d1cb3cd7c5f6ffd1a1b61fd6b1f0f2fe57ca1ecd06";
    const V1 = { versao: 1, periodo_inicio: "2026-11-01", periodo_fim: "2026-11-30", valor_pedido_centavos: 130000000, sha256: null, sha256_planilha: SHA_PLANILHA };
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => Uint8Array.from(SHA_PLANILHA.match(/../g)!, x => parseInt(x, 16)).buffer); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    /** `registradas`: as medicoes da obra; `fora`: nem a leitura responde. */
    function servidor() {
      const s = { fora: false, registradas: [] as { id: number; valor: number }[] };
      responder();
      const normal = api.getMockImplementation()!;
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (s.fora) throw QUEDA;
        if (url === "/api/contratos/7/medicoes") return s.registradas.map(m => ({ id: m.id, numero: 13, tipo: "execucao", competencia: "2026-11" }));
        const id = /^\/api\/medicoes\/(\d+)$/.exec(url);
        return id ? { planilhas: [{ ...V1, valor_pedido_centavos: s.registradas.find(m => m.id === Number(id[1]))!.valor }] } : normal(url, op);
      });
      return s;
    }
    const pagina = () => <ProvedorMensagens><MedicaoNova contratoId={7} usuario={usuario} origem={null} busca={{ porta: "protocolar" }} /></ProvedorMensagens>;
    const alerta = () => texto(screen.queryByRole("alert"));
    const segundo = () => act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });

    it("com a medição registrada, a página dela abre; sem servidor, a tela diz que não sabe, e a abre quando ele volta", async () => {
      for (const fora of [false, true]) {
        const s = servidor();
        apiForm.mockReset().mockImplementation(async () => { s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = fora; throw QUEDA; });
        window.history.replaceState(null, "", "/obras/7/medicoes/nova");
        render(pagina());
        await formularioPronto();
        preencher();
        await registrar();
        if (fora) {
          expect(alerta()).toBe("Não foi possível confirmar se a 13ª medição foi registradaSem conexão com o servidor. Os dados preenchidos e os arquivos foram mantidos.");
          s.fora = false;
          await segundo();
        }
        await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/99"));
        expect(apiForm).toHaveBeenCalledTimes(1);
        cleanup();
      }
    });

    it("a que existe com outro valor não é esta; corrigir e registrar de novo diz o que ficou no servidor", async () => {
      const s = servidor();
      apiForm.mockReset().mockImplementation(async () => {
        if (s.registradas.length) throw new ApiErro(422, "13ª Medição já existe neste contrato");
        s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = true; throw QUEDA;
      });
      render(pagina());
      await formularioPronto();
      preencher();
      await registrar();
      s.fora = false;
      fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.200.000,00" } });
      await registrar();
      await waitFor(() => expect(alerta()).toBe(`O servidor recusou o registro13ª Medição já existe neste contrato. ${JA_ENTROU} Os dados preenchidos e os arquivos foram mantidos.Abrir a medição`));
      expect(window.location.pathname).toBe("/obras/7/medicoes/nova");
      fireEvent.click(screen.getByRole("button", { name: "Abrir a medição" }));
      await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/99"));
    });

    it("quem corrigia quando o servidor voltou lê que a medição entrou, em alerta e não em falha, com o botão que a abre", async () => {
      const s = servidor();
      apiForm.mockReset().mockImplementation(async () => { s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = true; throw QUEDA; });
      render(pagina());
      await formularioPronto();
      preencher();
      await registrar();
      fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.200.000,00" } });
      s.fora = false;
      await segundo();
      await waitFor(() => expect(alerta()).toBe(`13ª medição registrada${JA_ENTROU} Os dados preenchidos e os arquivos foram mantidos.Abrir a medição`));
      expect(screen.getByRole("alert").className).toContain("k-aviso--alerta");
      fireEvent.click(screen.getByRole("button", { name: "Abrir a medição" }));
      await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/99"));
    });

    // colar no campo de valor troca o que está nele sem o navegador dizer "input"
    it("quem colou outro valor antes de o servidor voltar não perde a correção", async () => {
      const s = servidor();
      apiForm.mockReset().mockImplementation(async () => { s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = true; throw QUEDA; });
      window.history.replaceState(null, "", "/obras/7/medicoes/nova");
      render(pagina());
      await formularioPronto();
      preencher();
      await registrar();
      const campo = screen.getByLabelText("Valor solicitado") as HTMLInputElement;
      fireEvent.click(campo);
      fireEvent.paste(campo, { clipboardData: { getData: () => "1.200.000,00" } });
      s.fora = false;
      await segundo();
      await waitFor(() => expect(alerta()).toContain(JA_ENTROU));
      expect(window.location.pathname).toBe("/obras/7/medicoes/nova");
      expect(campo.value).toBe("1.200.000,00");
    });

    it("a medição que entrou, com o valor e a planilha corrigidos depois: a recusa fala só do envio de agora, e o botão a abre", async () => {
      const s = servidor();
      apiForm.mockReset().mockImplementationOnce(async () => { s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = true; throw QUEDA; })
        .mockRejectedValue(new RecusaDaTela("O arquivo mudou no computador depois de escolhido. Escolha-o de novo."));
      render(pagina());
      await formularioPronto();
      preencher();
      await registrar();
      fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.200.000,00" } });
      s.fora = false;
      await segundo();
      await waitFor(() => expect(alerta()).toContain("13ª medição registrada"));
      const ler = vi.spyOn(File.prototype, "arrayBuffer").mockRejectedValue(new DOMException("could not be read", "NotReadableError"));   // salva por cima
      await registrar();
      await waitFor(() => expect(alerta()).toBe("O registro não foi enviadoO arquivo mudou no computador depois de escolhido. Escolha-o de novo.Abrir a medição"));
      ler.mockRestore();
    });

    it("quem já saiu da página não é levado dela: lê que ficou registrada", async () => {
      const s = servidor();
      let cair!: () => void;
      apiForm.mockReset().mockImplementation(() => new Promise((_ok, erro) => { cair = () => { s.registradas = [{ id: 99, valor: 130000000 }]; s.fora = true; erro(QUEDA); }; }));
      const { rerender } = render(pagina());
      await formularioPronto();
      preencher();
      await registrar();
      rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
      await act(async () => cair());
      const mensagem = () => [".k-toast__titulo", ".k-toast__texto"].map(c => document.querySelector(c)?.textContent);
      expect(mensagem()).toEqual(["Confira se a 13ª medição foi registrada", "045/2025 · Escola Alfa. A resposta do servidor não chegou."]);
      s.fora = false;
      await segundo();
      expect(mensagem()).toEqual(["13ª medição registrada.", "045/2025 · Escola Alfa."]);
      expect(window.location.pathname).toBe("/obras/7/medicoes/nova");
    });
  });

  it("reajuste da mesma competência: o calculado ao lado, o título “e reajuste”, a nota do saldo e a linha do efeito", async () => {
    responder({ reajuste: { competencia: "2026-11", data_base_mes: "2025-03",
      bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: 1, valor_centavos: 2345678, origem: "indice", origem_texto: "calculado pelo índice da data-base", aviso: null }] } });
    await abrir();
    await formularioPronto();
    expect(await screen.findByRole("heading", { name: "Reajuste da mesma competência" })).toBeTruthy();
    // #1078: o calculado nao entra sozinho no campo; fica ao lado, e entra pelo clique
    await waitFor(() => expect(screen.getByText(/Calculado: R\$ 23\.456,78, data-base 03\/2025, calculado pelo índice da data-base\./)).toBeTruthy());
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    expect(texto(document.querySelector(".nm-efeito"))).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Usar o calculado" }));
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("23.456,78");
    expect(screen.queryByRole("button", { name: "Usar o calculado" })).toBeNull();
    expect(texto(screen.getByRole("heading", { level: 1 }))).toMatch(/^13ª medição e reajuste ?· nova, competência novembro de 2026$/);
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Registra também a 13ª medição de reajuste, de R$ 23.456,78.");
    expect(texto(screen.getByRole("region", { name: "Saldo a executar" }))).toContain(
      "O reajuste registrado em conjunto, de R$ 23.456,78, fica fora desta conta: ele não abate o saldo da execução.");
    expect(texto(screen.getByRole("region", { name: "Contrato" }))).toContain("Data-base03/2025");
    preencher();
    await registrar();
    expect([enviado().get("reajuste_valor"), enviado().get("reajuste_data_base")]).toEqual(["23.456,78", "2025-03"]);
  });

  it("reajuste no Tipo Projeto (#951): o campo aparece e, sem data-base no cadastro, a data-base é digitada", async () => {
    responder({ sug: { ...SUG, tipo: "projeto" }, reajuste: { competencia: "2026-11", data_base_mes: null, bases: [], data_base_digitavel: true } });
    await abrir();
    await formularioPronto();
    expect((screen.getByLabelText("Tipo") as HTMLSelectElement).value).toBe("projeto");
    expect(await screen.findByRole("heading", { name: "Reajuste da mesma competência" })).toBeTruthy();
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "321,47" } });
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "02/2025" } });
    await waitFor(() => expect(texto(screen.getByRole("heading", { level: 1 }))).toMatch(/^13ª medição de Projeto e reajuste ?· nova/));
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Registra também a 13ª medição de reajuste, de R$ 321,47.");
    preencher();
    await registrar();
    expect([enviado().get("tipo"), enviado().get("reajuste_valor"), enviado().get("reajuste_data_base")]).toEqual(["projeto", "321,47", "2025-02"]);
  });

  it("#951: a sugestão vai com o Tipo; a data-base pela metade é recusada em vez de sumir", async () => {
    responder({ sug: { ...SUG, tipo: "projeto" }, reajuste: { competencia: "2026-11", data_base_mes: null, bases: [], data_base_digitavel: true } });
    await abrir();
    await formularioPronto();
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("/reajuste/sugestao") && String(u).includes("tipo=projeto"))).toBe(true));
    fireEvent.change(await screen.findByLabelText("Reajuste"), { target: { value: "321,47" } });
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "02/202" } });
    preencher();
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(screen.getByText("Data-base no formato MM/AAAA, ex.: 04/2025")).toBeTruthy();
    expect(document.activeElement?.id).toBe("nm-data-base");
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "02/2025" } });
    await registrar();
    expect(enviado().get("reajuste_data_base")).toBe("2025-02");
    // trocar o nº refaz a sugestao: a data-base pela metade nao fica no campo
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "02/202" } });
    fireEvent.change(screen.getByLabelText("Nº da medição"), { target: { value: "14" } });
    await waitFor(() => expect((screen.getByLabelText("Data-base") as HTMLInputElement).value).toBe(""));
  });

  it("#951: sem data-base no cadastro, o pedido que a prevista do nº já tem fica ao lado, e a data-base dela no campo", async () => {
    responder({ sug: { ...SUG, tipo: "projeto" }, reajuste: { competencia: "2026-11", data_base_mes: null, bases: [], data_base_digitavel: true,
      pedido_da_prevista: { valor_centavos: 32147, data_base_mes: "2025-02" } } });
    await abrir();
    await formularioPronto();
    await waitFor(() => expect((screen.getByLabelText("Data-base") as HTMLInputElement).value).toBe("02/2025"));
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/Pedido já registrado na prevista: R\$ 321,47\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Usar o calculado" }));
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("321,47");
  });

  it("#1078: o reajuste diferente do calculado pede a justificativa, que vai no registro", async () => {
    responder({ reajuste: { competencia: "2026-11", data_base_mes: "2025-03",
      bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: 1, valor_centavos: 2345678, origem: "apostilamento", origem_texto: "apostilado no termo 2", aviso: null }] } });
    await abrir();
    await formularioPronto();
    fireEvent.change(await screen.findByLabelText("Reajuste"), { target: { value: "46.913,56" } });
    expect(screen.getByText("O valor difere do calculado (R$ 23.456,78). Ex.: valor da carta de reajuste enviada ao órgão.")).toBeTruthy();
    preencher();
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(screen.getByText("Escreva por que o reajuste difere do calculado, com 10 caracteres ou mais.")).toBeTruthy();
    expect(document.activeElement?.id).toBe("nm-reajuste-just");
    fireEvent.change(screen.getByLabelText("Justificativa do valor"), { target: { value: "valor da carta de reajuste" } });
    await registrar();
    expect([enviado().get("reajuste_valor"), enviado().get("reajuste_justificativa")]).toEqual(["46.913,56", "valor da carta de reajuste"]);
    // igual ao calculado, nada a justificar
    cleanup(); apiForm.mockClear();
    await abrir();
    await formularioPronto();
    fireEvent.change(await screen.findByLabelText("Reajuste"), { target: { value: "23.456,78" } });
    expect(screen.queryByLabelText("Justificativa do valor")).toBeNull();
    preencher();
    await registrar();
    expect(enviado().has("reajuste_justificativa")).toBe(false);
  });

  const base = (mes: string, valor: number | null) => ({ data_base_mes: mes, aplica_a: mes === "2024-06" ? "itens de serviço" : "itens de material", ciclo: 1,
    valor_centavos: valor, origem: valor === null ? null : "manual", origem_texto: valor === null ? null : "previsto", aviso: null });
  const doReajuste = () => screen.getByLabelText("Reajuste") as HTMLInputElement;
  const daBase = () => document.getElementById("nm-data-base") as HTMLSelectElement;

  it("trocar a data-base tira do campo o calculado da outra; o digitado fica", async () => {
    responder({ reajuste: { ...SEM_REAJUSTE, data_base_mes: "2024-06", bases: [base("2024-06", 3000001), base("2025-01", null)] } });
    await abrir();
    await formularioPronto();
    fireEvent.click(await screen.findByRole("button", { name: "Usar o calculado" }));
    expect(doReajuste().value).toBe("30.000,01");
    fireEvent.change(daBase(), { target: { value: "2025-01" } });
    expect(doReajuste().value).toBe("");
    fireEvent.change(doReajuste(), { target: { value: "1.000,00" } });
    fireEvent.change(daBase(), { target: { value: "2024-06" } });
    expect(doReajuste().value).toBe("1.000,00");
  });

  it("com duas datas-base e nenhuma prevista, a tela não escolhe: o registro pede a escolha, e a confirmação a mostra", async () => {
    responder({ reajuste: { ...SEM_REAJUSTE, data_base_mes: null, bases: [base("2024-06", null), base("2025-01", null)] } });
    await abrir();
    await formularioPronto();
    await screen.findByLabelText("Reajuste");
    expect([daBase().value, daBase().selectedOptions[0].textContent]).toEqual(["", "Escolha…"]);
    preencher("1.300.000,00");
    fireEvent.change(doReajuste(), { target: { value: "12.345,67" } });
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(screen.getByText("Escolha a data-base do reajuste.")).toBeTruthy();
    expect(document.activeElement).toBe(daBase());
    fireEvent.change(daBase(), { target: { value: "2025-01" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(texto(screen.getByRole("dialog"))).toContain("Reajuste, data-base 01/2025 · itens de materialR$ 12.345,67");
    await registrar();
    expect(enviado().get("reajuste_data_base")).toBe("2025-01");
  });

  it("zero no reajuste é o mesmo que vazio: nenhuma medição de reajuste, nem justificativa", async () => {
    responder({ reajuste: { ...SEM_REAJUSTE, data_base_mes: "2024-06", bases: [base("2024-06", 3000001)] } });
    await abrir();
    await formularioPronto();
    await screen.findByLabelText("Reajuste");
    preencher("1.300.000,00");
    fireEvent.change(doReajuste(), { target: { value: "0,00" } });
    expect(screen.getByText("Sem valor, a medição de reajuste não é registrada agora.")).toBeTruthy();
    expect(screen.queryByLabelText("Justificativa do valor")).toBeNull();
    expect(texto(screen.getByRole("heading", { level: 1 }))).not.toContain("reajuste");
    await registrar();
    expect([...enviado().keys()].filter(k => k.startsWith("reajuste"))).toEqual([]);
  });

  it("sem reajuste no contrato, nem a execução nem o projeto mostram o campo", async () => {
    for (const tipo of ["execucao", "projeto"]) {
      responder({ sug: { ...SUG, tipo } });
      await abrir();
      await formularioPronto();
      await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("/reajuste/sugestao"))).toBe(true));
      expect(screen.queryByRole("heading", { name: "Reajuste da mesma competência" })).toBeNull();
      cleanup(); api.mockReset();
    }
  });

  it("os avisos do servidor: obra suspensa, prevista em outra competência, nº que já existe e o período", async () => {
    responder({ avisos: { ...AVISOS, obra: { situacao: "suspenso", desde: "2026-10-15" },
      prevista_de_outra_competencia: { medicao_id: 60, numero: 13, competencia: "2026-09" },
      numero_existente: { medicao_id: 61, estado: "planilha", rotulo: "13ª medição" },
      avisos: ["O período começa antes do fim da 12ª medição", "O período passa de um mês"] } });
    await abrir();
    await formularioPronto();
    await screen.findByText("Obra suspensa desde 15/10/2026");
    expect(screen.getByText("O registro continua liberado.")).toBeTruthy();
    expect(screen.getByText("A 13ª medição, prevista no cronograma para setembro de 2026, ainda não foi registrada.")).toBeTruthy();
    expect(screen.getByText("Este registro a utiliza com a competência novembro de 2026. Para registrá-la em setembro de 2026, altere a competência.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Abrir a 13ª medição/ }).getAttribute("href")).toBe("/obras/7/medicoes/61");
    expect(screen.getByText(/A 13ª medição já existe\./)).toBeTruthy();
    const periodo = document.getElementById("nm-r-periodo")!.closest(".k-campo")!;
    expect([...periodo.querySelectorAll(".k-campo__mensagem")].map(texto)).toEqual([
      "O período começa antes do fim da 12ª medição.", "O período passa de um mês. Não impede o registro."]);
  });

  it("Cancelar sem nada preenchido sai direto; com o valor digitado, a janela de descartar cita o que se perde", async () => {
    responder();
    await abrir();
    await formularioPronto();
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.300.000,00" } });
    // o menu, o Voltar e o recarregar passam pela mesma guarda
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    ir({ tela: "siga" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/obras/7/medicoes/nova");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    const janela = await screen.findByRole("dialog");
    expect(texto(within(janela).getByRole("heading"))).toBe("Descartar a nova medição?");
    expect(texto(janela)).toContain("O valor digitado (R$ 1.300.000,00) não será guardado.");
    fireEvent.click(within(janela).getByRole("button", { name: "Continuar preenchendo" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.pathname).toBe("/obras/7/medicoes/nova");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Descartar" }));
    expect(window.location.pathname).toBe("/obras/7/medicoes");
    expect(confirmar).toHaveBeenCalledTimes(1);          // o Descartar ja' foi a resposta
    confirmar.mockRestore();
    cleanup();

    window.history.replaceState(null, "", "/obras/7/medicoes/nova");
    await abrir();
    await formularioPronto();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.pathname).toBe("/obras/7/medicoes");
  });

  it("trocar a competência mantém o período sugerido: continua do fim da anterior quando cabe, senão do dia 1", async () => {
    const quebrada = { ...ANTERIOR, periodo_fim: "2026-11-15" };
    responder({ sug: { ...SUG, periodo_inicio: "2026-11-16", anterior: quebrada }, avisos: { ...AVISOS, anterior: quebrada } });
    await abrir();
    await formularioPronto();
    const inicio = () => (document.getElementById("nm-inicio") as HTMLInputElement).value;
    const fim = () => (document.getElementById("nm-fim") as HTMLInputElement).value;
    expect([inicio(), fim()]).toEqual(["2026-11-16", "2026-11-30"]);
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "12/2026" } });
    expect([inicio(), fim()]).toEqual(["2026-11-16", "2026-12-31"]);      // o dia seguinte cai no mes anterior: continua
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "02/2027" } });
    expect([inicio(), fim()]).toEqual(["2027-02-01", "2027-02-28"]);      // longe da anterior: do dia 1
  });

  it("#995: trocar a competência com o mesmo nº troca o acumulado pelo da competência nova; sem a leitura, nada da antiga", async () => {
    responder();
    const padrao = api.getMockImplementation()!;
    api.mockImplementation(async (url: string) => {
      const competencia = new URLSearchParams(url.split("?")[1]).get("competencia");
      if (url.includes("/planilhas/avisos") && competencia === "2026-12")      // o projeto de 11/2026 passa a contar
        return { ...AVISOS, acumulado_anterior_centavos: 1500000001, saldo_centavos: 899999999 };
      if (url.includes("/planilhas/avisos") && competencia === "2027-01") throw new Error("fora do ar");
      return padrao(url);
    });
    await abrir();
    await formularioPronto();
    const saldo = screen.getByRole("region", { name: "Saldo a executar" });
    await waitFor(() => expect(texto(saldo)).toContain("R$ 14.862.304,18"));
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "12/2026" } });
    expect(texto(saldo)).not.toContain("R$ 14.862.304,18");           // a sugestao e' de 11/2026: nao vale mais
    await waitFor(() => expect(texto(saldo)).toContain("R$ 15.000.000,01"));
    expect(texto(saldo)).toContain("R$ 8.999.999,99");
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "01/2027" } });
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("competencia=2027-01"))).toBe(true));
    await waitFor(() => expect(texto(saldo)).not.toContain("R$ 15.000.000,01"));
    expect(texto(saldo)).not.toContain("R$ 14.862.304,18");
  });

  it("prazo de execução vencido: o selo “Venceu há N dias”; primeira medição da obra", async () => {
    responder({ cab: { ...CAB, execucao_fim: "2026-11-01", dias_execucao: -33 }, sug: { ...SUG, numero: 1, numero_orgao: null, anterior: null, acumulado_anterior_centavos: 0 },
      avisos: { ...AVISOS, anterior: null, acumulado_anterior_centavos: 0 } });
    await abrir();
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("1"));
    const contrato = screen.getByRole("region", { name: "Contrato" });
    expect(texto(contrato)).toContain("Primeira medição desta obra");
    expect(texto(contrato)).toContain("até 01/11/2026 Venceu há 33 dias");
  });

  it("sem a leitura da anterior, o Contrato mostra um traço, e não “Primeira medição desta obra”", async () => {
    const contrato = () => texto(screen.getByRole("region", { name: "Contrato" }));
    responder();
    const semLer = (rota: string) => { const ok = api.getMockImplementation()!;
      api.mockImplementation(async (url: string) => { if (url.includes(rota)) throw new Error("fora do ar"); return ok(url); }); };
    await abrir();
    await formularioPronto();
    semLer("/planilhas/avisos");
    fireEvent.change(screen.getByLabelText("Nº da medição"), { target: { value: "15" } });
    expect(contrato()).toContain("Medição anterior—");
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("numero=15"))).toBe(true));
    await act(async () => {});
    expect(contrato()).toContain("Medição anterior—");
    // o espelho direto e o lancamento manual, sem a sugestao
    for (const [porta, regra, titulo] of [["espelho", "ativa", "Emitir espelho direto"], ["", null, "Lançamento manual"]] as const) {
      cleanup();
      responder({ regra });
      semLer("/planilhas/sugestao");
      await abrir({ busca: { porta } });
      await screen.findByRole("heading", { name: titulo });
      await waitFor(() => expect(contrato()).toContain("Medição anterior—"));
    }
  });

  it("a leitura que falha ao trocar o Tipo diz o que houve e tenta de novo, com o preenchido no lugar", async () => {
    responder();
    await abrir();
    await formularioPronto();
    preencher("1.300.000,01");
    const ok = api.getMockImplementation()!;
    api.mockImplementation(async (url: string) => { if (url.includes("/planilhas/sugestao")) throw new ApiErro(500, "fora do ar"); return ok(url); });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "projeto" } });
    const falha = (await screen.findByText("Não foi possível ler o nº e a competência da série de Projeto")).closest("[role=alert]")! as HTMLElement;
    expect(screen.queryByText("Lendo a sugestão…")).toBeNull();
    api.mockImplementation(async (url: string) => (url.includes("/planilhas/sugestao") ? { ...SUG, tipo: "projeto", numero: 2, numero_orgao: null, anterior: null } : ok(url)));
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("2"));
    expect(screen.queryByText(/Não foi possível ler o nº/)).toBeNull();
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.300.000,01");
    expect(screen.getByText("planilha.pdf")).toBeTruthy();
  });

  it("a confirmação abre com o cursor em Voltar, e o Enter segurado nem registra nem a fecha", async () => {
    responder();
    await abrir();
    await formularioPronto();
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const voltar = within(screen.getByRole("dialog")).getByRole("button", { name: "Voltar" });
    expect(document.activeElement).toBe(voltar);
    expect(fireEvent.keyDown(voltar, { key: "Enter", repeat: true })).toBe(false);      // o navegador nao clica
    expect(fireEvent.keyDown(voltar, { key: "Enter" })).toBe(true);
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("obra em consórcio: a dica da participação abre para dentro da página, pelo fim do selo no canto direito", async () => {
    responder({ cab: { ...CAB, percentual_lotufo_bp: 5000 } });
    await abrir();
    await formularioPronto();
    const dica = screen.getByText("Participação da Lotufo no consórcio: 50%").closest(".k-dica")!;
    expect([dica.classList.contains("k-dica--fim"), dica.classList.contains("k-dica--inicio")]).toEqual([true, false]);
  });

  it("diretoria: acesso restrito, sem formulário", async () => {
    responder();
    const { container } = await abrir({ perfil: "diretoria" });
    expect(await screen.findByText("Acesso restrito: somente a Engenharia e a Administração registram medições.")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("link", { name: "Abrir a obra 045/2025" }).getAttribute("href")).toBe("/obras/7/medicoes"));
    expect(container.querySelector("form")).toBeNull();
  });

  it("obra sem fluxo de medição: o vazio com o link para a obra", async () => {
    responder({ cab: { ...CAB, sem_fluxo_medicao: true } });
    const { container } = await abrir();
    expect(await screen.findByText("Esta obra não tem fluxo de medição.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir a obra 045/2025" })).toBeTruthy();
    expect(container.querySelector("form")).toBeNull();
  });

  it("falha ao carregar: “Tentar novamente” busca de novo", async () => {
    responder();
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string) => { if (url.endsWith("/cabecalho")) throw new ApiErro(500, "Falha no servidor"); return normal(url); });
    await abrir();
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta)).toContain("Não foi possível abrir a nova medição: Falha no servidor");
    responder();
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    await formularioPronto();
  });
});

describe("Quem sai enquanto a Nova medição grava", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/obras/7/medicoes/nova"); });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); window.history.replaceState(null, "", "/"); });

  /** Clica em Confirmar com o servidor demorando e troca de tela; devolve a resposta na mao. */
  async function sair() {
    let responderAgora!: { ok: (r: object) => void; nao: (e: Error) => void };
    responder();
    apiForm.mockImplementation(() => new Promise((ok, nao) => { responderAgora = { ok, nao }; }));
    const pagina = (fora: boolean) => <ProvedorMensagens>{fora ? <p>outra tela</p>
      : <MedicaoNova contratoId={7} usuario={usuario} origem={null} busca={{ porta: "protocolar" }} />}</ProvedorMensagens>;
    const { rerender } = render(pagina(false));
    await formularioPronto();
    preencher();
    await registrar();
    expect(apiForm).toHaveBeenCalledTimes(1);
    window.history.pushState(null, "", "/obras/7/medicoes/55");
    rerender(pagina(true));
    return responderAgora;
  }

  it("continua onde está e recebe a mensagem com o caminho para a medição", async () => {
    const r = await sair();
    await act(async () => { r.ok({ medicao_id: 99, versao: 1, estado: "planilha", avisos: [] }); });
    expect(window.location.pathname).toBe("/obras/7/medicoes/55");
    expect(texto(screen.getByText("13ª medição registrada.").closest(".k-toast"))).toContain("045/2025 · Escola Alfa");
    fireEvent.click(screen.getByRole("button", { name: "Abrir a medição" }));
    expect(window.location.pathname).toBe("/obras/7/medicoes/99");
  });

  it("a recusa também chega a quem saiu", async () => {
    const r = await sair();
    await act(async () => { r.nao(new ApiErro(422, "A medição 13 já existe")); });
    expect(window.location.pathname).toBe("/obras/7/medicoes/55");
    expect(texto(screen.getByText("A 13ª medição não foi registrada").closest(".k-toast"))).toContain("045/2025 · Escola Alfa. A medição 13 já existe");
  });
});

describe("Nova medição: lançamento manual, na obra sem a planilha e carta", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/obras/7/medicoes/nova"); });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("cria a medição prevista pelo POST JSON e abre a página dela", async () => {
    responder({ regra: null });
    await abrir();
    expect(await screen.findByRole("heading", { name: "Lançamento manual" })).toBeTruthy();
    expect(screen.getByText("Esta obra não gera a medição pela planilha e carta. A medição é criada como prevista e recebe as notas e o protocolo na página dela.")).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    expect(screen.queryByRole("region", { name: "Saldo a executar" })).toBeNull();
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Cria a 13ª medição como prevista; as notas e o protocolo entram na página dela.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const post = api.mock.calls.find(([u, o]) => u === "/api/contratos/7/medicoes" && o?.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({ numero: 13, tipo: "execucao", competencia: "2026-11" });
    expect(window.location.pathname).toBe("/obras/7/medicoes/77");
  });

  it("reajuste com duas datas-base e nenhuma prevista: a pessoa escolhe a data-base", async () => {
    const base = (mes: string) => ({ data_base_mes: mes, aplica_a: null, ciclo: 1, valor_centavos: null, origem: null, origem_texto: null, aviso: null });
    responder({ regra: null, reajuste: { competencia: "2026-11", data_base_mes: null, bases: [base("2024-06"), base("2025-01")] } });
    await abrir();
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "reajuste" } });
    expect((await screen.findByLabelText("Data-base") as HTMLSelectElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "1.234,56" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(screen.getByText("Escolha a data-base do reajuste.")).toBeTruthy();
    expect(api.mock.calls.some(([, o]) => o?.method === "POST")).toBe(false);
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "2025-01" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(JSON.parse(api.mock.calls.find(([, o]) => o?.method === "POST")![1].body)).toMatchObject({ valor: "1.234,56", data_base_mes: "2025-01" });
  });

  it("reajuste: o previsto só entra no campo que a pessoa não digitou, também ao escolher a data-base", async () => {
    const base = (mes: string, valor: number) => ({ data_base_mes: mes, aplica_a: null, ciclo: 1, valor_centavos: valor, origem: null, origem_texto: "previsto", aviso: null });
    const previsto = { competencia: "2026-11", data_base_mes: "2024-06", bases: [base("2024-06", 2345678), base("2025-01", 100000)] };
    responder({ regra: null });
    const ok = api.getMockImplementation()!;
    let chegar: (v: unknown) => void = () => {};
    api.mockImplementation((url: string, o?: unknown) => (url.includes("/reajuste/sugestao") ? new Promise(r => { chegar = r; }) : ok(url, o)));
    await abrir();
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "reajuste" } });
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("/reajuste/sugestao"))).toBe(true));
    const valor = screen.getByLabelText("Valor") as HTMLInputElement;
    fireEvent.change(valor, { target: { value: "10,00" } });
    await act(async () => { chegar(previsto); });
    expect(valor.value).toBe("10,00");
    expect(texto(document.getElementById("nm-reajuste")!.closest(".k-campo"))).toContain("Calculado: R$ 23.456,78");
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "2025-01" } });
    expect(valor.value).toBe("10,00");
    fireEvent.change(valor, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "2024-06" } });
    expect(valor.value).toBe("23.456,78");
    fireEvent.change(screen.getByLabelText("Data-base"), { target: { value: "2025-01" } });
    expect(valor.value).toBe("1.000,00");
  });

  it("reajuste: o que se digita antes de o nº chegar fica inteiro; mudado o nº depois, o valor da outra medição sai", async () => {
    const previsto = { competencia: "2026-11", data_base_mes: "2024-06",
      bases: [{ data_base_mes: "2024-06", aplica_a: null, ciclo: 1, valor_centavos: 2345678, origem: null, origem_texto: "previsto", aviso: null }] };
    responder({ regra: null, reajuste: previsto });
    const ok = api.getMockImplementation()!;
    let chegar: (() => void) | null = null, segurar = false;
    api.mockImplementation((url: string, o?: unknown) => (segurar && url.includes("/planilhas/sugestao")
      ? new Promise(r => { chegar = () => r(ok(url, o)); }) : ok(url, o)));
    await abrir();
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    segurar = true;
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "reajuste" } });
    await waitFor(() => expect(chegar).toBeTruthy());
    const valor = screen.getByLabelText("Valor") as HTMLInputElement;
    const teclar = (t: string) => { for (const d of t) fireEvent.input(valor, { target: { value: valor.value + d }, inputType: "insertText", data: d }); };
    teclar("1234");
    await act(async () => { chegar!(); });           // o nº chega no meio da digitacao
    teclar("567");
    expect(valor.value).toBe("12.345,67");
    await waitFor(() => expect(texto(valor.closest(".k-campo"))).toContain("Calculado: R$ 23.456,78"));
    expect(valor.value).toBe("12.345,67");
    fireEvent.change(screen.getByLabelText("Nº"), { target: { value: "14" } });
    expect(valor.value).toBe("");
    await waitFor(() => expect(valor.value).toBe("23.456,78"));
    fireEvent.change(screen.getByLabelText("Nº"), { target: { value: "15" } });      // o previsto da outra sai na hora
    expect(valor.value).toBe("");
  });

  it("a resposta que se perde: a medição que entrou abre; a que não entrou fica por registrar, sem dizer que o servidor recusou", async () => {
    for (const entrou of [true, false]) {
      window.history.replaceState(null, "", "/obras/7/medicoes/nova");
      responder({ regra: null });
      const normal = api.getMockImplementation()!;
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (!url.endsWith("/contratos/7/medicoes")) return normal(url, op);
        if (op?.method === "POST") throw new ApiErro(0, "Sem conexão com o servidor.");
        return entrou ? [{ id: 78, numero: 13, tipo: "execucao", competencia: "2026-11" }] : [{ id: 60, numero: 12, tipo: "execucao", competencia: "2026-10" }];
      });
      await abrir();
      await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
      if (entrou) await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/78"));
      else expect(texto(await screen.findByRole("alert"))).toBe("A 13ª medição não foi registradaSem conexão com o servidor. Os dados preenchidos foram mantidos.");
      cleanup();
    }
  });

  it("reajuste: data-base e valor, que aceita negativo", async () => {
    responder({ regra: null, reajuste: { competencia: "2026-11", data_base_mes: "2025-03",
      bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: 1, valor_centavos: null, origem: null, origem_texto: null, aviso: null }] } });
    await abrir();
    await waitFor(() => expect((screen.getByLabelText("Nº") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "reajuste" } });
    expect(screen.getByText("Aceita valor negativo, quando o índice cai.")).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("Data-base") as HTMLSelectElement).value).toBe("2025-03"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(screen.getByText("Informe o valor do reajuste.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "-1.234,56" } });
    expect(texto(document.querySelector(".nm-efeito"))).toBe("Cria a 13ª medição de reajuste como prevista; as notas e o protocolo entram na página dela.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const post = api.mock.calls.find(([u, o]) => u === "/api/contratos/7/medicoes" && o?.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({ numero: 13, tipo: "reajuste", competencia: "2026-11", valor: "-1.234,56", data_base_mes: "2025-03" });
  });
});

// #952: a planilha anexada preenche o valor e o reajuste que a pessoa nao digitou, e diz de onde leu ou por que nao leu
describe("Leitura da planilha na Nova medição (#952)", () => {
  const xlsx = (nome = "13a Medição - Escola Alfa.xlsx") => new File(["PK"], nome, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const LIDO = { valor_centavos: 123456789, arquivo: "13a Medição - Escola Alfa.xlsx", origem: "Resumo!E10", confirmou: "Contr.Financ.!H6", motivo: null, avisos: [] };
  const REAJ = { valor_centavos: 2500001, arquivo: "13a Medição - Escola Alfa.xlsx", origem: "Reajuste!J20", confirmou: "Contr.Financ.!J6", motivo: null, avisos: [] };
  const VAZIO = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "só a aba Resumo diz o valor (Resumo!E10 = R$ 1.234.567,89); falta outra aba para conferir", avisos: [] };
  const COM_BASE = { competencia: "2026-11", data_base_mes: "2025-03",
    bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: 1, valor_centavos: 2345678, origem: "indice", origem_texto: "calculado pelo índice da data-base", aviso: null }] };
  const leituraChamada = () => apiForm.mock.calls.find(([u]) => String(u).endsWith("/planilhas/leitura"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  function comLeitura(medicao: object, reajuste: object = VAZIO) {
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/planilhas/leitura")) return { medicao, reajuste };
      return { medicao_id: 99, versao: 1, estado: "planilha", avisos: [] };
    });
  }
  const anexar = (f: File) => fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [f] } });

  it("preenche o valor e o reajuste vazios e diz de onde leu", async () => {
    responder({ reajuste: COM_BASE });
    comLeitura(LIDO, REAJ);
    await abrir();
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    anexar(xlsx());
    await waitFor(() => expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.234.567,89"));
    const fd = leituraChamada()![1] as FormData;
    expect(fd.get("numero")).toBe("13");
    expect(screen.getByText("Lido de Resumo!E10, conferido com Contr.Financ.!H6 (13a Medição - Escola Alfa.xlsx).")).toBeTruthy();
    // o campo vazio recebe o reajuste lido da planilha (o documento)
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("25.000,01");
    expect(screen.getByText("Lido de Reajuste!J20, conferido com Contr.Financ.!J6 (13a Medição - Escola Alfa.xlsx).")).toBeTruthy();
  });

  it("o valor digitado vale sobre o lido, e a planilha que diz outro só avisa", async () => {
    responder();
    comLeitura(LIDO);
    await abrir();
    await formularioPronto();
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.000,00" } });
    anexar(xlsx());
    await waitFor(() => expect(screen.getByText("A planilha diz R$ 1.234.567,89, lido de Resumo!E10, conferido com Contr.Financ.!H6.", { exact: false })).toBeTruthy());
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.000,00");
    expect((leituraChamada()![1] as FormData).get("medicao_valor")).toBe("1.000,00");
  });

  it("planilha não lida: o campo fica vazio e o motivo aparece", async () => {
    responder();
    comLeitura(VAZIO);
    await abrir();
    await formularioPronto();
    anexar(xlsx());
    await waitFor(() => expect(screen.getByText(`Planilha não lida: ${VAZIO.motivo}.`)).toBeTruthy());
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("");
  });

  it("planilha não lida pelo mesmo motivo nos dois valores avisa uma vez, no valor da medição (#1019)", async () => {
    responder({ reajuste: COM_BASE });
    const GRANDE = { ...VAZIO, motivo: "obra.xlsx tem mais de 40 MB e não foi lido; digite o valor conferindo na aba de resumo da planilha" };
    comLeitura(GRANDE, GRANDE);
    await abrir();
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    anexar(xlsx());
    await waitFor(() => expect(screen.getAllByText(`Planilha não lida: ${GRANDE.motivo}.`)).toHaveLength(1));
    expect(document.getElementById("nm-valor")?.closest(".k-campo")?.textContent).toContain("Planilha não lida");
    // o reajuste fica vazio, com o calculado ao lado
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/Calculado: R\$ 23\.456,78, data-base 03\/2025, calculado pelo índice da data-base\./)).toBeTruthy();
  });

  it("PDF não é lido", async () => {
    responder();
    comLeitura(LIDO);
    await abrir();
    await formularioPronto();
    anexar(pdf("planilha.pdf"));
    await new Promise(r => setTimeout(r, 400));
    expect(leituraChamada()).toBeUndefined();
  });

  it("trocar o nº lê de novo", async () => {
    responder();
    comLeitura(LIDO);
    await abrir();
    await formularioPronto();
    anexar(xlsx());
    await waitFor(() => expect(leituraChamada()).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Nº da medição"), { target: { value: "14" } });
    await waitFor(() => expect(apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura")).length).toBe(2));
    expect((apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura"))[1][1] as FormData).get("numero")).toBe("14");
  });
});

describe("Leitura da planilha: uma por vez", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("trocar o nº durante a leitura espera a que está em curso e lê uma vez só, com o último nº", async () => {
    const soltar: (() => void)[] = [];
    const VAZIO = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "sem aba de resumo", avisos: [] };
    responder();
    apiForm.mockImplementation((url: string) => (url.endsWith("/planilhas/leitura")
      ? new Promise(ok => { soltar.push(() => ok({ medicao: VAZIO, reajuste: VAZIO })); }) : Promise.resolve({})));
    await abrir();
    await formularioPronto();
    const leituras = () => apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura"));
    fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [new File(["PK"], "p.xlsx")] } });
    await waitFor(() => expect(leituras().length).toBe(1));
    for (const n of ["14", "15", "16"]) {
      fireEvent.change(screen.getByLabelText("Nº da medição"), { target: { value: n } });
      await new Promise(ok => setTimeout(ok, 400));               // a pausa depois de digitar
    }
    expect(leituras().length).toBe(1);
    soltar[0]();
    await waitFor(() => expect(leituras().length).toBe(2));
    expect((leituras()[1][1] as FormData).get("numero")).toBe("16");
  });

  it("o nº no órgão, sugerido ou digitado, e a competência vão junto: a planilha com ele no nome também se lê, e a de outra medição não", async () => {
    const VAZIO = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "sem aba de resumo", avisos: [] };
    responder({ sug: { ...SUG, numero_orgao: SUG.numero + 4 } });
    apiForm.mockImplementation(async () => ({ medicao: VAZIO, reajuste: VAZIO }));
    await abrir();
    await formularioPronto();
    const mandou = () => apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura")).map(([, fd]) => ["numero_orgao", "competencia"].map(k => (fd as FormData).get(k)));
    fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [new File(["PK"], "p.xlsx")] } });
    await waitFor(() => expect(mandou()).toEqual([[String(SUG.numero + 4), "2026-11"]]));
    fireEvent.change(screen.getByLabelText("Nº no órgão"), { target: { value: "20" } });
    await waitFor(() => expect(mandou()[1]).toEqual(["20", "2026-11"]));
    // sem outro nº no órgão, nada vai
    fireEvent.change(screen.getByLabelText("Nº no órgão"), { target: { value: "" } });
    await waitFor(() => expect(mandou()[2]).toEqual([null, null]));
  });
});

describe("Leitura da planilha: trocar ou tirar o arquivo (#952, segunda revisão)", () => {
  const xlsx = (nome: string) => new File(["PK"], nome, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const lido = (v: number | null) => ({ valor_centavos: v, arquivo: v === null ? null : "a.xlsx", origem: v === null ? null : "Resumo!E10",
    confirmou: v === null ? null : "Contr.Financ.!H6", motivo: v === null ? "falta outra aba para conferir" : null, avisos: [] });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const anexar = (f: File) => fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [f] } });
  const valor = () => (screen.getByLabelText("Valor solicitado") as HTMLInputElement).value;

  it("a leitura nova vazia tira do campo o valor que o leitor tinha posto", async () => {
    responder();
    let resposta = lido(10000000);
    apiForm.mockImplementation(async () => ({ medicao: resposta, reajuste: lido(null) }));
    await abrir();
    await formularioPronto();
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect(valor()).toBe("100.000,00"));
    resposta = lido(null);
    fireEvent.click(screen.getByRole("button", { name: "Trocar: Planilha (.xlsx ou PDF)" }));
    fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [xlsx("v2.xlsx")] } });
    await waitFor(() => expect(valor()).toBe(""));
    expect(await screen.findByText("Planilha não lida: falta outra aba para conferir.")).toBeTruthy();
    expect(valor()).toBe("");
  });

  it("remover a planilha tira o valor lido, mas não o digitado", async () => {
    responder();
    apiForm.mockImplementation(async () => ({ medicao: lido(10000000), reajuste: lido(null) }));
    await abrir();
    await formularioPronto();
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect(valor()).toBe("100.000,00"));
    fireEvent.click(screen.getByRole("button", { name: "Remover: Planilha (.xlsx ou PDF)" }));
    await waitFor(() => expect(valor()).toBe(""));
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "5.000,00" } });
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect(apiForm.mock.calls.length).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Remover: Planilha (.xlsx ou PDF)" }));
    expect(valor()).toBe("5.000,00");
  });
});

describe("O campo que veio do arquivo acompanha o arquivo, até a pessoa digitar por cima", () => {
  const xlsx = (nome: string) => new File(["PK"], nome, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const lido = (v: number, arquivo: string) => ({ valor_centavos: v, arquivo, origem: "Resumo!E10", confirmou: "Contr.Financ.!H6", motivo: null, avisos: [] });
  const COM_BASE = { competencia: "2026-11", data_base_mes: "2025-03",
    bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: null, valor_centavos: null, origem: null, origem_texto: null, aviso: null }] };
  const anexar = (f: File) => fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [f] } });
  const campo = (rotulo: string) => screen.getByLabelText(rotulo) as HTMLInputElement;
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("trocada a planilha, o valor e o reajuste da antiga saem na hora; o registro não leva o que não vale mais", async () => {
    responder({ reajuste: COM_BASE });
    let chegar!: (r: object) => void;
    apiForm.mockImplementationOnce(async () => ({ medicao: lido(50000001, "v1.xlsx"), reajuste: lido(1234567, "v1.xlsx") }))
      .mockImplementationOnce(() => new Promise(ok => { chegar = ok; }));
    await abrir();
    await formularioPronto();
    await screen.findByLabelText("Reajuste");
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect([campo("Valor solicitado").value, campo("Reajuste").value]).toEqual(["500.000,01", "12.345,67"]));
    anexar(xlsx("v2.xlsx"));
    expect([campo("Valor solicitado").value, campo("Reajuste").value]).toEqual(["", ""]);
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(2));
    await registrar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("A planilha ainda está sendo lida: espere o valor ou digite.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(2);
    await act(async () => { chegar({ medicao: lido(48734567, "v2.xlsx"), reajuste: lido(1111111, "v2.xlsx") }); });
    expect([campo("Valor solicitado").value, campo("Reajuste").value]).toEqual(["487.345,67", "11.111,11"]);
    expect(screen.queryByText(/ainda está sendo lida/)).toBeNull();
  });

  it("o digitado por cima fica, com a planilha trocada", async () => {
    responder();
    apiForm.mockImplementation(async () => ({ medicao: lido(50000001, "v1.xlsx"), reajuste: { ...lido(0, ""), valor_centavos: null, motivo: "sem aba" } }));
    await abrir();
    await formularioPronto();
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect(campo("Valor solicitado").value).toBe("500.000,01"));
    fireEvent.change(campo("Valor solicitado"), { target: { value: "490.000,00" } });
    anexar(xlsx("v2.xlsx"));
    expect(campo("Valor solicitado").value).toBe("490.000,00");
  });

  const colar = (rotulo: string, t: string) => fireEvent.paste(campo(rotulo), { clipboardData: { getData: () => t } });

  it("com o valor ou o reajuste colado recusado, o registro não sai e o foco vai ao campo; a planilha lida libera", async () => {
    responder({ reajuste: COM_BASE });
    apiForm.mockImplementation(async () => ({ medicao: lido(50000001, "v1.xlsx"), reajuste: { ...lido(0, ""), valor_centavos: null, motivo: "sem aba" } }));
    await abrir();
    await formularioPronto();
    await screen.findByLabelText("Reajuste");
    preencher("100.000,00");
    colar("Valor solicitado", "250000.00");
    await registrar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(campo("Valor solicitado"));
    fireEvent.change(campo("Valor solicitado"), { target: { value: "250.000,00" } });
    colar("Reajuste", "5000.00");
    await registrar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(campo("Reajuste"));
    // o campo vazio com a recusa: o valor que chega da planilha tira o aviso
    fireEvent.change(campo("Valor solicitado"), { target: { value: "" } });
    colar("Valor solicitado", "250000.00");
    anexar(xlsx("v1.xlsx"));
    await waitFor(() => expect(campo("Valor solicitado").value).toBe("500.000,01"));
    expect(campo("Valor solicitado").validity.customError).toBe(false);
  });

  it("a troca por um arquivo recusado diz qual continua anexado", async () => {
    responder();
    await abrir();
    await formularioPronto();
    const linha = () => document.getElementById("nm-planilha")!.closest("tr")!;
    anexar(pdf("v1.pdf"));
    anexar(new File(["PK"], "v2.xlsm"));
    expect(within(linha()).getByText("Formato não aceito: .xlsm. Use .xlsx ou PDF.")).toBeTruthy();
    expect(within(linha()).getByText("Continua anexado: v1.pdf")).toBeTruthy();
    anexar(pdf("v3.pdf"));
    expect(texto(linha())).not.toContain("Continua anexado");
  });

  const eml = (dia: string, nome = `${dia}.eml`) => new File([`From: obra@exemplo.com.br\r\nDate: ${dia} Dec 2026 10:15:00 -0400\r\n\r\nSegue.`], nome, { type: "message/rfc822" });
  const anexarEml = async (f: File) => { await act(async () => { fireEvent.change(document.getElementById("nm-eml")!, { target: { files: [f] } }); }); };
  async function externoPorEmail() {
    responder();
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    fireEvent.change(screen.getByLabelText("Meio"), { target: { value: "E-mail" } });
  }

  it("trocado ou removido o e-mail, a data que veio dele vai junto; a digitada fica", async () => {
    await externoPorEmail();
    await anexarEml(eml("03"));
    await waitFor(() => expect(campo("Data do envio").value).toBe("2026-12-03"));
    await anexarEml(eml("01"));
    await waitFor(() => expect(campo("Data do envio").value).toBe("2026-12-01"));
    await anexarEml(new File(["sem cabecalho"], "x.eml", { type: "message/rfc822" }));
    await waitFor(() => expect(campo("Data do envio").value).toBe(""));
    await anexarEml(eml("03"));
    await waitFor(() => expect(campo("Data do envio").value).toBe("2026-12-03"));
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(campo("Data do envio").value).toBe("");
    fireEvent.change(campo("Data do envio"), { target: { value: "2026-12-02" } });
    await anexarEml(eml("01"));
    expect(campo("Data do envio").value).toBe("2026-12-02");
    expect(screen.queryByText(/Lida do e-mail anexado/)).toBeNull();
  });
});

describe("Leitura da planilha que falha (#952)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  it("a falha da leitura tira o valor lido antes e diz que não leu", async () => {
    responder();
    let falhar = false;
    apiForm.mockImplementation(async () => {
      if (falhar) throw new Error("rede");
      return { medicao: { valor_centavos: 10000000, arquivo: "a.xlsx", origem: "Resumo!E10", confirmou: "Contr.Financ.!H6", motivo: null, avisos: [] },
        reajuste: { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "sem aba de reajuste", avisos: [] } };
    });
    await abrir();
    await formularioPronto();
    const xlsx = (n: string) => new File(["PK"], n, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [xlsx("v1.xlsx")] } });
    await waitFor(() => expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("100.000,00"));
    falhar = true;
    fireEvent.change(document.getElementById("nm-planilha")!, { target: { files: [xlsx("v2.xlsx")] } });
    await waitFor(() => expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe(""));
    expect(await screen.findByText("Planilha não lida: a leitura falhou no servidor.")).toBeTruthy();
  });
});

// #952 (decisoes do dono em 05/12/2026): a escolha da porta, os documentos complementares na abertura, o arrasto e o
// espelho direto
describe("Nova medição: portas e documentos na abertura (#952)", () => {
  const DOCS = [
    { tipo: "cronograma", rotulo: "Cronograma físico-financeiro", exigida: false, no_oficio: false },
    { tipo: "fotos", rotulo: "Registro fotográfico", exigida: true, no_oficio: false },
    { tipo: "memoria", rotulo: "Memória de cálculo", exigida: true, no_oficio: true },
  ];
  const usuarioAdmin = { ...usuario, perfil: "admin" } as Usuario;
  const comArquivos = (types: string[] = ["Files"], files: File[] = []) => ({ dataTransfer: { types, files, dropEffect: "" } });
  beforeEach(() => { window.history.replaceState(null, "", "/obras/7/medicoes/nova"); apiForm.mockResolvedValue({ medicao_id: 99, versao: 1, estado: "planilha", avisos: [] }); });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); window.history.replaceState(null, "", "/"); });

  it("obra com o passo Planilha e carta: as três portas; a escolhida vai no endereço e “Trocar” volta, sem perder o preenchido", async () => {
    responder();
    const { rerender } = render(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{}} />);
    const escolha = await screen.findByRole("region", { name: "Como esta medição começa?" });
    expect(within(escolha).getAllByRole("button").map(b => texto(b.querySelector(".nm-porta__titulo")))).toEqual(
      ["Protocolar medição", "Registrar envio externo", "Emitir espelho direto"]);
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Nova medição");
    fireEvent.click(within(escolha).getByRole("button", { name: /Protocolar medição/ }));
    expect(window.location.search).toBe("?porta=protocolar");

    rerender(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{ porta: "protocolar" }} />);
    await formularioPronto();
    expect(screen.queryByRole("region", { name: "Como esta medição começa?" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.300.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    expect(window.location.search).toBe("");

    rerender(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{}} />);
    expect(screen.getByRole("region", { name: "Como esta medição começa?" })).toBeTruthy();
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Nova medição");
    rerender(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{ porta: "externo" }} />);
    expect(screen.getByRole("heading", { name: "Registrar envio externo" })).toBeTruthy();
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.300.000,00");
    expect(screen.getByRole("heading", { name: "Envio feito por fora" })).toBeTruthy();
  });

  it("obra sem o passo (MT-PAR): Registrar planilha e o espelho direto; a porta que a obra não tem abre a escolha", async () => {
    responder({ cab: { ...CAB, passos_medicao: [2, 3, 4, 5] } });
    render(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{ porta: "externo" }} />);
    const escolha = await screen.findByRole("region", { name: "Como esta medição começa?" });
    expect(within(escolha).getAllByRole("button").map(b => texto(b.querySelector(".nm-porta__titulo")))).toEqual(
      ["Registrar planilha", "Emitir espelho direto"]);
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("documentos complementares: o exigido e o que vai no ofício, por último e sem campo; sobem na mesma gravação e a janela diz o que falta", async () => {
    responder({ sug: { ...SUG, documentos: DOCS } });
    await abrir();
    await formularioPronto();
    const tabela = screen.getByRole("table", { name: "Documentos complementares" });
    const linhas = within(tabela).getAllByRole("row");
    expect(linhas.map(l => texto(l.querySelector("th")))).toEqual(["Cronograma físico-financeiro", "Registro fotográfico Exigida", "Memória de cálculo Vai no ofício"]);
    expect(within(linhas[2]).queryByRole("button")).toBeNull();
    fireEvent.change(document.getElementById("nm-doc-cronograma")!, { target: { files: [pdf("cronograma.pdf")] } });
    expect(within(linhas[0]).getByText("cronograma.pdf")).toBeTruthy();
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const janela = screen.getByRole("dialog");
    expect([...janela.querySelectorAll("dt")].map(texto)).toContain("Cronograma físico-financeiro");
    expect(within(janela).getByRole("heading", { name: "Falta" })).toBeTruthy();
    expect([...janela.querySelectorAll(".nm-confirma__falta li")].map(texto)).toEqual(["Registro fotográficoExigida"]);
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" })); });
    const fd = enviado();
    expect(fd.getAll("documentos_tipos")).toEqual(["cronograma"]);
    expect((fd.getAll("documentos") as File[]).map(f => f.name)).toEqual(["cronograma.pdf"]);
  });

  it("a porta Registrar planilha não mostra documentos complementares", async () => {
    responder({ cab: { ...CAB, passos_medicao: [2, 3, 4, 5] }, sug: { ...SUG, documentos: DOCS } });
    await abrir({ busca: { porta: "registrar" } });
    await formularioPronto();
    expect(screen.queryByRole("table", { name: "Documentos complementares" })).toBeNull();
  });

  it("arrastar o arquivo do computador: a linha fica azul, a pílula diz onde entra, e soltar anexa; formato recusado e fora da linha não anexam", async () => {
    responder({ sug: { ...SUG, documentos: DOCS } });
    await abrir();
    await formularioPronto();
    const linhaPlanilha = document.querySelector<HTMLElement>('[data-nm-alvo="planilha"]')!;
    const linhaFotos = document.querySelector<HTMLElement>('[data-nm-alvo="fotos"]')!;
    const linhaMemoria = document.querySelector<HTMLElement>("[data-nm-oficio]")!;

    fireEvent.dragEnter(document.body, comArquivos());
    fireEvent.dragOver(document.body, comArquivos());
    expect(texto(document.querySelector(".nm-solta__pilula"))).toBe("Solte sobre um documento");
    fireEvent.dragOver(linhaFotos, comArquivos());
    expect(linhaFotos.dataset.estado).toBe("sobre");
    expect(texto(document.querySelector(".nm-solta__pilula"))).toBe("Solte o arquivo para anexar emRegistro fotográfico");
    fireEvent.dragOver(linhaMemoria, comArquivos());
    expect(linhaFotos.dataset.estado).toBeUndefined();
    expect(texto(document.querySelector(".nm-solta__pilula"))).toBe("Este documento vai no ofício");

    fireEvent.dragOver(linhaFotos, comArquivos());
    fireEvent.drop(linhaFotos, comArquivos(["Files"], [pdf("fotos.pdf")]));
    expect(document.querySelector(".nm-solta")).toBeNull();
    expect(within(linhaFotos).getByText("fotos.pdf")).toBeTruthy();
    expect(screen.getByText("Anexado: fotos.pdf em Registro fotográfico.")).toBeTruthy();

    const docx = new File(["x"], "planilha.docx");
    fireEvent.dragEnter(document.body, comArquivos());
    fireEvent.drop(linhaPlanilha, comArquivos(["Files"], [docx]));
    expect(within(linhaPlanilha).getByText("Formato não aceito: .docx. Use .xlsx ou PDF.")).toBeTruthy();

    // fora de uma linha: o navegador nao abre o arquivo e nada e' anexado
    fireEvent.dragEnter(document.body, comArquivos());
    const fora = fireEvent.drop(document.body, comArquivos(["Files"], [pdf("solto.pdf")]));
    expect(fora).toBe(false);                                   // preventDefault: o navegador nao abre o arquivo
    expect(screen.queryByText("solto.pdf")).toBeNull();

    fireEvent.click(within(linhaFotos).getByRole("button", { name: "Remover: Registro fotográfico" }));
    expect(within(linhaFotos).queryByText("fotos.pdf")).toBeNull();
    expect(within(linhaFotos).getByRole("button", { name: "Anexar: Registro fotográfico" })).toBeTruthy();
  });

  it("emitir espelho direto: confere a prévia do servidor, gera com o motivo opcional e abre a medição criada", async () => {
    const ENTRADAS = [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }, { chave: "reaj", rotulo: "Reajuste", natureza: "reajuste" }];
    const PREVIA = { saidas: [{ chave: "nf", natureza: "execucao", rotulo: "Nota de execução", emissor: "lotufo", municipio: "Cuiabá", valor: 130000000,
      mo: null, material: null, inss: null, iss: null, irrf: null, ibs: null, cbs: null, liquido: 130000000 }],
      medicoes: [{ tipo: "execucao", valor_centavos: 130000000, existente: null }], avisos: [], periodo: "01/11/2026 a 30/11/2026" };
    responder();
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, op?: { method?: string; body?: string }) => {
      if (url.endsWith("/espelho") && !op?.method) return { regra: { situacao: "ativa", entradas: ENTRADAS }, espelhos: [] };
      if (url.endsWith("/espelho/previa")) return PREVIA;
      if (url.endsWith("/espelho") && op?.method === "POST") return { espelho_id: 5 };
      if (url.endsWith("/api/espelhos/5")) return { medicoes: [{ id: 88, tipo: "execucao" }] };
      return normal(url);
    });
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    expect(screen.getByRole("heading", { name: "Emitir espelho direto" })).toBeTruthy();
    // o periodo ocupa a metade da linha, como no Protocolar: num terco dela o ano das datas saia cortado
    expect(screen.getByLabelText("Início do período").closest(".k-form__grade--4 > .k-form__dobro")).toBeTruthy();
    expect(screen.queryByText("Anexe a carta de ofício assinada.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Execução"), { target: { value: "1.300.000,00" } });
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Órgão pediu o espelho antes da planilha" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    const previa = api.mock.calls.find(([u]) => String(u).endsWith("/espelho/previa"))!;
    expect(JSON.parse(previa[1].body)).toEqual({ numero: 13, competencia: "2026-11", entradas: { exec: "1.300.000,00" }, motivo: "Órgão pediu o espelho antes da planilha" });
    const janela = screen.getByRole("dialog");
    expect(texto(within(janela).getByRole("heading", { level: 2 }))).toBe("Espelho da 13ª medição");
    expect(texto(janela)).toContain("Medição 13 de execução");
    expect(document.activeElement).toBe(within(janela).getByRole("button", { name: "Voltar" }));
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Gerar espelho e abrir a medição" })); });
    const gerado = api.mock.calls.find(([u, o]) => String(u).endsWith("/contratos/7/espelho") && o?.method === "POST")!;
    expect(JSON.parse(gerado[1].body).motivo).toBe("Órgão pediu o espelho antes da planilha");
    await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/88"));
  });

  it("espelho direto: a resposta que se perde não gera a versão 2; o espelho que entrou abre a página da medição", async () => {
    const ENTRADAS = [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }];
    const GERADO = { id: 5, situacao: "vigente", numero: 13, competencia: "2026-11", periodo_inicio: null, periodo_fim: null, entradas: { exec: 130000000 } };
    responder();
    const normal = api.getMockImplementation()!;
    let gravou = false;
    api.mockImplementation(async (url: string, op?: RequestInit) => {
      if (url.endsWith("/contratos/7/espelho") && op?.method === "POST") { gravou = true; throw new ApiErro(0, "Sem conexão com o servidor."); }
      if (url.endsWith("/contratos/7/espelho")) return { regra: { situacao: "ativa", entradas: ENTRADAS }, espelhos: gravou ? [{ ...GERADO, id: 4, entradas: { exec: 1 } }, GERADO] : [] };
      if (url.endsWith("/espelho/previa")) return { saidas: [], medicoes: [{ tipo: "execucao", valor_centavos: 130000000, existente: null }], avisos: [], periodo: "11/2026" };
      if (url.endsWith("/api/espelhos/5")) return { medicoes: [{ id: 88, tipo: "execucao" }] };
      return normal(url, op);
    });
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Execução"), { target: { value: "1.300.000,00" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gerar espelho e abrir a medição" })); });
    await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes/88"));
    expect(api.mock.calls.filter(([u, o]) => String(u).endsWith("/contratos/7/espelho") && o?.method === "POST")).toHaveLength(1);
  });

  it("espelho direto: a medição que já existe não se gera daqui; gravado o espelho, a falha da leitura seguinte abre a obra", async () => {
    const ENTRADAS = [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }];
    const previa = (existente: string | null) => ({ saidas: [], medicoes: [{ tipo: "execucao", valor_centavos: 100, existente }], avisos: [], periodo: "11/2026" });
    let existente: string | null = "espelho_gerado";
    responder();
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, op?: { method?: string }) => {
      if (url.endsWith("/espelho") && !op?.method) return { regra: { situacao: "ativa", entradas: ENTRADAS }, espelhos: [] };
      if (url.endsWith("/espelho/previa")) return previa(existente);
      if (url.endsWith("/espelho") && op?.method === "POST") return { espelho_id: 6 };
      if (url.endsWith("/api/espelhos/6")) throw new ApiErro(500, "Falha no servidor");
      return normal(url);
    });
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Execução"), { target: { value: "1,00" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    let janela = screen.getByRole("dialog");
    expect(texto(within(janela).getByRole("alert"))).toContain("A medição 13 de execução já existe.");
    expect(within(janela).queryByRole("button", { name: "Gerar espelho e abrir a medição" })).toBeNull();
    fireEvent.click(within(janela).getByRole("button", { name: "Voltar" }));

    existente = "prevista";                                       // a prevista do cronograma e' a mesma medicao nova
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    janela = screen.getByRole("dialog");
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Gerar espelho e abrir a medição" })); });
    await waitFor(() => expect(window.location.pathname).toBe("/obras/7/medicoes"));
    expect(api.mock.calls.filter(([u, o]) => String(u).endsWith("/contratos/7/espelho") && o?.method === "POST")).toHaveLength(1);
  });

  it("espelho direto: o colega gerou com a conferência aberta: a recusa diz o que houve e o nº leva à medição dele", async () => {
    const conferido = { medicoes: { execucao: null }, valores: { execucao: null }, espelhos: [] };
    const MSG = "O espelho não foi gerado: Engenharia gerou a versão 1 deste espelho às 13:27. Confira de novo antes de gerar.";
    responder();
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, op?: { method?: string }) => {
      if (url.endsWith("/espelho") && !op?.method) return { regra: { situacao: "ativa", entradas: [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }] }, espelhos: [] };
      if (url.endsWith("/espelho/previa")) return { saidas: [], medicoes: [{ tipo: "execucao", valor_centavos: 100, existente: null }], avisos: [], periodo: "11/2026", conferido };
      if (url.endsWith("/espelho") && op?.method === "POST") throw new ApiErro(409, MSG, { codigo: "CONFERENCIA_MUDOU", medicao_id: 88 });
      return normal(url);
    });
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    fireEvent.change(screen.getByLabelText("Execução"), { target: { value: "1,00" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir espelho" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gerar espelho e abrir a medição" })); });
    const post = api.mock.calls.find(([u, o]) => String(u).endsWith("/contratos/7/espelho") && o?.method === "POST")!;
    expect(JSON.parse(post[1].body).conferido).toEqual(conferido);
    expect(screen.getByText(/Engenharia gerou a versão 1 deste espelho às 13:27/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Abrir a 13ª medição/ }).getAttribute("href")).toBe("/obras/7/medicoes/88");
  });

  it("espelho direto: o nº que já existe avisa ao digitar, com o link (#1078)", async () => {
    const ENTRADAS = [{ chave: "exec", rotulo: "Execução", natureza: "execucao" }];
    responder({ avisos: { ...AVISOS, numero_existente: { medicao_id: 61, estado: "nota_emitida", rotulo: "Nota emitida" } } });
    const normal = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, op?: { method?: string }) => {
      if (url.endsWith("/espelho") && !op?.method) return { regra: { situacao: "ativa", entradas: ENTRADAS }, espelhos: [] };
      return normal(url);
    });
    await abrir({ busca: { porta: "espelho" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("13"));
    expect(await screen.findByText("A 13ª já existe nesta obra.", { exact: false })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Abrir a 13ª medição/ }).getAttribute("href")).toBe("/obras/7/medicoes/61");
    expect(texto(screen.getByRole("heading", { level: 1 }))).toMatch(/^13ª medição ?· já existe nesta obra$/);
  });

  it("trocar de porta leva o preenchido, mas não os erros nem a recusa da outra porta", async () => {
    responder();
    apiForm.mockRejectedValue(new ApiErro(409, "A 13ª medição já existe nesta obra"));
    const { rerender } = render(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{ porta: "protocolar" }} />);
    await formularioPronto();
    preencher();
    await registrar();
    expect(await screen.findByText(/O servidor recusou o registro/)).toBeTruthy();
    rerender(<MedicaoNova contratoId={7} usuario={usuarioAdmin} origem={null} busca={{ porta: "externo" }} />);
    expect(screen.queryByText(/O servidor recusou o registro/)).toBeNull();
    expect(screen.queryByText("Informe a data do envio.")).toBeNull();
    expect((screen.getByLabelText("Valor solicitado") as HTMLInputElement).value).toBe("1.300.000,00");
  });
});

// #953 (parte B; decisoes do dono em 06/12/2026, Q4, Q5, Q9, Q10): sem a carta na abertura do Protocolar; o PDF da
// planilha, a planilha de reajuste e o PDF dela, opcionais; o que vai no oficio se anexa em PDF onde o sistema monta a carta
describe("Nova medição: arquivos das cartas montadas pelo sistema (#953)", () => {
  const DOCS = [
    { tipo: "fotos", rotulo: "Registro fotográfico", exigida: true, no_oficio: false },
    { tipo: "memoria", rotulo: "Memória de cálculo", exigida: true, no_oficio: true },
  ];
  const COM_BASE = { competencia: "2026-11", data_base_mes: "2025-03",
    bases: [{ data_base_mes: "2025-03", aplica_a: null, ciclo: 1, valor_centavos: 2345678, origem: "indice", origem_texto: "calculado pelo índice da data-base", aviso: null }] };
  const NAO_LIDO = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "sem valor", avisos: [] };
  const xlsx = (nome: string) => new File(["PK"], nome, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const linhasDe = (nome: string) => within(screen.getByRole("table", { name: nome })).getAllByRole("row").map(l => texto(l.querySelector("th")));
  const anexar = (id: string, f: File) => fireEvent.change(document.getElementById(id)!, { target: { files: [f] } });
  const gravado = () => apiForm.mock.calls.find(([u]) => String(u).endsWith("/planilhas"))![1] as FormData;
  const leituras = () => apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura"));
  beforeEach(() => {
    window.history.replaceState(null, "", "/obras/7/medicoes/nova");
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/planilhas/leitura")) return { medicao: NAO_LIDO, reajuste: NAO_LIDO };
      return { medicao_id: 99, versao: 1, estado: "planilha", avisos: [] };
    });
  });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); window.history.replaceState(null, "", "/"); });

  it("carta montada, sem reajuste: o PDF da planilha é opcional e vai junto; o que vai no ofício ganha campo, só PDF, e a janela diz o que falta", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: true, reajuste_na_carta: false } });
    await abrir();
    await formularioPronto();
    expect(linhasDe("Arquivos")).toEqual(["Planilha (.xlsx ou PDF)", "PDF da planilha"]);
    expect(linhasDe("Documentos complementares")).toEqual(["Registro fotográfico Exigida", "Memória de cálculo Exigida Vai no ofício"]);
    expect(screen.getByRole("button", { name: "Anexar: Memória de cálculo" })).toBeTruthy();
    anexar("nm-doc-memoria", xlsx("memoria.xlsx"));
    expect(texto(document.getElementById("nm-doc-memoria-erro"))).toBe("Formato não aceito: .xlsx. Use PDF.");
    anexar("nm-doc-memoria", pdf("memoria.pdf"));
    anexar("nm-planilha-pdf", pdf("planilha exportada.pdf"));
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const janela = screen.getByRole("dialog");
    expect([...janela.querySelectorAll(".k-total--lista")[1].querySelectorAll("dt")].map(texto)).toEqual(
      ["Planilha (.xlsx ou PDF)", "PDF da planilha", "Memória de cálculo"]);
    expect([...janela.querySelectorAll(".nm-confirma__falta li")].map(texto)).toEqual(["Registro fotográficoExigida"]);
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" })); });
    const fd = gravado();
    expect((fd.get("planilha_pdf") as File).name).toBe("planilha exportada.pdf");
    expect(fd.has("reajuste_xlsx")).toBe(false);
    expect(fd.getAll("documentos_tipos")).toEqual(["memoria"]);
  });

  it("o que passa dos 25 MB do e-mail avisa ao anexar, com a saída, e não impede; no portal e no envio externo, não avisa", async () => {
    const MB = 1024 * 1024;
    const com = (f: File, mb: number) => { Object.defineProperty(f, "size", { value: mb * MB }); return f; };
    const aviso = () => screen.queryByText(/o e-mail ao órgão leva até 25,0\sMB: com eles, o envio pelo sistema não sai\. Anexe uma versão mais leve/);
    responder({ sug: { ...SUG, documentos: DOCS, limite_do_email: 25 * MB } });
    await abrir();
    await formularioPronto();
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 24));
    expect(aviso()).toBeNull();
    anexar("nm-doc-fotos", com(pdf("fotos.pdf"), 2));
    expect(texto(aviso())).toContain("Não impede o registro.");
    cleanup();
    responder({ sug: { ...SUG, documentos: DOCS, limite_do_email: null } });
    await abrir();
    await formularioPronto();
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 26));
    expect(aviso()).toBeNull();
    cleanup();
    responder({ sug: { ...SUG, documentos: DOCS, limite_do_email: 25 * MB } });
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    anexar("nm-oficio", com(pdf("carta assinada.pdf"), 11));                     // o mesmo teto do "Anexar assinada" do passo
    expect(document.getElementById("nm-oficio-erro")).toBeNull();
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 26));
    expect(aviso()).toBeNull();
  });

  it("planilha .xlsx acima de 40 MB, em PDF acima de 25 MB e arquivos que somam mais de 44 MB são recusados ao anexar, com o nome e o tamanho (#1020, #1019)", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: true, reajuste_na_carta: false } });
    await abrir();
    await formularioPronto();
    preencher();
    const com = (f: File, mb: number) => { Object.defineProperty(f, "size", { value: mb * 1024 * 1024 }); return f; };
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 30));
    expect(document.getElementById("nm-planilha-erro")).toBeNull();
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 41));
    await new Promise(r => setTimeout(r, 400));
    // a recusada no campo nao vai a' leitura (o aviso dela contradiria a recusa)
    expect(apiForm.mock.calls.filter(([u]) => String(u).endsWith("/planilhas/leitura")).some(([, fd]) => ((fd as FormData).get("planilha") as File).size > 40 * 1024 * 1024)).toBe(false);
    expect(texto(document.getElementById("nm-planilha-erro"))).toBe(
      "obra.xlsx tem 41,0 MB, acima de 40 MB, o limite da planilha. Anexe a planilha em PDF ou uma versão sem as abas de memória.");
    anexar("nm-planilha", com(pdf("obra.pdf"), 26));
    expect(texto(document.getElementById("nm-planilha-erro"))).toBe(
      "obra.pdf tem 26,0 MB, acima de 25 MB, o limite da planilha. Anexe a planilha em .xlsx (até 40 MB) ou um PDF menor.");
    anexar("nm-planilha", com(xlsx("obra.xlsx"), 20));
    expect(document.getElementById("nm-planilha-erro")).toBeNull();
    anexar("nm-planilha-pdf", com(pdf("exportada.pdf"), 25));
    expect(texto(document.getElementById("nm-planilha-erro"))).toBe(
      "Os arquivos anexados somam 45,0 MB, acima de 44 MB, o limite de um registro. Anexe a planilha em PDF ou uma versão sem as abas de memória.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiForm.mock.calls.some(([u]) => String(u).endsWith("/planilhas"))).toBe(false);
  });

  it("a peça que é a própria planilha impressa (na_planilha) fica sem campo e não falta, mesmo com a carta montada", async () => {
    const docs = [DOCS[0], { ...DOCS[1], na_planilha: true }, { tipo: "croqui", rotulo: "Croqui de localização", exigida: false, no_oficio: true }];
    responder({ sug: { ...SUG, documentos: docs, carta_montada: true } });
    await abrir();
    await formularioPronto();
    expect(screen.queryByRole("button", { name: "Anexar: Memória de cálculo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Anexar: Croqui de localização" })).toBeTruthy();
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect([...screen.getByRole("dialog").querySelectorAll(".nm-confirma__falta li")].map(texto)).toEqual(["Registro fotográficoExigida", "Croqui de localização"]);
  });

  it("o que vai no ofício que falta aparece na janela", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: true } });
    await abrir();
    await formularioPronto();
    preencher();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect([...screen.getByRole("dialog").querySelectorAll(".nm-confirma__falta li")].map(texto)).toEqual(["Registro fotográficoExigida", "Memória de cálculoExigida"]);
  });

  it("com reajuste numa carta: a planilha de reajuste é lida junto com a da medição, e ela e o PDF dela vão no registro", async () => {
    responder({ sug: { ...SUG, carta_montada: true, reajuste_na_carta: true }, reajuste: COM_BASE });
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/planilhas/leitura")) {
        return { medicao: NAO_LIDO, reajuste: { valor_centavos: 2500001, arquivo: "reajuste.xlsx", origem: "Reajuste!J20", confirmou: "Reajuste!J30", motivo: null, avisos: [] } };
      }
      return { medicao_id: 99, versao: 1, estado: "planilha", avisos: [] };
    });
    await abrir();
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    expect(linhasDe("Arquivos")).toEqual(["Planilha (.xlsx ou PDF)", "PDF da planilha", "Planilha de reajuste (.xlsx)", "PDF da planilha de reajuste"]);
    anexar("nm-planilha", xlsx("medicao.xlsx"));
    anexar("nm-reajuste-xlsx", xlsx("reajuste.xlsx"));
    await waitFor(() => expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("25.000,01"));
    const ultima = leituras().at(-1)![1] as FormData;
    expect((ultima.getAll("planilha") as File[]).map(f => f.name)).toEqual(["medicao.xlsx", "reajuste.xlsx"]);
    anexar("nm-reajuste-pdf", pdf("reajuste.pdf"));
    fireEvent.change(screen.getByLabelText("Valor solicitado"), { target: { value: "1.300.000,00" } });
    // o lido da planilha difere do calculado: vai com a justificativa (#1078)
    fireEvent.change(screen.getByLabelText("Justificativa do valor"), { target: { value: "lido da planilha de reajuste" } });
    await registrar();
    const fd = gravado();
    expect(fd.get("reajuste_valor")).toBe("25.000,01");
    expect(fd.get("reajuste_justificativa")).toBe("lido da planilha de reajuste");
    expect([(fd.get("reajuste_xlsx") as File).name, (fd.get("reajuste_pdf") as File).name]).toEqual(["reajuste.xlsx", "reajuste.pdf"]);
    expect(fd.has("planilha_pdf")).toBe(false);
  });

  it("a planilha de reajuste anexada sem o valor do reajuste: o registro não sai e o campo diz por quê", async () => {
    responder({ sug: { ...SUG, carta_montada: true, reajuste_na_carta: true }, reajuste: COM_BASE });
    await abrir();
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    anexar("nm-reajuste-xlsx", xlsx("reajuste.xlsx"));
    preencher();
    await registrar();
    expect(apiForm.mock.calls.some(([u]) => String(u).endsWith("/planilhas"))).toBe(false);
    expect(screen.getByText("Informe o reajuste: a planilha de reajuste anexada vai com ele.")).toBeTruthy();
    expect(document.activeElement?.id).toBe("nm-reajuste");
  });

  it("planilha de reajuste acima de 40 MB e complementares que somam mais de 40 MB ficam no campo e o registro não sai (#1020)", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: true, reajuste_na_carta: true }, reajuste: COM_BASE });
    await abrir();
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    fireEvent.click(screen.getByRole("button", { name: "Usar o calculado" }));
    preencher();
    const com = (f: File, mb: number) => { Object.defineProperty(f, "size", { value: mb * 1024 * 1024 }); return f; };
    anexar("nm-reajuste-xlsx", com(xlsx("reajuste.xlsx"), 41));
    expect(texto(document.getElementById("nm-reajuste-xlsx-erro"))).toBe(
      "reajuste.xlsx tem 41,0 MB, acima de 40 MB, o limite da planilha. Anexe a planilha em PDF ou uma versão sem as abas de memória.");
    anexar("nm-reajuste-xlsx", xlsx("reajuste.xlsx"));
    expect(document.getElementById("nm-reajuste-xlsx-erro")).toBeNull();
    anexar("nm-doc-fotos", com(pdf("fotos.pdf"), 21));
    anexar("nm-doc-memoria", com(pdf("memoria.pdf"), 20));
    expect(texto(document.getElementById("nm-doc-fotos-erro"))).toBe(
      "Os documentos complementares somam 41,0 MB, acima de 40 MB. Reduza ou deixe de fora o maior.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement?.id).toBe("nm-doc-fotos-anexar");
  });

  it("contrato sem texto da carta: só a planilha de reajuste, sem os PDFs; o que vai no ofício fica sem campo", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: false, reajuste_na_carta: false }, reajuste: COM_BASE });
    await abrir();
    await formularioPronto();
    await waitFor(() => expect(screen.getByLabelText("Reajuste")).toBeTruthy());
    expect(linhasDe("Arquivos")).toEqual(["Planilha (.xlsx ou PDF)", "Planilha de reajuste (.xlsx)"]);
    expect(screen.queryByRole("button", { name: "Anexar: Memória de cálculo" })).toBeNull();
  });

  it("envio externo: a carta assinada e a planilha, sem os arquivos das cartas montadas", async () => {
    responder({ sug: { ...SUG, documentos: DOCS, carta_montada: true, reajuste_na_carta: true }, reajuste: COM_BASE });
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    await waitFor(() => expect(screen.getByLabelText("Reajuste")).toBeTruthy());
    expect(linhasDe("Arquivos")).toEqual(["Carta de Ofício assinada (PDF)", "Planilha (.xlsx ou PDF)"]);
    expect(screen.queryByRole("button", { name: "Anexar: Memória de cálculo" })).toBeNull();
  });

  // #1078: o reajuste enviado por fora vai com a carta dele; a planilha do reajuste e' lida
  const externoPreenchido = async () => {
    fireEvent.change(screen.getByLabelText("Data do envio"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Meio"), { target: { value: "SIGA" } });
    fireEvent.change(screen.getByLabelText(/Nº do protocolo ou link do SIGA/), { target: { value: "0041872-33.2026 protocolo geral da secretaria" } });
  };

  it("envio externo com reajuste: a carta do reajuste é obrigatória e a planilha dele é lida", async () => {
    responder({ sug: { ...SUG, carta_do_reajuste: true }, reajuste: COM_BASE });
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/planilhas/leitura")) {
        return { medicao: NAO_LIDO, reajuste: { valor_centavos: 2345678, arquivo: "reajuste.xlsx", origem: "Reajuste!J20", confirmou: "Reajuste!J30", motivo: null, avisos: [] } };
      }
      return { medicao_id: 99, versao: 1, estado: "planilha_enviada", avisos: [] };
    });
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    await screen.findByText(/Calculado: R\$ 23\.456,78/);
    expect(linhasDe("Arquivos")).toEqual(["Carta de Ofício assinada (PDF)", "Planilha (.xlsx ou PDF)"]);
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "1,00" } });
    expect(linhasDe("Arquivos")).toEqual(["Carta de Ofício assinada (PDF)", "Planilha (.xlsx ou PDF)", "Carta do reajuste assinada (PDF)",
      "Planilha do reajuste (.xlsx)"]);
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "" } });
    preencher();
    expect(document.getElementById("nm-reajuste-xlsx")).toBeNull();   // so' com o reajuste: sem ele a linha some
    anexar("nm-planilha", xlsx("medicao.xlsx"));
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "23.456,78" } });
    anexar("nm-reajuste-xlsx", xlsx("reajuste.xlsx"));
    await waitFor(() => expect((leituras().at(-1)![1] as FormData).getAll("planilha").map(f => (f as File).name)).toEqual(["medicao.xlsx", "reajuste.xlsx"]));
    await externoPreenchido();
    await registrar();
    expect(apiForm.mock.calls.some(([u]) => String(u).endsWith("/planilhas"))).toBe(false);
    expect(screen.getByText("Anexe a carta do reajuste assinada: o reajuste enviado por fora vai com ela.")).toBeTruthy();
    expect(document.activeElement?.id).toBe("nm-reajuste-carta-anexar");
    anexar("nm-reajuste-carta", pdf("Carta 12 - reajuste da 13a medicao da obra Escola Alfa (assinada).pdf"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Registrar e abrir a medição" })); });
    const janela = screen.getByRole("dialog");
    // o nome inteiro (sem "..."), e o protocolo digitado
    expect(texto(janela)).toContain("Carta do reajuste assinada (PDF)Carta 12 - reajuste da 13a medicao da obra Escola Alfa (assinada).pdf");
    expect(texto(janela)).toContain("Protocolo0041872-33.2026 protocolo geral da secretaria");
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Confirmar" })); });
    const fd = gravado();
    expect([(fd.get("reajuste_carta") as File).name, (fd.get("reajuste_xlsx") as File).name, fd.get("reajuste_valor")]).toEqual(
      ["Carta 12 - reajuste da 13a medicao da obra Escola Alfa (assinada).pdf", "reajuste.xlsx", "23.456,78"]);
  });

  it("envio externo onde o cadastro junta o reajuste na carta da medição: sem a linha da carta do reajuste", async () => {
    responder({ sug: { ...SUG, carta_do_reajuste: false }, reajuste: COM_BASE });
    await abrir({ busca: { porta: "externo" } });
    await formularioPronto();
    fireEvent.change(await screen.findByLabelText("Reajuste"), { target: { value: "23.456,78" } });
    expect(linhasDe("Arquivos")).toEqual(["Carta de Ofício assinada (PDF)", "Planilha (.xlsx ou PDF)", "Planilha do reajuste (.xlsx)"]);
  });

  it("o registro mostra o progresso do envio dos arquivos (#1078)", async () => {
    responder();
    let progresso: ((p: { enviados: number; total: number }) => void) | undefined;
    let terminar: (v: unknown) => void = () => {};
    apiForm.mockImplementation((url: string, _fd: FormData, aoProgresso?: (p: { enviados: number; total: number }) => void) => {
      if (!url.endsWith("/planilhas")) return Promise.resolve({});
      progresso = aoProgresso;
      return new Promise(r => { terminar = r; });
    });
    await abrir();
    await formularioPronto();
    preencher();
    await registrar();
    const janela = screen.getByRole("dialog");
    await demorar();
    expect(texto(within(janela).getByRole("progressbar"))).toBe("Enviando 1 arquivo…");
    await act(async () => { progresso!({ enviados: 9 * 1024 * 1024, total: 18 * 1024 * 1024 }); });
    expect(texto(within(janela).getByRole("progressbar"))).toBe("Enviando 1 arquivo, 18,0 MB: 50%");
    expect(screen.getByRole("button", { name: "Enviando… 50%" })).toBeTruthy();
    await act(async () => { progresso!({ enviados: 18 * 1024 * 1024, total: 18 * 1024 * 1024 }); });
    expect(texto(within(janela).getByRole("progressbar"))).toBe("Arquivos enviados. Gravando a medição…");
    await act(async () => { terminar({ medicao_id: 99, versao: 1, estado: "planilha", avisos: [] }); });
  });
});

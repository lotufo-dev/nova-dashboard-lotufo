import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import Financeiro from "./Financeiro";
import { aParteVazia, emAberto, fechamento, linha } from "./financeiroTeste";
import type { GrupoEmAberto, RespostaEmAberto } from "./financeiroDados";
import type { Usuario } from "./Login";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { caminhoDe, useRota } from "./rota";

// A pagina Financeiro (docs/adr/0023): as abas Em aberto e Fechamento, com o roteador de verdade (o endereco e' o
// estado: ?contratante=, ?obra=, ?ano=, ?vista=). O servidor e o download sao simulados; os dados sao inventados
// (financeiroTeste.ts).

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));

const usuario = (perfil: string): Usuario => ({ id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.com.br", perfil });

function Pagina({ perfil }: { perfil: string }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "financeiro") return <p data-testid="fora">{caminhoDe(rota)}</p>;
  return <Financeiro aba={rota.aba ?? "em-aberto"} busca={busca} ir={ir} usuario={usuario(perfil)} />;
}

type Respostas = { aberto?: RespostaEmAberto | Error | ((c: string) => unknown); fech?: unknown };
function abrir(url: string, perfil = "engenharia", r: Respostas = {}) {
  api.mockImplementation(async (c: string) => {
    if (c.startsWith("/api/a-receber")) {
      const a = r.aberto ?? emAberto();
      if (a instanceof Error) throw a;
      return typeof a === "function" ? a(c) : a;
    }
    if (c === "/api/fechamento") {
      const f = r.fech ?? fechamento();
      if (f instanceof Error) throw f;
      return f;
    }
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", url);
  return render(<ProvedorMensagens><Pagina perfil={perfil} /></ProvedorMensagens>);
}

const endereco = () => window.location.pathname + window.location.search;
const texto = (el: Element | null) => (el?.textContent ?? "").replace(/\s/g, " ");
const tabela = () => screen.getByRole("region", { name: "Notas em aberto" });
const parte = () => screen.getByRole("region", { name: "À parte, fora do total" });

beforeEach(() => { baixarArquivo.mockResolvedValue(undefined); });
afterEach(() => { cleanup(); api.mockReset(); baixarArquivo.mockReset(); window.history.replaceState(null, "", "/"); });

describe("Financeiro: a página e as abas", () => {
  it("o cabeçalho diz Financeiro e a participação da Lotufo; as abas Em aberto e Fechamento; as baixas do RM no alto", async () => {
    abrir("/financeiro");
    expect(screen.getByRole("heading", { level: 1, name: "Financeiro" })).toBeTruthy();
    expect(screen.getByText("Valores na participação da Lotufo.")).toBeTruthy();
    const abas = screen.getByRole("tablist", { name: "Vistas do Financeiro" });
    expect(within(abas).getAllByRole("tab").map(t => [t.textContent, t.getAttribute("aria-selected")]))
      .toEqual([["Em aberto", "true"], ["Fechamento", "false"]]);
    expect(screen.getByRole("status").textContent).toBe("Carregando o Em aberto");
    expect(await screen.findByText("Baixas do RM lidas em 04/12 às 08:10")).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/a-receber");
  });

  it("baixas do RM atrasadas: o alerta diz que o Em aberto pode incluir notas já pagas", async () => {
    abrir("/financeiro", "engenharia", { aberto: emAberto({ baixas_rm: { lidas_em: "2026-12-01T07:00", atrasadas: true } }) });
    const alerta = await screen.findByText("o Em aberto pode incluir notas já pagas");
    expect(texto(alerta.closest(".k-parada--alerta"))).toContain("Baixas do RM lidas em 01/12 às 07:00");
  });

  it("trocar de aba guarda o endereço de cada uma: a volta cai na vista em que se estava", async () => {
    abrir("/financeiro/fechamento?vista=comparar");
    await screen.findByRole("region", { name: "Números de 2026" });
    fireEvent.click(screen.getByRole("tab", { name: "Em aberto" }));
    expect(endereco()).toBe("/financeiro");
    await screen.findByRole("region", { name: "Notas em aberto" });
    fireEvent.click(screen.getByRole("tab", { name: "Fechamento" }));
    expect(endereco()).toBe("/financeiro/fechamento?vista=comparar");
    // cada aba leu a rota dela uma vez só
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/fechamento", "/api/a-receber"]);
  });

  it("sem a leitura dos painéis (403), a página diz que o perfil não tem acesso; outra falha oferece tentar de novo", async () => {
    abrir("/financeiro", "engenharia", { aberto: new ApiErro(403, "sem permissao") });
    expect(await screen.findByRole("heading", { name: "Sem acesso a esta página" })).toBeTruthy();
    cleanup();
    abrir("/financeiro/fechamento", "engenharia", { fech: new Error("caiu") });
    expect(await screen.findByText("Não foi possível carregar o Fechamento.")).toBeTruthy();
  });

  it("nenhum texto de atraso: sem prazo do órgão, sem pagamento em atraso e sem registrar cobrança (decisão de 03/12/2026)", async () => {
    const { container } = abrir("/financeiro", "admin");
    await screen.findByRole("region", { name: "Notas em aberto" });
    for (const proibido of [/prazo/i, /atraso/i, /Registrar cobrança/i, /régua/i]) expect(container.textContent).not.toMatch(proibido);
    cleanup();
    const f = abrir("/financeiro/fechamento", "admin");
    await screen.findByRole("region", { name: "Números de 2026" });
    for (const proibido of [/prazo/i, /atraso/i, /régua/i]) expect(f.container.textContent).not.toMatch(proibido);
  });
});

describe("Financeiro: Em aberto", () => {
  it("os chips dos contratantes com chave; o órgão sem cadastro só em Todos, com a nota explicando", async () => {
    abrir("/financeiro");
    const chips = await screen.findByRole("group", { name: "Contratante" });
    expect(within(chips).getAllByRole("button").map(b => [texto(b), b.getAttribute("aria-pressed")]))
      .toEqual([["Todos 4", "true"], ["SINFRA 2", "false"], ["Prefeitura de Exemplo 1", "false"]]);
    expect(screen.getByText(/1 nota de Órgão Sem Cadastro, sem órgão no cadastro: consta somente em Todos/)).toBeTruthy();
    // o número com a parte de cada ano, o mais novo primeiro
    const numero = screen.getByRole("region", { name: "Números" });
    expect(texto(numero)).toContain("R$ 230.000,00");
    expect(texto(numero)).toContain("2026: R$ 180.000,00 · 2025: R$ 50.000,00");
  });

  it("o clique no valor, na data ou na seta abre a medição, como a tela promete; no subtotal, fecha o grupo", async () => {
    abrir("/financeiro");
    await screen.findByRole("region", { name: "Notas em aberto" });
    const linha0 = () => tabela().querySelector<HTMLElement>("tr.fin-linha")!;
    const grupo = within(tabela()).getByRole("button", { name: /SINFRA/ });
    fireEvent.click(grupo.closest("tr")!.querySelector("td.k-tabela__num")!);
    expect(grupo.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(grupo);
    expect(grupo.getAttribute("aria-expanded")).toBe("true");
    // Ctrl + clique e' outra aba: esta fica onde esta'
    fireEvent.click(linha0().querySelector("td.k-tabela__num")!, { ctrlKey: true });
    expect(endereco()).toBe("/financeiro");
    fireEvent.click(linha0().querySelector("td.k-tabela__num")!);
    expect(screen.getByTestId("fora").textContent).toBe("/obras/7/medicoes/11");
  });

  it("a linha diz o processo, os dias úteis sem movimentação, o repasse do consórcio e abre a medição no passo Pagamento", async () => {
    abrir("/financeiro");
    await screen.findByRole("region", { name: "Notas em aberto" });
    const linhas = [...tabela().querySelectorAll("tr.fin-linha")];
    expect(linhas).toHaveLength(4);
    expect(texto(linhas[0])).toContain("Proc. 2026/0001");
    expect(texto(linhas[0])).toContain("12 dias úteis");
    expect(within(linhas[0] as HTMLElement).getAllByRole("link")[0].getAttribute("href")).toBe("/obras/7/medicoes/11#passo-6");
    // o repasse: o órgão já pagou, falta o consórcio
    const repasse = linhas.find(l => texto(l).includes("Escola Modelo"))!;
    expect(texto(repasse)).toContain("Paga pelo órgão em 25/11");
    expect(texto(repasse)).toContain("Aguardando repasse");
    expect(texto(repasse)).toContain("Ofício 0410/2026");
    // os grupos abrem e fecham
    const grupo = within(tabela()).getByRole("button", { name: /SINFRA/ });
    expect(grupo.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(grupo);
    expect(grupo.getAttribute("aria-expanded")).toBe("false");
  });

  it("a medição sem nota oferece Anexar PDF da nota no passo Notas, menos para a diretoria", async () => {
    abrir("/financeiro", "engenharia");
    await screen.findByRole("region", { name: "Notas em aberto" });
    expect(within(tabela()).getByRole("link", { name: "Anexar PDF da nota" }).getAttribute("href")).toBe("/obras/7/medicoes/12#passo-4");
    cleanup();
    abrir("/financeiro", "diretoria");
    await screen.findByRole("region", { name: "Notas em aberto" });
    expect(within(tabela()).getByText("Sem nota vinculada")).toBeTruthy();
    expect(within(tabela()).queryByRole("link", { name: "Anexar PDF da nota" })).toBeNull();
  });

  it("#1010: o cabeçalho ordena as notas dentro do contratante, e a ordem fica ao trocar de contratante", async () => {
    abrir("/financeiro", "engenharia");
    await screen.findByRole("region", { name: "Notas em aberto" });
    const sinfra = () => [...tabela().querySelectorAll("tr.fin-linha")].map(tr => tr.getAttribute("data-deslize")).filter(c => c?.startsWith("1"));
    expect(sinfra()).toHaveLength(2);
    expect(sinfra()[1]).toBe("12-s");     // a ordem do servidor: R$ 150 mil, depois R$ 50 mil
    const emAbertoCab = within(tabela()).getByRole("button", { name: "Em aberto" });
    fireEvent.click(emAbertoCab);
    expect(endereco()).toBe("/financeiro?ordem=-valor");
    expect(sinfra()[1]).toBe("12-s");
    fireEvent.click(within(tabela()).getByRole("button", { name: "Em aberto" }));
    expect(endereco()).toBe("/financeiro?ordem=valor");
    expect(sinfra()[0]).toBe("12-s");
    expect(within(tabela()).getByRole("button", { name: "Em aberto" }).closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(within(screen.getByRole("group", { name: "Contratante" })).getByRole("button", { name: /^SINFRA/ }));
    expect(endereco()).toBe("/financeiro?contratante=sinfra&ordem=valor");
  });

  it("o chip filtra pelo contratante, no endereço; o À parte mostra a nota sem medição e o par sugerido", async () => {
    abrir("/financeiro", "engenharia");
    fireEvent.click(within(await screen.findByRole("group", { name: "Contratante" })).getByRole("button", { name: /^SINFRA/ }));
    expect(endereco()).toBe("/financeiro?contratante=sinfra");
    expect(tabela().querySelectorAll("tr.fin-linha")).toHaveLength(2);
    expect(texto(screen.getByRole("region", { name: "Números" }))).toContain("R$ 200.000,00");
    expect(texto(parte())).toContain("Notas sem medição vinculada (1)");
    expect(texto(parte())).toContain("A nota 501 pode ser a cobrança da 2ª medição de Ponte do Rio Exemplo");
    expect(within(parte()).getByRole("link", { name: "Abrir a 2ª medição no passo Notas" }).getAttribute("href")).toBe("/obras/7/medicoes/12#passo-4");
    // Todos volta
    fireEvent.click(within(screen.getByRole("group", { name: "Contratante" })).getByRole("button", { name: /^Todos/ }));
    expect(endereco()).toBe("/financeiro");
  });

  // revisao do codigo (04/12/2026): administracao e engenharia vinculam onde o vinculo acontece, anexando o PDF da nota
  // no passo Notas da medicao (MedicaoPagina.test confere que as duas editam ali); com o par sugerido, a medicao dele
  it.each([
    ["admin", "/obras/7/medicoes/12#passo-4"],
    ["engenharia", "/obras/7/medicoes/12#passo-4"],
    ["diretoria", null],
  ])("Vincular à medição, no À parte, para %s: a medição do par no passo Notas", async (perfil, destino) => {
    abrir("/financeiro?contratante=sinfra", perfil);
    await screen.findByRole("region", { name: "À parte, fora do total" });
    const vincular = within(parte()).queryByRole("link", { name: "Vincular à medição" });
    expect(vincular?.getAttribute("href") ?? null).toBe(destino);
    if (perfil === "diretoria") expect(within(parte()).queryByRole("link", { name: /no passo Notas/ })).toBeNull();
  });

  it.each(["admin", "engenharia"])("Vincular à medição sem par sugerido, para %s: as medições da obra", async (perfil) => {
    const r = emAberto();
    const sinfra = r.contratantes!.find(g => g.chave === "sinfra")!;
    sinfra.a_parte = { ...sinfra.a_parte, pares: [] };
    abrir("/financeiro?contratante=sinfra", perfil, { aberto: { ...r, a_parte: { ...r.a_parte!, pares: [] } } });
    await screen.findByRole("region", { name: "À parte, fora do total" });
    expect(within(parte()).getByRole("link", { name: "Vincular à medição" }).getAttribute("href")).toBe("/obras/7/medicoes");
    expect(within(parte()).queryByRole("link", { name: /no passo Notas/ })).toBeNull();
  });

  it("o aviso do par sugerido traz o número da obra antes do nome, como no protótipo", async () => {
    const r = emAberto();
    const sinfra = r.contratantes!.find(g => g.chave === "sinfra")!;
    const par = { ...sinfra.a_parte.pares[0], obra: "041/2025 · Travessia urbana de Jaciara", obra_numero: "041/2025" };
    sinfra.a_parte = { ...sinfra.a_parte, pares: [par] };
    abrir("/financeiro?contratante=sinfra", "engenharia", { aberto: r });
    await screen.findByRole("region", { name: "À parte, fora do total" });
    expect(texto(parte())).toContain("A nota 501 pode ser a cobrança da 2ª medição de 041/2025 Travessia urbana de Jaciara, que está");
  });

  it("o contratante do endereço vale sem diferenciar maiúsculas: SINFRA é a sinfra do servidor, no filtro e no CSV", async () => {
    abrir("/financeiro?contratante=SINFRA");
    const chips = await screen.findByRole("group", { name: "Contratante" });
    expect(within(chips).getByRole("button", { name: /^SINFRA/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(chips).queryByRole("button", { name: /^SINFRA · 0|^SINFRA 0/ })).toBeNull();
    expect(tabela().querySelectorAll("tr.fin-linha")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Exportar CSV" }));
    expect(baixarArquivo).toHaveBeenCalledWith("/api/a-receber.csv?contratante=sinfra", "em-aberto-sinfra-2026-12-04.csv", expect.any(Function));
  });

  it("o número do alto é o total e os anos que o servidor mandou, sem somar de novo na tela", async () => {
    const r = emAberto({ em_aberto_centavos: 12345600, por_ano: { 2025: 2345600, 2026: 10000000 } });
    abrir("/financeiro", "engenharia", { aberto: r });
    await screen.findByRole("region", { name: "Notas em aberto" });
    const n = screen.getByRole("region", { name: "Números" });
    expect(texto(n)).toContain("R$ 123.456,00");
    expect(texto(n)).toContain("2025: R$ 23.456,00");
    // no recorte de um contratante, o total e os anos do grupo dele, como o servidor os mandou
    cleanup();
    const r2 = emAberto();
    const sinfra = r2.contratantes!.find(g => g.chave === "sinfra")!;
    sinfra.em_aberto_centavos = 7654300;
    abrir("/financeiro?contratante=sinfra", "engenharia", { aberto: r2 });
    await screen.findByRole("region", { name: "Notas em aberto" });
    expect(texto(screen.getByRole("region", { name: "Números" }))).toContain("R$ 76.543,00");
  });

  it("o CSV conta no À parte também as notas sem atualização do RM", async () => {
    const r = emAberto();
    const sinfra = r.contratantes!.find(g => g.chave === "sinfra")!;
    sinfra.a_parte = { ...sinfra.a_parte, sem_atualizacao: { desde: "2026-09-03", valor_centavos: 800000, quantidade: 2 } };
    abrir("/financeiro?contratante=sinfra", "engenharia", { aberto: r });
    fireEvent.click(await screen.findByRole("button", { name: "Exportar CSV" }));
    expect(await screen.findByText("Baixado: em-aberto-sinfra-2026-12-04.csv")).toBeTruthy();
    expect(texto(document.querySelector(".k-toast-pilha"))).toContain("SINFRA · 2 notas, mais 3 À parte, marcadas como fora do total");
  });

  it("o contratante que não existe entra como ele mesmo, com zero, e o vazio leva de volta a todos", async () => {
    abrir("/financeiro?contratante=detran-xx");
    const chips = await screen.findByRole("group", { name: "Contratante" });
    expect(within(chips).getByRole("button", { name: /detran-xx/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Nenhuma nota em aberto de detran-xx.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Números" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver todos os contratantes" }));
    expect(endereco()).toBe("/financeiro");
  });

  it("com mais de sete contratantes, o filtro é um seletor", async () => {
    const muitos: GrupoEmAberto[] = Array.from({ length: 8 }, (_, i) => ({
      contratante: `Órgão ${i + 1}`, chave: `orgao-${i + 1}`, quantidade: 1, em_aberto_centavos: 100000, por_ano: { 2026: 100000 },
      linhas: [linha({ medicao_id: 40 + i, valor_centavos: 100000 })], a_parte: aParteVazia() }));
    abrir("/financeiro", "engenharia", { aberto: emAberto({ contratantes: muitos, a_parte: aParteVazia() }) });
    const gatilho = await screen.findByRole("button", { name: /Contratante:/ });
    expect(screen.queryByRole("group", { name: "Contratante" })).toBeNull();
    expect(texto(gatilho)).toContain("Todos · 8");
    fireEvent.click(gatilho);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Contratante" })).getByRole("option", { name: "Órgão 3 · 1" }));
    expect(endereco()).toBe("/financeiro?contratante=orgao-3");
  });

  it("o filtro por obra lê o recorte da obra e diz quantas notas; remover volta ao Em aberto inteiro", async () => {
    const daObra = (c: string) => (c === "/api/a-receber?obra=7"
      ? emAberto({ obra: { contrato_id: 7, obra: "Ponte do Rio Exemplo", obra_numero: "OB-01" },
        contratantes: [{ ...emAberto().contratantes![0], linhas: [linha({ medicao_id: 11, valor_centavos: 15000000 })], quantidade: 1,
          em_aberto_centavos: 15000000, por_ano: { 2026: 15000000 }, a_parte: aParteVazia() }], a_parte: aParteVazia() })
      : emAberto());
    abrir("/financeiro?obra=7", "engenharia", { aberto: daObra });
    expect(texto(await screen.findByText(/Obra/, { selector: ".k-filtros__contagem" }))).toBe("Obra Ponte do Rio Exemplo · 1 nota");
    expect(screen.queryByRole("group", { name: "Contratante" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro de obra" }));
    expect(endereco()).toBe("/financeiro");
    await screen.findByRole("group", { name: "Contratante" });
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/a-receber?obra=7", "/api/a-receber"]);
  });

  it("a obra que não existe (404) diz que não foi encontrada", async () => {
    abrir("/financeiro?obra=999", "engenharia", { aberto: new ApiErro(404, "Contrato não encontrado") });
    expect(await screen.findByText("Obra não encontrada.")).toBeTruthy();
  });

  it("os vazios: nada em aberto; nada vinculado, mas notas à parte; a trava do cadastro", async () => {
    const zerado = (a_parte = aParteVazia()) => emAberto({ contratantes: [{ ...emAberto().contratantes![0], linhas: [], quantidade: 0,
      em_aberto_centavos: 0, por_ano: {}, a_parte }], a_parte, em_aberto_centavos: 0, quantidade: 0 });
    abrir("/financeiro", "engenharia", { aberto: zerado() });
    expect(await screen.findByText("Nenhuma nota em aberto: todos os valores cobrados foram recebidos.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Exportar CSV" })).toBeNull();
    cleanup();
    const soAParte = emAberto().a_parte!;
    abrir("/financeiro", "engenharia", { aberto: zerado(soAParte) });
    expect(await screen.findByText(/Nenhuma nota em aberto vinculada a medição. Há notas à parte/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "À parte, fora do total" })).toBeTruthy();
    cleanup();
    abrir("/financeiro", "engenharia", { aberto: emAberto({ total_a_receber_liberado: false }) });
    expect(await screen.findByText(/O Em aberto ainda não está liberado no cadastro/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Notas em aberto" })).toBeNull();
  });

  it("vindo do Fechamento (?vindo=), a parte do ano de origem fica destacada", async () => {
    abrir("/financeiro?vindo=2025");
    await screen.findByRole("region", { name: "Números" });
    expect(document.querySelector(".fin-vindo")?.textContent?.replace(/\s/g, " ")).toBe("2025: R$ 50.000,00");
    expect(screen.getByText(/O Fechamento de 2025 mostra somente a parte de 2025/)).toBeTruthy();
  });

  it("o CSV baixa o recorte e avisa o que veio nele; a falha oferece tentar de novo", async () => {
    abrir("/financeiro?contratante=sinfra");
    fireEvent.click(await screen.findByRole("button", { name: "Exportar CSV" }));
    expect(baixarArquivo).toHaveBeenCalledWith("/api/a-receber.csv?contratante=sinfra", "em-aberto-sinfra-2026-12-04.csv", expect.any(Function));
    expect(await screen.findByText("Baixado: em-aberto-sinfra-2026-12-04.csv")).toBeTruthy();
    expect(texto(document.querySelector(".k-toast-pilha"))).toContain("SINFRA · 2 notas, mais 1 À parte, marcada como fora do total");
    baixarArquivo.mockRejectedValueOnce(new ApiErro(503, "Banco de dados ocupado"));
    fireEvent.click(screen.getByRole("button", { name: "Exportar CSV" }));
    expect(screen.getByRole("button", { name: "Baixando…" }).getAttribute("aria-busy")).toBe("true");      // a mesma palavra das outras telas
    expect(texto(await screen.findByRole("alert"))).toContain("Não foi possível baixar. Banco de dados ocupado.");
    baixarArquivo.mockResolvedValueOnce("em-aberto-sinfra-2026-12-04.csv");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("Financeiro: Fechamento", () => {
  const numeros = () => screen.getByRole("region", { name: /^Números de / });
  const valores = () => [...numeros().querySelectorAll(".k-numero")].map(n => texto(n.querySelector(".k-numero__valor")));

  it("medições sem nota vinculada: Conferir leva o admin ao grupo da Conferência com o RM; os outros perfis não veem", async () => {
    const fech = fechamento({ cobertura: { 2026: { aprovado_centavos: 55000000, com_nota_centavos: 50000000, sem_nota_centavos: 5000000,
                                                   medicoes_sem_nota: 1, percentual: 91 } } });
    abrir("/financeiro/fechamento", "admin", { fech });
    expect((await screen.findByRole("link", { name: "Conferir" })).getAttribute("href")).toBe("/admin/conferencia?grupo=semnota");
    cleanup();
    abrir("/financeiro/fechamento", "engenharia", { fech });
    await screen.findByText(/sem nota vinculada/);
    expect(screen.queryByRole("link", { name: "Conferir" })).toBeNull();
  });

  it("os cinco números do ano mais novo; Ver as notas leva ao Em aberto com o ano destacado", async () => {
    abrir("/financeiro/fechamento");
    await screen.findByRole("region", { name: "Números de 2026" });
    expect([...numeros().querySelectorAll(".k-numero__rotulo")].map(r => (r.firstChild?.textContent ?? "").trim()))
      .toEqual(["Medido", "Aprovado", "Protocolado", "Recebido", "Em aberto"]);
    expect(valores()).toEqual(["R$ 600.000,00", "R$ 550.000,00", "R$ 300.000,00", "R$ 200.000,00", "R$ 100.000,00"]);
    fireEvent.click(screen.getByRole("button", { name: /Ver as notas/ }));
    expect(endereco()).toBe("/financeiro?vindo=2026");
  });

  it("o período troca o ano pelo endereço; o ano sem seguinte tem o passo desligado", async () => {
    abrir("/financeiro/fechamento");
    const periodo = await screen.findByRole("group", { name: "Ano" });
    expect(within(periodo).getByRole("button", { name: "Próximo ano" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(periodo).getByRole("button", { name: "Ano anterior" }));
    expect(endereco()).toBe("/financeiro/fechamento?ano=2025");
    await screen.findByRole("region", { name: "Números de 2025" });
    // 2025 não tem com quem comparar: a vista fica no lugar, desligada
    const comparar = within(screen.getByRole("group", { name: "Vista da tabela" })).getByRole("button", { name: /^Comparar com 2024/ });
    expect((comparar as HTMLButtonElement).disabled).toBe(true);
    expect(comparar.textContent).toContain("Sem dados de 2024 no sistema");
  });

  it("mês a mês: a competência atual marcada; o selo das medições sem protocolo abre o mês nelas", async () => {
    abrir("/financeiro/fechamento");
    await screen.findByRole("region", { name: "Números de 2026" });
    expect(screen.getByText("(competência atual)").closest("tr")!.textContent).toContain("Dezembro");
    const selo = screen.getByRole("button", { name: "Abrir novembro somente com as 1 medição sem protocolo" });
    expect(selo.textContent).toBe("1 sem protocolo");
    await act(async () => { fireEvent.click(selo); });
    expect(screen.getByRole("button", { name: "Fechar novembro" })).toBeTruthy();
    expect(screen.getByText("Aprovada, sem protocolo")).toBeTruthy();
    // dezembro, aberto, diz que está em análise no órgão
    fireEvent.click(screen.getByRole("button", { name: "Abrir dezembro" }));
    fireEvent.click(screen.getByRole("button", { name: "Abrir as medições de Ponte do Rio Exemplo" }));
    expect(screen.getByText("Em análise no órgão")).toBeTruthy();
  });

  it("a medição que ainda está com a Lotufo ou com o faturamento diz o passo, e não que está no órgão", async () => {
    const f = fechamento();
    const md = f.meses.at(-1)!.obras[0].medicoes[0];
    md.situacao = "no_passo"; md.passo = "Espelhos";
    abrir("/financeiro/fechamento", "engenharia", { fech: f });
    await screen.findByRole("region", { name: "Números de 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Abrir dezembro" }));
    fireEvent.click(screen.getByRole("button", { name: "Abrir as medições de Ponte do Rio Exemplo" }));
    expect(screen.getByText("No passo Espelhos")).toBeTruthy();
    expect(screen.queryByText("Em análise no órgão")).toBeNull();
  });

  it("o mês do endereço (?mes=, o atalho do Início) abre o ano dele, com o mês e as obras abertos", async () => {
    abrir("/financeiro/fechamento?mes=2025-11");
    await screen.findByRole("region", { name: "Números de 2025" });
    expect(screen.getByRole("button", { name: "Fechar novembro" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fechar as medições de Ponte do Rio Exemplo" })).toBeTruthy();
    // fechar o mês tira o mês do endereço
    fireEvent.click(screen.getByRole("button", { name: "Fechar novembro" }));
    expect(endereco()).toBe("/financeiro/fechamento?ano=2025");
  });

  it("o mês do endereço sem lançamento ganha a linha dele, com traços, e a página rola até ela", async () => {
    const f = fechamento();
    f.meses = f.meses.filter(m => m.competencia !== "2026-12");
    const rolou: string[] = [];
    const antes = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { rolou.push(this.id); };
    try {
      abrir("/financeiro/fechamento?mes=2026-12", "diretoria", { fech: f });
      await screen.findByRole("region", { name: "Números de 2026" });
    } finally { Element.prototype.scrollIntoView = antes; }
    const linhas = () => [...document.querySelectorAll(".fin-tabela-ano tbody tr")].map(texto);
    expect(linhas().at(-1)).toBe("Dezembro (competência atual)Nenhum lançamento—————");
    expect(rolou).toContain("fin-mes-2026-12");
    // sem o mês no endereço, a tabela continua só com os meses que têm lançamento
    cleanup();
    abrir("/financeiro/fechamento", "diretoria", { fech: f });
    await screen.findByRole("region", { name: "Números de 2026" });
    expect(linhas().some(l => l.startsWith("Dezembro"))).toBe(false);
  });

  it("comparar: a competência atual parcial, sem variação; o acumulado até o último mês encerrado e o ano inteiro", async () => {
    abrir("/financeiro/fechamento");
    await screen.findByRole("region", { name: "Números de 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Comparar com 2025" }));
    expect(endereco()).toBe("/financeiro/fechamento?vista=comparar");
    const t = within(screen.getByRole("region", { name: "Tabela de 2026" })).getByRole("table");
    const linhas = [...t.querySelectorAll("tbody tr")].map(texto);
    expect(linhas.find(l => l.startsWith("Dezembro"))).toContain("parcial");
    expect(linhas.find(l => l.startsWith("Dezembro"))).toMatch(/—$/);
    const pe = [...t.querySelectorAll("tfoot tr")].map(texto);
    expect(pe[0]).toMatch(/^Até novembro/);
    expect(pe[1]).toMatch(/^Ano/);
    // a métrica troca pelo seletor
    fireEvent.click(screen.getByRole("button", { name: /Métrica:/ }));
    fireEvent.click(screen.getByRole("option", { name: "Protocolado" }));
    expect(endereco()).toBe("/financeiro/fechamento?vista=comparar&metrica=prot");
  });

  it("a linha Ano do comparar é o total do ano que o servidor mandou", async () => {
    const f = fechamento();
    f.por_ano["2026"] = { ...f.por_ano["2026"], medido_centavos: 98765400 };
    abrir("/financeiro/fechamento?vista=comparar", "engenharia", { fech: f });
    const t = within(await screen.findByRole("region", { name: "Tabela de 2026" })).getByRole("table");
    const ano = [...t.querySelectorAll("tfoot tr")].map(texto).find(l => l.startsWith("Ano"));
    expect(ano).toContain("R$ 987.654,00");
  });

  it("sem atualização do RM: o selo da medição com o dia, a parte abaixo do em aberto do mês e no número do ano", async () => {
    const f = fechamento();
    const nov = f.meses.find(m => m.competencia === "2025-11")!;
    const sem = 5000000;
    const md = nov.obras[0].medicoes[0];
    Object.assign(md, { situacao: "sem_atualizacao", em_aberto_centavos: 0, sem_atualizacao_centavos: sem,
      notas: [{ nota_id: 1, numero: "111", sem_atualizacao_desde: "2026-09-03" }] });
    Object.assign(nov.obras[0], { em_aberto_centavos: 0, sem_atualizacao_centavos: sem });
    Object.assign(nov, { em_aberto_centavos: 0, sem_atualizacao_centavos: sem });
    f.por_ano["2025"] = { ...f.por_ano["2025"], em_aberto_centavos: 0, sem_atualizacao_centavos: sem };
    abrir("/financeiro/fechamento?mes=2025-11", "engenharia", { fech: f });
    const numeros = await screen.findByRole("region", { name: "Números de 2025" });
    expect(texto(numeros)).toContain("R$ 50.000,00 sem atualização do RM, fora do em aberto");
    const t = within(screen.getByRole("region", { name: "Tabela de 2025" })).getByRole("table");
    expect(within(t).getByText("Sem atualização do RM desde 03/09")).toBeTruthy();
    const linhaDoMes = [...t.querySelectorAll("tbody tr")].map(texto).find(l => l.startsWith("Novembro"));
    expect(linhaDoMes).toContain("R$ 50.000,00 sem atualização do RM");
    // a trava esconde a parte junto com o em aberto
    cleanup();
    abrir("/financeiro/fechamento?mes=2025-11", "engenharia", { fech: { ...f, total_a_receber_liberado: false } });
    await screen.findByRole("region", { name: "Números de 2025" });
    expect(screen.queryByText(/sem atualização do RM/)).toBeNull();
  });

  it("por contratante: a participação e o em aberto que leva às notas do contratante", async () => {
    abrir("/financeiro/fechamento?vista=contratantes");
    await screen.findByRole("region", { name: "Números de 2026" });
    expect(screen.getByRole("progressbar", { name: "Participação de SINFRA" }).textContent).toBe("83,3%");
    fireEvent.click(screen.getByRole("button", { name: /^R\$\s100\.000,00$/ }));
    expect(endereco()).toBe("/financeiro?contratante=sinfra&vindo=2026");
  });

  it("#1010 por contratante: o cabeçalho ordena; com a trava, Recebido e Em aberto não ordenam; a ordem fica ao trocar de ano", async () => {
    abrir("/financeiro/fechamento?vista=contratantes");
    await screen.findByRole("region", { name: "Números de 2026" });
    const nomes = () => [...document.querySelectorAll(".fin-tabela-ano tbody tr th")].map(th => th.textContent);
    expect(nomes()).toEqual(["SINFRA", "Prefeitura de Exemplo"]);
    fireEvent.click(screen.getByRole("button", { name: "Contratante" }));
    expect(endereco()).toBe("/financeiro/fechamento?vista=contratantes&ordem=contratante");
    expect(nomes()).toEqual(["Prefeitura de Exemplo", "SINFRA"]);
    fireEvent.click(screen.getByRole("button", { name: "Em aberto" }));
    expect(endereco()).toBe("/financeiro/fechamento?vista=contratantes&ordem=-aberto");
    expect(nomes()).toEqual(["SINFRA", "Prefeitura de Exemplo"]);
    fireEvent.click(screen.getByRole("button", { name: "Ano anterior" }));
    expect(endereco()).toContain("ordem=-aberto");
    cleanup();
    abrir("/financeiro/fechamento?vista=contratantes", "engenharia", { fech: fechamento({ total_a_receber_liberado: false }) });
    await screen.findByRole("region", { name: "Números de 2026" });
    expect(screen.getByRole("button", { name: "Medido" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recebido" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Em aberto" })).toBeNull();
  });

  it("a trava do cadastro: Recebido e Em aberto sem valor", async () => {
    abrir("/financeiro/fechamento", "engenharia", { fech: fechamento({ total_a_receber_liberado: false }) });
    expect(await screen.findByText(/Recebido e Em aberto ficam sem valor/)).toBeTruthy();
    expect(valores().slice(3)).toEqual(["—", "—"]);
    expect(screen.queryByRole("button", { name: /Ver as notas/ })).toBeNull();
  });

  it("o CSV do ano", async () => {
    abrir("/financeiro/fechamento?ano=2025");
    fireEvent.click(await screen.findByRole("button", { name: "Exportar CSV" }));
    expect(baixarArquivo).toHaveBeenCalledWith("/api/fechamento.csv?ano=2025", "fechamento-2025.csv", expect.any(Function));
    expect(await screen.findByText("Baixado: fechamento-2025.csv")).toBeTruthy();
  });

  it("enquanto lê, os cinco números zerados e o aviso para o leitor de tela", async () => {
    api.mockImplementation(() => new Promise(() => {}));
    window.history.replaceState(null, "", "/financeiro/fechamento");
    render(<ProvedorMensagens><Pagina perfil="engenharia" /></ProvedorMensagens>);
    expect(screen.getByRole("status").textContent).toBe("Carregando o Fechamento");
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/fechamento"));
  });
});

describe("Financeiro com a resposta de antes (memoria.ts)", () => {
  afterEach(() => esquecer());
  const reabrir = (url: string) => {
    window.history.replaceState(null, "", url);
    render(<ProvedorMensagens><Pagina perfil="engenharia" /></ProvedorMensagens>);
  };

  it.each([
    ["Em aberto", "/financeiro", "/api/a-receber", () => emAberto(), "Notas em aberto"],
    ["Em aberto de uma obra", "/financeiro?obra=7", "/api/a-receber?obra=7", () => emAberto(), "Notas em aberto"],
    ["Fechamento", "/financeiro/fechamento", "/api/fechamento", () => fechamento(), "Números de 2026"],
  ])("%s: volta com os valores na tela antes de o servidor responder, e pergunta de novo", async (_aba, url, caminho, dados, bloco) => {
    await jaLidas({ [caminho]: dados() });
    api.mockImplementation(calado);
    expect(piscouEsqueleto(() => reabrir(url))).toBe(false);
    expect(screen.getByRole("region", { name: bloco })).toBeTruthy();
    expect(api.mock.calls.map(c => c[0])).toEqual([caminho]);
  });

  it("a conferência que falha aparece, no lugar dos valores de antes", async () => {
    await jaLidas({ "/api/a-receber": emAberto() });
    api.mockRejectedValue(new Error("caiu"));
    reabrir("/financeiro");
    expect(await screen.findByText("Não foi possível carregar o Em aberto.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Notas em aberto" })).toBeNull();
  });

  it.each([
    ["Em aberto", "/financeiro", "/api/a-receber", () => emAberto()],
    ["Fechamento", "/financeiro/fechamento", "/api/fechamento", () => fechamento()],
  ])("%s: Exportar CSV espera a conferência, para o arquivo e a tela não discordarem", async (_aba, url, caminho, dados) => {
    await jaLidas({ [caminho]: dados() });
    let responder: (d: unknown) => void = () => {};
    api.mockImplementation(() => new Promise(ok => { responder = ok; }));
    reabrir(url);
    const exportar = () => screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement;
    expect(exportar().disabled).toBe(true);
    await act(async () => { responder(dados()); });
    expect(exportar().disabled).toBe(false);
  });

  it("a conferência do Fechamento que falha aparece, no lugar dos valores de antes", async () => {
    await jaLidas({ "/api/fechamento": fechamento() });
    api.mockRejectedValue(new Error("caiu"));
    reabrir("/financeiro/fechamento");
    expect(await screen.findByText("Não foi possível carregar o Fechamento.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Números de 2026" })).toBeNull();
  });
});

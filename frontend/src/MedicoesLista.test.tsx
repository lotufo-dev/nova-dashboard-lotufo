import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinhaDaLista, ListaMedicoes } from "./listaMedicoes";
import type { Usuario } from "./Login";
import MedicoesLista from "./MedicoesLista";
import type { ObraResumo, SerieObra } from "./resumoMedicoes";
import { ir, useRota } from "./rota";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));
// o formulário de iniciar é a Nova planilha/carta, que tem teste próprio; aqui importa que é ELE que abre, na obra e na competência
vi.mock("./PlanilhaCarta", async (original) => ({
  ...(await original<typeof import("./PlanilhaCarta")>()),
  NovaPlanilhaCarta: ({ contratoId, inicial }: { contratoId: number; inicial?: { competencia?: string } }) => (
    <div data-nova-planilha={contratoId} data-competencia={inicial?.competencia} />
  ),
}));

// Obras, medições e valores inventados. A resposta é a de GET /api/medicoes/lista (`fila_medicoes.lista`).
const usuario = { id: 1, nome: "Pessoa da Engenharia", email: "eng@exemplo.com.br", perfil: "admin" } as Usuario;
const SERIE: SerieObra = { aberta_id: null, aberta_numero: null, aberta_passo: null, ultima: null, prevista_id: null, prevista_numero: null,
  prevista_competencia: null };
const obraDoIniciar: ObraResumo = { contrato_id: 1, obra: "Sede Alfa", contratante: "SINFRA", orgao_sub: null, aberta: false, prevista_id: null,
  projeto: null, encerramento: false, ultima: null, ha_dias: null, prevista: null, proxima: 1, proxima_tipo: "execucao", sem_no_mes: true,
  ultima_medicao: null, execucao: SERIE };

const NOMES = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota"];
const QUEM = [null, "lotufo", "orgao", "lotufo", "faturamento", "lotufo"] as const;
/** `passo`: 0 = não iniciada; 1 a 5 = o passo da vez; 6 = nota enviada. */
function linha(id: number, obra: string, passo: number, pedido: number | null, aprovado: number | null, extra: Partial<LinhaDaLista> = {}): LinhaDaLista {
  const ha = pedido !== null && aprovado !== null;
  return {
    contrato_id: id, obra, contratante: "SINFRA", medicao_id: passo === 0 ? null : id * 10, medicao_ids: passo === 0 ? [] : [id * 10],
    medicao: passo === 0 ? null : `${id}ª medição`, competencia: "2026-10",
    situacao: passo <= 1 ? "pendente" : passo <= 5 ? "enviada" : "aprovada", com_quem: passo >= 1 && passo <= 5 ? QUEM[passo] : null,
    passo: { numero: passo, nome: passo >= 1 && passo <= 5 ? NOMES[passo - 1] : null, posicao: passo >= 1 && passo <= 5 ? passo : null, total: 5 },
    passos: NOMES.map((nome, i) => ({ numero: i + 1, nome, situacao: i + 1 < passo ? "feito" : i + 1 === passo ? "atual" : "futuro" })),
    nota_enviada_em: null,
    pedido_centavos: pedido, aprovado_centavos: aprovado, aprovado_com_pedido_centavos: ha ? aprovado : null, pedido_do_aprovado_centavos: ha ? pedido : null,
    abaixo_do_pedido_centavos: ha ? Math.max(0, pedido - aprovado) : null, acima_do_pedido_centavos: ha ? Math.max(0, aprovado - pedido) : null,
    ...extra,
  };
}
const LISTA: ListaMedicoes = {
  hoje: "2026-11-30", mes: "2026-10", obras: [obraDoIniciar],
  numeros: { pendentes: 2, enviadas: 3, aprovadas: 2, anteriores: 1 },
  linhas: [
    linha(1, "Sede Alfa", 0, null, null),
    linha(4, "Maternidade Beta", 1, 41238055, null, { contratante: "Pref. de Exemplo" }),
    linha(12, "Rodovia Gama", 2, 128465040, null),
    linha(21, "Hospital Delta", 3, 47800000, 47156030, { contratante: "SES-MT" }),
    linha(6, "Estações Épsilon", 4, 74200000, 74200000),
    linha(11, "Trincheira Zeta", 6, 88431020, 88431020, { nota_enviada_em: "2026-11-27" }),
    linha(10, "Pavimentação Eta", 6, 55987015, 56211075, { nota_enviada_em: "2025-12-17", medicao: "10ª medição e reajuste", medicao_ids: [100, 101] }),
  ],
  anteriores: [linha(18, "Rodovia Teta", 2, 60211580, null, { competencia: "2026-09" })],
};

function responder(lista: Partial<ListaMedicoes> = {}) {
  api.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/medicoes/lista")) return { ...LISTA, mes: url.split("mes=")[1] ?? LISTA.mes, ...lista };
    if (url.endsWith("/espelho")) return { regra: { situacao: "ativa" } };
    throw new Error(`rota inesperada: ${url}`);
  });
}

/** A tela como o App a monta: a aba vem do caminho e os filtros, da busca do endereço. */
function Tela({ perfil = "admin" as Usuario["perfil"] }) {
  const { rota, busca } = useRota();
  return <MedicoesLista usuario={{ ...usuario, perfil }} aba={rota.tela === "medicoes" ? rota.aba : undefined} busca={busca} ir={ir} />;
}
async function abrir(endereco = "/medicoes", perfil: Usuario["perfil"] = "admin") {
  window.history.replaceState(null, "", endereco);
  render(<Tela perfil={perfil} />);
  return await screen.findByRole("table", { name: "Medições" });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
const obras = (tabela: HTMLElement) => within(tabela).getAllByRole("rowheader").map(c => c.textContent);
const linhaDa = (tabela: HTMLElement, nome: string) => within(tabela).getByRole("link", { name: nome }).closest("tr") as HTMLElement;
const abas = () => within(screen.getByRole("group", { name: "Situação" })).getAllByRole("button");

describe("Medições na identidade TA (#923)", () => {
  // só a data é falsa (os timers reais seguem): a competência em trabalho é o mês anterior ao de hoje
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    responder();
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); api.mockReset(); apiForm.mockReset(); });

  it("abre na competência em trabalho: a linha do título, os três cartões de quantidade e a lista com as sete colunas", async () => {
    const tabela = await abrir();
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/lista?mes=2026-10");
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Medições de outubro de 2026");
    const cartao = (nome: string) => texto(screen.getByText(nome, { selector: ".ta-numero__rotulo" }).closest("section"));
    expect([cartao("Pendentes"), cartao("Enviadas"), cartao("Aprovadas")]).toEqual(["2Pendentes", "3Enviadas", "2Aprovadas"]);
    expect(within(tabela).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Obra", "Medição", "Passo", "Protocolado", "Aprovado", "Situação", "Ação"]);
    // a ordem é a do servidor, e os números dos cartões também: a tela não conta nem ordena
    expect(obras(tabela)).toEqual(LISTA.linhas.map(l => l.obra));
    expect(abas().map(a => [texto(a), a.getAttribute("aria-pressed")])).toEqual([["Todas", "true"], ["Pendentes", "false"],
      ["Enviadas", "false"], ["Aprovadas", "false"], ["Meses anteriores1", "false"]]);
    // sem valor em reais nos cartões, sem a coluna "Parada há" e sem link para o quadro do mês
    expect(document.querySelector(".ta-med__cartoes")?.textContent).not.toContain("R$");
    expect(screen.queryByRole("link", { name: /Quadro/ })).toBeNull();
  });

  it("a linha: obra, medição, passo com a barra de cinco, protocolado, aprovado, o selo da situação e o Continuar no passo da vez", async () => {
    const tabela = await abrir();
    const gama = linhaDa(tabela, "Rodovia Gama");
    expect(within(gama).getByRole("link", { name: "Rodovia Gama" }).getAttribute("href")).toBe("/obras/12/medicoes");
    const celulas = within(gama).getAllByRole("cell");
    expect(celulas.map(c => texto(c))).toEqual(["12ª medição", "Análise do órgão, passo 2 de 5", "R$ 1.284.650,40", "—", "Enviada", "Continuar"]);
    expect([...celulas[1].querySelectorAll(".ta-med__passos i")].map(i => i.className)).toEqual(["ta-med__passo--feito", "ta-med__passo--atual", "", "", ""]);
    expect(celulas[1].querySelector(".ta-med__passos")?.getAttribute("aria-hidden")).toBe("true");
    expect(celulas[4].querySelector(".ta-selo")?.className).toBe("ta-selo ta-selo--p ta-selo--info");
    const continuar = within(gama).getByRole("link", { name: "Continuar: 12ª medição de Rodovia Gama" });
    expect(continuar.getAttribute("href")).toBe("/obras/12/medicoes/120#passo-2");
    expect(continuar.className).toBe("ta-btn-cheio");
    // pendente em âmbar, aprovada em verde; o azul de ação não pinta situação
    expect(linhaDa(tabela, "Maternidade Beta").querySelector("td .ta-selo")?.className).toBe("ta-selo ta-selo--p ta-selo--alerta");
    expect(texto(within(linhaDa(tabela, "Maternidade Beta")).getAllByRole("cell")[1])).toBe("Planilha e carta, passo 1 de 5");
  });

  it("a aprovada diz a nota enviada com o dia (com o ano quando não é o de hoje) e a barra toda feita; a lista não fala de pagamento", async () => {
    const tabela = await abrir();
    const zeta = within(linhaDa(tabela, "Trincheira Zeta")).getAllByRole("cell");
    expect(texto(zeta[1])).toBe("Nota enviada 27/11, os 5 passos feitos");
    expect(zeta[1].querySelectorAll(".ta-med__passo--feito")).toHaveLength(5);
    expect(zeta[4].querySelector(".ta-selo")?.className).toBe("ta-selo ta-selo--p ta-selo--bom");
    expect(within(linhaDa(tabela, "Trincheira Zeta")).getByRole("link", { name: /Continuar/ }).getAttribute("href")).toBe("/obras/11/medicoes/110#passo-6");
    const eta = within(linhaDa(tabela, "Pavimentação Eta")).getAllByRole("cell");
    expect([texto(eta[0]), texto(eta[1])]).toEqual(["10ª medição e reajuste", "Nota enviada 17/12/2025, os 5 passos feitos"]);
    expect(tabela.textContent).not.toMatch(/Pagamento|Recebid|Parada/);
  });

  it("o aprovado leva o selo do percentual contra o protocolado: vermelho para baixo, verde para cima, e a diferença em reais na dica", async () => {
    const tabela = await abrir();
    const selo = (obra: string) => within(linhaDa(tabela, obra)).getAllByRole("cell")[3].querySelector(".ta-selo") as HTMLElement | null;
    // o órgão aprovou menos: 6.439,70 de 478.000,00 = 1,3%
    const menos = selo("Hospital Delta")!;
    expect(menos.className).toBe("ta-selo ta-selo--p ta-selo--ruim ta-selo--seta ta-selo--dica");
    const lido = (el: HTMLElement) => (el.getAttribute("aria-label") ?? "").replace(/\s/g, " ");
    expect(lido(menos)).toBe("1,3% abaixo do protocolado, diferença de R$ 6.439,70");
    expect([menos.getAttribute("role"), menos.getAttribute("tabindex")]).toEqual(["img", "0"]);
    expect(texto(menos)).toBe("1,3%− R$ 6.439,70");
    expect(menos.querySelector(".ta-selo__dica")?.getAttribute("aria-hidden")).toBe("true");
    // aprovou mais: 2.240,60 de 559.870,15 = 0,4%
    const mais = selo("Pavimentação Eta")!;
    expect(mais.className).toContain("ta-selo--bom");
    expect(lido(mais)).toBe("0,4% acima do protocolado, diferença de R$ 2.240,60");
    expect(texto(mais.querySelector(".ta-selo__dica"))).toBe("+ R$ 2.240,60");
    // iguais: o valor, sem selo; sem aprovado, o traço
    expect(texto(within(linhaDa(tabela, "Estações Épsilon")).getAllByRole("cell")[3])).toBe("R$ 742.000,00");
    expect(selo("Estações Épsilon")).toBeNull();
    expect(selo("Rodovia Gama")).toBeNull();
  });

  it("quem diz se há diferença é o servidor: a que ele não conta (até R$ 0,05) não vira selo", async () => {
    responder({ linhas: [linha(6, "Estações Épsilon", 4, 74200005, 74200000, { abaixo_do_pedido_centavos: 0, acima_do_pedido_centavos: 0 })] });
    const tabela = await abrir();
    expect(tabela.querySelector(".ta-selo--seta")).toBeNull();
  });

  it("as abas da situação filtram a lista e vão para a busca do endereço; Meses anteriores tem endereço próprio e a coluna Competência", async () => {
    const tabela = await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Enviadas" }));
    expect(window.location.pathname + window.location.search).toBe("/medicoes?situacao=enviada");
    expect(obras(tabela)).toEqual(["Rodovia Gama", "Hospital Delta", "Estações Épsilon"]);
    expect(screen.getByRole("button", { name: "Enviadas" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(abas()[4]);
    expect(window.location.pathname + window.location.search).toBe("/medicoes/anteriores");
    expect(within(tabela).getAllByRole("columnheader").map(c => c.textContent)).toEqual(
      ["Obra", "Medição", "Competência", "Passo", "Protocolado", "Aprovado", "Situação", "Ação"]);
    expect(within(linhaDa(tabela, "Rodovia Teta")).getAllByRole("cell").map(c => texto(c)).slice(0, 3)).toEqual(
      ["18ª medição", "set/2026", "Análise do órgão, passo 2 de 5"]);
    expect(abas()[4].getAttribute("aria-pressed")).toBe("true");
    // voltar a Todas tira a aba do caminho e a situação da busca
    fireEvent.click(screen.getByRole("button", { name: "Todas" }));
    expect(window.location.pathname + window.location.search).toBe("/medicoes");
    expect(obras(tabela)).toHaveLength(7);
  });

  it("os endereços abrem a aba: /medicoes/anteriores e ?situacao=", async () => {
    const tabela = await abrir("/medicoes/anteriores?mes=2026-10");
    expect(obras(tabela)).toEqual(["Rodovia Teta"]);
    cleanup();
    const outra = await abrir("/medicoes?situacao=aprovada");
    expect(obras(outra)).toEqual(["Trincheira Zeta", "Pavimentação Eta"]);
    expect(screen.getByRole("button", { name: "Aprovadas" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("a busca por obra não diferencia acento; sem resultado, uma linha curta", async () => {
    const tabela = await abrir();
    const campo = screen.getByRole("searchbox", { name: "Buscar obra" });
    fireEvent.change(campo, { target: { value: "estacoes" } });
    expect(obras(tabela)).toEqual(["Estações Épsilon"]);
    fireEvent.change(campo, { target: { value: "nada disso" } });
    expect(within(tabela).queryAllByRole("rowheader")).toHaveLength(0);
    expect(within(tabela).getByRole("cell", { name: "Nenhuma medição." }).getAttribute("colspan")).toBe("7");
  });

  it("o filtro: com quem está e contratante, com a quantidade no botão; fecha com Esc (o foco volta ao botão) e com o clique fora", async () => {
    const tabela = await abrir();
    const botao = screen.getByRole("button", { name: "Filtrar" });
    const painel = document.getElementById(botao.getAttribute("aria-controls")!) as HTMLElement;
    expect([botao.getAttribute("aria-expanded"), painel.hidden]).toEqual(["false", true]);
    fireEvent.click(botao);
    expect([botao.getAttribute("aria-expanded"), painel.hidden]).toEqual(["true", false]);
    expect(within(within(painel).getByRole("group", { name: "Com quem está" })).getAllByRole("checkbox").map(c => c.closest("label")?.textContent))
      .toEqual(["Lotufo", "Faturamento", "Órgão"]);
    // os contratantes do mês e dos meses anteriores, em ordem alfabética
    expect(within(within(painel).getByRole("group", { name: "Contratante" })).getAllByRole("checkbox").map(c => c.closest("label")?.textContent))
      .toEqual(["Pref. de Exemplo", "SES-MT", "SINFRA"]);
    fireEvent.click(within(painel).getByRole("checkbox", { name: "Órgão" }));
    expect(obras(tabela)).toEqual(["Rodovia Gama"]);
    fireEvent.click(within(painel).getByRole("checkbox", { name: "Lotufo" }));
    fireEvent.click(within(painel).getByRole("checkbox", { name: "SES-MT" }));
    expect(obras(tabela)).toEqual(["Hospital Delta"]);
    expect(new URLSearchParams(window.location.search).get("quem")).toBe("orgao;lotufo");
    expect(new URLSearchParams(window.location.search).get("contratante")).toBe("SES-MT");
    const comConta = screen.getByRole("button", { name: "Filtrar, 3 filtros ativos" });
    expect(comConta.querySelector(".ta-conta")?.textContent).toBe("3");
    // Esc fecha e devolve o foco ao botão
    fireEvent.keyDown(document, { key: "Escape" });
    expect(painel.hidden).toBe(true);
    expect(document.activeElement).toBe(comConta);
    // o clique fora fecha; o de dentro não
    fireEvent.click(comConta);
    fireEvent.mouseDown(painel);
    expect(painel.hidden).toBe(false);
    fireEvent.mouseDown(tabela);
    expect(painel.hidden).toBe(true);
    // limpar tira os dois filtros do endereço e a quantidade do botão
    fireEvent.click(comConta);
    fireEvent.click(within(painel).getByRole("button", { name: "Limpar filtros" }));
    expect(window.location.search).toBe("");
    expect(obras(tabela)).toHaveLength(7);
    expect(screen.getByRole("button", { name: "Filtrar" }).querySelector(".ta-conta")).toBeNull();
  });

  it("o painel do filtro abre à direita do botão; se assim sai da tela pela esquerda, abre à esquerda dele", async () => {
    await abrir();
    const botao = screen.getByRole("button", { name: "Filtrar" });
    const painel = document.getElementById(botao.getAttribute("aria-controls")!) as HTMLElement;
    const com = (left: number) => { painel.getBoundingClientRect = () => ({ left }) as DOMRect; };
    com(1131);
    fireEvent.click(botao);
    expect(painel.dataset.lado).toBe("direita");
    fireEvent.click(botao);
    com(-129);
    fireEvent.click(botao);
    expect([painel.hidden, painel.dataset.lado]).toEqual([false, "esquerda"]);
  });

  it("o foco que sai do filtro pelo teclado fecha o painel; o que anda dentro dele, não", async () => {
    await abrir();
    const botao = screen.getByRole("button", { name: "Filtrar" });
    const painel = document.getElementById(botao.getAttribute("aria-controls")!) as HTMLElement;
    fireEvent.click(botao);
    const caixas = within(painel).getAllByRole("checkbox");
    fireEvent.blur(botao, { relatedTarget: caixas[0] });
    fireEvent.blur(caixas[0], { relatedTarget: caixas[1] });
    fireEvent.blur(caixas[1], { relatedTarget: null });
    expect(painel.hidden).toBe(false);
    fireEvent.blur(within(painel).getByRole("button", { name: "Limpar filtros" }), { relatedTarget: screen.getByRole("searchbox") });
    expect(painel.hidden).toBe(true);
    // o botão diz o estado do painel, sem anunciar um menu
    expect([botao.getAttribute("aria-expanded"), botao.hasAttribute("aria-haspopup")]).toEqual(["false", false]);
  });

  it("sem base positiva (o reajuste negativo) o selo escreve a diferença em reais, sem percentual", async () => {
    responder({ linhas: [linha(8, "Rodovia Capa", 4, -50000, -60000, { medicao: "Reajuste da 8ª medição", abaixo_do_pedido_centavos: 10000,
      acima_do_pedido_centavos: 0 })] });
    const tabela = await abrir();
    const selo = within(linhaDa(tabela, "Rodovia Capa")).getAllByRole("cell")[3].querySelector(".ta-selo") as HTMLElement;
    expect(selo.className).toBe("ta-selo ta-selo--p ta-selo--ruim ta-selo--seta");
    expect([texto(selo), (selo.getAttribute("aria-label") ?? "").replace(/\s/g, " ")]).toEqual(["R$ 100,00", "R$ 100,00 abaixo do protocolado"]);
  });

  it("o filtro que veio no endereço vale ao abrir, e acompanha a troca de aba", async () => {
    const tabela = await abrir("/medicoes?quem=lotufo&contratante=SES-MT");
    expect(obras(tabela)).toEqual(["Hospital Delta"]);
    fireEvent.click(abas()[4]);
    expect(window.location.pathname).toBe("/medicoes/anteriores");
    expect(new URLSearchParams(window.location.search).get("contratante")).toBe("SES-MT");
    expect(within(tabela).getByRole("cell", { name: "Nenhuma medição." }).getAttribute("colspan")).toBe("8");
  });

  it("as setas trocam a competência, que fica no endereço; a em trabalho não entra nele", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    expect(window.location.search).toBe("?mes=2026-09");
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Medições de setembro de 2026");
    await waitFor(() => expect(api.mock.calls.map(c => c[0])).toContain("/api/medicoes/lista?mes=2026-09"));
    await waitFor(() => expect(document.querySelector(".ta-med")?.getAttribute("aria-busy")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Mês seguinte" }));
    expect(window.location.search).toBe("");
    cleanup();
    await abrir("/medicoes?mes=2026-08");
    expect(api.mock.calls.at(-1)?.[0]).toBe("/api/medicoes/lista?mes=2026-08");
  });

  it("a resposta de um mês que chega depois da troca não entra na tela, e o Continuar da obra sem medição espera o mês certo", async () => {
    const pendentes: Record<string, (d: ListaMedicoes) => void> = {};
    api.mockImplementation((url: string) => {
      const mes = url.split("mes=")[1];
      if (mes === "2026-10") return Promise.resolve({ ...LISTA, mes });
      return new Promise<ListaMedicoes>(resolve => { pendentes[mes] = resolve; });
    });
    const tabela = await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));      // setembro: não respondeu ainda
    await waitFor(() => expect(pendentes["2026-09"]).toBeDefined());
    // a lista de outubro continua à vista, marcada como ocupada, e o Iniciar fica desligado: iniciaria no mês errado
    expect(document.querySelector(".ta-med")?.getAttribute("aria-busy")).toBe("true");
    expect((within(linhaDa(tabela, "Sede Alfa")).getByRole("button", { name: /Continuar/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));      // agosto
    await waitFor(() => expect(pendentes["2026-08"]).toBeDefined());
    pendentes["2026-08"]({ ...LISTA, mes: "2026-08", linhas: [linha(30, "Obra de Agosto", 2, 100, null)] });
    await waitFor(() => expect(obras(tabela)).toEqual(["Obra de Agosto"]));
    // setembro chega atrasada: é descartada
    pendentes["2026-09"]({ ...LISTA, mes: "2026-09", linhas: [linha(31, "Obra de Setembro", 2, 100, null)] });
    await new Promise(r => setTimeout(r, 0));
    expect(obras(tabela)).toEqual(["Obra de Agosto"]);
    expect(document.querySelector(".ta-med")?.getAttribute("aria-busy")).toBeNull();
  });

  it("falha ao trocar de mês: o aviso aparece e a lista que estava na tela continua", async () => {
    const tabela = await abrir();
    api.mockRejectedValue(new Error("falhou"));
    fireEvent.click(screen.getByRole("button", { name: "Mês seguinte" }));
    expect(texto(await screen.findByRole("alert"))).toContain("Não foi possível ler as medições");
    expect(obras(tabela)).toHaveLength(7);
    expect((within(linhaDa(tabela, "Sede Alfa")).getByRole("button", { name: /Continuar/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("voltar e avançar do navegador trocam a aba, porque ela vem do endereço", async () => {
    const tabela = await abrir();
    fireEvent.click(abas()[4]);
    expect(obras(tabela)).toEqual(["Rodovia Teta"]);
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe("/medicoes"));
    await waitFor(() => expect(obras(tabela)).toHaveLength(7));
    expect(screen.getByRole("button", { name: "Todas" }).getAttribute("aria-pressed")).toBe("true");
    window.history.forward();
    await waitFor(() => expect(obras(tabela)).toEqual(["Rodovia Teta"]));
  });

  it("na obra sem medição o Continuar abre o Iniciar, na competência da tela, fora da raiz da identidade nova", async () => {
    const tabela = await abrir();
    const alfa = linhaDa(tabela, "Sede Alfa");
    expect(within(alfa).getAllByRole("cell").map(c => texto(c))).toEqual(["—", "Não iniciada", "—", "—", "Pendente", "Continuar"]);
    expect(alfa.querySelectorAll(".ta-med__passos i")).toHaveLength(5);
    expect(alfa.querySelector(".ta-med__passo--atual, .ta-med__passo--feito")).toBeNull();
    fireEvent.click(within(alfa).getByRole("button", { name: "Continuar: Sede Alfa" }));
    const janela = await screen.findByRole("dialog");
    expect(within(janela).getByRole("heading", { name: "Sede Alfa · outubro de 2026" })).toBeTruthy();
    const form = await waitFor(() => { const f = janela.querySelector("[data-nova-planilha='1']"); expect(f).not.toBeNull(); return f as HTMLElement; });
    expect(form.dataset.competencia).toBe("2026-10");
    expect(janela.closest(".ta-med")).toBeNull();
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("quem só consulta vê a mesma lista: Continuar leva à página da medição, e a obra sem medição não tem botão", async () => {
    const tabela = await abrir("/medicoes", "diretoria");
    expect(obras(tabela)).toHaveLength(7);
    expect(within(linhaDa(tabela, "Rodovia Gama")).getByRole("link", { name: /Continuar/ }).getAttribute("href")).toBe("/obras/12/medicoes/120#passo-2");
    expect(within(linhaDa(tabela, "Sede Alfa")).queryByRole("button")).toBeNull();
    expect(texto(within(linhaDa(tabela, "Sede Alfa")).getAllByRole("cell")[5])).toBe("");
  });

  it("sem medição na competência: os cartões em zero e uma linha curta", async () => {
    responder({ linhas: [], anteriores: [], numeros: { pendentes: 0, enviadas: 0, aprovadas: 0, anteriores: 0 } });
    const tabela = await abrir();
    expect(within(tabela).getByRole("cell", { name: "Nenhuma medição." })).toBeTruthy();
    expect([...document.querySelectorAll(".ta-numero__valor")].map(v => v.textContent)).toEqual(["0", "0", "0"]);
    // a opção sem item continua na fileira, com zero; sem contratante na resposta, o filtro fica só com quem
    expect(texto(abas()[4])).toBe("Meses anteriores0");
    fireEvent.click(screen.getByRole("button", { name: "Filtrar" }));
    expect(screen.queryByRole("group", { name: "Contratante" })).toBeNull();
  });

  it("falha ao ler as medições: mensagem em português, sem a lista", async () => {
    api.mockRejectedValue(new Error("falhou"));
    window.history.replaceState(null, "", "/medicoes");
    render(<Tela />);
    // o erro cru ("falhou") não vai para a tela
    expect(texto(await screen.findByRole("alert"))).toBe("Não foi possível ler as medições: Algo deu errado. Tente de novo. Recarregue a página para tentar de novo.");
    expect(screen.queryByRole("table")).toBeNull();
  });
});

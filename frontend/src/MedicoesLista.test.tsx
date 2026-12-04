import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComQuem } from "./filaMedicoes";
import type { AtoDaLista, LinhaDaLista, ListaMedicoes, TomDaParada } from "./listaMedicoes";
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
const QUEM: (ComQuem | null)[] = ["lotufo", "lotufo", "orgao", "lotufo", "faturamento", "lotufo", null];
const ATO: (AtoDaLista | null)[] = ["iniciar_medicao", "enviar_planilha", null, "gerar_espelho", null, "enviar_nota", null];
const tom = (d: number | null): TomDaParada | null => d === null ? null : d >= 20 ? "ruim" : d >= 10 ? "alerta" : "neutro";
/** `passo`: 0 = não iniciada; 1 a 5 = o passo da vez; 6 = nota enviada (concluída). */
function linha(id: number, obra: string, passo: number, dias: number | null, pedido: number | null, aprovado: number | null,
               extra: Partial<LinhaDaLista> = {}): LinhaDaLista {
  const ha = pedido !== null && aprovado !== null;
  return {
    contrato_id: id, obra, obra_numero: null, contratante: "SINFRA", medicao_id: passo === 0 ? null : id * 10, medicao_ids: passo === 0 ? [] : [id * 10],
    medicao: passo === 0 ? null : `${id}ª medição`, competencia: "2026-10", com_quem: QUEM[passo],
    passo: { numero: passo, nome: passo >= 1 && passo <= 5 ? NOMES[passo - 1] : null, posicao: passo >= 1 && passo <= 5 ? passo : null, total: 5 },
    passos: NOMES.map((nome, i) => ({ numero: i + 1, nome, situacao: i + 1 < passo ? "feito" : i + 1 === passo ? "atual" : "futuro" })),
    parada: passo === 0 || passo === 6 ? null : { dias_uteis: dias, desde: null, tom: tom(dias) },
    acao: ATO[passo], nota_enviada_em: null,
    pedido_centavos: pedido, aprovado_centavos: aprovado, aprovado_com_pedido_centavos: ha ? aprovado : null, pedido_do_aprovado_centavos: ha ? pedido : null,
    abaixo_do_pedido_centavos: ha ? Math.max(0, pedido - aprovado) : null, acima_do_pedido_centavos: ha ? Math.max(0, aprovado - pedido) : null,
    ...extra,
  };
}
const LOTUFO = [
  linha(41, "Corredor Iota", 3, 22, 87139025, 86800410, { competencia: "2026-09", obra_numero: "041/2025", obra: "041/2025 · Corredor Iota" }),
  linha(21, "Hospital Delta", 3, 12, 47800000, 47156030, { contratante: "SES-MT" }),
  linha(4, "Maternidade Beta", 1, 6, 41238055, null, { contratante: "Pref. de Exemplo" }),
  linha(44, "Terminais Kapa", 5, 1, 65512075, 65512075),
  linha(1, "Sede Alfa", 0, null, null, null),
];
const LISTA: ListaMedicoes = {
  hoje: "2026-12-01", em_trabalho: "2026-11", obras: [obraDoIniciar],
  limites: { dias_alerta: 10, dias_ruim: 20 },
  numeros: { abertas: 8, com: { lotufo: 5, faturamento: 1, orgao: 2 }, concluidas: 2 },
  grupos: [
    { com_quem: "lotufo", linhas: LOTUFO },
    { com_quem: "faturamento", linhas: [linha(6, "Estações Épsilon", 4, 3, 74200000, 74200000)] },
    { com_quem: "orgao", linhas: [linha(12, "Rodovia Gama", 2, 48, 128465040, null, { competencia: "2026-08" }), linha(17, "Estações Lambda", 2, 4, 96321000, null)] },
  ],
  concluidas: [
    linha(11, "Trincheira Zeta", 6, null, 88431020, 88431020, { nota_enviada_em: "2026-12-01" }),
    linha(10, "Pavimentação Eta", 6, null, 55987015, 56211075, { nota_enviada_em: "2026-12-01", medicao: "10ª medição e reajuste", medicao_ids: [100, 101],
      contratante: "MTPAR" }),
  ],
};

function responder(lista: Partial<ListaMedicoes> = {}) {
  api.mockImplementation(async (url: string) => {
    if (url === "/api/medicoes/lista") return { ...LISTA, ...lista };
    if (url.endsWith("/espelho")) return { regra: { situacao: "ativa" } };
    throw new Error(`rota inesperada: ${url}`);
  });
}

/** A tela como o App a monta: os filtros vêm da busca do endereço. */
function Tela({ perfil = "admin" as Usuario["perfil"] }) {
  const { busca } = useRota();
  return <MedicoesLista usuario={{ ...usuario, perfil }} busca={busca} ir={ir} />;
}
async function abrir(endereco = "/medicoes", perfil: Usuario["perfil"] = "admin") {
  window.history.replaceState(null, "", endereco);
  render(<Tela perfil={perfil} />);
  return await screen.findByRole("table", { name: "Em aberto" });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
const nomes = (tabela: HTMLElement) => within(tabela).queryAllByRole("rowheader").map(c => c.querySelector("a")?.textContent);
const linhaDa = (tabela: HTMLElement, nome: string) => within(tabela).getByRole("link", { name: nome }).closest("tr") as HTMLElement;
const celulas = (tabela: HTMLElement, nome: string) => within(linhaDa(tabela, nome)).getAllByRole("cell");

describe("Medições: uma fila sem mês, por quem age (#925)", () => {
  beforeEach(() => {
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    responder();
  });
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("abre sem mês: título, as vistas Fila e Quadro do mês, as seis colunas e os três grupos com a contagem", async () => {
    const tabela = await abrir();
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/lista");
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Medições");
    expect(screen.queryByRole("button", { name: /Mês anterior/ })).toBeNull();
    expect(document.querySelector(".ta-numero")).toBeNull();      // saem os três cartões
    const vistas = within(screen.getByRole("group", { name: "Vista" })).getAllByRole("button");
    expect(vistas.map(b => [texto(b), b.getAttribute("aria-pressed")])).toEqual([["Fila8", "true"], ["Quadro do mês", "false"], ["Resumo das medições", "false"]]);
    expect(within(tabela.querySelector("thead")!).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Medição", "Passo", "Parada há", "Pedido", "Aprovado", "Ação"]);
    const grupos = [...tabela.querySelectorAll("tr.ta-med__grupo th")].map(texto);
    expect(grupos).toEqual(["Com a Lotufo5a próxima ação é nossa", "Com o faturamento1emissão das notas", "Com o órgão2análise e boletim"]);
    // a ordem é a do servidor (a mais parada primeiro): a tela não ordena
    expect(nomes(tabela)).toEqual(["041/2025 · Corredor Iota", "Hospital Delta", "Maternidade Beta", "Terminais Kapa", "Sede Alfa",
      "Estações Épsilon", "Rodovia Gama", "Estações Lambda"]);
    expect(tabela.textContent).not.toMatch(/Situação|Protocolado|Pendente|Meses anteriores/);
  });

  it("a linha: o nome com o número em cinza, a medição e a competência, o passo com a barra, os dias, o pedido e o aprovado", async () => {
    const tabela = await abrir();
    const iota = linhaDa(tabela, "041/2025 · Corredor Iota");
    const cab = within(iota).getByRole("rowheader");
    expect(cab.querySelector(".nome-obra__numero")?.textContent).toBe("041/2025 ·");
    expect(texto(cab.querySelector(".ta-med__apoio"))).toBe("41ª medição · competência set/2026");
    // o nome leva à página da medição
    expect(within(cab).getByRole("link").getAttribute("href")).toBe("/obras/41/medicoes/410");
    const c = celulas(tabela, "041/2025 · Corredor Iota");
    expect(c.map(texto)).toEqual(["Espelhos, passo 3 de 5", "22 dias úteis", "R$ 871.390,25", expect.stringContaining("R$ 868.004,10"), "Conferir espelhos"]);
    expect([...c[0].querySelectorAll(".ta-med__passos i")].map(i => i.className)).toEqual(["ta-med__passo--feito", "ta-med__passo--feito", "ta-med__passo--atual", "", ""]);
    expect(c[0].querySelector(".ta-med__passos")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("o Parada há pinta pelo tom do servidor: cinza abaixo de 10, âmbar de 10 a 19, vermelho de 20 em diante", async () => {
    const tabela = await abrir();
    const dias = (nome: string) => celulas(tabela, nome)[1].querySelector(".ta-med__dias")?.className;
    expect(dias("041/2025 · Corredor Iota")).toBe("ta-med__dias ta-med__dias--ruim");
    expect(dias("Hospital Delta")).toBe("ta-med__dias ta-med__dias--alerta");
    expect(dias("Maternidade Beta")).toBe("ta-med__dias ta-med__dias--neutro");
    expect(texto(celulas(tabela, "Terminais Kapa")[1])).toBe("1 dia útil");
    expect(texto(celulas(tabela, "Sede Alfa")[1])).toBe("—");
  });

  it("botão só na linha da Lotufo, com o nome do ato, no passo da vez; faturamento e órgão aguardam, sem botão", async () => {
    const tabela = await abrir();
    const ato = (nome: string) => within(linhaDa(tabela, nome)).queryByRole("link", { name: /:/ });
    expect([ato("Hospital Delta")?.textContent, ato("Hospital Delta")?.getAttribute("href")]).toEqual(["Conferir espelhos", "/obras/21/medicoes/210#passo-3"]);
    expect(ato("Hospital Delta")?.getAttribute("aria-label")).toBe("Conferir espelhos: 21ª medição de Hospital Delta");
    expect(ato("Maternidade Beta")?.textContent).toBe("Enviar ao órgão");
    expect([ato("Terminais Kapa")?.textContent, ato("Terminais Kapa")?.className]).toEqual(["Enviar a nota", "ta-btn-cheio"]);
    expect(within(linhaDa(tabela, "Sede Alfa")).getByRole("button").textContent).toBe("Iniciar medição");
    for (const nome of ["Estações Épsilon", "Rodovia Gama", "Estações Lambda"]) {
      expect(texto(celulas(tabela, nome)[4])).toBe("Aguardando");
      expect(within(linhaDa(tabela, nome)).queryByRole("button")).toBeNull();
      expect(ato(nome)).toBeNull();
    }
  });

  it("o aprovado leva o selo do percentual contra o pedido, com a diferença em reais na dica; iguais, sem selo", async () => {
    const tabela = await abrir();
    const selo = (nome: string) => celulas(tabela, nome)[3].querySelector(".ta-selo") as HTMLElement | null;
    const menos = selo("Hospital Delta")!;
    expect(menos.className).toBe("ta-selo ta-selo--p ta-selo--ruim ta-selo--seta ta-selo--dica");
    expect((menos.getAttribute("aria-label") ?? "").replace(/\s/g, " ")).toBe("1,3% abaixo do pedido, diferença de R$ 6.439,70");
    expect(selo("Estações Épsilon")).toBeNull();
    expect(texto(celulas(tabela, "Rodovia Gama")[3])).toBe("—");
  });

  it("as concluídas no mês ficam numa linha recolhida no fim; abrir mostra a nota enviada com o dia e sem ação", async () => {
    const tabela = await abrir();
    const botao = within(tabela).getByRole("button", { name: /Concluídas no mês/ });
    expect(texto(botao)).toBe("Concluídas no mês · 2com a nota enviada ao órgão");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(within(tabela).queryByRole("link", { name: "Trincheira Zeta" })).toBeNull();
    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const zeta = celulas(tabela, "Trincheira Zeta");
    expect(zeta.map(texto)).toEqual(["Nota enviada 01/12, os 5 passos feitos", "—", "R$ 884.310,20", "R$ 884.310,20", ""]);
    expect(zeta[0].querySelectorAll(".ta-med__passo--feito")).toHaveLength(5);
    expect(texto(linhaDa(tabela, "Pavimentação Eta").querySelector(".ta-med__apoio"))).toBe("10ª medição e reajuste · competência out/2026");
    fireEvent.click(botao);
    expect(within(tabela).queryByRole("link", { name: "Trincheira Zeta" })).toBeNull();
  });

  it("a vista Quadro do mês leva ao quadro, em endereço próprio", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Quadro do mês" }));
    expect(window.location.pathname).toBe("/medicoes/quadro");
  });

  it("a vista Resumo das medições leva à página do resumo, em endereço próprio", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Resumo das medições" }));
    expect(window.location.pathname).toBe("/resumo-medicoes");
  });

  it("a busca por obra não diferencia acento e vale para as concluídas; sem resultado, uma linha curta", async () => {
    const tabela = await abrir();
    const campo = screen.getByRole("searchbox", { name: "Buscar obra" });
    fireEvent.change(campo, { target: { value: "estacoes" } });
    expect(nomes(tabela)).toEqual(["Estações Épsilon", "Estações Lambda"]);
    expect([...tabela.querySelectorAll("tr.ta-med__grupo th")].map(th => th.firstChild?.textContent)).toEqual(["Com o faturamento", "Com o órgão"]);
    expect(within(tabela).queryByRole("button", { name: /Concluídas/ })).toBeNull();
    fireEvent.change(campo, { target: { value: "nada disso" } });
    expect(within(tabela).getByRole("cell", { name: "Nenhuma medição em aberto." }).getAttribute("colspan")).toBe("6");
  });

  it("o filtro: competência e contratante, no endereço, com a quantidade no botão; Esc fecha e devolve o foco", async () => {
    const tabela = await abrir();
    const botao = screen.getByRole("button", { name: "Filtrar" });
    const painel = document.getElementById(botao.getAttribute("aria-controls")!) as HTMLElement;
    fireEvent.click(botao);
    const opcoes = (grupo: string) => within(within(painel).getByRole("group", { name: grupo })).getAllByRole("checkbox").map(c => c.closest("label")?.textContent);
    expect(opcoes("Competência")).toEqual(["out/2026", "set/2026", "ago/2026"]);
    expect(opcoes("Contratante")).toEqual(["MTPAR", "Pref. de Exemplo", "SES-MT", "SINFRA"]);
    fireEvent.click(within(painel).getByRole("checkbox", { name: "set/2026" }));
    fireEvent.click(within(painel).getByRole("checkbox", { name: "ago/2026" }));
    expect(nomes(tabela)).toEqual(["041/2025 · Corredor Iota", "Rodovia Gama"]);
    expect(new URLSearchParams(window.location.search).get("competencia")).toBe("2026-09;2026-08");
    fireEvent.click(within(painel).getByRole("checkbox", { name: "SINFRA" }));
    const comConta = screen.getByRole("button", { name: "Filtrar, 3 filtros ativos" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(painel.hidden).toBe(true);
    expect(document.activeElement).toBe(comConta);
    fireEvent.click(comConta);
    fireEvent.click(within(painel).getByRole("button", { name: "Limpar filtros" }));
    expect(window.location.search).toBe("");
    expect(nomes(tabela)).toHaveLength(8);
  });

  it("o filtro que veio no endereço vale ao abrir", async () => {
    const tabela = await abrir("/medicoes?contratante=SES-MT");
    expect(nomes(tabela)).toEqual(["Hospital Delta"]);
  });

  it("o Iniciar medição abre a janela na competência em trabalho, fora da raiz da identidade nova", async () => {
    const tabela = await abrir();
    const alfa = linhaDa(tabela, "Sede Alfa");
    expect(texto(within(alfa).getByRole("rowheader").querySelector(".ta-med__apoio"))).toBe("competência out/2026");
    expect(within(alfa).getByRole("link", { name: "Sede Alfa" }).getAttribute("href")).toBe("/obras/1/medicoes");
    expect(texto(celulas(tabela, "Sede Alfa")[0])).toBe("Não iniciada");
    fireEvent.click(within(alfa).getByRole("button", { name: "Iniciar medição: Sede Alfa" }));
    const janela = await screen.findByRole("dialog");
    expect(within(janela).getByRole("heading", { name: "Sede Alfa · novembro de 2026" })).toBeTruthy();
    const form = await waitFor(() => { const f = janela.querySelector("[data-nova-planilha='1']"); expect(f).not.toBeNull(); return f as HTMLElement; });
    expect(form.dataset.competencia).toBe("2026-11");
    expect(janela.closest(".ta-med")).toBeNull();
  });

  it("quem só consulta vê a mesma fila, sem botão de ato; o nome da linha continua levando à medição", async () => {
    const tabela = await abrir("/medicoes", "diretoria");
    expect(nomes(tabela)).toHaveLength(8);
    expect(within(tabela).queryAllByRole("link", { name: /:/ })).toHaveLength(0);
    expect(within(linhaDa(tabela, "Sede Alfa")).queryByRole("button")).toBeNull();
    expect(texto(celulas(tabela, "Rodovia Gama")[4])).toBe("Aguardando");
    expect(within(tabela).getByRole("link", { name: "Hospital Delta" }).getAttribute("href")).toBe("/obras/21/medicoes/210");
  });

  it("sem medição em aberto: uma linha curta, e a vista Fila com zero", async () => {
    responder({ grupos: [], concluidas: [], numeros: { abertas: 0, com: { lotufo: 0, faturamento: 0, orgao: 0 }, concluidas: 0 } });
    const tabela = await abrir();
    expect(within(tabela).getByRole("cell", { name: "Nenhuma medição em aberto." })).toBeTruthy();
    expect(texto(screen.getByRole("button", { name: /Fila/ }))).toBe("Fila0");
  });

  it("falha ao ler as medições: mensagem em português, sem a lista", async () => {
    api.mockRejectedValue(new Error("falhou"));
    window.history.replaceState(null, "", "/medicoes");
    render(<Tela />);
    expect(texto(await screen.findByRole("alert"))).toBe("Não foi possível ler as medições: Algo deu errado. Tente de novo. Recarregue a página para tentar de novo.");
    expect(screen.queryByRole("table")).toBeNull();
  });
});

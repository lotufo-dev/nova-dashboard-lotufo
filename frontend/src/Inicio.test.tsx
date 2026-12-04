import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Inicio, { type PainelInicio, type VencimentoDoPainel } from "./Inicio";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const MI = 100_000_000;    // R$ 1.000.000,00 em centavos

const venc = (extra: Partial<VencimentoDoPainel>): VencimentoDoPainel => ({
  tipo: "execucao_vencendo", grupo: "prazo", providencia: "Pedir prorrogação", detalhe: "Fim da execução", contrato_id: 5,
  obra: "Estações BRT", contratante: "SINFRA", entidade_id: null, empresa: null, data: "2026-12-20", dias: 20, situacao: "breve",
  destino: { tela: "contrato", id: 5, aba: "prazos" }, data_base_mes: null, ...extra,
});
const ITENS: VencimentoDoPainel[] = [
  venc({ tipo: "reajuste_pleito", grupo: "reajuste", providencia: "Pedir reajuste", detalhe: "Data-base 12/2025", contrato_id: 3, obra: "MT-388",
    data: "2026-12-05", dias: 5, situacao: "critico", destino: { tela: "contrato", id: 3, aba: "reajuste" }, data_base_mes: "2025-12" }),
  venc({ tipo: "documentos_empresa", grupo: "certidao", providencia: "Renovar certidão", detalhe: "CND federal", contrato_id: 3, obra: null, contratante: null,
    entidade_id: 1, empresa: "Construtora Alfa Ltda", data: "2026-12-09", dias: 9, situacao: "critico", destino: { tela: "documentos" } }),
  venc({}),
  venc({ tipo: "garantia_vencendo", grupo: "garantia", providencia: "Renovar garantia", detalhe: "Garantia contratual", contrato_id: 7,
    obra: "Obra Exemplo Norte", contratante: "Prefeitura de Exemplo", entidade_id: 2, data: "2026-12-25", dias: 25,
    destino: { tela: "documentos" } }),
  venc({ tipo: "vigencia_vencendo", providencia: "Pedir prorrogação", detalhe: "Fim da vigência", contrato_id: 6, obra: "Terminais BRT",
    contratante: "MT-PAR", data: "2027-01-28", dias: 59, situacao: "neutro", destino: { tela: "contrato", id: 6, aba: "prazos" } }),
];
const GRUPOS: PainelInicio["vencimentos"]["grupos"] = [
  { id: "reajuste", rotulo: "Reajuste", quantidade: 1 }, { id: "prazo", rotulo: "Prazo", quantidade: 2 },
  { id: "certidao", rotulo: "Certidão", quantidade: 1 }, { id: "garantia", rotulo: "Garantia", quantidade: 1 },
];

const painel = (extra: Partial<PainelInicio> = {}): PainelInicio => ({
  hoje: "2026-11-30", competencia: "2026-10",
  medido: { valor_centavos: 841_265_000, anterior: { competencia: "2026-09", valor_centavos: 757_900_000 } },
  protocolado: { valor_centavos: 692_730_000, anterior: { competencia: "2026-09", ate: "2026-10-30", valor_centavos: 700_000_000 } },
  por_contratante: [
    { contratante: "SINFRA", chave: "sinfra", valor_centavos: 421_030_000, participacao_por_mil: 500 },
    { contratante: "MT-PAR", chave: "mt-par", valor_centavos: 186_390_000, participacao_por_mil: 222 },
    { contratante: "Outros", chave: null, valor_centavos: 233_845_000, participacao_por_mil: 278 },
  ],
  obras: { protocoladas: 14, ativas: 22, percentual_por_mil: 636 },
  etapas: { em_analise_centavos: 231_000_000, boletim_centavos: 118_000_000, protocolado_centavos: 692_730_000 },
  meses: Array.from({ length: 12 }, (_, i) => ({ competencia: `${i < 2 ? 2025 : 2026}-${String((i + 10) % 12 + 1).padStart(2, "0")}`,
    medido_centavos: (i + 4) * MI, protocolado_centavos: (i + 3) * MI })),
  vencimentos: { itens: ITENS, total: 5, na_tela: 6, grupos: GRUPOS, limites: { critico_ate_dias: 15, breve_ate_dias: 45 } },
  ...extra,
});

async function abrir(p: PainelInicio | Error = painel()) {
  api.mockImplementation(async (caminho: string) => {
    if (caminho !== "/api/inicio/painel") throw new Error(`rota inesperada: ${caminho}`);
    if (p instanceof Error) throw p;
    return p;
  });
  const ir = vi.fn();
  const r = render(<Inicio ir={ir} />);
  await vi.waitFor(() => expect(document.querySelector(p instanceof Error ? "[role=alert]" : ".ta-cartao")).toBeTruthy());
  return { ir, ...r };
}

/** O texto com espaco simples no lugar do espaco inseparavel. */
const limpo = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
const cartao = (nome: string) => screen.getByRole("region", { name: nome });

afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

describe("Início", () => {
  it("mostra o h1 escondido e o carregando; a falha de leitura vem em palavras da pessoa", async () => {
    api.mockImplementation(() => new Promise(() => {}));
    render(<Inicio ir={vi.fn()} />);
    expect(screen.getByText("Carregando…")).toBeTruthy();
    expect(document.querySelector("h1.sr-only")?.textContent).toBe("Início");
    cleanup();
    const { ApiErro } = await import("./api");
    await abrir(new ApiErro(500, "Servidor indisponível"));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível carregar o início: Servidor indisponível");
  });

  it("os dois cartões levam o mês da competência no rótulo; o valor é um link para a página que o explica", async () => {
    await abrir();
    const medido = cartao("Medido em outubro");
    const valor = within(medido).getByRole("link", { name: /^R\$.8\.412\.650,00$/ });
    expect(valor.getAttribute("href")).toBe("/financeiro/fechamento?mes=2026-10");
    expect(valor.className).toContain("ta-porta");
    const protocolado = cartao("Protocolado de outubro");
    expect(within(protocolado).getByRole("link", { name: /^R\$.6\.927\.300,00$/ }).getAttribute("href")).toBe("/medicoes/mes?competencia=2026-10");
  });

  it("o selo diz a direção e o percentual, e o aria-label diz com quem se compara", async () => {
    await abrir();
    const sobe = within(cartao("Medido em outubro")).getByRole("img", { name: "subiu 11,0% em relação a setembro" });
    expect(sobe.textContent).toBe("11,0%");
    expect(sobe.className).toContain("ta-selo--bom");
    expect(sobe.querySelector("svg")).toBeTruthy();
    // 1,0% de queda e' estavel (ate' 2%): neutro, sem seta
    const estavel = within(cartao("Protocolado de outubro")).getByRole("img", { name: "estável em relação a setembro na mesma altura" });
    expect(estavel.className).toBe("ta-selo ta-selo--neutro");
    expect(estavel.querySelector("svg")).toBeNull();
  });

  it("variação ruim é vermelha; a referência de outro ano leva o ano no aria-label", async () => {
    await abrir(painel({ medido: { valor_centavos: 500 * MI / 100, anterior: { competencia: "2025-12", valor_centavos: 800 * MI / 100 } },
      protocolado: { valor_centavos: 700 * MI / 100, anterior: { competencia: "2026-09", ate: "2026-10-30", valor_centavos: 500 * MI / 100 } } }));
    const ruim = within(cartao("Medido em outubro")).getByRole("img", { name: "caiu 37,5% em relação a dezembro de 2025" });
    expect(ruim.className).toContain("ta-selo--ruim");
    expect(within(cartao("Protocolado de outubro")).getByRole("img").className).toContain("ta-selo--bom");
  });

  it("sem referência, sem selo; sem medido, o valor vira traço e também sem selo", async () => {
    await abrir(painel({ medido: { valor_centavos: 841_265_000, anterior: null },
      protocolado: { valor_centavos: 0, anterior: { competencia: "2026-09", ate: "2026-10-30", valor_centavos: 1 } } }));
    expect(within(cartao("Medido em outubro")).queryByRole("img")).toBeNull();
    const vazio = cartao("Protocolado de outubro");
    expect(limpo(vazio)).toBe("Protocolado de outubro—");
    expect(within(vazio).queryByRole("link")).toBeNull();
    expect(within(vazio).queryByRole("img")).toBeNull();
  });

  it("as barras seguem a ordem do servidor e a tabela escondida traz o valor inteiro de cada uma", async () => {
    await abrir();
    const barras = cartao("Medido por contratante");
    const grafico = within(barras).getByRole("img");
    expect(limpo({ textContent: grafico.getAttribute("aria-label") } as Element)).toContain("SINFRA R$ 4.210.300,00; MT-PAR R$ 1.863.900,00; Outros R$ 2.338.450,00");
    const linhas = [...barras.querySelectorAll("tbody tr")].map(l => limpo(l));
    expect(linhas).toEqual(["SINFRAR$ 4.210.300,00", "MT-PARR$ 1.863.900,00", "OutrosR$ 2.338.450,00"]);
    expect([...barras.querySelectorAll(".ta-g-rotulo")].map(t => limpo(t))).toEqual(["R$ 4,21 mi", "R$ 1,86 mi", "R$ 2,34 mi"]);
  });

  it("o menu do cartão das barras abre no Fechamento daquela competência; Esc fecha e devolve o foco", async () => {
    await abrir();
    const botao = within(cartao("Medido por contratante")).getByRole("button", { name: "Mais opções" });
    expect(botao.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(botao);
    const item = screen.getByRole("menuitem", { name: "Abrir no Fechamento" });
    expect(item.getAttribute("href")).toBe("/financeiro/fechamento?mes=2026-10");
    fireEvent.keyDown(item, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(botao);
  });

  it("o clique fora fecha o menu do arco, que leva ao Mês das medições", async () => {
    await abrir();
    fireEvent.click(within(cartao("Medições protocoladas")).getByRole("button", { name: "Mais opções" }));
    expect(screen.getByRole("menuitem", { name: "Abrir no Mês das medições" }).getAttribute("href")).toBe("/medicoes/mes?competencia=2026-10");
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("o arco mostra o percentual com uma casa, o selo de obras e o rodapé em milhões", async () => {
    await abrir();
    const arco = cartao("Medições protocoladas");
    expect(arco.textContent).toContain("Obras ativas com a medição de outubro protocolada");
    expect(within(arco).getByRole("img").getAttribute("aria-label")).toBe("63,6% das obras ativas: 14 de 22");
    expect(arco.querySelector(".ta-g-valor")?.textContent).toBe("63,6%");
    expect(arco.querySelector(".ta-arco__selo")?.textContent).toBe("14 de 22 obras");
    const rodape = [...arco.querySelectorAll(".ta-tres > div")].map(d => limpo(d));
    expect(rodape).toEqual(["Em análiseR$ 2,31 mi", "Aguardando notaR$ 1,18 mi", "ProtocoladoR$ 6,93 mi"]);
  });

  it("sem obra ativa o arco não aparece", async () => {
    await abrir(painel({ obras: { protocoladas: 0, ativas: 0, percentual_por_mil: null } }));
    const arco = cartao("Medições protocoladas");
    expect(arco.querySelector(".ta-g-valor")).toBeNull();
    expect(within(arco).getByText("Nenhuma obra ativa.")).toBeTruthy();
  });

  it("as abas Tudo, Medido e Protocolado tiram uma série do desenho e marcam aria-pressed", async () => {
    await abrir();
    const area = cartao("Medido e protocolado");
    expect(area.textContent).toContain("Últimas 12 competências, em milhões de reais");
    const grupo = within(area).getByRole("group", { name: "Séries do gráfico" });
    const aba = (n: string) => within(grupo).getByRole("button", { name: n });
    expect(aba("Tudo").getAttribute("aria-pressed")).toBe("true");
    expect(area.querySelectorAll(".ta-g-linha").length).toBe(2);
    fireEvent.click(aba("Medido"));
    expect(aba("Medido").getAttribute("aria-pressed")).toBe("true");
    expect(aba("Tudo").getAttribute("aria-pressed")).toBe("false");
    expect(area.querySelectorAll(".ta-g-linha--medido").length).toBe(1);
    expect(area.querySelectorAll(".ta-g-linha--protocolado").length).toBe(0);
    fireEvent.click(aba("Protocolado"));
    expect(area.querySelectorAll(".ta-g-linha--medido").length).toBe(0);
    expect(area.querySelectorAll(".ta-g-linha--protocolado").length).toBe(1);
  });

  it("a tabela dos vencimentos: providência com detalhe, obra, contratante, data e prazo no tom do servidor", async () => {
    await abrir();
    const tabela = cartao("Próximos vencimentos");
    const linhas = [...tabela.querySelectorAll("tbody tr")];
    expect(linhas.length).toBe(5);
    const primeira = [...linhas[0].querySelectorAll("td")].map(c => limpo(c));
    expect(primeira[0]).toContain("Pedir reajuste");
    expect(primeira[0]).toContain("Data-base 12/2025");
    expect(primeira.slice(1)).toEqual(["MT-388", "SINFRA", "05/12/2026", "5 dias"]);
    const selo = (l: Element) => l.querySelector(".ta-selo");
    expect(selo(linhas[0])?.className).toContain("ta-selo--ruim");
    expect(selo(linhas[2])?.className).toContain("ta-selo--alerta");
    expect(selo(linhas[4])?.className).toContain("ta-selo--neutro");
  });

  it("certidão e garantia mostram a empresa na coluna Obra e traço no contratante; hoje, vencido e 1 dia", async () => {
    await abrir(painel({ vencimentos: { ...painel().vencimentos, itens: [
      ITENS[1], venc({ dias: -2, situacao: "critico" }), venc({ dias: 0, situacao: "critico" }), venc({ dias: 1, situacao: "critico" }),
    ] } }));
    const linhas = [...cartao("Próximos vencimentos").querySelectorAll("tbody tr")];
    const certidao = [...linhas[0].querySelectorAll("td")].map(c => limpo(c));
    expect(certidao.slice(1, 3)).toEqual(["Construtora Alfa Ltda", "—"]);
    expect(linhas.slice(1).map(l => limpo(l.querySelector(".ta-selo")))).toEqual(["Vencido", "Hoje", "1 dia"]);
  });

  it("cada linha abre onde destinoDoAviso manda: a obra, o ciclo do reajuste, a empresa em Documentos", async () => {
    await abrir();
    const hrefs = [...cartao("Próximos vencimentos").querySelectorAll("tbody tr")].map(l => l.querySelector("a")?.getAttribute("href"));
    expect(hrefs[0]).toBe("/obras/3/reajuste#db-2025-12");
    expect(hrefs[1]).toBe("/documentos?empresa=1");
    expect(hrefs[2]).toBe("/obras/5/prazos");
    expect(hrefs[3]).toBe("/documentos/garantias?empresa=2");
  });

  it("Filtrar lista Todos e os grupos do servidor, com a quantidade, zero inclusive; a escolha vai para o endereço", async () => {
    const base = painel();
    await abrir(painel({ vencimentos: { ...base.vencimentos, grupos: base.vencimentos.grupos.map(g => g.id === "garantia" ? { ...g, quantidade: 0 } : g) } }));
    const tabela = cartao("Próximos vencimentos");
    const filtrar = within(tabela).getByRole("button", { name: "Filtrar" });
    expect(filtrar.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(filtrar);
    const itens = screen.getAllByRole("menuitemradio").map(i => limpo(i));
    expect(itens).toEqual(["Todos", "Reajuste1", "Prazo2", "Certidão1", "Garantia0"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /^Prazo/ })); });
    expect(window.location.search).toBe("?vencimento=prazo");
    const linhas = [...cartao("Próximos vencimentos").querySelectorAll("tbody tr")];
    expect(linhas.map(l => limpo(l.querySelector(".ta-venc__oque")))).toEqual(["Pedir prorrogação", "Pedir prorrogação"]);
    expect(within(cartao("Próximos vencimentos")).getByRole("button", { name: "Filtrar: Prazo" })).toBeTruthy();
  });

  it("o filtro já está no endereço ao abrir, e um grupo sem linha mostra uma frase curta", async () => {
    window.history.replaceState(null, "", "/inicio?vencimento=garantia");
    const base = painel();
    await abrir(painel({ vencimentos: { ...base.vencimentos, itens: ITENS.filter(i => i.grupo !== "garantia") } }));
    const tabela = cartao("Próximos vencimentos");
    expect(tabela.querySelector("table")).toBeNull();
    expect(within(tabela).getByText("Nenhum vencimento.")).toBeTruthy();
  });

  it("Ver todos (N) abre as linhas do filtro na própria tabela e vira Ver menos; a tela abre com na_tela linhas", async () => {
    const muitos = Array.from({ length: 9 }, (_, i) => venc({ obra: `Obra ${i}`, dias: i + 1 }));
    const base = painel();
    await abrir(painel({ vencimentos: { ...base.vencimentos, itens: muitos, total: 9 } }));
    const tabela = cartao("Próximos vencimentos");
    expect(within(tabela).queryByRole("link", { name: /Ver todos/ })).toBeNull();
    const botao = within(tabela).getByRole("button", { name: "Ver todos (9)" });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(tabela.querySelectorAll("tbody tr").length).toBe(6);
    fireEvent.click(botao);
    expect(tabela.querySelectorAll("tbody tr").length).toBe(9);
    const menos = within(tabela).getByRole("button", { name: "Ver menos" });
    expect(menos.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(menos);
    expect(tabela.querySelectorAll("tbody tr").length).toBe(6);
  });

  it("o botão de ver todos conta as linhas do filtro e some quando o filtro cabe na tela", async () => {
    window.history.replaceState(null, "", "/inicio?vencimento=prazo");
    const muitos = [...Array.from({ length: 8 }, (_, i) => venc({ obra: `Prazo ${i}` })),
      ...Array.from({ length: 3 }, (_, i) => venc({ grupo: "garantia", obra: `Garantia ${i}` }))];
    const base = painel();
    await abrir(painel({ vencimentos: { ...base.vencimentos, itens: muitos, total: 11 } }));
    const tabela = cartao("Próximos vencimentos");
    expect(within(tabela).getByRole("button", { name: "Ver todos (8)" })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/inicio?vencimento=garantia");
    await abrir(painel({ vencimentos: { ...base.vencimentos, itens: muitos, total: 11 } }));
    expect(within(cartao("Próximos vencimentos")).queryByRole("button", { name: /Ver todos|Ver menos/ })).toBeNull();
  });

  it("vencimento sem detalhe não desenha a segunda linha", async () => {
    const base = painel();
    await abrir(painel({ vencimentos: { ...base.vencimentos, itens: [venc({ detalhe: null })], total: 1 } }));
    const tabela = cartao("Próximos vencimentos");
    expect(tabela.querySelectorAll("tbody tr").length).toBe(1);
    expect(tabela.querySelectorAll(".ta-venc__detalhe:not(.ta-venc__so-celular)").length).toBe(0);
    expect(within(tabela).getByText("Pedir prorrogação")).toBeTruthy();
  });

  it("sem vencimentos, uma frase curta no lugar da tabela; sem barras, uma linha no lugar do gráfico", async () => {
    const base = painel();
    await abrir(painel({ por_contratante: [], vencimentos: { ...base.vencimentos, itens: [], total: 0 } }));
    expect(within(cartao("Próximos vencimentos")).getByText("Nenhum vencimento.")).toBeTruthy();
    expect(within(cartao("Medido por contratante")).getByText("Nenhum valor medido.")).toBeTruthy();
    expect(cartao("Medido por contratante").querySelector(".ta-grafico")).toBeNull();
  });

  it("não tem saudação, título visível, frase de apoio nem dados de exemplo", async () => {
    await abrir();
    const texto = document.body.textContent ?? "";
    expect(texto).not.toMatch(/Bom dia|Boa tarde|Boa noite|Dados de exemplo|Cota da Lotufo/);
    expect(document.querySelectorAll("h1").length).toBe(1);
    expect(document.querySelector("h1")?.className).toBe("sr-only");
  });
});

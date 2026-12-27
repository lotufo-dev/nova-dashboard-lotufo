import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leituraDeTeste } from "./andamentoTeste";
import type { ObraLista } from "./listaObras";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { ProvedorMensagens } from "./mensagemFlutuante";
import ObrasLista from "./ObrasLista";
import { caminhoDe, useRota } from "./rota";

// A lista de Obras no kit (protótipo aprovado de 03/12/2026), com o roteador de verdade: o recorte mora no endereço.
// O servidor é simulado; as obras são inventadas.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const obra = (id: number, contratante: string, extra: Partial<ObraLista> = {}): ObraLista => ({
  id, orgao: contratante, contratante, contratante_chave: contratante.toLowerCase(), numero_instrumento: `IC ${id}/2026`,
  nome_curto: `Obra ${id}`, estado: "ativo", dias_execucao: 300, dias_vigencia: 400, execucao_fim_vigente: "2027-09-30",
  posicao: { vigente_centavos: id * 1_000_000_00, medido_centavos: id * 100_000_00, saldo_centavos: id * 900_000_00, em_aberto_centavos: null },
  medido_mes: { competencia: "2026-11", valor_centavos: 10_000_00, referencia_competencia: null, referencia_centavos: null, medida: id !== 2, esperada: true },
  ...extra,
});
const OBRAS = [
  obra(1, "SINFRA", { andamento: { ritmo_centavos: 30, necessario_centavos: 100, leitura: leituraDeTeste(30, 100) } }),
  obra(2, "SINFRA", { paralisada_desde: "2026-10-01" }),
  obra(3, "DNIT", { posicao: { vigente_centavos: 500_000_00, medido_centavos: 50_000_00, saldo_centavos: 450_000_00, em_aberto_centavos: null }, andamento: { ritmo_centavos: 120, necessario_centavos: 100, leitura: leituraDeTeste(120, 100) } }),
];
const PAINEL = { obras: [{ contrato_id: 1, farol: "vermelho", motivos: [{ tipo: "x", nivel: "critico", texto: "Execução vence em 5 dias" }] }],
  avisos: [], prazo_pagamento: { SINFRA: 42 } };

function Pagina({ siga = true }: { siga?: boolean }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "obras") return <p data-testid="fora">{caminhoDe(rota)}</p>;
  return <ObrasLista busca={busca} siga={siga} ir={ir} />;
}

function abrir(url: string, { contratos = OBRAS as unknown, painel = PAINEL as unknown, siga = true } = {}) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/contratos") { if (contratos instanceof Error) throw contratos; return contratos; }
    if (c === "/api/diretoria") { if (painel instanceof Error) throw painel; return painel; }
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", url);
  return render(<ProvedorMensagens><Pagina siga={siga} /></ProvedorMensagens>);
}
const tabela = () => within(screen.getByRole("region", { name: "Tabela de obras" }));
const endereco = () => window.location.pathname + window.location.search;

beforeEach(() => { api.mockReset(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

describe("a lista de Obras no kit", () => {
  it.each([["no alto", "/obras?farol=critico", 0], ["no vazio", "/obras?q=zzzz", -1]])("Limpar filtros %s: o foco fica no cartão da lista", async (_onde, url, qual) => {
    abrir(url);
    await screen.findByRole("region", { name: "Tabela de obras" });
    const botao = screen.getAllByRole("button", { name: "Limpar filtros" }).at(qual)!;
    botao.focus();
    fireEvent.click(botao);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Tabela de obras" })));
  });

  it("agrupa por contratante, do maior vigente para o menor, com os links do grupo e o farol da obra", async () => {
    abrir("/obras");
    await screen.findByRole("region", { name: "Tabela de obras" });
    const grupos = tabela().getAllByRole("rowheader").filter(th => th.getAttribute("scope") === "rowgroup")
      .map(th => th.querySelector(".k-tabela__grupo-nome")!.textContent);
    expect(grupos).toEqual(["SINFRA", "DNIT"]);
    // Medições e SIGA recortam pelo nome do contratante; o Financeiro, pela chave
    expect(tabela().getAllByRole("link", { name: "Medições ›" })[0].getAttribute("href")).toBe("/medicoes?contratante=SINFRA");
    expect(tabela().getAllByRole("link", { name: "Processos ›" })[0].getAttribute("href")).toBe("/siga?contratante=SINFRA");
    expect(tabela().getAllByRole("link", { name: "Em aberto ›" })[0].getAttribute("href")).toBe("/financeiro?contratante=sinfra");
    expect(tabela().getAllByRole("link", { name: "Processos ›" })).toHaveLength(2);
    expect((await tabela().findAllByText("Execução vence em 5 dias")).length).toBeGreaterThan(0);
    // a faixa: obras abaixo do ritmo entre as que têm leitura
    const faixa = within(screen.getByRole("region", { name: "Números da carteira, na participação da Lotufo" }));
    expect(faixa.getByText("Valor vigente")).toBeTruthy();
    expect(faixa.getByRole("button", { name: /^1 de 2 obras abaixo do ritmo/ })).toBeTruthy();
  });

  it("o Em aberto da faixa é o das obras à vista, com o das encerradas embaixo: os dois somados são o do Financeiro do link", async () => {
    const aberto = (n: number) => ({ vigente_centavos: 0, medido_centavos: 0, saldo_centavos: 0, em_aberto_centavos: n });
    abrir("/obras?contratante=sinfra", { contratos: [obra(1, "SINFRA", { posicao: aberto(100_000_00) }),
      obra(2, "SINFRA", { estado: "encerrado", posicao: aberto(40_000_00) }), obra(4, "SINFRA", { estado: "rescindido", posicao: aberto(10_000_00) }),
      obra(3, "DNIT", { estado: "encerrado", posicao: aberto(7_000_00) })] });
    await screen.findByRole("region", { name: "Tabela de obras" });
    const faixa = within(screen.getByRole("region", { name: "Números da carteira, na participação da Lotufo" }));
    const link = faixa.getByRole("link", { name: /^Em aberto/ });
    // o mesmo valor da linha do contratante, que soma as obras embaixo dela
    expect(link.getAttribute("aria-label")).toMatch(/100\.000,00/);
    expect(link.getAttribute("href")).toBe("/financeiro?contratante=sinfra");
    await act(async () => { fireEvent.click(faixa.getByRole("button", { name: "+ R$ 50 mil em encerradas" })); });
    expect(endereco()).toBe("/obras?contratante=sinfra&situacao=todas");
    expect(faixa.getByRole("link", { name: /^Em aberto/ }).getAttribute("aria-label")).toMatch(/150\.000,00/);
    expect(faixa.queryByRole("button", { name: /em encerradas/ })).toBeNull();
  });

  it("pelo teclado, mostrar as encerradas tira o botão da tela: o foco fica na faixa dos números", async () => {
    const aberto = (n: number) => ({ vigente_centavos: 0, medido_centavos: 0, saldo_centavos: 0, em_aberto_centavos: n });
    abrir("/obras", { contratos: [obra(1, "SINFRA", { posicao: aberto(100_000_00) }), obra(2, "SINFRA", { estado: "encerrado", posicao: aberto(40_000_00) })] });
    const resto = await screen.findByRole("button", { name: "+ R$ 40 mil em encerradas" });
    resto.focus();
    fireEvent.click(resto);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Números da carteira, na participação da Lotufo" })));
  });

  it("em outra situação, o resto do Em aberto não se chama de encerradas; sem nada fora, não há frase", async () => {
    const aberto = (n: number) => ({ vigente_centavos: 0, medido_centavos: 0, saldo_centavos: 0, em_aberto_centavos: n });
    abrir("/obras?situacao=paralisadas", { contratos: [obra(1, "SINFRA", { posicao: aberto(100_000_00) }),
      obra(2, "SINFRA", { paralisada_desde: "2026-10-01", posicao: aberto(0) })] });
    await screen.findByRole("region", { name: "Tabela de obras" });
    expect(screen.getByRole("button", { name: "+ R$ 100 mil em outras situações" })).toBeTruthy();
    cleanup();
    abrir("/obras", { contratos: [obra(1, "SINFRA", { posicao: aberto(100_000_00) })] });
    await screen.findByRole("region", { name: "Tabela de obras" });
    expect(screen.queryByRole("button", { name: /^\+ R\$/ })).toBeNull();
  });

  it("o medido do mês conta a obra encerrada que mediu, como a Início e o Fechamento", async () => {
    abrir("/obras", { contratos: [obra(1, "SINFRA"), obra(5, "SINFRA", { estado: "encerrado",
      medido_mes: { competencia: "2026-11", valor_centavos: 5_000_00, referencia_competencia: null, referencia_centavos: null, medida: true, esperada: false } })] });
    await screen.findByRole("region", { name: "Tabela de obras" });
    const mes = () => screen.getByText("Medido em novembro").closest(".k-numero")!.textContent;
    expect(mes()).toContain("15 mil");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Situação:/ })); });
    await act(async () => { fireEvent.click(screen.getByRole("option", { name: /^Todas/ })); });
    expect(mes()).toContain("15 mil");
  });

  it("sem `ver_siga` o grupo não leva o link dos processos", async () => {
    abrir("/obras", { siga: false });
    await screen.findByRole("region", { name: "Tabela de obras" });
    expect(tabela().queryByRole("link", { name: "Processos ›" })).toBeNull();
  });

  it("o chip do contratante vai para o endereço e recorta a tabela e os números", async () => {
    abrir("/obras");
    await screen.findByRole("region", { name: "Tabela de obras" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^DNIT/ })); });
    expect(endereco()).toBe("/obras?contratante=dnit");
    expect(tabela().getByRole("heading", { level: 2 }).textContent).toBe("1 obra");
    expect(tabela().queryByText("Obra 1")).toBeNull();
  });

  it("o número de obras abaixo do ritmo ordena por andamento: a paralisada vem no alto, com a faixa do ranking", async () => {
    abrir("/obras");
    await screen.findByRole("region", { name: "Tabela de obras" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /obras abaixo do ritmo/ })); });
    expect(endereco()).toBe("/obras?ordem=andamento");
    const linhas = tabela().getAllByRole("row").map(r => r.textContent ?? "");
    const i = (t: string) => linhas.findIndex(l => l.includes(t));
    expect(i("Paralisadas ou com execução vencida (1)")).toBeGreaterThan(-1);
    expect(i("Paralisadas ou com execução vencida")).toBeLessThan(i("Obra 2"));
    expect(i("Obra 2")).toBeLessThan(i("Obra 1"));
    expect(i("Obra 1")).toBeLessThan(i("Obra 3"));
  });

  it("o filtro de antes (?c=, o nome do contratante) vira a chave dele quando a lista chega", async () => {
    abrir("/obras?c=SINFRA&q=obra");
    await waitFor(() => expect(endereco()).toBe("/obras?q=obra&contratante=sinfra"));
  });

  it("sem o painel da diretoria a lista abre, e o filtro do farol fica desligado", async () => {
    abrir("/obras", { painel: new Error("falhou") });
    await screen.findByRole("region", { name: "Tabela de obras" });
    expect(tabela().getByText("Obra 1")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: /^Farol:/ }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("o Exportar CSV espera o farol; se ele falhou, o arquivo e a mensagem dizem que não foi carregado", async () => {
    const arquivos: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => { arquivos.push(b); return "blob:x"; }, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    let falhar: (e: unknown) => void = () => {};
    api.mockImplementation((c: string) => (c === "/api/contratos" ? Promise.resolve(OBRAS) : new Promise((_, r) => { falhar = r; })));
    window.history.replaceState(null, "", "/obras");
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    await screen.findByRole("region", { name: "Tabela de obras" });
    const esperando = screen.getByRole("button", { name: "Lendo o farol…" });
    expect(esperando.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(esperando);
    expect(arquivos).toHaveLength(0);
    await act(async () => { falhar(new Error("fora")); });
    fireEvent.click(screen.getByRole("button", { name: "Exportar CSV" }));
    expect(screen.getByText(/^Baixado: obras-/)).toBeTruthy();
    expect(screen.getByText("O farol não foi carregado: as colunas Farol e Aviso saíram como “não carregado”.")).toBeTruthy();
    const linhas = (await arquivos[0].text()).trim().split("\r\n").slice(1);
    expect(linhas).toHaveLength(3);
    for (const l of linhas) expect(l.endsWith(";não carregado;não carregado")).toBe(true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("#1010: o cabeçalho ordena pela coluna (a ordem do Ordenar), e de novo volta à ordem por contratante", async () => {
    abrir("/obras");
    await screen.findByRole("region", { name: "Tabela de obras" });
    const saldo = () => tabela().getByRole("button", { name: "Saldo a executar" });
    await act(async () => { fireEvent.click(saldo()); });
    expect(endereco()).toBe("/obras?ordem=saldo");
    expect(saldo().closest("th")?.getAttribute("aria-sort")).toBe("descending");
    const nomes = () => tabela().getAllByRole("row").map(r => r.textContent ?? "").filter(t => /Obra \d/.test(t)).map(t => t.match(/Obra \d/)?.[0]);
    expect(nomes()).toEqual(["Obra 2", "Obra 1", "Obra 3"]);
    expect(tabela().queryByRole("button", { name: "Situação" })).toBeNull();
    await act(async () => { fireEvent.click(saldo()); });
    expect(endereco()).toBe("/obras");
    expect(saldo().closest("th")?.getAttribute("aria-sort")).toBe("none");
  });

  it("enquanto a lista não chega, a forma da tela no lugar do texto: os seis números e a tabela com o cabeçalho (#1007)", async () => {
    let soltar: (v: unknown) => void = () => {};
    api.mockImplementation(async (c: string) => (c === "/api/contratos" ? new Promise(r => { soltar = r; }) : PAINEL));
    window.history.replaceState(null, "", "/obras");
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    expect(screen.getByRole("status").textContent).toBe("Carregando as obras…");
    expect(document.querySelectorAll(".k-numero[data-estado='carregando']").length).toBe(6);
    expect(screen.getAllByRole("columnheader").map(c => c.textContent)).toEqual(
      ["Obra", "Valor vigente", "Medido", "Saldo a executar", "Andamento", "Em aberto", "Situação"]);
    expect(document.querySelectorAll(".ob-tabela tbody tr").length).toBe(8);
    await act(async () => { soltar(OBRAS); });
    expect(await screen.findByRole("region", { name: "Tabela de obras" })).toBeTruthy();
    expect(screen.queryByText("Carregando as obras…")).toBeNull();
    expect(document.querySelector("[data-estado='carregando']")).toBeNull();
  });

  it("a lista que não chega mostra a falha com Tentar de novo", async () => {
    abrir("/obras", { contratos: new Error("falhou") });
    expect(await screen.findByText("Não foi possível carregar as obras.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Tabela de obras" })).toBeNull();
  });
});

describe("a lista de Obras com a resposta de antes (memoria.ts)", () => {
  afterEach(() => esquecer());
  const deAntes = () => jaLidas({ "/api/contratos": OBRAS, "/api/diretoria": PAINEL });

  it("volta com as obras e o farol na tela antes de o servidor responder, e faz as mesmas perguntas", async () => {
    abrir("/obras");
    await screen.findByRole("region", { name: "Tabela de obras" });
    const pedidos = api.mock.calls.map(c => c[0]);
    cleanup();
    await deAntes();
    api.mockReset();
    api.mockImplementation(calado);
    expect(piscouEsqueleto(() => render(<ProvedorMensagens><Pagina /></ProvedorMensagens>))).toBe(false);
    expect(tabela().getAllByText("Execução vence em 5 dias").length).toBeGreaterThan(0);
    expect(api.mock.calls.map(c => c[0])).toEqual(pedidos);
  });

  it("a conferência que falha aparece, no lugar das obras de antes", async () => {
    await deAntes();
    abrir("/obras", { contratos: new Error("falhou") });
    expect(screen.getByRole("region", { name: "Tabela de obras" })).toBeTruthy();
    expect(await screen.findByText("Não foi possível carregar as obras.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Tabela de obras" })).toBeNull();
  });

  it("Exportar CSV espera a conferência: o arquivo nunca sai com o valor de antes", async () => {
    await deAntes();
    const nova = OBRAS.map(o => (o.id === 1 ? { ...o, posicao: { ...o.posicao!, medido_centavos: 777_000_00 } } : o));
    let responder: (o: unknown) => void = () => {};
    api.mockImplementation((c: string) => (c === "/api/contratos" ? new Promise(ok => { responder = ok; }) : Promise.resolve(PAINEL)));
    window.history.replaceState(null, "", "/obras");
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    await act(async () => {});                          // o farol ja' respondeu; as obras, nao
    const arquivos: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => { arquivos.push(b); return "blob:x"; }, revokeObjectURL: () => {} }));
    const exportar = () => screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement;
    expect(exportar().disabled).toBe(true);
    fireEvent.click(exportar());
    expect(arquivos).toHaveLength(0);
    expect((screen.getByRole("button", { name: "Exportar QDOP" }) as HTMLButtonElement).disabled).toBe(false);   // ele le o servidor
    // no celular, o mesmo ato no menu
    fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
    expect(screen.getByRole("menuitem", { name: /Exportar CSV/ }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => { responder(nova); });
    expect(exportar().disabled).toBe(false);
    fireEvent.click(exportar());
    expect(arquivos).toHaveLength(1);
    expect(await arquivos[0].text()).toContain("777000,00");
    vi.unstubAllGlobals();
  });

  it("na primeira visita, Exportar CSV espera o farol: o arquivo não sai com as colunas Farol e Aviso vazias", async () => {
    let responder: (p: unknown) => void = () => {};
    api.mockImplementation((c: string) => (c === "/api/diretoria" ? new Promise(ok => { responder = ok; }) : Promise.resolve(OBRAS)));
    window.history.replaceState(null, "", "/obras");
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    await screen.findByRole("region", { name: "Tabela de obras" });
    expect(screen.getByRole("button", { name: "Lendo o farol…" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => { responder(PAINEL); });
    expect((screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("sem o farol, que falhou e já avisa na tela, o CSV sai", async () => {
    abrir("/obras", { painel: new Error("falhou") });
    expect(await screen.findByText(/O farol não foi carregado/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a conferência do farol que falha avisa, e o farol de antes sai das linhas", async () => {
    await deAntes();
    abrir("/obras", { painel: new Error("falhou") });
    expect(tabela().getAllByText("Execução vence em 5 dias").length).toBeGreaterThan(0);
    expect(await screen.findByText(/O farol não foi carregado/)).toBeTruthy();
    expect(tabela().queryByText("Execução vence em 5 dias")).toBeNull();
  });
});

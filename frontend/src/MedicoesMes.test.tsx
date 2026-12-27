import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { EtapaMes, LinhaDoMes, Mes, SigaDaLinha } from "./listaMedicoes";
import type { Usuario } from "./Login";
import MedicoesMes from "./MedicoesMes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { ir, trocarBusca, useRota } from "./rota";

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));

// Obras e valores inventados. A resposta é a de GET /api/medicoes/mes (`medicoes_mes.mes`), no valor integral.
const usuario = { id: 1, nome: "Pessoa da Engenharia", email: "eng@exemplo.com.br", perfil: "admin" } as Usuario;
const SIGA: SigaDaLinha = { sem_processo: false, processo_id: 77, setor: "Gerência de Medição", link: "https://siga.exemplo.com.br/p/77",
  dias_sem_movimentacao: 3, sobrestado: false, lido_em: null, situacao_tempo: null };
const linha = (contrato_id: number, obra: string, contratante: string, etapa: EtapaMes, extra: Partial<LinhaDoMes> = {}): LinhaDoMes => ({
  contrato_id, obra, obra_numero: null, contratante, encerrando: false, ativa: true, inicio: null, medicao_id: contrato_id * 10, medicao_ids: [contrato_id * 10],
  numero: contrato_id, medicao: `${contrato_id}ª medição`, nao_iniciada: false, ultima_competencia: null, etapa, etapas: {}, passo: null,
  com_quem: null, acao: null, parada: null, boletim_em: null, protocolo: null, siga: null, valor_centavos: null, pedido_centavos: null,
  aprovado_centavos: null, aprovado_com_pedido_centavos: null, pedido_do_aprovado_centavos: null, abaixo_do_pedido_centavos: null,
  acima_do_pedido_centavos: null, ...extra,
});
const feito = (data: string | null) => ({ situacao: "feito" as const, data });
const GAMA = linha(12, "Rodovia Gama", "SINFRA", "em_analise", { passo: { numero: 2, nome: "Análise do órgão" }, com_quem: "orgao", siga: SIGA,
  parada: { dias_uteis: 12, desde: "2026-11-13", hoje: false, tom: "alerta" }, etapas: { em_analise: { situacao: "atual", data: "2026-11-13" } },
  pedido_centavos: 10000000 });
const MU = linha(7, "Ponte Mu", "SINFRA", "protocolado", { protocolo: { desde: "2026-11-10", em_aberto_dias: 22, revisao: 2 },
  etapas: { em_analise: feito("2026-10-05"), boletim: feito("2026-10-20"), nota: feito(null), protocolado: { situacao: "atual", data: "2026-11-10" } },
  pedido_centavos: 5000000, aprovado_centavos: 4900000, aprovado_com_pedido_centavos: 4900000, pedido_do_aprovado_centavos: 5000000,
  abaixo_do_pedido_centavos: 100000 });
const DELTA = linha(21, "Hospital Delta", "SES-MT", "boletim", { passo: { numero: 3, nome: "Espelhos" }, com_quem: "lotufo", acao: "gerar_espelho",
  parada: { dias_uteis: 12, desde: "2026-11-13", hoje: false, tom: "alerta" }, boletim_em: "2026-11-13", etapas: { em_analise: feito("2026-10-02"), boletim: { situacao: "atual", data: "2026-11-13" } },
  pedido_centavos: 3000000, aprovado_centavos: 3000000, aprovado_com_pedido_centavos: 3000000, pedido_do_aprovado_centavos: 3000000, abaixo_do_pedido_centavos: 0 });
const DELTA_R = linha(21, "Hospital Delta", "SES-MT", "recebido", { medicao_id: 211, medicao: "9ª de reajuste",
  etapas: { em_analise: feito("2026-10-02"), boletim: feito("2026-10-15"), nota: feito("2026-10-20"), protocolado: feito("2026-10-22"), recebido: { situacao: "atual", data: "2026-11-25" } } });
const ALFA = linha(1, "Sede Alfa", "SES-MT", "a_enviar", { medicao_id: null, medicao_ids: [], numero: null, medicao: null, nao_iniciada: true,
  ultima_competencia: "2026-09", com_quem: "lotufo", acao: "iniciar_medicao" });
const comparados = { pedido_centavos: 15000000, aprovado_centavos: 4900000, aprovado_com_pedido_centavos: 4900000, pedido_do_aprovado_centavos: 5000000, abaixo_do_pedido_centavos: 100000 };
const etapasDaFaixa = (n: Partial<Record<EtapaMes, [number, number | null]>>) =>
  (["a_enviar", "em_analise", "boletim", "nota", "protocolado", "recebido"] as EtapaMes[])
    .map(etapa => ({ etapa, linhas: n[etapa]?.[0] ?? 0, obras: n[etapa]?.[0] ?? 0, valor_centavos: n[etapa]?.[1] ?? null }));
const mes = (competencia: string): Mes => ({
  hoje: "2026-12-02", em_trabalho: "2026-11", competencia, primeira: "2025-01", rm_lido_em: "2026-12-02T08:00:00",
  limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 },
  faixas: {
    todos: { etapas: etapasDaFaixa({ a_enviar: [1, null], em_analise: [1, 10000000], boletim: [1, 3000000], protocolado: [1, 4900000], recebido: [1, 800000] }),
      total_centavos: 18700000, obras: 4, obras_enviaram: 3 },
    por_contratante: {
      "SES-MT": { etapas: etapasDaFaixa({ a_enviar: [1, null], boletim: [1, 3000000], recebido: [1, 800000] }), total_centavos: 3800000, obras: 2, obras_enviaram: 1 },
      SINFRA: { etapas: etapasDaFaixa({ em_analise: [1, 10000000], protocolado: [1, 4900000] }), total_centavos: 14900000, obras: 2, obras_enviaram: 2 },
    },
  },
  grupos: [
    { contratante: "SES-MT", obras: 2, linhas: [DELTA, DELTA_R, ALFA], ...comparados },
    { contratante: "SINFRA", obras: 2, linhas: [GAMA, MU], ...comparados },
  ],
  encerramento: [{ contrato_id: 90, obra: "Escola Ômega", contratante: "SINFRA" }],
});

function responder() {
  api.mockImplementation(async (url: string) => {
    const c = new URLSearchParams(url.split("?")[1] ?? "").get("competencia");
    if (url.startsWith("/api/medicoes/mes")) return mes(c ?? "2026-11");
    throw new Error(`rota inesperada: ${url}`);
  });
}
function Tela({ perfil = "admin" as Usuario["perfil"] }) {
  const { busca } = useRota();
  return <MedicoesMes usuario={{ ...usuario, perfil }} busca={busca} ir={ir} />;
}
async function abrir(endereco = "/medicoes/mes?competencia=2026-10", perfil: Usuario["perfil"] = "admin") {
  window.history.replaceState(null, "", endereco);
  render(<Tela perfil={perfil} />);
  return await screen.findByRole("table", { name: "Obras da competência" });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const busca = () => Object.fromEntries(new URLSearchParams(window.location.search));
const linhasDa = (tabela: HTMLElement) => [...tabela.querySelectorAll("tbody tr.k-tabela__linha")] as HTMLElement[];
const linhaDa = (tabela: HTMLElement, medicao: string) =>
  linhasDa(tabela).find(tr => texto(tr.querySelector("th .k-tabela__sub")) === medicao)!;
const faixa = () => within(screen.getByRole("group", { name: /^Etapas da competência/ }));

describe("Medições: o Mês no kit, etapa por etapa, no valor integral (#925)", () => {
  beforeEach(() => { responder(); });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("separa o encerramento com zero das baixas e não marca nota ou pagamento", async () => {
    const dados = mes("2026-10");
    dados.grupos[0].linhas.push(linha(28, "Ponte Alfa", "SES-MT", "sem_valor", {
      aprovado_centavos: 0, etapas: { boletim: feito("2026-11-12") },
    }));
    dados.faixas.todos.etapas.push({ etapa: "sem_valor", linhas: 1, obras: 1, valor_centavos: 0 });
    api.mockResolvedValueOnce(dados);
    const tabela = await abrir();
    fireEvent.click(faixa().getByRole("button", { name: /Encerrada sem valor/ }));
    expect(busca().etapa).toBe("sem-valor");
    expect(screen.getByRole("link", { name: "Exportar CSV" }).getAttribute("href")).toContain("etapa=sem_valor");
    const linhas = linhasDa(tabela);
    expect(linhas).toHaveLength(1);
    expect(texto(linhas[0])).toContain("Encerrada sem valor");
    expect(linhas[0].querySelectorAll(".med-feito")).toHaveLength(1);
  });

  it("a dica da etapa diz também o passo da Fila quando a vez voltou à Lotufo: a revisão por enviar e a nota por validar", async () => {
    const tabela = await abrir();
    const dica = (nome: string) => texto(within(tabela).getByRole("columnheader", { name: new RegExp(`^${nome}`) }));
    expect(dica("Em análise")).toContain("Na Fila: Análise do órgão ou, com revisão por enviar, Planilha e carta.");
    expect(dica("Nota")).toContain("Na Fila: Envio da nota ou, com nota por validar, Notas. Fora da Fila: aguardando pagamento, na obra sem o Envio da nota.");
  });

  it("a obra não iniciada que já lançou a medição à mão abre a página dela", async () => {
    const dados = mes("2026-10");
    dados.grupos[0].linhas = [{ ...ALFA, prevista: { id: 15, medicao: "1ª medição", a_mao: true } }];
    api.mockResolvedValueOnce(dados);
    const alfa = linhaDa(await abrir(), "1ª medição prevista");
    expect(within(alfa).getByRole("link", { name: "Abrir a medição: Sede Alfa" }).getAttribute("href")).toBe("/obras/1/medicoes/15");
  });

  it("mostra R$ 0,00 no total quando só há encerramento sem valor", async () => {
    const dados = mes("2026-10");
    dados.faixas.todos = { etapas: [{ etapa: "sem_valor", linhas: 1, obras: 1, valor_centavos: 0 }],
      total_centavos: 0, obras: 1, obras_enviaram: 1 };
    api.mockResolvedValueOnce(dados);
    await abrir();
    expect(texto(document.querySelector(".k-faixa-etapas__total .k-faixa-etapas__valor"))).toBe("R$ 0,00");
  });

  it("a competência no título, com as setas, o \"Voltar para a competência atual\", o valor integral e o link do Financeiro", async () => {
    await abrir();
    expect(api).toHaveBeenCalledWith("/api/medicoes/mes?competencia=2026-10");
    expect(texto(screen.getByRole("heading", { level: 2, name: "Outubro de 2026" }))).toBe("Outubro de 2026");
    expect(screen.getByText("valor integral, como no boletim")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Mês a mês no Financeiro" }).getAttribute("href")).toBe("/financeiro/fechamento");
    // a próxima é a competência atual: o endereço fica sem ?competencia=
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Próxima competência" })); });
    expect(busca()).toEqual({});
    expect(await screen.findByText("Competência atual")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Próxima competência" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Competência anterior: outubro de 2026" })); });
    expect(busca()).toEqual({ competencia: "2026-10" });
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Voltar para a competência atual" })); });
    // o botao some: quem usa o teclado continua no titulo da competencia
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    expect(busca()).toEqual({});
  });

  it("a faixa soma por etapa; escolher uma etapa filtra a tabela, vai para ?etapa= e tira os subtotais", async () => {
    const tabela = await abrir();
    const botoes = faixa().getAllByRole("button");
    expect(botoes.map(b => texto(b))).toEqual(["A enviar1 obrasem planilha enviada", "Em análiseR$ 100.000,001 medição",
      "BoletimR$ 30.000,001 medição", "Nota—nenhuma", "ProtocoladoR$ 49.000,001 medição", "RecebidoR$ 8.000,001 medição"]);
    expect((faixa().getByRole("button", { name: /^Nota/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(texto(screen.getByRole("group", { name: /^Etapas da competência/ }).querySelector(".k-faixa-etapas__total")))
      .toMatch(/R\$ 187\.000,00\s?3 de 4 obras já enviaram$/);
    expect(tabela.querySelectorAll(".k-tabela__grupo-nota")).toHaveLength(2);
    fireEvent.click(faixa().getByRole("button", { name: /^Boletim/ }));
    expect(busca()).toEqual({ competencia: "2026-10", etapa: "boletim" });
    const filtrada = screen.getByRole("table", { name: "Obras da competência" });
    expect(linhasDa(filtrada).map(tr => texto(tr.querySelector("th .k-tabela__sub")))).toEqual(["21ª medição"]);
    expect(filtrada.querySelectorAll(".k-tabela__grupo-nota")).toHaveLength(0);
    expect(texto(filtrada.querySelector(".k-tabela__grupo-nome"))).toBe("SES-MT · 1 de 2 obras");
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro de etapa" }));
    expect(busca()).toEqual({ competencia: "2026-10" });
  });

  it("a tabela agrupa por contratante com o subtotal; a protocolada aguarda pagamento, com os dias em aberto e a revisão", async () => {
    const tabela = await abrir();
    expect([...tabela.querySelectorAll(".k-tabela__grupo-nome")].map(texto)).toEqual(["SES-MT · 2 obras", "SINFRA · 2 obras"]);
    const mu = linhaDa(tabela, "7ª medição");
    const c = within(mu).getAllByRole("cell");
    expect(texto(c[0])).toBe("05/10");
    expect(texto(c[2])).toBe("sem data");
    expect(texto(c[3])).toBe("desde 10/11Rev. 2");
    expect(texto(c[7])).toBe("Aguardando pagamentoem aberto há 22 dias");
    // a segunda linha da obra (o reajuste) não repete o nome
    const reajuste = linhaDa(tabela, "9ª de reajuste");
    expect(reajuste.className).toContain("k-tabela__linha--sub");
    expect(reajuste.querySelector(".k-tabela__titulo")).toBeNull();
    expect(texto(within(reajuste).getAllByRole("cell")[4])).toBe("25/11");
    expect(texto(within(reajuste).getAllByRole("cell")[7])).toBe("");
  });

  it("a obra que não envia a nota ao órgão aguarda o pagamento na etapa Nota, sem cor nos dias", async () => {
    const dados = mes("2026-10");
    dados.grupos[0].linhas.push(linha(33, "Escola Beta", "SES-MT", "nota", { passo: { numero: 6, nome: "Pagamento" }, com_quem: "orgao",
      parada: { dias_uteis: 27, desde: "2026-10-22", hoje: false, tom: "neutro" }, etapas: { nota: { situacao: "atual", data: "2026-10-22" } } }));
    api.mockResolvedValueOnce(dados);
    const tr = linhaDa(await abrir(), "33ª medição");
    expect(texto(tr.querySelector("td.k-tabela__acao"))).toBe("Aguardando pagamento");
    expect(texto(tr.querySelector("td.med-vez"))).toBe("27 dias úteisPagamento · desde 22/10");
    expect(tr.querySelector("td.med-vez .k-parada")!.className.trim()).toBe("k-parada");
  });

  it("o ato da vez: a não iniciada leva à Nova medição na competência; o órgão mostra o SIGA; quem consulta lê \"Próximo:\"", async () => {
    const tabela = await abrir();
    const alfa = linhasDa(tabela).find(tr => tr.querySelector(".k-tabela__titulo")?.textContent === "Sede Alfa")!;
    expect(texto(alfa.querySelector("th .k-tabela__sub"))).toBe("última em set/2026");
    expect(texto(within(alfa).getAllByRole("cell")[0])).toBe("Não iniciada");
    expect(within(alfa).getByRole("link", { name: "Iniciar medição: Sede Alfa" }).getAttribute("href")).toBe("/obras/1/medicoes/nova?competencia=2026-10");
    const gama = linhaDa(tabela, "12ª medição");
    expect(within(gama).getByRole("link", { name: "Gerência de Medição, abrir o processo no SIGA" }).getAttribute("href")).toBe("https://siga.exemplo.com.br/p/77");
    cleanup();
    const vista = await abrir("/medicoes/mes?competencia=2026-10", "diretoria");
    expect(texto(within(linhaDa(vista, "21ª medição")).getAllByRole("cell")[7])).toBe("Próximo: Gerar espelho");
    expect(within(vista).queryAllByRole("link", { name: /:/ })).toHaveLength(0);
  });

  it("o CSV leva o mesmo recorte; o contratante filtra a tabela, a faixa e a nota do encerramento", async () => {
    await abrir("/medicoes/mes?competencia=2026-10&etapa=em-analise&contratante=SINFRA");
    expect(screen.getByRole("link", { name: "Exportar CSV" }).getAttribute("href"))
      .toBe("/api/medicoes/mes.csv?competencia=2026-10&contratante=SINFRA&etapa=em_analise");
    expect(faixa().getAllByRole("button").map(b => texto(b.querySelector(".k-faixa-etapas__valor")))).toEqual(["—", "R$ 100.000,00", "—", "—", "R$ 49.000,00", "—"]);
    expect(texto(document.querySelector(".med-nota"))).toMatch(/^1 obra com contrato em encerramento não entra em outubro de 2026: Escola Ômega\./);
    // o chip conta as linhas da etapa escolhida: sem a etapa, o outro contratante aparece
    expect(within(screen.getByRole("group", { name: "Contratante" })).queryByRole("button", { name: /^SES-MT/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro de etapa" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Contratante" })).getByRole("button", { name: /^SES-MT/ }));
    expect(busca()).toEqual({ competencia: "2026-10", contratante: "SES-MT" });
    expect(document.querySelector(".med-nota")).toBeNull();
  });

  it("a busca sem resultado mostra o vazio por filtro, que limpa; o ?mes= antigo vale como competência", async () => {
    await abrir("/medicoes/mes?mes=2026-09&busca=nada");
    expect(api).toHaveBeenCalledWith("/api/medicoes/mes?competencia=2026-09");
    const tabela = screen.getByRole("table", { name: "Obras da competência" });
    expect(texto(tabela.querySelector(".k-vazio__texto"))).toBe("Nenhuma medição com esses filtros: set/2026 · “nada”.");
    fireEvent.click(within(tabela).getByRole("button", { name: "Limpar filtros" }));
    expect(busca()).toEqual({ mes: "2026-09" });
  });

  it("a falha diz a competência e o \"Tentar novamente\" lê de novo", async () => {
    let falhar = true;
    api.mockImplementation(async () => { if (falhar) throw new Error("falhou"); return mes("2026-10"); });
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta.querySelector(".k-falha__titulo"))).toBe("Não foi possível ler outubro de 2026.");
    falhar = false;
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table", { name: "Obras da competência" })).toBeTruthy();
  });

  it("a falha ao trocar de mês tira da tela a faixa, os contratantes e a contagem do mês anterior", async () => {
    let falhar = false;
    api.mockImplementation(async (url: string) => {
      if (falhar) throw new Error("falhou");
      return mes(url.endsWith("competencia=2026-10") ? "2026-10" : "2026-11");
    });
    await abrir("/medicoes/mes");
    const daFaixa = () => screen.queryByRole("group", { name: /^Etapas da competência/ });
    expect(texto(daFaixa())).toContain("3 de 4 obras já enviaram");
    falhar = true;
    await act(async () => { trocarBusca({ competencia: "2026-10" }); });
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta)).toContain("Nenhum número de outro mês é mostrado no lugar.");
    expect(texto(screen.getByRole("heading", { level: 2, name: "Outubro de 2026" }))).toBe("Outubro de 2026");
    expect(daFaixa()).toBeNull();
    const pagina = texto(document.body);
    for (const doOutroMes of ["187.000,00", "obras já enviaram", "obras ativas", "SES-MT", "SINFRA"]) expect(pagina).not.toContain(doOutroMes);
    // as setas continuam: dá para voltar ao mês que tinha aberto ou ler de novo o que falhou
    expect((screen.getByRole("button", { name: "Próxima competência" }) as HTMLButtonElement).disabled).toBe(false);
    // enquanto a nova leitura não chega, os números do outro mês não voltam
    let chegar: (m: Mes) => void = () => {};
    api.mockImplementation(() => new Promise<Mes>(r => { chegar = r; }));
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Carregando as medições")).toBeTruthy();
    expect(texto(document.body)).not.toContain("187.000,00");
    await act(async () => { chegar(mes("2026-10")); });
    expect(await screen.findByRole("table", { name: "Obras da competência" })).toBeTruthy();
    expect(texto(daFaixa())).toContain("3 de 4 obras já enviaram");
  });

  it.each(["Próxima competência", "Voltar para a competência atual"])("a volta à competência atual por \"%s\" mostra que está lendo e, se falha, avisa e tira os números do outro mês", async (botao) => {
    await abrir("/medicoes/mes?competencia=2026-10");
    let recusar: (e: Error) => void = () => {};
    api.mockImplementation(() => new Promise((_, r) => { recusar = r; }));
    fireEvent.click(screen.getByRole("button", { name: botao }));
    // o endereço da atual não leva a competência; o título já é o dela enquanto a leitura não chega
    expect(window.location.search).toBe("");
    expect(screen.getByRole("heading", { level: 2, name: "Novembro de 2026" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Carregando novembro de 2026" })).toBeTruthy();
    await act(async () => { recusar(new Error("falhou")); });
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta.querySelector(".k-falha__titulo"))).toBe("Não foi possível ler novembro de 2026.");
    expect(texto(document.body)).not.toContain("187.000,00");
    responder();
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table", { name: "Obras da competência" })).toBeTruthy();
    expect(texto(screen.getByRole("group", { name: /^Etapas da competência/ }))).toContain("187.000,00");
  });

  it("a falha de uma competência some quando o endereço muda para outra, antes da resposta nova", async () => {
    let soltar: (m: Mes) => void = () => {};
    api.mockImplementation(async (url: string) => {
      if (url.endsWith("competencia=2026-10")) throw new Error("falhou");
      return await new Promise<Mes>(r => { soltar = r; });
    });
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    render(<Tela />);
    expect(texto((await screen.findByRole("alert")).querySelector(".k-falha__titulo"))).toBe("Não foi possível ler outubro de 2026.");
    await act(async () => { trocarBusca({ competencia: "2026-09" }); });
    expect(screen.queryByRole("alert")).toBeNull();                     // nao fica a falha de outubro na tela de setembro
    await act(async () => { soltar(mes("2026-09")); });
    expect(await screen.findByRole("table", { name: "Obras da competência" })).toBeTruthy();
  });

  it("o nome da obra com o nº em cinza (ADR 0020) e a não iniciada sem medição nenhuma diz \"sem medições\"", async () => {
    const base = mes("2026-10");
    const g = base.grupos[1];
    api.mockImplementation(async () => ({ ...base, grupos: [base.grupos[0], { ...g, linhas: [
      { ...GAMA, obra: "082/2025 · Rodovia Gama", obra_numero: "082/2025" }, MU,
      { ...ALFA, contrato_id: 5, obra: "Ponte Nova", contratante: "SINFRA", ultima_competencia: null }] }] }));
    const tabela = await abrir();
    const titulo = [...tabela.querySelectorAll("a.k-tabela__titulo")].find(a => a.textContent === "082/2025 · Rodovia Gama")!;
    expect(titulo.querySelector(".k-tabela__numero")?.textContent).toBe("082/2025 ·");
    const nova = linhasDa(tabela).find(tr => tr.querySelector(".k-tabela__titulo")?.textContent === "Ponte Nova")!;
    expect(texto(nova.querySelector("th .k-tabela__sub"))).toBe("sem medições");
  });
});

describe("Exportar CSV da competência", () => {
  beforeEach(() => { responder(); });
  afterEach(() => { cleanup(); api.mockReset(); baixarArquivo.mockReset(); window.history.replaceState(null, "", "/"); });
  const abrirComMensagens = async (endereco = "/medicoes/mes?competencia=2026-10&contratante=SINFRA") => {
    window.history.replaceState(null, "", endereco);
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    await screen.findByRole("table", { name: "Obras da competência" });
  };
  const exportar = () => screen.getByRole("link", { name: "Exportar CSV" });
  const falha = () => screen.queryByText("Não foi possível baixar.")?.closest<HTMLElement>(".k-falha") ?? null;

  it("“Baixando…” no clique, um pedido só, e no fim “Baixado” com o nome do arquivo", async () => {
    let entregar!: (nome: string) => void;
    baixarArquivo.mockReturnValue(new Promise<string>(ok => { entregar = ok; }));
    await abrirComMensagens();
    expect(exportar().className).toBe("k-botao k-botao--contorno");       // em repouso, o mesmo botão de antes
    fireEvent.click(exportar());
    fireEvent.click(screen.getByRole("link", { name: "Baixando…" }));
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([["/api/medicoes/mes.csv?competencia=2026-10&contratante=SINFRA", "medicoes-2026-10.csv"]]);
    await act(async () => { entregar("medicoes-2026-10-sinfra.csv"); });
    expect(await screen.findByText("Baixado: medicoes-2026-10-sinfra.csv")).toBeTruthy();
    expect(exportar()).toBeTruthy();
  });

  it("na falha, o motivo e “Tentar novamente” acima da tabela, que continua na tela", async () => {
    baixarArquivo.mockRejectedValueOnce(new ApiErro(0, "Sem conexão com o servidor.")).mockResolvedValueOnce("medicoes-2026-10-sinfra.csv");
    await abrirComMensagens();
    fireEvent.click(exportar());
    await screen.findByText("Não foi possível baixar.");
    expect(falha()!.textContent).toContain("Sem conexão com o servidor.");
    expect(falha()!.nextElementSibling).toBe(screen.getByRole("region", { name: "Tabela da competência" }));
    fireEvent.click(within(falha()!).getByRole("button", { name: "Tentar novamente" }));
    expect(falha()).toBeNull();
    expect(await screen.findByText("Baixado: medicoes-2026-10-sinfra.csv")).toBeTruthy();
  });

  // o botao do outro mes girava com o arquivo deste, e o clique nele nao fazia nada
  it("trocado o mês com o arquivo a caminho, o botão baixa o do mês novo, e os dois chegam", async () => {
    const entregar: ((nome: string) => void)[] = [];
    baixarArquivo.mockImplementation(() => new Promise<string>(ok => { entregar.push(ok); }));
    await abrirComMensagens("/medicoes/mes?competencia=2026-10");
    fireEvent.click(exportar());
    await act(async () => { trocarBusca({ competencia: "2026-09" }); });
    fireEvent.click(exportar());
    expect(baixarArquivo.mock.calls.map(c => c[1])).toEqual(["medicoes-2026-10.csv", "medicoes-2026-09.csv"]);
    expect(screen.getByRole("link", { name: "Baixando…" })).toBeTruthy();
    await act(async () => { entregar[1]("medicoes-2026-09.csv"); });
    await act(async () => { entregar[0]("medicoes-2026-10.csv"); });
    expect(await screen.findByText("Baixado: medicoes-2026-09.csv")).toBeTruthy();
    expect(await screen.findByText("Baixado: medicoes-2026-10.csv")).toBeTruthy();
    expect(exportar()).toBeTruthy();
  });

  it("a falha é do recorte pedido: trocado o mês, ela sai; a que chega depois diz de qual arquivo é", async () => {
    let recusar!: (e: Error) => void;
    baixarArquivo.mockRejectedValueOnce(new ApiErro(500, "Falhou")).mockReturnValueOnce(new Promise((_, erro) => { recusar = erro; }));
    await abrirComMensagens();
    fireEvent.click(exportar());
    await screen.findByText("Não foi possível baixar.");
    await act(async () => { trocarBusca({ competencia: "2026-09" }); });
    expect(falha()).toBeNull();
    fireEvent.click(exportar());
    await act(async () => { trocarBusca({ competencia: "2026-08" }); });
    await act(async () => { recusar(new ApiErro(500, "Falhou")); });
    expect(await screen.findByText("Não foi possível baixar medicoes-2026-09.csv")).toBeTruthy();
    expect(falha()).toBeNull();
  });
});

describe("Medições: o Mês com a resposta de antes (memoria.ts)", () => {
  afterEach(() => { cleanup(); esquecer(); api.mockReset(); window.history.replaceState(null, "", "/"); });
  const url = (c: string) => `/api/medicoes/mes?competencia=${c}`;

  it("volta com a competência na tela antes de o servidor responder, e pergunta de novo", async () => {
    await jaLidas({ [url("2026-10")]: mes("2026-10") });
    api.mockImplementation(calado);
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    expect(piscouEsqueleto(() => render(<Tela />))).toBe(false);
    expect(linhasDa(screen.getByRole("table", { name: "Obras da competência" })).length).toBeGreaterThan(0);
    expect(api.mock.calls.map(c => c[0])).toEqual([url("2026-10")]);
  });

  it("ir a uma competência já vista mostra a dela na hora, sem o cinza da troca nem o número da outra", async () => {
    await jaLidas({ [url("2026-10")]: mes("2026-10"), [url("2026-09")]: mes("2026-09") });
    api.mockImplementation(calado);
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    render(<Tela />);
    act(() => trocarBusca({ competencia: "2026-09" }));
    const tabela = screen.getByRole("table", { name: "Obras da competência" });
    expect(tabela.hasAttribute("data-estado")).toBe(false);
    expect(screen.getByRole("heading", { level: 2, name: "Setembro de 2026" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: /^Carregando/ })).toBeNull();
    // a que nao foi vista continua como sempre: a anterior no cinza ate' chegar
    act(() => trocarBusca({ competencia: "2026-08" }));
    expect(screen.getByRole("table", { name: "Obras da competência" }).getAttribute("data-estado")).toBe("relendo");
  });

  it("Exportar CSV espera a conferência: o arquivo e a tela nunca dizem valores diferentes", async () => {
    await jaLidas({ [url("2026-10")]: mes("2026-10"), [url("2026-09")]: mes("2026-09") });
    let responder: (d: unknown) => void = () => {};
    api.mockImplementation(() => new Promise(ok => { responder = ok; }));
    const desligado = () => {
      expect(screen.queryByRole("link", { name: "Exportar CSV" })).toBeNull();
      expect((screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement).disabled).toBe(true);
    };
    const destino = () => screen.getByRole("link", { name: "Exportar CSV" }).getAttribute("href");
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    render(<Tela />);
    desligado();
    await act(async () => { responder(mes("2026-10")); });
    expect(destino()).toBe("/api/medicoes/mes.csv?competencia=2026-10");
    // ir a outra competencia ja' vista tambem abre com a resposta de antes
    act(() => trocarBusca({ competencia: "2026-09" }));
    desligado();
    await act(async () => { responder(mes("2026-09")); });
    expect(destino()).toBe("/api/medicoes/mes.csv?competencia=2026-09");
  });

  it("trocar de competência no meio da conferência: a nova não fica cinza nem segura o Exportar CSV pela resposta da anterior", async () => {
    await jaLidas({ [url("2026-10")]: mes("2026-10") });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      api.mockImplementation((c: string) => (c === url("2026-10") ? calado() : Promise.resolve(mes("2026-08"))));
      window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
      render(<Tela />);
      act(() => { vi.advanceTimersByTime(300); });
      const cartao = () => screen.getByRole("region", { name: "Tabela da competência" });
      expect(cartao().getAttribute("data-estado")).toBe("relendo");
      await act(async () => { trocarBusca({ competencia: "2026-08" }); });
      expect(screen.getByRole("heading", { level: 2, name: "Agosto de 2026" })).toBeTruthy();
      expect(cartao().hasAttribute("data-estado")).toBe(false);
      expect(screen.getByRole("link", { name: "Exportar CSV" }).getAttribute("href")).toBe("/api/medicoes/mes.csv?competencia=2026-08");
    } finally { vi.useRealTimers(); }
  });

  it("a conferência que falha tira o número de antes e diz qual competência não foi lida", async () => {
    await jaLidas({ [url("2026-10")]: mes("2026-10") });
    api.mockRejectedValue(new Error("falhou"));
    window.history.replaceState(null, "", "/medicoes/mes?competencia=2026-10");
    render(<Tela />);
    expect(await screen.findByText("Não foi possível ler outubro de 2026.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Obras da competência" })).toBeNull();
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desfazerRegistro } from "./desfazerRegistro";
import type { ComQuem } from "./filaMedicoes";
import type { AtoDaLista, LinhaDaLista, LinhaDoMes, ListaMedicoes, Mes, SigaDaLinha, TomDaParada } from "./listaMedicoes";
import type { Usuario } from "./Login";
import MedicoesLista from "./MedicoesLista";
import { ir, useRota, type AbaMedicoes } from "./rota";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// Obras, medições e valores inventados. A resposta é a de GET /api/medicoes/lista (`fila_medicoes.lista`).
const usuario = { id: 1, nome: "Pessoa da Engenharia", email: "eng@exemplo.com.br", perfil: "admin" } as Usuario;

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
    parada: passo === 0 || passo === 6 ? null : { dias_uteis: dias, desde: dias === null ? null : "2026-11-20", hoje: false, tom: tom(dias) },
    acao: ATO[passo], nota_enviada_em: null, siga: null,
    pedido_centavos: pedido, aprovado_centavos: aprovado, aprovado_com_pedido_centavos: ha ? aprovado : null, pedido_do_aprovado_centavos: ha ? pedido : null,
    abaixo_do_pedido_centavos: ha ? Math.max(0, pedido - aprovado) : null, acima_do_pedido_centavos: ha ? Math.max(0, aprovado - pedido) : null,
    ...extra,
  };
}
const SIGA: SigaDaLinha = { sem_processo: false, processo_id: 77, setor: "Gerência de Medição", link: null, dias_sem_movimentacao: 12,
  sobrestado: false, lido_em: "2026-12-01T09:00:00", situacao_tempo: null };
const LOTUFO = [
  linha(41, "041/2025 · Corredor Iota", 3, 22, 87139025, 86800410, { competencia: "2026-09", obra_numero: "041/2025" }),
  linha(21, "Hospital Delta", 3, 12, 47800000, 47156030, { contratante: "SES-MT" }),
  linha(4, "Maternidade Beta", 1, 6, 41238055, null, { contratante: "Pref. de Exemplo" }),
  linha(44, "Terminais Kapa", 5, null, 65512075, 65512075),
  linha(1, "Sede Alfa", 0, null, null, null, { competencia: "2026-11", ultima_competencia: "2026-09" }),
];
const LISTA: ListaMedicoes = {
  hoje: "2026-12-02", em_trabalho: "2026-11", obras: [],
  limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 },
  numeros: { abertas: 9, com: { lotufo: 5, faturamento: 2, orgao: 2 }, concluidas: 2 },
  grupos: [
    { com_quem: "lotufo", linhas: LOTUFO },
    { com_quem: "faturamento", linhas: [linha(6, "Estações Épsilon", 4, 9, 74200000, 74200000, { acao: "anexar_nota" }),
      linha(7, "Ponte Mu", 4, 3, 10000000, 10000000)] },
    { com_quem: "orgao", linhas: [linha(12, "Rodovia Gama", 2, 48, 128465040, null, { competencia: "2026-08", siga: SIGA }),
      linha(17, "Estações Lambda", 2, 4, 96321000, null, { siga: { sem_processo: true } })] },
  ],
  concluidas: [
    linha(11, "Trincheira Zeta", 6, null, 88431020, 88431020, { nota_enviada_em: "2026-12-01" }),
    linha(10, "Pavimentação Eta", 6, null, 55987015, 56211075, { nota_enviada_em: "2026-12-01", contratante: "MTPAR" }),
  ],
};

// a competência atual da janela Nova medição (GET /api/medicoes/mes)
const linhaMes = (contrato_id: number, obra: string, extra: Partial<LinhaDoMes>): LinhaDoMes => ({
  contrato_id, obra, obra_numero: null, contratante: "SINFRA", encerrando: false, ativa: true, inicio: null, medicao_id: null, medicao_ids: [], numero: null,
  medicao: null, nao_iniciada: true, ultima_competencia: null, etapa: "a_enviar", etapas: {}, passo: null, com_quem: "lotufo", acao: null,
  parada: null, boletim_em: null, protocolo: null, siga: null, valor_centavos: null, pedido_centavos: null, aprovado_centavos: null,
  aprovado_com_pedido_centavos: null, pedido_do_aprovado_centavos: null, abaixo_do_pedido_centavos: null, acima_do_pedido_centavos: null, ...extra,
});
const FAIXA = { etapas: [], total_centavos: 0, obras: 2, obras_enviaram: 1 };
const MES: Mes = {
  hoje: "2026-12-02", em_trabalho: "2026-11", competencia: "2026-11", primeira: "2025-01", rm_lido_em: null,
  limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 }, faixas: { todos: FAIXA, por_contratante: {} },
  grupos: [{ contratante: "SINFRA", obras: 2, linhas: [
    linhaMes(1, "Sede Alfa", {}),
    // a obra encerrada com medicao na competencia aparece no Mes, mas nao na janela (so' as ativas)
    linhaMes(30, "Ponte Encerrada", { ativa: false, nao_iniciada: false, medicao_id: 300, medicao_ids: [300], numero: 3, medicao: "3ª medição",
      etapa: "protocolado" }),
    linhaMes(12, "Rodovia Gama", { nao_iniciada: false, medicao_id: 120, medicao_ids: [120], numero: 12, medicao: "12ª medição", etapa: "em_analise",
      passo: { numero: 2, nome: "Análise do órgão" }, com_quem: "orgao" }),
    // O encerramento de outra medição da mesma obra não pode esconder a 12ª ainda em análise.
    linhaMes(12, "Rodovia Gama", { nao_iniciada: false, medicao_id: 121, medicao_ids: [121], numero: 13,
      medicao: "13ª medição", etapa: "sem_valor", aprovado_centavos: 0, com_quem: null }),
  ], pedido_centavos: null, aprovado_centavos: null, aprovado_com_pedido_centavos: null, pedido_do_aprovado_centavos: null,
  abaixo_do_pedido_centavos: null }],
  encerramento: [{ contrato_id: 90, obra: "Escola Ômega", contratante: "SINFRA" }],
};

function responder(lista: Partial<ListaMedicoes> = {}) {
  api.mockImplementation(async (url: string) => {
    if (url === "/api/medicoes/lista") return { ...LISTA, ...lista };
    if (url === "/api/medicoes/mes") return MES;
    throw new Error(`rota inesperada: ${url}`);
  });
}

/** A tela como o App a monta: os filtros vêm da busca do endereço. */
function Tela({ perfil = "admin" as Usuario["perfil"], aba = "fila" as AbaMedicoes }) {
  const { busca } = useRota();
  return <MedicoesLista usuario={{ ...usuario, perfil }} aba={aba} busca={busca} ir={ir} />;
}
async function abrir(endereco = "/medicoes", perfil: Usuario["perfil"] = "admin") {
  window.history.replaceState(null, "", endereco);
  render(<Tela perfil={perfil} />);
  return await screen.findByRole("table", { name: "Medições em aberto" });
}
const texto = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const nomes = (tabela: HTMLElement) => [...tabela.querySelectorAll("th[scope=row] a.k-tabela__titulo")].map(a => a.textContent);
const linhaDa = (tabela: HTMLElement, nome: string) =>
  [...tabela.querySelectorAll("th[scope=row] a.k-tabela__titulo")].find(a => a.textContent === nome)!.closest("tr") as HTMLElement;
// as partes de um bloco de dias (.k-parada): os dias e o apoio
const partesDa = (el: Element | null | undefined) => [texto(el?.querySelector(".k-parada__dias")), texto(el?.querySelector(".k-parada__apoio"))];
const celulas = (tabela: HTMLElement, nome: string) => within(linhaDa(tabela, nome)).getAllByRole("cell");

describe("Medições: a Fila no kit, por responsável (#925)", () => {
  beforeEach(() => { responder(); });
  afterEach(() => { vi.useRealTimers(); cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("o registro do envio desfeito pela mensagem do canto volta a medição ao passo dela, sem recarregar a página", async () => {
    const tabela = await abrir();
    expect(texto(celulas(tabela, "Ponte Mu")[0])).toContain("Notas");
    const [lotufo, faturamento, orgao] = LISTA.grupos;
    responder({ grupos: [{ ...lotufo, linhas: [...lotufo.linhas, linha(7, "Ponte Mu", 3, 0, 10000000, 10000000)] },
      { ...faturamento, linhas: faturamento.linhas.filter(l => l.contrato_id !== 7) }, orgao] });
    await act(() => desfazerRegistro({ medicaoId: 70, oQue: "o registro do envio", onde: "Ponte Mu, 7ª medição", ate: Date.now() + 55_000,
      pedir: async () => ({}), jaDesfeito: async () => true, feito: { titulo: "Registro do envio desfeito." }, mostrar: () => {}, retirar: () => {},
      aoDesfazer: () => false, aoFalhar: () => false }));
    await waitFor(() => expect(texto(celulas(tabela, "Ponte Mu")[0])).toContain("Espelhos"));
  });

  it("depois do Desfazer, a lista na tela é a de antes até o servidor responder: ele demora, e ela diz; ele falha, e ela sai", async () => {
    const desfazer = () => act(() => desfazerRegistro({ medicaoId: 70, oQue: "o registro do envio", onde: "Ponte Mu, 7ª medição", ate: Date.now() + 55_000,
      pedir: async () => ({}), jaDesfeito: async () => true, feito: { titulo: "Registro do envio desfeito." }, mostrar: () => {}, retirar: () => {},
      aoDesfazer: () => false, aoFalhar: () => false }));
    await abrir();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let cair!: (e: Error) => void;
    api.mockImplementation(() => new Promise((_, falha) => { cair = falha; }));
    await desfazer();
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.getByRole("region", { name: "Fila de medições" }).getAttribute("data-estado")).toBe("relendo");
    await act(async () => { cair(new Error("caiu")); });
    vi.useRealTimers();
    expect(screen.queryByRole("table", { name: "Medições em aberto" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível ler as medições.");
    responder();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Fila de medições" }).hasAttribute("data-estado")).toBe(false);
  });

  it("a obra não iniciada que já lançou a medição à mão abre a página dela; a prevista que a Nova medição continua segue para lá", async () => {
    const [lotufo, ...resto] = LISTA.grupos;
    responder({ grupos: [{ ...lotufo, linhas: [
      linha(8, "Obra Lançada", 0, null, null, null, { competencia: "2026-11", prevista: { id: 81, medicao: "1ª medição", a_mao: true } }),
      linha(9, "Obra Prevista", 0, null, null, null, { competencia: "2026-11", prevista: { id: 91, medicao: "2ª medição", a_mao: false } })] }, ...resto] });
    const tabela = await abrir();
    const lancada = linhaDa(tabela, "Obra Lançada"), prevista = linhaDa(tabela, "Obra Prevista");
    expect(within(lancada).getByRole("link", { name: "Abrir a medição: Obra Lançada" }).getAttribute("href")).toBe("/obras/8/medicoes/81");
    expect(texto(lancada)).toContain("1ª medição prevista");
    expect(within(prevista).getByRole("link", { name: "Iniciar medição: Obra Prevista" }).getAttribute("href")).toBe("/obras/9/medicoes/nova?competencia=2026-11");
    expect(texto(prevista)).toContain("sem medições");         // o nº que a Nova medicao vai usar pode ser outro
  });

  it("abre com o título, as três vistas com a contagem na Fila, as colunas e os grupos por responsável", async () => {
    const tabela = await abrir();
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/lista");
    expect(texto(screen.getByRole("heading", { level: 1 }))).toBe("Medições");
    // a contagem da Fila chega numa renderização depois da tabela: espera por ela, senão a CI lenta lê "Fila" sem o número
    await waitFor(() => {
      const vistas = within(screen.getByRole("navigation", { name: "Vistas de Medições" })).getAllByRole("link");
      expect(vistas.map(l => [l.textContent?.replace(/ · .*/, ""), l.getAttribute("href"), l.getAttribute("aria-current")]))
        .toEqual([["Fila9", "/medicoes", "page"], ["Mês", "/medicoes/mes", null], ["12 meses", "/medicoes/12-meses", null]]);
    });
    expect(within(tabela.querySelector("thead")!).getAllByRole("columnheader").map(c => texto(c.querySelector(".med-gatilho-texto, .k-so-leitor") ?? c)))
      .toEqual(["Medição", "Passo", "Sem movimentação", "Solicitado", "Aprovado", "Ação"]);
    const grupos = [...tabela.querySelectorAll("tr.k-tabela__grupo th")].map(texto);
    expect(grupos.slice(0, 3)).toEqual(["Responsável: Lotufo5", "Responsável: faturamento2· emissão das notas", "Responsável: órgão2· análise e boletim"]);
    // a ordem é a do servidor (a mais tempo sem movimentação primeiro): a tela não ordena
    expect(nomes(tabela)).toEqual(["041/2025 · Corredor Iota", "Hospital Delta", "Maternidade Beta", "Terminais Kapa", "Sede Alfa",
      "Estações Épsilon", "Ponte Mu", "Rodovia Gama", "Estações Lambda"]);
    expect(tabela.textContent).not.toMatch(/atraso|régua|Registrar cobrança/i);
  });

  it("a revisão registrada e não enviada mostra o passo Planilha e carta e o botão que abre esse passo", async () => {
    responder({ grupos: [{ com_quem: "lotufo", linhas: [linha(12, "Rodovia Gama", 1, 3, 128465040, null, { acao: "enviar_revisao" })] }] });
    const c = celulas(await abrir(), "Rodovia Gama");
    expect(texto(c[0])).toContain("Planilha e carta");
    const ato = within(c[4]).getByRole("link", { name: "Enviar revisão: 12ª medição de Rodovia Gama" });
    expect(ato.getAttribute("href")).toMatch(/#passo-1$/);
  });

  it("a dica do Passo diz a etapa de cada passo, com a revisão por enviar e a nota por validar", async () => {
    render(<Tela />);
    const dica = (await screen.findAllByRole("columnheader", { name: /^Passo/ }))[0].textContent;
    expect(dica).toContain("Planilha e carta = A enviar ou, com revisão por enviar, Em análise;");
    expect(dica).toContain("Espelhos e Notas = Boletim ou, com a nota emitida por validar, Nota;");
  });

  it("a linha: o nome com o nº em cinza, a medição, a competência e o contratante, o passo com o trilho, os dias e os valores", async () => {
    const tabela = await abrir();
    const cab = within(linhaDa(tabela, "041/2025 · Corredor Iota")).getByRole("rowheader");
    expect(cab.querySelector(".k-tabela__numero")?.textContent).toBe("041/2025 ·");
    expect(texto(cab.querySelector(".k-tabela__sub"))).toBe("41ª medição · competência set/2026 · SINFRA");
    expect(within(cab).getByRole("link").getAttribute("href")).toBe("/obras/41/medicoes/410");
    const c = celulas(tabela, "041/2025 · Corredor Iota");
    expect(texto(c[0])).toBe("Espelhos");
    expect(screen.getAllByRole("img", { name: "Espelhos, passo 3 de 5" })).toHaveLength(2);
    expect(partesDa(c[1])).toEqual(["22 dias úteis", "desde 20/11"]);
    expect(texto(c[2])).toBe("R$ 871.390,25");
    // o aprovado com o selo da diferença contra o solicitado; os reais na dica
    expect(texto(c[3])).toMatch(/^R\$ 868\.004,10↓ 0,4%R\$ 3\.386,15 abaixo do solicitado$/);
  });

  it("a linha da medição em que o órgão respondeu e ninguém classificou diz o dia e leva à resposta", async () => {
    LISTA.grupos[0].linhas.find(l => l.contrato_id === 41)!.orgao_respondeu_em = "2026-12-01T14:00:00Z";
    try {
      const tabela = await abrir();
      const link = within(tabela).getByRole("link", { name: /^Ver a resposta do órgão: 41ª medição/ });
      expect([link.textContent, link.getAttribute("href")]).toEqual(["Órgão respondeu em 01/12", "/obras/41/medicoes/410#respostas"]);
      expect(within(tabela).getAllByRole("link", { name: /^Ver a resposta do órgão/ })).toHaveLength(1);
    } finally { delete LISTA.grupos[0].linhas.find(l => l.contrato_id === 41)!.orgao_respondeu_em; }
  });

  it("o critério 10/20 pinta os dias pelo tom do servidor; o passo sem data diz \"sem data\"", async () => {
    const tabela = await abrir();
    const parada = (nome: string) => celulas(tabela, nome)[1].querySelector(".k-parada")?.className;
    expect(parada("041/2025 · Corredor Iota")).toBe("k-parada k-parada--ruim");
    expect(parada("Hospital Delta")).toBe("k-parada k-parada--alerta");
    expect(parada("Maternidade Beta")).toBe("k-parada");
    expect(texto(celulas(tabela, "Terminais Kapa")[1].querySelector(".k-parada__dias"))).toBe("sem data");
    expect(texto(celulas(tabela, "Sede Alfa")[1])).toBe("—");
  });

  it("“hoje” só no dia do evento: o do sábado, lido na segunda, diz “menos de 1 dia útil”, no passo e no SIGA", async () => {
    const parada = { dias_uteis: 0, desde: "2026-11-28", hoje: false, tom: "neutro" as const };
    const lista = { ...LISTA, grupos: [{ com_quem: "orgao" as const, linhas: [
      linha(1, "Sede Alfa", 2, 0, null, null, { parada, siga: { ...SIGA, dias_sem_movimentacao: 0, situacao_tempo: "andamento" } }),
      linha(2, "Sede Beta", 2, 0, null, null, { parada: { ...parada, desde: LISTA.hoje, hoje: true }, siga: { ...SIGA, dias_sem_movimentacao: 0, situacao_tempo: "feito" } })] }] };
    api.mockImplementation(async () => lista);
    await abrir();
    const paradas = [...document.querySelectorAll("tbody .k-parada__dias")].map(e => texto(e));
    expect(paradas).toEqual(["menos de 1 dia útil", "sem movimentação há menos de 1 dia útil", "hoje", "movimentado hoje"]);
  });

  it("a não iniciada diz a última medição da obra, ou \"sem medições\"", async () => {
    const tabela = await abrir();
    const sub = () => texto(within(linhaDa(tabela, "Sede Alfa")).getByRole("rowheader").querySelector(".k-tabela__sub"));
    expect(sub()).toBe("última em set/2026 · competência nov/2026 · SINFRA");
    cleanup();
    const semNenhuma = structuredClone(LISTA);
    semNenhuma.grupos.flatMap(g => g.linhas).find(l => l.obra === "Sede Alfa")!.ultima_competencia = null;
    api.mockImplementation(async () => semNenhuma);
    const outra = await abrir();
    expect(texto(within(linhaDa(outra, "Sede Alfa")).getByRole("rowheader").querySelector(".k-tabela__sub")))
      .toBe("sem medições · competência nov/2026 · SINFRA");
  });

  it("o ato: botão na linha da Lotufo, levando ao passo da medição; a não iniciada vai à Nova medição na competência dela", async () => {
    const tabela = await abrir();
    const delta = within(linhaDa(tabela, "Hospital Delta")).getByRole("link", { name: "Gerar espelho: 21ª medição de Hospital Delta" });
    expect([delta.textContent, delta.getAttribute("href")]).toEqual(["Gerar espelho", "/obras/21/medicoes/210#passo-3"]);
    // #1029: o espelho ja' feito por fora e' a outra saida do passo, no mesmo lugar
    const fora = within(linhaDa(tabela, "Hospital Delta")).getByRole("link", { name: "Espelho já feito por fora? Registrar: 21ª medição de Hospital Delta" });
    expect([fora.textContent, fora.getAttribute("href")]).toEqual(["Já feito por fora?", "/obras/21/medicoes/210#passo-3"]);
    expect(within(linhaDa(tabela, "Maternidade Beta")).getByRole("link", { name: /^Enviar ao órgão:/ })).toBeTruthy();
    const iniciar = within(linhaDa(tabela, "Sede Alfa")).getByRole("link", { name: "Iniciar medição: Sede Alfa" });
    expect(iniciar.getAttribute("href")).toBe("/obras/1/medicoes/nova?competencia=2026-11");
    expect(texto(celulas(tabela, "Sede Alfa")[0])).toBe("Não iniciada");
    expect(within(linhaDa(tabela, "Sede Alfa")).getByRole("link", { name: "Sede Alfa" }).getAttribute("href")).toBe("/obras/1/medicoes");
  });

  it("o faturamento: \"Anexar PDF da nota\" quando o servidor manda (7 dias úteis ou mais); antes, só o responsável", async () => {
    const tabela = await abrir();
    const anexar = within(linhaDa(tabela, "Estações Épsilon")).getByRole("link", { name: "Anexar PDF da nota: 6ª medição de Estações Épsilon" });
    expect(anexar.getAttribute("href")).toBe("/obras/6/medicoes/60#passo-4");
    expect(texto(celulas(tabela, "Ponte Mu")[4])).toBe("Responsável: faturamento");
  });

  it("o órgão: o SIGA na linha, com o setor, os dias pelo critério do SIGA e a leitura; sem processo, diz que não há", async () => {
    const tabela = await abrir();
    const gama = celulas(tabela, "Rodovia Gama")[4];
    expect(within(gama).getByRole("link", { name: /Gerência de Medição/ }).getAttribute("href")).toBe("/siga?processo=77");
    expect(partesDa(gama)).toEqual(["sem movimentação há 12 dias úteis", "no SIGA · lido em 01/12"]);
    expect(gama.querySelector(".k-parada")?.className).toBe("k-parada k-parada--ruim");
    expect(texto(celulas(tabela, "Estações Lambda")[4])).toBe("Responsável: órgãosem processo no SIGA");
  });

  it("sem o SIGA na resposta (o perfil sem ver_siga), a linha do órgão não diz que não há processo", async () => {
    const semSiga = structuredClone(LISTA);
    for (const l of semSiga.grupos.flatMap(g => g.linhas)) if (l.com_quem === "orgao") l.siga = null;
    api.mockImplementation(async () => semSiga);
    const tabela = await abrir();
    expect(texto(celulas(tabela, "Estações Lambda")[4])).toBe("Responsável: órgão");
    expect(texto(celulas(tabela, "Rodovia Gama")[4])).toBe("Responsável: órgão");
  });

  it("quem só consulta lê \"Próximo: <ato>\", sem botão nem Nova medição", async () => {
    const tabela = await abrir("/medicoes", "diretoria");
    expect(within(tabela).queryAllByRole("link", { name: /:/ })).toHaveLength(0);
    expect(texto(celulas(tabela, "Hospital Delta")[4])).toBe("Próximo: Gerar espelho");
    expect(texto(celulas(tabela, "Estações Épsilon")[4])).toBe("Responsável: faturamento");
    expect(screen.queryByRole("button", { name: "Nova medição" })).toBeNull();
  });

  it("as concluídas no mês ficam recolhidas no fim; abrir mostra a nota enviada, sem ação", async () => {
    const tabela = await abrir();
    const botao = within(tabela).getByRole("button", { name: /Concluídas no mês/ });
    expect(texto(botao)).toBe("Concluídas no mês2· com a nota enviada ao órgão");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(within(tabela).queryByRole("link", { name: "Trincheira Zeta" })).toBeNull();
    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const zeta = celulas(tabela, "Trincheira Zeta");
    expect(texto(zeta[0])).toBe("Nota enviada 01/12");
    expect(texto(zeta[4])).toBe("");
    fireEvent.click(botao);
    expect(within(tabela).queryByRole("link", { name: "Trincheira Zeta" })).toBeNull();
  });

  it("a busca (nome ou nº) e os chips do contratante filtram e vão para o endereço; sem resultado, o vazio por filtro limpa", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const tabela = await abrir();
      fireEvent.change(screen.getByRole("searchbox", { name: "Buscar obra pelo nome ou nº" }), { target: { value: "estacoes" } });
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(new URLSearchParams(window.location.search).get("busca")).toBe("estacoes");
      expect(nomes(tabela)).toEqual(["Estações Épsilon", "Estações Lambda"]);
      const chips = within(screen.getByRole("group", { name: "Contratante" }));
      expect(chips.getAllByRole("button").map(texto)).toEqual(["Todos 2", "SINFRA 2"]);
      fireEvent.click(chips.getByRole("button", { name: "SINFRA 2" }));
      expect(new URLSearchParams(window.location.search).get("contratante")).toBe("SINFRA");
      fireEvent.click(chips.getByRole("button", { name: "Todos 2" }));
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nada disso" } });
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(texto(within(tabela).getByRole("cell"))).toMatch(/^Nenhuma medição com esses filtros: “nada disso”\./);
      fireEvent.click(within(tabela).getByRole("button", { name: "Limpar filtros" }));
      expect(window.location.search).toBe("");
      expect(nomes(tabela)).toHaveLength(9);
    } finally { vi.useRealTimers(); }
  });

  it("o filtro de competência: várias, da mais recente, com a quantidade; o que veio no endereço vale ao abrir", async () => {
    const tabela = await abrir("/medicoes?competencia=2026-09;2026-08");
    expect(nomes(tabela)).toEqual(["041/2025 · Corredor Iota", "Rodovia Gama"]);
    const gatilho = screen.getByRole("button", { name: /Competência/ });
    expect(texto(gatilho)).toBe("2 escolhidas2");
    fireEvent.click(gatilho);
    const painel = screen.getByRole("group", { name: "Competência" });
    expect(within(painel).getAllByRole("checkbox").map(c => texto(c.closest("label")))).toEqual(["nov/20261", "out/20266", "set/20261", "ago/20261"]);
    fireEvent.click(within(painel).getByRole("button", { name: "Limpar" }));
    expect(window.location.search).toBe("");
    cleanup();
    const sesmt = await abrir("/medicoes?contratante=SES-MT");
    expect(nomes(sesmt)).toEqual(["Hospital Delta"]);
  });

  it("sem medição em aberto: o vazio, e a Fila com zero", async () => {
    responder({ grupos: [], concluidas: [], numeros: { abertas: 0, com: { lotufo: 0, faturamento: 0, orgao: 0 }, concluidas: 0 } });
    const tabela = await abrir();
    expect(texto(within(tabela).getByRole("cell"))).toBe("Nenhuma medição em aberto.");
    await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Vistas de Medições" })).getByRole("link", { name: /Fila/ }).textContent).toBe("Fila0"));
  });

  it("enquanto lê, o esqueleto; a falha diz o que houve e o \"Tentar novamente\" lê de novo", async () => {
    let falhar = true;
    api.mockImplementation(async (url: string) => {
      if (falhar) throw new Error("falhou");
      return url === "/api/medicoes/lista" ? LISTA : MES;
    });
    window.history.replaceState(null, "", "/medicoes");
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toBe("Carregando as medições");
    const alerta = await screen.findByRole("alert");
    expect(texto(alerta)).toMatch(/^Não foi possível ler as medições\./);
    falhar = false;
    fireEvent.click(within(alerta).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
  });
});

describe("Medições: a janela Nova medição (#925)", () => {
  beforeEach(() => { responder(); });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("lista as obras ativas com a situação na competência; a que já tem medição avisa \"já tem a Nª\"; Continuar leva à Nova medição", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova medição" }));
    const janela = await screen.findByRole("dialog", { name: "Nova medição" });
    const lista = await within(janela).findByRole("listbox", { name: "Obras ativas" });
    expect(within(lista).getAllByRole("option").map(texto)).toEqual([
      "Rodovia Gamanov/26: 12ª medição · Em análise (Análise do órgão)SINFRA", "Sede Alfanov/26 não iniciadaSINFRA"]);
    const continuar = within(janela).getByRole("button", { name: "Continuar" }) as HTMLButtonElement;
    expect(continuar.disabled).toBe(true);
    fireEvent.click(within(lista).getByRole("option", { name: /Rodovia Gama/ }));
    expect(texto(within(janela).getByRole("status"))).toMatch(/^Rodovia Gama já tem a 12ª medição de nov\/2026, em Em análise \(Análise do órgão\)\./);
    expect(within(janela).getByRole("link", { name: /Abrir a 12ª medição/ }).getAttribute("href")).toBe("/obras/12/medicoes/120");
    fireEvent.click(within(lista).getByRole("option", { name: /Sede Alfa/ }));
    expect(within(janela).queryByRole("status")).toBeNull();
    fireEvent.click(continuar);
    // a competencia que a lista mostra ("nov/26 não iniciada"), a mesma do "Iniciar medição" da Fila
    expect(window.location.pathname + window.location.search).toBe("/obras/1/medicoes/nova?competencia=2026-11");
  });

  it("a obra que já lançou à mão a medição do mês diz qual é, e Continuar abre a página dela", async () => {
    const lancada = linhaMes(8, "Obra Lançada", { prevista: { id: 81, medicao: "1ª medição", a_mao: true } });
    api.mockImplementation(async (url: string) => url === "/api/medicoes/lista" ? LISTA
      : { ...MES, grupos: [{ ...MES.grupos[0], linhas: [lancada] }] });
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova medição" }));
    const janela = await screen.findByRole("dialog", { name: "Nova medição" });
    const obra = await within(janela).findByRole("option", { name: /Obra Lançada/ });
    expect(texto(obra)).toContain("nov/26: 1ª medição prevista");
    fireEvent.click(obra);
    fireEvent.click(within(janela).getByRole("button", { name: "Continuar" }));
    expect(window.location.pathname + window.location.search).toBe("/obras/8/medicoes/81");
  });

  it("a obra que já mediu a competência da lista abre sem ela: a página sugere a seguinte", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova medição" }));
    const janela = within(await screen.findByRole("dialog", { name: "Nova medição" }));
    fireEvent.click(await janela.findByRole("option", { name: /Rodovia Gama/ }));
    fireEvent.click(janela.getByRole("button", { name: "Continuar" }));
    expect(window.location.pathname + window.location.search).toBe("/obras/12/medicoes/nova");
  });

  it("só continua com uma obra visível e não recupera uma escolha que saiu da busca", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova medição" }));
    const janela = within(await screen.findByRole("dialog", { name: "Nova medição" }));
    const buscar = (value: string) => fireEvent.change(janela.getByRole("searchbox"), { target: { value } });
    const continuar = janela.getByRole("button", { name: "Continuar" }) as HTMLButtonElement;
    fireEvent.click(await janela.findByRole("option", { name: /Rodovia Gama/ }));
    buscar("gama");
    expect(continuar.disabled).toBe(false);
    buscar("alfa");
    expect(continuar.disabled).toBe(true);
    expect(janela.queryByRole("link", { name: /Abrir a 12ª medição/ })).toBeNull();
    buscar("");
    expect(continuar.disabled).toBe(true);
    fireEvent.keyDown(janela.getByRole("option", { name: /Sede Alfa/ }), { key: "Enter" });
    fireEvent.click(continuar);
    expect(window.location.pathname).toBe("/obras/1/medicoes/nova");
  });

  it("a busca filtra as obras e diz a que ficou fora por estar em encerramento", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova medição" }));
    const janela = await screen.findByRole("dialog", { name: "Nova medição" });
    await within(janela).findByRole("listbox");
    fireEvent.change(within(janela).getByRole("searchbox"), { target: { value: "omega" } });
    expect(within(janela).getByText("Nenhuma obra ativa com esse nome.")).toBeTruthy();
    expect(within(janela).getByText("Fora da lista, por estar com o contrato em encerramento: Escola Ômega.")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  // #1030: o jsdom não aplica a folha; confere as regras que separam uma obra da seguinte na lista da janela
  it("separa as obras: fio entre elas, respiro maior que entre as duas linhas, órgão na linha do nome", () => {
    const css = readFileSync(join(process.cwd(), "src", "medicoesLista.css"), "utf8");
    expect(css).toContain(".med-janela__obras .k-lista-solta__item + .k-lista-solta__item { border-top: 1px solid var(--ta-cinza-200); }");
    expect(css).toMatch(/\.med-janela__obras \.k-lista-solta__item \{ align-items: flex-start; padding-top: var\(--k-espaco-3\); padding-bottom: var\(--k-espaco-3\);/);
    expect(css).toContain(".med-janela .med-janela__obras { gap: 0; }");
  });
});

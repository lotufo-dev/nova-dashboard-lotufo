import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, LIMITE_SIGA } from "./api";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { useRota } from "./rota";
import { buscaDaListaSiga, type Movimentacao, type PainelSiga, type ProcessoSiga, type Robo, type TipoMovimentacao } from "./siga";
import SigaPagina from "./SigaPagina";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// A lista do SIGA no kit (04/12/2026, prototipo siga/final-kit). Hoje e' quinta, 03/12/2026, 11h30 em Cuiaba. Obras,
// pessoas e processos ficticios.
const AGORA = new Date("2026-12-03T15:30:00Z");
const tipoDe = (evento: string): TipoMovimentacao => {
  const e = evento.toLowerCase();
  return e.startsWith("transfer") ? "transferencia" : e.startsWith("recebimento") ? "recebimento"
    : e.startsWith("juntada") ? "juntada" : e.startsWith("marca") ? "marcacao" : "outras";
};
const mov = (data: string, evento: string, extra: Partial<Movimentacao> = {}): Movimentacao => ({
  data, evento, tipo: tipoDe(evento), cad_lotacao: "PROTOC/ORGAO", cad_pessoa: "Beltrano", at_lotacao: "COFIN/ORGAO", at_pessoa: "Fulano", ...extra });
const processo = (extra: Partial<ProcessoSiga>): ProcessoSiga => ({
  id: 1, codigo: null, link: null, numero: null, nome: null, contrato_id: null, obra: null, contratante: null, orgao_sub: null, medicao_id: null,
  categoria: "outros", categoria_a_conferir: null, complemento: null, o_que_e: "Outro", medicao_titulo: null, protocolo_id: null,
  situacao: "1º Volume - Aguardando Andamento [COFIN, [X]]", encerrado: null, setor: "COFIN", caixa_entrada: false, com_quem: "Fulano",
  desde: "2026-11-25T10:00:00-04:00", dias_uteis: 6, dias_sem_movimentacao: 6, hoje: 0, situacao_tempo: "breve",
  ultima: mov("2026-11-25T10:00:00-04:00", "Recebimento"), protocolado_em: null, lido_em: "2026-12-03T15:00:00+00:00",
  movimentacoes: [mov("2026-11-25T10:00:00-04:00", "Recebimento")], ...extra });

const ALFA = processo({
  id: 1, codigo: "ALFA00001", numero: "SINFRA-PRO-2026/00001", contrato_id: 7, obra: "Obra Alfa", contratante: "SINFRA", orgao_sub: "SUEF II",
  categoria: "medicoes", medicao_id: 31, medicao_titulo: "7ª Medição", o_que_e: "7ª Medição", protocolo_id: 5, protocolado_em: "2026-11-02T09:00:00-04:00",
  desde: "2026-12-03T08:00:00-04:00", dias_uteis: 0, dias_sem_movimentacao: 0, hoje: 1, situacao_tempo: "feito", andou_na_ultima_leitura: true,
  ultima: mov("2026-12-03T09:30:00-04:00", "Recebimento | texto do órgão"), movimentacoes: [mov("2026-12-03T09:30:00-04:00", "Recebimento")] });
const BETA = processo({
  id: 2, numero: "SINFRA-PRO-2026/00002", contrato_id: 8, obra: "Obra Beta", contratante: "SINFRA", orgao_sub: "SUEF III",
  categoria: "medicoes", medicao_id: 32, medicao_titulo: "2ª Medição", o_que_e: "2ª Medição", setor: "GABIN", com_quem: "", caixa_entrada: true,
  desde: "2026-11-17T10:00:00-04:00", dias_uteis: 12, dias_sem_movimentacao: 12, situacao_tempo: "critico" });
const GAMA = processo({
  id: 3, contrato_id: 9, obra: "Obra Gama", contratante: "SEDUC", categoria: "aditivos", o_que_e: "Aditivo de prazo", categoria_a_conferir: "medicoes" });
const DELTA = processo({
  id: 4, numero: "SEMA-PRO-2026/00004", nome: "Licença ambiental de instalação", categoria: "outros", o_que_e: "Licença ambiental de instalação",
  dias_uteis: 2, dias_sem_movimentacao: 2, situacao_tempo: "andamento" });
const EPSILON = processo({
  id: 5, contrato_id: 7, obra: "Obra Alfa", contratante: "SINFRA", orgao_sub: "SUEF II", categoria: "medicoes", o_que_e: "Medição a vincular",
  medicao_proposta: { id: 33, contrato_id: 7, titulo: "8ª Medição", obra: "Obra Alfa", estado: "planilha_enviada", competencia: "2026-11" },
  dias_uteis: 1, dias_sem_movimentacao: 1, situacao_tempo: "andamento" });
const ARQUIVADO = processo({
  id: 6, contrato_id: 8, obra: "Obra Beta", contratante: "SINFRA", categoria: "medicoes", medicao_id: 30, medicao_titulo: "1ª Medição",
  o_que_e: "1ª Medição", encerrado: "arquivado", situacao_tempo: null, ultima: mov("2026-11-10T10:00:00-04:00", "Arquivamento") });
const MANUAL = processo({
  id: 7, nome: "Pedido de informação", o_que_e: "Pedido de informação", encerrado: "manual", situacao_tempo: null,
  encerramento: { motivo: "pedido respondido", por: "Engenharia de Exemplo", em: "2026-11-20T10:00:00-04:00" },
  ultima: mov("2026-11-20T10:00:00-04:00", "Recebimento") });
const TODOS = [BETA, ALFA, EPSILON, GAMA, DELTA, ARQUIVADO, MANUAL];

const PARADO: Robo = { estado: "parado", rodada: null, pedidos: [], avisos: [] };
const painel = (processos: ProcessoSiga[], extra: Partial<PainelSiga> = {}): PainelSiga => {
  const vivos = processos.filter(p => p.encerrado === null);
  return { lido_em: "2026-12-03T15:00:00+00:00", atrasado: false, processos, pode_atualizar: false, robo: PARADO,
    numeros: { acompanhados: vivos.length, parados: vivos.filter(p => p.situacao_tempo === "critico").length,
      andaram_hoje: vivos.filter(p => p.hoje > 0).length, nao_lidos: 0 },
    limites: { dias_atencao: 5, dias_critico: 10 }, resumo_leitura: { lido_em: "2026-12-03T15:00:00+00:00", andaram: 0 }, ...extra };
};
const OBRAS = [
  { id: 8, orgao: "SINFRA - SUEF III", numero_instrumento: "IC 8/2026", obra: "Obra Beta", estado: "ativo" },
  { id: 7, orgao: "SINFRA - SUEF II", numero_instrumento: "IC 7/2026", obra: "Obra Alfa", estado: "ativo" },
  { id: 2, orgao: "SEDUC", numero_instrumento: "IC 2/2025", obra: "Obra Encerrada", estado: "encerrado" },
];

const ir = vi.fn();
// a pagina com o endereco de verdade: os filtros vao para ?categoria= etc. e voltam pela busca, como no App
function ComRota({ podeEditar = true }: { podeEditar?: boolean }) {
  const { busca } = useRota();
  return <SigaPagina busca={busca} ir={ir} podeEditar={podeEditar} />;
}
let respostas: Record<string, unknown> = {};
function servir(dados: PainelSiga | (() => PainelSiga), mais: Record<string, unknown> = {}) {
  respostas = mais;
  api.mockImplementation(async (caminho: string) => {
    if (caminho === "/api/siga") return typeof dados === "function" ? dados() : dados;
    if (caminho in respostas) {
      const r = respostas[caminho];
      if (r instanceof Error) throw r;
      return typeof r === "function" ? (r as () => unknown)() : r;
    }
    throw new Error(`sem resposta para ${caminho}`);
  });
}
const mostrar = async (dados: PainelSiga, opcoes: { url?: string; podeEditar?: boolean; mais?: Record<string, unknown> } = {}) => {
  window.history.replaceState(null, "", opcoes.url ?? "/siga");
  servir(dados, opcoes.mais);
  const r = render(<ComRota podeEditar={opcoes.podeEditar} />);
  await screen.findByRole("heading", { level: 1, name: "SIGA" });
  await act(async () => {});
  return r;
};
const linhas = () => [...document.querySelectorAll<HTMLTableRowElement>("tr.k-tabela__linha[data-id]")];
const nomes = (onde: ParentNode = document) => [...onde.querySelectorAll("tr.k-tabela__linha[data-id] th a")].map(a => a.textContent);
const linhaDe = (id: number) => document.querySelector<HTMLTableRowElement>(`tr.k-tabela__linha[data-id="${id}"]`)!;
const numero = (rotulo: RegExp) => within(screen.getByRole("group", { name: "Filtrar pela situação" })).getByRole("button", { name: rotulo });
const valorDe = (b: HTMLElement) => b.querySelector(".k-numero__valor")?.textContent;
const janela = () => screen.getByRole("dialog", { name: "Acompanhar processo" });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
});
afterEach(() => { cleanup(); api.mockReset(); ir.mockReset(); vi.useRealTimers(); window.history.replaceState(null, "", "/"); });

describe("SigaPagina: cabeçalho e números", () => {
  it("título SIGA em Operação, a hora da última leitura e os quatro números do recorte", async () => {
    await mostrar(painel(TODOS));
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(caminho.textContent).toContain("Operação");
    expect(screen.getByText("Última leitura às 11:00")).toBeTruthy();
    expect(valorDe(numero(/^Acompanhados/))).toBe("5");
    expect(valorDe(numero(/^Sem movimentação há 10\+ dias úteis/))).toBe("1");
    expect(valorDe(numero(/^Movimentados hoje/))).toBe("1");
    expect(valorDe(numero(/^Não lidos na última leitura/))).toBe("0");
    // o numero sem processo nao filtra
    expect((numero(/^Não lidos/) as HTMLButtonElement).disabled).toBe(true);
    expect(numero(/^Acompanhados/).getAttribute("aria-pressed")).toBe("true");
  });

  it("com processos movimentados na última leitura, o cabeçalho diz quantos e o link os mostra", async () => {
    await mostrar(painel(TODOS, { resumo_leitura: { lido_em: "2026-12-03T15:00:00+00:00", andaram: 2 } }));
    expect(screen.getByRole("button", { name: "2 processos movimentados" })).toBeTruthy();
    expect(screen.getByText(/Última leitura às 11:00/)).toBeTruthy();
    // a linha que andou na ultima leitura fica marcada
    expect(linhaDe(1).classList.contains("sg-linha--destaque")).toBe(true);
    expect(linhaDe(2).classList.contains("sg-linha--destaque")).toBe(false);
  });

  it("clicar num número filtra a lista pela situação (?situacao=) e clicar de novo volta", async () => {
    await mostrar(painel(TODOS));
    fireEvent.click(numero(/^Sem movimentação há 10\+/));
    expect(window.location.search).toBe("?situacao=parados");
    await waitFor(() => expect(nomes()).toEqual(["Obra Beta · 2ª Medição"]));
    expect(numero(/^Sem movimentação há 10\+/).getAttribute("aria-pressed")).toBe("true");
    // o resumo diz quantos de quantos e deixa limpar
    expect(screen.getByText((_, el) => el?.className === "k-filtros__contagem" && el.textContent === "Mostrando 1 de 5")).toBeTruthy();
    fireEvent.click(numero(/^Sem movimentação há 10\+/));
    expect(window.location.search).toBe("");
  });

  it("sem leitura hoje, 'Movimentados hoje' fica sem número e não filtra", async () => {
    await mostrar(painel(TODOS, { lido_em: "2026-12-02T15:00:00+00:00", resumo_leitura: { lido_em: "2026-12-02T15:00:00+00:00", andaram: 0 } }));
    const hoje = numero(/^Movimentados hoje/) as HTMLButtonElement;
    expect(valorDe(hoje)).toBe("—");
    expect(hoje.disabled).toBe(true);
    expect(screen.getByText("Última leitura 02/12 às 11:00")).toBeTruthy();
  });

  it("leitura atrasada: aviso com desde quando, e o cabeçalho em alerta", async () => {
    await mostrar(painel(TODOS, { atrasado: true, lido_em: "2026-12-02T13:00:00+00:00" }));
    expect(screen.getByText("Sem leitura do SIGA desde 02/12 às 09:00.")).toBeTruthy();
    expect(screen.getByText("Os dias e setores abaixo podem estar desatualizados.")).toBeTruthy();
    expect(document.querySelector(".sg-leitura--atrasada")?.textContent).toBe("Última leitura 02/12 às 09:00");
  });
});

describe("SigaPagina: a tabela", () => {
  it("agrupa por categoria na ordem fixa, com a contagem; dentro do grupo, a ordem do servidor (#861)", async () => {
    await mostrar(painel(TODOS));
    const grupos = screen.getAllByRole("rowgroup").filter(g => g.getAttribute("aria-label"));
    expect(grupos.map(g => g.getAttribute("aria-label"))).toEqual(["Medições", "Aditivos", "Outros"]);
    expect(nomes(grupos[0])).toEqual(["Obra Beta · 2ª Medição", "Obra Alfa · 7ª Medição", "Obra Alfa · Medição a vincular"]);
    // #983: o grupo nao repete o parado; a linha leva o fio
    expect(grupos[0].querySelector(".k-tabela__grupo")?.textContent).toBe("Medições3");
    expect(grupos[0].querySelector(".k-tabela__grupo .k-contador")?.textContent).toBe("3");
  });

  it("#1010: o cabeçalho ordena dentro de cada categoria, a ordem vai no endereço e volta com ele", async () => {
    await mostrar(painel(TODOS));
    const grupoMedicoes = () => screen.getAllByRole("rowgroup").find(g => g.getAttribute("aria-label") === "Medições")!;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Processo" })); });
    expect(window.location.search).toBe("?ordem=processo");
    expect(screen.getByRole("button", { name: "Processo" }).closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(nomes(grupoMedicoes())).toEqual(["Obra Alfa · 7ª Medição", "Obra Alfa · Medição a vincular", "Obra Beta · 2ª Medição"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Processo" })); });
    expect(window.location.search).toBe("?ordem=-processo");
    expect(nomes(grupoMedicoes())).toEqual(["Obra Beta · 2ª Medição", "Obra Alfa · Medição a vincular", "Obra Alfa · 7ª Medição"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Processo" })); });
    expect(window.location.search).toBe("");
    expect(nomes(grupoMedicoes())).toEqual(["Obra Beta · 2ª Medição", "Obra Alfa · 7ª Medição", "Obra Alfa · Medição a vincular"]);
  });

  it("#983: o nome sem o nº do contrato e sem a linha de apoio; o nº do processo e o protocolo em colunas", async () => {
    await mostrar(painel(TODOS));
    const celula = (id: number, rotulo: string) => linhaDe(id).querySelector(`td[data-rotulo="${rotulo}"]`)!;
    expect(linhaDe(1).querySelector("th a")?.textContent).toBe("Obra Alfa · 7ª Medição");
    expect(linhaDe(1).querySelector("th .k-tabela__sub")).toBeNull();
    expect(linhaDe(4).querySelector("th a")?.textContent).toBe("Licença ambiental de instalação");
    expect(celula(1, "Nº do processo").textContent).toBe("SINFRA-PRO-2026/00001");
    expect(celula(3, "Nº do processo").textContent).toBe("—");
    expect(celula(1, "Protocolado em").textContent).toBe("02/11/2026");
    expect(celula(2, "Protocolado em").textContent).toBe("—");
    const cab = [...document.querySelectorAll(".sg-tabela thead th")].map(th => th.textContent?.replace(/Dias úteis desde.*$/, ""));
    expect(cab).toEqual(["Processo", "Nº do processo", "Setor", "Responsável", "Parado há", "Protocolado em", "Detalhes"]);
  });

  it("Responsável: quem recebeu no setor ou 'na caixa de entrada'; Parado há junta os dias e a última movimentação", async () => {
    await mostrar(painel(TODOS));
    const celula = (id: number, rotulo: string) => linhaDe(id).querySelector(`td[data-rotulo="${rotulo}"]`)!;
    expect(celula(1, "Setor").textContent).toBe("COFIN");
    expect(celula(1, "Responsável").textContent).toBe("Fulano");
    expect(celula(2, "Responsável").textContent).toBe("na caixa de entrada");
    // hoje: a hora; antes: o dia; o evento sem o texto depois de " |"
    expect(celula(1, "Parado há").textContent).toBe("Movimentado hojeRecebimento · 09:30");
    expect(celula(2, "Parado há").textContent).toBe("12 dias úteisRecebimento · 25/11");
    expect(celula(2, "Parado há").querySelector(".k-parada--ruim")).not.toBeNull();
    expect(celula(3, "Parado há").querySelector(".k-parada--alerta")).not.toBeNull();
    expect(celula(4, "Parado há").querySelector(".k-parada--ruim, .k-parada--alerta")).toBeNull();
    // o fio na borda so' a partir do limite
    expect(linhaDe(2).classList.contains("k-tabela__linha--ruim")).toBe(true);
    expect(linhaDe(3).classList.contains("k-tabela__linha--alerta")).toBe(true);
    expect(linhaDe(1).className).not.toMatch(/linha--(ruim|alerta)/);
    expect(linhaDe(4).className).not.toMatch(/linha--(ruim|alerta)/);
  });

  it("Detalhes em toda linha abre a página do processo", async () => {
    await mostrar(painel(TODOS));
    const detalhes = within(linhaDe(2)).getByRole("link", { name: "Detalhes de Obra Beta · 2ª Medição" });
    expect(detalhes.getAttribute("href")).toBe("/siga/processos/2");
    fireEvent.click(detalhes);
    expect(ir).toHaveBeenCalledWith({ tela: "siga-processo", id: 2 }, expect.anything());
  });

  it("clicar na linha abre a página do processo; o link do nome também", async () => {
    await mostrar(painel(TODOS));
    fireEvent.click(linhaDe(2).querySelector("td[data-rotulo='Setor']")!);
    expect(ir).toHaveBeenCalledWith({ tela: "siga-processo", id: 2 });
    expect(linhaDe(2).querySelector("th a")?.getAttribute("href")).toBe("/siga/processos/2");
  });

  it("selos para quem edita: categoria a conferir e medição a vincular; o não lido para todos, com o motivo", async () => {
    const robo: Robo = { ...PARADO, avisos: [{ tipo: "nao_lido", processo_id: 2, texto: "não lido às 11:00: a página não abriu" }] };
    await mostrar(painel(TODOS, { robo }));
    expect(within(linhaDe(3)).getByText("Categoria a conferir")).toBeTruthy();
    expect(within(linhaDe(3)).getByRole("tooltip").textContent).toBe("O nome indica Medições");
    expect(within(linhaDe(5)).getByText("Medição a vincular")).toBeTruthy();
    expect(within(linhaDe(5)).getByRole("tooltip").textContent).toBe("Proposta: 8ª Medição · Obra Alfa");
    expect(within(linhaDe(2)).getByText("Não lido")).toBeTruthy();
    expect(linhaDe(2).querySelector(".sg-motivo")?.textContent).toBe("Não lido às 11:00: a página não abriu");
    cleanup();
    await mostrar(painel(TODOS, { robo }), { podeEditar: false });
    expect(within(linhaDe(3)).queryByText("Categoria a conferir")).toBeNull();
    expect(within(linhaDe(5)).queryByText("Medição a vincular")).toBeNull();
    expect(within(linhaDe(2)).getByText("Não lido")).toBeTruthy();
  });

  it("processo ainda sem leitura: 'Aguardando a primeira leitura' no lugar das colunas", async () => {
    const novo = processo({ id: 9, nome: "Processo novo", lido_em: null, movimentacoes: [], ultima: null, desde: null, dias_uteis: null,
      dias_sem_movimentacao: null, situacao_tempo: null, setor: "", com_quem: "" });
    await mostrar(painel([novo], { robo: { ...PARADO, estado: "na_fila", pedidos: [{ id: 1, processo_id: 9, usuario: "x", pedido_em: "2026-12-03T15:20:00Z", travado: false }] } }));
    expect(linhaDe(9).textContent).toContain("Aguardando a primeira leitura · na fila");
  });
});

describe("SigaPagina: busca, categorias e filtros", () => {
  it("a busca acha pela obra e pelo nº, sem acento; a unidade inteira vale exata: SUEF II não traz a SUEF III", async () => {
    await mostrar(painel(TODOS));
    const campo = screen.getByRole("searchbox", { name: "Buscar obra ou processo" });
    fireEvent.change(campo, { target: { value: "gama" } });
    expect(nomes()).toEqual(["Obra Gama · Aditivo de prazo"]);
    fireEvent.change(campo, { target: { value: "suef ii" } });
    expect(nomes()).toEqual(["Obra Alfa · 7ª Medição", "Obra Alfa · Medição a vincular"]);
    fireEvent.change(campo, { target: { value: "00004" } });
    expect(nomes()).toEqual(["Licença ambiental de instalação"]);
    fireEvent.change(campo, { target: { value: "nada assim" } });
    expect(screen.getByText("Nenhum processo com esses filtros.")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]);
    expect(nomes()).toHaveLength(5);
  });

  it("os chips de categoria contam e filtram (?categoria=); na categoria a tabela não tem grupos", async () => {
    await mostrar(painel(TODOS));
    const chips = within(screen.getByRole("group", { name: "Categoria" })).getAllByRole("button");
    expect(chips.map(c => c.textContent)).toEqual(["Todos5", "Medições3", "Aditivos1", "Indenizatórios0", "Outros1"]);
    fireEvent.click(chips[2]);
    expect(window.location.search).toBe("?categoria=aditivos");
    await waitFor(() => expect(nomes()).toEqual(["Obra Gama · Aditivo de prazo"]));
    expect(screen.queryAllByRole("rowgroup").filter(g => g.getAttribute("aria-label"))).toHaveLength(0);
  });

  it("categoria sem processo em andamento: a frase no lugar da tabela", async () => {
    await mostrar(painel(TODOS), { url: "/siga?categoria=indenizatorios" });
    expect(screen.getByText("Nenhum processo em andamento em Indenizatórios.")).toBeTruthy();
  });

  it("Filtrar por contratante (?contratante=) avisa dos sem obra fora do filtro e deixa incluir (?sem-obra=1)", async () => {
    await mostrar(painel(TODOS));
    fireEvent.click(screen.getByRole("button", { name: /^Filtrar/ }));
    const filtros = screen.getByRole("dialog", { name: "Filtros" });
    fireEvent.click(within(filtros).getByRole("checkbox", { name: /SEDUC/ }));
    expect(window.location.search).toBe("?contratante=SEDUC");
    await waitFor(() => expect(nomes()).toEqual(["Obra Gama · Aditivo de prazo"]));
    expect(screen.getByText("1 processo sem obra vinculada (de qualquer contratante) não está incluído")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Incluir" }));
    expect(new URLSearchParams(window.location.search).get("sem-obra")).toBe("1");
    await waitFor(() => expect(nomes()).toEqual(["Obra Gama · Aditivo de prazo", "Licença ambiental de instalação"]));
    // o botao Filtrar conta os filtros ligados
    expect(screen.getByRole("button", { name: /^Filtrar/ }).textContent).toBe("Filtrar2");
  });

  it("guarda a busca da lista: a página do processo volta para ela", async () => {
    await mostrar(painel(TODOS), { url: "/siga?categoria=medicoes&contratante=SINFRA" });
    expect(buscaDaListaSiga()).toEqual({ categoria: "medicoes", contratante: "SINFRA" });
  });
});

describe("SigaPagina: encerrados", () => {
  it("ficam recolhidos no fim, com a contagem; abertos, dizem o motivo e, o manual, quem e quando", async () => {
    await mostrar(painel(TODOS));
    const botao = screen.getByRole("button", { name: /^Encerrados/ });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(linhaDe(6)).toBeNull();
    fireEvent.click(botao);
    expect(linhaDe(6).textContent).toContain("Arquivado");
    expect(linhaDe(7).textContent).toContain("Encerrado manualmente");
    expect(linhaDe(7).textContent).toContain("pedido respondido · Engenharia de Exemplo, 20/11/2026");
    // o encerrado nao leva cor de atraso nem entra nos numeros
    expect(linhaDe(6).querySelector(".k-parada--ruim, .k-parada--alerta")).toBeNull();
    expect(valorDe(numero(/^Acompanhados/))).toBe("5");
  });

  it("mais de 20 encerrados: 'Carregar mais' traz os próximos", async () => {
    const muitos = Array.from({ length: 25 }, (_, i) => processo({ id: 100 + i, nome: `Encerrado ${i}`, encerrado: "arquivado", situacao_tempo: null }));
    await mostrar(painel([DELTA, ...muitos]));
    fireEvent.click(screen.getByRole("button", { name: /^Encerrados/ }));
    expect(linhas()).toHaveLength(21);
    expect(screen.getByText("Mostrando 20 de 25 encerrados")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(linhas()).toHaveLength(26);
  });

  it("só encerrados: 'Nenhum processo em andamento.' e o botão para ver os encerrados", async () => {
    await mostrar(painel([ARQUIVADO, MANUAL]));
    expect(screen.getByText("Nenhum processo em andamento.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver os encerrados (2)" }));
    expect(linhas()).toHaveLength(2);
  });
});

describe("SigaPagina: estados", () => {
  it("sem nenhum processo: a frase e, para quem edita, Acompanhar processo", async () => {
    await mostrar(painel([]));
    expect(screen.getByRole("heading", { level: 2, name: "Nenhum processo acompanhado ainda." })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Acompanhar processo" })).toHaveLength(2);
    cleanup();
    await mostrar(painel([]), { podeEditar: false });
    expect(screen.queryByRole("button", { name: "Acompanhar processo" })).toBeNull();
  });

  it("carregando: o esqueleto com os rótulos dos números", async () => {
    window.history.replaceState(null, "", "/siga");
    api.mockImplementation(() => new Promise(() => {}));
    render(<ComRota />);
    expect(screen.getByText("Carregando os processos…")).toBeTruthy();
    expect(screen.getByText("Movimentados hoje")).toBeTruthy();
  });

  it("falha ao ler: o motivo em português e Tentar novamente", async () => {
    window.history.replaceState(null, "", "/siga");
    let falhar = true;
    api.mockImplementation(async () => {
      if (falhar) throw new ApiErro(500, "O servidor não respondeu.");
      return painel(TODOS);
    });
    render(<ComRota />);
    expect(await screen.findByText("Não foi possível ler os processos do SIGA: O servidor não respondeu.")).toBeTruthy();
    falhar = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(nomes()).toHaveLength(5));
  });

  it("com a lista na tela, o Tentar novamente do aviso gira e ignora o segundo clique", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });      // a releitura de hora em hora
    vi.setSystemTime(AGORA);
    await mostrar(painel(TODOS));
    api.mockRejectedValue(new ApiErro(500, "O servidor não respondeu."));
    await act(async () => { await vi.advanceTimersByTimeAsync(61 * 60_000); });
    const botao = () => within(screen.getByText(/Não foi possível atualizar às/).closest<HTMLElement>(".k-aviso")!).getByRole("button", { name: "Tentar novamente" });
    api.mockClear();
    api.mockReturnValue(new Promise(() => {}));
    fireEvent.click(botao());
    expect(botao().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao());
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("falhas da leitura automática: aviso para quem edita, no vocabulário da tela; a diretoria não vê", async () => {
    const robo: Robo = { ...PARADO, avisos: [{ tipo: "falha", processo_id: null, texto: "A rodada das 10:00 falhou: o SIGA não respondeu" }] };
    await mostrar(painel(TODOS, { robo }));
    expect(screen.getByText("A leitura automática do SIGA apresentou falhas")).toBeTruthy();
    expect(screen.getByText("Falha na leitura das 10:00: o SIGA não respondeu")).toBeTruthy();
    cleanup();
    await mostrar(painel(TODOS, { robo }), { podeEditar: false });
    expect(screen.queryByText("A leitura automática do SIGA apresentou falhas")).toBeNull();
  });
});

describe("SigaPagina: Solicitar leitura", () => {
  it("só com o servidor configurado; pede a leitura de todos e relê", async () => {
    await mostrar(painel(TODOS));
    expect(screen.queryByRole("button", { name: "Solicitar leitura" })).toBeNull();
    cleanup();
    await mostrar(painel(TODOS, { pode_atualizar: true }), { mais: { "/api/siga/atualizar": { ok: true } } });
    const antes = api.mock.calls.filter(c => c[0] === "/api/siga").length;
    fireEvent.click(screen.getByRole("button", { name: "Solicitar leitura" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/siga/atualizar", { method: "POST", body: "{}", limite: LIMITE_SIGA }));
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/siga").length).toBe(antes + 1));
  });

  it("na fila: 'Na fila' desligado e a hora do pedido; lendo: 'Lendo…' e o início da leitura", async () => {
    const naFila: Robo = { ...PARADO, estado: "na_fila", pedidos: [{ id: 1, processo_id: null, usuario: "x", pedido_em: "2026-12-03T15:20:00Z", travado: false }] };
    await mostrar(painel(TODOS, { pode_atualizar: true, robo: naFila }));
    expect(screen.getByRole("button", { name: "Na fila" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Solicitada às 11:20 · aguardando a leitura automática")).toBeTruthy();
    cleanup();
    const lendo: Robo = { ...PARADO, estado: "lendo", rodada: { id: 3, tipo: "pedido", iniciada_em: "2026-12-03T15:25:00Z", processos: [1, 2] } };
    await mostrar(painel(TODOS, { pode_atualizar: true, robo: lendo }));
    expect(screen.getByRole("button", { name: "Lendo…" })).toBeTruthy();
    expect(screen.getByText("Lendo o SIGA · início às 11:25 · leitura solicitada na tela")).toBeTruthy();
  });

  it("erro ao solicitar aparece em português ao lado do botão", async () => {
    await mostrar(painel(TODOS, { pode_atualizar: true }), { mais: { "/api/siga/atualizar": new ApiErro(503, "O Windows não iniciou a leitura.") } });
    fireEvent.click(screen.getByRole("button", { name: "Solicitar leitura" }));
    expect(await screen.findByText("Não foi possível solicitar a leitura: o Windows não iniciou a leitura.")).toBeTruthy();
  });

  it("com a leitura em andamento relê a cada 5 segundos; ao terminar diz 'concluída' com o resultado", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(AGORA);
    const lendo: Robo = { ...PARADO, estado: "lendo", rodada: { id: 3, tipo: "automatica", iniciada_em: "2026-12-03T15:25:00Z", processos: [] } };
    let atual = painel(TODOS, { robo: lendo });
    window.history.replaceState(null, "", "/siga");
    servir(() => atual);
    render(<ComRota />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/Lendo o SIGA · início às 11:25 · leitura automática/)).toBeTruthy();
    const chamadas = () => api.mock.calls.filter(c => c[0] === "/api/siga").length;
    const antes = chamadas();
    const ultima = { id: 3, iniciada_em: "2026-12-03T15:25:00Z", falha: null, nao_lidos: [] };
    atual = painel(TODOS, { lido_em: "2026-12-03T15:30:00Z", resumo_leitura: { lido_em: "2026-12-03T15:30:00Z", andaram: 1 }, robo: { ...PARADO, ultima } });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(chamadas()).toBe(antes + 1);
    expect(screen.getByText(/Leitura das 11:30 concluída/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 processo movimentado" })).toBeTruthy();
    // parado, volta a reler de hora em hora
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(chamadas()).toBe(antes + 1);
  });

  it.each([
    ["um processo ficou sem ler", { id: 3, iniciada_em: "2026-12-03T15:25:00Z", falha: null, nao_lidos: [{ processo_id: 2, motivo: "a página não abriu" }] }, "Leitura das 11:25: 1 processo não lido"],
    ["a leitura não chegou ao sistema", { id: 3, iniciada_em: "2026-12-03T15:25:00Z", falha: null, lidos: 0, nao_lidos: [{ processo_id: 1, motivo: "a leitura não chegou ao sistema" }] }, "A leitura das 11:25 não foi concluída"],
    ["o robô caiu", { id: 3, iniciada_em: "2026-12-03T15:25:00Z", falha: "o navegador fechou", nao_lidos: [] }, "A leitura das 11:25 não foi concluída"],
    ["a rodada sumiu: a última terminada é outra", { id: 2, iniciada_em: "2026-12-03T14:25:00Z", falha: null, nao_lidos: [] }, "A leitura das 11:25 não foi concluída"],
  ])("a leitura acompanhada que falhou não vira 'concluída' (%s)", async (_caso, ultima, texto) => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(AGORA);
    const lendo: Robo = { ...PARADO, estado: "lendo", rodada: { id: 3, tipo: "automatica", iniciada_em: "2026-12-03T15:25:00Z", processos: [] } };
    let atual = painel(TODOS, { robo: lendo });
    window.history.replaceState(null, "", "/siga");
    servir(() => atual);
    render(<ComRota />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    atual = painel(TODOS, { robo: { ...PARADO, ultima } });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.queryByText(/concluída, /)).toBeNull();
    expect(screen.queryByText(/Leitura das .* concluída/)).toBeNull();
    expect(screen.getByText(texto)).toBeTruthy();
    // depois volta a hora da ultima leitura boa
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.queryByText(texto)).toBeNull();
    expect(screen.getByText(/Última leitura/)).toBeTruthy();
  });
});

describe("SigaPagina: Acompanhar processo", () => {
  const abrir = async (mais: Record<string, unknown> = {}) => {
    await mostrar(painel(TODOS), { mais: { "/api/contratos": OBRAS, ...mais } });
    fireEvent.click(screen.getByRole("button", { name: "Acompanhar processo" }));
    await within(janela()).findByRole("button", { name: /Escolha antes a categoria/ });
  };
  const link = () => within(janela()).getByRole("textbox", { name: /Link do SIGA/ });
  const acompanhar = () => within(janela()).getByRole("button", { name: "Acompanhar" }) as HTMLButtonElement;

  it("Medições: link, obra (só as não encerradas, por nome), medição com a competência; a prévia do nome e o envio", async () => {
    let novos = 0;
    await abrir({
      "/api/siga/obras/7/medicoes": [{ id: 40, titulo: "9ª Medição", competencia: "2026-11", estado: "aberta", processos: [] }],
      "/api/siga/processos-avulsos": () => { novos += 1; return { id: 50 }; },
    });
    expect(acompanhar().disabled).toBe(true);
    // a obra tambem e' obrigatoria (so' opcional em Outros): o rodape ja' a diz antes da categoria (issue #1082)
    expect(within(janela()).getByText("Para acompanhar, preencha: o link do SIGA, a categoria e a obra.")).toBeTruthy();
    fireEvent.change(link(), { target: { value: "https://siga.exemplo.com.br/acompanhar?n=NOVO55555" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Medições" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    const opcoes = within(within(janela()).getByRole("listbox", { name: "Obra" })).getAllByRole("option");
    expect(opcoes.map(o => o.textContent)).toEqual(["Obra AlfaSINFRA - SUEF II", "Obra BetaSINFRA - SUEF III"]);
    fireEvent.click(opcoes[0]);
    const medicao = await within(janela()).findByRole("combobox", { name: /Medição/ });
    expect([...(medicao as HTMLSelectElement).options].map(o => o.textContent)).toEqual(["Escolha a medição em aberto", "9ª Medição · nov/2026"]);
    fireEvent.change(medicao, { target: { value: "40" } });
    expect(within(janela()).getByText("Obra Alfa · 9ª Medição")).toBeTruthy();
    fireEvent.click(acompanhar());
    await waitFor(() => expect(novos).toBe(1));
    const envio = api.mock.calls.find(c => c[0] === "/api/siga/processos-avulsos")!;
    expect(JSON.parse(envio[1].body)).toEqual({ link: "https://siga.exemplo.com.br/acompanhar?n=NOVO55555", categoria: "medicoes", contrato_id: 7, medicao_id: 40, complemento: null });
    expect(await screen.findByText("Processo acompanhado: Obra Alfa · 9ª Medição.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Acompanhar processo" })).toBeNull();
  });

  it("Outros sem obra: o complemento é o nome e passa a ser obrigatório", async () => {
    await abrir({ "/api/siga/processos-avulsos": { id: 51 } });
    fireEvent.change(link(), { target: { value: "SEMA12345" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Outros" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    fireEvent.click(within(janela()).getByRole("option", { name: /Sem obra/ }));
    expect(within(janela()).getByText("Para acompanhar, preencha: o complemento.")).toBeTruthy();
    fireEvent.change(within(janela()).getByRole("textbox", { name: /Complemento/ }), { target: { value: "Licença de operação" } });
    expect(acompanhar().disabled).toBe(false);
    fireEvent.click(acompanhar());
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/siga/processos-avulsos")).toBe(true));
    const envio = api.mock.calls.find(c => c[0] === "/api/siga/processos-avulsos")!;
    expect(JSON.parse(envio[1].body)).toMatchObject({ link: "SEMA12345", categoria: "outros", contrato_id: null, complemento: "Licença de operação" });
  });

  it("o número do processo não basta: a janela pede o link e nem vai ao servidor; o número de um já acompanhado leva a ele", async () => {
    await abrir({ "/api/siga/processos-avulsos": { id: 52 } });
    expect(within(janela()).getByText("Aceita o link completo ou só o código, o que vem depois de n= no link.")).toBeTruthy();
    fireEvent.change(link(), { target: { value: "SEMA-PRO-2026/12345" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Outros" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    fireEvent.click(within(janela()).getByRole("option", { name: /Obra Alfa/ }));
    fireEvent.click(acompanhar());
    expect(within(janela()).getByText("O número do processo não basta: cole o link enviado pelo órgão, que traz o código de acompanhamento")).toBeTruthy();
    expect(api.mock.calls.some(c => c[0] === "/api/siga/processos-avulsos")).toBe(false);
    // o numero de um processo que a lista ja' acompanha avisa e leva a ele
    fireEvent.change(link(), { target: { value: "SEMA-PRO-2026/00004" } });
    expect(within(janela()).getByText("Este processo do SIGA já está sendo acompanhado: Licença ambiental de instalação.")).toBeTruthy();
    expect(acompanhar().disabled).toBe(true);
  });

  it("código novo com os dígitos finais de um processo acompanhado não é dado como já acompanhado", async () => {
    await abrir();
    fireEvent.change(link(), { target: { value: "https://siga.exemplo.com.br/acompanhar?n=NOVO202600001" } });
    expect(within(janela()).queryByText(/já está sendo acompanhado/)).toBeNull();
  });

  it("o link de um processo já acompanhado avisa antes de gravar e leva a ele", async () => {
    await abrir();
    fireEvent.change(link(), { target: { value: "https://siga.exemplo.com.br/acompanhar?n=ALFA00001" } });
    const aviso = within(janela()).getByText("Este processo do SIGA já está sendo acompanhado: Obra Alfa · 7ª Medição.");
    // sob o link, no lugar da ajuda: nada acima do link muda de lugar enquanto se digita (issue #1082)
    expect(aviso.closest(".k-campo")?.querySelector("#sg-j-link")).toBeTruthy();
    fireEvent.click(within(janela()).getByRole("button", { name: "Abrir o processo" }));
    expect(ir).toHaveBeenCalledWith({ tela: "siga-processo", id: 1 });
  });

  it("o servidor recusa (409) e diz qual é o processo: o aviso leva a ele; link inválido nem vai ao servidor", async () => {
    await abrir({ "/api/siga/processos-avulsos": new ApiErro(409, "Este processo já é acompanhado.", { mensagem: "Este processo já é acompanhado.", id: 4 }) });
    fireEvent.change(link(), { target: { value: "lixo" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Outros" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    fireEvent.click(within(janela()).getByRole("option", { name: /Obra Alfa/ }));
    fireEvent.click(acompanhar());
    expect(within(janela()).getByText("Link do SIGA inválido: cole o link enviado pelo órgão")).toBeTruthy();
    expect(api.mock.calls.some(c => c[0] === "/api/siga/processos-avulsos")).toBe(false);
    fireEvent.change(link(), { target: { value: "https://siga.exemplo.com.br/acompanhar?n=SEMA99999" } });
    fireEvent.click(acompanhar());
    expect(await within(janela()).findByText("Este processo já é acompanhado.")).toBeTruthy();
    fireEvent.click(within(janela()).getByRole("button", { name: "Abrir o processo" }));
    expect(ir).toHaveBeenCalledWith({ tela: "siga-processo", id: 4 });
  });

  it("a medição que já tem outro processo vem marcada, no fim, e pede a confirmação antes de acompanhar", async () => {
    const m = (id: number, titulo: string, processos: { id: number; numero: string | null }[] = []) => ({ id, titulo, competencia: "2026-11", estado: "planilha_enviada", processos });
    await abrir({ "/api/siga/obras/8/medicoes": [m(9, "9ª Medição", [{ id: 4, numero: "SEC-PRO-2026/00109" }]), m(10, "10ª Medição")], "/api/siga/processos-avulsos": { id: 60 } });
    fireEvent.change(link(), { target: { value: "NOVO77777" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Medições" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    fireEvent.click(within(janela()).getByRole("option", { name: /Obra Beta/ }));
    const lista = await within(janela()).findByRole("combobox", { name: /Medição/ }) as HTMLSelectElement;
    expect([...lista.options].map(o => o.textContent)).toEqual(["Escolha a medição em aberto", "10ª Medição · nov/2026",
      "9ª Medição · nov/2026 · já vinculada ao SEC-PRO-2026/00109"]);
    fireEvent.change(lista, { target: { value: "9" } });
    expect(within(janela()).getByText(/já está vinculada ao processo/).textContent)
      .toBe("A 9ª Medição já está vinculada ao processo SEC-PRO-2026/00109. Ao acompanhar, ela fica vinculada aos dois processos.");
    expect(acompanhar().disabled).toBe(true);
    const caixa = () => within(janela()).getByRole("checkbox", { name: /Conferido/ }) as HTMLInputElement;
    fireEvent.click(caixa());
    expect(acompanhar().disabled).toBe(false);
    // trocar de medicao desfaz a confirmacao
    fireEvent.change(lista, { target: { value: "10" } });
    expect(within(janela()).queryByRole("checkbox", { name: /Conferido/ })).toBeNull();
    expect(acompanhar().disabled).toBe(false);
    fireEvent.change(lista, { target: { value: "9" } });
    expect(caixa().checked).toBe(false);
    expect(acompanhar().disabled).toBe(true);
  });

  it("obra sem medição em aberto: a janela diz e não deixa acompanhar", async () => {
    await abrir({ "/api/siga/obras/8/medicoes": [] });
    fireEvent.change(link(), { target: { value: "NOVO77777" } });
    fireEvent.click(within(janela()).getByRole("radio", { name: "Medições" }));
    fireEvent.click(within(janela()).getByRole("button", { name: /Escolha a obra/ }));
    fireEvent.click(within(janela()).getByRole("option", { name: /Obra Beta/ }));
    expect(await within(janela()).findByText("Nenhuma medição em aberto nesta obra.")).toBeTruthy();
    expect(acompanhar().disabled).toBe(true);
  });
});

describe("SigaPagina: com a resposta de antes (memoria.ts)", () => {
  afterEach(() => esquecer());
  const LENDO: Robo = { ...PARADO, estado: "lendo", rodada: { id: 3, tipo: "automatica", iniciada_em: "2026-12-03T15:25:00Z", processos: [] } };
  const abrirCom = async (deAntes: PainelSiga, agora: () => Promise<unknown>) => {
    await jaLidas({ "/api/siga": deAntes });
    api.mockImplementation(agora);
    window.history.replaceState(null, "", "/siga");
    render(<ComRota />);
  };

  it("volta com os processos na tela antes de o servidor responder, e pergunta de novo", async () => {
    await jaLidas({ "/api/siga": painel(TODOS) });
    api.mockImplementation(calado);
    window.history.replaceState(null, "", "/siga");
    expect(piscouEsqueleto(() => render(<ComRota />))).toBe(false);
    expect(linhas()).toHaveLength(5);
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/siga"]);
  });

  it("o que o robô fazia antes não volta: nem 'Lendo o SIGA', nem uma leitura concluída que ninguém acompanhou", async () => {
    let responder: (p: PainelSiga) => void = () => {};
    await abrirCom(painel(TODOS, { robo: LENDO }), () => new Promise(ok => { responder = ok; }));
    expect(linhas()).toHaveLength(5);
    expect(screen.queryByText(/Lendo o SIGA/)).toBeNull();
    await act(async () => { responder(painel(TODOS, { robo: PARADO })); });
    expect(screen.queryByText(/concluída/)).toBeNull();
    expect(screen.getByText("Última leitura às 11:00")).toBeTruthy();
  });

  it("se o robô ainda está lendo, quem diz é o servidor, e o fim dessa leitura é anunciado", async () => {
    const ultima = { id: 3, iniciada_em: "2026-12-03T15:25:00Z", falha: null, lidos: 5, nao_lidos: [] };
    const respostas = [painel(TODOS, { robo: LENDO }), painel(TODOS, { robo: { ...PARADO, ultima } })];
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(AGORA);
    await abrirCom(painel(TODOS, { robo: LENDO }), async () => respostas.shift());
    await act(async () => {});
    expect(screen.getByText(/Lendo o SIGA/)).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByText(/Leitura das 11:00 concluída/)).toBeTruthy();
  });

  it("a conferência que falha aparece no lugar da lista de antes, e o que já foi digitado em Acompanhar processo fica", async () => {
    let cair: (e: Error) => void = () => {};
    await jaLidas({ "/api/siga": painel(TODOS) });
    servir(painel(TODOS), { "/api/contratos": OBRAS });
    api.mockImplementationOnce(() => new Promise((_ok, falha) => { cair = falha; }));
    window.history.replaceState(null, "", "/siga");
    render(<ComRota />);
    fireEvent.click(screen.getByRole("button", { name: "Acompanhar processo" }));
    const link = () => within(janela()).getByLabelText(/Link/) as HTMLInputElement;
    fireEvent.change(link(), { target: { value: "NOVO77777" } });
    await act(async () => { cair(new ApiErro(0, "Sem conexão com o servidor.")); });
    expect(screen.getByText("Não foi possível ler os processos do SIGA: Sem conexão com o servidor.")).toBeTruthy();
    expect(linhas()).toHaveLength(0);
    expect(link().value).toBe("NOVO77777");
    // o servidor voltou: a lista chega, e a janela continua
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
    expect(linhas()).toHaveLength(5);
    expect(link().value).toBe("NOVO77777");
  });
});

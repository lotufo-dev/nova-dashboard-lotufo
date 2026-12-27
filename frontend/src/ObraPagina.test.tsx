import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESPERA_MAXIMA_MS } from "./leituraJunta";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Cabecalho, Ficha } from "./obraDados";
import ObraPagina from "./ObraPagina";
import { useRota } from "./rota";

// A pagina da obra no kit (prototipo aprovado de 03/12/2026): o cabecalho, o caminho com o contratante (que leva a'
// lista de Obras no chip dele), as tres abas e os erros. O servidor e' simulado; o dado, inventado. O resto da pagina
// (lateral, abas) le o que precisa e, sem dado neste teste, mostra a falha de leitura dele.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const usuario = (perfil: string): Usuario => ({ id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.com.br", perfil });
const CAB: Cabecalho = { id: 7, obra: "082/2025 · Ponte do Rio Exemplo", obra_numero: "082/2025", orgao: "SINFRA - SUEF II", contratante: "SINFRA",
  contratante_chave: "sinfra", instrumento: "IC 7/2026", percentual_lotufo_bp: 10000, execucao_fim: "2027-03-31", dias_execucao: 100,
  vigencia_fim: "2027-06-30", dias_vigencia: 200, status: "ativo" };

function Pagina({ perfil = "engenharia", permissoes }: { perfil?: string; permissoes?: string[] }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "obra") return <p data-testid="fora">{rota.tela}</p>;
  return <ObraPagina contratoId={rota.id} usuario={{ ...usuario(perfil), permissoes }} aba={rota.aba} busca={busca} ir={ir} />;
}
function abrir(url: string, cab: Cabecalho | Error = CAB, dados: Record<string, unknown> = {}) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/contratos/7/cabecalho") { if (cab instanceof Error) throw cab; return cab; }
    if (dados[c] instanceof Error) throw dados[c];
    if (c in dados) return dados[c];
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", url);
  return render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
}

beforeEach(() => { api.mockReset(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

describe("a página da obra no kit", () => {
  it("o título leva o número e o nome; o caminho leva o contratante à lista de Obras no chip dele", async () => {
    abrir("/obras/7");
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("082/2025 · Ponte do Rio Exemplo");
    const nav = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(nav).getByRole("link", { name: "Obras" }).getAttribute("href")).toBe("/obras");
    expect(within(nav).getByRole("link", { name: "SINFRA" }).getAttribute("href")).toBe("/obras?contratante=sinfra");
    await waitFor(() => expect(document.title).toBe("082/2025 · Ponte do Rio Exemplo · Medições · grupolotufo"));
  });

  it.each([
    ["/obras/7", "Medições"],
    ["/obras/7/prazos", "Prazos e reajuste"],
    ["/obras/7/reajuste", "Prazos e reajuste"],
    ["/obras/7/contrato", "Contrato"],
  ])("as três abas: %s abre %s", async (url, aba) => {
    abrir(url);
    await screen.findByRole("heading", { level: 1 });
    const abas = screen.getByRole("navigation", { name: "Abas da obra" });
    expect(within(abas).getAllByRole("link").filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent)).toEqual([aba]);
  });

  // a conta e' do servidor (`fila_medicoes.a_iniciar`, a da Fila, com o Projeto): a tela mostra o que ele diz
  it.each([["2026-11", "/obras/7/medicoes/nova?competencia=2026-11"], [null, "/obras/7/medicoes/nova"]])(
    "Iniciar medição e Nova medição abrem na mesma competência, a que o cartão diz não iniciada (%s)", async (aIniciar, destino) => {
      api.mockImplementation(async (c: string) => {
        if (c === "/api/contratos/7/cabecalho") return CAB;
        if (c === "/api/contratos/7/ficha") return { topo: { vigente_centavos: 100_01, medido_centavos: 1, saldo_centavos: 100_00, reajuste_centavos: 0 },
          contrato: { original_centavos: 100_01, original_igual: true, tas: 0, data_base: null },
          ritmo: { ritmo_centavos: null, necessario_centavos: null, competencias_restantes: null, conclusao: null, situacao: null, dias_alem: null },
          ultima_medicao: null, a_iniciar: aIniciar };
        if (c === "/api/contratos/7/medicoes" || c.startsWith("/api/medicoes/andamento")) return [];
        throw new Error(`sem dado: ${c}`);
      });
      window.history.replaceState(null, "", "/obras/7");
      render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
      if (aIniciar) {
        const link = await screen.findByRole("link", { name: "Iniciar medição" });
        expect(link.closest("li")!.textContent).toContain("nov/2026 · não iniciada");
        expect(link.getAttribute("href")).toBe(destino);
      } else {
        expect(await screen.findByText("Nenhuma medição em andamento.")).toBeTruthy();
        expect(screen.queryByRole("link", { name: "Iniciar medição" })).toBeNull();
      }
      expect(screen.getByRole("link", { name: "Nova medição" }).getAttribute("href")).toBe(destino);
    });

  // a obra sem regra de espelho lanca a medicao a' mao: ela nasce prevista, e a Nova medicao recusaria a que ja' existe
  // (com a regra ativa, a Nova medicao continua a PRIMEIRA prevista, que pode ser a de outro mes: o cartao nao diz o nº)
  it.each([[true, "1ª medição · nov/2026", "Abrir a medição", "/obras/7/medicoes/31", "/obras/7/medicoes/nova"],
    [false, "nov/2026 · não iniciada", "Iniciar medição", "/obras/7/medicoes/nova?competencia=2026-11", "/obras/7/medicoes/nova?competencia=2026-11"]])(
    "a prevista que já existe no mês aparece no cartão, com o caminho dela (lançada à mão: %s)", async (aMao, titulo, ato, destino, nova) => {
      api.mockImplementation(async (c: string) => {
        if (c === "/api/contratos/7/cabecalho") return CAB;
        if (c === "/api/contratos/7/ficha") return { topo: { vigente_centavos: 100_01, medido_centavos: 1, saldo_centavos: 100_00, reajuste_centavos: 0 },
          contrato: { original_centavos: 100_01, original_igual: true, tas: 0, data_base: null },
          ritmo: { ritmo_centavos: null, necessario_centavos: null, competencias_restantes: null, conclusao: null, situacao: null, dias_alem: null },
          ultima_medicao: null, a_iniciar: "2026-11", a_iniciar_prevista: { id: 31, medicao: "1ª medição", a_mao: aMao } };
        if (c === "/api/contratos/7/medicoes" || c.startsWith("/api/medicoes/andamento")) return [];
        throw new Error(`sem dado: ${c}`);
      });
      window.history.replaceState(null, "", "/obras/7");
      render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
      const link = await screen.findByRole("link", { name: ato });
      expect(link.getAttribute("href")).toBe(destino);
      expect(link.closest("li")!.querySelector(".k-lista__titulo")!.textContent).toBe(titulo);
      expect(link.closest("li")!.querySelector(".k-lista__apoio")!.textContent).toBe("competência em trabalho, medição prevista");
      expect(screen.getByRole("link", { name: "Nova medição" }).getAttribute("href")).toBe(nova);
    });

  it("a obra paralisada leva o selo no alto", async () => {
    abrir("/obras/7", { ...CAB, status: "suspenso", paralisada_desde: "2026-08-03" });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText(/^Paralisada/)).toBeTruthy();
  });

  it("a medição movimentada no sábado, lida na segunda, está parada há menos de 1 dia útil; “hoje”, só no dia", async () => {
    const linha = (id: number, hoje: boolean) => ({ id, titulo: `${id}ª medição`, competencia: "2026-11", numero: id, estado: "planilha_enviada",
      valor_centavos: 100, passo: { numero: 2, nome: "Análise do órgão" }, com_quem: "orgao", acao: null,
      parada: { desde: "2027-01-02", dias_uteis: 0, hoje, situacao: "andamento", revisao: null } });
    abrir("/obras/7", CAB, { "/api/medicoes/andamento?contrato_id=7": [linha(3, false), linha(4, true)] });
    const itens = (await screen.findAllByText(/^(Sem movimentação há|Movimentada hoje)/)).map(e => e.textContent);
    expect(itens).toEqual(["Sem movimentação há menos de 1 dia útil", "Movimentada hoje"]);
  });

  it("o Em aberto vem da leitura dele e é a porta do Financeiro da obra", async () => {
    abrir("/obras/7", CAB, { "/api/contratos/7/em-aberto": { valor_centavos: 123457, linhas: 2, a_parte_centavos: 1001 } });
    const porta = await screen.findByRole("link", { name: /^Em aberto/ });
    expect(porta.getAttribute("href")).toBe("/financeiro?obra=7");
    expect(porta.textContent?.replace(/\s/g, " ")).toBe("Em abertoR$ 1.234,572 cobranças · mais R$ 10,01 à parteAbrir no Financeiro ›");
  });

  it("com o total não liberado, o Em aberto fica com o traço, sem porta e sem falha", async () => {
    abrir("/obras/7", CAB, { "/api/contratos/7/em-aberto": null });
    const resumo = await screen.findByRole("region", { name: "Resumo do contrato" });
    const celula = await within(resumo).findByText("Em aberto");
    await waitFor(() => expect(celula.parentElement!.textContent).toBe("Em aberto—"));
    expect(within(resumo).queryByRole("link", { name: /Em aberto/ })).toBeNull();
    expect(celula.parentElement!.querySelector(".k-falha")).toBeNull();
  });

  it("a falha do Em aberto diz o motivo no lugar do valor, e Tentar novamente traz o valor", async () => {
    const dados: Record<string, unknown> = { "/api/contratos/7/em-aberto": new ApiErro(503, "Servidor indisponível — tente novamente em instantes.") };
    abrir("/obras/7", CAB, dados);
    const resumo = await screen.findByRole("region", { name: "Resumo do contrato" });
    const falha = (await within(resumo).findByText(/Servidor indisponível/)).closest<HTMLElement>(".k-falha")!;
    expect(falha.parentElement!.textContent).toMatch(/^Em aberto.*Não foi possível ler\./);
    dados["/api/contratos/7/em-aberto"] = { valor_centavos: 123457, linhas: 2, a_parte_centavos: 0 };
    api.mockClear();
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect((await within(resumo).findByRole("link", { name: /^Em aberto/ })).textContent?.replace(/\s/g, " ")).toContain("R$ 1.234,57");
    expect(within(resumo).queryByText(/Servidor indisponível/)).toBeNull();
    expect(api.mock.calls.filter(c => c[0] === "/api/contratos/7/em-aberto")).toHaveLength(1);
  });

  it.each([
    [404, "Obra não encontrada"],
    [403, "Você não tem acesso a esta obra"],
  ])("o servidor responde %s: a página diz por quê e volta para Obras", async (status, titulo) => {
    abrir("/obras/7", new ApiErro(status, "x", {}));
    const alerta = await screen.findByRole("alert");
    expect(within(alerta).getByRole("heading", { name: titulo })).toBeTruthy();
    expect(within(alerta).getByRole("link", { name: "Voltar para Obras" }).getAttribute("href")).toBe("/obras");
  });

  it("os avisos são os da obra, com os que põem o selo na lista de Obras, também para a diretoria", async () => {
    const aviso = { tipo: "reajuste_pleito", nivel: "acao", mensagem: "reajuste de 2026 não pedido", contrato_id: 7, obra: "082/2025 · Ponte do Rio Exemplo",
      data: "2026-06-01", publico: ["operacao"], quem_age: "lotufo", destino: { tela: "contrato", id: 7, aba: "reajuste" } };
    window.history.replaceState(null, "", "/obras/7");
    api.mockImplementation(async (c: string) => {
      if (c === "/api/contratos/7/cabecalho") return CAB;
      if (c === "/api/inicio?contrato_id=7") return { avisos: [aviso] };
      throw new Error(`sem dado: ${c}`);
    });
    render(<ProvedorMensagens><Pagina perfil="diretoria" /></ProvedorMensagens>);
    await screen.findByText("reajuste de 2026 não pedido");
    expect(screen.queryByText("Nenhum aviso.")).toBeNull();
  });

  it("a falha de leitura mostra Tentar novamente, e o clique refaz também os números, o Em aberto e a lista de medições", async () => {
    abrir("/obras/7", new Error("falhou"));
    expect(await screen.findByText("Não foi possível abrir a obra")).toBeTruthy();
    const volta: Record<string, unknown> = { "/api/contratos/7/cabecalho": CAB, "/api/contratos/7/medicoes": [], "/api/medicoes/andamento?contrato_id=7": [],
      "/api/contratos/7/em-aberto": { valor_centavos: 123457, linhas: 2, a_parte_centavos: 0 } };
    let ficha = (_: unknown) => {};
    api.mockImplementation((c: string) => (c === "/api/contratos/7/ficha" ? new Promise(ok => { ficha = ok; })
      : c in volta ? Promise.resolve(volta[c]) : Promise.reject(new Error(`sem dado: ${c}`))));
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByRole("heading", { level: 1, name: /Ponte do Rio Exemplo/ });
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByText("Não foi possível ler os números da obra.")).toBeNull();      // a falha de antes do clique nao volta
    await act(async () => { ficha({ topo: { vigente_centavos: 100001, medido_centavos: 0, saldo_centavos: 100001, reajuste_centavos: 0 },
      contrato: { original_centavos: 100001, original_igual: true, tas: 0, data_base: null }, ultima_medicao: null,
      ritmo: { ritmo_centavos: null, necessario_centavos: null, competencias_restantes: null, conclusao: null, situacao: null, dias_alem: null } }); });
    const resumo = screen.getByRole("region", { name: "Resumo do contrato" });
    expect(resumo.textContent?.replace(/\s/g, " ")).toContain("Valor vigenteR$ 1.000,01");
    expect(within(resumo).getByRole("link", { name: /^Em aberto/ }).textContent?.replace(/\s/g, " ")).toContain("R$ 1.234,57");
  });
});

describe("o nome sai na hora e nada muda de lugar depois de aparecer", () => {
  const FICHA: Ficha = { topo: { vigente_centavos: 1000_01, medido_centavos: 500_00, saldo_centavos: 500_01, reajuste_centavos: 99_99 },
    contrato: { original_centavos: 1000_01, original_igual: true, tas: 0, data_base: null }, ultima_medicao: null,
    ritmo: { ritmo_centavos: null, necessario_centavos: null, competencias_restantes: null, conclusao: null, situacao: null, dias_alem: null } };
  const EM_ABERTO = { valor_centavos: 123457, linhas: 2, a_parte_centavos: 0 };
  const obra = (r: string) => `/api/contratos/7/${r}`;
  /** Abre a pagina com as leituras presas; devolve quem solta a resposta de cada uma. */
  function abrirPresa(url = "/obras/7"): (caminho: string, resposta: unknown) => Promise<void> {
    const presas = new Map<string, (v: unknown) => void>();
    api.mockImplementation((c: string) => new Promise(ok => { presas.set(c, ok); }));
    window.history.replaceState(null, "", url);
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    return async (caminho, resposta) => { await act(async () => { presas.get(caminho)!(resposta); }); };
  }
  const resumo = () => screen.queryByRole("region", { name: "Resumo do contrato" });
  const celulas = () => [...resumo()!.querySelectorAll(".k-numeros__grade > *")];

  it("com a rede ruim, a lateral e as abas não esperam a lista além de meio segundo: os pedidos delas saem junto", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const soltar = abrirPresa(), daLateral = () => api.mock.calls.filter(c => c[0] === "/api/inicio?contrato_id=7").length;
      await soltar(obra("cabecalho"), CAB);
      await soltar(obra("ficha"), FICHA);
      expect([daLateral(), screen.queryByRole("navigation", { name: "Abas da obra" })]).toEqual([0, null]);
      await act(async () => { vi.advanceTimersByTime(ESPERA_MAXIMA_MS); });
      expect(daLateral()).toBe(1);
      expect(screen.getByRole("navigation", { name: "Abas da obra" })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("o cabeçalho basta para o nome e o caminho; o cartão do alto espera a ficha, e a lateral e a tabela, a lista de medições", async () => {
    const soltar = abrirPresa();
    // as leituras do alto saem juntas: nenhuma espera a outra
    expect(api.mock.calls.map(c => c[0])).toEqual(expect.arrayContaining([obra("cabecalho"), obra("ficha"), obra("em-aberto")]));
    await soltar(obra("cabecalho"), CAB);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("082/2025 · Ponte do Rio Exemplo");
    expect(within(screen.getByRole("navigation", { name: "Caminho" })).getByRole("link", { name: "SINFRA" })).toBeTruthy();
    expect(screen.getByText("Carregando a obra…")).toBeTruthy();
    expect(resumo()).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Abas da obra" })).toBeNull();
    const doAlto = api.mock.calls.length;
    await soltar(obra("ficha"), FICHA);
    expect(resumo()).toBeTruthy();
    // a lateral e a tabela pedem mais nove leituras, que disputavam o servidor com a lista: so' saem com ela lida
    expect(screen.getByText("Carregando a obra…")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Abas da obra" })).toBeNull();
    expect(api.mock.calls).toHaveLength(doAlto);
    await soltar(obra("medicoes"), []);
    expect(screen.queryByText("Carregando a obra…")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Abas da obra" })).toBeTruthy();
    expect(api.mock.calls.length).toBeGreaterThan(doAlto);
  });

  it("nas outras abas, a lista de medições não segura a página", async () => {
    const soltar = abrirPresa("/obras/7/prazos");
    await soltar(obra("cabecalho"), CAB);
    await soltar(obra("ficha"), FICHA);
    expect(screen.getByRole("navigation", { name: "Abas da obra" })).toBeTruthy();
    expect(screen.queryByText("Carregando a obra…")).toBeNull();
  });

  it("a célula Em aberto guarda o lugar: a fileira não ganha célula nem linha quando o valor chega", async () => {
    const soltar = abrirPresa();
    await soltar(obra("cabecalho"), CAB);
    await soltar(obra("ficha"), FICHA);
    const forma = () => celulas().map(c => [...c.children].map(e => e.className));
    const antes = forma(), celula = celulas().at(-1)!;
    expect(antes).toHaveLength(5);                      // com reajuste contratado; o Em aberto e' a ultima, ja' no lugar
    expect(celula.textContent).toContain("Em aberto");
    expect(celula.textContent).not.toContain("—");      // a caminho nao e' "sem dado"
    expect([celula.getAttribute("data-estado"), celula.getAttribute("aria-busy")]).toEqual(["carregando", "true"]);
    await soltar(obra("em-aberto"), EM_ABERTO);
    expect(forma()).toEqual(antes);
    expect(celulas().at(-1)).toBe(celula);              // a mesma celula, sem piscar
    expect([celula.getAttribute("data-estado"), celula.getAttribute("aria-busy")]).toEqual([null, null]);
    expect(celula.textContent?.replace(/\s/g, " ")).toBe("Em abertoR$ 1.234,572 cobrançasAbrir no Financeiro ›");
  });

  it("a ficha que falha não segura a página: a falha no cartão, e o resto embaixo", async () => {
    abrir("/obras/7", CAB, { [obra("em-aberto")]: EM_ABERTO });
    expect(await screen.findByText("Não foi possível ler os números da obra.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Abas da obra" })).toBeTruthy();
    expect(celulas().map(c => c.textContent?.replace(/\s/g, " "))).toEqual(
      ["Valor vigente—", "Medido—", "Saldo a executar—", "Em abertoR$ 1.234,572 cobrançasAbrir no Financeiro ›"]);
  });

  it("Processos no SIGA pede só os da obra, e não o painel inteiro do SIGA", async () => {
    const processo = (id: number, contrato_id: number | null, o_que_e: string, encerrado: string | null = null) => ({ id, contrato_id, o_que_e, encerrado,
      medicao_id: null, setor: "COFIN", com_quem: "", link: null, movimentacoes: [], situacao_tempo: null, hoje: 0, dias_sem_movimentacao: null });
    // o servidor manda junto os sem medicao de qualquer obra, para a pagina da medicao; aqui so' entram os vivos da obra
    const recorte = { lido_em: "2026-12-01T18:10:00Z", processos: [processo(1, 7, "Aditivo de prazo"), processo(2, null, "Licença"),
      processo(3, 7, "1ª Medição", "recebida")] };
    api.mockImplementation(async (c: string) => {
      if (c === "/api/contratos/7/cabecalho") return CAB;
      if (c === "/api/siga?obra=7") return recorte;
      throw new Error(`sem dado: ${c}`);
    });
    window.history.replaceState(null, "", "/obras/7");
    render(<ProvedorMensagens><Pagina permissoes={["ver_siga"]} /></ProvedorMensagens>);
    const cartao = (await screen.findByRole("heading", { name: "Processos no SIGA · 1" })).closest("section") as HTMLElement;
    expect(within(cartao).getByRole("link", { name: "Aditivo de prazo" }).getAttribute("href")).toBe("/siga/processos/1");
    expect(within(cartao).getByText("Ainda sem movimentações")).toBeTruthy();
    expect(within(cartao).queryByText(/Licença|1ª Medição/)).toBeNull();
    expect(api.mock.calls.map(c => c[0]).filter(c => String(c).startsWith("/api/siga"))).toEqual(["/api/siga?obra=7"]);
  });
});

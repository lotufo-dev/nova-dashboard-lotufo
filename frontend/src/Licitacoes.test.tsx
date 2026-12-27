import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import Licitacoes, { type AbaLicitacoes } from "./Licitacoes";
import type { RespostaFavoritas, RespostaFontes, RespostaResultados, RespostaTodas, RespostaTriagem } from "./licitacoesDados";
import { ETAPAS, favorita, HOJE_DO_TESTE, leitura, linha, MOTIVOS, mudanca, prazo, recomendada } from "./licitacoesTeste";
import type { Usuario } from "./Login";
import type { Busca } from "./rota";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// A página de Licitações no kit (docs/adr/0030), com licitações inventadas (licitacoesTeste.ts). 24/11/2026, 11h em Cuiabá.
const ADMIN = { id: 1, nome: "Administração de Exemplo", email: "exemplo@exemplo.invalid", perfil: "admin",
  permissoes: ["administrar", "ver_licitacoes"], csrf: "x" } as unknown as Usuario;
const PODER = { decisoes: "dashboard" as const, pode_decidir: true };

const triagem = (extra: Partial<RespostaTriagem> = {}): RespostaTriagem => ({ ...PODER, leitura: leitura(),
  contagens: { recomendadas: 0, favoritas: 0, novas: 0, novas_desde: null, por_orgao: [] },
  favoritas: [], recomendadas: [], motivos_descarte: MOTIVOS, ...extra });
const fontes = (extra: Partial<RespostaFontes> = {}): RespostaFontes => ({ ...PODER, leitura: leitura(), fontes: [], alertas: [],
  respostas: [], pares: [], conferidos: [], ...extra });
const favoritas = (extra: Partial<RespostaFavoritas> = {}): RespostaFavoritas => ({ ...PODER, leitura: leitura(), etapas: ETAPAS, favoritas: [], ...extra });

const REC = linha(1, { sigla_orgao: "SEOBRAS-EX", recomendada: recomendada(9) });
const FAV = linha(2, { favorita: favorita({ etapa: "acompanhando", etapa_rotulo: "Acompanhando" }) });

/** O servidor de mentira: GET pelo caminho; POST devolve {} e fica anotado. */
function servir(rotas: Record<string, unknown>) {
  api.mockImplementation(async (caminho: string, init?: RequestInit) => {
    if (init?.method === "POST") return caminho.endsWith("/analise") ? { id: 1, favoritou: true, etapa_antes: null, favorita_id: 5, comando: "/analisar x", aviso: null } : {};
    for (const [prefixo, r] of Object.entries(rotas)) if (caminho.startsWith(prefixo)) return r;
    if (caminho === "/api/licitacoes/resumo") return { leitura: leitura(), recomendadas: 0, favoritas: 0 };
    throw new Error(`rota não servida: ${caminho}`);
  });
}
const posts = () => api.mock.calls.filter(c => c[1]?.method === "POST").map(c => [c[0], c[1].body]);
const mostrar = (aba: AbaLicitacoes, extra: { busca?: Busca; vistaFavoritas?: "lista" | "quadro" | "calendario" } = {}) => {
  const ir = vi.fn();
  render(<Licitacoes aba={aba} busca={extra.busca ?? {}} vistaFavoritas={extra.vistaFavoritas} ir={ir} usuario={ADMIN} />);
  return ir;
};
const faixa = () => document.querySelector<HTMLElement>(".lc-faixa")!;

describe("Licitações no kit (ADR 0030)", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(HOJE_DO_TESTE); });
  afterEach(() => { cleanup(); api.mockReset(); vi.useRealTimers(); });

  it("a Triagem: favoritar grava na hora e a faixa oferece Desfazer, que remove a favorita", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }),
      "/api/licitacoes/fontes": fontes() });
    mostrar("triagem");

    const alvo = await screen.findByRole("button", { name: "Favoritar: SEOBRAS-EX · CE 001/2026" });
    await act(async () => { fireEvent.click(alvo); });
    expect(posts()).toEqual([["/api/licitacoes/1/favorita", "{}"]]);
    await waitFor(() => expect(within(faixa()).getByText(/agora é favorita\./)).toBeTruthy());
    await act(async () => { fireEvent.click(within(faixa()).getByRole("button", { name: "Desfazer" })); });
    await waitFor(() => expect(posts()).toContainEqual(["/api/licitacoes/1/favorita/remover", JSON.stringify({ desfazer: true })]));
    expect(await within(faixa()).findByText(/voltou a ficar sem decisão\./)).toBeTruthy();
  });

  it("a Triagem: o descarte por Outro leva o texto curto, e a faixa leva às descartadas em Todas", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }), "/api/licitacoes/fontes": fontes() });
    const ir = mostrar("triagem");
    fireEvent.click(await screen.findByRole("button", { name: "Descartar: SEOBRAS-EX · CE 001/2026" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Outro…" }));
    fireEvent.change(screen.getByLabelText(/Qual é o motivo\?/), { target: { value: "  fora da região  " } });
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Descartar" })); });
    expect(posts()).toEqual([["/api/licitacoes/1/descarte", JSON.stringify({ motivo: "outro", texto: "fora da região" })]]);
    expect(await within(faixa()).findByText(/descartada \(Outro: fora da região\)\./)).toBeTruthy();
    fireEvent.click(within(faixa()).getByRole("link", { name: "Ver as descartadas em Todas" }));
    expect(ir).toHaveBeenCalledWith({ tela: "licitacoes-todas" }, { busca: { decisao: "descartada" } });
  });

  it("a Triagem: o descarte por Outro que falha fecha a lista, deixa a recusa à vista e guarda o texto para tentar de novo", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }), "/api/licitacoes/fontes": fontes() });
    mostrar("triagem");
    const descartar = () => screen.getByRole("button", { name: "Descartar: SEOBRAS-EX · CE 001/2026" });
    fireEvent.click(await screen.findByRole("button", { name: "Descartar: SEOBRAS-EX · CE 001/2026" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Outro…" }));
    fireEvent.change(screen.getByLabelText(/Qual é o motivo\?/), { target: { value: "fora da região" } });
    let falhar: (e: Error) => void = () => {};
    const servidor = api.getMockImplementation()!;
    api.mockImplementation((caminho: string, init?: RequestInit) => init?.method === "POST"
      ? new Promise((_, nao) => { falhar = nao; }) : servidor(caminho, init));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Descartar" })); });
    // enquanto grava, nada fica aberto embaixo do mouse
    expect(screen.getByRole("button", { name: "Descartando…" })).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { falhar(new Error("Sem conexão com o servidor.")); });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(descartar());
    expect((screen.getByLabelText(/Qual é o motivo\?/) as HTMLInputElement).value).toBe("fora da região");
    api.mockImplementation(servidor);
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Descartar" })); });
    expect(posts().map(p => p[1])).toEqual(Array(2).fill(JSON.stringify({ motivo: "outro", texto: "fora da região" })));
  });

  it("a Triagem: os alertas mostram só a sobra, e a linha pega por uma regra ganha o selo dela", async () => {
    const SOBRA = linha(3, { objeto: "Objeto da sobra" });
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }),
      "/api/licitacoes/fontes": fontes({ alertas: [{ nome: "Rodovias", chaves: [REC.chave, SOBRA.chave], linhas: [SOBRA] } as unknown as RespostaFontes["alertas"][number]] }) });
    mostrar("triagem");
    const alertas = await screen.findByRole("region", { name: /Alertas do dia/ });
    expect(within(alertas).getByText("Objeto da sobra")).toBeTruthy();
    expect(within(alertas).queryByText(REC.objeto)).toBeNull();
    const recs = screen.getByRole("region", { name: /Recomendadas a decidir/ });
    expect(within(recs).getByText("Rodovias")).toBeTruthy();
  });

  it("Analisar o edital: abrir só lê o comando; copiar grava a análise, e o Desfazer devolve o que valia antes", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }), "/api/licitacoes/fontes": fontes(),
      "/api/licitacoes/1/analise/comando": { id: 1, comando: "/analisar SEOBRAS-EX CE 001/2026", aviso: null, sessao: null } });
    mostrar("triagem");
    fireEvent.click(await screen.findByRole("button", { name: "Analisar o edital: SEOBRAS-EX · CE 001/2026" }));
    const janela = await screen.findByRole("dialog", { name: "Analisar o edital" });
    expect(await within(janela).findByDisplayValue("/analisar SEOBRAS-EX CE 001/2026")).toBeTruthy();
    expect(posts()).toEqual([]);
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Copiar e pôr em análise" })); });
    expect(posts()).toEqual([["/api/licitacoes/1/analise", JSON.stringify({ atual: "" })]]);       // ainda não era favorita
    expect(await within(janela).findByText("A licitação agora é favorita, na etapa Em análise.")).toBeTruthy();
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Desfazer" })); });
    expect(posts()).toContainEqual(["/api/licitacoes/1/analise/desfazer", JSON.stringify({ favoritou: true, etapa_antes: null, favorita_id: 5 })]);
  });

  it("Analisar o edital: enquanto salva, a janela não fecha; a resposta chega com ela aberta", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }), "/api/licitacoes/fontes": fontes(),
      "/api/licitacoes/1/analise/comando": { id: 1, comando: "/analisar SEOBRAS-EX CE 001/2026", aviso: null, sessao: null } });
    mostrar("triagem");
    fireEvent.click(await screen.findByRole("button", { name: "Analisar o edital: SEOBRAS-EX · CE 001/2026" }));
    const janela = await screen.findByRole("dialog", { name: "Analisar o edital" });
    await within(janela).findByDisplayValue("/analisar SEOBRAS-EX CE 001/2026");
    let responder: (r: unknown) => void = () => {};
    const servidor = api.getMockImplementation()!;
    api.mockImplementation((caminho: string, init?: RequestInit) => init?.method === "POST"
      ? new Promise(ok => { responder = ok; }) : servidor(caminho, init));
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Copiar e pôr em análise" })); });
    expect(within(janela).getByRole("button", { name: "Salvando…" })).toBeTruthy();
    expect(within(janela).queryByText(/Fechar não registra nada/)).toBeNull();
    for (const b of within(janela).queryAllByRole("button", { name: "Fechar" })) fireEvent.click(b);
    fireEvent(janela, new Event("cancel", { cancelable: true }));
    expect(screen.getByRole("dialog", { name: "Analisar o edital" })).toBeTruthy();
    await act(async () => { responder({ id: 1, favoritou: true, etapa_antes: null, favorita_id: 5, comando: "/analisar x", aviso: null }); });
    expect(await within(janela).findByText("A licitação agora é favorita, na etapa Em análise.")).toBeTruthy();
    fireEvent.click(within(janela).getAllByRole("button", { name: "Fechar" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Analisar o edital com a resposta perdida: não diz que nada foi registrado, e o clique seguinte repete o mesmo pedido", async () => {
    servir({ "/api/licitacoes/triagem": triagem({ recomendadas: [REC] }), "/api/licitacoes/fontes": fontes(),
      "/api/licitacoes/1/analise/comando": { id: 1, comando: "/analisar SEOBRAS-EX CE 001/2026", aviso: null, sessao: null } });
    mostrar("triagem");
    fireEvent.click(await screen.findByRole("button", { name: "Analisar o edital: SEOBRAS-EX · CE 001/2026" }));
    const janela = await screen.findByRole("dialog", { name: "Analisar o edital" });
    await within(janela).findByDisplayValue("/analisar SEOBRAS-EX CE 001/2026");
    const servidor = api.getMockImplementation()!, numeros: string[] = [];
    let cai = true;
    api.mockImplementation(async (caminho: string, init?: RequestInit) => {
      if (init?.method === "POST") numeros.push((init.headers as Record<string, string>)["X-Pedido"]);
      if (init?.method === "POST" && cai) throw new ApiErro(0, "Sem conexão com o servidor.");
      return servidor(caminho, init);
    });
    const copiar = () => act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Copiar e pôr em análise" })); });
    await copiar();
    expect(within(janela).getByText(/a licitação pode já estar em análise/)).toBeTruthy();
    expect(within(janela).queryByText(/Fechar não registra nada/)).toBeNull();
    cai = false;
    await copiar();
    expect(await within(janela).findByText("A licitação agora é favorita, na etapa Em análise.")).toBeTruthy();
    expect(numeros[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(numeros[1]).toBe(numeros[0]);
  });

  it("Analisar o edital numa página atrasada: a etapa que outra janela marcou fica, a janela diz qual é, e a lista lê de novo", async () => {
    const RECUSA = "A etapa mudou depois disso: agora é Proposta enviada, e ficou como está";
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [FAV] }),
      "/api/licitacoes/2/analise/comando": { id: 2, comando: "/analisar PME CE 002/2026", aviso: null, sessao: null } });
    mostrar("favoritas");
    fireEvent.click(await screen.findByRole("button", { name: "Mais ações de PME · CE 002/2026" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Analisar o edital" }));
    const janela = await screen.findByRole("dialog", { name: "Analisar o edital" });
    await within(janela).findByDisplayValue("/analisar PME CE 002/2026");
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [linha(2, { favorita: favorita({ etapa: "proposta_enviada", etapa_rotulo: "Proposta enviada" }) })] }) });
    const servidor = api.getMockImplementation()!;
    api.mockImplementation(async (caminho: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new ApiErro(409, RECUSA);
      return servidor(caminho, init);
    });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Copiar e pôr em análise" })); });
    expect(posts()).toEqual([["/api/licitacoes/2/analise", JSON.stringify({ atual: "acompanhando" })]]);
    expect(within(janela).getByRole("alert").textContent).toContain(RECUSA);
    fireEvent.click(within(janela).getAllByRole("button", { name: "Fechar" })[0]);
    expect(await screen.findByRole("button", { name: "Etapa: Proposta enviada. Mudar a etapa de PME · CE 002/2026" })).toBeTruthy();
  });

  it("as Favoritas: a etapa grava na hora e o Desfazer volta à etapa de antes", async () => {
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [FAV] }) });
    mostrar("favoritas");
    fireEvent.click(await screen.findByRole("button", { name: "Etapa: Acompanhando. Mudar a etapa de PME · CE 002/2026" }));
    expect(screen.getAllByRole("menuitemradio").map(i => i.textContent)).toEqual(ETAPAS.map(e => e.rotulo));
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: "Proposta enviada" })); });
    expect(posts()).toEqual([["/api/licitacoes/2/etapa", JSON.stringify({ etapa: "proposta_enviada", atual: "acompanhando" })]]);
    const desfazer = await within(faixa()).findByRole("button", { name: "Desfazer" });
    await act(async () => { fireEvent.click(desfazer); });
    await waitFor(() => expect(posts()).toContainEqual(["/api/licitacoes/2/etapa", JSON.stringify({ etapa: "acompanhando", atual: "proposta_enviada" })]));
  });

  it("as Favoritas: o Desfazer recusado porque a etapa mudou depois diz isso, e a página lê de novo", async () => {
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [FAV] }) });
    mostrar("favoritas");
    fireEvent.click(await screen.findByRole("button", { name: "Etapa: Acompanhando. Mudar a etapa de PME · CE 002/2026" }));
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: "Em análise" })); });
    const desfazer = await within(faixa()).findByRole("button", { name: "Desfazer" });
    const NOVA = linha(2, { favorita: favorita({ etapa: "proposta_enviada", etapa_rotulo: "Proposta enviada" }) });
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [NOVA] }) });
    const servidor = api.getMockImplementation()!;
    api.mockImplementation(async (caminho: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new ApiErro(409, "A etapa mudou depois disso: agora é Proposta enviada, e ficou como está");
      return servidor(caminho, init);
    });
    await act(async () => { fireEvent.click(desfazer); });
    expect(within(faixa()).getByText(/A etapa mudou depois disso: agora é Proposta enviada/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Etapa: Proposta enviada. Mudar a etapa de PME · CE 002/2026" })).toBeTruthy();
  });

  it("escolher a etapa que outra janela já gravou não oferece Desfazer: a troca não foi desta página", async () => {
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [FAV] }) });
    mostrar("favoritas");
    fireEvent.click(await screen.findByRole("button", { name: "Etapa: Acompanhando. Mudar a etapa de PME · CE 002/2026" }));
    const servidor = api.getMockImplementation()!;
    api.mockImplementation(async (caminho: string, init?: RequestInit) => init?.method === "POST" ? { id: 2, mudou: false } : servidor(caminho, init));
    await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: "Proposta enviada" })); });
    expect(faixa().textContent).toContain("já estava em Proposta enviada");
    expect(within(faixa()).queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  it("trocar a etapa numa página atrasada é recusado com o motivo à vista, também quando a outra janela encerrou a favorita", async () => {
    const RECUSA = "A etapa mudou depois disso: agora é Perdida, e ficou como está";
    for (const extra of [{ vistaFavoritas: "quadro" as const }, {}, { busca: { encerradas: "1" } }]) {
      servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [FAV] }) });
      mostrar("favoritas", extra);
      fireEvent.click(await screen.findByRole("button", { name: "Etapa: Acompanhando. Mudar a etapa de PME · CE 002/2026" }));
      servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [linha(2, { encerrada: true, favorita: favorita({ etapa: "perdida", etapa_rotulo: "Perdida" }) })] }) });
      const servidor = api.getMockImplementation()!;
      api.mockImplementation(async (caminho: string, init?: RequestInit) => {
        if (init?.method === "POST") throw new ApiErro(409, RECUSA);
        return servidor(caminho, init);
      });
      await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: "Em análise" })); });
      expect(screen.getByRole("alert").textContent).toContain(RECUSA);
      // no alto, e não na linha que foi para a tabela das encerradas, embaixo de tudo
      expect(screen.getByRole("alert").closest("table")).toBeNull();
      expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
      cleanup();
    }
  });

  it("a mudança diz o que mudou, e a suspensa leva o selo: na Triagem, nas Favoritas, no Quadro e no Calendário", async () => {
    const TEXTO = "data da sessão mudou de 08/01/2027 para 14/01/2027";
    const comMudanca = (vista: boolean) => linha(2, { suspensa: true, favorita: favorita({ mudancas: [
      { ...mudanca("2026-11-23", "Sessão alterada", vista), texto: TEXTO }], prazos: [prazo("Sessão", "2027-01-14", 30, null)] }) });
    servir({ "/api/licitacoes/triagem": triagem({ favoritas: [comMudanca(false)], recomendadas: [{ ...REC, suspensa: true }, linha(3, { recomendada: recomendada(8) })] }),
      "/api/licitacoes/fontes": fontes(), "/api/licitacoes/favoritas": favoritas({ favoritas: [comMudanca(true)] }) });
    mostrar("triagem");
    const atencao = await screen.findByRole("region", { name: /Favoritas que requerem atenção/ });
    expect(within(atencao).getByText(TEXTO)).toBeTruthy();
    expect(within(atencao).getByText("Suspensa")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: /Recomendadas a decidir/ })).getAllByText("Suspensa")).toHaveLength(1);
    cleanup();
    mostrar("favoritas");
    expect(await screen.findByText(TEXTO)).toBeTruthy();          // ja' vista: o que mudou continua escrito
    expect(screen.getAllByText("Suspensa")).toHaveLength(1);
    cleanup();
    mostrar("favoritas", { vistaFavoritas: "quadro" });
    expect(await screen.findByText("Suspensa")).toBeTruthy();
    cleanup();
    const dia = { data: "2027-01-14", do_mes: true, hoje: false, prazos: [{ ...prazo("Sessão", "2027-01-14", 30, null), licitacao: linha(2, { suspensa: true }) }] };
    servir({ "/api/licitacoes/calendario": { ...PODER, leitura: leitura(), mes: "2027-01", anterior: "2026-12", proximo: "2027-02", mes_atual: false, prazos: 1, semanas: [[dia]] } });
    mostrar("favoritas", { vistaFavoritas: "calendario" });
    expect(await screen.findByText("Suspensa")).toBeTruthy();
  });

  it("a mudança comprida (o objeto reescrito) aparece cortada, e Ver tudo abre o texto inteiro; a curta vai inteira", async () => {
    const LONGO = `objeto mudou de ${"execução das obras de reforma e ampliação ".repeat(6)}para ${"execução das obras de recuperação ".repeat(6)}`.trim();
    const CURTO = "data da sessão mudou de 08/01/2027 para 14/01/2027";
    const l = linha(2, { favorita: favorita({ mudancas: [{ ...mudanca("2026-11-24", "Objeto alterado", false), texto: LONGO },
      { ...mudanca("2026-11-23", "Sessão alterada", false), texto: CURTO }] }) });
    servir({ "/api/licitacoes/triagem": triagem({ favoritas: [l] }), "/api/licitacoes/fontes": fontes(), "/api/licitacoes/favoritas": favoritas({ favoritas: [l] }) });
    for (const aba of ["triagem", "favoritas"] as const) {
      mostrar(aba);
      const texto = await screen.findByText(LONGO);
      expect(texto.className).toContain("lc-mudou--cortado");
      expect(screen.getByText(CURTO).className).not.toContain("lc-mudou--cortado");
      fireEvent.click(screen.getByRole("button", { name: "Ver tudo: Objeto alterado" }));
      expect(texto.className).not.toContain("lc-mudou--cortado");
      fireEvent.click(screen.getByRole("button", { name: "Ver menos: Objeto alterado" }));
      expect(texto.className).toContain("lc-mudou--cortado");
      cleanup();
    }
  });

  it("a suspensa que o dossiê já diz não repete o selo", async () => {
    servir({ "/api/licitacoes/favoritas": favoritas({ favoritas: [linha(2, { suspensa: true, favorita: favorita({ etapa_do_dossie: true, selos: ["Suspensa"] }) })] }) });
    mostrar("favoritas");
    expect(await screen.findAllByText("Suspensa")).toHaveLength(1);
  });

  it("Todas: os filtros com vários valores vão juntos no pedido, e cada valor vira uma ficha", async () => {
    const todas: RespostaTodas = { ...PODER, leitura: leitura(), vista: "novas", total: 10, ordem: "padrao", ordens: [],
      filtros: [{ filtro: "tipo", rotulo: "Tipo de obra", escolhido: ["Rodovia", "Ponte"], opcoes: [{ valor: "Rodovia", rotulo: "Rodovia", n: 3 }, { valor: "Ponte", rotulo: "Ponte", n: 2 }] }],
      linhas: [{ ...linha(4), descarte: null }] } as unknown as RespostaTodas;
    servir({ "/api/licitacoes/todas": todas });
    mostrar("todas", { busca: { tipo: "Rodovia|Ponte", desde: "2026-11-20" } });
    expect(await screen.findByText("Objeto inventado 4")).toBeTruthy();
    const pedido = String(api.mock.calls.find(c => String(c[0]).startsWith("/api/licitacoes/todas"))![0]);
    const q = new URLSearchParams(pedido.split("?")[1]);
    expect(q.get("tipo")).toBe("Rodovia|Ponte");
    expect(q.get("desde")).toBe("2026-11-20");
    expect(screen.getByText("Só as novas desde")).toBeTruthy();
    expect(screen.getAllByText(/^(Rodovia|Ponte)$/).length).toBeGreaterThanOrEqual(2);
  });

  it("Todas: enquanto o filtro novo não responde, a conta não afirma nada e a lista de antes fica em cinza", async () => {
    const todas = (total: number, ids: number[]) => ({ ...PODER, leitura: leitura(), vista: "novas", total, ordem: "padrao", ordens: [], filtros: [],
      linhas: ids.map(i => ({ ...linha(i), descarte: null })) }) as unknown as RespostaTodas;
    let chegar: (r: RespostaTodas) => void = () => {};
    servir({ "/api/licitacoes/todas": todas(3, [4, 5, 6]) });
    const tela = (busca: Busca) => <Licitacoes aba="todas" busca={busca} ir={vi.fn()} usuario={ADMIN} />;
    const { rerender } = render(tela({}));
    expect(await screen.findByText("3 licitações")).toBeTruthy();
    api.mockImplementation(() => new Promise(ok => { chegar = ok as typeof chegar; }));
    rerender(tela({ tipo: "Rodovia" }));
    expect(await screen.findByText("Lendo…")).toBeTruthy();
    expect(screen.queryByText("3 de 3 licitações")).toBeNull();
    expect(screen.getByRole("table").getAttribute("data-estado")).toBe("relendo");
    chegar(todas(3, [5]));
    expect(await screen.findByText("1 de 3 licitações")).toBeTruthy();
    expect(screen.getByRole("table").getAttribute("data-estado")).toBeNull();
  });

  it("Resultados aberto direto: a aba Triagem mostra quantas esperam decisão, como nas outras abas", async () => {
    const res: RespostaResultados = { decisoes: "dashboard", leitura: leitura(), lido_em: null, resultados: null };
    servir({ "/api/licitacoes/resultados": res, "/api/licitacoes/resumo": { leitura: leitura(), recomendadas: 7, favoritas: 3 } });
    mostrar("resultados");
    await screen.findByText("O radar ainda não enviou resultados.");
    expect(within(screen.getByRole("link", { name: /Triagem/ })).getByText("10")).toBeTruthy();
  });

  it("Resultados: o funil diz Ganhas no lugar de Vencidas", async () => {
    const res: RespostaResultados = { decisoes: "dashboard", leitura: leitura(), lido_em: "2026-11-24T13:05:00+00:00", resultados: {
      periodo: null, funil: [{ rotulo: "Participadas", n: 10 }, { rotulo: "Vencidas", n: 3 }], por_tipo: [], por_modalidade: [], perdas: [], descontos: [] } };
    servir({ "/api/licitacoes/resultados": res });
    mostrar("resultados");
    const funil = await screen.findByRole("region", { name: "Funil das licitações" });
    expect(within(funil).getByText("Ganhas")).toBeTruthy();
    expect(within(funil).queryByText("Vencidas")).toBeNull();
  });
});

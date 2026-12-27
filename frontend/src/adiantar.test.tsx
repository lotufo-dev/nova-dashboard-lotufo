/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, configure, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adiantar, buscar, desmarcarSessao, esquecerAdiantadas, LEITURAS, marcarSessao, sobras, VALE_MS } from "./adiantar";
import { api, ouvirSessaoExpirada, setCsrf } from "./api";
import App from "./App";
import { esquecerPedidoDoDia } from "./JanelaDoDia";
import { baixarTela } from "./sobDemanda";
import { depoisDaTela, zerarPedidos } from "./velocidade";

// Abrir por link, F5 ou celular: a sessao, o pedaco da tela e as leituras essenciais saem juntos, no primeiro instante. Aqui `api` e' a de
// verdade e o servidor e' o `fetch` de mentira. Dado ficticio.

// o sino, a faixa e a conta esperam os dados da tela: com a maquina cheia passa do 1 s que a biblioteca espera
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

const EU = { id: 1, nome: "Engenharia de Exemplo", email: "exemplo@exemplo.invalid", perfil: "engenharia",
  permissoes: ["editar_cadastros", "ver_paineis", "ver_siga"], csrf: "x" };
const MEDICAO = { id: 12, numero: 3, tipo: "execucao", competencia: "2026-09", estado: "protocolada", protocolos: [], notas: [], documentos: [],
  valor_protocolado_centavos: 100_00, valor_atestado_centavos: null, congelada: 0 };
const CABECALHO = { obra: "Obra de Exemplo", orgao: "Órgão de Exemplo", instrumento: "CT 1/2026", percentual_lotufo_bp: 10000 };

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
let pedidos: string[] = [];
/** O servidor de mentira: o que `respostas` nao diz recebe `outra`, e sem ela fica sem responder (a tela espera em esqueleto). */
function servidor(respostas: Record<string, () => Response | Promise<Response>>, outra?: () => Promise<Response>) {
  pedidos = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => { pedidos.push(url); return Promise.resolve((respostas[url] ?? outra)?.() ?? new Promise<Response>(() => {})); }));
}
const abrir = (endereco: string) => { window.history.replaceState(null, "", endereco); adiantar(baixarTela); };
const vezes = (caminho: string) => pedidos.filter(p => p === caminho).length;

beforeEach(() => { localStorage.clear(); marcarSessao(); });
afterEach(() => {
  // o pedido da janela do dia sai uma vez por pessoa e por dia: o que um teste fez faltaria no seguinte
  cleanup(); esquecerAdiantadas(); esquecerPedidoDoDia(); zerarPedidos(); setCsrf(null); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a lista do que se adianta", () => {
  // um endereco de cada jeito que a leitura muda; toda tela da lista tem de estar aqui
  const ENDERECOS: Record<string, string[]> = {
    raiz: ["/"], inicio: ["/inicio"], medicoes: ["/medicoes", "/medicoes/mes", "/medicoes/mes?competencia=2026-10", "/medicoes/12-meses"],
    obras: ["/obras", "/obras?contratante=exemplo"], obra: ["/obras/7", "/obras/7/prazos", "/obras/7/contrato"], medicao: ["/obras/7/medicoes/12"],
    documentos: ["/documentos", "/documentos/regularidade", "/documentos/garantias"], financeiro: ["/financeiro", "/financeiro?obra=7", "/financeiro/fechamento"],
    siga: ["/siga"], "siga-processo": ["/siga/processos/7"], avisos: ["/avisos", "/avisos?obra=7"],
  };

  it("toda tela da lista é conferida", () => expect(Object.keys(ENDERECOS).sort()).toEqual(Object.keys(LEITURAS).sort()));

  it.each(Object.values(ENDERECOS).flat())("%s usa tudo o que foi adiantado, sem pedir de novo", async endereco => {
    servidor({
      "/api/auth/eu": () => json(EU), "/api/contratos/7/medicoes": () => json([MEDICAO]), "/api/medicoes/andamento?contrato_id=7": () => json([]),
      "/api/contratos/7/espelho": () => json({ espelhos: [], regra: null }), "/api/medicoes/12/par": () => json(null), "/api/contratos/7/cabecalho": () => json(CABECALHO),
    });
    abrir(endereco);
    const juntas = [...pedidos];                 // antes de existir tela
    expect(juntas[0]).toBe("/api/auth/eu");
    expect(juntas.length).toBeGreaterThan(1);
    render(<App />);
    await waitFor(() => expect(sobras(), "leitura adiantada que a tela não pediu: acerte LEITURAS em adiantar.ts").toEqual([]));
    for (const caminho of juntas) expect(vezes(caminho), caminho).toBe(1);
  });

  it("a leitura adiantada também diz que a tela é a nova: sem isso, o cabeçalho da obra vinha com a conta do Em aberto, e o nome esperava", () => {
    servidor({});
    abrir("/obras/7");
    const marcas = vi.mocked(fetch).mock.calls.map(([, init]) => (init!.headers as Record<string, string>)["X-Dash-Tela"]);
    expect(marcas).toEqual(marcas.map(() => "2"));
  });

  it("o arquivo da tela sai no mesmo instante, entre a sessão e as leituras", () => {
    servidor({});
    window.history.replaceState(null, "", "/obras/7/medicoes/12");
    const baixar = vi.fn(() => { expect(pedidos).toEqual(["/api/auth/eu"]); });
    adiantar(baixar);
    expect(baixar.mock.calls).toEqual([["medicao"]]);
    expect(pedidos).toHaveLength(7);
  });

  it("o endereço antigo e a tela fora da lista não adiantam leitura que ninguém vai usar", () => {
    servidor({});
    abrir("/contratos/7");                       // o App troca pelo endereco de hoje
    expect(pedidos).toEqual([]);
    for (const endereco of ["/siga?processo=7", "/admin", "/licitacoes/favoritas", "/conta", "/obras/7/medicoes/nova"]) {
      esquecerAdiantadas(); pedidos = [];
      abrir(endereco);
      expect(pedidos, endereco).toEqual(["/api/auth/eu"]);
    }
  });
});

describe("só onde a sessão já valeu", () => {
  it("navegador sem a marca, ou com ela mais velha que uma sessão, abre como antes: nada sai adiantado", () => {
    const horas = Number(/^SESSAO_HORAS = (\d+)/m.exec(readFileSync(join(process.cwd(), "..", "backend", "app", "auth.py"), "utf8"))![1]);
    const marcadaHa = (ms: number) => { const agora = Date.now(); vi.spyOn(Date, "now").mockReturnValueOnce(agora - ms); marcarSessao(); };
    servidor({});
    localStorage.clear();
    abrir("/obras/7");
    marcadaHa(horas * 3_600_000 + 1_000);
    abrir("/obras/7");
    expect(pedidos).toEqual([]);
    marcadaHa(horas * 3_600_000 - 60_000);
    abrir("/obras/7");
    expect(pedidos).toHaveLength(5);
  });

  it("quem entra marca o navegador; a marca não diz quem foi", async () => {
    localStorage.clear();
    servidor({ "/api/auth/eu": () => json(EU) });
    render(<App />);
    await screen.findByRole("navigation", { name: "Páginas" });
    await waitFor(() => expect(Object.keys(localStorage)).toContain("dashboard:sessao-valeu-em"));      // depois de a tela aparecer
    expect(JSON.stringify(localStorage)).not.toContain("exemplo");
  });

  it("sessão vencida: cai no Entrar com a resposta que já veio, sem a janela Sessão expirada, e a próxima abertura não adianta", async () => {
    const recusa = () => json({ detail: "Sessão inválida ou expirada" }, 401);
    servidor(Object.fromEntries(["/api/auth/eu", "cabecalho", "ficha", "medicoes"].map(c => [c.startsWith("/") ? c : `/api/contratos/7/${c}`, recusa])
      .concat([["/api/medicoes/andamento?contrato_id=7", recusa]])));
    const janela = vi.fn();
    const desfazer = ouvirSessaoExpirada(janela);
    abrir("/obras/7");
    render(<App />);
    expect(await screen.findByLabelText("Senha")).toBeTruthy();
    desfazer();
    expect(janela).not.toHaveBeenCalled();
    expect(vezes("/api/auth/eu")).toBe(1);
    pedidos = [];
    abrir("/obras/7");
    expect(pedidos).toEqual([]);
  });
});

describe("o pedaço que todas as telas dividem", () => {
  it("não leva os nomes dos arquivos delas: senão cada atualização o faria baixar de novo", () => {
    const src = join(process.cwd(), "src"), alcanca = new Set<string>(), fila = ["api.ts"];
    for (let f = fila.pop(); f; f = fila.pop()) {
      alcanca.add(f);
      const texto = readFileSync(join(src, f), "utf8");
      expect(texto, `${f}, que api.ts alcança, pede tela sob demanda`).not.toMatch(/=> import\("/);
      for (const [, tipo, alvo] of texto.matchAll(/^import (type )?[^"]*?from "\.\/([^"]+)"/gm)) {
        const arquivo = [`${alvo}.ts`, `${alvo}.tsx`].find(a => existsSync(join(src, a)));
        if (!tipo && arquivo && !alcanca.has(arquivo)) fila.push(arquivo);
      }
    }
    expect(alcanca).toContain("adiantar.ts");
  });
});

describe("cada resposta serve uma vez, por pouco tempo e só se veio boa", () => {
  const FICHA = "/api/contratos/7/ficha";

  it("a primeira leitura usa a que já vinha; a segunda pede de novo", async () => {
    let n = 0;
    servidor({ [FICHA]: () => json({ n: ++n }) });
    abrir("/obras/7");
    expect(await api(FICHA)).toEqual({ n: 1 });
    expect(await api(FICHA)).toEqual({ n: 2 });
  });

  it.each([["recusa", () => json({}, 403)], ["sessão vencida", () => json({}, 401)], ["erro", () => json({}, 500)], ["rede", () => Promise.reject(new TypeError("Failed to fetch"))]])(
    "a que não veio boa (%s) é jogada fora, e a tela recebe a resposta do pedido novo", async (_, ruim) => {
      let primeira = true;
      servidor({ [FICHA]: () => { if (!primeira) return json({ ok: 1 }); primeira = false; return ruim(); } });
      const janela = vi.fn();
      const desfazer = ouvirSessaoExpirada(janela);
      abrir("/obras/7");
      expect(await api(FICHA)).toEqual({ ok: 1 });
      desfazer();
      expect(janela).not.toHaveBeenCalled();
    });

  it("a recusa que se repete é a que a tela trata", async () => {
    servidor({ [FICHA]: () => json({ detail: "Obra não encontrada" }, 404) });
    abrir("/obras/7");
    await expect(api(FICHA)).rejects.toMatchObject({ status: 404, message: "Obra não encontrada" });
    expect(vezes(FICHA)).toBe(2);
  });

  it("passou do prazo depois de chegar: a tela pede de novo", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let n = 0;
    servidor({ [FICHA]: () => json({ n: ++n }) });
    abrir("/obras/7");
    for (let i = 0; i < 9 && !vi.getTimerCount(); i++) await Promise.resolve();      // a resposta chegou
    vi.advanceTimersByTime(VALE_MS - 1);
    expect(sobras()).toContain(FICHA);
    vi.advanceTimersByTime(1);
    expect(sobras()).not.toContain(FICHA);
    expect(await api(FICHA)).toEqual({ n: 2 });
  });

  it("a que a tela acaba não pedindo é lida até o fim: sem isso o navegador deixa o pedido aberto", async () => {
    const resposta = json({ n: 1 });
    servidor({ [FICHA]: () => resposta });
    abrir("/obras/7");
    await waitFor(() => expect(resposta.bodyUsed).toBe(true));
    expect(await api(FICHA)).toEqual({ n: 1 });        // e serve a' tela do mesmo jeito
    expect(vezes(FICHA)).toBe(1);
  });

  it("nunca aceita a resposta guardada pelo navegador: no Voltar e na aba que ele traz de volta, seria a de antes", () => {
    servidor({});
    abrir("/obras/7");
    const pedidas = vi.mocked(fetch).mock.calls;
    expect(pedidas).toHaveLength(5);
    for (const [caminho, init] of pedidas) expect(init?.cache, String(caminho)).toBe("no-store");
  });

  it("na página que o navegador traz de volta, nenhuma leitura sai antes do `load`: até ele, o Chrome responde com a cópia que guardou", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const visita = { type: "back_forward", loadEventEnd: 0 };
    vi.spyOn(performance, "getEntriesByType").mockImplementation(tipo => (tipo === "navigation" ? [visita] : []) as unknown as PerformanceEntryList);
    const pronto = vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    servidor({ [FICHA]: () => json({}), "/api/siga": () => json({}) });
    abrir("/obras/7");
    const daTela = api("/api/siga");                 // a que nao foi adiantada tambem espera
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pedidos).toEqual([]);
    window.dispatchEvent(new Event("load"));
    expect(pedidos).toEqual([]);                     // durante o `load` a regra ainda vale
    await vi.advanceTimersByTimeAsync(0);
    expect(pedidos).toHaveLength(6);
    await daTela;
    pronto.mockReturnValue("complete");              // com o `load` ja' disparado, nao ha' outro para esperar
    void api(FICHA); void api(FICHA);
    await vi.advanceTimersByTimeAsync(0);
    expect(vezes(FICHA)).toBe(2);
    visita.loadEventEnd = 90;
    void api("/api/sino");
    expect(vezes("/api/sino")).toBe(1);
    vi.restoreAllMocks();
  });

  it("gravação nunca usa a adiantada; pedido com cancelamento usa, e o cancelamento continua valendo", async () => {
    servidor({ [FICHA]: () => json({}) });
    abrir("/obras/7");
    await buscar(FICHA, { method: "POST" });
    expect(vezes(FICHA)).toBe(2);
    await buscar(FICHA, { signal: new AbortController().signal });
    expect(vezes(FICHA)).toBe(2);
    const corte = new AbortController();
    const presa = buscar("/api/auth/eu", { signal: corte.signal });      // adiantada que nao responde
    corte.abort();
    await expect(presa).rejects.toBeTruthy();
    expect(vezes("/api/auth/eu")).toBe(1);
  });

  it("o servidor que aceita o pedido e não responde: aos 15 s a abertura diz isso, em vez do girador para sempre", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    servidor({});
    abrir("/obras/7");
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("alert").textContent).toContain("O servidor não respondeu.");
    expect(screen.queryByLabelText("Senha")).toBeNull();
  });

  it("quem sai desmarca: a próxima pessoa no mesmo navegador abre sem nada adiantado", () => {
    servidor({});
    desmarcarSessao();
    abrir("/obras/7");
    expect(pedidos).toEqual([]);
  });
});

describe("a moldura espera a tela", () => {
  const DA_MOLDURA = ["/api/health", "/api/sino", "/api/correio/status", "/api/correio/respostas/ler"];

  it("sino, conta, respostas e a faixa da instalação saem juntos, depois dos dados da obra; a janela do dia, que abre por cima da tela, não espera", async () => {
    let chegar = () => {};
    const dados = new Promise<void>(ok => { chegar = ok; });
    servidor({ "/api/auth/eu": () => json(EU) }, () => dados.then(() => json({}, 500)));
    abrir("/obras/7");
    render(<App />);
    await screen.findByRole("navigation", { name: "Páginas" });
    await new Promise(ok => setTimeout(ok, 300));
    expect(pedidos.filter(p => DA_MOLDURA.includes(p))).toEqual([]);
    expect(vezes("/api/inicio/janela-do-dia")).toBe(1);
    chegar();
    await waitFor(() => expect(pedidos.filter(p => DA_MOLDURA.includes(p)).sort()).toEqual([...DA_MOLDURA].sort()));
  });

  it("nenhum deles conta no tempo da tela: com todos sem resposta, a tela que já leu consta como pronta", async () => {
    const mudo = () => new Promise<Response>(() => {});
    servidor({ "/api/auth/eu": () => json(EU), ...Object.fromEntries([...DA_MOLDURA, "/api/inicio/janela-do-dia"].map(c => [c, mudo])) }, async () => json({}, 500));
    abrir("/obras/7");
    render(<App />);
    await waitFor(() => expect(pedidos.filter(p => DA_MOLDURA.includes(p)).sort()).toEqual([...DA_MOLDURA].sort()));
    const pronta = vi.fn();
    depoisDaTela(pronta, null);
    await waitFor(() => expect(pronta).toHaveBeenCalled());
  });
});

describe("depois da primeira tela", () => {
  it("os arquivos das outras telas da pessoa vêm na folga, e não os do perfil que ela não tem", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const lista = document.createElement("script");
    Object.assign(lista, { type: "application/json", id: "arquivos-das-telas", textContent: JSON.stringify({ Admin: ["/assets/a.js"], MedicaoPagina: ["/assets/m.js"] }) });
    document.body.append(lista);
    const recebidos: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { recebidos.push(url); return url === "/api/auth/eu" ? json(EU) : json({}, url.startsWith("/assets/") ? 200 : 500); }));
    window.history.replaceState(null, "", "/obras");
    render(<App />);
    for (let i = 0; i < 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(recebidos.filter(u => u.startsWith("/assets/"))).toEqual(["/assets/m.js"]);
    lista.remove();
  });
});

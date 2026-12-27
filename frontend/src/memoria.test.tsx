import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api, apiForm, baixarArquivo, baixarArquivoForm, baixarArquivoJson, definirPessoaDaSessao, enviarMedida, setCsrf,
} from "./api";
import type { LinhaDaLista, ListaMedicoes } from "./listaMedicoes";
import MedicoesLista from "./MedicoesLista";
import { esquecer, lembrar } from "./memoria";
import { piscouEsqueleto } from "./memoriaTeste";
import { useLeituraDasRespostas } from "./respostasOrgao";
import { ir } from "./rota";
import { medirAbertura, type Medida, SILENCIO_MS, zerarPedidos } from "./velocidade";

// A memoria das listas (memoria.ts) com o api.ts de verdade: o fetch e' que e' simulado. Obras e valores inventados.

const FILA = "/api/medicoes/lista";
const responde = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status });
/** Um servidor com uma resposta por endereco; `segurar` devolve a resposta so' quando o teste solta. */
function servidor(rotas: Record<string, unknown | (() => Promise<Response>)>) {
  const f = vi.fn(async (caminho: string, _init?: RequestInit) => {
    const r = rotas[caminho];
    return typeof r === "function" ? (r as () => Promise<Response>)() : responde(r ?? { ok: true });
  });
  vi.stubGlobal("fetch", f);
  return f;
}
function segurar() {
  let soltar!: (r: Response) => void, cair!: (e: Error) => void;
  const p = new Promise<Response>((ok, falha) => { soltar = ok; cair = falha; });
  return { rota: () => p, soltar, cair };
}
const lembra = (caminho = FILA) => lembrar(caminho);

afterEach(() => { cleanup(); esquecer(); definirPessoaDaSessao(null); setCsrf(null); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a memória das listas: o que entra e quanto dura", () => {
  it("guarda só as telas de lista, cada recorte com a resposta dele; a obra e a medição não", async () => {
    servidor({ [FILA]: { v: 1 }, "/api/medicoes/mes?competencia=2026-10": { v: 10 }, "/api/medicoes/mes?competencia=2026-09": { v: 9 },
      "/api/a-receber?obra=7": { v: 7 } });
    const fora = ["/api/medicoes/7", "/api/contratos/7/medicoes", "/api/contratos/7/cabecalho", "/api/inicio", "/api/sino", "/api/siga/processos/3", "/api/siga?obra=7"];
    for (const c of [FILA, "/api/medicoes/mes?competencia=2026-10", "/api/medicoes/mes?competencia=2026-09", "/api/a-receber?obra=7", ...fora]) await api(c);
    expect([lembra(), lembra("/api/medicoes/mes?competencia=2026-10"), lembra("/api/medicoes/mes?competencia=2026-09"), lembra("/api/a-receber?obra=7")])
      .toEqual([{ v: 1 }, { v: 10 }, { v: 9 }, { v: 7 }]);
    expect(lembra("/api/a-receber")).toBeUndefined();
    for (const c of fora) expect(lembra(c), c).toBeUndefined();
  });

  it("vale 5 minutos", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    servidor({ [FILA]: { v: 1 } });
    await api(FILA);
    vi.setSystemTime(new Date("2026-12-26T12:04:59Z"));
    expect(lembra()).toEqual({ v: 1 });
    vi.setSystemTime(new Date("2026-12-26T12:05:00Z"));
    expect(lembra()).toBeUndefined();
  });

  it("morre com a aba: nada vai para o armazenamento do navegador, e a página recarregada começa sem memória", async () => {
    const guardar = vi.spyOn(Storage.prototype, "setItem");
    servidor({ [FILA]: { v: "valor-de-antes" } });
    await api(FILA);
    expect(lembra()).toEqual({ v: "valor-de-antes" });
    expect(guardar).not.toHaveBeenCalled();
    guardar.mockRestore();
    vi.resetModules();
    expect((await import("./memoria")).lembrar(FILA)).toBeUndefined();
  });

  it("a resposta igual devolve o mesmo objeto; a diferente, o novo", async () => {
    const rotas: Record<string, unknown> = { [FILA]: { v: 1 } };
    servidor(rotas);
    const a = await api(FILA);
    expect(await api(FILA)).toBe(a);
    rotas[FILA] = { v: 2 };
    expect(await api(FILA)).toEqual({ v: 2 });
    expect(lembra()).toEqual({ v: 2 });
  });

  it("a leitura que falha apaga a resposta daquele endereço, e só dela", async () => {
    const rotas: Record<string, unknown> = { [FILA]: { v: 1 }, "/api/contratos": { v: 5 } };
    servidor(rotas);
    await api(FILA); await api("/api/contratos");
    rotas[FILA] = async () => responde({}, 502);
    await api(FILA).catch(() => {});
    expect(lembra()).toBeUndefined();
    expect(lembra("/api/contratos")).toEqual({ v: 5 });
  });
});

describe("a memória das listas: o que apaga", () => {
  /** O XMLHttpRequest do envio com barra (#1078), que nao passa pelo fetch. */
  function xhr(aoEnviar: () => void) {
    vi.stubGlobal("XMLHttpRequest", class {
      status = 200; responseText = "{}"; upload = {}; withCredentials = false; onload = () => {};
      open() {} setRequestHeader() {} getAllResponseHeaders() { return ""; }
      send() { aoEnviar(); setTimeout(() => this.onload(), 0); }
    });
  }
  const GRAVACOES: [string, () => Promise<unknown>, unknown][] = [
    ["api", () => api("/api/medicoes/7/cancelar", { method: "POST" }), { ok: true }],
    ["api recusada pelo servidor", () => api("/api/medicoes/7/cancelar", { method: "POST" }), async () => responde({ detail: "não" }, 409)],
    ["api com a rede caída (o servidor pode ter gravado)", () => api("/api/medicoes/7/cancelar", { method: "DELETE" }), async () => { throw new TypeError("Failed to fetch"); }],
    ["apiForm", () => apiForm("/api/medicoes/7/cancelar", new FormData()), { ok: true }],
    ["baixarArquivoForm", () => baixarArquivoForm("/api/medicoes/7/cancelar", new FormData(), "x.pdf"), async () => responde({}, 409)],
    ["baixarArquivoJson", () => baixarArquivoJson("/api/medicoes/7/cancelar", "{}", "x.pdf"), async () => responde({}, 409)],
  ];
  it.each(GRAVACOES)("%s: antes de sair e depois de voltar", async (_nome, gravar, resposta) => {
    let aoSair: unknown = "não saiu";
    const f = servidor({ [FILA]: { v: 1 }, "/api/medicoes/7/cancelar": async () => {
      aoSair = lembra();
      await api(FILA);                     // lida com a gravacao no ar: pode ser o numero de antes dela
      expect(lembra()).toEqual({ v: 1 });
      return typeof resposta === "function" ? (resposta as () => Promise<Response>)() : responde(resposta);
    } });
    await api(FILA);
    await gravar().catch(() => {});
    expect(f.mock.calls.map(c => c[0])).toEqual([FILA, "/api/medicoes/7/cancelar", FILA]);
    expect(aoSair).toBeUndefined();
    expect(lembra()).toBeUndefined();
  });

  it("o envio de arquivo com a barra: antes de sair e depois de voltar", async () => {
    servidor({ [FILA]: { v: 1 } });
    await api(FILA);
    let aoSair: unknown = "não saiu", lida: Promise<unknown> = Promise.resolve();
    xhr(() => { aoSair = lembra(); lida = api(FILA); });
    await apiForm("/api/medicoes/7/notas", new FormData(), () => {});
    await lida;
    expect(aoSair).toBeUndefined();
    expect(lembra()).toBeUndefined();
  });

  it("a resposta pedida antes de uma gravação e chegada depois não entra", async () => {
    const lenta = segurar();
    servidor({ [FILA]: lenta.rota });
    const leitura = api(FILA);
    await api("/api/medicoes/7/cancelar", { method: "POST" });
    lenta.soltar(responde({ v: 1 }));
    expect(await leitura).toEqual({ v: 1 });
    expect(lembra()).toBeUndefined();
  });

  it("a resposta que a pessoa anterior pediu não entra na memória da seguinte", async () => {
    const lenta = segurar();
    servidor({ [FILA]: lenta.rota });
    definirPessoaDaSessao(3);
    const leitura = api(FILA);
    definirPessoaDaSessao(null);
    definirPessoaDaSessao(4);
    lenta.soltar(responde({ v: 1 }));
    await leitura;
    expect(lembra()).toBeUndefined();
  });

  it("a lista relida depois da gravação entra: voltar depois de um ato também é na hora", async () => {
    const rotas: Record<string, unknown> = { [FILA]: { v: 1 } };
    servidor(rotas);
    await api(FILA);
    rotas[FILA] = { v: 2 };
    await api("/api/medicoes/7/cancelar", { method: "POST" });
    await api(FILA);
    expect(lembra()).toEqual({ v: 2 });
  });

  it("o que a tela grava sozinha não apaga: a medida de velocidade, a janela do dia e a leitura das respostas sem novidade", async () => {
    setCsrf("ficha");
    servidor({ [FILA]: { v: 1 }, "/api/correio/respostas/ler": { novas: [] } });
    await api(FILA);
    enviarMedida("/api/velocidade", {});
    await api("/api/inicio/janela-do-dia", { method: "POST" });
    await api("/api/correio/respostas/ler", { method: "POST" });
    await baixarArquivo("/api/x", "x.csv").catch(() => {});       // baixar por GET nao grava nada
    expect(lembra()).toEqual({ v: 1 });
  });

  it("a leitura das respostas que trouxe novidade apaga, antes de avisar as telas", async () => {
    servidor({ [FILA]: { v: 1 }, "/api/correio/respostas/ler": { novas: [{ id: 1 }] } });
    await api(FILA);
    const Tela = () => { useLeituraDasRespostas(true); return null; };
    render(<Tela />);
    await waitFor(() => expect(lembra()).toBeUndefined());
  });

  it("401, sair e trocar de pessoa apagam; a primeira pessoa da aba não apaga o que ela mesma acabou de pedir", async () => {
    const rotas: Record<string, unknown> = { [FILA]: { v: 1 } };
    servidor(rotas);
    const leitura = api(FILA);
    definirPessoaDaSessao(3);              // o App diz quem entrou depois de a tela dela ja' ter pedido
    await leitura;
    expect(lembra()).toEqual({ v: 1 });
    definirPessoaDaSessao(3);
    expect(lembra()).toEqual({ v: 1 });
    definirPessoaDaSessao(4);
    expect(lembra()).toBeUndefined();
    await api(FILA);
    definirPessoaDaSessao(null);
    expect(lembra()).toBeUndefined();
    await api(FILA);
    rotas["/api/sino"] = async () => responde({ detail: "Sessão inválida ou expirada" }, 401);
    await api("/api/sino").catch(() => {});
    expect(lembra()).toBeUndefined();
  });
});

describe("a Fila com a memória", () => {
  const linha = (medicao_id: number, obra: string) => ({
    com_quem: "lotufo", contrato_id: medicao_id, obra, obra_numero: null, contratante: "SINFRA", medicao_id, medicao: "1ª medição",
    competencia: "2026-11", ultima_competencia: null, passo: { numero: 3, nome: "Espelhos", posicao: 3, total: 5 }, acao: null, parada: null,
    pedido_centavos: null, aprovado_centavos: null, siga: null, nota_enviada_em: null,
  }) as unknown as LinhaDaLista;
  const fila = (...obras: string[]) => ({
    hoje: "2026-12-02", em_trabalho: "2026-11", obras: [], limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 },
    numeros: { abertas: obras.length, com: { lotufo: obras.length, faturamento: 0, orgao: 0 }, concluidas: 0 },
    grupos: [{ com_quem: "lotufo", linhas: obras.map((o, i) => linha(i + 1, o)) }], concluidas: [],
  }) as unknown as ListaMedicoes;
  const usuario = { id: 1, nome: "Pessoa de Exemplo", perfil: "engenharia", email: "pessoa@exemplo.com.br" };
  let redesenhos = 0;
  const abrir = () => render(<Profiler id="fila" onRender={() => { redesenhos += 1; }}><MedicoesLista usuario={usuario} ir={ir} /></Profiler>);
  const tabela = () => screen.queryByRole("table", { name: "Medições em aberto" });
  const cartao = () => screen.getByRole("region", { name: "Fila de medições" });
  /** A Fila aberta uma vez, com a resposta na memoria, e fechada: a pessoa foi para a medicao. */
  async function jaVista() {
    const f = servidor({ [FILA]: fila("Ponte Alfa", "Hospital Beta") });
    abrir();
    await screen.findByText("Hospital Beta");
    const pedidos = f.mock.calls.map(c => c[0]);
    cleanup();
    return pedidos;
  }
  beforeEach(() => { redesenhos = 0; window.history.replaceState(null, "", "/medicoes"); });

  it("ao voltar, a lista aparece antes de a resposta chegar, e a conferência sai com os mesmos pedidos", async () => {
    const pedidos = await jaVista();
    const f = servidor({ [FILA]: segurar().rota });
    expect(piscouEsqueleto(abrir)).toBe(false);
    expect(tabela()?.textContent).toContain("Hospital Beta");
    expect(f.mock.calls.map(c => c[0])).toEqual(pedidos);
    expect(pedidos).toEqual([FILA]);
  });

  it("a resposta igual não redesenha a tela; a que mudou troca só o que mudou", async () => {
    await jaVista();
    const igual = segurar();
    servidor({ [FILA]: igual.rota });
    abrir();
    const antes = redesenhos;
    await act(async () => { igual.soltar(responde(fila("Ponte Alfa", "Hospital Beta"))); });
    expect(redesenhos).toBe(antes);
    cleanup();
    const nova = segurar();
    servidor({ [FILA]: nova.rota });
    abrir();
    expect(tabela()?.textContent).toContain("Hospital Beta");
    await act(async () => { nova.soltar(responde(fila("Ponte Alfa"))); });
    expect(tabela()?.textContent).toContain("Ponte Alfa");
    expect(tabela()?.textContent).not.toContain("Hospital Beta");
  });

  it("a conferência que passa de 0,3 s põe a lista no cinza de relendo, sem travar o clique, até a resposta chegar", async () => {
    await jaVista();
    const lenta = segurar();
    servidor({ [FILA]: lenta.rota });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    abrir();
    const antes = redesenhos;
    act(() => { vi.advanceTimersByTime(299); });
    expect(cartao().hasAttribute("data-estado")).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect([cartao().getAttribute("data-estado"), cartao().getAttribute("aria-busy")]).toEqual(["relendo", "true"]);
    expect(tabela()?.hasAttribute("data-estado")).toBe(false);       // na tabela, o "relendo" do kit tira o clique
    await act(async () => { lenta.soltar(responde(fila("Ponte Alfa", "Hospital Beta"))); });
    expect(cartao().hasAttribute("data-estado")).toBe(false);
    expect(redesenhos).toBe(antes);        // a cor muda sem redesenhar a tabela
    // no kit, a marca no bloco pinta a tabela e os numeros de dentro; so' a da propria tabela tira o clique
    const regras = readFileSync(join(process.cwd(), "src/kit.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").split("}");
    const doBloco = regras.filter(r => r.split("{")[0].split(/,(?![^(]*\))/).some(s => /^\s*\[data-estado~="relendo"\] /.test(s)));
    expect(doBloco).toHaveLength(1);
    expect(doBloco[0]).toContain('[data-estado~="relendo"] .k-tabela > :is(tbody, tfoot) > tr > *');
    expect(doBloco[0].split("{")[1].trim()).toBe("color: var(--ta-cinza-500);");
  });

  it("a conferência que falha aparece no lugar do número de antes; tentar de novo passa pelo esqueleto", async () => {
    await jaVista();
    const queda = segurar();
    const rotas: Record<string, unknown> = { [FILA]: queda.rota };
    servidor(rotas);
    abrir();
    expect(tabela()).not.toBeNull();
    await act(async () => { queda.cair(new TypeError("Failed to fetch")); });
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível ler as medições.");
    expect(screen.getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
    expect(tabela()).toBeNull();
    rotas[FILA] = fila("Ponte Alfa");
    act(() => { screen.getByRole("button", { name: "Tentar novamente" }).click(); });
    expect(tabela()?.textContent ?? "").not.toContain("Hospital Beta");
    expect(await screen.findByText("Ponte Alfa")).toBeTruthy();
  });

  it("depois de uma gravação, a volta espera o servidor: a linha de antes não aparece em instante nenhum", async () => {
    await jaVista();
    const nova = segurar();
    servidor({ [FILA]: nova.rota });
    await api("/api/medicoes/2/cancelar", { method: "POST" });
    abrir();
    expect(document.body.textContent).not.toContain("Hospital Beta");
    await act(async () => { nova.soltar(responde(fila("Ponte Alfa"))); });
    expect(tabela()?.textContent).toContain("Ponte Alfa");
    expect(document.body.textContent).not.toContain("Hospital Beta");
  });

  it("o registro de velocidade (#1044) conta a volta até a lista aparecer, e à parte até o servidor responder", async () => {
    const medir = async () => {
      const lenta = segurar(), enviar = vi.fn<(m: Medida) => void>();
      servidor({ [FILA]: lenta.rota });
      abrir();
      medirAbertura("medicoes/fila", "navegacao", enviar);
      act(() => { vi.advanceTimersByTime(400); });
      await act(async () => { lenta.soltar(responde(fila("Ponte Alfa", "Hospital Beta"))); await vi.advanceTimersByTimeAsync(SILENCIO_MS + 50); });
      cleanup();
      expect(enviar).toHaveBeenCalledTimes(1);
      return enviar.mock.calls[0][0];
    };
    zerarPedidos();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame"] });
    const primeira = await medir();
    expect(primeira.abrir_ms).toBeGreaterThanOrEqual(400);
    const volta = await medir();
    expect(volta.abrir_ms).toBeLessThan(50);
    expect(volta.dados_ms).toBeGreaterThanOrEqual(400);
    // sem a resposta de antes, a volta e' uma abertura como outra qualquer
    esquecer();
    expect((await medir()).abrir_ms).toBeGreaterThanOrEqual(400);
  });
});

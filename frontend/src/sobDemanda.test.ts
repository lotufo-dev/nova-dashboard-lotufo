/// <reference types="node" />
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { esquecerTudo, guardarRascunho, useRascunho } from "./rascunho";
import { baixarPedaco, baixarTela, carregarComRecarga, guardarNaFolga, MARCA_RECARREGOU, PEDACOS, telasDe, TelaSemConexao, telaSobDemanda, versaoNoAr } from "./sobDemanda";
import { esquecerUso } from "./usoDaTela";
import { FOLGA_MS, pedidoAcabou, pedidoComecou, TETO_DA_MOLDURA_MS, zerarPedidos } from "./velocidade";

const noAr = () => Promise.resolve("outra" as const);

describe("tela sob demanda depois de um deploy (#1008)", () => {
  beforeEach(() => sessionStorage.clear());

  it("carrega e limpa a marca de recarga", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const recarregar = vi.fn();
    await expect(carregarComRecarga(() => Promise.resolve({ default: "Tela" }), recarregar)).resolves.toEqual({ default: "Tela" });
    expect(recarregar).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBeNull();
  });

  it("o arquivo da versao antiga sumiu: recarrega a pagina uma vez", async () => {
    const recarregar = vi.fn();
    const pendente = carregarComRecarga(() => Promise.reject(new Error("404")), recarregar, noAr);
    await vi.waitFor(() => expect(recarregar).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBe("1");
    let resolveu = false;
    void pendente.then(() => { resolveu = true; });
    await Promise.resolve();
    expect(resolveu).toBe(false);
  });

  it("falhou de novo depois de recarregar: o erro segue, sem laco", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const recarregar = vi.fn();
    await expect(carregarComRecarga(() => Promise.reject(new Error("fora do ar")), recarregar, noAr)).rejects.toThrow("fora do ar");
    expect(recarregar).not.toHaveBeenCalled();
  });
});

describe("tela sob demanda com o servidor fora", () => {
  it("não recarrega, que trocaria a dashboard pela página de erro do navegador: a falha é de conexão", async () => {
    sessionStorage.clear();
    const recarregar = vi.fn();
    await expect(carregarComRecarga(() => Promise.reject(new Error("rede")), recarregar, () => Promise.resolve(null))).rejects.toBeInstanceOf(TelaSemConexao);
    expect(recarregar).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBeNull();      // a recarga da versao nova continua livre
  });
});

describe("a aba aberta durante uma atualização, com a tela antiga guardada pelo navegador", () => {
  beforeEach(() => { sessionStorage.clear(); esquecerUso(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.head.innerHTML = ""; esquecerUso(); });
  const abrir = async (versao: "mesma" | "outra" | null, antes = () => {}) => {
    const recarregar = vi.fn();
    let responder = (_v: typeof versao) => {};
    await expect(carregarComRecarga(() => Promise.resolve("a tela"), recarregar, () => new Promise(ok => { responder = ok; }))).resolves.toBe("a tela");
    await new Promise(ok => setTimeout(ok, FOLGA_MS * 2));      // a conferencia sai depois das leituras da tela
    antes();
    responder(versao);
    await new Promise(ok => setTimeout(ok));
    return recarregar;
  };

  it("a primeira abertura da tela recarrega a página quando o servidor já entrega outra versão", async () => {
    expect(await abrir("outra")).toHaveBeenCalledTimes(1);
    expect(await abrir("mesma")).not.toHaveBeenCalled();
    expect(await abrir(null)).not.toHaveBeenCalled();        // sem resposta: fica com a tela que tem
  });

  it("não recarrega por baixo de quem já mexeu nela nem com algo por salvar", async () => {
    expect(await abrir("outra", () => window.dispatchEvent(new Event("pointerdown")))).not.toHaveBeenCalled();
    esquecerUso();
    const Sujo = () => { useRascunho(true); return null; };
    expect(await abrir("outra", () => { render(createElement(Sujo)); })).not.toHaveBeenCalled();
    cleanup();
    // o e-mail escrito numa medicao fica guardado na memoria da pagina: recarregar por baixo o apagaria sem ninguem ver
    expect(await abrir("outra", () => guardarRascunho("nota:10", "o recado"))).not.toHaveBeenCalled();
    esquecerTudo();
  });

  it("só confere quando algum arquivo da tela saiu do que o navegador guardou: a conferência tira a vez de uma leitura da tela", async () => {
    const conferiu = async (...arquivos: [nome: string, transferSize: number, startTime?: number][]) => {
      vi.spyOn(performance, "getEntriesByType").mockReturnValue(arquivos.map(([nome, transferSize, startTime = performance.now() + 1_000]) =>
        ({ name: `http://localhost${nome}`, transferSize, startTime }) as unknown as PerformanceEntry));
      const versao = vi.fn(async () => "mesma" as const);
      await carregarComRecarga(() => Promise.resolve("a tela"), vi.fn(), versao);
      await new Promise(ok => setTimeout(ok, FOLGA_MS * 2));
      return versao.mock.calls.length === 1;
    };
    expect(await conferiu(["/assets/MedicaoPagina-Um.js", 9_000], ["/assets/comum-Um.js", 300])).toBe(false);      // o de antes daria 404
    expect(await conferiu(["/assets/MedicaoPagina-Um.js", 9_000], ["/assets/comum-Um.js", 0])).toBe(true);
    expect(await conferiu()).toBe(true);                                                          // sem saber de onde veio, confere
    expect(await conferiu(["/assets/index-Um.js", 9_000, 0], ["/api/avisos", 500])).toBe(true);   // nem o de antes do clique nem a leitura contam
  });

  it("a conferência espera as leituras da tela: junto delas, uma ficaria para a rodada seguinte na rede fraca", async () => {
    zerarPedidos();
    const versao = vi.fn(async () => "mesma" as const);
    await carregarComRecarga(() => Promise.resolve("a tela"), vi.fn(), versao);
    pedidoComecou();
    await new Promise(ok => setTimeout(ok, FOLGA_MS * 3));
    expect(versao).not.toHaveBeenCalled();
    pedidoAcabou();
    await vi.waitFor(() => expect(versao).toHaveBeenCalledTimes(1));
  });

  it("a versão no ar sai da página inicial: o arquivo da entrada leva o hash da versão no nome", async () => {
    const pagina = (n: string) => new Response(`<script type="module" crossorigin src="/assets/index-${n}.js"></script>`);
    document.head.innerHTML = '<script type="module" src="/assets/index-Um.js"></script>';
    for (const [resposta, versao] of [[pagina("Um"), "mesma"], [pagina("Dois"), "outra"], [new Response("", { status: 502 }), null]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => resposta));
      expect(await versaoNoAr()).toBe(versao);
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await versaoNoAr()).toBeNull();
    expect(vi.mocked(fetch).mock.calls[0]).toEqual(["/", expect.objectContaining({ signal: expect.any(AbortSignal) })]);     // nem espera para sempre
    document.head.innerHTML = '<script type="module" src="/src/main.tsx"></script>';        // no desenvolvimento nao ha' versao
    vi.stubGlobal("fetch", vi.fn(async () => pagina("Dois")));
    expect(await versaoNoAr()).toBe("mesma");
  });
});

describe("a tela que já está na mão", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(cleanup);
  const pedaco = () => Promise.resolve({ default: () => "a tela" });
  const abrir = (carregar: typeof pedaco) => {
    let esperas = 0;
    const Espera = () => { esperas += 1; return "espera"; };
    const { container } = render(createElement(Suspense, { fallback: createElement(Espera) }, createElement(telaSobDemanda(carregar))));
    return { container, esperas: () => esperas };
  };

  it("abre no mesmo quadro, sem passar pela espera, e conta como recarga que deu certo", async () => {
    sessionStorage.setItem(MARCA_RECARREGOU, "1");
    const carregar = vi.fn(pedaco);
    await baixarPedaco(carregar);
    expect(sessionStorage.getItem(MARCA_RECARREGOU)).toBeNull();
    const { container, esperas } = abrir(carregar);
    expect(container.textContent).toBe("a tela");
    expect(esperas()).toBe(0);
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("antes de abrir, baixa o arquivo da tela do endereço; a que já vem na entrada não tem arquivo", () => {
    const pedidos = (Object.keys(PEDACOS) as (keyof typeof PEDACOS)[]).map(t => vi.spyOn(PEDACOS, t).mockResolvedValue({} as never));
    for (const tela of ["inicio", "raiz", "medicoes", "obras"] as const) baixarTela(tela);
    expect(pedidos.flatMap(p => p.mock.calls)).toHaveLength(0);
    baixarTela("medicao");
    expect(PEDACOS.medicao).toHaveBeenCalledTimes(1);
    baixarTela("licitacoes-todas");                  // as quatro abas moram no mesmo arquivo
    expect(PEDACOS.licitacoes).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("sem ela na mão (a que foi pedida antes e não chegou), espera e baixa", async () => {
    const carregar = vi.fn(pedaco).mockRejectedValueOnce(new Error("rede"));
    await baixarPedaco(carregar).catch(() => {});
    expect(abrir(carregar).container.textContent).toBe("espera");
    expect(await screen.findByText("a tela")).toBeTruthy();
  });
});

describe("os arquivos das outras telas vêm na folga", () => {
  const perfil = (nome: string, ...permissoes: string[]) => telasDe({ perfil: nome, permissoes });
  const passar = (ms = FOLGA_MS) => vi.advanceTimersByTimeAsync(ms);
  // cada arquivo chega quando o teste mandar
  let baixando: { arquivo: string; chegar: (status?: number) => void; cair: () => void }[] = [];
  const pedidos = () => baixando.map(b => b.arquivo);
  let cancelar = () => {};
  beforeEach(() => {
    zerarPedidos(); baixando = []; vi.useFakeTimers();
    document.body.innerHTML = `<script type="application/json" id="arquivos-das-telas">${JSON.stringify({ MedicaoPagina: ["/m.js", "/comum.js"], ObraPagina: ["/o.js", "/comum.js"] })}</script>`;
    vi.stubGlobal("fetch", vi.fn((arquivo: string) => new Promise((ok, nao) => {
      baixando.push({ arquivo, chegar: (status = 200) => ok(new Response("x", { status })), cair: () => nao(new TypeError("Failed to fetch")) });
    })));
  });
  afterEach(() => { cancelar(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

  it("os das telas da pessoa, começando pela medição e pela obra; o que o perfil não abre não baixa", () => {
    const diretoria = perfil("diretoria", "ver_paineis", "ver_siga"), engenharia = perfil("engenharia", "editar_cadastros", "ver_siga");
    const admin = perfil("admin", "ver_siga", "ver_licitacoes");
    expect(diretoria.slice(0, 2)).toEqual(["MedicaoPagina", "ObraPagina"]);
    expect(diretoria).not.toContain("MedicaoNova");
    expect(engenharia).toContain("MedicaoNova");
    for (const tela of ["Admin", "Licitacoes"]) expect([...diretoria, ...engenharia]).not.toContain(tela);
    expect(perfil("engenharia")).not.toContain("SigaPagina");
    for (const tela of admin) expect(existsSync(join(process.cwd(), "src", `${tela}.tsx`)), tela).toBe(true);
  });

  it("um por vez, 2 s depois de entrar e só com a tela aberta pronta", async () => {
    pedidoComecou();
    cancelar = guardarNaFolga(["MedicaoPagina", "ObraPagina"]);
    await passar(TETO_DA_MOLDURA_MS * 2);
    expect(pedidos()).toEqual([]);                   // a tela aberta ainda le: espera quanto for
    pedidoAcabou();
    await passar();
    expect(pedidos()).toEqual(["/m.js"]);
    expect(fetch).toHaveBeenCalledWith("/m.js", { priority: "low" });
    await passar(5_000);
    expect(pedidos()).toEqual(["/m.js"]);            // o segundo espera o primeiro chegar
    pedidoComecou();                                 // a pessoa clicou: a tela nova passa na frente
    baixando[0].chegar();
    await passar(5_000);
    expect(pedidos()).toEqual(["/m.js"]);
    pedidoAcabou();
    for (const i of [1, 2]) { await passar(); baixando[i].chegar(); }
    await passar();
    expect(pedidos()).toEqual(["/m.js", "/comum.js", "/o.js"]);      // o que duas telas dividem baixa uma vez
  });

  it("não antes dos 2 s", async () => {
    cancelar = guardarNaFolga(["ObraPagina"]);
    await passar(1_999);
    expect(pedidos()).toEqual([]);
    await passar(1 + FOLGA_MS);
    expect(pedidos()).toEqual(["/o.js"]);
  });

  it.each(["404", "rede"])("para no primeiro que falhar (%s), e quando a pessoa sai", async motivo => {
    cancelar = guardarNaFolga(["ObraPagina"]);
    await passar(2_000 + FOLGA_MS);
    if (motivo === "404") baixando[0].chegar(404); else baixando[0].cair();
    await passar(10_000);
    guardarNaFolga(["MedicaoPagina"])();
    await passar(10_000);
    expect(pedidos()).toEqual(["/o.js"]);
  });

  it("o navegador que baixou de novo o arquivo que já tinha visto não guarda nada (o aparelho sem o certificado): as outras telas não vêm à toa", async () => {
    const visita = async (transferSize: number) => {
      vi.resetModules();                             // cada visita e' uma pagina nova
      const { guardarNaFolga: guardar } = await import("./sobDemanda");
      vi.spyOn(performance, "getEntriesByName").mockReturnValue([{ transferSize } as unknown as PerformanceEntry]);
      baixando = [];
      cancelar = guardar(["ObraPagina"]);
      await passar(10_000);
      cancelar();
      return pedidos();
    };
    localStorage.clear();
    document.head.innerHTML = '<script type="module" src="/assets/index-Um.js"></script>';
    expect(await visita(9_000)).toEqual(["/o.js"]);              // a primeira visita: ainda nao se sabe
    expect(await visita(0)).toEqual(["/o.js"]);                  // saiu do que ele guardou
    expect(await visita(9_000)).toEqual([]);                     // o mesmo arquivo, baixado outra vez
    document.head.innerHTML = '<script type="module" src="/assets/index-Dois.js"></script>';
    expect(await visita(9_000)).toEqual(["/o.js"]);              // a versao nova baixa uma vez em qualquer navegador
    document.head.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks();
  });

  it("com a economia de dados ligada, ou sem a lista na página (no desenvolvimento), não baixa nada", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    guardarNaFolga(["ObraPagina"]);
    vi.stubGlobal("navigator", {});
    document.body.innerHTML = "";
    guardarNaFolga(["ObraPagina"]);
    await passar(10_000);
    expect(pedidos()).toEqual([]);
  });
});

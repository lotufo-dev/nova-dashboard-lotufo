import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro, EVENTO_SESSAO_VOLTOU } from "./api";
import { EVENTO_LEITURA_FEITA, EVENTO_RESPOSTAS_LIDAS, mostradaNaTela } from "./respostasOrgao";
import Sino, { quandoFoi, rotaDoDestino, type ItemSino } from "./Sino";
import { FOLGA_MS, pedidoComecou, zerarPedidos } from "./velocidade";

// O sino do topo (moldura do kit, 03/12/2026): o servidor manda os itens ja' na ordem e no recorte do perfil (GET
// /api/sino); a peca conta, pinta a bolinha, abre o painel e marca a resposta como vista. Obras ficticias.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const AGORA = new Date();
const FALHA: ItemSino = { id: "envio-3", tipo: "falha", nivel: 1, titulo: "Envio da nota retido", objeto: "Obra Exemplo · 15ª Medição",
  quando: AGORA.toISOString(), destino: { tipo: "medicao", contrato_id: 7, medicao_id: 70, passo: "envio" } };
const RESPOSTA: ItemSino = { id: "resposta-71", tipo: "resposta", nivel: 3, titulo: "Resposta do órgão", objeto: "Obra Beta · 9ª Medição",
  quando: AGORA.toISOString(), destino: { tipo: "medicao", contrato_id: 8, medicao_id: 71, passo: "analise" }, medicao_id: 71, ate: 40 };

function servidor(itens: ItemSino[] | Error) {
  api.mockImplementation((url: string) => {
    if (url === "/api/sino") return itens instanceof Error ? Promise.reject(itens) : Promise.resolve({ itens });
    return Promise.resolve({});
  });
}

function montar() {
  const ir = vi.fn();
  render(<Sino ir={ir} />);
  return ir;
}
const painel = () => document.getElementById("painel-sino") as HTMLElement;

describe("Sino", () => {
  afterEach(() => { cleanup(); api.mockReset(); localStorage.clear(); });

  it("pulsa enquanto ha' item que a pessoa nao viu no painel; abrir apaga o pulso ate' chegar item novo (#957)", async () => {
    servidor([FALHA]);
    montar();
    const botao = await screen.findByRole("button", { name: "Notificações, 1 item" });
    expect(screen.queryByTestId("sino-pulso")).not.toBeNull();
    fireEvent.click(botao);
    await waitFor(() => expect(screen.queryByTestId("sino-pulso")).toBeNull());
    cleanup();
    // de volta: o mesmo item ja' foi visto; um item novo acende o pulso de novo
    servidor([FALHA]);
    montar();
    await screen.findByRole("button", { name: "Notificações, 1 item" });
    expect(screen.queryByTestId("sino-pulso")).toBeNull();
    cleanup();
    servidor([FALHA, RESPOSTA]);
    montar();
    await screen.findByRole("button", { name: "Notificações, 2 itens" });
    expect(screen.queryByTestId("sino-pulso")).not.toBeNull();
  });

  it("sem item, sem pulso", async () => {
    servidor([]);
    montar();
    await screen.findByRole("button", { name: "Sem notificações" });
    expect(screen.queryByTestId("sino-pulso")).toBeNull();
  });

  it("conta os itens na bolinha, vermelha quando ha' falha", async () => {
    servidor([FALHA, RESPOSTA]);
    montar();
    const botao = await screen.findByRole("button", { name: "Notificações, 2 itens" });
    const numero = botao.querySelector(".k-sino__numero")!;
    expect(numero.textContent).toBe("2");
    expect(numero.classList.contains("k-sino__numero--ruim")).toBe(true);
    expect(numero.hasAttribute("hidden")).toBe(false);
  });

  it("so' respostas: bolinha azul; acima de 9, \"9+\"", async () => {
    servidor(Array.from({ length: 12 }, (_, i) => ({ ...RESPOSTA, id: `r${i}`, medicao_id: 100 + i })));
    montar();
    const botao = await screen.findByRole("button", { name: "Notificações, 12 itens" });
    expect(botao.querySelector(".k-sino__numero")!.textContent).toBe("9+");
    expect(botao.querySelector(".k-sino__numero")!.classList.contains("k-sino__numero--info")).toBe(true);
  });

  it("sem item: sem bolinha, e o painel diz que nao ha' nada", async () => {
    servidor([]);
    montar();
    const botao = await screen.findByRole("button", { name: "Sem notificações" });
    expect(botao.querySelector(".k-sino__numero")!.hasAttribute("hidden")).toBe(true);
    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    expect(within(painel()).getByText("Nenhuma notificação agora.")).toBeTruthy();
  });

  it("antes da primeira leitura o botao nao afirma nada; quem o abre nao espera a tela terminar", async () => {
    vi.useFakeTimers();
    try {
      servidor([FALHA]);
      pedidoComecou();                          // a tela ainda le os dados dela
      montar();
      vi.advanceTimersByTime(FOLGA_MS * 3);
      expect(api).not.toHaveBeenCalled();
      const botao = screen.getByRole("button", { name: "Notificações" });
      expect(botao.querySelector(".k-sino__numero")!.hasAttribute("hidden")).toBe(true);
      fireEvent.click(botao);
      await act(async () => {});
      expect(within(painel()).getByText("Envio da nota retido")).toBeTruthy();
      expect(api).toHaveBeenCalledTimes(1);
    } finally { zerarPedidos(); vi.useRealTimers(); }
  });

  it("falha na leitura: o botao nao afirma contagem, o painel diz e tenta de novo", async () => {
    servidor(new Error("rede"));
    montar();
    const botao = await screen.findByRole("button", { name: "Notificações, não foi possível ler" });
    expect(botao.querySelector(".k-sino__numero")!.hasAttribute("hidden")).toBe(true);
    fireEvent.click(botao);
    expect(within(painel()).getByRole("alert").textContent).toContain("Não foi possível carregar as notificações agora.");
    servidor([FALHA]);
    const tentar = within(painel()).getByRole("button", { name: "Tentar novamente" });
    fireEvent.click(tentar);
    expect(tentar.getAttribute("aria-busy")).toBe("true");       // o clique responde antes do servidor
    expect(await screen.findByRole("button", { name: "Notificações, 1 item" })).toBeTruthy();
  });

  it("cada item leva para onde se resolve: o envio retido abre o passo 5 da medicao", async () => {
    servidor([FALHA, RESPOSTA]);
    const ir = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações, 2 itens" }));
    const links = within(painel()).getAllByRole("link");
    expect(links.map(l => l.getAttribute("href"))).toEqual(["/obras/7/medicoes/70#passo-5", "/obras/8/medicoes/71#respostas"]);
    expect(links[0].textContent).toContain("Envio da nota retido");
    expect(links[0].textContent).toContain("agora");
    fireEvent.click(links[0], { button: 0 });
    expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 7, id: 70 }, { secao: "passo-5" });
    expect(painel().hasAttribute("hidden")).toBe(true);
    // a falha nao se marca como vista
    expect(api.mock.calls.map(c => c[0])).not.toContain("/api/correio/respostas/vistas/70");
  });

  it("so' a resposta do orgao tem o X: dispensar a marca como vista e ela nao volta na leitura seguinte", async () => {
    servidor([FALHA, RESPOSTA]);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações, 2 itens" }));
    const dispensar = within(painel()).getAllByRole("button", { name: /^Dispensar/ });
    expect(dispensar).toHaveLength(1);
    expect(dispensar[0].getAttribute("aria-label")).toBe("Dispensar: Resposta do órgão, Obra Beta · 9ª Medição");
    fireEvent.click(dispensar[0]);
    expect(api).toHaveBeenCalledWith("/api/correio/respostas/vistas/71", { method: "POST", body: JSON.stringify({ ate: 40 }) });
    expect(within(painel()).getAllByRole("link")).toHaveLength(1);
    // a leitura que chega depois (o servidor ainda nao registrou) nao traz a resposta de volta
    window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA));
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/sino")).toHaveLength(2));
    expect(screen.getByRole("button", { name: "Notificações, 1 item", hidden: true })).toBeTruthy();
  });

  it("o clique no aviso da resposta não o dá por visto: ele só sai quando a resposta aparece na página", async () => {
    servidor([{ ...RESPOSTA, id: "resposta:71:940", ate: 940 }]);
    const ir = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações, 1 item" }));
    fireEvent.click(within(painel()).getByRole("link"), { button: 0 });
    expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 8, id: 71 }, { secao: "respostas" });
    expect(screen.getByRole("button", { name: "Notificações, 1 item" })).toBeTruthy();
    expect(api.mock.calls.filter(c => String(c[0]).includes("/vistas/"))).toHaveLength(0);
    act(() => mostradaNaTela([939]));          // outra resposta: esta continua por ver
    expect(api.mock.calls.filter(c => String(c[0]).includes("/vistas/"))).toHaveLength(0);
    act(() => mostradaNaTela([940, 939]));
    expect(await screen.findByRole("button", { name: "Sem notificações" })).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/correio/respostas/vistas/71", { method: "POST", body: JSON.stringify({ ate: 940 }) });
  });

  it("a resposta que o servidor leu manda a página aberta se reler: quando o sino sabe dela, e no clique", async () => {
    const reler = vi.fn();
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
    try {
      servidor([{ ...RESPOSTA, id: "resposta:74:960", medicao_id: 74, ate: 960 }]);
      montar();
      await screen.findByRole("button", { name: "Notificações, 1 item" });
      expect(reler).not.toHaveBeenCalled();                  // a página acabou de ler as dela
      servidor([{ ...RESPOSTA, id: "resposta:74:961", medicao_id: 74, ate: 961 }]);
      act(() => { window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA)); });
      await waitFor(() => expect(reler).toHaveBeenCalledTimes(1));
      act(() => { window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA)); });
      await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/sino")).toHaveLength(3));
      await act(async () => {});
      expect(reler).toHaveBeenCalledTimes(1);                // a mesma não relê de novo
      fireEvent.click(screen.getByRole("button", { name: "Notificações, 1 item" }));
      fireEvent.click(within(painel()).getByRole("link"), { button: 0 });
      expect(reler).toHaveBeenCalledTimes(2);
    } finally { window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, reler); }
  });

  it("o aviso com duas mensagens só sai quando as duas apareceram na página", async () => {
    servidor([{ ...RESPOSTA, id: "resposta:73:952", medicao_id: 73, ate: 952, ids: [951, 952] }]);
    montar();
    await screen.findByRole("button", { name: "Notificações, 1 item" });
    act(() => mostradaNaTela([952]));
    expect(screen.getByRole("button", { name: "Notificações, 1 item" })).toBeTruthy();
    act(() => mostradaNaTela([951]));
    expect(await screen.findByRole("button", { name: "Sem notificações" })).toBeTruthy();
  });

  it("dois cliques no X dispensam só o aviso clicado, e não o que subiu para o lugar dele", async () => {
    const outra = { ...RESPOSTA, id: "resposta:72:50", medicao_id: 72, objeto: "Obra Gama · 2ª Medição", ate: 50 };
    servidor([RESPOSTA, outra]);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações, 2 itens" }));
    const x = () => within(painel()).getAllByRole("button", { name: /^Dispensar/ })[0];
    fireEvent.click(x());
    fireEvent.click(x());
    expect(within(painel()).getAllByRole("link").map(l => l.textContent)).toEqual([expect.stringContaining("Obra Gama")]);
    expect(api.mock.calls.map(c => c[0]).filter(u => String(u).includes("/vistas/"))).toEqual(["/api/correio/respostas/vistas/71"]);
  });

  it("e-mail devolvido e resposta da mesma medicao: dispensar um deixa o outro", async () => {
    const devolvido = { ...RESPOSTA, id: "devolucao:71:41", titulo: "E-mail não entregue: confira o endereço", ate: 41, grupo: "devolucao" as const };
    servidor([devolvido, { ...RESPOSTA, grupo: "resposta" }]);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações, 2 itens" }));
    fireEvent.click(within(painel()).getByRole("button", { name: /^Dispensar: E-mail não entregue/ }));
    expect(api).toHaveBeenCalledWith("/api/correio/respostas/vistas/71", { method: "POST", body: JSON.stringify({ ate: 41, grupo: "devolucao" }) });
    window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA));
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/sino")).toHaveLength(2));
    await waitFor(() => expect(within(painel()).getAllByRole("link").map(l => l.textContent)).toEqual([expect.stringContaining(RESPOSTA.titulo)]));
  });

  it("a sessao volta (a janela Sessao expirada fechou): o sino que falhou no 401 le de novo na hora", async () => {
    servidor(new ApiErro(401, "Sessão expirada: entre novamente para continuar."));
    montar();
    await screen.findByRole("button", { name: "Notificações, não foi possível ler" });
    servidor([FALHA]);
    window.dispatchEvent(new Event(EVENTO_SESSAO_VOLTOU));
    expect(await screen.findByRole("button", { name: "Notificações, 1 item" })).toBeTruthy();
  });

  it("duas leituras no ar: vale a ultima pedida, ainda que a primeira responda depois", async () => {
    let soltarPrimeira!: (r: { itens: ItemSino[] }) => void;
    api.mockImplementationOnce(() => new Promise(ok => { soltarPrimeira = ok; }));       // a leitura ao entrar, lenta
    api.mockImplementation(() => Promise.resolve({ itens: [FALHA, RESPOSTA] }));         // a do fim da leitura das respostas
    montar();
    window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA));
    await screen.findByRole("button", { name: "Notificações, 2 itens" });
    await act(async () => { soltarPrimeira({ itens: [] }); });                           // o retrato velho chega por ultimo
    expect(screen.getByRole("button", { name: "Notificações, 2 itens" })).toBeTruthy();
  });

  it("Esc fecha o painel e devolve o foco ao sino", async () => {
    servidor([FALHA]);
    montar();
    const botao = await screen.findByRole("button", { name: "Notificações, 1 item" });
    fireEvent.click(botao);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(painel().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(botao);
  });
});

describe("quando e destino do sino", () => {
  const agora = new Date("2026-12-03T10:00:00-04:00");
  it("escreve o tempo do jeito do prototipo", () => {
    expect(quandoFoi("2026-12-03T09:20:00-04:00", agora)).toBe("há 40 min");
    expect(quandoFoi("2026-12-03T07:00:00-04:00", agora)).toBe("hoje às 07:00");
    expect(quandoFoi("2026-12-02T16:40:00-04:00", agora)).toBe("ontem às 16:40");
    expect(quandoFoi("2026-11-28T09:10:00-04:00", agora)).toBe("28/11 às 09:10");
    expect(quandoFoi("lixo", agora)).toBe("");
  });

  it("a hora do sino é a de Cuiabá, com o computador em outro fuso", () => {
    const tz = process.env.TZ;
    try {
      process.env.TZ = "America/Sao_Paulo";
      // 31/12 as 23:29 em Cuiaba, lido 00:55 de 01/01
      const agora = new Date("2027-01-01T04:55:00Z");
      expect(quandoFoi("2027-01-01T03:29:00+00:00", agora)).toBe("ontem às 23:29");
      expect(quandoFoi("2026-12-15T14:10:00+00:00", agora)).toBe("15/12/2026 às 10:10");
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  });

  it("leva cada destino a' rota da tela", () => {
    expect(rotaDoDestino({ tipo: "medicao", contrato_id: 7, medicao_id: 70, passo: "analise" }))
      .toEqual({ para: { tela: "medicao", obra: 7, id: 70 }, secao: "respostas" });
    expect(rotaDoDestino({ tipo: "medicao", contrato_id: 7, medicao_id: 70, passo: "espelhos" }).secao).toBe("passo-3");
    expect(rotaDoDestino({ tipo: "prazos", contrato_id: 7 })).toEqual({ para: { tela: "obra", id: 7, aba: "prazos" } });
    expect(rotaDoDestino({ tipo: "conta" })).toEqual({ para: { tela: "conta" } });
    expect(rotaDoDestino({ tipo: "admin", aba: "saude" })).toEqual({ para: { tela: "admin" } });
    // o item do Monitoramento leva ao cartao do servico (a ancora); o das outras abas, a' aba
    expect(rotaDoDestino({ tipo: "admin", aba: "monitoramento", secao: "copia-email" }))
      .toEqual({ para: { tela: "admin" }, secao: "copia-email" });
    expect(rotaDoDestino({ tipo: "admin", aba: "conferencia" })).toEqual({ para: { tela: "admin", aba: "conferencia" } });
  });
});

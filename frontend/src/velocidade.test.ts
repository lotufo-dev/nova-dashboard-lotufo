import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ir, substituir } from "./rota";
import { conferir, contarPedido, depoisDaTela, FOLGA_MS, LIMITE_MS, medirAbertura, type Medida, nomeDaTela, pedidoAcabou, pedidoComecou, quandoSossegar, semContar,
  SILENCIO_MS, TETO_DA_MOLDURA_MS, zerarPedidos } from "./velocidade";

describe("tempo de abertura da tela medido no navegador (#1044)", () => {
  beforeEach(() => {
    zerarPedidos();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame"] });
  });
  afterEach(() => vi.useRealTimers());

  it("termina quando os pedidos da tela acabam e nada novo comeca no silencio", () => {
    const enviar = vi.fn<(m: Medida) => void>();
    vi.advanceTimersByTime(1000);                       // a pagina ja' estava aberta ha' 1 s
    medirAbertura("medicao", "navegacao", enviar);
    pedidoComecou();                                    // o pedaco da tela
    vi.advanceTimersByTime(200);
    pedidoComecou();                                    // os dados, antes de o pedaco acabar
    pedidoAcabou();
    vi.advanceTimersByTime(300);
    pedidoAcabou();                                     // 500 ms depois da troca
    vi.advanceTimersByTime(SILENCIO_MS - 1);
    expect(enviar).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(enviar).toHaveBeenCalledTimes(1);
    const m = enviar.mock.calls[0][0];
    expect(m).toMatchObject({ tela: "medicao", tipo: "navegacao", dados_ms: 500, conteudo_ms: null });
    expect(m.abrir_ms).toBeGreaterThanOrEqual(500);
    expect(m.abrir_ms).toBeLessThan(500 + SILENCIO_MS);   // o quadro pintado depois dos dados, nao o fim do silencio
  });

  it("um pedido que comeca no silencio adia o fim", () => {
    const enviar = vi.fn();
    medirAbertura("obras", "navegacao", enviar);
    vi.advanceTimersByTime(SILENCIO_MS - 100);
    void contarPedido(new Promise(() => {}));           // a lista pediu mais, e nao voltou
    vi.advanceTimersByTime(SILENCIO_MS * 3);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("a conferencia da lista que abriu com a resposta de antes nao segura a abertura; o resto da tela, sim", async () => {
    const enviar = vi.fn<(m: Medida) => void>();
    let conferiu = () => {}, chegou = () => {};
    medirAbertura("inicio", "navegacao", enviar);
    vi.advanceTimersByTime(100);                        // o pedaco da tela
    void conferir(() => contarPedido(new Promise<void>(ok => { conferiu = ok; })));
    void contarPedido(new Promise<void>(ok => { chegou = ok; }));      // um bloco que nunca tinha sido lido
    vi.advanceTimersByTime(200);
    chegou();
    await vi.advanceTimersByTimeAsync(600);
    expect(enviar).not.toHaveBeenCalled();              // a conferencia ainda esta' no ar
    conferiu();
    await vi.advanceTimersByTimeAsync(SILENCIO_MS + 50);
    const m = enviar.mock.calls[0][0];
    expect(m.dados_ms).toBe(900);
    expect(m.abrir_ms).toBeGreaterThanOrEqual(300);
    expect(m.abrir_ms).toBeLessThan(350);
  });

  it("na troca de tela conta desde o clique: a lista que abre com a resposta de antes se desenha antes de a medida comecar", () => {
    const abriu = (pedir: () => void, desenho = 300) => {
      const enviar = vi.fn<(m: Medida) => void>();
      vi.advanceTimersByTime(5_000);
      pedir();
      vi.advanceTimersByTime(desenho);                  // a lista grande se desenha
      medirAbertura("medicoes/fila", "navegacao", enviar);
      vi.advanceTimersByTime(SILENCIO_MS + 50);
      return enviar.mock.calls[0][0].abrir_ms;
    };
    window.history.replaceState(null, "", "/obras/7/medicoes/70");
    const doClique = abriu(() => ir({ tela: "medicoes" }));
    expect(doClique).toBeGreaterThanOrEqual(300);
    expect(doClique).toBeLessThan(350);
    // o filtro nao troca de tela, e a troca que ninguem clicou (o endereco antigo) conta de quando a tela muda
    expect(abriu(() => ir({ tela: "medicoes" }, { busca: { competencia: "2026-10" } }))).toBeLessThan(50);
    ir({ tela: "obras" });
    expect(abriu(() => substituir({ tela: "medicoes" }))).toBeLessThan(50);
    window.history.replaceState(null, "", "/");
  });

  it("na entrada conta desde o inicio da pagina", () => {
    const enviar = vi.fn<(m: Medida) => void>();
    vi.advanceTimersByTime(700);
    medirAbertura("inicio", "entrada", enviar);
    vi.advanceTimersByTime(SILENCIO_MS + 50);
    expect(enviar.mock.calls[0][0]).toMatchObject({ tipo: "entrada", dados_ms: 700 });
  });

  it("cancelada, escondida ou alem do limite: nada e' enviado", () => {
    const enviar = vi.fn();
    const cancelar = medirAbertura("medicoes", "navegacao", enviar);
    cancelar();
    vi.advanceTimersByTime(SILENCIO_MS * 2);

    medirAbertura("medicoes", "navegacao", enviar);
    pedidoComecou();
    vi.advanceTimersByTime(LIMITE_MS + 1);
    pedidoAcabou();
    vi.advanceTimersByTime(SILENCIO_MS * 2);

    zerarPedidos();
    const estado = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    medirAbertura("medicoes", "navegacao", enviar);
    vi.advanceTimersByTime(SILENCIO_MS * 2);
    estado.mockRestore();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("so' a desistencia (aba escondida, limite) avisa; o cancelamento por troca de tela nao", () => {
    const desistiu = vi.fn();
    medirAbertura("inicio", "entrada", vi.fn(), desistiu)();
    expect(desistiu).not.toHaveBeenCalled();
    medirAbertura("inicio", "entrada", vi.fn(), desistiu);
    pedidoComecou();
    vi.advanceTimersByTime(LIMITE_MS);
    expect(desistiu).toHaveBeenCalledTimes(1);
    zerarPedidos();
    medirAbertura("inicio", "entrada", vi.fn(), desistiu);
    const estado = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    estado.mockRestore();
    expect(desistiu).toHaveBeenCalledTimes(2);
  });

  it("o nome da tela leva a aba, nunca o id nem a chave", () => {
    expect(nomeDaTela({ tela: "obra", id: 7, aba: "medicoes" })).toBe("obra/medicoes");
    expect(nomeDaTela({ tela: "medicao", obra: 3, id: 12 })).toBe("medicao");
    expect(nomeDaTela({ tela: "contratante", chave: "sinfra" })).toBe("contratante");
    expect(nomeDaTela({ tela: "documentos", pagina: "garantias" })).toBe("documentos/garantias");
    expect(nomeDaTela({ tela: "licitacoes-favoritas", vista: "quadro" })).toBe("licitacoes-favoritas/quadro");
  });
});

describe("a moldura por último: sino, conta de e-mail, janela do dia e respostas", () => {
  beforeEach(() => { zerarPedidos(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame"] }); });
  afterEach(() => vi.useRealTimers());

  it("sai junta quando os dados da tela chegaram; o pedido novo da tela a segura de novo", () => {
    const sino = vi.fn(), conta = vi.fn();
    depoisDaTela(sino);
    depoisDaTela(conta);
    pedidoComecou();                                    // a tela pede logo depois de a moldura montar
    vi.advanceTimersByTime(2_000);
    pedidoAcabou();
    vi.advanceTimersByTime(FOLGA_MS - 1);
    pedidoComecou();                                    // a segunda leva da tela
    vi.advanceTimersByTime(1_000);
    expect(sino).not.toHaveBeenCalled();
    pedidoAcabou();
    vi.advanceTimersByTime(FOLGA_MS - 1);
    expect(sino).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect([sino.mock.calls.length, conta.mock.calls.length]).toEqual([1, 1]);
    vi.advanceTimersByTime(TETO_DA_MOLDURA_MS);
    expect(sino).toHaveBeenCalledTimes(1);
  });

  it("com a tela demorando, sai em 6 s; quem saiu da tela antes não pede nada", () => {
    const sino = vi.fn(), desistiu = vi.fn();
    pedidoComecou();
    depoisDaTela(sino);
    depoisDaTela(desistiu)();
    vi.advanceTimersByTime(TETO_DA_MOLDURA_MS - 1);
    expect(sino).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sino).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(TETO_DA_MOLDURA_MS);
    expect(desistiu).not.toHaveBeenCalled();
  });

  it("fica fora do tempo da tela: a caixa de e-mail que leva 5 s não faz lenta a tela pronta em 200 ms", () => {
    const enviar = vi.fn<(m: Medida) => void>();
    medirAbertura("inicio", "navegacao", enviar);
    pedidoComecou();                                    // o dado da tela
    depoisDaTela(() => { void semContar(() => contarPedido(new Promise(ok => setTimeout(ok, 5_000)))); });
    vi.advanceTimersByTime(200);
    pedidoAcabou();
    vi.advanceTimersByTime(SILENCIO_MS);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar.mock.calls[0][0].dados_ms).toBe(200);
    expect(enviar.mock.calls[0][0].abrir_ms).toBeLessThan(300);
    // o pedido seguinte da tela volta a contar
    const depois = vi.fn();
    void contarPedido(new Promise(() => {}));
    depoisDaTela(depois);
    vi.advanceTimersByTime(FOLGA_MS * 2);
    expect(depois).not.toHaveBeenCalled();
  });
});

describe("quandoSossegar: a vez do que só completa a tela", () => {
  beforeEach(() => { zerarPedidos(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => vi.useRealTimers());

  it("espera os pedidos no ar, inclusive o que os efeitos do desenho ainda vão fazer, e chama uma vez só", () => {
    const fn = vi.fn();
    quandoSossegar(fn, 500);
    expect(fn).not.toHaveBeenCalled();                  // nada no ar ainda, mas o desenho nem acabou de pedir
    pedidoComecou(); pedidoComecou();
    vi.advanceTimersByTime(200);
    pedidoAcabou();
    expect(fn).not.toHaveBeenCalled();
    pedidoAcabou(); pedidoComecou();                    // a leitura que vem logo depois da outra
    vi.advanceTimersByTime(100);
    expect(fn).not.toHaveBeenCalled();
    pedidoAcabou();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
    pedidoComecou(); pedidoAcabou();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("sem pedido nenhum, a vez vem em seguida; com pedido que não volta, no teto; cancelada, nunca", () => {
    const seguida = vi.fn(), teto = vi.fn(), cancelada = vi.fn();
    quandoSossegar(seguida, 500);
    vi.advanceTimersByTime(0);
    expect(seguida).toHaveBeenCalledTimes(1);
    pedidoComecou();
    quandoSossegar(teto, 500);
    quandoSossegar(cancelada, 500)();
    vi.advanceTimersByTime(499);
    expect(teto).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(teto).toHaveBeenCalledTimes(1);
    pedidoAcabou();
    expect(cancelada).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conferir, contarPedido, LIMITE_MS, medirAbertura, type Medida, nomeDaTela, pedidoAcabou, pedidoComecou, SILENCIO_MS, zerarPedidos } from "./velocidade";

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

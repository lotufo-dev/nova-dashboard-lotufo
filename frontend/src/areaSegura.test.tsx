import { act, fireEvent, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESPERA_MS, criarAreaSegura, dentroDoPoligono, poligonoSeguro, rumoAoPainel, useAreaSegura, type Retangulo } from "./areaSegura";

// painel aberto a' direita do menu, como um submenu flutuante
const PAINEL: Retangulo = { left: 200, top: 0, right: 400, bottom: 300 };

describe("poligono de cinco pontos", () => {
  it("junta o ponteiro e os quatro cantos do painel", () => {
    const p = poligonoSeguro({ x: 100, y: 50 }, PAINEL);
    expect(p).toHaveLength(5);
    expect(p).toContainEqual({ x: 100, y: 50 });
  });

  it("com o ponteiro dentro do painel, a area e' o proprio painel", () => {
    expect(poligonoSeguro({ x: 300, y: 100 }, PAINEL)).toHaveLength(4);
  });

  it("diz se o ponto esta' dentro", () => {
    const p = poligonoSeguro({ x: 100, y: 50 }, PAINEL);
    expect(dentroDoPoligono({ x: 150, y: 50 }, p)).toBe(true);
    expect(dentroDoPoligono({ x: 150, y: 250 }, p)).toBe(false);
    expect(dentroDoPoligono({ x: 300, y: 299 }, p)).toBe(true);
  });

  it("diagonal rumo ao painel conta; voltar ou descer reto, nao", () => {
    expect(rumoAoPainel({ x: 100, y: 50 }, { x: 120, y: 70 }, PAINEL)).toBe(true);
    expect(rumoAoPainel({ x: 100, y: 50 }, { x: 90, y: 60 }, PAINEL)).toBe(false);
    expect(rumoAoPainel({ x: 100, y: 50 }, { x: 100, y: 90 }, PAINEL)).toBe(false);
  });

  it("serve ao painel aberto abaixo (cartao de previa)", () => {
    const abaixo: Retangulo = { left: 0, top: 120, right: 300, bottom: 320 };
    expect(rumoAoPainel({ x: 150, y: 100 }, { x: 200, y: 110 }, abaixo)).toBe(true);
    expect(rumoAoPainel({ x: 150, y: 100 }, { x: 150, y: 90 }, abaixo)).toBe(false);
  });
});

describe("controlador da area segura", () => {
  function montar(painel: Retangulo | null = PAINEL) {
    const ativados: (string | null)[] = [];
    let tarefa: (() => void) | null = null;
    const area = criarAreaSegura<string>({
      painel: () => painel,
      ativar: a => ativados.push(a),
      relogio: { agendar: f => { tarefa = f; return 1; }, cancelar: () => { tarefa = null; } },
    });
    return { area, ativados, esperar: () => { const t = tarefa; tarefa = null; t?.(); }, pendente: () => tarefa !== null };
  }

  it("sem painel aberto, ativa na hora", () => {
    const { area, ativados } = montar(null);
    area.mover({ x: 100, y: 50 }, "obras");
    area.mover({ x: 100, y: 80 }, "siga");
    expect(ativados).toEqual(["obras", "siga"]);
  });

  it("cruzar o vizinho rumo ao painel nao troca o item", () => {
    const { area, ativados, pendente } = montar();
    area.mover({ x: 100, y: 50 }, "obras");
    area.mover({ x: 130, y: 75 }, "siga");
    expect(ativados).toEqual(["obras"]);
    expect(pendente()).toBe(true);
    area.entrarNoPainel();
    expect(pendente()).toBe(false);
    expect(ativados).toEqual(["obras"]);
  });

  it("parado dentro da area, o item embaixo ganha depois da espera", () => {
    const { area, ativados, esperar } = montar();
    area.mover({ x: 100, y: 50 }, "obras");
    area.mover({ x: 130, y: 75 }, "siga");
    esperar();
    expect(ativados).toEqual(["obras", "siga"]);
  });

  it("mudou de direcao: troca na hora", () => {
    const { area, ativados, pendente } = montar();
    area.mover({ x: 100, y: 50 }, "obras");
    area.mover({ x: 130, y: 75 }, "siga");
    area.mover({ x: 120, y: 90 }, "siga");
    expect(ativados).toEqual(["obras", "siga"]);
    expect(pendente()).toBe(false);
  });

  it("sair fecha; definir acompanha o teclado sem disparar", () => {
    const { area, ativados } = montar();
    area.definir("medicoes");
    area.mover({ x: 100, y: 50 }, "medicoes");
    area.sair();
    expect(ativados).toEqual([null]);
  });
});

describe("useAreaSegura", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function Menu() {
    const painel = useRef<HTMLDivElement>(null);
    const [aberto, setAberto] = useState<string | null>(null);
    const { aoMover, aoEntrarNoPainel, aoSair } = useAreaSegura(painel, setAberto);
    return (
      <div onPointerLeave={aoSair}>
        <ul onPointerMove={aoMover}>
          <li data-area-segura="obras">Obras</li>
          <li data-area-segura="siga">SIGA</li>
        </ul>
        <div ref={painel} data-testid="painel" onPointerEnter={aoEntrarNoPainel}>{aberto ?? "fechado"}</div>
      </div>
    );
  }

  function mover(el: Element, x: number, y: number, pointerType = "mouse") {
    fireEvent.pointerMove(el, { clientX: x, clientY: y, pointerType });
  }

  it("so' troca o submenu quando o ponteiro para, e ignora o toque", () => {
    const tela = render(<Menu />);
    const painel = tela.getByTestId("painel");
    painel.getBoundingClientRect = () => ({ ...PAINEL, x: 200, y: 0, width: 200, height: 300, toJSON: () => ({}) });
    mover(tela.getByText("Obras"), 100, 50);
    expect(painel.textContent).toBe("obras");
    mover(tela.getByText("SIGA"), 130, 75);
    expect(painel.textContent).toBe("obras");
    act(() => { vi.advanceTimersByTime(ESPERA_MS); });
    expect(painel.textContent).toBe("siga");
    mover(tela.getByText("Obras"), 20, 10, "touch");
    expect(painel.textContent).toBe("siga");
  });
});

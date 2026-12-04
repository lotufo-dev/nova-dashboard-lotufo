import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fraseDoTempo, textoDoTempo, type Parada } from "./parada";
import TempoParado from "./TempoParado";

// O tempo parado como o servidor manda: os dias úteis e a situação. Datas inventadas. Nenhuma tela fala de prazo do
// órgão nem de data esperada (decisão do dono de 03/12/2026, docs/adr/0023).
const parada = (extra: Partial<Parada>): Parada => ({
  desde: "2026-11-04", dias_uteis: 10, hoje: false, situacao: "critico", revisao: null, ...extra });

describe("TempoParado (#805)", () => {
  // so' a data e' falsa: o ano de hoje decide se a data da revisao leva o ano (#816)
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-18T15:00:00Z")); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("o texto dos dias úteis: hoje, menos de um dia útil, singular e plural", () => {
    expect(textoDoTempo({ dias_uteis: 0, hoje: true })).toBe("hoje");
    expect(textoDoTempo({ dias_uteis: 0, hoje: false })).toBe("menos de 1 dia útil");
    expect(textoDoTempo({ dias_uteis: 1, hoje: false })).toBe("1 dia útil");
    expect(textoDoTempo({ dias_uteis: 12, hoje: false })).toBe("12 dias úteis");
    expect(textoDoTempo({ dias_uteis: null, hoje: false })).toBe("—");
  });

  it("o selo leva a situação que o servidor leu, com o glifo dela", () => {
    for (const s of ["feito", "andamento", "breve", "critico"] as const) {
      const { container } = render(<TempoParado parada={parada({ situacao: s })} />);
      expect(container.querySelector(`.selo--${s} .glifo--${s}`)).not.toBeNull();
      expect(container.querySelector(".selo__texto")?.textContent).toBe("10 dias úteis");
      cleanup();
    }
  });

  it("no Pagamento, só os dias úteis: nada de prazo do órgão nem de data esperada (decisão de 03/12/2026)", () => {
    const { container } = render(<TempoParado parada={parada({ dias_uteis: 41, situacao: "andamento" })} />);
    expect(container.querySelector(".tempo-parado__prazo")).toBeNull();
    expect(container.textContent).toBe("41 dias úteis");
    expect(container.textContent).not.toContain("prazo");
  });

  it("em frase, para o cartão do Resumo das medições: o mesmo selo, e nada sem a data do evento", () => {
    expect(fraseDoTempo({ dias_uteis: 0, hoje: true })).toBe("desde hoje");
    expect(fraseDoTempo({ dias_uteis: 0, hoje: false })).toBe("há menos de 1 dia útil");
    expect(fraseDoTempo({ dias_uteis: 1, hoje: false })).toBe("há 1 dia útil");
    expect(fraseDoTempo({ dias_uteis: 12, hoje: false })).toBe("há 12 dias úteis");
    const { container } = render(<TempoParado frase parada={parada({ dias_uteis: 41 })} />);
    expect(container.querySelector(".selo--critico .selo__texto")?.textContent).toBe("há 41 dias úteis");
    cleanup();
    expect(render(<TempoParado frase parada={parada({ desde: null, dias_uteis: null, situacao: null })} />).container.textContent).toBe("");
  });

  it("a medição reapresentada leva o selo Rev. N, neutro, e as duas datas numa linha embaixo; a de protocolo único, nada (#914)", () => {
    const revisao = { primeiro_protocolo_em: "2026-11-03", reapresentacoes: 2, ultimo_envio_em: "2026-11-17" };
    const r = render(<TempoParado parada={parada({ dias_uteis: 11, situacao: "andamento", revisao })} />);
    const selos = r.container.querySelectorAll(".tempo-parado__selos > .selo");
    expect(selos).toHaveLength(2);
    // o da revisao e' informacao: sem situacao, sem glifo; "Rev. 2" na tela e por extenso para o leitor de tela
    const rev = selos[1];
    expect(rev.className).toBe("selo selo--revisao");
    expect(rev.querySelector(".glifo")).toBeNull();
    expect(rev.querySelector("[aria-hidden=true]")?.textContent).toBe("Rev. 2");
    expect(rev.querySelector(".sr-only")?.textContent).toBe("revisão 2, reapresentada 2 vezes");
    const linhas = [...r.container.querySelectorAll(".tempo-parado > span:not(.tempo-parado__selos)")].map(e => e.textContent);
    expect(linhas).toEqual(["1º protocolo 03/11 · último envio 17/11"]);
    cleanup();
    const uma = render(<TempoParado frase parada={parada({ revisao: { ...revisao, reapresentacoes: 1, primeiro_protocolo_em: "2025-12-29" } })} />);
    expect(uma.container.querySelector(".selo--revisao .sr-only")?.textContent).toBe("revisão 1, reapresentada uma vez");
    expect(uma.container.querySelector(".tempo-parado__revisao")?.textContent).toBe("1º protocolo 29/12/2025 · último envio 17/11");
    cleanup();
    const unico = render(<TempoParado parada={parada({})} />);
    expect(unico.container.querySelector(".selo--revisao")).toBeNull();
    expect(unico.container.querySelector(".tempo-parado__revisao")).toBeNull();
    cleanup();
    // onde a linha ja' tem a data do protocolo, o selo e so' o ultimo envio
    const sem = render(<TempoParado comPrimeiro={false} parada={parada({ revisao })} />);
    expect(sem.container.querySelector(".selo--revisao")).not.toBeNull();
    expect(sem.container.querySelector(".tempo-parado__revisao")?.textContent).toBe("último envio 17/11");
  });

  it("sem a data do evento, só o traço", () => {
    const { container } = render(<TempoParado parada={parada({ desde: null, dias_uteis: null, situacao: null })} />);
    expect(container.textContent).toBe("—");
    expect(container.querySelector(".selo")).toBeNull();
  });
});

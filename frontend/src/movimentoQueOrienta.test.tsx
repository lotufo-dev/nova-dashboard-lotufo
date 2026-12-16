import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContadorAntigo from "./Contador";
import { Link } from "./Link";
import { FaixaDosPassos } from "./MedicaoPagina";
import { IconeMenu } from "./iconesKit";
import { Abas as AbasAntigas } from "./Topo";
import { useRascunho } from "./rascunho";
import {
  esquecerLinhas, esquecerNumeros, navegarComContinuidade, podeAnimar, useDirecao, useLinhasQueSaem, useMarcaDeslizante,
  useNumeroQueConta, useSaidaDoPasso,
} from "./movimentoQueOrienta";
import { Abas, Contador, Janela, NumeroQueConta } from "./pecasKit";
import { Segmentos } from "./pecasKitCampos";

// #1009: o movimento que orienta mora nas pecas de base. No jsdom nao ha' matchMedia: tudo troca na hora (como com
// movimento reduzido). Os testes que querem o movimento ligam um matchMedia falso e um relogio de quadros na mao.

let reduzido = false;
let quadros: FrameRequestCallback[] = [];
let agora = 0;

function ligarMovimento() {
  window.matchMedia = ((consulta: string) => ({
    matches: consulta.includes("reduce") ? reduzido : false, media: consulta,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { quadros.push(cb); return quadros.length; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { quadros[id - 1] = () => {}; });
  vi.spyOn(performance, "now").mockImplementation(() => agora);
}

/** Avanca o relogio e roda os quadros pedidos ate' ali. */
function passar(ms: number) {
  agora += ms;
  const fila = quadros;
  quadros = [];
  act(() => { for (const q of fila) q(agora); });
}

beforeEach(() => { reduzido = false; quadros = []; agora = 0; esquecerNumeros(); esquecerLinhas(); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as { matchMedia?: unknown }).matchMedia;
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  document.documentElement.removeAttribute("data-continuidade");
});

describe("podeAnimar", () => {
  it("sem matchMedia (jsdom) ou com movimento reduzido, nao anima", () => {
    expect(podeAnimar()).toBe(false);
    ligarMovimento();
    expect(podeAnimar()).toBe(true);
    reduzido = true;
    expect(podeAnimar()).toBe(false);
  });
});

describe("numero que conta", () => {
  it("na primeira carga mostra o valor direto", () => {
    ligarMovimento();
    const { result } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 1000 } });
    expect(result.current).toBe(1000);
    expect(quadros).toHaveLength(0);
  });

  it("ao mudar com a peca na tela, conta do valor antigo ate' o novo e para nele", () => {
    ligarMovimento();
    const { result, rerender } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 1000 } });
    rerender({ v: 2000 });
    expect(result.current).toBe(1000);
    passar(0);
    passar(150);
    expect(result.current).toBeGreaterThan(1000);
    expect(result.current).toBeLessThan(2000);
    passar(1000);
    expect(result.current).toBe(2000);
    expect(quadros).toHaveLength(0);
  });

  it("conta em 0,9 s, como no video: ainda contando aos 600 ms, ja' no valor aos 900 ms", () => {
    ligarMovimento();
    const { result, rerender } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 0 } });
    rerender({ v: 1000 });
    passar(0);
    passar(600);
    expect(result.current).toBeGreaterThan(900);   // sai rapido: aos 2/3 do tempo ja' passou de 96%
    expect(result.current).toBeLessThan(1000);
    passar(300);
    expect(result.current).toBe(1000);
  });

  it("o quadro com hora de antes do inicio nao faz o numero recuar", () => {
    ligarMovimento();
    agora = 100;
    const { result, rerender } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 2450 } });
    rerender({ v: 8920 });
    const fila = quadros; quadros = [];
    act(() => { for (const q of fila) q(90); });   // quadro que comecou 10 ms antes de a contagem partir
    expect(result.current).toBe(2450);
  });

  it("um valor novo no meio da contagem parte do que esta' na tela", () => {
    ligarMovimento();
    const { result, rerender } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 0 } });
    rerender({ v: 1000 });
    passar(0);
    passar(150);
    const meio = result.current!;
    rerender({ v: 0 });
    expect(result.current).toBe(meio);
    passar(0);
    passar(1000);
    expect(result.current).toBe(0);
  });

  it("com movimento reduzido troca na hora", () => {
    ligarMovimento();
    reduzido = true;
    const { result, rerender } = renderHook(({ v }) => useNumeroQueConta(v), { initialProps: { v: 1 } });
    rerender({ v: 500 });
    expect(result.current).toBe(500);
    expect(quadros).toHaveLength(0);
  });

  it("com a chave, o numero que sai da tela enquanto o ano novo carrega conta a partir do antigo", () => {
    ligarMovimento();
    const primeiro = render(<NumeroQueConta valor={1000} chave="t" />);
    primeiro.unmount();
    const { container } = render(<NumeroQueConta valor={3000} chave="t" />);
    expect(container.textContent).toBe("1000");
    passar(0);
    passar(1000);
    expect(container.textContent).toBe("3000");
  });

  it("o Contador do kit conta a quantidade e o leitor de tela le' o rotulo", () => {
    ligarMovimento();
    const { container, rerender } = render(<Contador rotulo="3 vencidas">{3}</Contador>);
    expect(container.textContent).toBe("33 vencidas");
    rerender(<Contador rotulo="9 vencidas">{9}</Contador>);
    passar(0);
    passar(1000);
    expect(container.querySelector("[aria-hidden]")?.textContent).toBe("9");
  });
});

describe("direcao do passo", () => {
  it("parado na abertura; avanca para a frente e volta para tras", () => {
    const { result, rerender } = renderHook(({ p }) => useDirecao(p), { initialProps: { p: 2 } });
    expect(result.current).toBeUndefined();
    rerender({ p: 3 });
    expect(result.current).toBe("avanca");
    rerender({ p: 3 });
    expect(result.current).toBe("avanca");
    rerender({ p: 0 });
    expect(result.current).toBe("volta");
  });
});

/** Cada aba com a posicao pelo indice: 100 px por aba, da largura do rotulo. */
function medidasFalsas() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const irmaos = this.parentElement ? Array.from(this.parentElement.children) : [];
    const i = this.getAttribute("role") === "tab" || this.tagName === "BUTTON" ? irmaos.indexOf(this) : -1;
    const left = i >= 0 ? 10 + i * 100 : 10;
    const width = i >= 0 ? 50 + i * 10 : 400;
    return { left, width, top: 0, height: 40, right: left + width, bottom: 40, x: left, y: 0, toJSON() {} } as DOMRect;
  });
}

describe("destaque que desliza", () => {
  const abas = [{ chave: "a", rotulo: "Fila" }, { chave: "b", rotulo: "Mês" }, { chave: "c", rotulo: "12 meses" }];

  it("a fileira de abas mede a escolhida; aparece parada e so' depois desliza", () => {
    ligarMovimento();
    medidasFalsas();
    const { rerender } = render(<Abas rotulo="Vistas" abas={abas} atual="a" aoEscolher={() => {}} />);
    const lista = screen.getByRole("tablist");
    expect(lista.getAttribute("data-marca")).toBe("parada");
    expect(lista.style.getPropertyValue("--k-marca-x")).toBe("0px");
    passar(16);
    expect(lista.getAttribute("data-marca")).toBe("pronta");
    rerender(<Abas rotulo="Vistas" abas={abas} atual="c" aoEscolher={() => {}} />);
    expect(lista.style.getPropertyValue("--k-marca-x")).toBe("200px");
    expect(lista.style.getPropertyValue("--k-marca-escala")).toBe("0.7");
  });

  it("dois cliques seguidos em abas diferentes deixam o destaque na ultima", () => {
    medidasFalsas();
    function Pagina() {
      return <Abas rotulo="Vistas" abas={abas} atual="a" aoEscolher={() => {}} />;
    }
    const { rerender } = render(<Pagina />);
    rerender(<Abas rotulo="Vistas" abas={abas} atual="b" aoEscolher={() => {}} />);
    rerender(<Abas rotulo="Vistas" abas={abas} atual="c" aoEscolher={() => {}} />);
    expect(screen.getByRole("tablist").style.getPropertyValue("--k-marca-x")).toBe("200px");
  });

  it("a aba antes da escolhida que muda de largura leva a marca junto (cada filho da fileira e' observado)", () => {
    const observados: Element[] = [];
    let avisar: () => void = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { avisar = cb; } observe(el: Element) { observados.push(el); } disconnect() {} });
    let largura = 50;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const escolhida = this.getAttribute("aria-selected") === "true";
      const left = escolhida ? 10 + largura : 10;
      return { left, width: escolhida ? 60 : 400, top: 0, height: 40, right: left + 60, bottom: 40, x: left, y: 0, toJSON() {} } as DOMRect;
    });
    render(<Abas rotulo="Vistas" abas={abas} atual="b" aoEscolher={() => {}} />);
    const lista = screen.getByRole("tablist");
    expect(observados).toEqual([lista, ...Array.from(lista.children)]);
    expect(lista.style.getPropertyValue("--k-marca-x")).toBe("50px");
    largura = 80;
    act(() => avisar());
    expect(lista.style.getPropertyValue("--k-marca-x")).toBe("80px");
  });

  it("com movimento reduzido a marca fica parada (nunca 'pronta')", () => {
    ligarMovimento();
    reduzido = true;
    medidasFalsas();
    render(<Abas rotulo="Vistas" abas={abas} atual="b" aoEscolher={() => {}} />);
    passar(16);
    expect(screen.getByRole("tablist").getAttribute("data-marca")).toBe("parada");
  });

  it("as abas em link (aria-current) e os segmentos tambem ganham a marca", () => {
    render(<Abas rotulo="Vistas" abas={abas.map(a => ({ ...a, para: { tela: "inicio" as const } }))} atual="b" />);
    expect(screen.getByRole("list").getAttribute("data-marca")).toBe("parada");
    const { container } = render(<Segmentos rotulo="Forma" opcoes={[{ chave: "g", rotulo: "Gráfico" }, { chave: "t", rotulo: "Tabela" }]} atual="t" aoEscolher={() => {}} />);
    expect(container.querySelector(".k-segmentos")?.getAttribute("data-marca")).toBe("parada");
  });

  it("sem escolhida, a fileira fica sem marca (a escolha volta ao destaque proprio)", () => {
    function Fileira({ marcado }: { marcado: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useMarcaDeslizante(ref, marcado);
      return <div ref={ref} data-testid="f"><button type="button" aria-pressed={marcado}>x</button></div>;
    }
    const { rerender } = render(<Fileira marcado />);
    expect(screen.getByTestId("f").hasAttribute("data-marca")).toBe(true);
    rerender(<Fileira marcado={false} />);
    expect(screen.getByTestId("f").hasAttribute("data-marca")).toBe(false);
  });
});

describe("janela que nasce de quem a abriu", () => {
  it("a origem da escala e' o meio do botao, medido na caixa da janela", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const r = this.tagName === "DIALOG" ? { left: 400, top: 200, width: 448, height: 300 } : { left: 100, top: 50, width: 80, height: 40 };
      return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON() {} } as DOMRect;
    });
    function Tela({ aberta }: { aberta: boolean }) {
      return <><button type="button">Registrar</button><div className="k-casca" />{aberta && <Janela titulo="Registrar" aoFechar={() => {}} />}</>;
    }
    const { rerender } = render(<Tela aberta={false} />);
    screen.getByRole("button", { name: "Registrar" }).focus();
    rerender(<Tela aberta />);
    const dialogo = document.querySelector("dialog")!;
    expect(dialogo.style.getPropertyValue("--k-janela-origem")).toBe("-260px -130px");
  });
});

describe("continuidade da linha para a pagina", () => {
  it("sem a API de transicao de vista, so' navega", () => {
    ligarMovimento();
    const navegar = vi.fn();
    navegarComContinuidade(document.createElement("a"), navegar);
    expect(navegar).toHaveBeenCalledOnce();
  });

  it("com a API, a linha leva o nome na foto de antes e o conteudo na de depois", async () => {
    ligarMovimento();
    let fimDaTransicao: () => void = () => {};
    const fotos: string[] = [];
    (document as { startViewTransition?: unknown }).startViewTransition = (atualizar: () => void) => {
      fotos.push(linha.style.getPropertyValue("view-transition-name"));
      atualizar();
      fotos.push(linha.style.getPropertyValue("view-transition-name") || "-");
      return { finished: new Promise<void>(r => { fimDaTransicao = r; }) };
    };
    const linha = document.createElement("tr");
    const link = document.createElement("a");
    linha.appendChild(link);
    const navegar = vi.fn(() => { expect(document.documentElement.hasAttribute("data-continuidade")).toBe(true); });
    navegarComContinuidade(link, navegar);
    expect(fotos).toEqual(["k-continuidade", "-"]);
    expect(navegar).toHaveBeenCalledOnce();
    fimDaTransicao();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.hasAttribute("data-continuidade")).toBe(false);
  });

  it("com rascunho na tela, sem transicao: a pergunta de saida nao vem com a tela congelada", () => {
    ligarMovimento();
    const transicao = vi.fn();
    (document as { startViewTransition?: unknown }).startViewTransition = transicao;
    function Sujo() { useRascunho(true); return null; }
    render(<Sujo />);
    const navegar = vi.fn();
    navegarComContinuidade(document.createElement("a"), navegar);
    expect(navegar).toHaveBeenCalledOnce();
    expect(transicao).not.toHaveBeenCalled();
  });

  it("o Link com continuidade navega pelo mesmo ir; com movimento reduzido, sem transicao", () => {
    ligarMovimento();
    reduzido = true;
    const transicao = vi.fn();
    (document as { startViewTransition?: unknown }).startViewTransition = transicao;
    const ir = vi.fn();
    render(<table><tbody><tr><td><Link para={{ tela: "inicio" }} ir={ir} continuidade>Obra</Link></td></tr></tbody></table>);
    fireEvent.click(screen.getByRole("link", { name: "Obra" }));
    expect(ir).toHaveBeenCalledOnce();
    expect(transicao).not.toHaveBeenCalled();
  });
});

describe("as outras pecas de base", () => {
  it("o Contador antigo tambem conta", () => {
    ligarMovimento();
    const { container, rerender } = render(<ContadorAntigo>{2}</ContadorAntigo>);
    rerender(<ContadorAntigo>{8}</ContadorAntigo>);
    passar(0);
    passar(1000);
    expect(container.textContent).toBe("8");
  });

  it("os passos da medicao: o sublinhado desliza ate' o passo aberto", () => {
    render(<FaixaDosPassos aberto={4}><ol className="k-passos__lista" role="tablist"><li><button type="button" role="tab" aria-selected="false">A</button></li>
      <li><button type="button" role="tab" aria-selected="true">B</button></li></ol></FaixaDosPassos>);
    expect(screen.getByRole("tablist").getAttribute("data-marca")).toBe("parada");
  });

  it("as abas antigas (nav.abas) ganham a marca", () => {
    render(<AbasAntigas rotulo="Vistas" atual="b" itens={[{ id: "a", rotulo: "A", para: { tela: "inicio" } }, { id: "b", rotulo: "B", para: { tela: "inicio" } }]} />);
    expect(screen.getByRole("navigation").getAttribute("data-marca")).toBe("parada");
  });

  it("o icone do menu tem as tres linhas que viram o X", () => {
    const { container } = render(<button type="button" aria-expanded="true"><IconeMenu /></button>);
    expect(container.querySelectorAll(".k-icone-menu path")).toHaveLength(3);
  });
});

/** O corpo do passo como na pagina da medicao: o novo no palco, o velho sai no __saindo. */
function Palco({ aberta, posicao }: { aberta: number; posicao: number }) {
  const direcao = useDirecao(posicao);
  const atual = useRef<HTMLDivElement>(null);
  const saindo = useRef<HTMLDivElement>(null);
  useSaidaDoPasso(atual, saindo, aberta, direcao);
  return (
    <div>
      <div key={aberta} ref={atual} className="k-passos__painel" id="corpo-passo" data-direcao={direcao}>
        <p id={`passo-${aberta}`}>Passo {aberta}</p><button type="button">Agir no {aberta}</button>
      </div>
      <div ref={saindo} className="k-passos__saindo" aria-hidden="true" />
    </div>
  );
}

describe("o passo velho sai para o lado (#1004)", () => {
  it("ao avancar, o corpo velho sai pela esquerda por cima do novo, sem id nem foco, e some no fim da animacao", () => {
    ligarMovimento();
    const { container, rerender } = render(<Palco aberta={2} posicao={1} />);
    expect(container.querySelector(".k-passos__saindo")!.children).toHaveLength(0);
    rerender(<Palco aberta={3} posicao={2} />);
    const velho = container.querySelector<HTMLElement>(".k-passos__saindo > .k-passos__painel")!;
    expect(velho.dataset.saindo).toBe("avanca");
    expect(velho.textContent).toContain("Passo 2");
    expect(velho.hasAttribute("inert")).toBe(true);
    expect(velho.querySelectorAll("[id]")).toHaveLength(0);
    expect(velho.id).toBe("");
    // o novo continua o unico com os ids e com o botao alcancavel
    expect(container.querySelectorAll("#corpo-passo")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Agir no 3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agir no 2" })).toBeNull();
    fireEvent.animationEnd(velho);
    expect(container.querySelector(".k-passos__saindo")!.children).toHaveLength(0);
  });

  it("ao voltar, sai pela direita; sem animacao, some sozinho logo depois da duracao", () => {
    vi.useFakeTimers();
    try {
      ligarMovimento();
      const { container, rerender } = render(<Palco aberta={3} posicao={2} />);
      rerender(<Palco aberta={1} posicao={0} />);
      expect(container.querySelector<HTMLElement>(".k-passos__saindo > *")!.dataset.saindo).toBe("volta");
      act(() => { vi.advanceTimersByTime(1000); });
      expect(container.querySelector(".k-passos__saindo")!.children).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("com menos movimento, nada sai: troca na hora", () => {
    ligarMovimento();
    reduzido = true;
    const { container, rerender } = render(<Palco aberta={2} posicao={1} />);
    rerender(<Palco aberta={3} posicao={2} />);
    expect(container.querySelector(".k-passos__saindo")!.children).toHaveLength(0);
  });
});

function Lista({ chaves }: { chaves: string[] }) {
  const ref = useLinhasQueSaem<HTMLDivElement>();
  return (
    <div ref={ref}>
      <table><tbody>{chaves.map(k => <tr key={k} data-linha={k}><td id={`c-${k}`}>Linha {k}</td></tr>)}</tbody></table>
    </div>
  );
}
const linhasNaTela = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("tr")].map(t => `${t.dataset.linha}${t.hasAttribute("data-saindo") ? "-sai" : ""}${t.hasAttribute("data-volta") ? "-volta" : ""}`);

describe("a linha que sai e a que volta pelo Desfazer (#1004)", () => {
  it("a linha que some fica no lugar encolhendo, inerte, e sai no fim da animacao", () => {
    ligarMovimento();
    const { container, rerender } = render(<Lista chaves={["a", "b", "c"]} />);
    rerender(<Lista chaves={["a", "c"]} />);
    expect(linhasNaTela(container)).toEqual(["a", "b-sai", "c"]);
    const fantasma = container.querySelector<HTMLElement>('tr[data-linha="b"]')!;
    expect(fantasma.getAttribute("aria-hidden")).toBe("true");
    expect(fantasma.hasAttribute("inert")).toBe(true);
    expect(fantasma.querySelector("[id]")).toBeNull();
    fireEvent.animationEnd(fantasma);
    expect(linhasNaTela(container)).toEqual(["a", "c"]);
  });

  it("a que volta dentro da janela do Desfazer entra crescendo no mesmo lugar; linha nova de verdade entra parada", () => {
    ligarMovimento();
    const { container, rerender } = render(<Lista chaves={["a", "b", "c"]} />);
    rerender(<Lista chaves={["a", "c"]} />);
    fireEvent.animationEnd(container.querySelector('tr[data-linha="b"]')!);
    rerender(<Lista chaves={["a", "b", "c", "d"]} />);
    expect(linhasNaTela(container)).toEqual(["a", "b-volta", "c", "d"]);
    fireEvent.animationEnd(container.querySelector('tr[data-linha="b"]')!);
    expect(linhasNaTela(container)).toEqual(["a", "b", "c", "d"]);
  });

  it("muitas linhas saindo de uma vez (filtro, outra aba) e menos movimento: troca na hora", () => {
    ligarMovimento();
    const { container, rerender } = render(<Lista chaves={["a", "b", "c", "d", "e"]} />);
    rerender(<Lista chaves={["e"]} />);
    expect(linhasNaTela(container)).toEqual(["e"]);
    rerender(<Lista chaves={["a", "e"]} />);
    expect(linhasNaTela(container)).toEqual(["a", "e"]);
    reduzido = true;
    rerender(<Lista chaves={["e"]} />);
    expect(linhasNaTela(container)).toEqual(["e"]);
  });
});

describe("a linha que sai quando so' o filho redesenha (#1004)", () => {
  it("a lista recarregada no filho, sem o pai redesenhar, tambem deixa o fantasma encolhendo", async () => {
    ligarMovimento();
    let tirar: () => void = () => {};
    function Filho() {
      const [chaves, setChaves] = useState(["a", "b", "c"]);
      tirar = () => setChaves(["a", "c"]);
      return <table><tbody>{chaves.map(k => <tr key={k} data-linha={k}><td><button type="button" form="f">Ir {k}</button></td></tr>)}</tbody></table>;
    }
    function Pai() {
      const ref = useLinhasQueSaem<HTMLDivElement>();
      return <div ref={ref}><Filho /></div>;
    }
    const { container } = render(<Pai />);
    act(() => tirar());
    await act(async () => { await Promise.resolve(); });
    expect(linhasNaTela(container)).toEqual(["a", "b-sai", "c"]);
    const botao = container.querySelector<HTMLButtonElement>('tr[data-linha="b"] button')!;
    expect(botao.disabled).toBe(true);
    expect(botao.hasAttribute("form")).toBe(false);
  });
});

describe("o X da gaveta do menu (#1004)", () => {
  it("o X de fechar no alto da gaveta e' o icone do menu que vira X com a gaveta abrindo (kit.css)", async () => {
    const fs = await import("node:fs");
    const { join } = await import("node:path");
    const css = fs.readFileSync(join(__dirname, "kit.css"), "utf8");
    expect(css).toMatch(/\.k-casca\[data-estado~="aberto"\] \.k-menu__fechar\) > \.k-icone-menu \.k-icone-menu__cima \{ translate: 0 6px; rotate: 45deg; \}/);
    const moldura = fs.readFileSync(join(__dirname, "Moldura.tsx"), "utf8");
    expect(moldura).toMatch(/k-menu__fechar"[^]*?<IconeMenu \/>/);
  });
});

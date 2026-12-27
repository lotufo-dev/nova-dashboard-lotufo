import { act, cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Campo, Escolha, Filtros, Janela, Marcar, Procura, Segmentos, Seletor, Soltar, VeuSoltar } from "./pecasKit";

afterEach(cleanup);

const pdf = (nome = "cnd.pdf") => new File(["%PDF-1.4"], nome, { type: "application/pdf" });

describe("Campo", () => {
  it("liga rótulo, controle, ajuda e erro: id, aria-describedby, aria-invalid e role=alert", () => {
    render(<Campo rotulo="Validade" ajuda="Como está no PDF" erro="A validade vem depois da emissão" obrigatorio variante="data">
      <input type="date" />
    </Campo>);
    const campo = screen.getByLabelText(/Validade/);
    expect(campo.className).toBe("k-campo__entrada");
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(campo.hasAttribute("required")).toBe(true);
    const descritos = campo.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)!.textContent);
    expect(descritos).toEqual(["A validade vem depois da emissão", "Como está no PDF"]);
    expect(screen.getByRole("alert").className).toBe("k-campo__mensagem");
    expect(campo.closest(".k-campo")!.getAttribute("data-estado")).toBe("erro");
  });

  it("aviso não invalida; a lista ganha a seta na moldura; o id do filho é mantido", () => {
    render(<Campo rotulo="Empresa" aviso="A folha cita duas empresas" variante="lista"><select id="emp"><option>Alfa</option></select></Campo>);
    const lista = screen.getByLabelText("Empresa");
    expect(lista.id).toBe("emp");
    expect(lista.getAttribute("aria-invalid")).toBeNull();
    expect(lista.parentElement!.className).toBe("k-campo__controle");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(lista.closest(".k-campo")!.getAttribute("data-estado")).toBe("aviso");
  });

  it("reais com prefixo e opcional", () => {
    render(<Campo rotulo="Valor" variante="reais" prefixo="R$" opcional><input inputMode="decimal" /></Campo>);
    screen.getByText("(opcional)");
    expect(screen.getByText("R$").className).toBe("k-campo__prefixo");
  });
});

describe("Marcar e Escolha", () => {
  it("a caixa de marcar avisa a mudança e o misto fica indeterminado", () => {
    const mudar = vi.fn();
    const { rerender } = render(<Marcar texto="Só as vencidas" ajuda="e as que vencem em 15 dias" marcado={false} aoMudar={mudar} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Só as vencidas/ }));
    expect(mudar).toHaveBeenCalledWith(true);
    rerender(<Marcar texto="Só as vencidas" marcado={false} aoMudar={mudar} misto />);
    expect((screen.getByRole("checkbox") as HTMLInputElement).indeterminate).toBe(true);
  });

  it("a escolha única: legenda, uma marcada e a mensagem de erro ligada ao conjunto", () => {
    const mudar = vi.fn();
    render(<Escolha legenda="Documento" nome="doc" valor={null} aoMudar={mudar} erro="Escolha o tipo"
      opcoes={[{ valor: "cnd", texto: "CND Federal" }, { valor: "cndt", texto: "CNDT" }]} />);
    const grupo = screen.getByRole("group", { name: "Documento" });
    expect(document.getElementById(grupo.getAttribute("aria-describedby")!)!.textContent).toBe("Escolha o tipo");
    fireEvent.click(screen.getByRole("radio", { name: "CNDT" }));
    expect(mudar).toHaveBeenCalledWith("cndt");
  });
});

describe("Procura", () => {
  it("o ✕ limpa e devolve o foco ao campo", () => {
    function Teste() { const [v, setV] = useState("brt"); return <Procura valor={v} aoMudar={setV} rotulo="Buscar obra" />; }
    render(<Teste />);
    const campo = screen.getByRole("searchbox", { name: "Buscar obra" });
    fireEvent.click(screen.getByRole("button", { name: "Limpar a busca" }));
    expect((campo as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(campo);
    expect(screen.queryByRole("button", { name: "Limpar a busca" })).toBeNull();
  });
});

describe("Seletor", () => {
  const opcoes = [{ valor: "todos", texto: "Todos" }, { valor: "atraso", texto: "Em atraso", contagem: 3 }, { valor: "dia", texto: "Em dia" }];

  it("um valor: abre com o foco no escolhido, setas andam, Enter escolhe e fecha devolvendo o foco", () => {
    function Teste() { const [v, setV] = useState("todos"); return <Seletor rotulo="Farol" prefixo="Farol:" opcoes={opcoes} valor={v} aoMudar={x => setV(x as string)} />; }
    render(<Teste />);
    const gatilho = screen.getByRole("button", { name: /Farol:/ });
    expect(gatilho.getAttribute("aria-haspopup")).toBe("listbox");
    fireEvent.click(gatilho);
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "Todos" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /Em atraso/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(gatilho.textContent).toContain("Em atraso");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(gatilho);
  });

  it("vários: caixas de marcar, Marcar todas e Limpar; o gatilho conta as escolhidas", () => {
    function Teste() { const [v, setV] = useState<string[]>([]); return <Seletor rotulo="Órgão" opcoes={opcoes} valor={v} multiplo aoMudar={x => setV(x as string[])} />; }
    render(<Teste />);
    const gatilho = screen.getByRole("button", { name: "Órgão" });
    fireEvent.click(gatilho);
    fireEvent.click(screen.getByRole("button", { name: "Marcar todas" }));
    expect(gatilho.textContent).toContain("3 escolhidas");
    fireEvent.click(screen.getByRole("checkbox", { name: /Em dia/ }));
    expect(gatilho.textContent).toContain("2 escolhidas");
    fireEvent.click(screen.getByRole("button", { name: "Limpar" }));
    expect(gatilho.textContent).toContain("Escolha");
  });

  it("grupos com título e a busca que também acha pelo número (Documentos: nome ou CNPJ)", () => {
    const empresas = [
      { valor: "", texto: "Todas" },
      { valor: "1", texto: "Construtora Alfa", grupo: "Própria", procura: "11222333000100" },
      { valor: "2", texto: "Consórcio Beta", grupo: "Consórcios", procura: "44555666000199" },
      { valor: "3", texto: "Gama Obras", grupo: "Consórcios", procura: "77888999000100" },
    ];
    render(<Seletor rotulo="Empresa" prefixo="Empresa:" opcoes={empresas} valor="" busca aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Empresa:/ }));
    const lista = screen.getByRole("listbox", { name: "Empresa" });
    expect([...lista.querySelectorAll(".k-lista-solta__titulo")].map(t => t.textContent)).toEqual(["Própria", "Consórcios"]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "44.555" } });
    expect(within(lista).getAllByRole("option").map(o => o.textContent)).toEqual(["Consórcio Beta"]);
    expect([...lista.querySelectorAll(".k-lista-solta__titulo")].map(t => t.textContent)).toEqual(["Consórcios"]);
  });

  it("o foco que sai para outro controle (Tab) fecha a lista sem puxar o foco de volta", () => {
    render(<><Seletor rotulo="Farol" opcoes={opcoes} valor="todos" aoMudar={() => {}} /><button type="button">Depois</button></>);
    const gatilho = screen.getByRole("button", { name: "Farol" });
    fireEvent.click(gatilho);
    const depois = screen.getByRole("button", { name: "Depois" });
    fireEvent.blur(screen.getByRole("option", { name: "Todos" }), { relatedTarget: depois });
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
  });

  it("busca filtra a lista; o Esc fecha a lista e não a Janela em volta", () => {
    render(<Janela titulo="T" aoFechar={vi.fn()}><Seletor rotulo="Obra" opcoes={opcoes} valor="" busca aoMudar={() => {}} /></Janela>);
    fireEvent.click(screen.getByRole("button", { name: "Obra" }));
    const busca = screen.getByRole("searchbox", { name: "Buscar em obra" });
    fireEvent.change(busca, { target: { value: "dia" } });
    expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual(["Em dia"]);
    fireEvent.change(busca, { target: { value: "zzz" } });
    screen.getByText("Nada com essa busca.");
    fireEvent.keyDown(busca, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Obra" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("dialog").hasAttribute("open")).toBe(true);
  });
});

describe("folha do kit", () => {
  const regras = readFileSync(join(process.cwd(), "src", "kit.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const corpo = (seletor: string) => [...regras.matchAll(/([^{}]+)\{([^}]*)\}/g)].find(m => m[1].trim() === seletor)?.[2] ?? "";
  it("a caixa e a bola vencem o `input[type=checkbox|radio] { height: auto }` do tokens.css (0,1,1) com 16 px", () => {
    expect(corpo(".k-marcar__caixa[type], .k-escolha__bola[type]")).toMatch(/height: 16px/);
  });
  it("a lista das abas prende o texto só para leitor da contagem (sem rolagem lateral a 390 px)", () => {
    expect(regras.match(/\.k-abas__lista \{([^}]*)\}/)![1]).toMatch(/position: relative/);
  });
});

describe("Escolha em cartões lado a lado", () => {
  it("arranjo cartoes: os cartões dentro do .k-form__opcoes--cartoes; sem arranjo, direto no conjunto", () => {
    const opcoes = [{ valor: "sim", texto: "Sim", ajuda: "Já foi ao órgão" }, { valor: "nao", texto: "Não" }];
    const { container, rerender } = render(<Escolha legenda="Enviada?" nome="env" valor="sim" aoMudar={vi.fn()} opcoes={opcoes} arranjo="cartoes" />);
    const grade = container.querySelector(".k-form__conjunto > .k-form__opcoes.k-form__opcoes--cartoes")!;
    expect(grade.querySelectorAll(":scope > label.k-escolha.k-escolha--cartao")).toHaveLength(2);
    rerender(<Escolha legenda="Enviada?" nome="env" valor="sim" aoMudar={vi.fn()} opcoes={opcoes} arranjo="fileira" />);
    expect(container.querySelector(".k-form__opcoes")!.className).toBe("k-form__opcoes");
    expect(container.querySelector(".k-escolha--cartao")).toBeNull();
    rerender(<Escolha legenda="Enviada?" nome="env" valor="sim" aoMudar={vi.fn()} opcoes={opcoes} />);
    expect(container.querySelector(".k-form__opcoes")).toBeNull();
    expect(container.querySelectorAll(".k-form__conjunto > label.k-escolha")).toHaveLength(2);
  });
});

describe("Segmentos", () => {
  it("botões com aria-pressed num grupo", () => {
    const escolher = vi.fn();
    render(<Segmentos rotulo="Vista" atual="grafico" aoEscolher={escolher} opcoes={[{ chave: "grafico", rotulo: "Gráfico" }, { chave: "tabela", rotulo: "Tabela", contagem: 4 }]} />);
    screen.getByRole("group", { name: "Vista" });
    expect(screen.getByRole("button", { name: "Gráfico" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Tabela/ }));
    expect(escolher).toHaveBeenCalledWith("tabela");
  });

  it("opção desligada com motivo: aria-disabled e focável, o clique não escolhe, o motivo é a dica do foco", () => {
    const escolher = vi.fn();
    render(<Segmentos rotulo="Período" atual="ano" aoEscolher={escolher} opcoes={[
      { chave: "ano", rotulo: "2026" },
      { chave: "comparar", rotulo: "Comparar com 2025", desligado: true, motivo: "Sem dados de 2025" },
      { chave: "mes", rotulo: "Mês", desligado: true },
    ]} />);
    const comparar = screen.getByRole("button", { name: "Comparar com 2025" });
    expect([comparar.getAttribute("aria-disabled"), comparar.hasAttribute("disabled")]).toEqual(["true", false]);
    comparar.focus();
    expect(document.activeElement).toBe(comparar);                 // continua no Tab
    expect(screen.getByRole("tooltip").textContent).toBe("Sem dados de 2025");
    expect(comparar.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    expect(comparar.closest(".k-dica")).not.toBeNull();
    fireEvent.click(comparar);
    expect(escolher).not.toHaveBeenCalled();
    // sem motivo, segue o disabled nativo, fora do Tab
    const mes = screen.getByRole("button", { name: "Mês" });
    expect([mes.hasAttribute("disabled"), mes.hasAttribute("aria-disabled")]).toEqual([true, false]);
  });
});

describe("Filtros", () => {
  it("o painel abre com o foco na primeira caixa, conta os ligados, limpa e o Esc devolve o foco ao botão", () => {
    const limpar = vi.fn();
    function Teste() {
      const [m, setM] = useState<string[]>(["sinfra"]);
      return <Filtros aoLimpar={limpar} grupos={[{ titulo: "Órgão", marcados: m, aoMudar: setM,
        opcoes: [{ valor: "sinfra", texto: "SINFRA", contagem: 4 }, { valor: "seduc", texto: "SEDUC", contagem: 2 }] }]} />;
    }
    render(<Teste />);
    const botao = screen.getByRole("button", { name: /Filtrar/ });
    expect(botao.textContent).toContain("1 filtro ligado");
    fireEvent.click(botao);
    const painel = screen.getByRole("dialog", { name: "Filtros" });
    expect(document.activeElement).toBe(within(painel).getAllByRole("checkbox")[0]);
    fireEvent.click(within(painel).getByRole("checkbox", { name: /SEDUC/ }));
    expect(botao.textContent).toContain("2 filtros ligados");
    fireEvent.click(within(painel).getByRole("button", { name: "Limpar filtros" }));
    expect(limpar).toHaveBeenCalled();
    fireEvent.keyDown(painel, { key: "Escape" });
    expect(painel.hidden).toBe(true);
    expect(document.activeElement).toBe(botao);
    expect(botao.querySelector("svg")!.innerHTML).toContain("M3 6h18M6 12h12M10 18h4");     // o funil do catálogo
  });

  it("o painel fecha quando o foco sai dele (Tab), e o clique dentro de uma área sem foco não fecha", () => {
    render(<><Filtros aoLimpar={() => {}} grupos={[{ titulo: "Órgão", marcados: [], aoMudar: () => {}, opcoes: [{ valor: "a", texto: "A" }] }]} />
      <button type="button">Depois</button></>);
    fireEvent.click(screen.getByRole("button", { name: /Filtrar/ }));
    const painel = screen.getByRole("dialog", { name: "Filtros" });
    fireEvent.blur(within(painel).getByRole("checkbox"), { relatedTarget: null });
    expect(painel.hidden).toBe(false);
    fireEvent.blur(within(painel).getByRole("checkbox"), { relatedTarget: screen.getByRole("button", { name: "Depois" }) });
    expect(painel.hidden).toBe(true);
  });
});

/** O clique do mouse como o navegador faz: ao apertar, o foco vai para o ancestral focavel mais perto (o <main> da
 *  moldura tem tabIndex -1); ao soltar, o clique, se o alvo ainda estiver na tela. */
function clicarComOMouse(alvo: HTMLElement) {
  fireEvent.mouseDown(alvo);
  act(() => { (alvo.closest<HTMLElement>("input, button, a[href], [tabindex]") ?? document.body).focus(); });
  fireEvent.mouseUp(alvo);
  if (!alvo.closest("[hidden]")) fireEvent.click(alvo);
}

describe("Seletor na beira da tela", () => {
  it("a lista que passaria da beira é presa dentro da tela; a que cabe fica onde a folha a pôs", () => {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const aberta = (left: number, offsetLeft: number) => {
      const { container } = render(<Seletor rotulo="Assunto" opcoes={[{ valor: "a", texto: "Todos" }]} valor="a" aoMudar={() => {}} />);
      vi.spyOn(container.querySelector(".k-seletor")!, "getBoundingClientRect").mockReturnValue({ left, right: left + 120, width: 120 } as DOMRect);
      const lista = container.querySelector<HTMLElement>(".k-lista-solta")!;
      vi.spyOn(lista, "offsetWidth", "get").mockReturnValue(260);
      vi.spyOn(lista, "offsetLeft", "get").mockReturnValue(offsetLeft);
      fireEvent.click(screen.getByRole("button", { name: "Assunto" }));
      const onde = [lista.style.left, lista.style.right];
      cleanup();
      return onde;
    };
    expect(aberta(16, -140)).toEqual(["0px", "auto"]);                        // sairia pela esquerda: começa na margem da página
    expect(aberta(vw - 140, 0)).toEqual([`${-16 - 260 + 140}px`, "auto"]);    // sairia pela direita
    expect(aberta(400, -140)).toEqual(["", ""]);
  });
});

describe("o painel do Filtrar na beira da tela", () => {
  const aberto = (left: number, posicao: "absolute" | "fixed") => {
    const { container } = render(<Filtros aoLimpar={() => {}} grupos={[{ titulo: "Tipo", marcados: [], aoMudar: () => {}, opcoes: [{ valor: "r", texto: "Rodovia" }] }]} />);
    vi.spyOn(container.querySelector(".k-filtros")!, "getBoundingClientRect").mockReturnValue({ left, right: left + 100, width: 100 } as DOMRect);
    const painel = container.querySelector<HTMLElement>(".k-filtros__painel")!;
    painel.style.position = posicao;
    vi.spyOn(painel, "offsetWidth", "get").mockReturnValue(288);
    vi.spyOn(painel, "offsetLeft", "get").mockReturnValue(-188);
    fireEvent.click(screen.getByRole("button", { name: /Filtrar/ }));
    const onde = [painel.style.left, painel.style.right];
    cleanup();
    return onde;
  };
  it("com zoom de 200%, o painel que sairia pela esquerda começa na margem da página", () => {
    expect(aberto(50, "absolute")).toEqual(["-34px", "auto"]);
    expect(aberto(500, "absolute")).toEqual(["", ""]);
  });
  it("no celular, a folha presa ao pé da tela fica como está", () => {
    expect(aberto(50, "fixed")).toEqual(["", ""]);
  });
});

describe("marcar uma opção muda o lugar do gatilho", () => {
  // o gatilho estava em 400 (a lista cabe); com a marca, o texto dele muda, ele cai de linha e vai para `depois`
  const marcar = (peca: (marcados: string[], aoMudar: (v: string[]) => void) => ReactElement, raiz: string, solta: string, offsetLeft: number, depois: number) => {
    let left = 400;
    function Tela() {
      const [marcados, setMarcados] = useState<string[]>([]);
      return peca(marcados, v => { left = v.length ? depois : 400; setMarcados(v); });
    }
    const { container } = render(<Tela />);
    vi.spyOn(container.querySelector(raiz)!, "getBoundingClientRect").mockImplementation(() => ({ left, right: left + 100, width: 100 }) as DOMRect);
    const lista = container.querySelector<HTMLElement>(solta)!;
    vi.spyOn(lista, "offsetWidth", "get").mockReturnValue(288);
    vi.spyOn(lista, "offsetLeft", "get").mockReturnValue(offsetLeft);
    fireEvent.click(container.querySelector(`${raiz} button`)!);
    const onde = [lista.style.left];
    fireEvent.click(screen.getByRole("checkbox", { name: /Rodovia/ }));
    onde.push(lista.style.left);
    fireEvent.click(screen.getByRole("checkbox", { name: /Rodovia/ }));
    onde.push(lista.style.left);
    cleanup();
    return onde;
  };
  const filtros = (marcados: string[], aoMudar: (v: string[]) => void) =>
    <Filtros aoLimpar={() => {}} grupos={[{ titulo: "Tipo", marcados, aoMudar, opcoes: [{ valor: "r", texto: "Rodovia" }] }]} />;
  const seletor = (marcados: string[], aoMudar: (v: string[]) => void) =>
    <Seletor rotulo="Competência" multiplo opcoes={[{ valor: "r", texto: "Rodovia" }]} valor={marcados} aoMudar={v => aoMudar(v as string[])} />;

  it("o painel do Filtrar é preso de novo na tela, ao marcar e ao desmarcar", () => {
    expect(marcar(filtros, ".k-filtros", ".k-filtros__painel", -188, 82)).toEqual(["", "-66px", ""]);
  });
  it("a lista do Seletor também, na beira direita", () => {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    expect(marcar(seletor, ".k-seletor", ".k-lista-solta", 0, vw - 140)).toEqual(["", `${-16 - 288 + 140}px`, ""]);
  });
});

describe("clique no nome da opção, dentro da área de conteúdo da moldura (que aceita foco)", () => {
  it("em Filtros, marca a opção e o painel continua aberto", () => {
    const aoMudar = vi.fn();
    render(<main tabIndex={-1}><Filtros aoLimpar={() => {}} grupos={[{ titulo: "Tipo", marcados: [], aoMudar, opcoes: [{ valor: "r", texto: "Rodovia" }] }]} /></main>);
    fireEvent.click(screen.getByRole("button", { name: /Filtrar/ }));
    clicarComOMouse(screen.getByText("Rodovia"));
    expect(aoMudar).toHaveBeenCalledWith(["r"]);
    expect(screen.getByRole("dialog", { name: "Filtros" }).hidden).toBe(false);
  });

  it("no Seletor de vários, marca a opção e a lista continua aberta; o foco em outro controle ainda fecha", () => {
    const aoMudar = vi.fn();
    render(<main tabIndex={-1}><Seletor rotulo="Competência" multiplo opcoes={[{ valor: "10", texto: "out/2026" }]} valor={[]} aoMudar={aoMudar} />
      <button type="button">Depois</button></main>);
    fireEvent.click(screen.getByRole("button", { name: "Competência" }));
    clicarComOMouse(screen.getByText("out/2026"));
    expect(aoMudar).toHaveBeenCalledWith(["10"]);
    expect(screen.getByRole("group", { name: "Competência" }).hidden).toBe(false);
    act(() => { screen.getByRole("checkbox", { name: "out/2026" }).focus(); });
    act(() => { screen.getByRole("button", { name: "Depois" }).focus(); });
    expect(screen.queryByRole("group", { name: "Competência" })).toBeNull();
  });
});

describe("Soltar e VeuSoltar", () => {
  it("a área de soltar: o input tem o nome; arrastar marca o estado; soltar entrega o arquivo", () => {
    const escolher = vi.fn();
    render(<Soltar rotulo="Anexar certidão" titulo="Anexe a certidão" aoEscolher={escolher} />);
    const input = screen.getByLabelText("Anexar certidão");
    const area = input.closest("label")!;
    fireEvent.dragEnter(area, { dataTransfer: { types: ["Files"], files: [] } });
    expect(area.getAttribute("data-estado")).toBe("arrastando");
    const arquivo = pdf();
    fireEvent.drop(area, { dataTransfer: { types: ["Files"], files: [arquivo, pdf("b.pdf")] } });
    expect(escolher).toHaveBeenCalledWith([arquivo]);
    expect(area.getAttribute("data-estado")).toBeNull();
    fireEvent.change(input, { target: { files: [arquivo] } });
    expect(escolher).toHaveBeenCalledTimes(2);
  });

  it("o pedido como no catálogo: sem título, um span só (__pede __texto); com título, título e texto", () => {
    const { container, rerender } = render(<Soltar rotulo="Anexar" variante="compacta" aoEscolher={() => {}} />);
    expect(container.querySelector(".k-soltar__pede")!.className).toBe("k-soltar__pede k-soltar__texto");
    expect(container.querySelector(".k-soltar__solte")!.className).toBe("k-soltar__solte k-soltar__texto");
    rerender(<Soltar rotulo="Anexar" titulo="Solte os PDFs aqui" aoEscolher={() => {}} />);
    expect(container.querySelector(".k-soltar__pede > .k-soltar__titulo")!.textContent).toBe("Solte os PDFs aqui");
    expect(container.querySelector(".k-soltar__solte")!.className).toBe("k-soltar__solte k-soltar__titulo");
  });

  it("desligada não recebe o que é solto", () => {
    const escolher = vi.fn();
    render(<Soltar rotulo="Anexar" aoEscolher={escolher} desligado />);
    const area = screen.getByLabelText("Anexar").closest("label")!;
    fireEvent.drop(area, { dataTransfer: { types: ["Files"], files: [pdf()] } });
    expect(escolher).not.toHaveBeenCalled();
  });

  it("o véu da página aparece ao arrastar arquivo sobre a janela e entrega o que foi solto", () => {
    const soltar = vi.fn();
    const { container } = render(<VeuSoltar aoSoltar={soltar} />);
    const veu = container.querySelector(".k-soltar--pagina")!;
    expect(veu.getAttribute("aria-hidden")).toBe("true");
    const entra = createEvent.dragEnter(window, { dataTransfer: { types: ["Files"], files: [] } });
    fireEvent(window, entra);
    expect(veu.getAttribute("data-estado")).toBe("arrastando");
    const arquivo = pdf();
    fireEvent(window, createEvent.drop(window, { dataTransfer: { types: ["Files"], files: [arquivo] } }));
    expect(soltar).toHaveBeenCalledWith([arquivo]);
    expect(veu.getAttribute("data-estado")).toBeNull();
  });
});

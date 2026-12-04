import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Abas, Aviso, CabecaPagina, Carregando, CartaoNumero, Chip, Dica, DicaIcone, Falha, Ficha, Fichas, Janela, LinhaGrupo, LinhaVazia,
  MaisAcoes, Numeros, Selo, Tabela, Vazio,
} from "./pecasKit";

afterEach(cleanup);

describe("Janela", () => {
  function Abridor({ presa = false }: { presa?: boolean }) {
    const [aberta, setAberta] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setAberta(true)}>Abrir</button>
        <Janela titulo="Registrar envio" texto="Envio feito por fora" aberta={aberta} aoFechar={() => setAberta(false)} presa={presa}
          largura="media" pe={<button type="button" onClick={() => setAberta(false)}>Salvar</button>}>
          <label>Data<input type="date" /></label>
        </Janela>
      </>
    );
  }

  it("abre como diálogo modal com título e texto, foca o primeiro campo e devolve o foco a quem abriu", () => {
    render(<Abridor />);
    const abrir = screen.getByRole("button", { name: "Abrir" });
    abrir.focus();
    fireEvent.click(abrir);
    const janela = screen.getByRole("dialog", { name: "Registrar envio" });
    expect(janela.getAttribute("aria-modal")).toBe("true");
    expect(janela.hasAttribute("open")).toBe(true);
    expect(janela.className).toBe("k-janela k-janela--media");
    expect(janela.getAttribute("aria-describedby")).toBe(screen.getByText("Envio feito por fora").id);
    expect(document.activeElement).toBe(screen.getByLabelText("Data"));
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(abrir);
  });

  it("Esc fecha; o Tab dá a volta dentro da janela", () => {
    render(<Abridor />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog");
    const fechar = within(janela).getByRole("button", { name: "Fechar" });
    fechar.focus();
    fireEvent.keyDown(fechar, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByLabelText("Data"));
    fireEvent.keyDown(screen.getByLabelText("Data"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(fechar);
    fireEvent.keyDown(janela, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("presa: sem X e o Esc não fecha; só o botão do pé tira", () => {
    render(<Abridor presa />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog");
    expect(janela.className).toContain("k-janela--presa");
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
    fireEvent.keyDown(janela, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("vai para a casca (fora da ilha legada), quando há casca", () => {
    render(<div className="k-casca" data-testid="casca"><div className="ta-legado"><Janela titulo="T" aoFechar={() => {}}>x</Janela></div></div>);
    const janela = screen.getByRole("dialog", { name: "T" });
    expect(janela.parentElement).toBe(screen.getByTestId("casca"));
    expect(janela.closest(".ta-legado")).toBeNull();
  });

  it("focoInicial=\"janela\" foca a própria janela", () => {
    render(<Janela titulo="Lista" aoFechar={() => {}} focoInicial="janela"><button type="button">Item</button></Janela>);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Lista" }));
  });
});

describe("Dica", () => {
  it("liga o gatilho ao texto com aria-describedby e role=tooltip; Esc esconde até o mouse sair", () => {
    render(<Dica texto="desde 14/11"><span tabIndex={0}>Parada</span></Dica>);
    const gatilho = screen.getByText("Parada");
    const dica = screen.getByRole("tooltip");
    expect(gatilho.className).toBe("k-dica__gatilho");
    expect(gatilho.getAttribute("aria-describedby")).toBe(dica.id);
    expect(dica.textContent).toBe("desde 14/11");
    const raiz = gatilho.parentElement!;
    fireEvent.keyDown(gatilho, { key: "Escape" });
    expect(raiz.getAttribute("data-estado")).toBe("escondido");
    fireEvent.mouseLeave(raiz);
    expect(raiz.getAttribute("data-estado")).toBeNull();
  });

  it("o ⓘ tem nome \"Sobre …\" e a dica", () => {
    render(<DicaIcone sobre="o critério" texto="Vence em até 15 dias" />);
    const botao = screen.getByRole("button", { name: "Sobre o critério" });
    expect(botao.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    expect(botao.className).toContain("k-dica__gatilho--icone");
  });
});

describe("Fichas", () => {
  function Filtros() {
    const [fichas, setFichas] = useState([["Obra", "BRT"], ["Órgão", "SINFRA"], ["Situação", "Atrasada"]]);
    return (
      <Fichas aoLimpar={() => setFichas([])}>
        {fichas.map(([r, v]) => <Ficha key={r} rotulo={r} valor={v} aoRemover={() => setFichas(f => f.filter(x => x[0] !== r))} />)}
      </Fichas>
    );
  }

  it("cada ficha remove o seu filtro e o foco passa para a vizinha; Limpar filtros tira todas", async () => {
    render(<Filtros />);
    screen.getByRole("group", { name: "Filtros aplicados" });
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro Órgão SINFRA" }));
    expect(screen.queryByText("SINFRA")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remover o filtro Situação Atrasada" })));
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("uma ficha só: sem Limpar filtros", () => {
    render(<Fichas aoLimpar={() => {}}><Ficha rotulo="Obra" valor="BRT" aoRemover={() => {}} /></Fichas>);
    expect(screen.queryByRole("button", { name: "Limpar filtros" })).toBeNull();
  });

  it("o chip liga com aria-pressed e mostra a contagem; zero fica apagado", () => {
    const alternar = vi.fn();
    render(<><Chip rotulo="Vencidas" contagem={3} ligado aoAlternar={alternar} /><Chip rotulo="Faltando" contagem={0} ligado={false} aoAlternar={() => {}} /></>);
    const ligado = screen.getByRole("button", { name: /^Vencidas/ });
    expect(ligado.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(ligado);
    expect(alternar).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Faltando/ }).className).toContain("k-chip--zero");
  });
});

describe("Selo", () => {
  it.each([
    ["bom", "M5 12.5l4.5 4.5L19 7.5"],
    ["ruim", "M8.5 3h7L21 8.5v7L15.5 21h-7L3 15.5v-7z"],
    ["alerta", "M12 4l9 15.5H3z"],
    ["acao", "M12 7.5v5.5M12 15.8v.2"],
  ] as const)("o tom %s leva o glifo da situação", (tom, traco) => {
    render(<Selo tom={tom}>Texto</Selo>);
    const selo = screen.getByText("Texto");
    expect(selo.className).toBe(`k-selo k-selo--${tom} k-selo--glifo`);
    expect(selo.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(selo.innerHTML).toContain(traco);
  });

  it("Ação tem sempre o glifo; neutro e glifo={false} não têm; pequeno e sem fundo", () => {
    render(<><Selo tom="acao" glifo={false}>Ação</Selo><Selo>Na fila</Selo><Selo tom="info" pequeno glifo={false}>Confira</Selo><Selo tom="bom" semFundo>Em dia</Selo></>);
    expect(screen.getByText("Ação").className).toContain("k-selo--glifo");
    expect(screen.getByText("Na fila").className).toBe("k-selo k-selo--neutro");
    expect(screen.getByText("Confira").className).toBe("k-selo k-selo--info k-selo--pequeno");
    expect(screen.getByText("Confira").querySelector("svg")).toBeNull();
    expect(screen.getByText("Em dia").className).toContain("k-selo--sem-fundo");
  });

  it("o selo que filtra é botão com aria-pressed", () => {
    const filtrar = vi.fn();
    render(<Selo tom="ruim" aoClicar={filtrar} ligado={false}>3 críticas</Selo>);
    const botao = screen.getByRole("button", { name: "3 críticas" });
    expect(botao.getAttribute("aria-pressed")).toBe("false");
    expect(botao.className).toContain("k-selo--botao");
    fireEvent.click(botao);
    expect(filtrar).toHaveBeenCalled();
  });
});

describe("CabecaPagina e Abas", () => {
  it("título com complemento, caminho com voltar e página atual, ações e abas com contador", () => {
    const ir = vi.fn();
    render(
      <CabecaPagina titulo="BRT Cuiabá" complemento="Contrato 12/2025" apoio="Obra em andamento" ir={ir}
        caminho={[{ rotulo: "Obras", para: { tela: "obras" } }, { rotulo: "BRT Cuiabá" }]}
        acoes={<button type="button">Nova medição</button>}
        abas={<Abas rotulo="Seções da obra" atual="medicoes" ir={ir} abas={[
          { chave: "resumo", rotulo: "Resumo", para: { tela: "obras" } },
          { chave: "medicoes", rotulo: "Medições", para: { tela: "obras" }, contagem: 2, tomContagem: "ruim", rotuloContagem: "2 atrasadas" },
        ]} />} />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("BRT Cuiabá Contrato 12/2025");
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    const voltar = within(caminho).getByRole("link", { name: "Obras" });
    fireEvent.click(voltar);
    expect(ir).toHaveBeenCalledWith({ tela: "obras" }, expect.anything());
    expect(within(caminho).getByText("BRT Cuiabá").getAttribute("aria-current")).toBe("page");
    const abas = screen.getByRole("navigation", { name: "Seções da obra" });
    const atual = within(abas).getByRole("link", { name: /Medições/ });
    expect(atual.getAttribute("aria-current")).toBe("page");
    expect(atual.textContent).toBe("Medições22 atrasadas");
    expect(within(atual).getByText("2 atrasadas").className).toBe("k-so-leitor");
    screen.getByRole("button", { name: "Nova medição" });
  });

  it("abas de verdade: role=tab, aria-selected, setas e Home/End escolhem e movem o foco", () => {
    function Teste() {
      const [aba, setAba] = useState<"a" | "b" | "c">("a");
      return <Abas rotulo="Visão" atual={aba} aoEscolher={setAba} idPainel="painel"
        abas={[{ chave: "a", rotulo: "Lista" }, { chave: "b", rotulo: "Mapa" }, { chave: "c", rotulo: "Agenda", contagem: 4 }]} />;
    }
    render(<Teste />);
    screen.getByRole("tablist", { name: "Visão" });
    const lista = screen.getByRole("tab", { name: "Lista" });
    expect(lista.getAttribute("aria-selected")).toBe("true");
    expect(lista.getAttribute("tabindex")).toBe("0");
    expect(lista.getAttribute("aria-controls")).toBe("painel");
    lista.focus();
    fireEvent.keyDown(lista, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Mapa" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Mapa" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^Agenda/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Lista" }));
  });
});

describe("CartaoNumero e Numeros", () => {
  it("rótulo, valor com tom e apoio; carregando desenha o esqueleto com aria-busy", () => {
    const { rerender } = render(<CartaoNumero rotulo="A receber" valor="R$ 1.200,00" tom="ruim" apoio="3 notas" />);
    expect(screen.getByText("R$ 1.200,00").className).toBe("k-numero__valor k-numero__valor--ruim");
    expect(screen.getByText("A receber").parentElement!.className).toBe("k-cartao k-numero");
    rerender(<CartaoNumero rotulo="A receber" valor="R$ 1.200,00" carregando />);
    expect(screen.queryByText("R$ 1.200,00")).toBeNull();
    const cartao = screen.getByText("A receber").parentElement!;
    expect(cartao.getAttribute("aria-busy")).toBe("true");
    expect(cartao.querySelector(".k-esqueleto--numero")).toBeTruthy();
  });

  it("a porta é botão com aria-pressed; a fileira conta as células", () => {
    const abrir = vi.fn();
    render(<Numeros rotulo="Resumo"><CartaoNumero solto={false} rotulo="Vencidas" valor={3} aoClicar={abrir} ligado />
      <CartaoNumero solto={false} rotulo="Em dia" valor={9} /></Numeros>);
    const fileira = screen.getByRole("region", { name: "Resumo" });
    expect(fileira.className).toContain("k-numeros--2");
    const porta = screen.getByRole("button", { name: /Vencidas/ });
    expect(porta.className).toBe("k-numero k-numero--porta");
    expect(porta.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(porta);
    expect(abrir).toHaveBeenCalled();
  });
});

describe("MaisAcoes", () => {
  it("abre com Enter, as setas andam pelos itens, Esc fecha e devolve o foco; item desligado não age", async () => {
    const editar = vi.fn(), cancelar = vi.fn(), arquivar = vi.fn();
    render(<MaisAcoes itens={[
      { rotulo: "Editar", aoEscolher: editar },
      { rotulo: "Arquivar", aoEscolher: arquivar, desligado: true, motivo: "Tem medição aberta" },
      { rotulo: "Cancelar medição", aoEscolher: cancelar, perigo: true, separadorAntes: true },
    ]} />);
    const gatilho = screen.getByRole("button", { name: "Mais ações" });
    expect(gatilho.getAttribute("aria-haspopup")).toBe("menu");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(gatilho, { key: "Enter" });
    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Mais ações" });
    expect(gatilho.getAttribute("aria-controls")).toBe(menu.id);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Editar" })));
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Cancelar medição" }));   // pula o desligado
    screen.getByRole("separator");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(gatilho);
    fireEvent.click(gatilho);
    fireEvent.click(screen.getByRole("menuitem", { name: /Arquivar/ }));
    expect(arquivar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar medição" }));
    expect(cancelar).toHaveBeenCalled();
    expect(screen.getByRole("menu", { hidden: true }).hidden).toBe(true);
  });

  it("o ⋯ só de ícone leva o rótulo como nome; sem item, nada", () => {
    const { container, rerender } = render(<MaisAcoes soIcone rotulo="Mais ações de BRT" itens={[{ rotulo: "Editar", aoEscolher: () => {} }]} />);
    screen.getByRole("button", { name: "Mais ações de BRT" });
    rerender(<MaisAcoes itens={[]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("Tabela, vazio, falha, espera e aviso", () => {
  it("tabela com cabeçalho, linha de grupo e linha vazia", () => {
    render(
      <Tabela rotulo="Medições" colunas={[{ rotulo: "Obra" }, { rotulo: "Valor", num: true }, { rotulo: "Ação", soLeitor: true }]}>
        <tbody>
          <LinhaGrupo nome="Em análise no órgão" contagem={2} nota="há 12 dias" colunas={3} />
          <LinhaVazia colunas={3}>Nenhuma medição neste mês.</LinhaVazia>
        </tbody>
      </Tabela>,
    );
    const tabela = screen.getByRole("table");
    expect(tabela.className).toBe("k-tabela");
    expect(screen.getByRole("columnheader", { name: "Valor" }).className).toBe("k-tabela__num");
    const grupo = screen.getByRole("rowheader", { name: /Em análise no órgão/ });
    expect(grupo.getAttribute("scope")).toBe("rowgroup");
    expect(grupo.getAttribute("colspan")).toBe("3");
    expect(screen.getByText("Nenhuma medição neste mês.").closest("td")!.getAttribute("colspan")).toBe("3");
  });

  it("vazio de filtro traz Limpar filtros", () => {
    const limpar = vi.fn();
    render(<Vazio tipo="filtro" aoLimparFiltros={limpar}>Nada com estes filtros.</Vazio>);
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(limpar).toHaveBeenCalled();
  });

  it("falha é alerta com Tentar novamente; tentando, o botão fica ocupado e não repete", () => {
    const tentar = vi.fn();
    const { rerender } = render(<Falha aoTentar={tentar}><strong>Não foi possível ler as medições.</strong></Falha>);
    screen.getByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(tentar).toHaveBeenCalledTimes(1);
    rerender(<Falha aoTentar={tentar} tentando><strong>Não foi possível ler as medições.</strong></Falha>);
    const botao = screen.getByRole("button", { name: "Tentar novamente" });
    expect(botao.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao);
    expect(tentar).toHaveBeenCalledTimes(1);
  });

  it("carregando: aria-busy e o texto para o leitor de tela", () => {
    render(<Carregando />);
    expect(screen.getByRole("status").textContent).toBe("Carregando…");
    expect(screen.getByRole("status").parentElement!.getAttribute("aria-busy")).toBe("true");
  });

  it("aviso com tom e papel", () => {
    render(<Aviso tom="alerta" titulo="Backup atrasado" papel="status">Último há 3 dias.</Aviso>);
    expect(screen.getByRole("status").className).toBe("k-aviso k-aviso--alerta");
  });
});

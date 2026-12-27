import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Abas, AnuncioCarga, Aviso, CabecaCartao, CabecaPagina, Carregando, EsqueletoLinhas, FIM_DA_CARGA, CartaoNumero, Chip, Dica, DicaIcone, EVENTO_JANELA, Falha, Ficha, Fichas,
  idDaAba, Janela, LinhaGrupo, LinhaVazia, MaisAcoes, Numeros, Pares, Parada, Periodo, Prazo, Selo, Tabela, Trava, Vazio,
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

  it("Esc pede para fechar pelo cancel da <dialog> e o aoFechar decide", () => {
    render(<Abridor />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog");
    fireEvent.keyDown(screen.getByLabelText("Data"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(janela.hasAttribute("open")).toBe(false);
  });

  it("presa: sem X e o Esc não fecha; fechada por fora, reabre; só o botão do pé tira", () => {
    render(<Abridor presa />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog") as HTMLDialogElement;
    expect(janela.className).toContain("k-janela--presa");
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
    // o onCancel segura o Esc: o cancel sai cancelado e a <dialog> nem chega a fechar (nao e' o onClose que reabre)
    const cancelado = vi.fn();
    janela.addEventListener("cancel", ev => cancelado(ev.defaultPrevented));
    const fechou = vi.spyOn(janela, "close");
    fireEvent.keyDown(janela, { key: "Escape" });
    expect(cancelado).toHaveBeenCalledWith(true);
    expect(fechou).not.toHaveBeenCalled();
    fechou.mockRestore();
    expect(janela.hasAttribute("open")).toBe(true);
    janela.close();      // o segundo Esc do Chrome fecha sem cancel
    expect(janela.hasAttribute("open")).toBe(true);
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reaberta depois de um ciclo, a presa ainda reabre quando fechada por fora (o close do navegador chega atrasado)", async () => {
    const original = HTMLDialogElement.prototype.close;
    // como no navegador: o "close" sai depois, quando a <dialog> ja' saiu do DOM e o React nao o ve
    const atrasado = vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      setTimeout(() => this.dispatchEvent(new Event("close")), 0);
    });
    render(<Abridor presa />);
    const abrir = screen.getByRole("button", { name: "Abrir" });
    fireEvent.click(abrir);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Salvar" }));
    await new Promise(r => setTimeout(r, 5));
    atrasado.mockRestore();
    fireEvent.click(abrir);
    const janela = screen.getByRole("dialog") as HTMLDialogElement;
    original.call(janela);   // fechada por fora
    expect(janela.hasAttribute("open")).toBe(true);
  });

  it("a tela que grava e não aceita fechar: fechada por fora (o terceiro Esc do Chrome), a janela volta, com a recusa que chegar", async () => {
    let recusar!: () => void;
    function Gravando() {
      const [aberta, setAberta] = useState(true);
      const [gravando, setGravando] = useState(true);
      recusar = () => setGravando(false);
      return <Janela titulo="Registrar carta" aberta={aberta} aoFechar={() => { if (!gravando) setAberta(false); }}>{!gravando && <p role="alert">Data inválida</p>}</Janela>;
    }
    render(<Gravando />);
    const janela = screen.getByRole("dialog") as HTMLDialogElement;
    act(() => janela.close());
    await waitFor(() => expect(janela.hasAttribute("open")).toBe(true));
    act(() => recusar());
    expect(within(janela).getByRole("alert").textContent).toBe("Data inválida");
    act(() => janela.close());                                     // agora a tela aceita
    expect(screen.queryByRole("dialog")).toBeNull();
    await new Promise(r => setTimeout(r, 5));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // o cancel e o close da janela de dentro chegam, pelo React, tambem a' de fora: fechar a confirmacao levava junto o e-mail escrito
  it("janela dentro de janela: o Esc e o fechamento pelo navegador fecham só a de cima", async () => {
    function Email() {
      const [email, setEmail] = useState(true);
      const [confirmar, setConfirmar] = useState(true);
      return (
        <Janela titulo="E-mail" aberta={email} aoFechar={() => setEmail(false)}>
          <button type="button" onClick={() => setConfirmar(true)}>Enviar</button>
          <Janela titulo="Confirmar" aberta={confirmar} aoFechar={() => setConfirmar(false)}><button type="button">Confirmar e enviar</button></Janela>
        </Janela>
      );
    }
    render(<Email />);
    const abertas = () => screen.queryAllByRole("dialog").map(d => within(d).getAllByRole("heading")[0].textContent);
    fireEvent.keyDown(screen.getByRole("button", { name: "Confirmar e enviar" }), { key: "Escape" });
    expect(abertas()).toEqual(["E-mail"]);
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    act(() => (screen.getByRole("dialog", { name: "Confirmar" }) as HTMLDialogElement).close());
    await new Promise(r => setTimeout(r, 5));
    expect(abertas()).toEqual(["E-mail"]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(abertas()).toEqual([]);
  });

  it("focoAoFechar: aberta sem foco (arrasto), ao fechar o foco vai para o alvo e não para o body", () => {
    function Arrasto() {
      const [aberta, setAberta] = useState(false);
      const alvo = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={alvo}>Anexar</button>
          <span data-testid="soltar" onClick={() => setAberta(true)} />
          <Janela titulo="Anexo" aberta={aberta} aoFechar={() => setAberta(false)} focoAoFechar={() => alvo.current}>
            <input aria-label="Tipo" />
          </Janela>
        </>
      );
    }
    render(<Arrasto />);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(screen.getByTestId("soltar"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Anexar" }));
  });

  it("a Dica dentro da janela: o Esc esconde a dica e não fecha a janela", () => {
    const aoFechar = vi.fn();
    render(<Janela titulo="Com dica" aoFechar={aoFechar}><Dica texto="desde 14/11"><button type="button">Parada</button></Dica></Janela>);
    fireEvent.keyDown(screen.getByRole("button", { name: "Parada" }), { key: "Escape" });
    expect(aoFechar).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").hasAttribute("open")).toBe(true);
    expect(screen.getByRole("button", { name: "Parada" }).parentElement!.getAttribute("data-estado")).toBe("escondido");
  });

  it("avisa a pilha das mensagens ao abrir e ao fechar (EVENTO_JANELA)", () => {
    const ouvinte = vi.fn();
    document.addEventListener(EVENTO_JANELA, ouvinte);
    const { unmount } = render(<Janela titulo="T" aoFechar={() => {}}>x</Janela>);
    expect(ouvinte).toHaveBeenCalledTimes(1);
    unmount();
    expect(ouvinte).toHaveBeenCalledTimes(2);
    document.removeEventListener(EVENTO_JANELA, ouvinte);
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

  it("a última ficha leva o foco ao focoAoEsvaziar; sem ele, ao controle de filtro do cartão (não ao body)", async () => {
    function Uma({ comAlvo }: { comAlvo: boolean }) {
      const [tem, setTem] = useState(true);
      const alvo = useRef<HTMLButtonElement>(null);
      return (
        <section>
          <div className="k-chips"><button type="button" ref={alvo}>Vencidas</button></div>
          <Fichas aoLimpar={() => setTem(false)} focoAoEsvaziar={comAlvo ? () => alvo.current : undefined}>
            {tem && <Ficha rotulo="Obra" valor="BRT" aoRemover={() => setTem(false)} />}
          </Fichas>
        </section>
      );
    }
    const { unmount } = render(<Uma comAlvo />);
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro Obra BRT" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Vencidas" })));
    unmount();
    render(<Uma comAlvo={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro Obra BRT" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Vencidas" })));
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

  it("o neutro com glifo pedido continua sem ícone; o selo-botão sem `ligado` diz aria-pressed=false", () => {
    render(<><Selo glifo>Na fila</Selo><Selo tom="ruim" aoClicar={() => {}}>Vencidas</Selo></>);
    expect(screen.getByText("Na fila").className).toBe("k-selo k-selo--neutro");
    expect(screen.getByText("Na fila").querySelector("svg")).toBeNull();
    expect(screen.getByRole("button", { name: "Vencidas" }).getAttribute("aria-pressed")).toBe("false");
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

  it("caminho de quatro trechos: o voltar é o último com link, o trecho sem link do meio é texto com seta", () => {
    render(<CabecaPagina titulo="Medição 3" caminho={[
      { rotulo: "Obras", para: { tela: "obras" } }, { rotulo: "BRT Cuiabá", para: { tela: "obras" } },
      { rotulo: "Medições" }, { rotulo: "Medição 3" },
    ]} />);
    const trechos = within(screen.getByRole("navigation", { name: "Caminho" })).getAllByRole("listitem");
    expect(trechos.map(t => t.className)).toEqual([
      "k-caminho__trecho", "k-caminho__trecho k-caminho__trecho--volta", "k-caminho__trecho", "k-caminho__trecho",
    ]);
    expect(trechos.map(t => t.querySelectorAll(".k-caminho__seta").length)).toEqual([1, 1, 1, 0]);
    expect(within(trechos[2]).queryByRole("link")).toBeNull();
    expect(trechos[2].getAttribute("aria-current")).toBeNull();
    expect(trechos[3].getAttribute("aria-current")).toBe("page");
    expect(trechos[1].querySelector(".k-caminho__voltar")).toBeTruthy();
  });

  it("abas em tablist expõem o id da aba para o painel (idBase)", () => {
    render(<Abas rotulo="Visão" atual="a" aoEscolher={() => {}} idBase="docs" idPainel="docs-painel"
      abas={[{ chave: "a", rotulo: "Lista" }, { chave: "b", rotulo: "Mapa" }]} />);
    expect(screen.getByRole("tab", { name: "Mapa" }).id).toBe(idDaAba("docs", "b"));
    expect(idDaAba("docs", "b")).toBe("docs-aba-b");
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
    rerender(<CartaoNumero rotulo="A receber" valor="R$ 1.200,00" apoio="3 notas" carregando />);
    expect(screen.queryByText("R$ 1.200,00")).toBeNull();
    const cartao = screen.getByText("A receber").parentElement!;
    expect(cartao.getAttribute("aria-busy")).toBe("true");
    // o kit pinta a barra no lugar do valor (data-estado); as linhas sao as da forma final, e o apoio so' guarda o lugar dele
    expect(cartao.getAttribute("data-estado")).toBe("carregando");
    expect([...cartao.children].map(e => e.className)).toEqual(["k-numero__rotulo", "k-numero__valor", "k-numero__apoio"]);
    expect(screen.getByText("3 notas").style.visibility).toBe("hidden");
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

describe("CartaoNumero que leva a outra tela", () => {
  it("com `para` é link (k-numero--porta), não botão", () => {
    const ir = vi.fn();
    render(<CartaoNumero rotulo="A receber" valor="3" para={{ tela: "obras" }} ir={ir} />);
    const link = screen.getByRole("link", { name: /A receber/ });
    expect(link.className).toBe("k-cartao k-numero k-numero--porta");
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.click(link);
    expect(ir).toHaveBeenCalledWith({ tela: "obras" }, expect.anything());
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
    // o desligado fica no caminho das setas (WAI-ARIA) e o motivo e' a descricao dele
    const desligado = screen.getByRole("menuitem", { name: "Arquivar" });
    expect(document.activeElement).toBe(desligado);
    expect(desligado.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(desligado.getAttribute("aria-describedby")!)!.textContent).toBe("Tem medição aberta");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Cancelar medição" }));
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

  it("desligado: fica no lugar e recebe o foco, mas não abre nem no clique nem no teclado", () => {
    render(<MaisAcoes desligado itens={[{ rotulo: "Editar", aoEscolher: () => {} }]} />);
    const gatilho = screen.getByRole("button", { name: "Mais ações" });
    expect(gatilho.getAttribute("aria-disabled")).toBe("true");
    gatilho.focus();
    expect(document.activeElement).toBe(gatilho);
    fireEvent.click(gatilho);
    fireEvent.keyDown(gatilho, { key: "Enter" });
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("todos desligados: abre com o foco no primeiro e o Esc fecha", async () => {
    render(<MaisAcoes itens={[
      { rotulo: "Editar", aoEscolher: () => {}, desligado: true, motivo: "Medição fechada" },
      { rotulo: "Arquivar", aoEscolher: () => {}, desligado: true },
    ]} />);
    const gatilho = screen.getByRole("button", { name: "Mais ações" });
    fireEvent.keyDown(gatilho, { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Editar" })));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByRole("menu", { hidden: true }).hidden).toBe(true);
    expect(document.activeElement).toBe(gatilho);
  });

  it("na tabela, a lista abre em position: fixed medida pelo gatilho (a rolagem não corta) e vira para cima no pé da tela", () => {
    render(
      <Tabela rotulo="Obras" colunas={[{ rotulo: "Obra" }, { rotulo: "Ações", soLeitor: true }]}>
        <tbody><tr><td>BRT</td><td><MaisAcoes soIcone rotulo="Mais ações de BRT" itens={[{ rotulo: "Editar", aoEscolher: () => {} }]} /></td></tr></tbody>
      </Tabela>,
    );
    const gatilho = screen.getByRole("button", { name: "Mais ações de BRT" });
    const caixa = (top: number) => ({ top, bottom: top + 32, left: 900, right: 932, width: 32, height: 32, x: 900, y: top, toJSON() {} });
    vi.spyOn(gatilho, "getBoundingClientRect").mockReturnValue(caixa(100) as DOMRect);
    fireEvent.click(gatilho);
    const menu = screen.getByRole("menu");
    expect(menu.style.position).toBe("fixed");
    expect(menu.style.top).toBe("140px");      // 100 + 32 + 8 de vao
    expect(menu.style.right).toBe(`${(document.documentElement.clientWidth || window.innerWidth) - 932}px`);
    fireEvent.click(gatilho);
    vi.spyOn(gatilho, "getBoundingClientRect").mockReturnValue(caixa(window.innerHeight - 40) as DOMRect);
    vi.spyOn(menu, "offsetHeight", "get").mockReturnValue(120);
    fireEvent.click(gatilho);
    expect(menu.style.top).toBe("auto");
    expect(menu.style.bottom).toBe("48px");    // 40 de baixo + 8 de vao
  });

  it("a lista que passaria da beira da tela é presa dentro dela, dos dois lados", () => {
    const caixa = (left: number) => ({ top: 100, bottom: 136, left, right: left + 36, width: 36, height: 36, x: left, y: 100, toJSON() {} }) as DOMRect;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
    render(<><MaisAcoes soIcone rotulo="Exportar" itens={[{ rotulo: "Exportar CSV", aoEscolher: () => {} }]} />
      <MaisAcoes soIcone esquerda rotulo="Ações" itens={[{ rotulo: "Redefinir senha", aoEscolher: () => {} }]} /></>);
    vi.spyOn(screen.getByRole("button", { name: "Exportar" }), "getBoundingClientRect").mockReturnValue(caixa(16));
    vi.spyOn(screen.getByRole("button", { name: "Ações" }), "getBoundingClientRect").mockReturnValue(caixa(vw - 60));
    fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
    const exportar = screen.getByRole("menu", { name: "Exportar" });
    expect([exportar.style.left, exportar.style.right]).toEqual(["16px", "auto"]);
    fireEvent.keyDown(exportar, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Ações" }));
    expect(screen.getByRole("menu", { name: "Ações" }).style.left).toBe(`${vw - 16 - 260}px`);
    vi.restoreAllMocks();
  });

  it("numa tabela dentro de uma Janela, a lista é medida pela caixa da janela (o fixed fica preso a ela)", () => {
    render(<Janela titulo="T" aoFechar={() => {}}>
      <Tabela rotulo="Itens" colunas={[{ rotulo: "Item" }, { rotulo: "Ações", soLeitor: true }]}>
        <tbody><tr><td>A</td><td><MaisAcoes soIcone rotulo="Mais ações de A" itens={[{ rotulo: "Editar", aoEscolher: () => {} }]} /></td></tr></tbody>
      </Tabela>
    </Janela>);
    const janela = screen.getByRole("dialog");
    const caixa = (top: number, left: number, bottom: number, right: number) =>
      ({ top, left, bottom, right, width: right - left, height: bottom - top, x: left, y: top, toJSON() {} }) as DOMRect;
    vi.spyOn(janela, "getBoundingClientRect").mockReturnValue(caixa(100, 200, 700, 900));
    const gatilho = screen.getByRole("button", { name: "Mais ações de A" });
    vi.spyOn(gatilho, "getBoundingClientRect").mockReturnValue(caixa(300, 850, 332, 882));
    fireEvent.click(gatilho);
    const menu = screen.getByRole("menu");
    expect(menu.style.position).toBe("fixed");
    expect(menu.style.top).toBe("240px");     // 332 - 100 + 8
    expect(menu.style.right).toBe("18px");    // 900 - 882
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

  it("a coluna só de leitor é a da ação (th.k-tabela__acao); carregando põe aria-busy; a cabeça vai no alto do cartão", () => {
    render(
      <Tabela rotulo="Obras" carregando cabeca={<CabecaCartao titulo="Obras" contagem={4} />}
        colunas={[{ rotulo: "Obra" }, { rotulo: "Ações", soLeitor: true }, { rotulo: "Nota", soLeitor: true, acao: false }]}>
        <tbody />
      </Tabela>,
    );
    expect(screen.getByRole("columnheader", { name: "Ações" }).className).toBe("k-tabela__acao");
    expect(screen.getByRole("columnheader", { name: "Nota" }).className).toBe("");
    expect(screen.getByRole("table").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("region", { name: "Obras" }).firstElementChild!.className).toBe("k-cartao__cabeca");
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

  it("carregando: o leitor de tela ouve o fim quando a última carga sai da tela (#1007)", async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<><Carregando rotulo="Carregando as obras…" /><AnuncioCarga rotulo="Carregando os números…" /></>);
      const regiao = document.getElementById("k-anuncio-carga")!;
      expect(regiao.getAttribute("aria-live")).toBe("polite");
      expect(regiao.getAttribute("role")).toBeNull();
      // uma das cargas terminou: ainda ha' outra na tela, nada e' dito
      rerender(<AnuncioCarga rotulo="Carregando os números…" />);
      act(() => { vi.advanceTimersByTime(200); });
      expect(regiao.textContent).toBe("");
      rerender(<p>pronto</p>);
      act(() => { vi.advanceTimersByTime(200); });
      expect(regiao.textContent).toBe(FIM_DA_CARGA);
      // uma carga nova limpa o aviso anterior
      rerender(<Carregando />);
      expect(regiao.textContent).toBe("");
    } finally { vi.useRealTimers(); }
  });

  it("linhas em esqueleto: a principal, as numéricas à direita e a célula do ato", () => {
    render(<table><EsqueletoLinhas linhas={3} colunas={4} numericas={[2]} acao /></table>);
    const linhas = document.querySelectorAll("tbody tr");
    expect(linhas.length).toBe(3);
    expect(linhas[0].children.length).toBe(5);
    expect(linhas[0].children[0].className).toBe("k-tabela__principal");
    expect(linhas[0].children[2].className).toBe("k-tabela__num");
    expect(linhas[0].children[4].className).toBe("k-tabela__acao");
    expect(document.querySelector("tbody")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("com movimento reduzido o esqueleto não pulsa, também fora da página do kit", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/kit.css`, "utf8");
    const reduz = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduz.slice(0, reduz.indexOf("\n}"))).toMatch(/\.k-esqueleto,[^{]*\[data-estado~="carregando"\][^{]*\{ animation: none !important; \}/);
  });

  it("aviso com tom e papel", () => {
    render(<Aviso tom="alerta" titulo="Backup atrasado" papel="status">Último há 3 dias.</Aviso>);
    expect(screen.getByRole("status").className).toBe("k-aviso k-aviso--alerta");
  });
});

describe("Trava", () => {
  const campo = () => screen.getByLabelText("Nº do ofício") as HTMLInputElement;
  const formulario = (gravando: boolean) => (
    <><Trava fechada={gravando}><label>Nº do ofício<input /></label></Trava><button type="button">Cancelar</button></>
  );
  /** O Chrome tira o foco do campo no instante em que ele se desliga, com o React ainda mexendo na pagina (o jsdom, nao). */
  function comoNoChrome() {
    const escrever = Element.prototype.setAttribute;
    vi.spyOn(HTMLFieldSetElement.prototype, "setAttribute").mockImplementation(function (this: Element, nome: string, valor: string) {
      if (nome === "disabled" && this.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      escrever.call(this, nome, valor);
    });
  }
  afterEach(() => vi.restoreAllMocks());

  it("desliga os campos enquanto grava e, na recusa, devolve o foco a quem o tinha", () => {
    comoNoChrome();
    const { rerender } = render(formulario(false));
    campo().focus();
    rerender(formulario(true));
    expect(campo().matches(":disabled")).toBe(true);
    expect(document.activeElement).toBe(document.body);
    rerender(formulario(false));
    expect(campo().matches(":disabled")).toBe(false);
    expect(document.activeElement).toBe(campo());
  });

  it("quem estava em outro lugar, ou foi para ele no meio, fica onde está", () => {
    comoNoChrome();
    const { rerender } = render(formulario(false));
    const gravar = () => { rerender(formulario(true)); rerender(formulario(false)); };
    gravar();
    expect(document.activeElement).toBe(document.body);
    act(() => campo().focus());
    act(() => campo().blur());                          // saiu do campo antes de gravar
    gravar();
    expect(document.activeElement).toBe(document.body);
    act(() => campo().focus());
    rerender(formulario(true));
    act(() => screen.getByRole("button", { name: "Cancelar" }).focus());
    rerender(formulario(false));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
    gravar();                                           // o campo de antes nao puxa o foco numa gravacao seguinte
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
  });
});

describe("CabecaCartao, Pares, Prazo e Parada", () => {
  it("a cabeça do cartão: título com contador, apoio, ações que esticam e a linha de baixo", () => {
    render(<CabecaCartao titulo="Certidões" id="cert-t" nivel={3} contagem={2} tomContagem="ruim" rotuloContagem="2 vencidas" apoio="Das 4 empresas"
      acoes={<button type="button">Anexar</button>} esticar linha={<span>fichas</span>} />);
    const titulo = screen.getByRole("heading", { level: 3, name: /Certidões/ });
    expect(titulo.id).toBe("cert-t");
    expect(titulo.className).toBe("k-titulo-cartao");
    expect(screen.getByText("2 vencidas").className).toBe("k-so-leitor");
    expect(screen.getByRole("button", { name: "Anexar" }).parentElement!.className).toBe("k-cartao__acoes k-cartao__acoes--esticar");
    expect(screen.getByText("fichas").parentElement!.className).toBe("k-cartao__linha");
  });

  it("pares em <dl>: duas colunas, o largo ocupa a linha e o vazio vira —", () => {
    const { container } = render(<Pares colunas={2} pares={[
      { rotulo: "CNPJ", valor: "00.000.000/0001-00", num: true }, { rotulo: "Observação", valor: "", largo: true },
    ]} />);
    const dl = container.querySelector("dl")!;
    expect(dl.className).toBe("k-pares k-pares--2");
    expect(screen.getByText("00.000.000/0001-00").className).toBe("k-pares__valor k-num");
    expect(screen.getByText("Observação").parentElement!.className).toBe("k-pares__par k-pares__par--largo");
    expect(screen.getByText("—").className).toBe("k-vazio-valor");
  });

  it("prazo em selo (com glifo) ou em texto (só alerta e ruim com cor)", () => {
    render(<><Prazo tom="ruim">Venceu há 3 dias</Prazo><Prazo texto tom="alerta">vence em 5 dias</Prazo><Prazo texto tom="bom">vence em 40 dias</Prazo></>);
    expect(screen.getByText("Venceu há 3 dias").className).toBe("k-selo k-selo--ruim k-selo--pequeno k-selo--glifo k-prazo");
    expect(screen.getByText("vence em 5 dias").className).toBe("k-prazo k-prazo--texto k-prazo--alerta");
    expect(screen.getByText("vence em 40 dias").className).toBe("k-prazo k-prazo--texto");
  });

  it("parada: dias no tom, apoio; sem data é anel vazio; nada é —", () => {
    render(<><Parada dias="12 dias" tom="ruim" apoio="prazo do órgão venceu em 01/08" apoioRuim /><Parada dias="?" semData tom="ruim" /><Parada nada apoio="x" /></>);
    expect(screen.getByText("12 dias").parentElement!.className).toBe("k-parada k-parada--ruim");
    expect(screen.getByText("prazo do órgão venceu em 01/08").className).toBe("k-parada__apoio k-parada__apoio--ruim");
    expect(screen.getByText("?").parentElement!.className).toBe("k-parada k-parada--sem-data");
    expect(screen.getByText("—").parentElement!.className).toBe("k-parada k-parada--nada");
    expect(screen.queryByText("x")).toBeNull();
  });
});

describe("Periodo", () => {
  it("periodo: o valor entre os passos; o passo sem destino fica desligado", () => {
    const anterior = vi.fn();
    render(<Periodo rotulo="Ano" valor="2025" anterior={{ rotulo: "Ano anterior" }} proximo={{ rotulo: "Próximo ano", aoIr: anterior }} />);
    const grupo = screen.getByRole("group", { name: "Ano" });
    expect(grupo.className).toBe("k-periodo");
    expect(within(grupo).getByText("2025").className).toBe("k-periodo__valor");
    expect((within(grupo).getByRole("button", { name: "Ano anterior" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(grupo).getByRole("button", { name: "Próximo ano" }));
    expect(anterior).toHaveBeenCalledTimes(1);
  });
});

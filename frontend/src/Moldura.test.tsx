import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marcarSessao } from "./adiantar";
import type { Usuario } from "./Login";
import Moldura, { iniciais } from "./Moldura";
import { abasDe, itemAceso, paraDoItem } from "./menuMoldura";
import { useRascunho } from "./rascunho";
import type { Rota } from "./rota";

// A moldura do kit (03/12/2026): menu de oito itens em quatro grupos, topo com busca, sino e avatar, aviso de endereco
// fora do perfil e faixa da instalacao. Nomes de pessoa ficticios, pelo papel.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// as permissoes que /api/auth/eu informa (backend/app/permissoes.py)
const PERMISSOES: Record<string, string[]> = {
  admin: ["administrar", "editar_cadastros", "editar_config_fiscal", "ver_licitacoes", "ver_paineis", "ver_siga"],
  engenharia: ["editar_cadastros", "ver_paineis", "ver_siga"],
  diretoria: ["ver_paineis", "ver_siga"],
};
const NOMES: Record<string, string> = { admin: "Administração de Exemplo", engenharia: "Engenharia de Exemplo", diretoria: "Diretoria de Exemplo" };
const usuarioDe = (perfil: string): Usuario =>
  ({ id: 1, nome: NOMES[perfil], email: "exemplo@exemplo.invalid", perfil, permissoes: PERMISSOES[perfil] } as Usuario);

/** Janela larga (>= 1280 px: o menu fixo e recolhivel) ou estreita (a gaveta): o jsdom nao tem matchMedia. */
function janela(larga: boolean) {
  window.matchMedia = ((consulta: string) => ({
    matches: consulta.includes("min-width: 1280px") ? larga : false, media: consulta, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

/** O servidor de mentira: sino vazio, conta Microsoft conectada, a saida confirmada. */
function servidor(extra: Record<string, unknown> = {}) {
  api.mockImplementation((url: string) => {
    if (url in extra) {
      const r = extra[url];
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    }
    if (url === "/api/sino") return Promise.resolve({ itens: [] });
    if (url === "/api/correio/status") return Promise.resolve({ configurado: true, conectado: true });
    return Promise.resolve({});
  });
}

function montar(perfil = "engenharia", props: { rota?: Rota; aviso?: string | null; aoFecharAviso?: () => void; copia?: boolean } = {}) {
  const ir = vi.fn();
  const r = render(
    <><button>antes</button>
      <Moldura usuario={usuarioDe(perfil)} rota={props.rota ?? { tela: "inicio" }} ir={ir} aviso={props.aviso}
        aoFecharAviso={props.aoFecharAviso} copia={props.copia}><p>Conteúdo da página</p></Moldura></>,
  );
  return { ...r, ir, raiz: r.container.querySelector(".k-casca") as HTMLElement };
}
const menu = () => within(screen.getByRole("navigation", { name: "Páginas", hidden: true }));

describe("Moldura", () => {
  beforeEach(() => { janela(true); servidor(); try { localStorage.clear(); } catch { /* sem armazenamento */ } });
  afterEach(() => { cleanup(); api.mockReset(); });

  it("a raiz e' a casca do kit sob a identidade TA; a pagina entra em main#conteudo", () => {
    const { raiz } = montar();
    expect(raiz.classList.contains("k-pagina")).toBe(true);
    expect(raiz.classList.contains("ta")).toBe(true);
    expect(raiz.getAttribute("data-identidade")).toBe("ta");
    const principal = screen.getByRole("main");
    expect(principal.id).toBe("conteudo");
    expect(within(principal).getByText("Conteúdo da página")).toBeTruthy();
  });

  it("o menu tem oito itens em quatro grupos; cada perfil ve os seus", () => {
    const itens = (perfil: string) => {
      const { unmount } = montar(perfil);
      const r = { links: menu().getAllByRole("link", { hidden: true }).map(l => l.textContent), grupos: menu().getAllByRole("heading", { hidden: true }).map(h => h.textContent) };
      unmount();
      return r;
    };
    expect(itens("admin")).toEqual({ links: ["Início", "Medições", "Obras", "SIGA", "Documentos", "Financeiro", "Licitações", "Administração"],
      grupos: ["Operação", "Gestão", "Sistema"] });
    // engenharia e diretoria: os mesmos seis (a diretoria so' nao ve botao de gravar, dentro das telas)
    const seis = ["Início", "Medições", "Obras", "SIGA", "Documentos", "Financeiro"];
    expect(itens("engenharia")).toEqual({ links: seis, grupos: ["Operação", "Gestão"] });
    expect(itens("diretoria")).toEqual({ links: seis, grupos: ["Operação", "Gestão"] });
  });

  it("o item da pagina aberta fica aceso, tambem abaixo dele (a medicao acende Medicoes)", () => {
    montar("engenharia", { rota: { tela: "medicao", obra: 7, id: 70 } });
    expect(menu().getByRole("link", { name: "Medições" }).getAttribute("aria-current")).toBe("page");
    expect(menu().getAllByRole("link").filter(l => l.getAttribute("aria-current"))).toHaveLength(1);
    expect(menu().getByRole("link", { name: "Obras" }).getAttribute("href")).toBe("/obras");
  });

  it("no computador o botao recolhe e abre o menu, guarda a escolha e liga a dica com o nome", () => {
    const { raiz } = montar();
    const botao = screen.getByRole("button", { name: "Recolher o menu" });
    expect(botao.hasAttribute("aria-expanded")).toBe(false);
    expect(document.querySelector(".k-dica__texto")!.hasAttribute("hidden")).toBe(true);
    fireEvent.click(botao);
    expect(raiz.classList.contains("k-casca--recolhido")).toBe(true);
    expect(localStorage.getItem("menu-lateral-ta")).toBe("recolhido");
    expect(botao.getAttribute("aria-label")).toBe("Abrir o menu");
    expect(document.querySelector(".k-dica__texto")!.hasAttribute("hidden")).toBe(false);
    fireEvent.click(botao);
    expect(localStorage.getItem("menu-lateral-ta")).toBe("aberto");
    expect(raiz.classList.contains("k-casca--recolhido")).toBe(false);
  });

  it("recolher e abrir deslizam so' o conteudo do menu, e so' no clique (#1004, item 8)", () => {
    const { raiz } = montar();
    expect(raiz.classList.contains("k-casca--trocando")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Recolher o menu" }));
    expect(raiz.classList.contains("k-casca--trocando")).toBe(true);
    // a animacao de um filho nao encerra a do menu
    fireEvent.animationEnd(document.querySelector(".k-menu__marca")!);
    expect(raiz.classList.contains("k-casca--trocando")).toBe(true);
    fireEvent.animationEnd(document.querySelector(".k-casca__lateral > .k-menu")!);
    expect(raiz.classList.contains("k-casca--trocando")).toBe(false);
  });

  it("a escolha guardada vale na proxima vez", () => {
    localStorage.setItem("menu-lateral-ta", "recolhido");
    const { raiz } = montar();
    expect(raiz.classList.contains("k-casca--recolhido")).toBe(true);
    expect(screen.getByRole("button", { name: "Abrir o menu" })).toBeTruthy();
    expect(raiz.classList.contains("k-casca--trocando")).toBe(false);
  });

  it("abaixo de 1280 px o menu e' gaveta: abre com o foco no primeiro item; Esc, X e veu fecham e devolvem o foco", () => {
    janela(false);
    const { raiz } = montar();
    const botao = screen.getByRole("button", { name: "Abrir o menu" });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(botao);
    expect(raiz.getAttribute("data-estado")).toBe("aberto");
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    expect(botao.getAttribute("aria-label")).toBe("Fechar o menu");
    expect(document.activeElement?.textContent).toBe("Início");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(raiz.hasAttribute("data-estado")).toBe(false);
    expect(document.activeElement).toBe(botao);
    fireEvent.click(botao);
    fireEvent.click(document.querySelector(".k-menu__fechar")!);
    expect(raiz.hasAttribute("data-estado")).toBe(false);
    fireEvent.click(botao);
    fireEvent.click(document.querySelector(".k-veu")!);
    expect(raiz.hasAttribute("data-estado")).toBe(false);
    // navegar pela gaveta a fecha
    fireEvent.click(botao);
    fireEvent.click(menu().getByRole("link", { name: "Obras" }), { button: 0 });
    expect(raiz.hasAttribute("data-estado")).toBe(false);
  });

  it("a gaveta prende o foco: Tab e Shift Tab dão a volta nela, a página atrás fica inerte, e o foco volta ao botão ao fechar", () => {
    janela(false);
    const { raiz } = montar();
    const botao = screen.getByRole("button", { name: "Abrir o menu" });
    const principal = raiz.querySelector(".k-casca__principal")!;
    expect(principal.hasAttribute("inert")).toBe(false);
    fireEvent.click(botao);
    expect(principal.hasAttribute("inert")).toBe(true);
    const lateral = raiz.querySelector(".k-casca__lateral")!;
    const focaveis = [...lateral.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
    const [primeiro, ultimo] = [focaveis[0], focaveis[focaveis.length - 1]];
    expect(primeiro.getAttribute("aria-label")).toBe("Lotufo, ir para a Início");
    // do ultimo item, o Tab volta para a marca; da marca, o Shift Tab vai para o ultimo item
    ultimo.focus();
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(false);          // o navegador nao anda: a gaveta move
    expect(document.activeElement).toBe(primeiro);
    expect(fireEvent.keyDown(document, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ultimo);
    // no meio da gaveta o Tab segue o navegador
    focaveis[1].focus();
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(true);
    // o foco que escapou (um clique na pagina) volta pela ponta da vez
    screen.getByRole("button", { name: "antes" }).focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(primeiro);
    // navegar pela gaveta a fecha, e o foco, que estava no item, volta ao botao do menu
    fireEvent.click(menu().getByRole("link", { name: "Obras" }), { button: 0 });
    expect(raiz.hasAttribute("data-estado")).toBe(false);
    expect(principal.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(botao);
    // o X tambem devolve o foco
    fireEvent.click(botao);
    fireEvent.click(lateral.querySelector(".k-menu__fechar")!);
    expect(document.activeElement).toBe(botao);
  });

  it("fechar a gaveta pelo véu devolve o foco ao botão do menu, mesmo com o véu focado (o Chrome o foca no clique)", () => {
    janela(false);
    const { raiz } = montar();
    const botao = screen.getByRole("button", { name: "Abrir o menu" });
    fireEvent.click(botao);
    const veu = raiz.querySelector<HTMLButtonElement>(".k-veu")!;
    veu.focus();
    expect(document.activeElement).toBe(veu);
    fireEvent.click(veu);
    expect(raiz.hasAttribute("data-estado")).toBe(false);
    expect(document.activeElement).toBe(botao);
  });

  it("com a janela “Sessão expirada” aberta por cima da gaveta, o Tab e o Esc são da janela", () => {
    janela(false);
    const ir = vi.fn();
    const sessao = (
      <dialog open aria-label="Sessão expirada">
        <input aria-label="E-mail" /><input aria-label="Senha" /><button type="button">Entrar</button>
      </dialog>
    );
    const { container, rerender } = render(
      <Moldura usuario={usuarioDe("engenharia")} rota={{ tela: "inicio" }} ir={ir}><p>Conteúdo da página</p></Moldura>,
    );
    const raiz = container.querySelector(".k-casca") as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "Abrir o menu" }));
    expect(raiz.getAttribute("data-estado")).toBe("aberto");
    // a leitura de fundo levou 401: a janela abre com a gaveta ainda aberta
    rerender(<Moldura usuario={usuarioDe("engenharia")} rota={{ tela: "inicio" }} ir={ir} janela={sessao}><p>Conteúdo da página</p></Moldura>);
    const senha = screen.getByRole("textbox", { name: "Senha" });
    senha.focus();
    // o Tab no meio da janela segue o navegador: a gaveta nao o cancela nem leva o foco para a marca
    expect(fireEvent.keyDown(senha, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(senha, { key: "Tab", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(senha);
    // o Esc tambem e' da janela: a gaveta atras continua aberta, e o foco fica na janela
    fireEvent.keyDown(senha, { key: "Escape" });
    expect(raiz.getAttribute("data-estado")).toBe("aberto");
    expect(document.activeElement).toBe(senha);
  });

  it("abaixo de 1280 px a busca abre na fileira sob a barra, com o foco no campo; Esc fecha e volta a' lupa", () => {
    janela(false);
    montar();
    expect(screen.queryByRole("combobox")).toBeNull();
    const lupa = screen.getByRole("button", { name: "Abrir a busca" });
    fireEvent.click(lupa);
    expect(lupa.getAttribute("aria-expanded")).toBe("true");
    const campo = screen.getByRole("combobox");
    expect(document.activeElement).toBe(campo);
    expect(campo.closest(".k-busca")!.classList.contains("k-busca--linha")).toBe(true);
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(lupa);
  });

  it("no computador a busca fica na barra; Ctrl K e \"/\" levam a ela, de qualquer lugar", () => {
    montar();
    const campo = screen.getByRole("combobox");
    expect(campo.closest(".k-busca")!.classList.contains("k-busca--topo")).toBe(true);
    const antes = screen.getByRole("button", { name: "antes" });
    antes.focus();
    fireEvent.keyDown(antes, { key: "/" });
    expect(document.activeElement).toBe(campo);
    antes.focus();
    fireEvent.keyDown(antes, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(campo);
  });

  /** Tecla num elemento qualquer; devolve se o atalho a tomou (preventDefault). */
  function apertar(alvo: Element, init: KeyboardEventInit): boolean {
    const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    alvo.dispatchEvent(ev);
    return ev.defaultPrevented;
  }

  it("dentro de campo de texto \"/\" e' texto; com uma janela aberta, o atalho nao age", () => {
    montar();
    const area = document.createElement("textarea");
    document.body.append(area);
    const janelaAberta = document.createElement("dialog");
    try {
      expect(apertar(area, { key: "/" })).toBe(false);
      expect(apertar(area, { key: "k", ctrlKey: true })).toBe(true);
      janelaAberta.setAttribute("open", "");
      document.body.append(janelaAberta);
      expect(apertar(document.body, { key: "k", ctrlKey: true })).toBe(false);
    } finally {
      area.remove(); janelaAberta.remove();
    }
  });

  it("no Mac o atalho e' so' o Cmd K (o Ctrl K apaga a linha no campo de texto); com Shift ou Alt a tecla e' do navegador", () => {
    montar();
    const area = document.createElement("textarea");
    document.body.append(area);
    const plataforma = Object.getOwnPropertyDescriptor(navigator, "platform");
    try {
      expect(apertar(area, { key: "k", ctrlKey: true, shiftKey: true })).toBe(false);     // Ctrl Shift K: console do Firefox
      expect(apertar(area, { key: "k", ctrlKey: true, altKey: true })).toBe(false);
      expect(apertar(area, { key: "k", metaKey: true })).toBe(false);                     // fora do Mac, a tecla do sistema
      Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
      expect(apertar(area, { key: "k", ctrlKey: true })).toBe(false);
      expect(apertar(area, { key: "k", metaKey: true, ctrlKey: true })).toBe(false);
      expect(apertar(area, { key: "k", metaKey: true })).toBe(true);
      expect(document.activeElement).toBe(screen.getByRole("combobox"));
    } finally {
      if (plataforma) Object.defineProperty(navigator, "platform", plataforma);
      else delete (navigator as unknown as Record<string, unknown>).platform;
      area.remove();
    }
  });

  it("Esc na busca do topo, com a lista fechada, devolve o foco a quem o tinha antes do atalho", () => {
    montar();
    const campo = screen.getByRole("combobox");
    const antes = screen.getByRole("button", { name: "antes" });
    antes.focus();
    fireEvent.keyDown(antes, { key: "/" });
    expect(document.activeElement).toBe(campo);
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(document.activeElement).toBe(antes);
  });

  it("a diretoria nao tem sino; quem envia tem", async () => {
    montar("diretoria");
    expect(screen.queryByRole("button", { name: /notificações/i })).toBeNull();
    cleanup();
    montar("engenharia");
    expect(await screen.findByRole("button", { name: "Sem notificações" })).toBeTruthy();
  });

  it("o avatar abre Minha conta e Sair, com o nome e o perfil; Esc fecha", () => {
    const { ir } = montar("admin");
    const botao = screen.getByRole("button", { name: /Administração de Exemplo, Administração: abrir o menu da conta/ });
    expect(within(botao).getByText("AE")).toBeTruthy();
    fireEvent.click(botao);
    const conta = screen.getByRole("menu", { name: "Conta" });
    expect(within(conta).getByText("Administração", { selector: ".k-avatar__perfil" })).toBeTruthy();
    fireEvent.click(within(conta).getByRole("menuitem", { name: "Minha conta" }), { button: 0 });
    expect(ir).toHaveBeenCalledWith({ tela: "conta" }, expect.objectContaining({ menu: true }));
    expect(conta.hasAttribute("hidden")).toBe(true);
    fireEvent.click(botao);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(conta.hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(botao);
  });

  it("Sair espera o servidor confirmar; sem confirmacao, diz isso e continua logado", async () => {
    servidor({ "/api/auth/logout": new Error("rede") });
    montar();
    fireEvent.click(screen.getByRole("button", { name: /abrir o menu da conta/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Não foi possível sair: o servidor não confirmou.");
    expect(screen.getByRole("menuitem", { name: "Sair" }).hasAttribute("aria-busy")).toBe(false);
  });

  it("Sair confirmado: o endereço volta para '/' antes de recarregar (quem entra depois cai na própria Início)", async () => {
    const real = window.location;
    const ordem: string[] = [];
    marcarSessao();
    const recarregar = vi.fn(() => { ordem.push(`reload ${real.pathname}`); });
    window.history.replaceState(null, "", "/obras/7/medicoes/3");
    vi.spyOn(window, "location", "get").mockReturnValue({ get pathname() { return real.pathname; }, reload: recarregar } as unknown as Location);
    try {
      servidor();
      montar();
      fireEvent.click(screen.getByRole("button", { name: /abrir o menu da conta/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
      await waitFor(() => expect(recarregar).toHaveBeenCalled());
      expect(ordem).toEqual(["reload /"]);
      expect(localStorage.getItem("dashboard:sessao-valeu-em")).toBeNull();      // a página do Entrar não adianta nada (adiantar.ts)
      expect(api).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    } finally {
      vi.restoreAllMocks();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Sair com rascunho pergunta ANTES do logout: recusar fica logado e na tela; aceitar sai sem a caixa do navegador", async () => {
    const real = window.location;
    const recarregar = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ get pathname() { return real.pathname; }, reload: recarregar } as unknown as Location);
    const confirmar = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    function ComRascunho() { useRascunho(true); return null; }
    try {
      servidor();
      render(<Moldura usuario={usuarioDe("engenharia")} rota={{ tela: "inicio" }} ir={vi.fn()}><ComRascunho /></Moldura>);
      fireEvent.click(screen.getByRole("button", { name: /abrir o menu da conta/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
      expect(confirmar).toHaveBeenCalledTimes(1);
      expect(api).not.toHaveBeenCalledWith("/api/auth/logout", expect.anything());
      fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
      await waitFor(() => expect(recarregar).toHaveBeenCalled());
      expect(api).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
      // o recarregar nao pergunta de novo pela caixa "sair do site?" do navegador
      const fechar = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(fechar);
      expect(fechar.defaultPrevented).toBe(false);
    } finally {
      vi.restoreAllMocks();
      window.history.replaceState(null, "", "/");
    }
  });

  it("a janela que o App passa (Sessão expirada) fica dentro da raiz, depois da página, que continua montada", () => {
    const r = render(
      <Moldura usuario={usuarioDe("engenharia")} rota={{ tela: "inicio" }} ir={vi.fn()} janela={<dialog open aria-label="Sessão expirada" />}>
        <p>Conteúdo da página</p>
      </Moldura>,
    );
    const raiz = r.container.querySelector(".k-casca")!;
    expect(raiz.lastElementChild!.matches("dialog[aria-label='Sessão expirada']")).toBe(true);
    expect(screen.getByText("Conteúdo da página")).toBeTruthy();
  });

  it("conta Microsoft configurada e nao conectada: o ponto no avatar e a linha em Minha conta (so' quem envia)", async () => {
    servidor({ "/api/correio/status": { configurado: true, conectado: false } });
    montar();
    const botao = await screen.findByRole("button", { name: /conta Microsoft: não conectada/ });
    expect(botao.querySelector(".k-contador--ponto")!.hasAttribute("hidden")).toBe(false);
    fireEvent.click(botao);
    expect(screen.getByText("Conta Microsoft: não conectada")).toBeTruthy();
    cleanup(); api.mockClear();
    montar("diretoria");
    await act(async () => {});
    expect(api.mock.calls.map(c => c[0])).not.toContain("/api/correio/status");
  });

  it("o aviso azul de endereco fora do perfil aparece no alto da pagina e fecha no X", () => {
    const aoFecharAviso = vi.fn();
    montar("engenharia", { aviso: "Acesso restrito à Administração.", aoFecharAviso });
    const aviso = screen.getByRole("status");
    expect(aviso.classList.contains("k-aviso--info")).toBe(true);
    expect(aviso.textContent).toBe("Acesso restrito à Administração.");
    expect(aviso.parentElement).toBe(screen.getByRole("main"));
    fireEvent.click(within(aviso).getByRole("button", { name: "Fechar o aviso" }));
    expect(aoFecharAviso).toHaveBeenCalled();
  });

  it("instalacao nao autorizada: a faixa vermelha presa ao pe e a folga da casca", async () => {
    const { raiz } = montar("engenharia", { copia: true });
    expect(raiz.classList.contains("k-casca--com-faixa")).toBe(true);
    expect(screen.getByText("Instalação não autorizada: envio de e-mail e sincronização com o RM desligados.").getAttribute("role")).toBe("alert");
    await waitFor(() => expect(api).toHaveBeenCalled());
  });
});

describe("menu da moldura", () => {
  it("iniciais do avatar: primeira letra do primeiro e do ultimo nome", () => {
    expect(iniciais("Admin Exemplo")).toBe("AE");
    expect(iniciais("Engenharia de Exemplo")).toBe("EE");
    expect(iniciais("Sozinho")).toBe("S");
  });

  it("cada rota acende o item da area dela; Avisos, Ancoras e Minha conta nao acendem nada", () => {
    expect(itemAceso({ tela: "obra", id: 7, aba: "ficha" })).toBe("obras");
    expect(itemAceso({ tela: "medicoes", aba: "12-meses" })).toBe("medicoes");
    expect(itemAceso({ tela: "notas-envio", id: 3 })).toBe("medicoes");
    expect(itemAceso({ tela: "documentos", pagina: "garantias" })).toBe("documentos");
    expect(itemAceso({ tela: "financeiro", aba: "fechamento" })).toBe("financeiro");
    expect(itemAceso({ tela: "licitacoes-fontes" })).toBe("licitacoes");
    expect(itemAceso({ tela: "admin" })).toBe("administracao");
    expect(itemAceso({ tela: "avisos" })).toBeNull();
    expect(itemAceso({ tela: "ancoras-docusign" })).toBeNull();
    expect(itemAceso({ tela: "conta" })).toBeNull();
  });

  it("as abas provisorias da pagina antiga: a area com varias paginas, com a aba acesa", () => {
    // Medicoes tem as tres vistas como abas da propria pagina, no kit (#925): sem abas provisorias
    expect(abasDe({ tela: "medicoes", aba: "mes" })).toBeNull();
    expect(paraDoItem("medicoes", "diretoria")).toEqual({ tela: "medicoes", aba: "mes" });
    expect(paraDoItem("medicoes", "engenharia")).toEqual({ tela: "medicoes" });
    // Documentos (docs/adr/0028) tem as tres abas dentro da pagina, no kit: sem a fileira provisoria
    expect(abasDe({ tela: "documentos" })).toBeNull();
    expect(abasDe({ tela: "documentos", pagina: "garantias" })).toBeNull();
    // Licitacoes (docs/adr/0030) tem as quatro abas dentro da pagina, no kit: sem a fileira provisoria
    expect(abasDe({ tela: "licitacoes-favoritas" })).toBeNull();
    // o Financeiro (docs/adr/0023) tem as abas Em aberto e Fechamento dentro da pagina, no kit: sem a fileira provisoria
    expect(abasDe({ tela: "financeiro" })).toBeNull();
    // a area de uma pagina so' e o objeto dentro da area nao tem abas
    expect(abasDe({ tela: "obras" })).toBeNull();
    expect(abasDe({ tela: "documentos-empresa", id: 2 })).toBeNull();
  });
});

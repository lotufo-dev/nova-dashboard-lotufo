import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CascaNova from "./CascaNova";
import type { Usuario } from "./Login";
import { menuDe, paginasDe, ROTULO, type ItemMenu } from "./navegacao";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// as permissoes que /api/auth/eu informa (backend/app/permissoes.py)
const PERMISSOES: Record<string, string[]> = {
  admin: ["administrar", "editar_cadastros", "editar_config_fiscal", "ver_licitacoes", "ver_paineis", "ver_siga"],
  engenharia: ["editar_cadastros", "ver_paineis", "ver_siga"],
  diretoria: ["ver_paineis", "ver_siga"],
};
const usuarioDe = (perfil: string): Usuario => ({ id: 1, nome: "Mariana Albuquerque Teixeira", email: "m@lotufo.com", perfil, permissoes: PERMISSOES[perfil] } as Usuario);

/** Janela larga (>= 1280 px, o menu fixo e recolhivel) ou estreita (a gaveta): o jsdom nao tem matchMedia. */
function janela(larga: boolean) {
  window.matchMedia = ((consulta: string) => ({
    matches: consulta.includes("min-width: 1280px") ? larga : false, media: consulta, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function montar(perfil = "admin", marcado: ItemMenu | null = "inicio", ir = vi.fn()) {
  const r = render(<CascaNova usuario={usuarioDe(perfil)} marcado={marcado} ir={ir}><p>Conteúdo da página</p></CascaNova>);
  return { ...r, ir, raiz: r.container.querySelector(".ta") as HTMLElement };
}
const menu = () => within(screen.getByRole("navigation", { name: "Navegação principal" }));

describe("casca da identidade TA", () => {
  beforeEach(() => { janela(false); try { localStorage.clear(); } catch { /* sem armazenamento */ } });
  afterEach(() => { cleanup(); api.mockReset(); });

  it("a raiz leva a classe e a marca da identidade; a página entra em main#conteudo, sem título nem saudação", () => {
    const { raiz } = montar();
    expect(raiz.className).toBe("ta");
    expect(raiz.getAttribute("data-identidade")).toBe("ta");
    const principal = screen.getByRole("main");
    expect(principal.id).toBe("conteudo");
    expect(principal.getAttribute("tabindex")).toBe("-1");
    expect(within(principal).getByText("Conteúdo da página")).toBeTruthy();
    expect(screen.queryAllByRole("heading")).toHaveLength(0);
    expect(screen.queryByText(/Dados de exemplo/)).toBeNull();
  });

  it("os itens do menu de cada perfil são as páginas de menuDe, na ordem, com os mesmos nomes e endereços", () => {
    for (const perfil of ["admin", "engenharia", "diretoria"]) {
      const { unmount } = montar(perfil);
      const links = menu().getAllByRole("link", { hidden: true });
      expect(links.map(l => l.textContent), perfil).toEqual(paginasDe(perfil, PERMISSOES[perfil]).map(i => ROTULO[i]));
      // área com uma página é item direto; área com várias é um botão que abre a lista dela
      const botoes = menu().getAllByRole("button").map(b => b.textContent);
      expect(botoes, perfil).toEqual(menuDe(perfil, PERMISSOES[perfil]).filter(a => a.id !== "sistema" && a.paginas.length > 1).map(a => a.rotulo));
      unmount();
    }
    montar("diretoria");
    expect(menu().queryByRole("link", { name: "Administração", hidden: true })).toBeNull();
    expect(menu().getByRole("link", { name: "Obras" }).getAttribute("href")).toBe("/obras");
  });

  it("a página aberta leva aria-current; numa área com várias, a área abre e fica marcada", () => {
    const { unmount } = montar("admin", "obras");
    expect(menu().getAllByRole("link", { hidden: true }).filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent)).toEqual(["Obras"]);
    unmount();
    montar("admin", "resumo-medicoes");
    const area = menu().getByRole("button", { name: "Medições" });
    expect(area.getAttribute("aria-expanded")).toBe("true");
    expect(area.getAttribute("data-ativa")).toBe("true");
    expect(menu().getByRole("link", { name: "Resumo das medições" }).getAttribute("aria-current")).toBe("page");
    expect(menu().getByRole("link", { name: "Obras" }).getAttribute("aria-current")).toBeNull();
  });

  it("a área com várias páginas abre e fecha a lista pela seta", () => {
    montar("admin", "inicio");
    const area = menu().getByRole("button", { name: "Financeiro" });
    expect(area.getAttribute("aria-expanded")).toBe("false");
    expect(menu().queryByRole("link", { name: "Fechamento" })).toBeNull();
    fireEvent.click(area);
    expect(area.getAttribute("aria-expanded")).toBe("true");
    expect(menu().getByRole("link", { name: "Fechamento" }).getAttribute("href")).toBe("/fechamento");
    fireEvent.click(area);
    expect(menu().queryByRole("link", { name: "Fechamento" })).toBeNull();
  });

  it("o sino é um link para os Avisos, com nome acessível, sem bolinha e sem contagem", () => {
    montar("diretoria");
    const sino = screen.getByRole("link", { name: "Ir para os avisos" });
    expect(sino.getAttribute("href")).toBe("/avisos");
    expect(sino.textContent).toBe("");
    expect(sino.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(sino.querySelectorAll("span")).toHaveLength(0);
  });

  it("a partir de 1280 px a busca única fica inline no topo, sem o botão da lupa; a conta mostra as iniciais", () => {
    janela(true);
    montar();
    const topo = screen.getByRole("banner");
    expect(within(topo).getAllByRole("combobox")).toHaveLength(1);
    expect(within(topo).getByRole("combobox", { name: "Buscar obra, medição ou processo" })).toBeTruthy();
    expect(within(topo).queryByRole("button", { name: "Buscar" })).toBeNull();
    const conta = within(topo).getByRole("button", { name: "Conta de Mariana Albuquerque Teixeira" });
    expect(conta.querySelector(".conta__avatar")!.textContent).toBe("MT");
  });

  it("abaixo de 1280 px há o botão Buscar, antes do sino, e o campo só existe com a fileira aberta", () => {
    montar();
    const topo = screen.getByRole("banner");
    const botao = within(topo).getByRole("button", { name: "Buscar" });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(botao.nextElementSibling).toBe(within(topo).getByRole("link", { name: "Ir para os avisos" }));
    expect(within(topo).queryByRole("combobox")).toBeNull();

    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const campo = within(topo).getByRole("combobox", { name: "Buscar obra, medição ou processo" });
    expect(within(topo).getAllByRole("combobox")).toHaveLength(1);
    expect(topo.querySelector(".ta-busca-linha")!.contains(campo)).toBe(true);
    expect(document.activeElement).toBe(campo);

    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(within(topo).queryByRole("combobox")).toBeNull();
  });

  it("o Esc fecha a fileira da busca e devolve o foco ao botão", () => {
    montar();
    const botao = screen.getByRole("button", { name: "Buscar" });
    fireEvent.click(botao);
    expect(screen.getByRole("combobox")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(botao);
  });

  it("a gaveta abre pelo botão e fecha com o botão, o Esc, o véu e a navegação", () => {
    const { raiz, ir } = montar();
    const botao = screen.getByRole("button", { name: "Menu" });
    const estado = () => raiz.getAttribute("data-gaveta");
    expect(estado()).toBe("fechada");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Fechar o menu" })).toBeNull();

    fireEvent.click(botao);
    expect(estado()).toBe("aberta");
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(botao);
    expect(estado()).toBe("fechada");

    fireEvent.click(botao);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(estado()).toBe("fechada");
    expect(document.activeElement).toBe(botao);

    fireEvent.click(botao);
    fireEvent.click(screen.getByRole("button", { name: "Fechar o menu" }));
    expect(estado()).toBe("fechada");

    fireEvent.click(botao);
    fireEvent.click(menu().getByRole("link", { name: "Obras" }));
    expect(ir).toHaveBeenCalledWith({ tela: "obras" }, expect.anything());
    expect(estado()).toBe("fechada");
  });

  it("a gaveta aberta leva o foco para o menu", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.getByRole("complementary", { name: "Menu lateral" }).contains(document.activeElement)).toBe(true);
  });

  it("no computador o botão recolhe o menu e a escolha fica guardada no navegador, com chave própria", () => {
    janela(true);
    const { raiz, unmount } = montar();
    const botao = screen.getByRole("button", { name: "Menu" });
    expect(raiz.getAttribute("data-menu")).toBe("largo");
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    expect(menu().getByRole("link", { name: "Obras" }).getAttribute("title")).toBeNull();
    fireEvent.click(botao);
    expect(raiz.getAttribute("data-menu")).toBe("recolhido");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(localStorage.getItem("menu-lateral-ta")).toBe("recolhido");
    expect(localStorage.getItem("menu-lateral")).toBeNull();
    // recolhido, o item mantém o nome acessível e ganha a dica; a gaveta não é o que muda
    expect(menu().getByRole("link", { name: "Obras" }).getAttribute("title")).toBe("Obras");
    expect(raiz.getAttribute("data-gaveta")).toBe("fechada");
    unmount();
    const outra = montar();
    expect(outra.raiz.getAttribute("data-menu")).toBe("recolhido");
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(localStorage.getItem("menu-lateral-ta")).toBe("largo");
  });

  it("recolhido, abrir a lista de uma área expande o menu junto", () => {
    janela(true);
    localStorage.setItem("menu-lateral-ta", "recolhido");
    const { raiz } = montar();
    fireEvent.click(menu().getByRole("button", { name: "Financeiro" }));
    expect(raiz.getAttribute("data-menu")).toBe("largo");
    expect(menu().getByRole("link", { name: "Fechamento" })).toBeTruthy();
  });

  it("sem armazenamento no navegador o menu abre largo e recolher não quebra", () => {
    janela(true);
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("bloqueado"); });
    const guarda = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("bloqueado"); });
    const { raiz } = montar();
    expect(raiz.getAttribute("data-menu")).toBe("largo");
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(raiz.getAttribute("data-menu")).toBe("recolhido");
    spy.mockRestore(); guarda.mockRestore();
  });

  it("o link Pular para o conteúdo é o primeiro foco e leva o foco ao main", () => {
    const { raiz } = montar();
    const pular = screen.getByRole("link", { name: "Pular para o conteúdo" });
    expect(raiz.querySelector("a, button")).toBe(pular);
    fireEvent.click(pular);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("a conta abre com Minha conta e Sair, e o Esc devolve o foco ao botão", () => {
    const { ir } = montar();
    const botao = screen.getByRole("button", { name: "Conta de Mariana Albuquerque Teixeira" });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    const minha = screen.getAllByRole("link", { name: "Minha conta" }).find(l => l.className === "conta__item")!;
    expect(minha.getAttribute("href")).toBe("/conta");
    expect(screen.getByRole("button", { name: "Sair" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(botao);
    fireEvent.click(minha);
    expect(ir).toHaveBeenCalledWith({ tela: "conta" }, expect.anything());
  });

  it("Sair encerra a sessão no servidor; se a rede cai, avisa e continua na tela", async () => {
    api.mockRejectedValue(new Error("rede"));
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Conta de Mariana Albuquerque Teixeira" }));
    fireEvent.click(screen.getByRole("button", { name: "Sair" }));
    expect(api).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Não foi possível encerrar a sessão"));
    expect((screen.getByRole("button", { name: "Sair" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

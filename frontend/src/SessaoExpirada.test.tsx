import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { useRascunho } from "./rascunho";
import SessaoExpirada from "./SessaoExpirada";

// A janela "Sessao expirada" (prototipo aprovado em 03/12/2026; docs/adr/0022). Dado ficticio, pelo papel.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const EU: Usuario = { id: 3, nome: "Engenharia de Exemplo", perfil: "engenharia", email: "engenharia@exemplo.com.br" };

function abrir(extra?: React.ReactNode) {
  const aoEntrar = vi.fn(), aoEntrarComOutraConta = vi.fn();
  const r = render(<>{extra}<SessaoExpirada usuario={EU} aoEntrar={aoEntrar} aoEntrarComOutraConta={aoEntrarComOutraConta} /></>);
  return { ...r, aoEntrar, aoEntrarComOutraConta, janela: document.querySelector("dialog")! };
}

function Rascunho() { useRascunho(true); return null; }

beforeEach(() => { document.title = "Medições · grupolotufo"; });
afterEach(() => { cleanup(); api.mockReset(); vi.restoreAllMocks(); });

describe("SessaoExpirada: a janela presa do kit", () => {
  it("abre por cima com o título, o texto, o e-mail travado e o foco na Senha; o título da aba diz a janela e volta ao fechar", () => {
    const { janela, unmount } = abrir();
    expect(janela.open).toBe(true);
    expect(janela.matches(".k-janela.k-janela--estreita.k-janela--presa")).toBe(true);
    expect(screen.getByRole("heading", { level: 2, name: "Sessão expirada" })).toBeTruthy();
    expect(janela.getAttribute("aria-describedby")).toBe("sessao-texto");
    expect(document.getElementById("sessao-texto")!.textContent)
      .toBe("Entre novamente para continuar de onde parou. O que você preencheu nesta página continua aqui.");
    const email = screen.getByLabelText("E-mail") as HTMLInputElement;
    expect(email.value).toBe(EU.email);
    expect(email.readOnly).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("Senha"));
    expect(document.title).toBe("Sessão expirada · grupolotufo");
    unmount();
    expect(document.title).toBe("Medições · grupolotufo");
  });

  it("não fecha: sem X, e o Esc (cancel) é recusado", () => {
    const { janela } = abrir();
    expect(screen.queryByRole("button", { name: /Fechar/ })).toBeNull();
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(janela, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(janela.open).toBe(true);
  });

  it("o Esc não chega aos atalhos da página atrás", () => {
    const daPagina = vi.fn();
    document.addEventListener("keydown", daPagina);
    try {
      abrir();
      fireEvent.keyDown(screen.getByLabelText("Senha"), { key: "Escape" });
      expect(daPagina).not.toHaveBeenCalled();
      fireEvent.keyDown(screen.getByLabelText("Senha"), { key: "a" });
      expect(daPagina).toHaveBeenCalledTimes(1);
    } finally { document.removeEventListener("keydown", daPagina); }
  });

  it("a página atrás não rola enquanto a janela está aberta", () => {
    const { unmount } = abrir();
    expect(document.documentElement.classList.contains("entrar-travado")).toBe(true);
    unmount();
    expect(document.documentElement.classList.contains("entrar-travado")).toBe(false);
  });

  it("a mesma linha de situação do Entrar: a recusa repetida explica a trava", async () => {
    api.mockRejectedValue(new ApiErro(401, "E-mail ou senha inválidos, ou usuário bloqueado"));
    abrir();
    const linha = document.querySelector(".k-entrar__situacao")!;
    for (const texto of ["E-mail ou senha não conferem.",
      "E-mail ou senha não conferem. Com 5 erros seguidos a conta é bloqueada por 15 minutos; se esqueceu a senha, solicite uma nova ao administrador."]) {
      fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "errada" } });
      fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
      await waitFor(() => expect(linha.textContent).toBe(texto));
    }
  });

  it("entrou: o login vai com o e-mail travado, confere quem entrou e avisa quem abriu a janela", async () => {
    api.mockImplementation(async (caminho: string) =>
      caminho === "/api/auth/login" ? { csrf: "ficha-nova" } : { ...EU, csrf: "ficha-nova" });
    const { aoEntrar } = abrir();
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "senha-de-teste" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(aoEntrar).toHaveBeenCalled());
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/auth/login", "/api/auth/eu"]);
    expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ email: EU.email, senha: "senha-de-teste" });
  });
});

describe("SessaoExpirada: a pilha de mensagens", () => {
  it("sobe para a janela ao abrir e volta para a casca ao fechar (EVENTO_JANELA), senão o Desfazer ficaria atrás do véu", () => {
    function Tela({ expirada }: { expirada: boolean }) {
      return (
        <ProvedorMensagens>
          <div className="k-casca">
            {expirada && <SessaoExpirada usuario={EU} aoEntrar={vi.fn()} aoEntrarComOutraConta={vi.fn()} />}
          </div>
        </ProvedorMensagens>
      );
    }
    const { rerender } = render(<Tela expirada={false} />);
    const pilha = document.querySelector(".k-toast-pilha")!;
    expect(pilha.parentElement!.matches(".k-casca")).toBe(true);
    rerender(<Tela expirada />);
    expect(pilha.parentElement).toBe(document.querySelector("dialog.k-janela--presa"));
    expect(document.querySelector(".k-toast-pilha")).toBe(pilha);            // o mesmo nó, movido
    rerender(<Tela expirada={false} />);
    expect(pilha.parentElement!.matches(".k-casca")).toBe(true);
  });
});

describe("SessaoExpirada: entrar com outra conta", () => {
  it("sem rascunho na página, vai direto para a tela Entrar", () => {
    const confirmar = vi.spyOn(window, "confirm");
    const { aoEntrarComOutraConta } = abrir();
    fireEvent.click(screen.getByRole("button", { name: "Entrar com outra conta" }));
    expect(confirmar).not.toHaveBeenCalled();
    expect(aoEntrarComOutraConta).toHaveBeenCalled();
  });

  it("com rascunho, pergunta antes (a confirmação de hoje); Cancelar fica na janela", () => {
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { aoEntrarComOutraConta } = abrir(<Rascunho />);
    fireEvent.click(screen.getByRole("button", { name: "Entrar com outra conta" }));
    expect(confirmar).toHaveBeenCalledWith("Há alterações que ainda não foram salvas ou enviadas. Sair desta tela e perder o que foi digitado?");
    expect(aoEntrarComOutraConta).not.toHaveBeenCalled();
    confirmar.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Entrar com outra conta" }));
    expect(aoEntrarComOutraConta).toHaveBeenCalled();
  });
});

describe("SessaoExpirada: a aba volta ao foco", () => {
  const voltar = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

  it("a mesma pessoa entrou em outra aba: a janela fecha sozinha", async () => {
    api.mockResolvedValue({ ...EU, csrf: "ficha-da-outra-aba" });
    const { aoEntrar } = abrir();
    await voltar();
    expect(api).toHaveBeenCalledWith("/api/auth/eu");
    expect(aoEntrar).toHaveBeenCalled();
  });

  it("outra pessoa entrou: a página recarrega", async () => {
    const recarregar = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload: recarregar });
    api.mockResolvedValue({ ...EU, id: 99, email: "administracao@exemplo.com.br", csrf: "x" });
    const { aoEntrar } = abrir();
    await voltar();
    await waitFor(() => expect(recarregar).toHaveBeenCalled());
    expect(aoEntrar).not.toHaveBeenCalled();
  });

  it("ainda sem sessão (401): a janela fica", async () => {
    api.mockRejectedValue(new ApiErro(401, "Sessão inválida ou expirada"));
    const { aoEntrar, janela } = abrir();
    await voltar();
    expect(aoEntrar).not.toHaveBeenCalled();
    expect(janela.open).toBe(true);
  });
});

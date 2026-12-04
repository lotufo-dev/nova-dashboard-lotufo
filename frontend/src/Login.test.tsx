/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Login, { Abrindo } from "./Login";
import { ApiErro } from "./api";

// A tela Entrar no kit (prototipo aprovado em 03/12/2026, prototipos/entrar/final-kit; docs/adr/0022). Os textos sao os
// do prototipo, conferidos letra a letra. Dado ficticio, pelo papel.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const RECUSA = "E-mail ou senha não conferem.";
const RECUSA_REPETIDA = "E-mail ou senha não conferem. Com 5 erros seguidos a conta é bloqueada por 15 minutos; se esqueceu a senha, solicite uma nova ao administrador.";
const SERVIDOR = "Não foi possível entrar: o servidor não respondeu. Tente novamente em instantes.";
const SEM_COOKIE = "Não foi possível entrar: o navegador não guardou a sessão.";

const linha = () => document.querySelector<HTMLElement>(".k-entrar__situacao")!;
const botao = () => screen.getByRole("button", { name: /^Entra/ }) as HTMLButtonElement;
const senha = () => screen.getByLabelText("Senha") as HTMLInputElement;

function preencher() {
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "engenharia@exemplo.com.br" } });
  fireEvent.change(senha(), { target: { value: "senha-de-teste-123" } });
}
function tentar(aoEntrar: () => void = () => {}) {
  render(<Login aoEntrar={aoEntrar} />);
  preencher();
  fireEvent.click(botao());
}

afterEach(() => { cleanup(); api.mockReset(); vi.useRealTimers(); });

describe("Login: o desenho aprovado", () => {
  it("duas metades do kit: o formulário e o painel escuro só com a marca; a marca pequena acima do título (abaixo de 1024 px)", () => {
    const { container } = render(<Login aoEntrar={() => {}} />);
    const entrar = container.querySelector("main.k-entrar")!;
    expect(entrar.querySelector(".k-entrar__formulario > form.k-entrar__bloco")).not.toBeNull();
    const painel = entrar.querySelector(".k-entrar__painel")!;
    expect(painel.getAttribute("aria-hidden")).toBe("true");
    expect(painel.querySelector("svg.k-marca.k-marca--clara.k-marca--grande")).not.toBeNull();
    expect(painel.querySelector(".k-menu__nome-marca")!.textContent).toBe("grupolotufo");
    expect(painel.querySelector("form, input, button")).toBeNull();
    const pequena = entrar.querySelector("form .k-entrar__marca-pequena")!;
    expect(pequena.getAttribute("aria-hidden")).toBe("true");
    expect(pequena.nextElementSibling!.matches("h1.k-titulo-pagina")).toBe(true);
    expect(screen.getByRole("heading", { level: 1, name: "Entrar" })).toBeTruthy();
    // a raiz e' a pagina do kit, na identidade TA (a auditoria da prova escolhe a escala por ela)
    expect(container.firstElementChild!.matches(".k-pagina.ta[data-identidade=ta]")).toBe(true);
  });

  it("foco no E-mail ao abrir; o título da aba diz Entrar", () => {
    render(<Login aoEntrar={() => {}} />);
    expect(document.activeElement).toBe(screen.getByLabelText("E-mail"));
    expect(document.title).toBe("Entrar · grupolotufo");
  });

  it("sem frase de apoio, placeholder, ajuda ou rodapé", () => {
    const { container } = render(<Login aoEntrar={() => {}} />);
    expect(screen.getByLabelText("E-mail").getAttribute("placeholder")).toBeNull();
    expect(senha().getAttribute("placeholder")).toBeNull();
    expect(container.textContent).not.toMatch(/Esqueceu|Lembrar|cadastrados pelo administrador|rede interna|©/);
  });

  it("a linha de situação tem o lugar reservado entre a Senha e o botão, mesmo vazia, e a Senha aponta para ela", () => {
    render(<Login aoEntrar={() => {}} />);
    const l = linha();
    expect(l.getAttribute("role")).toBe("alert");
    expect(l.textContent).toBe("");
    expect(l.previousElementSibling!.classList.contains("k-campo--senha")).toBe(true);
    expect(l.nextElementSibling).toBe(botao());
    expect(senha().getAttribute("aria-describedby")).toBe(l.id);
  });

  it("a folha da tela não anima nada e esconde o olho nativo do Edge; a folha antiga saiu", () => {
    const css = readFileSync(join(process.cwd(), "src", "entrar.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/@keyframes|animation|transition/);
    expect(css).toMatch(/::-ms-reveal[^{]*\{\s*display: none;/);
    expect(existsSync(join(process.cwd(), "src", "login.css"))).toBe(false);
  });
});

describe("Login: o olho e o Caps Lock", () => {
  it("o olho é um botão acessível: mostra e oculta a senha, com aria-pressed", () => {
    render(<Login aoEntrar={() => {}} />);
    const olho = screen.getByRole("button", { name: "Mostrar senha" });
    expect(olho.getAttribute("aria-pressed")).toBe("false");
    expect(olho.getAttribute("aria-controls")).toBe(senha().id);
    expect(senha().type).toBe("password");
    fireEvent.click(olho);
    expect(senha().type).toBe("text");
    const ocultar = screen.getByRole("button", { name: "Ocultar senha" });
    expect(ocultar.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(ocultar);
    expect(senha().type).toBe("password");
  });

  it("Caps Lock ligado na Senha mostra o selo; sair do campo o tira", () => {
    render(<Login aoEntrar={() => {}} />);
    senha().focus();
    fireEvent.keyDown(senha(), { key: "A", modifierCapsLock: true });
    const selo = screen.getByText("Caps Lock");
    expect(selo.classList.contains("k-selo")).toBe(true);
    expect(selo.closest("[aria-live=polite]")).not.toBeNull();
    fireEvent.keyUp(senha(), { key: "A", modifierCapsLock: false });
    expect(screen.queryByText("Caps Lock")).toBeNull();
    fireEvent.keyDown(senha(), { key: "A", modifierCapsLock: true });
    fireEvent.blur(senha());
    expect(screen.queryByText("Caps Lock")).toBeNull();
  });
});

describe("Login: recusas e falhas", () => {
  it("1ª recusa: só que não conferem; da 2ª em diante, a regra dos 5 erros e 15 minutos; a senha é apagada e recebe o foco", async () => {
    api.mockRejectedValue(new ApiErro(401, "E-mail ou senha inválidos, ou usuário bloqueado"));
    tentar();
    await waitFor(() => expect(linha().textContent).toBe(RECUSA));
    expect(linha().querySelector(".k-campo[data-estado=erro] .k-campo__mensagem svg")).not.toBeNull();
    expect(senha().value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(senha()));
    fireEvent.change(senha(), { target: { value: "outra-senha" } });
    fireEvent.click(botao());
    await waitFor(() => expect(linha().textContent).toBe(RECUSA_REPETIDA));
    // o texto do servidor ("ou usuário bloqueado") não aparece: quem explica é a linha
    expect(document.body.textContent).not.toContain("inválidos");
  });

  it("429 com Retry-After: os minutos do cabeçalho, arredondados para cima, descendo sozinhos", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    api.mockRejectedValue(new ApiErro(429, "Muitas tentativas…", undefined, 690));
    tentar();
    await waitFor(() => expect(linha().textContent).toBe("Muitas tentativas neste computador. Tente novamente em 12 minutos."));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(linha().textContent).toBe("Muitas tentativas neste computador. Tente novamente em 11 minutos.");
    await act(async () => { vi.advanceTimersByTime(11 * 60_000); });
    // para em "1 minuto": a próxima tentativa diz se já liberou
    expect(linha().textContent).toBe("Muitas tentativas neste computador. Tente novamente em 1 minuto.");
    // a senha fica (não é recusa)
    expect(senha().value).toBe("senha-de-teste-123");
  });

  it("429 com a tela aberta há tempo: o primeiro desenho já traz os minutos de agora, sem piscar outro número", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    api.mockRejectedValue(new ApiErro(429, "Muitas tentativas…", undefined, 690));
    render(<Login aoEntrar={() => {}} />);
    vi.setSystemTime(Date.now() + 10 * 60_000);          // dez minutos com a tela aberta antes de tentar
    preencher();
    const vistos: string[] = [];
    const olho = new MutationObserver(registros => {
      for (const r of registros) {
        if (r.type === "characterData" && r.oldValue) vistos.push(r.oldValue);
        r.addedNodes.forEach(n => vistos.push(n.textContent ?? ""));
      }
    });
    olho.observe(linha(), { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
    fireEvent.click(botao());
    await waitFor(() => expect(linha().textContent).toBe("Muitas tentativas neste computador. Tente novamente em 12 minutos."));
    olho.disconnect();
    expect(vistos.filter(t => /\d+ minutos?/.test(t) && !t.includes("12 minutos"))).toEqual([]);
  });

  it("429 sem o cabeçalho: alguns minutos", async () => {
    api.mockRejectedValue(new ApiErro(429, "Muitas tentativas…"));
    tentar();
    await waitFor(() => expect(linha().textContent).toBe("Muitas tentativas neste computador. Tente novamente em alguns minutos."));
  });

  it.each([[new ApiErro(0, "Sem conexão com o servidor.")], [new ApiErro(503, "Servidor indisponível")]])(
    "servidor sem resposta (%s): a linha em âmbar, e os campos ficam", async (erro) => {
      api.mockRejectedValue(erro);
      tentar();
      await waitFor(() => expect(linha().textContent).toBe(SERVIDOR));
      expect(linha().querySelector(".k-campo[data-estado=aviso]")).not.toBeNull();
      expect(senha().value).toBe("senha-de-teste-123");
      expect((screen.getByLabelText("E-mail") as HTMLInputElement).value).toBe("engenharia@exemplo.com.br");
    });

  it("o login aceita, mas o navegador não devolve o cookie: diz isso, e não 'senha errada'", async () => {
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/auth/login") return { nome: "Engenharia", perfil: "engenharia", csrf: "ficha" };
      throw new ApiErro(401, "Sessão inválida ou expirada");
    });
    const aoEntrar = vi.fn();
    tentar(aoEntrar);
    await waitFor(() => expect(linha().textContent).toBe(SEM_COOKIE));
    expect(aoEntrar).not.toHaveBeenCalled();
    expect(linha().querySelector(".k-campo[data-estado=erro]")).not.toBeNull();
  });
});

describe("Login: entrar e esperar", () => {
  it("credencial aceita: pergunta quem entrou e entrega o usuário a quem chamou", async () => {
    const eu = { id: 7, nome: "Faturamento", perfil: "engenharia", email: "faturamento@exemplo.com.br", csrf: "ficha-2" };
    api.mockImplementation(async (caminho: string) =>
      caminho === "/api/auth/login" ? { nome: eu.nome, perfil: eu.perfil, csrf: "ficha-de-teste" } : eu);
    const aoEntrar = vi.fn();
    tentar(aoEntrar);
    await waitFor(() => expect(aoEntrar).toHaveBeenCalledWith(eu));
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/auth/login", "/api/auth/eu"]);
    expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ email: "engenharia@exemplo.com.br", senha: "senha-de-teste-123" });
    expect(linha().textContent).toBe("");
  });

  it("esperando: 'Entrando…' desligado e ocupado; aos 5 s diz que o servidor está demorando; aos 15 s desiste", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    api.mockImplementation((_caminho: string, opts: RequestInit) => new Promise((_, rejeitar) => {
      // o fetch abortado vira ApiErro(0) em api.ts
      opts.signal?.addEventListener("abort", () => rejeitar(new ApiErro(0, "Sem conexão com o servidor.")));
    }));
    tentar();
    expect(botao().textContent).toBe("Entrando…");
    expect(botao().disabled).toBe(true);
    expect(botao().getAttribute("aria-busy")).toBe("true");
    expect(senha().readOnly).toBe(true);
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(botao().textContent).toBe("Entrando… o servidor está demorando");
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(linha().textContent).toBe(SERVIDOR);
    expect(botao().textContent).toBe("Entrar");
    expect(botao().disabled).toBe(false);
    expect(botao().hasAttribute("aria-busy")).toBe(false);
  });
});

describe("Login: instalação não autorizada e abertura", () => {
  it("a faixa vermelha do kit no pé, e a tela reserva a altura dela", () => {
    const { container } = render(<Login aoEntrar={() => {}} copia />);
    const faixa = screen.getByRole("status");
    expect(faixa.classList.contains("k-faixa-instalacao")).toBe(true);
    expect(faixa.textContent).toBe("Instalação não autorizada da Dashboard Lotufo. Envio de e-mail e sincronização com o RM estão desligados.");
    expect(container.firstElementChild!.classList.contains("entrar--com-faixa")).toBe(true);
  });

  it("abrindo: em branco no primeiro segundo, depois o girador do kit", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { container } = render(<Abrindo />);
    const abrindo = screen.getByRole("status", { name: "Conferindo a sessão" });
    expect(abrindo.querySelector("svg")).toBeNull();
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(abrindo.querySelector("svg.k-girador.k-girador--marca")).not.toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, setCsrf } from "./api";
import type { Usuario } from "./Login";
import SessaoExpirada from "./SessaoExpirada";

// A janela "Sessao expirada" com o api.ts de verdade (o fetch e' que e' simulado): depois que a sessao volta, o proximo
// envio leva o X-CSRF-Token da sessao nova (docs/adr/0022). Dado ficticio, pelo papel.

const EU: Usuario = { id: 3, nome: "Engenharia de Exemplo", perfil: "engenharia", email: "engenharia@exemplo.com.br" };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setCsrf(null); });

function servidor(csrfDoLogin: string, csrfDoEu: string) {
  const f = vi.fn(async (caminho: string, _init?: RequestInit) => {
    if (caminho === "/api/auth/login") return new Response(JSON.stringify({ ...EU, csrf: csrfDoLogin }), { status: 200 });
    if (caminho === "/api/auth/eu") return new Response(JSON.stringify({ ...EU, csrf: csrfDoEu }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const ultimoToken = (f: ReturnType<typeof servidor>) =>
  ((f.mock.calls.at(-1)![1] as RequestInit).headers as Record<string, string>)["X-CSRF-Token"];

describe("SessaoExpirada: o CSRF da sessão nova", () => {
  it("entrou pela janela: o próximo envio leva o token novo", async () => {
    setCsrf("ficha-velha");
    const f = servidor("ficha-do-login", "ficha-do-login");
    const aoEntrar = vi.fn();
    render(<SessaoExpirada usuario={EU} aoEntrar={aoEntrar} aoEntrarComOutraConta={() => {}} />);
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "senha-de-teste-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(aoEntrar).toHaveBeenCalled());
    await api("/api/medicoes/7/boletim", { method: "POST" });
    expect(ultimoToken(f)).toBe("ficha-do-login");
  });

  it("fechou pela aba de volta ao foco (a mesma pessoa entrou em outra aba): o próximo envio leva o token novo", async () => {
    setCsrf("ficha-velha");
    const f = servidor("nao-usado", "ficha-da-outra-aba");
    const aoEntrar = vi.fn();
    render(<SessaoExpirada usuario={EU} aoEntrar={aoEntrar} aoEntrarComOutraConta={() => {}} />);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(aoEntrar).toHaveBeenCalled());
    await api("/api/medicoes/7/boletim", { method: "POST" });
    expect(ultimoToken(f)).toBe("ficha-da-outra-aba");
  });
});

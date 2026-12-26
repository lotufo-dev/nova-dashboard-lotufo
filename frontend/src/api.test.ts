import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api, ApiErro, apiForm, baixarArquivo, definirPessoaDaSessao, lerRetryAfter, mensagemDeErro, ouvirSessaoExpirada, RecusaDaTela,
  SESSAO_EXPIRADA_GRAVACAO, SESSAO_EXPIRADA_LEITURA, SESSAO_RENOVADA, setCsrf, TEMPO_ESGOTADO,
} from "./api";

function responde(status: number, corpo: unknown) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(corpo), { status })));
}

describe("api: detail do servidor", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("detail estruturado (409 de envio reservado): mensagem na tela e corpo cru para a decisao", async () => {
    const detail = { mensagem: "Este envio está em andamento ou foi interrompido.", codigo: "ENVIO_RESERVADO" };
    responde(409, { detail });
    const erro = (await api("/api/protocolos/envio", { method: "POST" }).catch(e => e)) as ApiErro;
    expect(erro).toBeInstanceOf(ApiErro);
    expect(erro.status).toBe(409);
    expect(erro.message).toBe(detail.mensagem);
    expect(erro.corpo).toEqual(detail);
  });

  it("403 de permissão vira frase para quem só consulta (B-09, 10/10/2026)", async () => {
    responde(403, { detail: "Permissão necessária: editar_cadastros" });
    const erro = (await api("/api/notas/envio/iniciar", { method: "POST" }).catch(e => e)) as ApiErro;
    expect(erro.status).toBe(403);
    expect(erro.message).toBe("Seu perfil só consulta esta tela: a ação é da engenharia ou da administração.");
  });

  it("detail texto continua como antes", async () => {
    responde(422, { detail: "Informe ao menos um destinatário" });
    const erro = (await api("/api/x").catch(e => e)) as ApiErro;
    expect(erro.message).toBe("Informe ao menos um destinatário");
  });
});

describe("api: falha de rede", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("sem rede, fetch rejeita em inglês e a tela recebe a frase em português", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const erro = await api("/api/x").catch(e => e);
    expect(mensagemDeErro(erro)).toBe("Sem conexão com o servidor.");
    expect(mensagemDeErro(erro)).not.toContain("Failed to fetch");
  });

  it("fonte externa que passa do tempo limite: o pedido é cancelado e a tela recebe o motivo em uma frase (#1007)", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", vi.fn((_c: string, init: RequestInit) => new Promise((_r, rejeita) => {
        init.signal?.addEventListener("abort", () => rejeita(new DOMException("The operation was aborted.", "AbortError")));
      })));
      const pedido = api("/api/rm/sincronizar", { method: "POST", limite: { ms: 1000, mensagem: "O RM não respondeu em 1 segundo." } }).catch(e => e);
      await vi.advanceTimersByTimeAsync(1000);
      const erro = (await pedido) as ApiErro;
      expect(erro).toBeInstanceOf(ApiErro);
      expect(erro.status).toBe(0);
      expect(erro.message).toBe("O RM não respondeu em 1 segundo.");
      expect(erro.corpo).toEqual({ codigo: TEMPO_ESGOTADO });
      // o limite nao vai para o fetch como opcao desconhecida
      const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit & { limite?: unknown };
      expect(init.limite).toBeUndefined();
      expect(init.signal).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("dentro do tempo limite o pedido segue normal, e sem limite nada é cancelado", async () => {
    responde(200, { ok: true });
    expect(await api("/api/siga/atualizar", { method: "POST", limite: { ms: 1000, mensagem: "x" } })).toEqual({ ok: true });
    responde(200, { ok: true });
    await api("/api/x");
    expect((vi.mocked(fetch).mock.calls[0][1] as RequestInit).signal).toBeUndefined();
  });

  it("mensagemDeErro nunca devolve o texto cru de um erro que não é ApiErro", () => {
    expect(mensagemDeErro(new TypeError("Failed to fetch"))).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemDeErro("boom")).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemDeErro(new ApiErro(500, "Servidor indisponível."))).toBe("Servidor indisponível.");
  });

  it("a recusa que a própria tela dá mostra o motivo; o Error comum continua escondido", () => {
    expect(mensagemDeErro(new RecusaDaTela("Somente PDF ou .zip: ata.docx"))).toBe("Somente PDF ou .zip: ata.docx");
    expect(mensagemDeErro(new Error("Cannot read properties of undefined"))).toBe("Algo deu errado. Tente de novo.");
  });
});

describe("baixarArquivo (issue #169)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("recusa do servidor vira ApiErro com a mensagem, sem baixar nada", async () => {
    responde(409, { detail: "As notas mudaram depois desta FRC: gere de novo na etapa 3 (Nota fiscal) antes de baixar" });
    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const erro = (await baixarArquivo("/api/medicoes/7/frc/pdf", "FRC.pdf").catch(e => e)) as ApiErro;
    expect(erro).toBeInstanceOf(ApiErro);
    expect(erro.status).toBe(409);
    expect(erro.message).toContain("As notas mudaram depois desta FRC");
    expect(clique).not.toHaveBeenCalled();
  });

  it("baixa com o nome que o servidor deu", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("pdf", { status: 200, headers: {
      "Content-Disposition": "attachment; filename*=utf-8''FRC%2022%20-%20CONS%C3%93RCIO.pdf" } })));
    URL.createObjectURL = vi.fn(() => "blob:x");          // o jsdom nao tem
    URL.revokeObjectURL = vi.fn();
    let nome = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { nome = this.download; });
    await baixarArquivo("/api/medicoes/7/frc/pdf", "FRC.pdf");
    expect(nome).toBe("FRC 22 - CONSÓRCIO.pdf");
  });
});

// 401 unico (tela Entrar, 03/12/2026; docs/adr/0022): todo pedido que volta 401 avisa a janela "Sessao expirada", menos o
// login e a pergunta "quem esta' logado?" (/api/auth/eu); o 429 traz os segundos do Retry-After.
describe("api: sessão expirada e Retry-After", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function respondeCom(status: number, corpo: unknown, headers: Record<string, string> = {}) {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify(corpo), { status, headers })));
  }

  it("o 401 de qualquer pedido avisa quem ouve, inclusive as leituras automáticas; a frase diz o que aconteceu", async () => {
    const ouvinte = vi.fn();
    const largar = ouvirSessaoExpirada(ouvinte);
    try {
      respondeCom(401, { detail: "Sessão inválida ou expirada" });
      const gravacao = (await api("/api/medicoes/7/boletim", { method: "POST" }).catch(e => e)) as ApiErro;
      expect(gravacao.status).toBe(401);
      expect(gravacao.message).toBe(SESSAO_EXPIRADA_GRAVACAO);
      expect(SESSAO_EXPIRADA_GRAVACAO).toBe("Sessão expirada: nada foi salvo. Entre novamente e repita a ação.");
      const leitura = (await api("/api/sino").catch(e => e)) as ApiErro;
      expect(leitura.message).toBe(SESSAO_EXPIRADA_LEITURA);
      await apiForm("/api/certidoes/1/anexo", new FormData()).catch(() => {});
      await baixarArquivo("/api/medicoes/7/frc/pdf", "FRC.pdf").catch(() => {});
      expect(ouvinte).toHaveBeenCalledTimes(4);
    } finally { largar(); }
  });

  it("o login, a conferência de quem está logado e a saída não abrem a janela: o 401 ali é resposta, não sessão que acabou", async () => {
    const ouvinte = vi.fn();
    const largar = ouvirSessaoExpirada(ouvinte);
    try {
      respondeCom(401, { detail: "E-mail ou senha inválidos, ou usuário bloqueado" });
      const recusa = (await api("/api/auth/login", { method: "POST" }).catch(e => e)) as ApiErro;
      expect(recusa.message).toBe("E-mail ou senha inválidos, ou usuário bloqueado");
      await api("/api/auth/eu").catch(() => {});
      await api("/api/auth/logout", { method: "POST" }).catch(() => {});
      expect(ouvinte).not.toHaveBeenCalled();
    } finally { largar(); }
  });

  it("quem largou de ouvir não é mais avisado", async () => {
    const ouvinte = vi.fn();
    ouvirSessaoExpirada(ouvinte)();
    respondeCom(401, {});
    await api("/api/sino").catch(() => {});
    expect(ouvinte).not.toHaveBeenCalled();
  });

  it("o 429 guarda os segundos do Retry-After (número ou data); sem o cabeçalho, null", async () => {
    respondeCom(429, { detail: "Muitas tentativas" }, { "Retry-After": "690" });
    expect(((await api("/api/auth/login", { method: "POST" }).catch(e => e)) as ApiErro).retryAfter).toBe(690);
    respondeCom(429, { detail: "Muitas tentativas" });
    expect(((await api("/api/auth/login", { method: "POST" }).catch(e => e)) as ApiErro).retryAfter).toBeNull();
    const agora = Date.parse("2026-12-03T12:00:00Z");
    expect(lerRetryAfter("Thu, 03 Dec 2026 12:10:00 GMT", agora)).toBe(600);
    expect(lerRetryAfter("amanhã", agora)).toBeNull();
    expect(lerRetryAfter(null, agora)).toBeNull();
  });

  it("um 401 que já estava no ar quando a pessoa entrou de novo não reabre a janela; o próximo 401 abre", async () => {
    const ouvinte = vi.fn();
    const largar = ouvirSessaoExpirada(ouvinte);
    try {
      let soltar!: (r: Response) => void;
      vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => new Promise<Response>(ok => { soltar = ok; })));
      const noAr = api("/api/sino").catch(e => e);
      setCsrf("ficha-da-janela");            // a pessoa entrou pela janela enquanto o sino esperava
      soltar(new Response(JSON.stringify({ detail: "Sessão inválida ou expirada" }), { status: 401 }));
      const erro = (await noAr) as ApiErro;
      expect(erro.message).toBe(SESSAO_EXPIRADA_LEITURA);
      expect(ouvinte).not.toHaveBeenCalled();
      respondeCom(401, { detail: "Sessão inválida ou expirada" });
      await api("/api/sino").catch(() => {});
      expect(ouvinte).toHaveBeenCalledTimes(1);
    } finally { largar(); setCsrf(null); }
  });
});

describe("api: CSRF velho depois de entrar em outra aba (403)", () => {
  const CSRF_403 = { detail: "CSRF token ausente ou inválido" };
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setCsrf(null); definirPessoaDaSessao(null); });

  // o envio volta 403 (o cookie ja' e' da sessao nova, o token e' o velho); /api/auth/eu diz quem esta' logado
  function servidor(eu: { id: number; csrf: string }) {
    const f = vi.fn(async (caminho: string) => caminho === "/api/auth/eu"
      ? new Response(JSON.stringify({ ...eu, nome: "Engenharia de Exemplo", perfil: "engenharia" }), { status: 200 })
      : new Response(JSON.stringify(CSRF_403), { status: 403 }));
    vi.stubGlobal("fetch", f);
    return f;
  }
  const tokenDe = (f: ReturnType<typeof vi.fn>, i: number) => (f.mock.calls[i][1] as RequestInit).headers as Record<string, string>;

  it("a mesma pessoa: lê o token novo, não reenvia o ato e pede para repetir; o próximo envio leva o token novo", async () => {
    definirPessoaDaSessao(3);
    setCsrf("ficha-velha");
    const f = servidor({ id: 3, csrf: "ficha-nova" });
    const erro = (await api("/api/medicoes/7/boletim", { method: "POST" }).catch(e => e)) as ApiErro;
    expect(erro.status).toBe(403);
    expect(erro.message).toBe(SESSAO_RENOVADA);
    expect(SESSAO_RENOVADA).toBe("A sessão foi renovada em outra aba: nada foi salvo. Repita a ação.");
    expect(f.mock.calls.map(c => c[0])).toEqual(["/api/medicoes/7/boletim", "/api/auth/eu"]);   // sem reenvio
    expect(tokenDe(f, 0)["X-CSRF-Token"]).toBe("ficha-velha");
    await api("/api/medicoes/7/boletim", { method: "POST" }).catch(() => {});
    expect(tokenDe(f, 2)["X-CSRF-Token"]).toBe("ficha-nova");
  });

  it("outra pessoa entrou na outra aba: a página recarrega (no mesmo endereço, com a sessão dela)", async () => {
    const recarregar = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload: recarregar });
    definirPessoaDaSessao(3);
    setCsrf("ficha-velha");
    servidor({ id: 99, csrf: "ficha-da-outra-pessoa" });
    const erro = (await api("/api/medicoes/7/boletim", { method: "POST" }).catch(e => e)) as ApiErro;
    expect(erro.message).toBe(SESSAO_RENOVADA);
    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it("o 403 de permissão não é CSRF: não pergunta quem está logado", async () => {
    definirPessoaDaSessao(3);
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "Permissão necessária: editar_cadastros" }), { status: 403 }));
    vi.stubGlobal("fetch", f);
    await api("/api/cadastros", { method: "POST" }).catch(() => {});
    expect(f).toHaveBeenCalledTimes(1);
  });
});

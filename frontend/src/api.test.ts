import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api, ApiErro, apiForm, baixarArquivo, lerRetryAfter, mensagemDeErro, ouvirSessaoExpirada, SESSAO_EXPIRADA_GRAVACAO, SESSAO_EXPIRADA_LEITURA,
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

  it("mensagemDeErro nunca devolve o texto cru de um erro que não é ApiErro", () => {
    expect(mensagemDeErro(new TypeError("Failed to fetch"))).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemDeErro("boom")).toBe("Algo deu errado. Tente de novo.");
    expect(mensagemDeErro(new ApiErro(500, "Servidor indisponível."))).toBe("Servidor indisponível.");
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
});

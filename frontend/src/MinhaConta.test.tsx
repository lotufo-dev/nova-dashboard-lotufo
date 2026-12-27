import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MinhaConta from "./MinhaConta";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { demorar } from "./arquivosTeste";
import { situacaoDoAvatar } from "./contaMicrosoft";
import { ProvedorMensagens } from "./mensagemFlutuante";

// Minha conta no kit (prototipo aprovado de 03/12/2026, docs/adr/0029): o cartao "E-mail pelo sistema" (conta
// Microsoft conferida ao abrir, assinatura, e-mail de teste) e o "Acesso ao sistema" (quem e', a senha numa janela e
// os ultimos acessos).

// vi.mock e' icado para o topo do arquivo: as funcoes falsas nascem em vi.hoisted
const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const NENHUM = { estado: "nenhum", user_code: null, verification_uri: null };
const ENG = { id: 2, nome: "Maria Souza", email: "maria@exemplo.com.br", perfil: "engenharia", permissoes: ["editar_cadastros"] };
const ADM = { id: 1, nome: "Ana Lima", email: "ana@exemplo.com.br", perfil: "admin", permissoes: ["editar_cadastros"] };
const DIR = { id: 3, nome: "Dora", email: "dora@exemplo.com.br", perfil: "diretoria", permissoes: [] };

type Respostas = Record<string, unknown | ((init?: RequestInit) => unknown)>;
/** Responde por endereco; o valor pode ser funcao (para lancar ou ficar pendente). */
function responder(r: Respostas) {
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    const v = r[url];
    if (v === undefined) throw new Error(`sem resposta para ${url}`);
    return typeof v === "function" ? (v as (i?: RequestInit) => unknown)(init) : v;
  });
}
const conectada = (extra: object = {}) => ({ configurado: true, conectado: true, login: NENHUM, assinatura: true, ...extra });
const conferida = (conferencia: string, conta: string | null, extra: object = {}) => ({ ...conectada(extra), conferencia, conta });

const linha = (nome: string) => screen.getByRole("heading", { level: 3, name: nome }).closest(".conta-linha") as HTMLElement;
const cartao = (nome: string) => screen.getByRole("region", { name: nome });

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); vi.unstubAllGlobals(); });

describe("Minha conta: os dois cartões", () => {
  it("quem envia vê E-mail pelo sistema e Acesso ao sistema, nessa ordem; o perfil e o e-mail de entrada", async () => {
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br") });
    render(<MinhaConta usuario={ENG} />);
    expect(screen.getByRole("heading", { level: 1, name: "Minha conta" })).toBeTruthy();
    const titulos = screen.getAllByRole("heading", { level: 2 }).map(h => h.textContent);
    expect(titulos).toEqual(["E-mail pelo sistema", "Acesso ao sistema"]);
    expect(within(cartao("Acesso ao sistema")).getByText("maria@exemplo.com.br")).toBeTruthy();
    expect(within(cartao("Acesso ao sistema")).getByText("Engenharia")).toBeTruthy();
    expect(await within(linha("Conta Microsoft")).findByText("Conectada")).toBeTruthy();
  });

  it("a diretoria não envia e-mail: só o cartão do acesso, com a nota do perfil de consulta", () => {
    responder({});
    render(<MinhaConta usuario={DIR} />);
    expect(screen.queryByRole("heading", { name: "E-mail pelo sistema" })).toBeNull();
    expect(screen.getByText("Perfil de consulta: sem envio de e-mail pelo sistema.")).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it("sem e-mail no cadastro, a linha do e-mail de entrada não aparece", () => {
    responder({});
    render(<MinhaConta usuario={{ ...DIR, email: "" }} />);
    expect(screen.queryByText("E-mail de entrada")).toBeNull();
    expect(screen.getByText("Diretoria")).toBeTruthy();
  });
});

describe("Minha conta: a conta Microsoft (decisões 1 a 4 do dono)", () => {
  it("ao abrir, confere com a Microsoft; conectada, diz por qual endereço envia", async () => {
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br") });
    render(<MinhaConta usuario={ENG} />);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/correio/conferir", { method: "POST" }));
    expect(await screen.findByText(/Pronto para enviar\. Os e-mails são enviados como maria@exemplo\.com\.br/)).toBeTruthy();
    expect(within(linha("Conta Microsoft")).getByRole("button", { name: "Reconectar" })).toBeTruthy();
  });

  it("a conta conectada que não é a do login acende a atenção (decisão 2), sem diferenciar maiúsculas", async () => {
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "outra@exemplo.com.br") });
    render(<MinhaConta usuario={ENG} />);
    expect(await screen.findByText("A conta conectada não é a do seu login (maria@exemplo.com.br).")).toBeTruthy();
    cleanup();
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "Maria@Exemplo.com.br") });
    render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    expect(screen.queryByText(/não é a do seu login/)).toBeNull();
  });

  it("a Microsoft recusou: Precisa reconectar, desde quando e quantos não saíram, com as cobranças à parte (decisão 4)", async () => {
    const recusa = { recusada_em: "2026-11-28T06:00:00-04:00", nao_enviados: 37, cobrancas: 34 };
    responder({ "/api/correio/status": conectada({ recusa, remetente_cobranca: true }),
      "/api/correio/conferir": conferida("reconectar", null, { recusa, remetente_cobranca: true }) });
    render(<MinhaConta usuario={ENG} />);
    const l = await waitFor(() => { const x = linha("Conta Microsoft"); within(x).getByText("Precisa reconectar"); return x; });
    expect(texto(l)).toContain("Interrompido em 28/11 às 06:00 · 37 e-mails não enviados (34 cobranças de certidão).");
    expect(texto(l)).toContain("Esta conta também envia a cobrança automática de certidões, que fica suspensa até a conexão ser concluída.");
    expect(within(l).getByRole("button", { name: "Ver envios com falha" })).toBeTruthy();
    expect(within(l).getByRole("button", { name: "Reconectar" }).className).toContain("k-botao--cheio");
    // o teste fica desligado com o motivo
    const botaoTeste = within(linha("E-mail de teste")).getByRole("button", { name: "Enviar e-mail de teste" }) as HTMLButtonElement;
    expect(botaoTeste.disabled).toBe(true);
    expect(texto(linha("E-mail de teste"))).toContain("Reconecte a conta Microsoft antes.");
  });

  it("para a administração, a lista do que falhou é Administração › Envios", async () => {
    const recusa = { recusada_em: "2026-11-28T06:00:00-04:00", nao_enviados: 2, cobrancas: 0 };
    responder({ "/api/correio/status": conectada({ recusa }), "/api/correio/conferir": conferida("reconectar", null, { recusa }) });
    render(<MinhaConta usuario={ADM} />);
    const link = await screen.findByRole("link", { name: "Ver envios com falha em Administração › Envios" });
    expect(link.getAttribute("href")).toBe("/admin/envios");
    expect(texto(linha("Conta Microsoft"))).toContain("2 e-mails não enviados.");
  });

  it("a Microsoft não respondeu à conferência: Não conferida, com Conferir novamente", async () => {
    let n = 0;
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": () => {
      n += 1; if (n === 1) throw new Error("fora do ar"); return conferida("ok", "maria@exemplo.com.br");
    } });
    render(<MinhaConta usuario={ENG} />);
    expect(await screen.findByText("Não conferida")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Conferir novamente" }));
    expect(await screen.findByText("Conectada")).toBeTruthy();
  });

  it("não conectada: conectar mostra os três passos com o código; o teste fica desligado até terminar", async () => {
    let status: object = { configurado: true, conectado: false, login: NENHUM, assinatura: false };
    responder({ "/api/correio/status": () => status, "/api/correio/conectar": () => {
      status = { configurado: true, conectado: false, assinatura: false,
        login: { estado: "aguardando", user_code: "ABCD-1234", verification_uri: "https://microsoft.com/devicelogin" } };
      return status;
    } });
    render(<MinhaConta usuario={ENG} />);
    expect(await within(await waitFor(() => linha("Conta Microsoft"))).findByText("Não conectada")).toBeTruthy();
    expect(api).not.toHaveBeenCalledWith("/api/correio/conferir", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Conectar a conta Microsoft" }));
    expect((await screen.findByLabelText("Código da Microsoft") as HTMLInputElement).value).toBe("ABCD-1234");
    expect(screen.getByText("Aguardando a Microsoft")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Abrir a página da Microsoft/ }).getAttribute("href")).toBe("https://microsoft.com/devicelogin");
    expect(texto(linha("E-mail de teste"))).toContain("Termine a conexão com a Microsoft antes.");
  });

  it("código expirado, acesso recusado e erro têm cada um a sua mensagem e o botão para tentar de novo", async () => {
    const casos: [string, string, string][] = [
      ["expirado", "O código expirou antes da conclusão.", "Solicitar outro código"],
      ["recusado", "A Microsoft recusou o acesso.", "Tentar novamente"],
      ["erro", "A Microsoft não respondeu à solicitação do código.", "Tentar novamente"],
    ];
    for (const [estado, frase, botao] of casos) {
      responder({ "/api/correio/status": { configurado: true, conectado: false, login: { ...NENHUM, estado } } });
      render(<MinhaConta usuario={ENG} />);
      expect(await screen.findByText(frase)).toBeTruthy();
      expect(screen.getByRole("button", { name: botao })).toBeTruthy();
      cleanup();
    }
  });

  it("sem Microsoft 365 no servidor: Não configurado, sem botão de conectar", async () => {
    responder({ "/api/correio/status": { configurado: false, conectado: false, login: NENHUM } });
    render(<MinhaConta usuario={ENG} />);
    expect(await screen.findByText("Não configurado")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Conectar/ })).toBeNull();
  });

  it("a leitura do estado falhou: a Falha com Tentar novamente; o cartão do acesso continua", async () => {
    let n = 0;
    responder({ "/api/correio/status": () => { n += 1; if (n === 1) throw new Error("fora do ar"); return { configurado: true, conectado: false, login: NENHUM }; } });
    render(<MinhaConta usuario={ENG} />);
    expect(await screen.findByText("Não foi possível ler o estado do e-mail.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alterar senha" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Não conectada")).toBeTruthy();
  });

  it("o avatar acende vermelho com a recusa e amarelo sem conexão; nada quando envia (decisão 5)", () => {
    expect(situacaoDoAvatar({ configurado: true, conectado: true, login: NENHUM, recusa: { recusada_em: "x", nao_enviados: 0, cobrancas: 0 } }))
      .toEqual({ tom: "ruim", texto: "Precisa reconectar" });
    expect(situacaoDoAvatar({ configurado: true, conectado: false, login: NENHUM })).toEqual({ tom: "alerta", texto: "Não conectada" });
    expect(situacaoDoAvatar({ configurado: true, conectado: true, login: NENHUM })).toBeNull();
    expect(situacaoDoAvatar({ configurado: false, conectado: false, login: NENHUM })).toBeNull();
  });
});

describe("Minha conta: assinatura e e-mail de teste", () => {
  it("o teste vai e diz para onde e a que horas", async () => {
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br"),
      "/api/correio/teste": { remetente: "maria@exemplo.com.br" } });
    render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    fireEvent.click(screen.getByRole("button", { name: "Enviar e-mail de teste" }));
    expect(await screen.findByText(/^Enviado às \d\d:\d\d para maria@exemplo\.com\.br\.$/)).toBeTruthy();
  });

  it("o teste recusado pela Microsoft passa a linha para Precisa reconectar", async () => {
    let recusada = false;
    responder({ "/api/correio/status": () => conectada(recusada ? { recusa: { recusada_em: "2026-12-04T09:00:00-04:00", nao_enviados: 0, cobrancas: 0 } } : {}),
      "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br"),
      "/api/correio/teste": () => { recusada = true; throw new ApiErro(409, "A Microsoft recusou", { codigo: "reconectar" }); } });
    render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    fireEvent.click(screen.getByRole("button", { name: "Enviar e-mail de teste" }));
    expect(await screen.findByText("Teste não enviado: a Microsoft recusou a conexão salva.")).toBeTruthy();
    expect(await screen.findByText("Precisa reconectar")).toBeTruthy();
  });

  it("imagem que não é PNG nem JPG, ou maior que 1 MB, é recusada sem chamar o servidor", async () => {
    responder({ "/api/correio/status": conectada({ assinatura: false }), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br") });
    const { container } = render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    const entrada = container.querySelector<HTMLInputElement>("#assinatura input[type=file]")!;
    fireEvent.change(entrada, { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
    expect(await screen.findByText("A imagem precisa ser PNG ou JPG.")).toBeTruthy();
    const grande = new File([new Uint8Array(1024 * 1024 + 1)], "a.png", { type: "image/png" });
    fireEvent.change(entrada, { target: { files: [grande] } });
    expect(await screen.findByText(/A imagem passa de 1 MB/)).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("imagem PNG vai para /api/correio/assinatura e a linha diz que foi salva", async () => {
    responder({ "/api/correio/status": conectada({ assinatura: false }), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br") });
    apiForm.mockResolvedValue(conectada({ assinatura: true }));
    const { container } = render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    const entrada = container.querySelector<HTMLInputElement>("#assinatura input[type=file]")!;
    fireEvent.change(entrada, { target: { files: [new File(["png"], "a.png", { type: "image/png" })] } });
    expect(await screen.findByText("Assinatura salva.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledWith("/api/correio/assinatura", expect.any(FormData), expect.any(Function));
    expect(within(linha("Assinatura")).getByText("Cadastrada")).toBeTruthy();
  });

  it("a imagem que sobe mostra a porcentagem; recusada, o motivo e tentar de novo com a mesma, com a anterior ainda na tela", async () => {
    responder({ "/api/correio/status": conectada(), "/api/correio/conferir": conferida("ok", "maria@exemplo.com.br") });
    let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: unknown) => void;
    apiForm.mockImplementationOnce((_c: string, _fd: FormData, aoProgresso: typeof andar) => new Promise((_ok, erro) => { andar = aoProgresso; recusar = erro; }));
    const { container } = render(<MinhaConta usuario={ENG} />);
    await screen.findByText("Conectada");
    fireEvent.change(container.querySelector<HTMLInputElement>("#assinatura input[type=file]")!, { target: { files: [new File(["png"], "nova.png", { type: "image/png" })] } });
    act(() => { andar({ enviados: 1, total: 4 }); });
    await demorar();
    expect(texto(container.querySelector(".k-anexo-arquivo")!)).toMatch(/^nova\.pngEnviando… 25%/);
    expect(screen.getByRole("img", { name: /Prévia da assinatura/ })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Alterar a imagem" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { recusar(new ApiErro(422, "A imagem da assinatura está incompleta ou corrompida.")); });
    const recusada = screen.getByRole("alert");
    expect(recusada.textContent).toContain("nova.pngA imagem da assinatura está incompleta ou corrompida.");
    apiForm.mockResolvedValueOnce(conectada());
    fireEvent.click(within(recusada).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Assinatura salva.")).toBeTruthy();
    expect(((apiForm.mock.lastCall![1] as FormData).get("arquivo") as File).name).toBe("nova.png");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// Remover age no primeiro clique e a mensagem oferece o Desfazer (decisão do dono, #1004, #1046). O servidor não guarda a
// imagem removida: a tela a lê antes de remover, e o Desfazer a manda de volta.
describe("Minha conta: remover a assinatura com Desfazer", () => {
  const BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const DESFEITA = "/api/correio/assinatura";
  /** O servidor da assinatura: guarda se ela existe; a leitura da imagem é a que o teste der. */
  function servidor(imagem?: () => Response | Promise<Response>) {
    const s = { existe: true, bytes: BYTES, enviadas: [] as File[] };
    responder({ "/api/correio/status": () => conectada({ assinatura: s.existe }), "/api/correio/conferir": () => conferida("ok", "maria@exemplo.com.br", { assinatura: s.existe }),
      [DESFEITA]: () => { s.existe = false; return conectada({ assinatura: false }); } });
    apiForm.mockImplementation(async (_c: string, fd: FormData) => { s.enviadas.push(fd.get("arquivo") as File); s.existe = true; return conectada(); });
    vi.stubGlobal("fetch", vi.fn(async () => (imagem ? imagem() : !s.existe ? new Response("", { status: 404 })
      : new Response(s.bytes, { headers: { "Content-Type": "image/png" } }))));
    return s;
  }
  const removidas = () => api.mock.calls.filter(c => c[0] === DESFEITA && c[1]?.method === "DELETE").length;
  const pagina = (dentro = true) => <ProvedorMensagens>{dentro ? <MinhaConta usuario={ENG} /> : <p>Outra página</p>}</ProvedorMensagens>;
  const abrir = async () => { const r = render(pagina()); await screen.findByText("Conectada"); return r; };
  const remover = () => fireEvent.click(screen.getByRole("button", { name: "Remover" }));
  const desfazer = () => fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));

  it("remove no primeiro clique, sem “tem certeza?”, e o Desfazer devolve a mesma imagem", async () => {
    const s = servidor();
    await abrir();
    remover();
    const agindo = screen.getByRole("button", { name: "Removendo…" });
    fireEvent.click(agindo);
    const aviso = (await screen.findByText("Assinatura removida.")).closest(".k-toast")!;
    expect(texto(aviso)).toContain("Os e-mails passam a ser enviados sem assinatura.");
    expect(removidas()).toBe(1);
    expect(within(linha("Assinatura")).getByText("Sem assinatura")).toBeTruthy();
    desfazer();
    expect(await screen.findByText("Assinatura de volta.")).toBeTruthy();
    expect(within(linha("Assinatura")).getByText("Cadastrada")).toBeTruthy();
    const [volta] = s.enviadas;
    expect([volta.type, volta.size]).toEqual(["image/png", BYTES.length]);
    expect(new Uint8Array(await volta.arrayBuffer())).toEqual(BYTES);
  });

  it.each([["o servidor falhou", () => new Response("", { status: 500 }), "Não foi possível ler a imagem atual."],
    ["a rede caiu", () => Promise.reject(new TypeError("Failed to fetch")), "Sem conexão com o servidor."]])(
    "sem conseguir ler a imagem que o Desfazer devolveria (%s), nada se remove", async (_caso, imagem, motivo) => {
      servidor(imagem);
      await abrir();
      remover();
      expect(texto(await screen.findByRole("alert"))).toBe(`${motivo} A imagem anterior foi mantida.`);
      expect(removidas()).toBe(0);
      expect(screen.getByRole("button", { name: "Remover" })).toBeTruthy();
    });

  it("com outra imagem já salva, noutra aba, nada se troca, e a página a mostra", async () => {
    const s = servidor();
    await abrir();
    remover();
    await screen.findByText("Assinatura removida.");
    Object.assign(s, { existe: true, bytes: new Uint8Array([137, 80, 78, 71, 9]) });      // salva noutra aba
    desfazer();
    const recusa = await screen.findByRole("alert");
    expect(texto(recusa)).toContain("Não foi possível trazer a assinatura de voltaJá há uma assinatura salva.");
    expect(within(recusa).queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(s.enviadas).toEqual([]);
    expect(within(linha("Assinatura")).getByText("Cadastrada")).toBeTruthy();
  });

  it("o Desfazer que falha não perde a imagem: “Tentar novamente” a devolve", async () => {
    const s = servidor();
    await abrir();
    remover();
    await screen.findByText("Assinatura removida.");
    apiForm.mockRejectedValueOnce(new ApiErro(500, "Não foi possível gravar a assinatura agora"));
    desfazer();
    const recusa = await screen.findByRole("alert");
    expect(texto(recusa)).toContain("Não foi possível trazer a assinatura de voltaNão foi possível gravar a assinatura agora.");
    fireEvent.click(within(recusa).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByText("Trazendo de volta…")).toBeTruthy();
    expect(await screen.findByText("Assinatura de volta.")).toBeTruthy();
    expect(s.enviadas.map(f => f.size)).toEqual([BYTES.length]);
  });

  // o servidor devolvia a imagem, a resposta se perdia, e a mensagem dizia que nao deu; tentar de novo era recusado
  it("o Desfazer cuja resposta se perdeu, com a imagem já de volta: diz que voltou, e a página mostra", async () => {
    const s = servidor();
    await abrir();
    remover();
    await screen.findByText("Assinatura removida.");
    apiForm.mockImplementationOnce(async () => { s.existe = true; throw new ApiErro(0, "Sem conexão com o servidor."); });
    desfazer();
    expect(await screen.findByText("Assinatura de volta.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(within(linha("Assinatura")).getByText("Cadastrada")).toBeTruthy());
  });

  describe("a remoção cuja resposta se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    /** O DELETE cai; `saiu`: o servidor chegou a remover; `fora`: nem a releitura responde. */
    async function removerSemResposta({ saiu = false, fora = false }) {
      const s = servidor();
      let caiu = false;
      responder({ "/api/correio/conferir": () => conferida("ok", "maria@exemplo.com.br"),
        "/api/correio/status": () => { if (caiu && fora) throw QUEDA; return conectada({ assinatura: s.existe }); },
        [DESFEITA]: () => { caiu = true; if (saiu) s.existe = false; throw QUEDA; } });
      await abrir();
      remover();
      return s;
    }

    it("a imagem saiu: a página diz isso, com o Desfazer, em vez de dizer que ela ficou", async () => {
      await removerSemResposta({ saiu: true });
      expect(await screen.findByText("Assinatura removida.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Desfazer" })).toBeTruthy();
      expect(within(linha("Assinatura")).getByText("Sem assinatura")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("a imagem ficou: a página confere e diz que ela foi mantida", async () => {
      await removerSemResposta({});
      expect(texto(await screen.findByRole("alert"))).toBe("Sem conexão com o servidor. A imagem anterior foi mantida.");
    });

    it("nem a conta se lê: a página não diz que a imagem ficou", async () => {
      await removerSemResposta({ saiu: true, fora: true });
      expect(texto(await screen.findByRole("alert"))).toBe("Não foi possível confirmar se a assinatura saiu. Sem conexão com o servidor.");
    });

    it("com o servidor de volta, a página diz que ela saiu, com o Desfazer", async () => {
      const s = servidor();
      let fora = false;
      responder({ "/api/correio/conferir": () => conferida("ok", "maria@exemplo.com.br"),
        "/api/correio/status": () => { if (fora) throw QUEDA; return conectada({ assinatura: s.existe }); },
        [DESFEITA]: () => { fora = true; s.existe = false; throw QUEDA; } });
      await abrir();
      remover();
      await screen.findByRole("alert");
      fora = false;
      expect(await screen.findByText("Assinatura removida.", undefined, { timeout: 3000 })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Desfazer" })).toBeTruthy();
      expect(within(linha("Assinatura")).getByText("Sem assinatura")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([["recusou", new ApiErro(503, "Não foi possível tirar a assinatura agora"), "Não foi possível remover a assinatura", "Não foi possível tirar a assinatura agora."],
      ["não respondeu", QUEDA, "Confira se a assinatura saiu", "A resposta do servidor não chegou."]])("quem saiu da página lê na mensagem quando o servidor %s", async (_caso, erro, titulo, motivo) => {
      servidor();
      let recusar!: (e: unknown) => void, fora = false;
      responder({ "/api/correio/conferir": () => conferida("ok", "maria@exemplo.com.br"),
        "/api/correio/status": () => { if (fora) throw QUEDA; return conectada(); }, [DESFEITA]: () => new Promise((_ok, r) => { recusar = r; }) });
      const { rerender } = await abrir();
      remover();
      await waitFor(() => expect(removidas()).toBe(1));
      rerender(pagina(false));
      fora = true;
      await act(async () => recusar(erro));
      const alerta = await screen.findByRole("alert");
      expect([".k-toast__titulo", ".k-toast__texto"].map(c => alerta.querySelector(c)!.textContent)).toEqual([titulo, motivo]);
    });
  });

  it("a imagem nova que entrou e ficou sem resposta vale como salva", async () => {
    const s = servidor();
    s.existe = false;
    const { container } = await abrir();
    apiForm.mockImplementation(async (_c: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => {
      aoProgresso({ enviados: 9, total: 9 });
      s.existe = true;
      throw new ApiErro(0, "Sem conexão com o servidor.");
    });
    fireEvent.change(container.querySelector<HTMLInputElement>("#assinatura input[type=file]")!, { target: { files: [new File([BYTES], "a.png", { type: "image/png" })] } });
    expect(await screen.findByText("Assinatura salva.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("quem saiu da página e voltou vê a assinatura de volta", async () => {
    servidor();
    const { rerender } = await abrir();
    remover();
    await screen.findByText("Assinatura removida.");
    rerender(pagina(false));
    rerender(pagina());
    await screen.findByText("Conectada");
    expect(within(linha("Assinatura")).getByText("Sem assinatura")).toBeTruthy();
    desfazer();
    await screen.findByText("Assinatura de volta.");
    expect(within(linha("Assinatura")).getByText("Cadastrada")).toBeTruthy();
  });
});

describe("Minha conta: a senha numa janela", () => {
  function abrir() {
    responder({ "/api/correio/status": { configurado: true, conectado: false, login: NENHUM }, "/api/auth/senha": { ok: true } });
    render(<MinhaConta usuario={ENG} />);
    fireEvent.click(screen.getByRole("button", { name: "Alterar senha" }));
    return screen.getByRole("dialog", { name: "Alterar senha" });
  }
  function preencher(atual: string, nova: string, conf: string) {
    fireEvent.change(screen.getByLabelText("Senha atual"), { target: { value: atual } });
    fireEvent.change(screen.getByLabelText(/^Senha nova/), { target: { value: nova } });
    fireEvent.change(screen.getByLabelText("Confirmar a senha nova"), { target: { value: conf } });
  }
  const salvar = () => act(async () => { fireEvent.submit(document.getElementById("form-senha")!); });

  it("campos vazios e confirmação diferente mostram o erro embaixo de cada um e não chamam o servidor", async () => {
    abrir();
    await salvar();
    expect(screen.getByText("Digite a sua senha atual.")).toBeTruthy();
    expect(screen.getByText("Digite a senha nova (mínimo de 10 caracteres).")).toBeTruthy();
    preencher("velha-123", "curta", "outra");
    await salvar();
    expect(screen.getByText("A senha nova precisa de pelo menos 10 caracteres (tem 5).")).toBeTruthy();
    expect(screen.getByText("A confirmação não confere com a senha nova.")).toBeTruthy();
    expect(api).not.toHaveBeenCalledWith("/api/auth/senha", expect.anything());
  });

  it("enquanto a senha troca, a janela fica presa: sem o X, e o Esc não pergunta por uma perda que não existe", async () => {
    abrir();
    const servidor = api.getMockImplementation()!;
    api.mockImplementation((...a: unknown[]) => (a[0] === "/api/auth/senha" ? new Promise(() => {}) : servidor(...a)));
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);
    preencher("senha-velha-123", "senha-nova-456", "senha-nova-456");
    await salvar();
    fireEvent.keyDown(document.body, { key: "Escape" });
    const janela = screen.getByRole("dialog", { name: "Alterar senha" });
    expect([confirmar.mock.calls.length, within(janela).queryByRole("button", { name: "Fechar" })]).toEqual([0, null]);
    confirmar.mockRestore();
  });

  it("manda a atual e a nova; a janela fecha e a linha diz que as outras sessões foram encerradas", async () => {
    abrir();
    preencher("senha-velha-123", "senha-nova-456", "senha-nova-456");
    await salvar();
    expect(api).toHaveBeenCalledWith("/api/auth/senha", { method: "POST", headers: { "X-Pedido": expect.stringMatching(/^[0-9a-f]{32}$/) },
      body: JSON.stringify({ senha_atual: "senha-velha-123", senha_nova: "senha-nova-456" }) });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Alterar senha" })).toBeNull());
    expect(screen.getByText("Senha alterada.")).toBeTruthy();
  });

  it("a resposta que se perde: diz que a senha pode já ter mudado, e o clique seguinte repete o mesmo pedido, sem contar erro", async () => {
    abrir();
    let fora = true;
    api.mockImplementation(async (url: string) => {
      if (url === "/api/auth/senha" && fora) throw new ApiErro(0, "Sem conexão com o servidor.");
      return { configurado: true, conectado: false, login: NENHUM };
    });
    preencher("senha-velha-123", "senha-nova-456", "senha-nova-456");
    await salvar();
    expect(screen.getByText("Não deu para confirmar: a conexão caiu, e a senha pode já ter mudado. Clique em Alterar senha de novo.")).toBeTruthy();
    fora = false;
    await salvar();
    expect(screen.getByText("Senha alterada.")).toBeTruthy();
    const pedidos = api.mock.calls.filter(c => c[0] === "/api/auth/senha").map(c => (c[1] as { headers: Record<string, string> }).headers["X-Pedido"]);
    expect(pedidos).toHaveLength(2);
    expect(pedidos[1]).toBe(pedidos[0]);
  });

  it("no 5º erro da senha atual, só “Conta temporariamente suspensa.” (decisão 6)", async () => {
    abrir();
    api.mockImplementation(async (url: string) => {
      if (url === "/api/auth/senha") throw new ApiErro(422, "Conta temporariamente suspensa", { codigo: "conta_suspensa" });
      return { configurado: true, conectado: false, login: NENHUM };
    });
    preencher("errada-errada", "senha-nova-456", "senha-nova-456");
    await salvar();
    expect(await screen.findByText("Conta temporariamente suspensa.")).toBeTruthy();
  });

  it("enquanto altera, o botão diz Alterando… e os campos ficam desligados", async () => {
    abrir();
    api.mockImplementation((url: string) => url === "/api/auth/senha" ? new Promise(() => {})
      : Promise.resolve({ configurado: true, conectado: false, login: NENHUM }));
    preencher("senha-velha-123", "senha-nova-456", "senha-nova-456");
    await salvar();
    expect(screen.getByRole("button", { name: "Alterando…" }).getAttribute("aria-disabled")).toBe("true");
    expect((screen.getByLabelText("Senha atual") as HTMLInputElement).disabled).toBe(true);
  });

  it("o olho mostra e esconde a senha", () => {
    abrir();
    const campo = screen.getByLabelText("Senha atual") as HTMLInputElement;
    expect(campo.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar senha atual" }));
    expect(campo.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Ocultar senha atual" }));
    expect(campo.type).toBe("password");
  });
});

describe("Minha conta: últimos acessos", () => {
  it("abre a lista sob demanda; com entradas recusadas, o aviso para alterar a senha", async () => {
    responder({ "/api/auth/acessos": [
      { data: "2026-12-04T13:00:00Z", sucesso: false, local: "Fora do escritório", navegador: "Chrome" },
      { data: "2026-12-03T12:00:00Z", sucesso: true, local: "Escritório", navegador: "Chrome" },
    ] });
    render(<MinhaConta usuario={DIR} />);
    expect(api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ver os 10 últimos" }));
    expect(await screen.findByText(/Uma entrada recusada nos 10 últimos acessos/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alterar senha agora" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ocultar" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("sem acesso registrado, uma linha curta; a falha de leitura oferece Tentar novamente", async () => {
    responder({ "/api/auth/acessos": [] });
    render(<MinhaConta usuario={DIR} />);
    fireEvent.click(screen.getByRole("button", { name: "Ver os 10 últimos" }));
    expect(await screen.findByText("Nenhum acesso registrado.")).toBeTruthy();
    cleanup();
    responder({ "/api/auth/acessos": () => { throw new Error("fora do ar"); } });
    render(<MinhaConta usuario={DIR} />);
    fireEvent.click(screen.getByRole("button", { name: "Ver os 10 últimos" }));
    expect(await screen.findByText("Não foi possível ler os últimos acessos.")).toBeTruthy();
  });
});

function texto(el: Element): string {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

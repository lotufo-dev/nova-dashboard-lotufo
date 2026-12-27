import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PedidoDaResposta } from "./RespostaAoPedido";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { demorar, sairDaVista } from "./arquivosTeste";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import { guardarRascunho, rascunhoGuardado } from "./rascunho";
import type { RespostaOrgao } from "./respostasOrgao";
import { TEMPO_DE_VER } from "./tempoDeVer";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({})), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const base: RespostaOrgao = {
  id: 7, medicao_id: 3, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: "Fiscal do contrato",
  recebida_em: "2026-11-10T14:00:00Z", assunto: "RES: Nota fiscal", trecho: "Falta a CNO.", anexos: [],
  envio_tipo: "protocolo", classificacao: "pediu_documento", pedido_aberto: true, responde_pelo_sistema: true, atendimento: null,
};

describe("Pedido do órgão no cartão da resposta (#1017)", () => {
  beforeEach(() => { api.mockReset(); api.mockResolvedValue({}); });
  afterEach(cleanup);

  it("pedido de documento aberto na conversa da nota: os dois atos", () => {
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    expect(screen.getByRole("button", { name: "Responder com documento" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Respondi por fora" })).toBeTruthy();
  });

  it("pedido que não se responde pelo sistema: só o Respondi por fora", () => {
    render(<PedidoDaResposta r={{ ...base, responde_pelo_sistema: false }} medicaoId={3} aoMudar={() => {}} />);
    expect(screen.queryByRole("button", { name: "Responder com documento" })).toBeNull();
    expect(screen.getByRole("button", { name: "Respondi por fora" })).toBeTruthy();
  });

  it("quem só consulta não vê ato; sem pedido, nada aparece", () => {
    const { container, rerender } = render(<PedidoDaResposta r={base} medicaoId={3} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<PedidoDaResposta r={{ ...base, classificacao: "aprovou", pedido_aberto: false }} medicaoId={3} aoMudar={() => {}} />);
    expect(container.textContent).toBe("");
  });

  it("Respondi por fora grava o dia e avisa a tela", async () => {
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    fireEvent.change(screen.getByLabelText(/Dia da resposta/), { target: { value: "2026-11-11" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/respondi-por-fora",
      { method: "POST", body: JSON.stringify({ dia: "2026-11-11" }) });
  });

  it("Respondi por fora esquece o e-mail que se escreveu para este pedido, e só o dele", async () => {
    guardarRascunho("resposta:/api/medicoes/3/respostas-orgao/7", { m: {} });
    guardarRascunho("resposta:/api/medicoes/3/respostas-orgao/8", { m: {} });
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect([7, 8].map(n => rascunhoGuardado(`resposta:/api/medicoes/3/respostas-orgao/${n}`) !== undefined)).toEqual([false, true]);
  });

  it("Respondi por fora: enquanto grava, não dá para cancelar", async () => {
    api.mockReturnValue(new Promise(() => {}));
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    const janela = screen.getByRole("dialog", { name: "Respondi por fora" });
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar" }));
    expect((within(janela).getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
  });

  it("fechado: diz como e oferece Reabrir", async () => {
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={{ ...base, pedido_aberto: false, responde_pelo_sistema: false,
      atendimento: { como: "outlook", em: "2026-11-11T12:00:00+00:00", por: "engenharia@lotufo.com" } }} medicaoId={3} aoMudar={aoMudar} />);
    expect(screen.getByText(/Atendido por e-mail enviado pelo Outlook em/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reabrir" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/reabrir", { method: "POST" });
  });

  describe("os documentos soltos juntos", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    /** Guarda cada arquivo, uma vez so' (repetir devolve a mesma lista); `cai` diz o que acontece depois de guardar o de um nome. */
    function servidor(cai: (nome: string, s: { fora: boolean }) => Error | null = () => null) {
      const s = { fora: false, arquivos: [] as { id: number; nome: string; tamanho: number }[] };
      const situacao = () => ({ recusa: null, arquivos: [...s.arquivos], reserva: null, documentos_da_obra: [] });
      api.mockImplementation(async (...a: unknown[]) => {
        if (s.fora) throw QUEDA;
        const tirado = /arquivos\/(\d+)\/tirar$/.exec(a[0] as string);
        if (tirado) { s.arquivos = s.arquivos.filter(x => x.id !== Number(tirado[1])); const e = cai("tirar", s); if (e) throw e; }
        return situacao();
      });
      apiForm.mockReset().mockImplementation(async (_url: string, fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => {
        if (s.fora) throw QUEDA;
        aoProgresso({ enviados: 9, total: 9 });
        const f = fd.get("arquivo") as File;
        if (f.name === "invalido.pdf") throw new ApiErro(422, "Arquivo inválido.");
        if (s.arquivos.some(x => x.nome === f.name)) return situacao();
        s.arquivos.push({ id: s.arquivos.length + 1, nome: f.name, tamanho: f.size });
        const e = cai(f.name, s);
        if (e) throw e;
        return situacao();
      });
      return s;
    }
    async function abrir() {
      render(<ProvedorMensagens><PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} /></ProvedorMensagens>);
      fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
      await screen.findByText("Documento pedido");
    }
    const soltar = (...nomes: string[]) => act(async () => { fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: nomes.map(n => new File(["a"], n, { type: "application/pdf" })) } }); });
    const anexados = () => screen.queryAllByRole("button", { name: /^Tirar / }).map(b => b.getAttribute("aria-label")!.slice(6));
    const recusados = () => screen.queryAllByRole("alert").map(a => a.querySelector(".k-anexo-arquivo__texto")?.textContent ?? a.textContent);
    const enviados = () => apiForm.mock.calls.map(c => ((c[1] as FormData).get("arquivo") as File).name);

    // o recusado segurava os outros, e o motivo dizia quais ficaram por enviar
    it("o recusado fica com o motivo dele e não segura os outros; tentar de novo manda só ele", async () => {
      servidor();
      await abrir();
      await soltar("primeiro.pdf", "invalido.pdf", "terceiro.pdf");
      await waitFor(() => expect(anexados()).toEqual(["primeiro.pdf", "terceiro.pdf"]));
      expect(recusados()).toEqual(["invalido.pdfArquivo inválido."]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
      expect(enviados()).toEqual(["primeiro.pdf", "invalido.pdf", "terceiro.pdf", "invalido.pdf"]);
      fireEvent.click(screen.getByRole("button", { name: "Desistir de invalido.pdf" }));
      expect(recusados()).toEqual([]);
    });

    it("a confirmação que não chega de um arquivo que entrou: ele vale, uma vez só, e o seguinte vai", async () => {
      servidor(nome => (nome === "primeiro.pdf" ? QUEDA : null));
      await abrir();
      await soltar("primeiro.pdf", "segundo.pdf");
      await waitFor(() => expect(anexados()).toEqual(["primeiro.pdf", "segundo.pdf"]));
      expect(recusados()).toEqual([]);
    });

    it("o erro do servidor depois de guardar: a lista mostra o arquivo, e tentar de novo não o repete", async () => {
      servidor(nome => (nome === "primeiro.pdf" ? new ApiErro(503, "Servidor indisponível.") : null));
      await abrir();
      await soltar("primeiro.pdf", "segundo.pdf");
      await waitFor(() => expect(anexados()).toEqual(["primeiro.pdf", "segundo.pdf"]));
      expect(recusados()).toEqual(["primeiro.pdfServidor indisponível."]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
      expect([anexados(), recusados()]).toEqual([["primeiro.pdf", "segundo.pdf"], []]);
    });

    it("sem servidor depois de entregue: diz que não sabe; com ele de volta, o documento aparece sozinho", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const s = servidor((_nome, x) => { x.fora = true; return QUEDA; });
        await abrir();
        await soltar("primeiro.pdf");
        expect([recusados(), anexados()]).toEqual([[`primeiro.pdf${SEM_RESPOSTA_DO_ENVIO}`], []]);
        s.fora = false;
        await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
        expect([recusados(), anexados()]).toEqual([[], ["primeiro.pdf"]]);
      } finally { vi.useRealTimers(); }
    });

    it("tirar um documento com a resposta perdida: a lista mostra o que o servidor tem, sem recusa", async () => {
      servidor(nome => (nome === "tirar" ? QUEDA : null));
      await abrir();
      await soltar("primeiro.pdf", "segundo.pdf");
      await waitFor(() => expect(anexados()).toHaveLength(2));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tirar primeiro.pdf" })); });
      expect([anexados(), recusados()]).toEqual([["segundo.pdf"], []]);
    });
  });

  // a tela dizia "Sem conexão com o servidor", com o pedido ja' respondido ou reaberto
  describe("a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const FECHADO = { ...base, pedido_aberto: false, responde_pelo_sistema: false, atendimento: { como: "fora" as const, em: "2026-11-11T12:00:00Z", por: null, dia: "2026-11-11" } };
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });
    /** Grava o primeiro pedido e perde a resposta, com o servidor `fora` depois; recusa os seguintes. */
    function servidor(r: RespostaOrgao) {
      const s = { fora: false, pedidos: 0, r };
      api.mockImplementation(async (...a: unknown[]) => {
        const op = a[1] as { method?: string; body?: string } | undefined;
        if (s.fora) throw QUEDA;
        if (op?.method !== "POST") return [s.r];
        if (++s.pedidos > 1) throw new ApiErro(409, "O pedido já está fechado");
        s.r = (a[0] as string).endsWith("/reabrir") ? base : { ...FECHADO, atendimento: { ...FECHADO.atendimento, dia: JSON.parse(op.body!).dia } };
        s.fora = true;
        throw QUEDA;
      });
      return s;
    }
    const clicar = (nome: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name: nome })); });
    const segundo = () => act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
    const registrarFora = async () => { fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
      fireEvent.change(screen.getByLabelText(/Dia da resposta/), { target: { value: "2026-11-11" } }); await clicar("Registrar"); };

    it.each([
      ["Respondi por fora", base, registrarFora, "se a resposta por fora foi registrada", "Pedido registrado como respondido por fora."],
      ["Reabrir", FECHADO, () => clicar("Reabrir"), "se o pedido foi reaberto", "Pedido reaberto."],
    ] as const)("%s: sem servidor, diz que não sabe; com ele de volta, termina sozinho", async (_nome, r, agir, se, feito) => {
      const s = servidor(r), aoMudar = vi.fn();
      render(<ProvedorMensagens><PedidoDaResposta r={r} medicaoId={3} aoMudar={aoMudar} /></ProvedorMensagens>);
      await agir();
      expect(screen.getByRole("alert").textContent).toBe(`Não foi possível confirmar ${se}. Sem conexão com o servidor.`);
      s.fora = false;
      await segundo();
      expect(screen.getByText(feito)).toBeTruthy();
      expect([aoMudar.mock.calls.length, s.pedidos, screen.queryByRole("dialog"), screen.queryByRole("alert")]).toEqual([1, 1, null, null]);
    });

    it("corrigir o dia e registrar de novo não confirma o dia que não foi", async () => {
      const s = servidor(base);
      render(<ProvedorMensagens><PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} /></ProvedorMensagens>);
      await registrarFora();
      s.fora = false;
      fireEvent.change(screen.getByLabelText(/Dia da resposta/), { target: { value: "2026-11-10" } });
      await clicar("Registrar");
      expect(screen.getByRole("alert").textContent).toBe(`O pedido já está fechado. ${JA_ENTROU}`);
      expect([s.pedidos, screen.queryByText("Pedido registrado como respondido por fora.")]).toEqual([2, null]);
    });
  });

  it("Responder com documento: a janela que não abre diz o motivo, e Tentar novamente a abre", async () => {
    let caido = true;
    api.mockImplementation(async (...a: unknown[]) => {
      if (a[0] !== "/api/medicoes/3/respostas-orgao/7/resposta") return {};
      if (caido) throw new ApiErro(500, "O servidor não respondeu.");
      return { recusa: null, arquivos: [], documentos_da_obra: [], reserva: null };
    });
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    const janela = within(screen.getByRole("dialog", { name: "Responder com documento" }));
    expect(await janela.findByText("O servidor não respondeu.")).toBeTruthy();
    const montar = janela.getByRole("button", { name: "Montar o e-mail" }) as HTMLButtonElement;
    expect(montar.disabled).toBe(true);
    caido = false;
    fireEvent.click(janela.getByRole("button", { name: "Tentar novamente" }));
    expect(await janela.findByText("Documento pedido")).toBeTruthy();
    expect([janela.queryByText("O servidor não respondeu."), montar.disabled]).toEqual([null, false]);
  });

  it("Responder com documento: escolhe da obra, monta e envia na conversa", async () => {
    const aoMudar = vi.fn();
    api.mockImplementation(async (...a: unknown[]) => {
      const url = a[0] as string;
      if (url.endsWith("/resposta")) {
        if ((a[1] as { method?: string } | undefined)?.method === "POST") return { envio_id: 1, na_conversa: true };
        return { recusa: null, arquivos: [], reserva: null, documentos_da_obra: [
          { chave: "cno", grupo: "Obra", nome: "Comprovante do CNO - Obra.pdf", detalhe: null, tamanho: 2048 }] };
      }
      if (url.endsWith("/resposta/previa")) return {
        para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal", corpo: "Encaminho o documento.",
        total: 2048, limite: 25 * 1024 * 1024, pendencias: [], resposta: { assunto: "Nota fiscal", enviado_em: "2026-11-09T10:00:00+00:00" },
        anexos: [{ nome: "Comprovante do CNO - Obra.pdf", tamanho: 2048, sha256: "a".repeat(64), origem: "obra" }] };
      return [];
    });
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Comprovante do CNO/ }));
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    await screen.findByText(/Em resposta a Nota fiscal/);
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/resposta/previa",
      { method: "POST", body: JSON.stringify({ documentos: ["cno"] }) });
    fireEvent.click(screen.getByRole("button", { name: "Enviar resposta" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    const envio = api.mock.calls.find(c => c[0] === "/api/medicoes/3/respostas-orgao/7/resposta" && (c[1] as { method?: string })?.method === "POST");
    expect(envio).toBeTruthy();
    const corpo = JSON.parse((envio![1] as { body: string }).body);
    expect(corpo.documentos).toEqual(["cno"]);
    expect(corpo.anexos_previa).toEqual([{ nome: "Comprovante do CNO - Obra.pdf", tamanho: 2048, sha256: "a".repeat(64) }]);
  });
});

describe("Responder com documento: o arquivo subindo e o e-mail saindo", () => {
  it("montado o e-mail, o segundo Enter e o clique impaciente não o mandam: o foco vai para ele, e o Enviar espera a pessoa ver", async () => {
    TEMPO_DE_VER.ms = 1000;
    api.mockImplementation(async (...a: unknown[]) => (String(a[0]).endsWith("/resposta/previa") ? PREVIA
      : (a[1] as { method?: string } | undefined)?.method === "POST" ? { envio_id: 1 } : String(a[0]).endsWith("/resposta") ? SITUACAO : []));
    const saidas = () => api.mock.calls.filter(c => String(c[0]).endsWith("/resposta") && (c[1] as { method?: string } | undefined)?.method === "POST").length;
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    const montar = await screen.findByRole("button", { name: "Montar o e-mail" });
    await waitFor(() => expect((montar as HTMLButtonElement).disabled).toBe(false));
    montar.focus();
    fireEvent.click(montar);
    const enviar = await screen.findByRole("button", { name: "Enviar resposta" });
    expect(enviar).not.toBe(montar);                                  // outro botao: nao herda o foco nem o Enter apertado
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("article", { name: "E-mail ao órgão" })));
    fireEvent.click(enviar);
    await act(async () => {});
    expect(saidas()).toBe(0);
    await waitFor(() => expect(enviar.matches(":disabled, [aria-disabled=true]")).toBe(false), { timeout: 3000 });
    fireEvent.click(enviar);
    await waitFor(() => expect(saidas()).toBe(1));
  });

  beforeEach(() => { api.mockReset(); apiForm.mockReset(); });
  afterEach(() => { cleanup(); Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });
  const SITUACAO = { recusa: null, arquivos: [{ id: 1, nome: "cno.pdf", tamanho: 2048 }], reserva: null, documentos_da_obra: [] };
  const PREVIA = { para: ["protocolo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal", corpo: "Encaminho o documento.",
    total: 2048, limite: 25 * 1024 * 1024, pendencias: [], resposta: null, anexos: [{ nome: "cno.pdf", tamanho: 2048, sha256: "a".repeat(64), origem: "anexo" }] };

  it("trocar os documentos ou fechar a janela não apaga o e-mail escrito", async () => {
    servidor();
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    const montarEmail = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
      return await screen.findByLabelText("Assunto") as HTMLTextAreaElement;
    };
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    await screen.findByText("cno.pdf");
    fireEvent.change(await montarEmail(), { target: { value: "RE: Nota fiscal, com a CNO nova" } });
    fireEvent.click(screen.getByRole("button", { name: "Trocar os documentos" }));
    expect((await montarEmail()).value).toBe("RE: Nota fiscal, com a CNO nova");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    await screen.findByText("cno.pdf");
    expect((await montarEmail()).value).toBe("RE: Nota fiscal, com a CNO nova");
  });

  /** O servidor que responde o envio quando o teste manda; `atendido`: a lista de respostas diz que o pedido fechou pelo sistema. */
  function servidor() {
    const s = { ok: (_r: unknown) => {}, erro: (_e: Error) => {}, atendido: false, situacao: { ...SITUACAO } as Record<string, unknown> };
    api.mockImplementation((...a: unknown[]) => {
      const url = a[0] as string, post = (a[1] as { method?: string } | undefined)?.method === "POST";
      if (url.endsWith("/resposta") && post) return new Promise((ok, erro) => { s.ok = ok; s.erro = erro; });
      if (url.endsWith("/resposta")) return Promise.resolve(s.situacao);
      if (url.endsWith("/resposta/previa")) return Promise.resolve(PREVIA);
      if (url.endsWith("/respostas-orgao")) return Promise.resolve([{ ...base, atendimento: s.atendido ? { como: "sistema", em: "2026-11-11T12:00:00Z", por: null } : null }]);
      return Promise.resolve([]);
    });
    return s;
  }
  async function abrir() {
    const aoMudar = vi.fn();
    render(<ProvedorMensagens><PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    const janela = screen.getByRole("dialog", { name: "Responder com documento" });
    await within(janela).findByText("Documento pedido");
    return { janela, aoMudar };
  }
  async function enviando() {
    const s = servidor();
    const aberta = await abrir();
    fireEvent.click(within(aberta.janela).getByRole("button", { name: "Montar o e-mail" }));
    fireEvent.click(await within(aberta.janela).findByRole("button", { name: "Enviar resposta" }));
    return { s, ...aberta };
  }

  it("anexar mostra o arquivo subindo, e quem gira é a ficha dele, não o “Montar o e-mail”", async () => {
    let andar!: (p: ProgressoDoEnvio) => void, entregar!: (r: unknown) => void;
    apiForm.mockImplementation((_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => new Promise(ok => { andar = aoProgresso; entregar = ok; }));
    const s = servidor(), { janela } = await abrir();
    fireEvent.change(janela.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "memoria.pdf", { type: "application/pdf" })] } });
    act(() => andar({ enviados: 4 * 1024, total: 10 * 1024 }));
    await demorar();
    expect(janela.querySelector('.k-anexo-arquivo[data-estado="enviando"]')!.textContent).toMatch(/^memoria\.pdfEnviando… 40% de 10\sKB$/);
    const montar = within(janela).getByRole("button", { name: "Montar o e-mail" }) as HTMLButtonElement;
    expect([montar.getAttribute("aria-busy"), montar.disabled]).toEqual([null, true]);
    s.situacao = { ...SITUACAO, arquivos: [...SITUACAO.arquivos, { id: 2, nome: "memoria.pdf", tamanho: 4096 }] };
    await act(async () => { entregar(s.situacao); });
    await sairDaVista();
    expect(within(janela).getByText("memoria.pdf")).toBeTruthy();
    expect(janela.querySelector("[data-estado]")).toBeNull();
    expect(montar.disabled).toBe(false);
  });

  // dizia "Pode sair desta página" e trancava a saida: sem o X, com o Esc morto
  it("a janela se fecha no meio do envio; a recusa chega na mensagem", async () => {
    const { s, janela } = await enviando();
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { s.erro(new ApiErro(422, "Anexos acima do limite do e-mail")); });
    const aviso = (await screen.findByText("Não foi possível enviar a resposta ao pedido")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.querySelector(".k-toast__texto")!.textContent).toMatch(/Anexos acima do limite do e-mail\.$/);
  });

  it("no fim do envio, a mensagem diz que saiu, para quem e a que horas", async () => {
    const { s, janela, aoMudar } = await enviando();
    expect(within(janela).getByRole("button", { name: "Enviando…" })).toBeTruthy();
    expect(within(janela).getByText(/^Pode sair desta página: o envio continua no servidor/)).toBeTruthy();
    await act(async () => { s.ok({ envio_id: 1, na_conversa: false }); });
    const aviso = (await screen.findByText("Resposta enviada ao órgão.")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.querySelector(".k-toast__texto")!.textContent).toMatch(
      /^Para protocolo@orgao-a\.exemplo\.com\.br, fiscal@orgao-a\.exemplo\.com\.br, às \d\d:\d\d\. Saiu como e-mail novo: a conversa da nota não estava na sua caixa\.$/);
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a conexão cai com o e-mail já enviado: o pedido relido confirma que saiu", async () => {
    const { s, aoMudar } = await enviando();
    s.atendido = true;
    await act(async () => { s.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
    expect(await screen.findByText("Resposta enviada ao órgão.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  // mandava olhar o Outlook com o servidor ali para dizer
  it.each([
    ["segue aberto", null, 3000, /o e-mail não saiu\. Tente novamente\./],
    ["ficou com o envio retido", { tabela: "medicao_resposta_pedido_envios", id: 5, envio_reservado_em: "2026-11-11 12:00:00", reservado_por: "Engenharia" }, 121_000,
      /o e-mail pode ter saído\. Confira a caixa de Enviados do Outlook/],
  ])("a conexão cai e o pedido %s: a janela espera o servidor dizer, e só então diz", async (_caso, reserva, prazo, motivo) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { s, janela, aoMudar } = await enviando();
      const trazidos: Element[] = [];
      Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
      s.situacao = { ...SITUACAO, reserva };
      await act(async () => { s.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      expect(within(janela).getByRole("button", { name: "Enviando…" })).toBeTruthy();
      expect(within(janela).queryByRole("alert")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(prazo));
      const alerta = within(janela).getByRole("alert");
      expect(alerta.textContent).toMatch(motivo);
      expect(trazidos).toEqual([alerta]);
      expect(!!within(janela).queryByText("Envio iniciado e não concluído por Engenharia.")).toBe(!!reserva);
      expect(within(janela).getByRole("button", { name: "Enviar resposta" })).toBeTruthy();
      expect(aoMudar).not.toHaveBeenCalled();
      s.atendido = true;
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(screen.getByText("Resposta enviada ao órgão.")).toBeTruthy();
      expect(aoMudar).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

describe("Respondi por fora, depois do envio sem resposta", () => {
  beforeEach(() => { api.mockReset(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  // a pessoa respondeu pelo Outlook e registrou; segundos depois a tela dizia que o e-mail não saiu e mandava tentar de novo
  it("o pedido já registrado como respondido por fora não volta a pedir o envio", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fora = true, atendido = false;
    api.mockImplementation(async (...a: unknown[]) => {
      const url = a[0] as string, post = (a[1] as { method?: string } | undefined)?.method === "POST";
      if (url.endsWith("/resposta/previa")) return { para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal", corpo: "Encaminho.", total: 1, limite: 10,
        pendencias: [], resposta: null, anexos: [{ nome: "cno.pdf", tamanho: 1, sha256: "a".repeat(64), origem: "anexo" }] };
      if (url.endsWith("/resposta") && post) throw new ApiErro(0, "Sem conexão com o servidor.");
      if (url.endsWith("/resposta") && fora && api.mock.calls.some(c => (c[0] as string).endsWith("/previa"))) throw new ApiErro(0, "Sem conexão com o servidor.");
      if (url.endsWith("/resposta")) return { recusa: null, arquivos: [{ id: 1, nome: "cno.pdf", tamanho: 1 }], reserva: null, documentos_da_obra: [] };
      if (url.endsWith("/respondi-por-fora")) { atendido = true; return {}; }
      if (fora) throw new ApiErro(0, "Sem conexão com o servidor.");
      return [{ ...base, atendimento: atendido ? { como: "fora", em: "2026-11-11T12:00:00Z", por: null } : null }];
    });
    render(<ProvedorMensagens><PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    const janela = within(screen.getByRole("dialog", { name: "Responder com documento" }));
    fireEvent.click(await janela.findByRole("button", { name: "Montar o e-mail" }));
    fireEvent.click(await janela.findByRole("button", { name: "Enviar resposta" }));
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(janela.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
    fireEvent.click(janela.getByRole("button", { name: "Fechar" }));
    fora = false;
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Registrar" })); });
    expect(screen.getByText("Pedido registrado como respondido por fora.")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.queryByText("Não foi possível enviar a resposta ao pedido")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("O envio retido da resposta ao pedido", () => {
  beforeEach(() => { api.mockReset(); });
  afterEach(cleanup);
  const SAIU = "Este e-mail já saiu em 10/11 às 10:05. Não envie de novo: conclua o registro do envio.";
  const RETIDA = { tabela: "medicao_resposta_pedido_envios" as const, id: 4, envio_reservado_em: "2026-11-10 14:05:00", reservado_por: "Engenharia",
    ja_saiu: null as string | null, saida: "encerrar" as const };
  const ANEXO = { nome: "CNO.pdf", tamanho: 2048, sha256: "a".repeat(64), origem: "anexado" };

  /** O servidor de mentira: o envio falha e deixa a reserva; a liberacao a tira e, com `concluido`, fecha o pedido. */
  function servidor(jaSaiu: string | null, erro: ApiErro) {
    const e: { reserva: typeof RETIDA | null; aberto: boolean } = { reserva: null, aberto: true };
    api.mockImplementation(async (...a: unknown[]) => {
      const url = a[0] as string, pedido = a[1] as { method?: string; body?: string } | undefined;
      if (url === "/api/envios/liberar") {
        const consta = !!jaSaiu || !!JSON.parse(pedido!.body!).consta_nos_enviados;
        e.reserva = null; e.aberto = !consta;
        return consta ? { ok: true, concluido: "Não envie de novo." } : { ok: true };
      }
      if (url.endsWith("/resposta/previa")) return { para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal",
        corpo: "Encaminho o documento.", total: 2048, limite: 25 * 1024 * 1024, pendencias: [], resposta: null, anexos: [ANEXO] };
      if (url.endsWith("/resposta") && pedido?.method === "POST") { e.reserva = { ...RETIDA, ja_saiu: jaSaiu }; throw erro; }
      if (url.endsWith("/resposta")) return { recusa: e.aberto ? null : "Este pedido já foi atendido", reserva: e.reserva, documentos_da_obra: [],
        arquivos: [{ id: 1, nome: "CNO.pdf", tamanho: 2048 }] };
      return [];
    });
    return e;
  }
  /** O cartao como a pagina o usa: `aoMudar` le a resposta de novo. */
  function Pagina({ e }: { e: ReturnType<typeof servidor> }) {
    const lida = (): RespostaOrgao => ({ ...base, reserva: e.reserva, pedido_aberto: e.aberto, responde_pelo_sistema: e.aberto,
      atendimento: e.aberto ? null : { como: "sistema", em: "2026-11-10T14:05:00+00:00", por: "Engenharia" } });
    const [r, setR] = useState(lida);
    return <ProvedorMensagens><PedidoDaResposta r={r} medicaoId={3} aoMudar={() => setR(lida())} /></ProvedorMensagens>;
  }
  const janela = () => screen.getByRole("dialog", { name: "Responder com documento" });
  async function enviar(frase: string) {
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "RE: Nota fiscal, com o CNO" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar resposta" }));
    expect(await screen.findByText(frase)).toBeTruthy();
  }

  it("fechada a janela depois do erro, o aviso está no cartão, e concluir por ele fecha o pedido", async () => {
    const e = servidor(SAIU, new ApiErro(500, "O e-mail SAIU, mas o registro no sistema falhou."));
    render(<Pagina e={e} />);
    await enviar("O e-mail SAIU, mas o registro no sistema falhou.");
    fireEvent.click(within(janela()).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(SAIU)).toBeTruthy();
    // o que ja' saiu nao se responde de novo, nem por fora
    expect(screen.queryByRole("button", { name: "Responder com documento" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Respondi por fora" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Concluir registro" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
    expect(await screen.findByText(/Atendido pelo sistema em/)).toBeTruthy();
    expect(screen.queryByText(SAIU)).toBeNull();
  });

  it("encerrar pela janela da resposta a fecha e relê o cartão", async () => {
    const e = servidor(null, new ApiErro(500, "Não deu para confirmar se o e-mail saiu."));
    render(<Pagina e={e} />);
    await enviar("Não deu para confirmar se o e-mail saiu.");
    fireEvent.click(await within(janela()).findByRole("button", { name: "Liberar o envio" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Liberar o envio retido" })).getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" }));
    expect(await screen.findByText(/Atendido pelo sistema em/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("só liberar mantém a janela aberta com o e-mail escrito, para enviar de novo", async () => {
    const e = servidor(null, new ApiErro(500, "Não deu para confirmar se o e-mail saiu."));
    render(<Pagina e={e} />);
    await enviar("Não deu para confirmar se o e-mail saiu.");
    fireEvent.click(await within(janela()).findByRole("button", { name: "Liberar o envio" }));
    const liberar = within(screen.getByRole("dialog", { name: "Liberar o envio retido" }));
    fireEvent.change(liberar.getByLabelText(/Motivo da liberação/), { target: { value: "a conexão caiu no envio" } });
    fireEvent.click(liberar.getByRole("checkbox"));
    fireEvent.click(liberar.getByRole("button", { name: "Liberar envio" }));
    await waitFor(() => expect(within(janela()).queryByText(/^Envio iniciado e não concluído/)).toBeNull());
    expect((within(janela()).getByLabelText("Assunto") as HTMLInputElement).value).toBe("RE: Nota fiscal, com o CNO");
    expect(within(janela()).queryByText("Não deu para confirmar se o e-mail saiu.")).toBeNull();
  });

  it.each(["pela janela da resposta", "pelo cartão"])("sem a resposta do envio, concluído %s: a pergunta que seguia atrás dele não repete o fim", async onde => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const e = servidor(SAIU, new ApiErro(0, "Sem conexão com o servidor.")), daqui = api.getMockImplementation()!;
      api.mockImplementation(async (...a: unknown[]) => ((a[0] as string).endsWith("/respostas-orgao")
        ? [{ ...base, atendimento: e.aberto ? null : { como: "sistema", em: "2026-11-10T14:05:00+00:00", por: "Engenharia" } }] : daqui(...a)));
      render(<Pagina e={e} />);
      fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
      fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
      fireEvent.click(await screen.findByRole("button", { name: "Enviar resposta" }));
      await act(() => vi.advanceTimersByTimeAsync(3000));
      if (onde === "pelo cartão") fireEvent.click(within(janela()).getByRole("button", { name: "Descartar" }));
      fireEvent.click(await screen.findByRole("button", { name: "Concluir registro" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "Concluir o registro do envio" })).getByRole("button", { name: "Concluir registro" }));
      expect(await screen.findByText(/Atendido pelo sistema em/)).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByText("Resposta enviada ao órgão.")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  // a tela dizia para conferir os Enviados e nunca mostrava o aviso que resolve o envio: só recarregando a página
  it("o servidor volta e o envio ficou retido: o aviso dele aparece sozinho, na janela ou no cartão", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      for (const fechada of [false, true]) {
        const e = servidor(null, new ApiErro(0, "Sem conexão com o servidor.")), daqui = api.getMockImplementation()!;
        let fora = false;
        api.mockImplementation(async (...a: unknown[]) => {
          const url = a[0] as string, envio = url.endsWith("/resposta") && (a[1] as { method?: string } | undefined)?.method === "POST";
          if (envio) fora = true;
          else if (fora) throw new ApiErro(0, "Sem conexão com o servidor.");
          return url.endsWith("/respostas-orgao") ? [{ ...base, atendimento: null }] : daqui(...a);
        });
        render(<Pagina e={e} />);
        fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
        fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
        fireEvent.click(await screen.findByRole("button", { name: "Enviar resposta" }));
        await act(() => vi.advanceTimersByTimeAsync(6000));
        expect(within(janela()).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
        if (fechada) { fora = false; const lida = e.reserva; e.reserva = null; fireEvent.click(within(janela()).getByRole("button", { name: "Descartar" })); e.reserva = lida; }
        expect(screen.queryByText("Envio iniciado e não concluído por Engenharia.")).toBeNull();
        fora = false;
        await act(() => vi.advanceTimersByTimeAsync(3000));
        expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
        cleanup();
      }
    } finally { vi.useRealTimers(); }
  });

  it("a janela fechada com o e-mail saindo, e o envio falha no meio: o aviso do envio retido aparece no cartão", async () => {
    let falhar!: () => void;
    const e = servidor(null, new ApiErro(500, "Não deu para confirmar se o e-mail saiu.")), daqui = api.getMockImplementation()!;
    api.mockImplementation((...a: unknown[]) => ((a[0] as string).endsWith("/resposta") && (a[1] as { method?: string } | undefined)?.method === "POST"
      ? new Promise((_ok, erro) => { falhar = () => { daqui(...a).catch(erro); }; }) : daqui(...a)));
    render(<Pagina e={e} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar resposta" }));
    fireEvent.click(within(janela()).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByText("Envio iniciado e não concluído por Engenharia.")).toBeNull();
    await act(async () => falhar());
    expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    expect(screen.getByText("Não foi possível enviar a resposta ao pedido")).toBeTruthy();
  });

  it("quem só consulta não vê o aviso", () => {
    const { container } = render(<PedidoDaResposta r={{ ...base, reserva: { ...RETIDA, ja_saiu: SAIU } }} medicaoId={3} />);
    expect(container.textContent).toBe("");
  });
});

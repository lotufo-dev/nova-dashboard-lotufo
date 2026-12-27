import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PedidoDaResposta } from "./RespostaAoPedido";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { RespostaOrgao } from "./respostasOrgao";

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

  it("fechado: diz como e oferece Reabrir", async () => {
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={{ ...base, pedido_aberto: false, responde_pelo_sistema: false,
      atendimento: { como: "outlook", em: "2026-11-11T12:00:00+00:00", por: "engenharia@lotufo.com" } }} medicaoId={3} aoMudar={aoMudar} />);
    expect(screen.getByText(/Atendido por e-mail enviado pelo Outlook em/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reabrir" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/reabrir", { method: "POST" });
  });

  it("mantém o anexo aceito e identifica o recusado e o que ainda falta", async () => {
    const inicio = { recusa: null, arquivos: [], reserva: null, documentos_da_obra: [] };
    api.mockResolvedValue(inicio);
    const aceito = { id: 1, nome: "primeiro.pdf", tamanho: 12 };
    apiForm.mockReset().mockResolvedValueOnce({ ...inicio, arquivos: [aceito] })
      .mockRejectedValueOnce(new ApiErro(422, "Arquivo inválido."));
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    await screen.findByText("Documento pedido");
    const escolher = (...nomes: string[]) => fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: nomes.map(n => new File(["a"], n, { type: "application/pdf" })) },
    });
    escolher(aceito.nome, "segundo.pdf", "terceiro.pdf");
    expect(await screen.findByText(/segundo.pdf.*Arquivo inválido.*terceiro.pdf/)).toBeTruthy();
    expect(screen.getByText(aceito.nome)).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(2);
    apiForm.mockResolvedValueOnce({ ...inicio, arquivos: [aceito, { id: 2, nome: "corrigido.pdf", tamanho: 15 }] });
    escolher("corrigido.pdf");
    expect(await screen.findByText("corrigido.pdf")).toBeTruthy();
    expect(screen.queryByText(/Arquivo inválido/)).toBeNull();
    expect(apiForm).toHaveBeenCalledTimes(3);
  });

  it.each([0, 503])("relê os anexos se perdeu a confirmação do envio (%i)", async status => {
    const inicio = { recusa: null, arquivos: [], reserva: null, documentos_da_obra: [] };
    api.mockResolvedValue(inicio);
    apiForm.mockReset().mockRejectedValueOnce(new ApiErro(status, "Conexão interrompida."));
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    await screen.findByText("Documento pedido");
    api.mockClear().mockResolvedValueOnce({ ...inicio, arquivos: [{ id: 1, nome: "aceito.pdf", tamanho: 12 }] });
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: ["aceito.pdf", "pendente.pdf"].map(n => new File(["a"], n, { type: "application/pdf" })) },
    });
    expect(await screen.findByText("aceito.pdf")).toBeTruthy();
    expect(screen.getByText(/pendente.pdf/)).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledOnce();
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/resposta");
  });

  it("impede montar com uma lista desatualizada quando a releitura também falha", async () => {
    api.mockResolvedValue({ recusa: null, arquivos: [], reserva: null, documentos_da_obra: [] });
    apiForm.mockReset().mockRejectedValueOnce(new TypeError("offline"));
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    await screen.findByText("Documento pedido");
    api.mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [new File(["a"], "incerto.pdf", { type: "application/pdf" })] },
    });
    expect(await screen.findByText(/incerto.pdf.*reabra/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Montar o e-mail" }).hasAttribute("disabled")).toBe(true);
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
  beforeEach(() => { api.mockReset(); apiForm.mockReset(); });
  afterEach(() => { cleanup(); Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });
  const SITUACAO = { recusa: null, arquivos: [{ id: 1, nome: "cno.pdf", tamanho: 2048 }], reserva: null, documentos_da_obra: [] };
  const PREVIA = { para: ["protocolo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal", corpo: "Encaminho o documento.",
    total: 2048, limite: 25 * 1024 * 1024, pendencias: [], resposta: null, anexos: [{ nome: "cno.pdf", tamanho: 2048, sha256: "a".repeat(64), origem: "anexo" }] };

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
    servidor();
    let andar!: (p: ProgressoDoEnvio) => void, entregar!: (r: unknown) => void;
    apiForm.mockImplementation((_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => new Promise(ok => { andar = aoProgresso; entregar = ok; }));
    const { janela } = await abrir();
    fireEvent.change(janela.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "memoria.pdf", { type: "application/pdf" })] } });
    act(() => andar({ enviados: 4 * 1024, total: 10 * 1024 }));
    expect(janela.querySelector('.k-anexo-arquivo[data-estado="enviando"]')!.textContent).toMatch(/^memoria\.pdfEnviando… 40% de 10\sKB$/);
    const montar = within(janela).getByRole("button", { name: "Montar o e-mail" }) as HTMLButtonElement;
    expect([montar.getAttribute("aria-busy"), montar.disabled]).toEqual([null, true]);
    await act(async () => { entregar({ ...SITUACAO, arquivos: [...SITUACAO.arquivos, { id: 2, nome: "memoria.pdf", tamanho: 4096 }] }); });
    expect(within(janela).getByText("memoria.pdf")).toBeTruthy();
    expect(janela.querySelector("[data-estado]")).toBeNull();
    expect(montar.disabled).toBe(false);
  });

  it("enquanto envia a janela não fecha; no fim, a mensagem diz que saiu, para quem e a que horas", async () => {
    const { s, janela, aoMudar } = await enviando();
    expect(within(janela).getByRole("button", { name: "Enviando…" })).toBeTruthy();
    expect(within(janela).getByText(/^Pode sair desta página: o envio continua no servidor/)).toBeTruthy();
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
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

  it("a conexão cai e o pedido segue aberto: pede para conferir os Enviados e mostra o envio que ficou retido", async () => {
    const { s, janela, aoMudar } = await enviando();
    const trazidos: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
    s.situacao = { ...SITUACAO, reserva: { tabela: "medicao_resposta_pedido_envios", id: 5, envio_reservado_em: "2026-11-11 12:00:00", reservado_por: "Engenharia" } };
    await act(async () => { s.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
    const alerta = await within(janela).findByRole("alert");
    expect(alerta.textContent).toContain("o e-mail pode ter saído. Confira a caixa de Enviados do Outlook");
    expect(trazidos).toEqual([alerta]);
    expect(await within(janela).findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    expect(within(janela).getByRole("button", { name: "Enviar resposta" })).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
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
    fireEvent.click(within(janela()).getByRole("button", { name: "Descartar" }));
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

  it("quem só consulta não vê o aviso", () => {
    const { container } = render(<PedidoDaResposta r={{ ...base, reserva: { ...RETIDA, ja_saiu: SAIU } }} medicaoId={3} />);
    expect(container.textContent).toBe("");
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { CartaoPleito, NovoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { ir } from "./rota";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

const PLEITO: Pleito = {
  id: 4, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "301/2026",
  data_base_mes: null, ciclo: null, dias: 60, justificativa: null, situacao: "assinado", corpo_carta: "Texto",
  montado_paginas: 3, assinado_arquivo: "pleitos/x.pdf", nome_documento: "Oficio 301.pdf",
  conferencia: { ok: true, avisos: [], paginas_montado: 3, certificado: 0 }, pendencias: [],
  enviado_em: null, envio_justificativa: null, anexos: [], exigidos: [],
};
const PREVIA = { para: ["orgao@exemplo.com"], copia: [], assunto: "Ofício 301/2026", corpo: "Bom dia.",
  anexos: [{ nome: "Oficio 301.pdf", tamanho: 2048 }], total: 2048, limite: 26214400,
  pendencias: [{ codigo: "anexo", mensagem: "Falta o memorial" }] };

// issue #11: o Enviar do ofício com pendência não fica apagado; o clique diz o que falta, junto da justificativa
describe("Ofício", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("com pendência na prévia, o clique em Enviar sem justificativa mostra o erro no campo e só envia com 10 caracteres", async () => {
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa" ? PREVIA : {}));
    render(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    const enviar = await screen.findByRole("button", { name: "Enviar" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(false);
    const campo = screen.getByLabelText(/Justificativa/);
    fireEvent.click(enviar);
    const erro = screen.getByText(/Escreva a justificativa/);
    expect(erro.getAttribute("role")).toBe("alert");
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(campo.getAttribute("aria-describedby") ?? "")?.contains(erro)).toBe(true);
    expect(api.mock.calls.some(c => c[0] === "/api/pleitos/4/enviar")).toBe(false);
    fireEvent.change(campo, { target: { value: "curta" } });
    fireEvent.click(enviar);
    expect(api.mock.calls.some(c => c[0] === "/api/pleitos/4/enviar")).toBe(false);
    fireEvent.change(campo, { target: { value: "memorial segue amanhã" } });
    expect(screen.queryByText(/Escreva a justificativa/)).toBeNull();
    fireEvent.click(enviar);
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/pleitos/4/enviar")).toBe(true));
    const [, opcoes] = api.mock.calls.find(c => c[0] === "/api/pleitos/4/enviar")!;
    expect(JSON.parse(opcoes.body).justificativa).toBe("memorial segue amanhã");
  });

  it("o envio retido aparece no cartão a partir da leitura: concluir quando o e-mail saiu, senão liberar", async () => {
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia" };
    const saiu = "Este e-mail já saiu em 12/11 às 10:05. Não envie de novo: conclua o registro do envio.";
    api.mockResolvedValue({ ok: true, concluido: "Registro concluído." });
    const aoMudar = vi.fn();
    const cartao = (p: Pleito, podeEditar = true) => <ProvedorMensagens><CartaoPleito p={p} podeEditar={podeEditar} aoMudar={aoMudar} /></ProvedorMensagens>;
    const { rerender } = render(cartao({ ...PLEITO, reserva }));
    expect(screen.getByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Liberar o envio" })).toBeTruthy();
    rerender(cartao({ ...PLEITO, reserva: { ...reserva, ja_saiu: saiu } }, false));
    expect(screen.queryByText(saiu)).toBeNull();                              // quem so' consulta
    rerender(cartao({ ...PLEITO, reserva: { ...reserva, ja_saiu: saiu } }));
    fireEvent.click(screen.getByRole("button", { name: "Concluir registro" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
    expect(await screen.findByText("Registro concluído.")).toBeTruthy();
    expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({ tabela: "pleitos", id: 4 });
    expect(aoMudar).toHaveBeenCalled();
  });

  it("depois do erro no envio, o ofício se lê de novo", async () => {
    api.mockImplementation((caminho: string) => caminho === "/api/pleitos/4/previa" ? Promise.resolve({ ...PREVIA, pendencias: [] })
      : Promise.reject(new ApiErro(500, "O e-mail SAIU, mas o registro no sistema falhou.")));
    const aoMudar = vi.fn();
    render(<CartaoPleito p={PLEITO} podeEditar aoMudar={aoMudar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
    expect(await screen.findByText(/O e-mail SAIU/)).toBeTruthy();
    await waitFor(() => expect(aoMudar).toHaveBeenCalledTimes(1));
  });

  it("o envio sem confirmação: a mensagem e o aviso do envio retido ficam juntos, ao lado do Enviar, e vêm para a vista", async () => {
    const trazidos: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
    try {
      const NAO_CONFIRMADO = "Não deu para confirmar se o e-mail saiu. NÃO envie de novo agora: confira a caixa de Enviados do Outlook.";
      api.mockImplementation((caminho: string) => caminho === "/api/pleitos/4/previa" ? Promise.resolve({ ...PREVIA, pendencias: [] })
        : Promise.reject(new ApiErro(500, NAO_CONFIRMADO)));
      const cartao = (p: Pleito) => <CartaoPleito p={p} podeEditar aoMudar={() => {}} />;
      const { rerender } = render(cartao(PLEITO));
      fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
      fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
      const mensagem = await screen.findByText(NAO_CONFIRMADO);
      expect(trazidos.some(t => t.contains(mensagem))).toBe(true);
      trazidos.length = 0;
      rerender(cartao({ ...PLEITO, reserva: { tabela: "pleitos", id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia" } }));
      const liberar = screen.getByRole("button", { name: "Liberar o envio" });
      expect(screen.getByLabelText("Prévia do e-mail").contains(liberar)).toBe(true);
      expect(trazidos.some(t => t.contains(mensagem) && t.contains(liberar))).toBe(true);
      // descartada a prévia, o aviso volta ao alto do cartão: a trava segue até alguém a resolver
      fireEvent.click(within(screen.getByLabelText("Prévia do e-mail")).getByRole("button", { name: "Descartar" }));
      expect(screen.queryByText(NAO_CONFIRMADO)).toBeNull();
      expect(screen.getByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    } finally { Reflect.deleteProperty(Element.prototype, "scrollIntoView"); }
  });

  it("liberado o envio retido, a prévia continua aberta com o e-mail escrito; concluído o registro, ela fecha", async () => {
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia" };
    let concluido: string | undefined;
    api.mockImplementation(async (caminho: string) => (caminho === "/api/pleitos/4/previa" ? { ...PREVIA, pendencias: [] } : { ok: true, concluido }));
    const cartao = (p: Pleito) => <ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={() => {}} /></ProvedorMensagens>;
    const { rerender } = render(cartao({ ...PLEITO, reserva }));
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    const assunto = () => screen.queryByLabelText(/Assunto/) as HTMLInputElement | null;
    await waitFor(() => expect(assunto()).toBeTruthy());
    fireEvent.change(assunto()!, { target: { value: "Assunto que a pessoa escreveu" } });
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    const liberar = within(screen.getByRole("dialog"));
    fireEvent.change(liberar.getByLabelText(/Motivo da liberação/), { target: { value: "a conexão caiu no envio" } });
    fireEvent.click(liberar.getByRole("checkbox"));
    fireEvent.click(liberar.getByRole("button", { name: "Liberar envio" }));
    expect(await screen.findByText(/^Trava removida/)).toBeTruthy();
    expect(assunto()?.value).toBe("Assunto que a pessoa escreveu");
    concluido = "O registro do envio foi concluído.";
    rerender(cartao({ ...PLEITO, reserva: { ...reserva, ja_saiu: "Este e-mail já saiu em 12/11 às 10:05." } }));
    fireEvent.click(screen.getByRole("button", { name: "Concluir registro" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
    await waitFor(() => expect(assunto()).toBeNull());
  });

  // issue #272: a previsão de reajuste se confere no pleito de reajuste em aberto; no de prazo e no enviado, não
  it("só o pleito de reajuste em aberto oferece a planilha de previsão", () => {
    const reajuste: Pleito = { ...PLEITO, tipo: "reajuste", rotulo: "Pleito de reajuste", data_base_mes: "2024-06", ciclo: 2026 };
    const { rerender } = render(<CartaoPleito p={reajuste} podeEditar aoMudar={() => {}} />);
    expect(screen.getByLabelText("Anexar planilha de previsão")).toBeTruthy();
    rerender(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    expect(screen.queryByLabelText("Anexar planilha de previsão")).toBeNull();
    rerender(<CartaoPleito p={reajuste} podeEditar={false} aoMudar={() => {}} />);
    expect(screen.queryByLabelText("Anexar planilha de previsão")).toBeNull();
    // a reiteracao nao traz cronograma (#277): a previsao e' a do pleito reiterado; a reemissao do cronograma traz
    const ligado = { reemite_pleito_id: 3, anterior: { id: 3, numero_oficio: "122", situacao: "enviado", enviado_em: "2026-07-01", reemissao: null } };
    rerender(<CartaoPleito p={{ ...reajuste, ...ligado, reemissao: "reiteracao" }} podeEditar aoMudar={() => {}} />);
    expect(screen.queryByLabelText("Anexar planilha de previsão")).toBeNull();
    rerender(<CartaoPleito p={{ ...reajuste, ...ligado, reemissao: "cronograma" }} podeEditar aoMudar={() => {}} />);
    expect(screen.getByLabelText("Anexar planilha de previsão")).toBeTruthy();
  });

  // issue #27: carta editada pede confirmação; depois de enviada ou descartada, a guarda solta
  it("carta editada pede confirmação ao sair; ofício enviado ou descartado não prende a tela", () => {
    window.history.replaceState(null, "", "/obras/1/prazos");
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { rerender } = render(<CartaoPleito p={{ ...PLEITO, situacao: "rascunho" }} podeEditar aoMudar={() => {}} />);
    fireEvent.change(document.getElementById("carta-pleito-4")!, { target: { value: "Texto alterado" } });
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/obras/1/prazos");
    rerender(<CartaoPleito p={{ ...PLEITO, situacao: "enviado" }} podeEditar aoMudar={() => {}} />);
    rerender(<CartaoPleito p={{ ...PLEITO, situacao: "descartado" }} podeEditar aoMudar={() => {}} />);
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/avisos");
    vi.restoreAllMocks();
  });

  // issue #293: a curva S gerada pelo servidor tem linha propria nos anexos e nao oferece Remover
  it("a curva S do pedido de prazo aparece nos anexos sem Remover; o anexo arrastado continua removível", () => {
    const comCurva: Pleito = { ...PLEITO, situacao: "rascunho", anexos: [
      { id: 7, tipo: "outro", nome: "Curva S.xlsx", tamanho: 6000, gerado: true },
      { id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, gerado: false }] };
    render(<CartaoPleito p={comCurva} podeEditar aoMudar={() => {}} />);
    expect(screen.getByRole("rowheader", { name: /Curva S\s*Curva S\.xlsx/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remover Curva S.xlsx" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remover fotos.pdf" })).toBeTruthy();
  });

  // issue #1046 (filha da #1004): o anexo sai no primeiro clique e a mensagem flutuante oferece o Desfazer
  it("Remover o anexo age na hora e o Desfazer da mensagem devolve o anexo", async () => {
    api.mockResolvedValue({});
    const aoMudar = vi.fn();
    const comAnexo: Pleito = { ...PLEITO, situacao: "rascunho", anexos: [
      { id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, gerado: false }] };
    render(<ProvedorMensagens><CartaoPleito p={comAnexo} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/pleitos/4/anexos/8/remover", { method: "POST" }));
    expect(await screen.findByText("Anexo removido.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Desfazer/ }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/pleitos/4/anexos/8/desfazer-remocao", { method: "POST" }));
    expect(await screen.findByText("Anexo de volta.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(2);
  });

  const COM_ANEXO: Pleito = { ...PLEITO, situacao: "rascunho", anexos: [{ id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, gerado: false }] };
  /** Remove o anexo; o Desfazer responde como `desfazer` e a leitura do pleito, como `lido`. */
  async function removido(desfazer: () => Promise<unknown>, lido: () => Promise<unknown>) {
    api.mockImplementation((c: string) => c.endsWith("/desfazer-remocao") ? desfazer() : c === "/api/pleitos/4" ? lido() : Promise.resolve({}));
    const aoMudar = vi.fn();
    const r = render(<ProvedorMensagens><CartaoPleito p={COM_ANEXO} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf" }));
    await screen.findByText("Anexo removido.");
    aoMudar.mockClear();
    return { ...r, aoMudar };
  }
  it("a resposta do Desfazer se perdeu e o anexo já voltou: a tela lê o ofício e diz que voltou", async () => {
    const { aoMudar } = await removido(() => Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")), async () => COM_ANEXO);
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(await screen.findByText("Anexo de volta.")).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o Desfazer recusado porque o e-mail do ofício está saindo: o cartão se lê de novo, e o aviso do envio retido aparece", async () => {
    const reservado = new ApiErro(409, "O envio deste documento já começou.", { mensagem: "O envio deste documento já começou.", codigo: "ENVIO_RESERVADO",
      reservado_em: null, reservado_por_nome: "Engenharia", liberavel_a_partir_de: null });
    const { aoMudar, rerender } = await removido(() => Promise.reject(reservado), async () => ({ ...COM_ANEXO, anexos: [] }));
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect((await screen.findByRole("alert")).textContent).toContain("O envio deste documento já começou.");
    expect(aoMudar).toHaveBeenCalledTimes(1);
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-12-26 14:05:00", reservado_por: "Engenharia" };
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...COM_ANEXO, anexos: [], exigidos: [{ tipo: "cronograma", rotulo: "Cronograma" }], reserva }} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
    expect(screen.getByRole("button", { name: "Liberar o envio" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("O envio deste documento já começou.");
  });

  it.each([[0, "Sem conexão com o servidor.", 1], [409, "O prazo para desfazer passou", 0]])(
    "com a pessoa em outra aba, o Desfazer que falha (%s) diz no canto de que anexo e ofício é", async (status, motivo, botoes) => {
      const { rerender } = await removido(() => Promise.reject(new ApiErro(status, motivo)), async () => ({ ...COM_ANEXO, anexos: [] }));
      rerender(<ProvedorMensagens><p>Medições</p></ProvedorMensagens>);
      fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
      const alerta = await screen.findByRole("alert");
      expect(alerta.textContent).toContain(`Não foi possível desfazer a remoção do anexofotos.pdf, no ofício 301/2026. ${motivo.replace(/\.$/, "")}.`);
      expect(screen.queryAllByRole("button", { name: "Tentar novamente" })).toHaveLength(botoes);
    });

  // issue #447: a pendencia da curva S aparece na previa antes da justificativa, e "Atualizar curva S" a troca
  it("a prévia lista as pendências antes de pedir a justificativa", async () => {
    const curva = { codigo: "curva_s", mensagem: "A curva S mudou desde a carta montada: atualize a curva S" };
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa"
      ? { ...PREVIA, pendencias: [curva] } : {}));
    render(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    const previa = await screen.findByLabelText("Prévia do e-mail");
    expect(previa.textContent).toContain("A curva S mudou desde a carta montada");
    // so' a curva: a justificativa nao a libera, entao o campo nao aparece e o Enviar nao chama o servidor
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("A curva S mudou desde a carta montada");
    expect(api.mock.calls.some(c => c[0] === "/api/pleitos/4/enviar")).toBe(false);
  });

  it("com outra pendência junto, a lista vem antes do campo de justificativa", async () => {
    const pend = [{ codigo: "anexo", mensagem: "Falta o memorial" },
      { codigo: "curva_s", mensagem: "Curva S não anexada: atualize a curva S" }];
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa"
      ? { ...PREVIA, pendencias: pend } : {}));
    render(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    const previa = await screen.findByLabelText("Prévia do e-mail");
    const item = Array.from(previa.querySelectorAll(".pendencias li")).find(li => li.textContent?.includes("Curva S"))!;
    const campo = screen.getByLabelText(/Justificativa/);
    expect(item.compareDocumentPosition(campo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("com a curva S fora dos dados de agora, Atualizar curva S chama o servidor e só aparece nessa pendência", async () => {
    api.mockResolvedValue({});
    const aoMudar = vi.fn();
    const pendente: Pleito = { ...PLEITO, pendencias: [{ codigo: "curva_s", mensagem: "Curva S não anexada: atualize a curva S" }] };
    const { rerender } = render(<CartaoPleito p={pendente} podeEditar aoMudar={aoMudar} />);
    expect(screen.getByText("Curva S não anexada: atualize a curva S")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar curva S" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/pleitos/4/curva-s", { method: "POST" });
    expect(api.mock.calls.some(c => String(c[0]).endsWith("/montar"))).toBe(false);
    rerender(<CartaoPleito p={PLEITO} podeEditar aoMudar={aoMudar} />);
    expect(screen.queryByRole("button", { name: "Atualizar curva S" })).toBeNull();
    rerender(<CartaoPleito p={pendente} podeEditar={false} aoMudar={aoMudar} />);
    expect(screen.queryByRole("button", { name: "Atualizar curva S" })).toBeNull();
  });
});

// issue #1082, item 5: o Descartar pede o motivo numa janela do kit (antes, um formulario antigo de borda dupla)
describe("Descartar o ofício", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("abre a janela, só descarta com motivo e manda o motivo ao servidor", async () => {
    api.mockResolvedValue({});
    const aoMudar = vi.fn();
    render(<CartaoPleito p={{ ...PLEITO, situacao: "rascunho" }} podeEditar aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    const confirmar = screen.getByRole("button", { name: "Descartar o ofício" }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Carta enviada por fora" } });
    fireEvent.click(confirmar);
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/pleitos/4/descartar", { method: "POST", body: JSON.stringify({ motivo: "Carta enviada por fora" }) });
  });
});

/** O servidor que responde quando o teste manda, um pedido por vez. */
function espera<T = unknown>() {
  let responder!: (v: T) => void, recusar!: (e: unknown) => void;
  const pedido = new Promise<T>((ok, erro) => { responder = ok; recusar = erro; });
  return { pedido, responder: (v: T) => act(async () => { responder(v); }), recusar: (e: unknown) => act(async () => { recusar(e); }) };
}
const naTela = (p: Pleito, aoMudar: () => void = () => {}) =>
  render(<ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const RASCUNHO: Pleito = { ...PLEITO, situacao: "rascunho", assinado_arquivo: null, conferencia: null, montado_paginas: null, nome_documento: null };

// 25/12/2026: "Montando…" aparecia no botao da carta em qualquer ato do cartao, ate' ao abrir a previa, e nada dizia que
// a carta ficou pronta. Agora gira e fala so' o botao clicado; os outros esperam com o texto deles.
describe("Um aviso por ato no cartão do ofício", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("Montar carta: gira só ele e, no fim, “Carta montada.” com o número do ofício", async () => {
    const montar = espera(), aoMudar = vi.fn();
    api.mockReturnValue(montar.pedido);
    naTela(RASCUNHO, aoMudar);
    fireEvent.click(botao("Montar carta"));
    const girando = botao("Montando…");
    expect(girando.getAttribute("aria-busy")).toBe("true");
    expect(girando.querySelector(".k-girador")).not.toBeNull();
    expect(girando.disabled).toBe(false);              // mantem a cor e o foco; o clique e' que nao vale
    expect(botao("Descartar").disabled).toBe(true);
    // o que se escrevesse agora nao iria nesta carta, e a releitura traria de volta o texto que foi
    const texto = screen.getByLabelText("Texto da carta") as HTMLTextAreaElement;
    expect(texto.disabled).toBe(true);
    fireEvent.click(girando);
    expect(api).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Carta montada.")).toBeNull();
    await montar.responder({});
    expect(texto.disabled).toBe(false);
    const aviso = screen.getByText("Carta montada.").closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("301/2026");
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(botao("Montar carta")).toBeTruthy();
  });

  it("Montar carta em outro ano diz o nº que o ofício passou a ter", async () => {
    api.mockResolvedValue({ numero_oficio: "CT-301-EX-2027", numero_mudou: true });
    naTela(RASCUNHO, vi.fn());
    fireEvent.click(botao("Montar carta"));
    expect(await screen.findByText("Nº CT-301-EX-2027, com o ano da data da carta.")).toBeTruthy();
  });

  it("Prévia do e-mail: o botão da carta continua “Montar carta”, desligado; quem gira é o da prévia", async () => {
    const previa = espera<typeof PREVIA>();
    api.mockImplementation((caminho: string) => (caminho.endsWith("/previa") ? previa.pedido : Promise.resolve({})));
    naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    expect(screen.queryByText("Montando…")).toBeNull();
    expect(botao("Montar carta").disabled).toBe(true);
    expect(botao("Abrindo a prévia…").getAttribute("aria-busy")).toBe("true");
    await previa.responder(PREVIA);
    expect(screen.getByLabelText("Prévia do e-mail")).toBeTruthy();
    expect(botao("Montar carta").disabled).toBe(false);
  });

  it("Atualizar curva S: “Atualizando…” no próprio botão e “Curva S atualizada.” no fim", async () => {
    const curva = espera();
    api.mockReturnValue(curva.pedido);
    naTela({ ...PLEITO, pendencias: [{ codigo: "curva_s", mensagem: "Curva S não anexada: atualize a curva S" }] });
    fireEvent.click(botao("Atualizar curva S"));
    expect(botao("Atualizando…").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("Montando…")).toBeNull();
    await curva.responder({});
    expect(screen.getByText("Curva S atualizada.")).toBeTruthy();
  });

  // no alto do cartao, a recusa ficava fora da vista de quem clicou embaixo
  it.each([
    ["Montar carta", "/montar"], ["Prévia do e-mail", "/previa"], ["Atualizar curva S", "/curva-s"],
  ])("a recusa de “%s” aparece logo abaixo do botão clicado, e a tentativa seguinte a tira", async (nome, rota) => {
    const segunda = espera();
    let vez = 0;
    api.mockImplementation((caminho: string) => (!caminho.endsWith(rota) ? Promise.resolve({})
      : (vez += 1) === 1 ? Promise.reject(new ApiErro(500, "Servidor indisponível")) : segunda.pedido));
    naTela({ ...PLEITO, assinado_arquivo: null, pendencias: [{ codigo: "curva_s", mensagem: "Curva S não anexada: atualize a curva S" }] });
    const clicado = botao(nome);
    fireEvent.click(clicado);
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Servidor indisponível");
    expect(clicado.closest(".k-botao-lista")!.nextElementSibling).toBe(recusa);
    fireEvent.click(clicado);
    expect(screen.queryByRole("alert")).toBeNull();
    await segunda.responder(PREVIA);
  });

  it("Descartar: a recusa aparece uma vez só, na janela, que continua aberta com o motivo escrito", async () => {
    api.mockRejectedValue(new ApiErro(422, "Pleito enviado não se descarta"));
    naTela(RASCUNHO);
    fireEvent.click(botao("Descartar"));
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Carta enviada por fora" } });
    fireEvent.click(botao("Descartar o ofício"));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Pleito enviado não se descarta");      // findByRole recusa se houver duas
    expect(recusa.closest("dialog")).not.toBeNull();
    expect((screen.getByLabelText(/Motivo/) as HTMLTextAreaElement).value).toBe("Carta enviada por fora");
  });

  it("Descartar: a janela fecha e “Ofício descartado.” diz qual; até a lista reler, nada mais se faz no cartão", async () => {
    api.mockResolvedValue({ ok: true });
    naTela(RASCUNHO);
    fireEvent.click(botao("Descartar"));
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Carta enviada por fora" } });
    fireEvent.click(botao("Descartar o ofício"));
    const aviso = (await screen.findByText("Ofício descartado.")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("301/2026");
    expect(document.querySelector("dialog")).toBeNull();
    expect(botao("Montar carta").disabled).toBe(true);
  });
});

// 25/12/2026: a previa fechava, o cartao sumia e nada dizia que o e-mail tinha saido (e ele nao se desfaz)
describe("Enviar o ofício ao órgão", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  /** Abre a previa e clica em Enviar; `envio` responde quando o teste manda. As outras rotas vem de `rotas`. */
  async function enviarCom(envio: () => Promise<unknown>, rotas: Record<string, () => Promise<unknown>> = {}) {
    const aoMudar = vi.fn();
    api.mockImplementation((caminho: string) => rotas[caminho]?.() ?? (caminho === "/api/pleitos/4/enviar" ? envio()
      : Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, copia: ["copia@exemplo.com"], pendencias: [] } : {})));
    naTela(PLEITO, aoMudar);
    fireEvent.click(botao("Prévia do e-mail"));
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "Ofício 301/2026, 2ª via" } });
    fireEvent.click(botao("Enviar"));
    return aoMudar;
  }
  const envios = () => api.mock.calls.filter(c => c[0] === "/api/pleitos/4/enviar");
  const mensagem = () => document.querySelector<HTMLElement>(".k-toast");

  it("“Ofício enviado ao órgão.” diz para quem e a que horas, e o cartão não oferece outro envio até a lista reler", async () => {
    const envio = espera();
    const aoMudar = await enviarCom(() => envio.pedido);
    const enviando = botao("Enviando…");
    fireEvent.click(enviando);
    expect(envios()).toHaveLength(1);
    expect(mensagem()).toBeNull();                      // nada de "enviado" antes de o servidor confirmar
    await envio.responder({ envio_id: 9 });
    expect(mensagem()!.querySelector(".k-toast__titulo")!.textContent).toBe("Ofício enviado ao órgão.");
    expect(mensagem()!.querySelector(".k-toast__texto")!.textContent).toMatch(/^Para orgao@exemplo\.com, às \d{2}:\d{2}\.$/);
    expect(mensagem()!.querySelector(".k-marco")).not.toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Prévia do e-mail")).toBeNull();
    expect(botao("Prévia do e-mail").disabled).toBe(true);
  });

  it("recusado, o motivo aparece encostado no Enviar, com o e-mail como a pessoa deixou", async () => {
    const aoMudar = await enviarCom(() => Promise.reject(new ApiErro(422, "Anexos acima do limite do e-mail")));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Anexos acima do limite do e-mail");
    expect(botao("Enviar").parentElement!.previousElementSibling!.contains(recusa)).toBe(true);
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Ofício 301/2026, 2ª via");
    expect(mensagem()).toBeNull();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("a conexão cai depois de o e-mail sair: a tela pergunta ao servidor e diz que saiu, sem oferecer outro envio", async () => {
    const aoMudar = await enviarCom(() => Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")),
      { "/api/pleitos/4": () => Promise.resolve({ ...PLEITO, situacao: "enviado" }) });
    expect(await screen.findByText("Ofício enviado ao órgão.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["o servidor também não responde", () => Promise.reject(new ApiErro(0, "Sem conexão com o servidor."))],
    ["o servidor ainda não registrou o envio", () => Promise.resolve(PLEITO)],
  ])("a conexão cai e %s: pede para conferir os Enviados antes de repetir", async (_caso, situacao) => {
    const aoMudar = await enviarCom(() => Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")), { "/api/pleitos/4": situacao });
    expect((await screen.findByRole("alert")).textContent).toBe("A conexão com o servidor caiu durante o envio, e o e-mail pode ter saído. "
      + "Confira a caixa de Enviados do Outlook antes de enviar de novo.");
    expect(mensagem()).toBeNull();
    expect(botao("Enviar").disabled).toBe(false);
    expect(aoMudar).not.toHaveBeenCalled();
  });
  it("a conexão cai com o envio ainda reservado no servidor: o cartão se lê de novo, para o aviso do envio retido aparecer", async () => {
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia" };
    const aoMudar = await enviarCom(() => Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")),
      { "/api/pleitos/4": () => Promise.resolve({ ...PLEITO, reserva }) });
    expect((await screen.findByRole("alert")).textContent).toContain("o e-mail pode ter saído");
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("com outro envio em andamento, o motivo vem com a liberação do envio preso", async () => {
    const reserva = { mensagem: "Este envio está em andamento", codigo: "ENVIO_RESERVADO", reservado_em: "2026-12-25T10:05:00-04:00",
      reservado_por_nome: "Engenharia de prova", liberavel_a_partir_de: "2026-12-25T10:20:00-04:00" };
    await enviarCom(() => Promise.reject(new ApiErro(409, reserva.mensagem, reserva)));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Este envio está em andamento");
    // o aviso que o resolve vem junto dela, e nao no alto do cartao
    expect(recusa.parentElement!.contains(botao("Liberar o envio"))).toBe(true);
    fireEvent.click(botao("Liberar o envio"));
    expect(within(screen.getByRole("dialog")).getByText(/Iniciado às 10:05 por Engenharia de prova; pode ser liberado a partir das 10:20/)).toBeTruthy();
  });

  // dá para sair da página com o e-mail saindo: o silêncio seria lido como "saiu"
  it.each([
    ["o servidor recusa", new ApiErro(422, "Anexos acima do limite do e-mail"), "Não foi possível enviar o ofício 301/2026", /^Anexos acima do limite do e-mail\.$/],
    ["a conexão cai", new ApiErro(0, "Sem conexão com o servidor."), "Envio do ofício 301/2026 sem confirmação", /o e-mail pode ter saído/],
  ])("quem saiu da página no meio fica sabendo quando %s", async (_caso, erro, titulo, motivo) => {
    const envio = espera();
    api.mockImplementation((caminho: string) => (caminho === "/api/pleitos/4/enviar" ? envio.pedido
      : caminho === "/api/pleitos/4" ? Promise.reject(erro) : Promise.resolve(caminho.endsWith("/previa") ? { ...PREVIA, pendencias: [] } : {})));
    const { rerender } = naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await envio.recusar(erro);
    const alerta = await screen.findByRole("alert");
    expect(alerta.querySelector(".k-toast__titulo")!.textContent).toBe(titulo);
    expect(alerta.querySelector(".k-toast__texto")!.textContent).toMatch(motivo);
  });

  it("enquanto outro ato do cartão trabalha, o Enviar espera com o nome dele", async () => {
    const montar = espera();
    api.mockImplementation((caminho: string) => (caminho.endsWith("/montar") ? montar.pedido
      : Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, pendencias: [] } : {})));
    naTela({ ...PLEITO, assinado_arquivo: null });
    fireEvent.click(botao("Prévia do e-mail"));
    await screen.findByLabelText("Prévia do e-mail");
    fireEvent.click(botao("Montar carta"));
    expect(botao("Enviar").disabled).toBe(true);
    expect(screen.queryByText("Enviando…")).toBeNull();
    await montar.responder({});
    expect(botao("Enviar").disabled).toBe(false);
  });
});

// 25/12/2026: o botao do assinado nao travava (dois cliques, dois envios), e nenhum dos dois "Anexar" dizia nada
describe("Anexar arquivo ao ofício", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  const ASSINADO = new File(["%PDF-1.7"], "Oficio 301 assinado.pdf", { type: "application/pdf" });
  const CRONOGRAMA = new File(["%PDF-1.7"], "cronograma.pdf", { type: "application/pdf" });
  const MONTADO: Pleito = { ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null,
    exigidos: [{ tipo: "cronograma", rotulo: "Cronograma físico-financeiro" }] };
  const campo = (nome: string) => screen.getByLabelText(nome) as HTMLInputElement;
  const escolher = (nome: string, f: File) => fireEvent.change(campo(nome), { target: { files: [f] } });
  const ficha = () => document.querySelector<HTMLElement>(".k-anexo-arquivo");

  it("o assinado: trava no primeiro arquivo, mostra o nome e a porcentagem e confirma no fim", async () => {
    const envio = espera(), aoMudar = vi.fn();
    apiForm.mockReturnValue(envio.pedido);
    naTela(MONTADO, aoMudar);
    const rotulo = screen.getByText("Anexar o assinado");
    escolher("Anexar o PDF assinado", ASSINADO);
    expect(rotulo.textContent).toBe("Enviando…");
    expect(rotulo.closest("label")!.getAttribute("aria-busy")).toBe("true");
    expect(campo("Anexar o PDF assinado").disabled).toBe(true);
    expect(ficha()!.textContent).toContain("Oficio 301 assinado.pdf");
    expect(botao("Montar carta").disabled).toBe(true);
    expect(campo("Anexar Cronograma físico-financeiro").disabled).toBe(true);
    act(() => { apiForm.mock.calls[0][2]({ enviados: 40, total: 100 }); });
    expect(rotulo.textContent).toBe("Enviando… 40%");
    act(() => { apiForm.mock.calls[0][2]({ enviados: 100, total: 100 }); });
    expect(rotulo.textContent).toBe("Conferindo…");
    escolher("Anexar o PDF assinado", ASSINADO);          // o segundo arquivo, no mesmo instante
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(apiForm).toHaveBeenCalledWith("/api/pleitos/4/assinado", expect.any(FormData), expect.any(Function));
    expect((apiForm.mock.calls[0][1] as FormData).get("arquivo")).toBe(ASSINADO);
    await envio.responder({});
    const aviso = screen.getByText("PDF assinado anexado.").closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("Oficio 301 assinado.pdf");
    expect(ficha()).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("recusado, a ficha diz o motivo e tenta de novo com o mesmo arquivo, sem escolher outra vez", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(415, "O arquivo não é um PDF")).mockResolvedValueOnce({});
    naTela(MONTADO);
    escolher("Anexar o PDF assinado", ASSINADO);
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toContain("Oficio 301 assinado.pdf");
    expect(recusa.textContent).toContain("O arquivo não é um PDF");
    expect(screen.getByText("Anexar o assinado")).toBeTruthy();
    fireEvent.click(botao("Tentar novamente"));
    expect(await screen.findByText("PDF assinado anexado.")).toBeTruthy();
    expect((apiForm.mock.calls[1][1] as FormData).get("arquivo")).toBe(ASSINADO);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a peça: a ficha embaixo da lista de anexos, e o novo envio vai para a mesma peça", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(0, "Sem conexão com o servidor.")).mockResolvedValueOnce({});
    const aoMudar = vi.fn();
    naTela(MONTADO, aoMudar);
    escolher("Anexar Cronograma físico-financeiro", CRONOGRAMA);
    expect(screen.getByText("Anexar o assinado")).toBeTruthy();         // um aviso por botao: o do assinado nao fala por este
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toContain("Sem conexão com o servidor.");
    expect(recusa.previousElementSibling!.querySelector(".checklist-pecas")).not.toBeNull();
    fireEvent.click(botao("Tentar novamente"));
    expect((await screen.findByText("Documento anexado.")).closest(".k-toast")!.textContent).toContain("cronograma.pdf");
    const [rota, fd] = apiForm.mock.calls[1] as [string, FormData];
    expect([rota, fd.get("tipo"), fd.get("arquivo")]).toEqual(["/api/pleitos/4/anexos", "cronograma", CRONOGRAMA]);
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("com outro ato em curso, “Tentar novamente” não manda o arquivo: espera o cartão ficar livre", async () => {
    const montar = espera();
    api.mockReturnValue(montar.pedido);
    apiForm.mockRejectedValueOnce(new ApiErro(500, "Servidor indisponível")).mockResolvedValueOnce({});
    naTela(MONTADO);
    escolher("Anexar Cronograma físico-financeiro", CRONOGRAMA);
    await screen.findByRole("alert");
    fireEvent.click(botao("Montar carta"));
    fireEvent.click(botao("Tentar novamente"));
    expect(apiForm).toHaveBeenCalledTimes(1);
    await montar.responder({});
    fireEvent.click(botao("Tentar novamente"));
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["com o servidor de volta, a lista se atualiza para isso", () => Promise.resolve(MONTADO), 1],
    ["ainda sem servidor, a página fica como está", () => Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")), 0],
  ])("a resposta que se perde depois de o arquivo subir pede para conferir; %s", async (_caso, servidor, releituras) => {
    apiForm.mockImplementation((_rota, _fd, aoProgresso) => { aoProgresso({ enviados: 9, total: 9 }); return Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")); });
    api.mockImplementation(servidor);
    const aoMudar = vi.fn();
    naTela(MONTADO, aoMudar);
    escolher("Anexar Cronograma físico-financeiro", CRONOGRAMA);
    expect((await screen.findByRole("alert")).textContent).toContain(SEM_RESPOSTA_DO_ENVIO);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/pleitos/4"));
    await act(async () => {});
    expect(aoMudar).toHaveBeenCalledTimes(releituras);
  });

  it("com o e-mail do ofício saindo (409), a recusa do anexo também oferece a liberação do envio preso", async () => {
    const reserva = { mensagem: "Este envio está em andamento", codigo: "ENVIO_RESERVADO", reservado_em: "2026-12-25T10:05:00-04:00",
      reservado_por_nome: "Engenharia de prova", liberavel_a_partir_de: "2026-12-25T10:20:00-04:00" };
    apiForm.mockRejectedValue(new ApiErro(409, reserva.mensagem, reserva));
    naTela(MONTADO);
    escolher("Anexar o PDF assinado", ASSINADO);
    expect((await screen.findByRole("alert")).textContent).toContain("Este envio está em andamento");   // uma vez so'
    expect(botao("Liberar o envio")).toBeTruthy();
  });
});

// 25/12/2026: era um link simples; nada mudava enquanto baixava, e a recusa trocava o sistema por um texto tecnico
describe("Baixar a carta do ofício", () => {
  afterEach(() => { cleanup(); baixarArquivo.mockReset(); });

  it("diz quantas páginas tem, com a palavra certa para uma só", () => {
    const { rerender } = render(<CartaoPleito p={{ ...PLEITO, montado_paginas: 1 }} podeEditar aoMudar={() => {}} />);
    const link = screen.getByRole("link", { name: "Baixar para assinar (1 página)" });
    expect(link.getAttribute("href")).toBe("/api/pleitos/4/documento?qual=montada");
    expect(link.className).toBe("k-botao k-botao--contorno");
    rerender(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    expect(screen.getByRole("link", { name: "Baixar para assinar (3 páginas)" })).toBeTruthy();
    rerender(<CartaoPleito p={{ ...PLEITO, montado_paginas: null }} podeEditar aoMudar={() => {}} />);
    expect(screen.getByRole("link", { name: "Baixar para assinar" })).toBeTruthy();
  });

  it("“Baixando…” no clique, sem travar o resto do cartão, e “Baixado” com o nome do arquivo", async () => {
    const chegada = espera<string>();
    baixarArquivo.mockReturnValue(chegada.pedido);
    naTela(PLEITO);
    fireEvent.click(screen.getByRole("link", { name: "Baixar para assinar (3 páginas)" }));
    fireEvent.click(screen.getByRole("link", { name: "Baixando…" }));
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([["/api/pleitos/4/documento?qual=montada", "Oficio 301.pdf"]]);
    expect(botao("Montar carta").disabled).toBe(false);
    expect(screen.queryByText("Montando…")).toBeNull();
    await chegada.responder("Oficio 301.pdf");
    expect(await screen.findByText("Baixado: Oficio 301.pdf")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar para assinar (3 páginas)" })).toBeTruthy();
  });

  it("não chegou: o motivo e “Tentar novamente” embaixo do botão, com o cartão na tela", async () => {
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Arquivo não encontrado")).mockResolvedValueOnce("Oficio 301.pdf");
    naTela(PLEITO);
    const link = screen.getByRole("link", { name: "Baixar para assinar (3 páginas)" });
    fireEvent.click(link);
    const falha = (await screen.findByText("Não foi possível baixar.")).closest<HTMLElement>(".k-falha")!;
    expect(falha.textContent).toContain("Arquivo não encontrado.");
    expect(link.closest(".k-botao-lista")!.nextElementSibling).toBe(falha);
    fireEvent.click(botao("Tentar novamente"));
    expect(await screen.findByText("Baixado: Oficio 301.pdf")).toBeTruthy();
    expect(document.querySelector(".k-falha")).toBeNull();
  });
});

describe("Criar o ofício", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  function abrir() {
    const aoCriar = vi.fn(), aoCancelar = vi.fn();
    render(<ProvedorMensagens><NovoPleito contratoId={7} tipo="reajuste" dataBase="2024-06" aoCriar={aoCriar} aoCancelar={aoCancelar} /></ProvedorMensagens>);
    fireEvent.change(screen.getByLabelText("Nº do ofício (CT)"), { target: { value: "301" } });
    return { aoCriar, aoCancelar };
  }

  it("gira em “Criando…”, não cria dois e confirma com o número que o sistema completou", async () => {
    const criar = espera<Partial<Pleito>>();
    api.mockReturnValue(criar.pedido);
    const { aoCriar } = abrir();
    fireEvent.click(botao("Criar ofício"));
    const criando = botao("Criando…");
    expect(criando.getAttribute("aria-busy")).toBe("true");
    expect(criando.querySelector(".k-girador")).not.toBeNull();
    fireEvent.click(criando);
    fireEvent.submit(screen.getByRole("form", { name: "Novo ofício" }));      // o Enter no campo
    expect(api).toHaveBeenCalledTimes(1);
    expect(botao("Cancelar").disabled).toBe(true);           // o oficio ja' esta' sendo criado: cancelar nao o desfaria
    // o que se digitasse agora nao iria no oficio, e o formulario fecharia com ele
    expect(screen.getByLabelText("Nº do ofício (CT)").closest("fieldset")!.disabled).toBe(true);
    await criar.responder({ id: 9, numero_oficio: "CT-301-EX-2026" });
    expect(screen.getByText("Ofício criado.").closest(".k-toast")!.textContent).toContain("CT-301-EX-2026");
    expect(aoCriar).toHaveBeenCalledTimes(1);
  });

  it("recusado, o motivo aparece junto do botão e o número digitado fica", async () => {
    api.mockRejectedValue(new ApiErro(409, "Já existe um pleito aberto deste ciclo"));
    const { aoCriar } = abrir();
    fireEvent.click(botao("Criar ofício"));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Já existe um pleito aberto deste ciclo");
    expect(recusa.nextElementSibling!.contains(botao("Criar ofício"))).toBe(true);
    const numero = screen.getByLabelText("Nº do ofício (CT)") as HTMLInputElement;
    expect(numero.value).toBe("301");
    expect(numero.closest("fieldset")!.disabled).toBe(false);
    expect(aoCriar).not.toHaveBeenCalled();
  });
});

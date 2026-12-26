import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { CartaoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { ir } from "./rota";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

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

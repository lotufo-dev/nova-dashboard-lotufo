import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { demorar, sairDaVista } from "./arquivosTeste";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { LER_SITUACAO_MS } from "./emailAoOrgao";
import { CartaoPleito, NovoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import { ir } from "./rota";
import { TEMPO_DE_VER } from "./tempoDeVer";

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

  it("aberta a prévia, o clique impaciente não manda o ofício: o Enviar nasce onde estava o “Prévia do e-mail”", async () => {
    TEMPO_DE_VER.ms = 1000;
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, pendencias: [] } : {}));
    const saidas = () => api.mock.calls.filter(c => c[0] === "/api/pleitos/4/enviar").length;
    render(<CartaoPleito p={PLEITO} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prévia do e-mail" }));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    fireEvent.click(enviar);
    await act(async () => {});
    expect(saidas()).toBe(0);
    await waitFor(() => expect(enviar.matches(":disabled, [aria-disabled=true]")).toBe(false), { timeout: 3000 });
    fireEvent.click(enviar);
    await waitFor(() => expect(saidas()).toBe(1));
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
  const COM_ANEXO: Pleito = { ...PLEITO, situacao: "rascunho", anexos: [
    { id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, gerado: false }] };

  it("Remover o anexo age na hora; o Desfazer diz que está desfazendo, com o cartão parado, e no fim que o anexo voltou", async () => {
    api.mockResolvedValue({});
    const aoMudar = vi.fn();
    render(<ProvedorMensagens><CartaoPleito p={COM_ANEXO} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/pleitos/4/anexos/8/remover", { method: "POST" }));
    expect(await screen.findByText("Anexo removido.")).toBeTruthy();
    let voltar!: () => void;
    api.mockReturnValue(new Promise<object>(ok => { voltar = () => ok({}); }));
    fireEvent.click(screen.getByRole("button", { name: /Desfazer/ }));
    expect(api).toHaveBeenLastCalledWith("/api/pleitos/4/anexos/8/desfazer-remocao", { method: "POST" });
    expect(screen.getByText("Desfazendo…").closest(".k-toast")!.textContent).toContain("fotos.pdf, no ofício 301/2026");
    expect((screen.getByRole("button", { name: "Montar carta" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => voltar());
    expect(screen.getByText("Anexo de volta.")).toBeTruthy();
    expect(screen.queryByText("Desfazendo…")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(2);
    expect((screen.getByRole("button", { name: "Montar carta" }) as HTMLButtonElement).disabled).toBe(false);
  });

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

  it("o Desfazer que falha no ofício sem outro anexo: o motivo aparece, e tentar de novo traz o anexo para a lista", async () => {
    let dentro = true, cai = true;
    api.mockImplementation(async (c: string) => {
      if (c.endsWith("/remover")) dentro = false;
      if (c.endsWith("/desfazer-remocao")) { if (cai) throw new ApiErro(0, "Sem conexão com o servidor."); dentro = true; }
      return { ...COM_ANEXO, anexos: dentro ? COM_ANEXO.anexos : [] };
    });
    function Aba() {
      const [p, setP] = useState(COM_ANEXO);
      return <CartaoPleito p={p} podeEditar aoMudar={async () => setP({ ...COM_ANEXO, anexos: dentro ? COM_ANEXO.anexos : [] })} />;
    }
    render(<ProvedorMensagens><Aba /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf" }));
    await screen.findByText("Anexo removido.");
    await waitFor(() => expect(screen.queryByText("fotos.pdf", { selector: ".checklist-pecas__arquivo" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível desfazer a remoção do anexo. Sem conexão com o servidor.");
    cai = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("button", { name: "Remover fotos.pdf" })).toBeTruthy();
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
const naTela = (p: Pleito, aoMudar: () => unknown = () => {}) =>
  render(<ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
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

  // o segundo clique caia no que a releitura punha no lugar: outro anexo removido, a carta montada duas vezes
  it("o botão só destrava com a lista relida, e o segundo clique não remove outro anexo", async () => {
    const leitura = espera();
    api.mockResolvedValue({});
    const anexos = [8, 9].map(id => ({ id, tipo: "outro", nome: `foto ${id}.pdf`, tamanho: 900, gerado: false }));
    render(<ProvedorMensagens><CartaoPleito p={{ ...RASCUNHO, anexos }} podeEditar aoMudar={() => leitura.pedido} /></ProvedorMensagens>);
    fireEvent.click(botao("Remover foto 8.pdf"));
    expect(await screen.findByText("Anexo removido.")).toBeTruthy();
    expect([botao("Remover foto 9.pdf").disabled, botao("Montar carta").disabled]).toEqual([true, true]);
    await leitura.responder({});
    expect([botao("Remover foto 9.pdf").disabled, botao("Montar carta").disabled]).toEqual([false, false]);
    fireEvent.click(botao("Remover foto 9.pdf"), { detail: 2 });       // o que sobrou de um clique duplo
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(botao("Remover foto 9.pdf"), { detail: 1 });
    expect(api).toHaveBeenCalledTimes(2);
  });

  // a tela dizia "Sem conexão com o servidor." do que o servidor tinha feito, e mostrava o cartao de antes
  const FOTOS = { id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, gerado: false };
  const CURVA = [{ codigo: "curva_s", mensagem: "Curva S não anexada: atualize a curva S" }];
  it.each([
    ["Montar carta", RASCUNHO, { situacao: "montado", montado_sha256: "novo" }, "Carta montada.", "se a carta do ofício 301/2026 foi montada"],
    ["Atualizar curva S", { ...PLEITO, pendencias: CURVA }, { pendencias: [] }, "Curva S atualizada.", "se a curva S do ofício 301/2026 foi atualizada"],
    ["Remover fotos.pdf", { ...RASCUNHO, anexos: [FOTOS] }, { anexos: [] }, "Anexo removido.", "se o anexo do ofício 301/2026 foi removido"],
  ])("%s com a resposta perdida: sem servidor, a tela diz que não sabe; com ele de volta, termina como sempre", async (nome, pleito, depois, feito, se) => {
    vi.useFakeTimers();
    try {
      let fora = true;
      api.mockImplementation(async (_rota: string, pedido?: RequestInit) => { if (pedido?.method === "POST" || fora) throw QUEDA; return { ...pleito, ...depois }; });
      const aoMudar = vi.fn();
      naTela(pleito, aoMudar);
      fireEvent.click(botao(nome));
      await passar(0);
      expect(screen.getByRole("alert").textContent).toBe(`Não foi possível confirmar ${se}. Sem conexão com o servidor.`);
      expect(aoMudar).not.toHaveBeenCalled();
      fora = false;
      await passar(MS_PERGUNTA);
      expect(screen.getByText(feito)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(aoMudar).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: /Desfazer/ }) !== null).toBe(nome.startsWith("Remover"));
    } finally { vi.useRealTimers(); }
  });

  it("o texto mexido depois da resposta que se perdeu não some nem passa por montado", async () => {
    vi.useFakeTimers();
    try {
      let fora = true;
      api.mockImplementation(async (_rota: string, pedido?: RequestInit) => { if (pedido?.method === "POST" || fora) throw QUEDA; return { ...RASCUNHO, situacao: "montado", montado_sha256: "novo" }; });
      const aoMudar = vi.fn();
      naTela(RASCUNHO, aoMudar);
      fireEvent.click(botao("Montar carta"));
      await passar(0);
      const texto = screen.getByLabelText("Texto da carta") as HTMLTextAreaElement;
      fireEvent.change(texto, { target: { value: "Texto corrigido" } });
      fora = false;
      await passar(MS_PERGUNTA);
      expect(screen.getByRole("alert").textContent).toBe(JA_ENTROU);
      expect(screen.getByRole("alert").className).toContain("k-aviso--alerta");      // a carta foi montada: nada falhou
      expect(texto.value).toBe("Texto corrigido");
      expect(screen.queryByText("Carta montada.")).toBeNull();
      fireEvent.click(botao("Montar carta"));
      expect(api.mock.calls.filter(c => c[1]?.method === "POST").map(c => JSON.parse(c[1].body).corpo)).toEqual(["Texto", "Texto corrigido"]);
    } finally { vi.useRealTimers(); }
  });

  // o servidor fez, e só a resposta se perdeu: “Não foi possível” mandaria fazer de novo
  it.each([
    ["recusou", new ApiErro(422, "Falta o memorial"), "Não foi possível montar a carta do ofício 301/2026", "Falta o memorial."],
    ["não respondeu", new ApiErro(0, "Sem conexão com o servidor."), "Confira se a carta do ofício 301/2026 foi montada", "A resposta do servidor não chegou."],
  ])("quem saiu da página enquanto a carta se montava lê na mensagem quando o servidor %s", async (_caso, erro, titulo, texto) => {
    const montar = espera();
    api.mockReturnValue(montar.pedido);
    const { rerender } = naTela(RASCUNHO);
    fireEvent.click(botao("Montar carta"));
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await montar.recusar(erro);
    const alerta = screen.getByRole("alert");
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => alerta.querySelector(c)!.textContent)).toEqual([titulo, texto]);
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

  it("Descartar: enquanto grava, a janela não oferece o X; fechada pelo navegador, volta e mostra a recusa", async () => {
    const descarte = espera();
    api.mockReturnValue(descarte.pedido);
    naTela(RASCUNHO);
    fireEvent.click(botao("Descartar"));
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Carta enviada por fora" } });
    expect(botao("Fechar")).toBeTruthy();
    fireEvent.click(botao("Descartar o ofício"));
    expect(screen.queryByRole("button", { name: "Fechar" })).toBeNull();
    const janela = document.querySelector("dialog")!;
    act(() => janela.close());
    await waitFor(() => expect(janela.hasAttribute("open")).toBe(true));
    await descarte.recusar(new ApiErro(422, "Pleito enviado não se descarta"));
    expect(screen.getByRole("alert").closest("dialog")).toBe(janela);
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);       // o motivo escrito se perde ao fechar
    fireEvent.click(botao("Fechar"));
    expect(document.querySelector("dialog")).toBeNull();
    expect(confirmar).toHaveBeenCalledTimes(1);
    confirmar.mockRestore();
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

  // o cartao sumia da lista depois de um "Sem conexão com o servidor." que mal se lia
  it.each([["descartou", "descartado"], ["não descartou", "rascunho"]])("Descartar com a resposta perdida: quem diz é o servidor, que %s", async (_caso, situacao) => {
    api.mockImplementation(async (_rota: string, pedido?: RequestInit) => {
      if (pedido?.method === "POST") throw new ApiErro(0, "Sem conexão com o servidor.");
      return { ...RASCUNHO, situacao };
    });
    naTela(RASCUNHO);
    fireEvent.click(botao("Descartar"));
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Carta enviada por fora" } });
    fireEvent.click(botao("Descartar o ofício"));
    if (situacao === "descartado") {
      expect(await screen.findByText("Ofício descartado.")).toBeTruthy();
      expect(document.querySelector("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    } else {
      expect((await screen.findByRole("alert")).textContent).toBe("Sem conexão com o servidor.");
      expect(screen.queryByText("Ofício descartado.")).toBeNull();
    }
  });
});

// 25/12/2026: a previa fechava, o cartao sumia e nada dizia que o e-mail tinha saido (e ele nao se desfaz)
describe("Enviar o ofício ao órgão", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  /** Abre a previa e clica em Enviar; `envio` responde quando o teste manda. As outras rotas vem de `rotas`. */
  async function enviarCom(envio: () => Promise<unknown>, rotas: Record<string, () => Promise<unknown>> = {}, antesDoClique = () => {}) {
    const aoMudar = vi.fn();
    api.mockImplementation((caminho: string) => rotas[caminho]?.() ?? (caminho === "/api/pleitos/4/enviar" ? envio()
      : Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, copia: ["copia@exemplo.com"], pendencias: [] } : {})));
    naTela(PLEITO, aoMudar);
    fireEvent.click(botao("Prévia do e-mail"));
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "Ofício 301/2026, 2ª via" } });
    antesDoClique();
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

  // a conexao caia, e a tela mandava olhar o Outlook com o servidor ali para dizer
  it("a conexão cai com o e-mail saindo: a tela espera o servidor acabar, e então diz que saiu", async () => {
    let situacao: Partial<Pleito> = { envio_reservado_em: "2026-12-25 14:05:00" };
    const aoMudar = await enviarCom(() => Promise.reject(QUEDA), { "/api/pleitos/4": () => Promise.resolve({ ...PLEITO, ...situacao }) }, () => vi.useFakeTimers());
    try {
      await passar(10 * LER_SITUACAO_MS);
      expect(botao("Enviando…")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      situacao = { situacao: "enviado" };
      await passar(LER_SITUACAO_MS);
      expect(screen.getByText("Ofício enviado ao órgão.")).toBeTruthy();
      expect(aoMudar).toHaveBeenCalledTimes(1);
      expect(envios()).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["o servidor não volta: pede para conferir os Enviados do Outlook", () => Promise.reject(QUEDA), /o e-mail pode ter saído.*Enviados do Outlook/],
    ["o servidor diz que não recebeu o pedido: o e-mail não saiu", () => Promise.resolve(PLEITO), /o e-mail não saiu\. Tente novamente/],
  ])("a conexão cai e %s", async (_caso, situacao, motivo) => {
    await enviarCom(() => Promise.reject(QUEDA), { "/api/pleitos/4": situacao }, () => vi.useFakeTimers());
    try {
      await passar(5 * LER_SITUACAO_MS);
      expect(screen.getByRole("alert").textContent).toMatch(motivo);
      expect(mensagem()).toBeNull();
      expect(botao("Enviar").disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("a conexão cai e o e-mail ficou retido no servidor: em poucos segundos o cartão se lê de novo, para o aviso do envio retido aparecer", async () => {
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 12/11 às 10:05." };
    const aoMudar = await enviarCom(() => Promise.reject(QUEDA),
      { "/api/pleitos/4": () => Promise.resolve({ ...PLEITO, envio_reservado_em: reserva.envio_reservado_em, reserva }) }, () => vi.useFakeTimers());
    try {
      await passar(3 * LER_SITUACAO_MS);
      expect(screen.getByRole("alert").textContent).toContain("o e-mail pode ter saído");
      expect(aoMudar).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  // o registro por fora encerra o envio que ficou sem resposta, e a pergunta que seguia o lia como o e-mail que saiu agora
  it("registrado por fora o envio sem resposta: nada diz que o e-mail saiu agora, e com o cartão relido ninguém pergunta mais", async () => {
    let fora = true;
    const POR_FORA: Pleito = { ...PLEITO, situacao: "enviado", enviado_em: "2026-12-24", envio_externo_meio: "email" };
    api.mockImplementation((caminho: string) => (caminho === "/api/pleitos/4/previa" ? Promise.resolve({ ...PREVIA, pendencias: [] })
      : caminho === "/api/pleitos/4" && !fora ? Promise.resolve(POR_FORA) : Promise.reject(QUEDA)));
    const { rerender } = naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    vi.useFakeTimers();
    try {
      fireEvent.click(enviar);
      await passar(5 * LER_SITUACAO_MS);
      expect(screen.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      fora = false;
      await passar(3000);
      expect(mensagem()).toBeNull();
      rerender(<ProvedorMensagens><CartaoPleito p={POR_FORA} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
      const perguntas = api.mock.calls.length;
      await passar(60_000);
      expect(mensagem()).toBeNull();
      expect(api.mock.calls.length).toBe(perguntas);
    } finally { vi.useRealTimers(); }
  });

  // a tela dizia para conferir os Enviados e nunca mostrava o aviso que resolve o envio: só recarregando a página
  it("o servidor volta e o envio ficou retido: o ofício se lê de novo sozinho, uma vez", async () => {
    let fora = true;
    const RETIDO: Pleito = { ...PLEITO, envio_reservado_em: "2026-11-12 14:05:00", reserva: { tabela: "pleitos", id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia" } };
    const aoMudar = await enviarCom(() => Promise.reject(QUEDA), { "/api/pleitos/4": () => (fora ? Promise.reject(QUEDA) : Promise.resolve(RETIDO)) }, () => vi.useFakeTimers());
    try {
      await passar(5 * LER_SITUACAO_MS);
      expect(screen.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      expect(aoMudar).not.toHaveBeenCalled();
      fora = false;
      await passar(20_000);
      expect(aoMudar).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
    } finally { vi.useRealTimers(); }
  });

  it("concluído no aviso o envio que ficou retido, a pergunta que seguia atrás dele não repete o fim", async () => {
    const reserva = { tabela: "pleitos" as const, id: 4, envio_reservado_em: "2026-11-12 14:05:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 12/11 às 10:05." };
    let agora: Pleito = { ...PLEITO, envio_reservado_em: reserva.envio_reservado_em, reserva };
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/pleitos/4/enviar") throw QUEDA;
      if (caminho === "/api/envios/liberar") { agora = { ...PLEITO, situacao: "enviado" }; return { ok: true, concluido: "Registro do envio concluído." }; }
      return caminho === "/api/pleitos/4" ? agora : { ...PREVIA, pendencias: [] };
    });
    const { rerender } = naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    vi.useFakeTimers();
    try {
      fireEvent.click(enviar);
      await passar(3 * LER_SITUACAO_MS);                       // retido: esperar não resolve, e o aviso logo oferece concluir
      rerender(<ProvedorMensagens><CartaoPleito p={agora} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
      fireEvent.click(botao("Concluir registro"));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
      await passar(60_000);
      expect(api.mock.calls.filter(c => c[0] === "/api/envios/liberar")).toHaveLength(1);
      expect(screen.queryByText("Ofício enviado ao órgão.")).toBeNull();
    } finally { vi.useRealTimers(); }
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
    ["a conexão cai", new ApiErro(0, "Sem conexão com o servidor."), "Envio do ofício 301/2026 não confirmado", /o e-mail pode ter saído/],
  ])("quem saiu da página no meio fica sabendo quando %s", async (_caso, erro, titulo, motivo) => {
    const envio = espera();
    api.mockImplementation((caminho: string) => (caminho === "/api/pleitos/4/enviar" ? envio.pedido
      : caminho === "/api/pleitos/4" ? Promise.reject(erro) : Promise.resolve(caminho.endsWith("/previa") ? { ...PREVIA, pendencias: [] } : {})));
    const { rerender } = naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    vi.useFakeTimers();
    fireEvent.click(enviar);
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await envio.recusar(erro);
    await passar(5 * LER_SITUACAO_MS);
    vi.useRealTimers();
    const alerta = screen.getByRole("alert");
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
    campo("Anexar o PDF assinado").focus();
    escolher("Anexar o PDF assinado", ASSINADO);
    expect(rotulo.textContent).toBe("Enviando…");
    expect(rotulo.getAttribute("aria-busy")).toBe("true");
    // parado sem `disabled`: quem escolheu pelo teclado continua no campo
    expect(campo("Anexar o PDF assinado").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(campo("Anexar o PDF assinado"));
    await demorar();
    expect(ficha()!.textContent).toContain("Oficio 301 assinado.pdf");
    expect(botao("Montar carta").disabled).toBe(true);
    expect(campo("Anexar Cronograma físico-financeiro").getAttribute("aria-disabled")).toBe("true");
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
    await sairDaVista();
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
    const cronograma = campo("Anexar Cronograma físico-financeiro");
    cronograma.focus();
    escolher("Anexar Cronograma físico-financeiro", CRONOGRAMA);
    expect(cronograma.disabled).toBe(false);                            // travado sem perder o foco de quem escolheu pelo teclado
    expect(fireEvent.click(cronograma)).toBe(false);
    expect(screen.getByText("Anexar o assinado")).toBeTruthy();         // um aviso por botao: o do assinado nao fala por este
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toContain("Sem conexão com o servidor.");
    expect(recusa.previousElementSibling!.querySelector(".checklist-pecas")).not.toBeNull();
    botao("Tentar novamente").focus();
    fireEvent.click(botao("Tentar novamente"));
    expect(document.activeElement).toBe(cronograma);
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
    expect((botao("Tentar novamente") as HTMLButtonElement).disabled).toBe(true);      // o link aceso que nao faz nada parece arquivo enviado
    fireEvent.click(botao("Tentar novamente"));
    expect(apiForm).toHaveBeenCalledTimes(1);
    await montar.responder({});
    expect((botao("Tentar novamente") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(botao("Tentar novamente"));
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["Anexar Cronograma físico-financeiro", CRONOGRAMA, "Documento anexado.", { anexos: [{ id: 21, tipo: "cronograma", nome: CRONOGRAMA.name, tamanho: CRONOGRAMA.size }] }],
    ["Anexar o PDF assinado", ASSINADO, "PDF assinado anexado.", { assinado_sha256: "sha do assinado" }],
  ])("%s, com a resposta perdida depois de o arquivo subir: a ficha pede para conferir e sai sozinha quando o servidor diz que entrou", async (rotulo, arquivo, feito, depois) => {
    vi.spyOn(crypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(2));
    vi.useFakeTimers();
    try {
      let fora = true;
      apiForm.mockImplementation((_rota, _fd, aoProgresso) => { aoProgresso({ enviados: 9, total: 9 }); return Promise.reject(QUEDA); });
      api.mockImplementation(async () => { if (fora) throw QUEDA; return { ...MONTADO, ...depois, ...("assinado_sha256" in depois && { assinado_sha256: "0000" }) }; });
      const aoMudar = vi.fn();
      naTela(MONTADO, aoMudar);
      escolher(rotulo, arquivo);
      await passar(0);
      expect(screen.getByRole("alert").textContent).toContain(SEM_RESPOSTA_DO_ENVIO);
      await passar(2 * MS_PERGUNTA);
      expect(aoMudar).not.toHaveBeenCalled();
      fora = false;
      await passar(MS_PERGUNTA);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText(feito).closest(".k-toast")!.textContent).toContain(arquivo.name);
      expect(aoMudar).toHaveBeenCalledTimes(1);
      expect(apiForm).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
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

  const CRIADO = { ...PLEITO, id: 9, tipo: "reajuste", situacao: "rascunho", numero_oficio: "CT-301-EX-2026", data_base_mes: "2024-06" };
  /** Criar perde a resposta (ou o que `criar` disser); `lista`: o que a releitura da obra traz. */
  const servidor = (lista: object[] | null, criar: () => Promise<unknown> = () => Promise.reject(new ApiErro(0, "Sem conexão com o servidor."))) =>
    api.mockImplementation((_rota: string, pedido?: RequestInit) => (pedido?.method === "POST" ? criar()
      : lista ? Promise.resolve({ pleitos: lista }) : Promise.reject(new ApiErro(0, "Sem conexão com o servidor."))));

  it("a resposta que se perde, com o ofício criado: confirma e fecha, em vez de mandar criar outro", async () => {
    servidor([{ ...CRIADO, id: 3, data_base_mes: "2023-06" }, { ...CRIADO, id: 5, situacao: "enviado" }, CRIADO]);
    const { aoCriar } = abrir();
    fireEvent.click(botao("Criar ofício"));
    await waitFor(() => expect(aoCriar.mock.calls).toEqual([[CRIADO, true]]));
    expect(api).toHaveBeenLastCalledWith("/api/contratos/7/reajuste");
    expect(screen.getByText("Ofício criado.").closest(".k-toast")!.textContent).toContain("CT-301-EX-2026");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem o ofício no servidor, a recusa; na tentativa seguinte, a de “já há um pleito” vale pelo que o servidor tem", async () => {
    servidor([]);
    const { aoCriar } = abrir();
    fireEvent.click(botao("Criar ofício"));
    expect((await screen.findByRole("alert")).textContent).toBe("Sem conexão com o servidor.");
    expect(aoCriar).not.toHaveBeenCalled();
    servidor([CRIADO], () => Promise.reject(new ApiErro(409, "Já há um pleito em aberto deste ciclo")));   // o primeiro pedido tinha entrado
    fireEvent.click(botao("Criar ofício"));
    await waitFor(() => expect(aoCriar).toHaveBeenCalledWith(CRIADO, true));
  });

  // a carta saia com 90 dias, e a tela confirmava os 120 da correcao
  it("o dado corrigido depois da resposta que se perdeu vai ao servidor; recusado, a tela não o confirma", async () => {
    const PEDIDO = { ...CRIADO, tipo: "prazo", data_base_mes: null, dias: 90, justificativa: "Chuva" };
    servidor([PEDIDO]);
    const listaFora = () => api.mockImplementation(() => Promise.reject(QUEDA));
    listaFora();
    const aoCriar = vi.fn();
    render(<ProvedorMensagens><NovoPleito contratoId={7} tipo="prazo" aoCriar={aoCriar} aoCancelar={() => {}} /></ProvedorMensagens>);
    for (const [campo, valor] of [["Nº do ofício (CT)", "301"], ["Dias de prorrogação", "90"], ["Justificativa", "Chuva"]]) fireEvent.change(screen.getByLabelText(campo), { target: { value: valor } });
    fireEvent.click(botao("Criar ofício"));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível confirmar se o ofício 301 foi criado");
    servidor([PEDIDO], () => Promise.reject(new ApiErro(409, "Já há um pleito em aberto deste tipo")));
    fireEvent.change(screen.getByLabelText("Dias de prorrogação"), { target: { value: "120" } });
    fireEvent.click(botao("Criar ofício"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(`Já há um pleito em aberto deste tipo. ${JA_ENTROU}`));
    expect(aoCriar).not.toHaveBeenCalled();
    expect(screen.queryByText("Ofício criado.")).toBeNull();
  });

  it.each([
    ["recusou", new ApiErro(409, "O ofício já existe neste contrato"), "Não foi possível criar o ofício 301", "O ofício já existe neste contrato."],
    ["não respondeu", new ApiErro(0, "Sem conexão com o servidor."), "Confira se o ofício 301 foi criado", "A resposta do servidor não chegou."],
  ])("quem saiu da página enquanto o ofício se criava lê na mensagem quando o servidor %s", async (_caso, erro, titulo, texto) => {
    const criar = espera();
    servidor(null, () => criar.pedido);
    const { rerender } = render(<ProvedorMensagens><NovoPleito contratoId={7} tipo="prazo" aoCriar={() => {}} aoCancelar={() => {}} /></ProvedorMensagens>);
    fireEvent.change(screen.getByLabelText("Nº do ofício (CT)"), { target: { value: "301" } });
    fireEvent.change(screen.getByLabelText("Dias de prorrogação"), { target: { value: "30" } });
    fireEvent.submit(screen.getByRole("form", { name: "Novo ofício" }));
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await criar.recusar(erro);
    const alerta = await screen.findByRole("alert");
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => alerta.querySelector(c)!.textContent)).toEqual([titulo, texto]);
  });

  it("recusado, o motivo aparece junto do botão e o número digitado fica", async () => {
    api.mockRejectedValue(new ApiErro(409, "Já existe um pleito aberto deste ciclo"));
    const { aoCriar } = abrir();
    const numero = screen.getByLabelText("Nº do ofício (CT)") as HTMLInputElement;
    numero.focus();
    fireEvent.submit(screen.getByRole("form", { name: "Novo ofício" }));
    act(() => numero.blur());                     // o navegador tira o foco do campo que se desliga
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Já existe um pleito aberto deste ciclo");
    expect(recusa.nextElementSibling!.contains(botao("Criar ofício"))).toBe(true);
    expect(numero.value).toBe("301");
    expect(numero.closest("fieldset")!.disabled).toBe(false);
    expect(document.activeElement).toBe(numero);  // para corrigir de onde se apertou Enter
    expect(aoCriar).not.toHaveBeenCalled();
  });
});

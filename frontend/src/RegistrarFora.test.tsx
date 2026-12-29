import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, RecusaDaTela } from "./api";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Envio } from "./NotasAEnviar";
import { MS_PERGUNTA } from "./pedidoConferido";
import RegistrarFora from "./RegistrarFora";
import { hojeLocal } from "./tempo";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// "Registrar envio externo" (prototipo aprovado em 03/12/2026, janela nota-fora): data, oficio, processo e .eml
// opcionais; "Como e para quem" so' e' obrigatorio sem nenhum deles. As pendencias nao travam: "Registrar apesar das
// pendências" confirma a lista, sem justificativa no envio da nota (issue #956). O reprotocolo usa a mesma janela,
// grava pelo protocolo da medicao e segue com a justificativa.
const envio = (extra: Partial<Envio> = {}): Envio => ({
  chave: "c20:m631", contrato_id: 20, obra: "Obra Exemplo", orgao: "SINFRA", orgao_sub: null, familia: "sinfra", grupo: "SINFRA", a_pedido: false,
  medicao_ids: [631], descricao: "7ª medição", notas: [{ numero: "2322", natureza: "execucao", valor_centavos: 100 }],
  valor_centavos: 123456, emitida_em: "2026-10-08", dias: 2, situacao: "pronto", aviso: null, protocolo_id: null, itens: [], ...extra });
const FALTA = ["FRC assinada: falta a FRC assinada", "Certidões Alfa (5): federal vencida"];
const JUST = "O fiscal pediu a nota hoje, a FRC segue amanhã";
const COMO = /^Como e para quem a nota foi enviada/;

type Props = Partial<React.ComponentProps<typeof RegistrarFora>>;
function montar(props: Props = {}) {
  const aoFechar = vi.fn(), aoFeito = vi.fn(), aoRecarregar = vi.fn();
  render(<ProvedorMensagens>
    <RegistrarFora envios={[envio()]} medicaoId={631} aoFechar={aoFechar} aoFeito={aoFeito} aoRecarregar={aoRecarregar} {...props} />
  </ProvedorMensagens>);
  return { aoFechar, aoFeito, aoRecarregar };
}
const registrar = () => fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
const escrever = (rotulo: RegExp | string, valor: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const enviado = (i = 0) => apiForm.mock.calls[i][1] as FormData;

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

/** O que foi trazido para a vista (o jsdom não tem scrollIntoView). */
const trazidos: Element[] = [];
beforeEach(() => { trazidos.length = 0; Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); }; });
afterEach(() => { Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });

const botao = () => screen.getByRole("button", { name: "Registrar" }) as HTMLButtonElement;
const previa = (...mensagens: string[]) => ({ itens: mensagens.map(mensagem => ({ codigo: "certidoes", mensagem })) });
const MARCAR = "Registrar apesar das pendências";
const SEM = "Nenhum apostilamento cobre a competência do reajuste.";

describe("Registrar envio externo da nota", () => {
  beforeEach(() => { api.mockResolvedValue(previa()); });
  async function confirmar() {
    await waitFor(() => expect(botao().disabled).toBe(false));
    registrar();
  }

  it("o motivo do clique parado vem para a vista: as pendências, a marca que falta (a cada clique) e a falha do servidor", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(422, "Confirme", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: FALTA, itens: [] }));
    montar();
    escrever(/^Nº do ofício/, "362/2026");
    await confirmar();
    await screen.findByText(/Confira as pendências deste envio/);
    expect(trazidos.at(-1)?.textContent).toContain("Confira as pendências deste envio");
    for (const _ of [1, 2]) {
      trazidos.length = 0;
      await confirmar();
      expect(trazidos.map(t => t.textContent)).toEqual(["Marque para registrar o envio com as pendências."]);
    }
    fireEvent.click(await screen.findByLabelText(MARCAR));
    apiForm.mockRejectedValue(new ApiErro(500, "O servidor não respondeu."));
    await confirmar();
    await screen.findByText(/O servidor recusou o registro/);
    expect(trazidos.at(-1)?.textContent).toContain("O servidor recusou o registro");
  });

  it("sem como, ofício, processo nem .eml, o clique diz o que falta e não grava", async () => {
    montar();
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.getByLabelText(COMO).getAttribute("aria-required")).toBe("true");
    await confirmar();
    expect(screen.getByText(/Informe como e para quem a nota foi enviada, ou preencha o ofício/)).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("com o ofício, o como fica opcional; a irmã vem marcada e vai junto; a mensagem diz que registrou", async () => {
    apiForm.mockResolvedValue({ ok: true });
    const { aoFeito } = montar({ envios: [envio({ irmas: [{ medicao_id: 632, titulo: "Reajuste da 7ª Medição", tipo: "reajuste" }] })] });
    expect((screen.getByLabelText("Incluir também o Reajuste da 7ª Medição") as HTMLInputElement).checked).toBe(true);
    escrever(/^Nº do ofício/, "362/2026");
    escrever(/^Nº do processo no órgão/, "PROC-0001");
    expect(screen.getByLabelText(COMO).getAttribute("aria-required")).toBe("false");
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalledWith(""));
    const [caminho, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(caminho).toBe("/api/notas/envio-externo");
    expect([fd.getAll("medicao_ids"), fd.getAll("irma_ids")]).toEqual([["631"], ["632"]]);
    expect([fd.get("numero_oficio"), fd.get("numero_processo"), fd.get("observacao")]).toEqual(["362/2026", "PROC-0001", ""]);
    expect(fd.get("justificativa")).toBeNull();
    expect(screen.getByText("Envio registrado.")).toBeTruthy();
  });

  it("data futura não grava e diz por quê", async () => {
    montar();
    escrever(/^Data do envio/, "2099-01-01");
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect(screen.getByText("A data do envio não pode ser futura.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("ano digitado com dois números (vira 0026) não grava e pede para conferir o ano", async () => {
    montar();
    expect((screen.getByLabelText(/^Data do envio/) as HTMLInputElement).min).toBe("2000-01-01");
    escrever(/^Data do envio/, "0026-09-15");
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect(screen.getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("a recusa do servidor termina com ponto antes de dizer que os dados ficaram", async () => {
    apiForm.mockRejectedValue(new ApiErro(422, "A data do envio (15/01/2025) é anterior à emissão da nota (10/11/2026): confira a data"));
    montar();
    escrever(/^Data do envio/, "2025-01-15");
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect(await screen.findByText("O servidor recusou o registro: A data do envio (15/01/2025) é anterior à emissão da nota (10/11/2026): confira a data. Os dados informados foram mantidos.")).toBeTruthy();
  });

  it.each([
    [new ApiErro(0, "Sem conexão com o servidor."), "Não foi possível confirmar se o envio foi registrado: Sem conexão com o servidor. Os dados informados foram mantidos."],
    [new RecusaDaTela("O arquivo mudou no computador depois de escolhido. Escolha-o de novo."),
      "O registro não foi enviado: O arquivo mudou no computador depois de escolhido. Escolha-o de novo. Os dados informados foram mantidos."],
  ])("a falha que não veio do servidor não diz que ele recusou", async (falha, frase) => {
    apiForm.mockRejectedValue(falha);
    montar();
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect(await screen.findByText(frase)).toBeTruthy();
  });

  it("dois envios: só o da medição da página começa marcado; com os dois, ofício e processo fecham e não vão", async () => {
    apiForm.mockResolvedValue({ ok: true });
    const { aoFeito } = montar({ envios: [envio({ chave: "a" }), envio({ chave: "b", medicao_ids: [632], descricao: "Reajuste da 7ª medição" })] });
    const caixas = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(caixas.map(c => c.checked)).toEqual([true, false]);
    escrever(/^Nº do ofício/, "362/2026");
    fireEvent.click(caixas[1]);
    expect((screen.getByLabelText(/^Nº do ofício/) as HTMLInputElement).disabled).toBe(true);
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(apiForm).toHaveBeenCalledTimes(2);
    expect([enviado(0).get("numero_oficio"), enviado(1).get("numero_oficio")]).toEqual([null, null]);
    expect(enviado(1).getAll("medicao_ids")).toEqual(["632"]);
  });

  it("com pendência: pede só a marcação, sem justificativa; registrado, leva a lista confirmada (issue #956)", async () => {
    apiForm.mockResolvedValue({ ok: true });
    api.mockResolvedValue(previa(...FALTA));
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "frc", rotulo: "FRC assinada", estado: "falta" }] })],
      pendencias: { "c20:m631": FALTA } });
    for (const p of FALTA) expect(await screen.findByText(p)).toBeTruthy();
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect(screen.getByText("Marque para registrar o envio com as pendências.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado().getAll("confirmadas")).toEqual(FALTA);
    expect(enviado().get("justificativa")).toBeNull();
  });

  it("no par, só cobra o que falta no registro por fora de cada e-mail, já com a observação obrigatória", async () => {
    api.mockImplementation(async (url: string) => url.includes("medicao_ids=632")
      ? { itens: [{ codigo: "sem_apostilamento", mensagem: SEM }] } : previa(FALTA[0]));
    apiForm.mockResolvedValue({ ok: true });
    const divergencia = "A carta assinada tem outro ofício.";
    const { aoFeito } = montar({ envios: [envio(), envio({ chave: "b", medicao_ids: [632], descricao: "Reajuste da 7ª medição" })],
      medicaoId: 632, oficioInicial: "12/2026", pendencias: { b: [SEM, divergencia] } });
    expect(await screen.findByText(SEM)).toBeTruthy();
    expect(screen.queryByText(divergencia)).toBeNull();
    expect(screen.getByLabelText(/^Como e para quem/).getAttribute("aria-required")).toBe("true");
    expect(screen.getByText(/Sem apostilamento, escreva pelo menos 10 caracteres/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(MARCAR));
    await confirmar();
    expect(apiForm).not.toHaveBeenCalled();
    expect(screen.getByText(/Reajuste sem apostilamento: escreva/)).toBeTruthy();
    escrever(/^Como e para quem/, JUST);
    fireEvent.click(screen.getByLabelText(/^7ª medição/));
    expect(await screen.findByText(FALTA[0])).toBeTruthy();
    expect((screen.getByLabelText(MARCAR) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(apiForm).toHaveBeenCalledTimes(2);
    expect(enviado().getAll("confirmadas")).toEqual([FALTA[0]]);
    expect(enviado(1).getAll("confirmadas")).toEqual([SEM]);
    expect(enviado(1).get("observacao")).toBe(JUST);
  });

  it("mudar a data ou tirar a irmã descarta a confirmação e a resposta atrasada, inclusive se voltar à data inicial", async () => {
    let liberar!: (v: ReturnType<typeof previa>) => void;
    api.mockResolvedValueOnce(previa(...FALTA)).mockReturnValueOnce(new Promise(r => { liberar = r; }))
      .mockResolvedValueOnce(previa(FALTA[1])).mockResolvedValueOnce(previa(FALTA[0]));
    apiForm.mockResolvedValue({ ok: true });
    montar({ envios: [envio({ irmas: [{ medicao_id: 632, titulo: "Reajuste", tipo: "reajuste" }] })] });
    escrever(COMO, JUST);
    fireEvent.click(await screen.findByLabelText(MARCAR));
    expect(api.mock.calls[0][0]).toContain("medicao_ids=631&irma_ids=632");
    escrever(/^Data do envio/, "2025-11-18");
    expect(botao().disabled).toBe(true);
    expect(screen.queryByLabelText(MARCAR)).toBeNull();
    fireEvent.submit(botao().form!);
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Incluir também/));
    expect(await screen.findByText(FALTA[1])).toBeTruthy();
    expect(api.mock.calls[2][0]).toBe("/api/notas/envio-externo/pendencias?medicao_ids=631&enviado_em=2025-11-18");
    expect((screen.getByLabelText(MARCAR) as HTMLInputElement).checked).toBe(false);
    escrever(/^Data do envio/, hojeLocal());
    expect(await screen.findByText(FALTA[0])).toBeTruthy();
    await act(async () => liberar(previa("Resposta antiga")));
    expect(screen.queryByText("Resposta antiga")).toBeNull();
    fireEvent.click(screen.getByLabelText(MARCAR));
    await confirmar();
    expect(enviado().getAll("irma_ids")).toEqual([]);
    expect(enviado().getAll("confirmadas")).toEqual([FALTA[0]]);
  });

  it("a consulta que falha pode ser repetida sem gravar nem perder a observação", async () => {
    api.mockRejectedValueOnce(new ApiErro(503, "Sem conexão com o servidor."));
    apiForm.mockResolvedValue({ ok: true });
    montar();
    escrever(COMO, JUST);
    expect(await screen.findByText("Não foi possível conferir as pendências.")).toBeTruthy();
    expect(botao().disabled).toBe(true);
    fireEvent.submit(botao().form!);
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Tentar novamente/ }));
    await confirmar();
    expect(enviado().get("observacao")).toBe(JUST);
    expect(apiForm).toHaveBeenCalledTimes(1);
  });

  it("o servidor conta outra lista (422): ela toma o lugar e o registro seguinte a confirma", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(422, "ATENÇÃO: falta documento neste envio",
      { codigo: "CONFIRMAR_PENDENCIAS", mensagem: "ATENÇÃO", pendencias: FALTA })).mockResolvedValueOnce({ ok: true });
    const { aoFeito } = montar();
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect((await screen.findByRole("alert")).textContent).toContain("Confira as pendências deste envio");
    for (const p of FALTA) expect(await screen.findByText(p)).toBeTruthy();
    expect(aoFeito).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado(0).getAll("confirmadas")).toEqual([]);
    expect(enviado(1).getAll("confirmadas")).toEqual(FALTA);
  });

  it("reajuste sem apostilamento (422 com o código): a observação vira obrigatória, com 10 caracteres ou mais, mesmo com o ofício", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(422, "ATENÇÃO", { codigo: "CONFIRMAR_PENDENCIAS", mensagem: "ATENÇÃO", pendencias: [SEM],
      itens: [{ codigo: "sem_apostilamento", mensagem: SEM }] })).mockResolvedValueOnce({ ok: true });
    const { aoFeito } = montar();
    escrever("Nº do ofício", "361/2026");
    await confirmar();
    expect(await screen.findByText(SEM)).toBeTruthy();
    fireEvent.click(await screen.findByLabelText(MARCAR));
    escrever(/^Como e para quem a nota foi enviada/, "Outlook");
    await confirmar();
    expect(screen.getByText("Reajuste sem apostilamento: escreva como e para quem a nota foi enviada, com 10 caracteres ou mais.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(1);
    escrever(/^Como e para quem a nota foi enviada/, "Pelo Outlook, ao protocolo do órgão");
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado(1).get("observacao")).toBe("Pelo Outlook, ao protocolo do órgão");
  });

  it("certidão vencida: o registro externo passa com a marcação, sem justificativa (issue #956)", async () => {
    api.mockResolvedValue(previa("CND Federal: venceu em 20/11/2026"));
    apiForm.mockResolvedValue({ ok: true });
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "certidoes:alfa", rotulo: "CND Federal", detalhe: "venceu em 20/11/2026", estado: "vencida" }] })],
      pendencias: { "c20:m631": ["outra lista"] } });
    expect(await screen.findByText("CND Federal: venceu em 20/11/2026")).toBeTruthy();
    expect(screen.queryByText("outra lista")).toBeNull();
    expect(screen.queryByText(/segue bloqueado/)).toBeNull();
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
    escrever(COMO, "Pelo Outlook, ao protocolo");
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado().get("justificativa")).toBeNull();
  });

  // #1080 (registro retroativo de 16/12): a mesma lista, so' com outra pontuacao, grava no primeiro clique
  it("vencida marcada com apesar: a lista do servidor igual à da tela grava no primeiro Registrar", async () => {
    const LISTA = ["CND Federal: venceu em 20/11/2026"];
    api.mockResolvedValue(previa("CND Federal · venceu em 20/11/2026"));
    apiForm.mockRejectedValueOnce(new ApiErro(422, "ATENÇÃO", { codigo: "CONFIRMAR_PENDENCIAS", mensagem: "ATENÇÃO", pendencias: LISTA }))
      .mockResolvedValueOnce({ ok: true });
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "certidoes:alfa", rotulo: "CND Federal", detalhe: "venceu em 20/11/2026", estado: "vencida" }] })] });
    escrever(COMO, "Pelo Outlook, ao protocolo");
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(apiForm).toHaveBeenCalledTimes(2);
    expect(enviado(1).getAll("confirmadas")).toEqual(LISTA);
    expect(screen.queryByText(/clique em Registrar novamente/)).toBeNull();
  });

  // #1090 (item 6): o servidor cobra menos do que a tela mostrou (tirou uma); a marca ja' cobre: grava no mesmo clique
  it("o servidor tira uma pendência da lista que a pessoa confirmou: grava no primeiro Registrar", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(422, "ATENÇÃO", { codigo: "CONFIRMAR_PENDENCIAS", mensagem: "ATENÇÃO", pendencias: [FALTA[0]] }))
      .mockResolvedValueOnce({ ok: true });
    api.mockResolvedValue(previa(...FALTA));
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "frc", rotulo: "FRC assinada", estado: "falta" }] })],
      pendencias: { "c20:m631": FALTA } });
    escrever(COMO, "Pelo Outlook, ao protocolo");
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado(0).getAll("confirmadas")).toEqual(FALTA);
    expect(enviado(1).getAll("confirmadas")).toEqual([FALTA[0]]);
  });

  // a folha do DP do mes anterior: o envio pelo sistema diz qual vai; o registro por fora nao viu o e-mail e nao diz
  it.each([["sem envio aberto", undefined], ["com o envio aberto", { "c20:m631": ["Alfa: Regularidade mensal de 10/2026 no lugar da de 11/2026"] }]])(
    "a folha do DP que vai é a do mês anterior: a janela mostra a frase do registro e grava no primeiro Registrar (%s)", async (_, pendencias) => {
      const LISTA = ["Regularidade mensal: O DP ainda não enviou o arquivo de 11/2026"];
      api.mockResolvedValue(previa(...LISTA));
      apiForm.mockResolvedValue({ ok: true });
      const { aoFeito } = montar({ pendencias, envios: [envio({ situacao: "pendente", itens: [{ chave: "regularidade:alfa", rotulo: "Regularidade mensal",
        detalhe: "O DP ainda não enviou o arquivo de 11/2026: vai o de 10/2026", detalhe_por_fora: "O DP ainda não enviou o arquivo de 11/2026",
        estado: "falta", acao: "anexar_regularidade", vai: "2026-10" }] })] });
      expect(await screen.findByText(LISTA[0])).toBeTruthy();
      escrever(COMO, "Pelo Outlook, ao protocolo");
      fireEvent.click(await screen.findByLabelText(MARCAR));
      await confirmar();
      await waitFor(() => expect(aoFeito).toHaveBeenCalled());
      expect(apiForm).toHaveBeenCalledTimes(1);
      expect(enviado().getAll("confirmadas")).toEqual(LISTA);
    });

  it("a lista do servidor diferente da que a pessoa viu ainda pede a conferência", async () => {
    api.mockResolvedValue(previa("CND Federal: venceu em 20/11/2026"));
    apiForm.mockRejectedValueOnce(new ApiErro(422, "ATENÇÃO", { codigo: "CONFIRMAR_PENDENCIAS", mensagem: "ATENÇÃO", pendencias: FALTA }));
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "certidoes:alfa", rotulo: "CND Federal", detalhe: "venceu em 20/11/2026", estado: "vencida" }] })] });
    escrever(COMO, "Pelo Outlook, ao protocolo");
    fireEvent.click(await screen.findByLabelText(MARCAR));
    await confirmar();
    expect((await screen.findByRole("alert")).textContent).toContain("O que falta mudou");
    expect((screen.getByLabelText(MARCAR) as HTMLInputElement).checked).toBe(false);
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(aoFeito).not.toHaveBeenCalled();
  });

  it("data do envio no passado: a lista de hoje não pede a marca; o servidor confere no dia do envio", async () => {
    apiForm.mockResolvedValue({ ok: true });
    const { aoFeito } = montar({ envios: [envio({ situacao: "pendente", itens: [{ chave: "certidoes:alfa", rotulo: "CND Federal", detalhe: "venceu em 08/12/2026", estado: "vencida" }] })] });
    escrever(/^Data do envio/, "2026-11-18");
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalled());
    expect(enviado().get("enviado_em")).toBe("2026-11-18");
    expect(enviado().getAll("confirmadas")).toEqual([]);
  });

  it("o ofício já informado no passo vem preenchido; o subtítulo só fala em reprotocolo na medição já protocolada", () => {
    montar({ oficioInicial: "306/2026" });
    expect((screen.getByLabelText(/^Nº do ofício/) as HTMLInputElement).value).toBe("306/2026");
    const dialogo = screen.getByRole("dialog", { name: "Registrar envio externo" });
    expect(dialogo.textContent).not.toContain("reprotocolo");
    cleanup();
    montar({ pendencias: { "c20:m631": ["7ª Medição já está protocolada"] } });
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" }).textContent).toContain("também para reprotocolo");
  });

  it("enquanto grava, os campos ficam presos e a janela não fecha; recusado, tudo volta com o que se digitou", async () => {
    let recusar: (e: Error) => void = () => {};
    apiForm.mockReturnValue(new Promise((_ok, erro) => { recusar = erro; }));
    const { aoFechar } = montar();
    escrever(/^Nº do ofício/, "362/2026");
    await confirmar();
    const campos = () => [...document.querySelectorAll<HTMLInputElement>("dialog input:not([type=file]), dialog textarea")];
    expect(campos().length).toBeGreaterThan(3);
    expect(campos().every(x => x.matches(":disabled"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Fechar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(aoFechar).not.toHaveBeenCalled();
    recusar(new ApiErro(500, "O servidor não respondeu."));
    await screen.findByText(/O servidor não respondeu/);
    expect(campos().some(x => x.matches(":disabled"))).toBe(false);
    expect((screen.getByLabelText(/^Nº do ofício/) as HTMLInputElement).value).toBe("362/2026");
  });

  it("a resposta que se perde: gravado, a janela termina; sem saber, não diz que o servidor recusou, e termina quando ele volta", async () => {
    apiForm.mockRejectedValue(new ApiErro(0, "Sem conexão com o servidor."));
    api.mockResolvedValueOnce(previa()).mockResolvedValue({ id: 631, estado: "protocolada", protocolos: [{ id: 9, data: hojeLocal() }] });
    const { aoFeito } = montar();
    escrever(/^Nº do ofício/, "362/2026");
    await confirmar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalledWith(""));
    expect(screen.getByText("Envio registrado.")).toBeTruthy();
    cleanup();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.mockResolvedValueOnce(previa()).mockRejectedValue(new ApiErro(0, "Sem conexão com o servidor."));
      const depois = montar();
      escrever(/^Nº do ofício/, "362/2026");
      await confirmar();
      const recusa = await screen.findByRole("alert");
      expect(recusa.textContent).toBe("Não foi possível confirmar se o envio externo foi registrado. Sem conexão com o servidor. Os dados informados foram mantidos.");
      api.mockResolvedValue({ id: 631, estado: "protocolada", protocolos: [{ id: 9, data: hojeLocal() }] });
      await vi.advanceTimersByTimeAsync(MS_PERGUNTA * 2);
      expect(depois.aoFeito).toHaveBeenCalledWith("");
    } finally { vi.useRealTimers(); }
  });

  it("erro do servidor fica na janela e nada é dado como registrado", async () => {
    apiForm.mockRejectedValueOnce(new ApiErro(422, "Medição 631 não está com a nota emitida"));
    const { aoFeito } = montar();
    escrever(COMO, "Pelo Outlook, ao protocolo");
    await confirmar();
    expect((await screen.findByRole("alert")).textContent).toContain("não está com a nota emitida");
    expect(aoFeito).not.toHaveBeenCalled();
  });
});

describe("Registrar envio externo: reprotocolo", () => {
  const MEDICAO = { id: 5, numero: 16, tipo: "execucao", estado: "protocolada", protocolos: [], notas: [] } as unknown as Medicao;

  it("grava pelo protocolo da medição: o link do SIGA vai como link, com as pendências do checklist assumidas", async () => {
    api.mockImplementation((caminho: string) => caminho.startsWith("/api/contratos/20/checklist-protocolo")
      ? Promise.resolve({ itens: [{ entidade_id: 1, entidade: "Alfa", tipo: "CND Federal", situacao: "pendente" }] })
      : Promise.resolve({ ok: true }));
    const { aoFeito } = montar({ envios: undefined, medicaoId: undefined, comSiga: true,
      reprotocolo: { contratoId: 20, medicoes: [MEDICAO], medicaoId: 5 } });
    expect(screen.getByText("16ª Medição · reprotocolo")).toBeTruthy();
    expect(screen.queryByLabelText(COMO)).toBeNull();
    expect(await screen.findByText("CND Federal")).toBeTruthy();
    escrever(/^Processo ou link do SIGA/, "https://siga.exemplo.com.br/processo/1");
    fireEvent.click(screen.getByLabelText("Registrar apesar das pendências"));
    escrever(/^Justificativa/, JUST);
    registrar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalledWith(""));
    const post = api.mock.calls.find(c => c[0] === "/api/medicoes/5/protocolo")!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual(expect.objectContaining({
      numero_processo: null, link_siga: "https://siga.exemplo.com.br/processo/1", apesar_das_pendencias: true, justificativa: JUST }));
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("do par em que só a medição saiu, o reenvio leva só ela: o reajuste sem nota nem aparece para marcar", async () => {
    api.mockImplementation((caminho: string) => Promise.resolve(caminho.includes("checklist-protocolo")
      ? { itens: [{ entidade_id: 1, entidade: "Alfa", tipo: "CND Federal", situacao: "pendente" }] } : { ok: true }));
    const saiu = { ...MEDICAO, protocolos: [{ id: 1, data: "2026-10-01" }] } as unknown as Medicao;
    const semNota = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_enviado" } as unknown as Medicao;
    const { aoFeito } = montar({ envios: undefined, medicaoId: undefined, reprotocolo: { contratoId: 20, medicoes: [saiu, semNota], medicaoId: 5 } });
    expect(await screen.findByText("CND Federal")).toBeTruthy();
    expect(screen.queryByLabelText(/Reajuste/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Registrar apesar das pendências"));
    escrever(/^Justificativa/, JUST);
    registrar();
    await waitFor(() => expect(aoFeito).toHaveBeenCalledWith(""));
    expect(api.mock.calls.filter(c => c[1]).map(c => c[0])).toEqual(["/api/medicoes/5/protocolo"]);
  });

  it("#996: a nota que espera o Validar vem da lista do servidor e pede a marcação e a justificativa", async () => {
    api.mockImplementation((caminho: string) => caminho.startsWith("/api/contratos/20/checklist-protocolo")
      ? Promise.resolve({ itens: [] }) : Promise.resolve({ ok: true }));
    const comNota = { ...MEDICAO, estado: "nota_emitida", protocolos: [{ id: 1, data: "2026-10-01" }],
      notas_a_validar_mensagens: ["16ª Medição: a NF 2322 espera o Validar no passo Notas"] } as unknown as Medicao;
    montar({ envios: undefined, medicaoId: undefined, reprotocolo: { contratoId: 20, medicoes: [comNota], medicaoId: 5 } });
    expect(await screen.findByText("16ª Medição: a NF 2322 espera o Validar no passo Notas")).toBeTruthy();
    expect(screen.getByLabelText("Registrar apesar das pendências")).toBeTruthy();
  });
});

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { NovoProtocolo, ProtocolosDaMedicao, useProtocolos } from "./Protocolo";
import { ir } from "./rota";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const MEDICAO = { id: 5, numero: 23, tipo: "execucao", titulo: "23ª Medição", estado: "nota_emitida",
  competencia: "2026-09", valor_protocolado_centavos: 1000000 };
const PROT = { id: 9, etapa: "unico", etapa_rotulo: "Protocolo", tem_carta: true, natureza: "execucao",
  numero_oficio: "CT-301-LT-2026", situacao: "assinado", corpo_carta: "Texto", montado_paginas: 7,
  nome_arquivo: "CT-301-LT-2026 - Obra - 23ª Medição (09.2026).pdf", assinado_arquivo: "protocolos/x.pdf",
  conferencia: { situacao: "terminou" as const, ok: false,
    avisos: [{ codigo: "nao_assinado", mensagem: "Nenhuma página tem o carimbo do DocuSign: o PDF parece não assinado." }] },
  medicoes: [MEDICAO], pecas: [], pendencias: [{ codigo: "conferencia", mensagem: "Nenhuma página tem o carimbo" }],
  envio_id: null, numero_orgao: null, justificativa: null, criado_em: "2026-09-16" };
const LISTA = { familia: "mtpar", etapas: [{ chave: "unico", rotulo: "Protocolo", carta: true }], pecas: [],
  medicoes: [MEDICAO], protocolos: [] as typeof PROT[] };

describe("useProtocolos", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("na página de uma medição, espera a vez e pede só os dela; na obra, sai na hora e pede todos", async () => {
    api.mockResolvedValue(LISTA);
    const { result, rerender } = renderHook(({ pronta }: { pronta: boolean }) => useProtocolos(1, 0, { medicaoId: 5, pronta }),
      { initialProps: { pronta: false } });
    expect(api).not.toHaveBeenCalled();
    rerender({ pronta: true });
    await waitFor(() => expect(result.current.dados).toEqual(LISTA));
    expect(api.mock.calls).toEqual([["/api/contratos/1/protocolos?medicao=5"]]);
    api.mockClear();
    const obra = renderHook(() => useProtocolos(1));
    await waitFor(() => expect(obra.result.current.dados).toEqual(LISTA));
    expect(api.mock.calls).toEqual([["/api/contratos/1/protocolos"]]);
  });

  it("só a leitura mais nova vale: a de antes de um ato, chegando por último, não desfaz a de depois", async () => {
    const presas: ((v: unknown) => void)[] = [];
    api.mockImplementation(() => new Promise(r => { presas.push(r); }));
    const { result } = renderHook(() => useProtocolos(1));
    act(() => { void result.current.carregar(); });
    const depois = { ...LISTA, protocolos: [PROT] };
    await act(async () => { presas[1](depois); });
    expect(result.current.dados).toEqual(depois);
    await act(async () => { presas[0](LISTA); });
    expect(result.current.dados).toEqual(depois);
  });
});

describe("Protocolo", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  // issue #536: com a reserva de envio presa, o Descartar recebe 409 com o `codigo` e o cartão oferece a liberação
  it("reserva presa no Descartar: aparece o Liberar envio", async () => {
    const PRESA = "Este envio está em andamento ou foi interrompido (iniciado às 10:05 por Admin). Confira a caixa de "
      + "Enviados do Outlook: se o e-mail NÃO saiu, libere o envio e repita.";
    api.mockImplementation((caminho: string) => caminho === "/api/protocolos/9/descartar"
      ? Promise.reject(new ApiErro(409, PRESA, { codigo: "ENVIO_RESERVADO", mensagem: PRESA,
        reservado_em: "2026-10-10T10:05:00-04:00", reservado_por_nome: "Admin", liberavel_a_partir_de: "2026-10-10T10:20:00-04:00" }))
      : Promise.resolve({}));
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [PROT] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Descartar" }));
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "teste" } });
    fireEvent.click(screen.getByRole("button", { name: "Descartar o protocolo" }));
    expect(await screen.findByRole("button", { name: "Liberar envio" })).toBeTruthy();
  });

  it("na obra que junta medições, cria o protocolo com as medições marcadas e o número do ofício", async () => {
    const SES = { ...LISTA, familia: "ses" };
    api.mockResolvedValueOnce(SES).mockResolvedValueOnce(PROT).mockResolvedValueOnce({ ...SES, protocolos: [PROT] });
    render(<NovoProtocolo contratoId={1} />);
    fireEvent.click(await screen.findByLabelText(/23ª Medição/));
    fireEvent.change(screen.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(screen.getByRole("button", { name: "Criar protocolo" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/contratos/1/protocolos", expect.objectContaining({ method: "POST" })));
    const corpo = JSON.parse(api.mock.calls[1][1].body);
    expect(corpo).toEqual({ etapa: "unico", medicao_ids: [5], numero_oficio: "301" });
  });

  // issue #213: o que falta não pede mais justificativa escrita; o Enviar abre o aviso "ATENÇÃO" com a lista
  it("a conferência que ainda roda (issue #956, parte B) não tem avisos: a tela não quebra nem mostra divergência", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5}
      dados={{ ...LISTA, protocolos: [{ ...PROT, conferencia: { situacao: "conferindo" as const } }] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    expect(await screen.findByText(/CT-301-LT-2026/)).toBeTruthy();
    expect(screen.queryByText(/parece não assinado/)).toBeNull();
  });

  it("na medição, mostra o aviso da conferência e só envia depois de confirmar o que falta", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [PROT] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    expect(await screen.findByText(/parece não assinado/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Incluir neste e-mail/));
    api.mockResolvedValueOnce({ para: ["protocolo@exemplo.com.br"], copia: [], assunto: "CT-301-LT-2026 - 23ª Medição - Obra",
      corpo: "Bom dia.", anexos: [{ nome: "CT.pdf", tamanho: 2048 }], total: 2048, limite: 26214400,
      pendencias: [{ codigo: "conferencia", mensagem: "Nenhuma página tem o carimbo" }] });
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    expect((enviar as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    fireEvent.click(enviar);
    let aviso = screen.getByRole("alertdialog", { name: "ATENÇÃO" });
    expect(within(aviso).getByText("Nenhuma página tem o carimbo")).toBeTruthy();
    expect(within(aviso).getByText("Deseja continuar com o envio?")).toBeTruthy();
    fireEvent.click(within(aviso).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.mock.calls.some(c => c[0] === "/api/protocolos/envio")).toBe(false);
    api.mockResolvedValue({});
    fireEvent.click(enviar);
    aviso = screen.getByRole("alertdialog", { name: "ATENÇÃO" });
    fireEvent.click(within(aviso).getByRole("button", { name: "Continuar com o envio" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/envio")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/envio")![1].body);
    expect(corpo.confirmadas).toEqual(["Nenhuma página tem o carimbo"]);
  });

  it("o servidor recusar porque o que falta mudou reabre o aviso com a lista nova", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [PROT] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByLabelText(/Incluir neste e-mail/));
    api.mockResolvedValueOnce({ para: ["protocolo@exemplo.com.br"], copia: [], assunto: "A", corpo: "Bom dia.", anexos: [],
      total: 0, limite: 26214400, pendencias: [{ codigo: "conferencia", mensagem: "Nenhuma página tem o carimbo" }] });
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
    const nova = ["Nenhuma página tem o carimbo", "Lotufo: CND Federal sem validade hoje"];
    api.mockRejectedValueOnce(new ApiErro(422, "A lista do que falta mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: nova,
      itens: [{ codigo: "conferencia", mensagem: nova[0] }, { codigo: "certidao", mensagem: nova[1] }] }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Continuar com o envio" }));
    const aviso = await screen.findByRole("alertdialog", { name: "ATENÇÃO" });
    expect(within(aviso).getByText(/mudou desde a sua confirmação/)).toBeTruthy();
    expect(within(aviso).getByText("Lotufo: CND Federal sem validade hoje")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // a lista "O que falta" da prévia passa a ser a de agora, com o nível de cada item (certidão é crítica)
    const linha = screen.getAllByText("Lotufo: CND Federal sem validade hoje").find(x => !aviso.contains(x))!;
    expect(linha.closest("li")?.textContent).toMatch(/Crítico/i);
    api.mockResolvedValueOnce({});
    fireEvent.click(within(aviso).getByRole("button", { name: "Continuar com o envio" }));
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/protocolos/envio")).toHaveLength(2));
    const ultimo = api.mock.calls.filter(c => c[0] === "/api/protocolos/envio")[1];
    expect(JSON.parse(ultimo[1].body).confirmadas).toEqual(nova);
  });

  it("sem nada faltando, o Enviar manda direto, sem aviso", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...PROT, pendencias: [] }] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByLabelText(/Incluir neste e-mail/));
    api.mockResolvedValueOnce({ para: ["protocolo@exemplo.com.br"], copia: [], assunto: "A", corpo: "Bom dia.", anexos: [],
      total: 0, limite: 26214400, pendencias: [] });
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    api.mockResolvedValue({});
    fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/envio")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/envio")![1].body).confirmadas).toBeNull();
  });

  // issue #278: reajuste sem apostilamento que cubra a competência: o aviso fica nas pendências do protocolo e o Enviar
  // pede a justificativa antes do aviso do que falta
  it("reajuste sem apostilamento: o Enviar pede a justificativa e o envio a leva", async () => {
    const AVISO = "Nenhum apostilamento cobre 09/2026; a nota de reajuste não pode sair antes dele.";
    const reaj = { ...PROT, natureza: "reajuste", pendencias: [{ codigo: "sem_apostilamento", mensagem: AVISO }],
      medicoes: [{ ...MEDICAO, tipo: "reajuste", titulo: "Reajuste da 23ª Medição" }] };
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [reaj] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    expect(await screen.findByText(AVISO)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Incluir neste e-mail/));
    api.mockResolvedValueOnce({ para: ["protocolo@exemplo.com.br"], copia: [], assunto: "A", corpo: "Bom dia.", anexos: [],
      total: 0, limite: 26214400, pendencias: [{ codigo: "sem_apostilamento", mensagem: AVISO }], exige_justificativa: true });
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    const campo = screen.getByLabelText(/Justificativa/);
    fireEvent.click(enviar);
    expect(screen.getByText(/Escreva a justificativa/)).toBeTruthy();
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.change(campo, { target: { value: "o órgão pediu a nota antes do termo" } });
    api.mockResolvedValue({});
    fireEvent.click(enviar);
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "ATENÇÃO" })).getByRole("button", { name: "Continuar com o envio" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/envio")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/envio")![1].body);
    expect(corpo).toMatchObject({ justificativa: "o órgão pediu a nota antes do termo", confirmadas: [AVISO] });
  });

  // issue #956: o protocolo da nota com documento faltando sai com a confirmacao da lista, sem justificativa
  it("protocolo da nota com o que falta: o Enviar só pede a confirmação, sem justificativa", async () => {
    const FALTA = "Construtora Alfa: Regularidade mensal sem validade hoje";
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...PROT, pendencias: [{ codigo: "certidao", mensagem: FALTA }] }] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    fireEvent.click(await screen.findByLabelText(/Incluir neste e-mail/));
    api.mockResolvedValueOnce({ para: ["protocolo@exemplo.com.br"], copia: [], assunto: "A", corpo: "Bom dia.", anexos: [],
      total: 0, limite: 26214400, pendencias: [{ codigo: "certidao", mensagem: FALTA }], exige_justificativa: false });
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    const enviar = await screen.findByRole("button", { name: "Enviar" });
    expect(screen.queryByLabelText(/Justificativa/)).toBeNull();
    api.mockResolvedValue({});
    fireEvent.click(enviar);
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "ATENÇÃO" })).getByRole("button", { name: "Continuar com o envio" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/envio")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/envio")![1].body);
    expect(corpo).toMatchObject({ confirmadas: [FALTA] });
    expect(corpo).not.toHaveProperty("justificativa");
  });

  // issue #10: o e-mail leva exatamente os protocolos vistos na prévia
  const PREVIA = { para: ["protocolo@exemplo.com.br"], copia: [], assunto: "CT-301-LT-2026 - 23ª Medição - Obra",
    corpo: "Bom dia.", anexos: [{ nome: "CT.pdf", tamanho: 2048, sha256: "a".repeat(64) }], total: 2048, limite: 26214400, pendencias: [] };
  const DOIS = { ...LISTA, protocolos: [PROT, { ...PROT, id: 10, numero_oficio: "CT-302-LT-2026" }] };

  it("marcar outro protocolo com a prévia aberta fecha a prévia", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={DOIS}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const [primeiro, segundo] = await screen.findAllByLabelText(/Incluir neste e-mail/);
    fireEvent.click(primeiro);
    api.mockResolvedValueOnce(PREVIA);
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    expect(await screen.findByRole("button", { name: "Enviar" })).toBeTruthy();
    fireEvent.click(segundo);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull());
    expect(screen.getByRole("button", { name: /Prévia do e-mail \(2 protocolos\)/ })).toBeTruthy();
  });

  // cobre o fechamento da prévia ao mudar a seleção e o envio da nova prévia; que o Enviar usa os protocolos
  // guardados na prévia não se observa daqui, porque a prévia fecha antes que a seleção possa divergir
  it("depois de mudar a seleção, o envio leva os protocolos da nova prévia", async () => {
    const PREV = "/api/protocolos/envio/previa", ENVIO = "/api/protocolos/envio";
    api.mockImplementation(async (url: string) => url === PREV ? PREVIA : url === ENVIO ? { envio_id: 1 } : []);
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={DOIS}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const [primeiro, segundo] = await screen.findAllByLabelText(/Incluir neste e-mail/);
    fireEvent.click(primeiro);
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    await screen.findByRole("button", { name: "Enviar" });
    fireEvent.click(segundo);
    fireEvent.click(await screen.findByRole("button", { name: /Prévia do e-mail \(2 protocolos\)/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith(ENVIO, expect.objectContaining({ method: "POST" })));
    const corpos = (url: string) => api.mock.calls.filter(c => c[0] === url).map(c => JSON.parse(c[1].body).protocolo_ids);
    expect(corpos(PREV)).toEqual([[9], [9, 10]]);
    expect(corpos(ENVIO)).toEqual([[9, 10]]);
    // revisor R3 (PR #92): o envio leva os anexos vistos na prévia, para o servidor recusar se mudaram
    const envio = JSON.parse(api.mock.calls.find(c => c[0] === ENVIO)![1].body);
    expect(envio.anexos).toEqual([{ nome: "CT.pdf", tamanho: 2048, sha256: "a".repeat(64) }]);
  });

  // revisor R1 (PR #92): peça anexada ou removida, pacote montado de novo ou assinado trocado com a prévia aberta
  // recarregam o protocolo; a prévia mostrava os anexos antigos e o Enviar mandava o que não foi conferido
  it("o protocolo da prévia mudar no recarregamento fecha a prévia; recarregar sem mudança não fecha", async () => {
    const props = { contratoId: 1, medicaoId: 5, carregar: async () => {}, podeEditar: true, aoMudar: () => {} };
    api.mockImplementation(async (url: string) => url === "/api/protocolos/envio/previa" ? PREVIA : []);
    const { rerender } = render(<ProtocolosDaMedicao {...props} dados={DOIS} />);
    const [primeiro] = await screen.findAllByLabelText(/Incluir neste e-mail/);
    fireEvent.click(primeiro);
    fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
    await screen.findByRole("button", { name: "Enviar" });
    // outro protocolo (fora da prévia) muda e a lista volta igual: a prévia fica
    rerender(<ProtocolosDaMedicao {...props} dados={{ ...DOIS, protocolos: [{ ...PROT }, { ...DOIS.protocolos[1], situacao: "rascunho" }] }} />);
    expect(screen.getByRole("button", { name: "Enviar" })).toBeTruthy();
    // o protocolo da prévia ganha uma peça e volta a rascunho: a prévia fecha
    rerender(<ProtocolosDaMedicao {...props} dados={{ ...DOIS, protocolos: [
      { ...PROT, situacao: "rascunho", assinado_arquivo: null, pecas: [{ id: 1, tipo: "planilha", nome: "nova.xlsx", tamanho: 10, ext: "xlsx" }] },
      DOIS.protocolos[1]] }} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull());
    expect(screen.getByRole("button", { name: /Prévia do e-mail \(1 protocolo\)/ })).toBeTruthy();
  });

  // gate Sol S1 (10/10/2026): o numero e' obrigatorio na primeira vez; depois da' para anexar so' o comprovante
  it("no protocolo enviado, o nº do órgão não é rotulado como opcional nem leva frase de ajuda", async () => {
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...PROT, situacao: "enviado", envio_id: 3 }] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const campo = await screen.findByLabelText("Nº do protocolo no órgão");
    expect(screen.queryByText(/opcional/)).toBeNull();
    // texto na tela (26/10/2026): a recusa do servidor explica quando o número falta
    expect(campo.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/Obrigatório; informe o número/)).toBeNull();
  });

  it("na etapa da medição, a peça que vai na carta de ofício assinada mostra o selo e não tem Anexar (issue #462)", async () => {
    const pecas = [{ tipo: "boletim", rotulo: "Memória de cálculo", exigida: true, solto: false, no_oficio: true },
      { tipo: "croqui", rotulo: "Croqui de localização", exigida: true, solto: false, no_oficio: false }];
    const medicao = { ...PROT, etapa: "medicao", etapa_rotulo: "Medição assinada", situacao: "rascunho", assinado_arquivo: null };
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, familia: "sinfra", pecas, protocolos: [medicao] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const tabela = await screen.findByRole("table", { name: "Peças técnicas de Medição assinada" });
    const memoria = within(tabela).getByRole("rowheader", { name: "Memória de cálculo" }).closest("tr")!;
    expect(within(memoria).getByText("Na carta de ofício assinada")).toBeTruthy();
    expect(within(memoria).queryByLabelText("Anexar Memória de cálculo")).toBeNull();
    const croqui = within(tabela).getByRole("rowheader", { name: "Croqui de localização" }).closest("tr")!;
    expect(within(croqui).getByText("Falta")).toBeTruthy();
    expect(within(croqui).getByLabelText("Anexar Croqui de localização")).toBeTruthy();
    cleanup();
    // fora da etapa da medicao (pacote unico), a marca nao vale: a peca exigida continua cobrando
    render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, pecas, protocolos: [{ ...medicao, etapa: "unico", etapa_rotulo: "Protocolo" }] }}
      carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const unico = await screen.findByRole("table", { name: "Peças técnicas de Protocolo" });
    expect(within(unico).queryByText("Na carta de ofício assinada")).toBeNull();
    expect(within(unico).getByLabelText("Anexar Memória de cálculo")).toBeTruthy();
  });

  it("prévia: o tamanho dos anexos só aparece quando passa do limite", async () => {
    const base = { para: ["a@x"], copia: [], assunto: "A", corpo: "C", anexos: [{ nome: "a.pdf", tamanho: 10 }], pendencias: [] };
    const abrir = async (total: number) => {
      api.mockResolvedValueOnce({ ...base, total, limite: 100 });
      render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...PROT, situacao: "assinado" }] }}
        carregar={async () => {}} podeEditar aoMudar={() => {}} />);
      fireEvent.click(await screen.findByRole("checkbox", { name: /Incluir neste e-mail/ }));
      fireEvent.click(screen.getByRole("button", { name: /Prévia do e-mail/ }));
      await screen.findByRole("button", { name: "Enviar" });
    };
    await abrir(10);
    expect(screen.queryByText(/Anexos passam do limite|permitidos|O e-mail sai da sua conta/)).toBeNull();
    cleanup();
    await abrir(200);
    expect(screen.getByText(/Anexos passam do limite/).className).toBe("notas__diverge");
  });

  // issue #2 (backlog 10/10/2026): o comprovante do órgão sobe pela tela, junto do nº
  describe("comprovante do órgão", () => {
    const ENVIADO = { ...PROT, situacao: "enviado", envio_id: 3, numero_orgao: "X-1", comprovante_arquivo: null as string | null };
    const pdf = () => new File(["%PDF-1.4"], "protocolo-orgao.pdf", { type: "application/pdf" });
    // gravar relê a lista (`carregar`) e avisa a página (`aoMudar`); o link nasce da leitura nova
    const tela = (p: typeof ENVIADO) => {
      const carregar = vi.fn(async () => {});
      render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [p] }}
        carregar={carregar} podeEditar aoMudar={() => {}} />);
      return carregar;
    };

    it("envia o PDF escolhido junto do número", async () => {
      apiForm.mockResolvedValueOnce({ ...ENVIADO, comprovante_arquivo: "protocolos/c.pdf" });
      const carregar = tela(ENVIADO);
      fireEvent.change(await screen.findByLabelText("Anexar o comprovante do órgão (PDF)"), { target: { files: [pdf()] } });
      expect(await screen.findByText("protocolo-orgao.pdf")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(carregar).toHaveBeenCalled());
      const [caminho, fd] = apiForm.mock.calls[0] as [string, FormData];
      expect(caminho).toBe("/api/protocolos/9/numero-orgao");
      expect(fd.get("numero")).toBe("X-1");
      expect((fd.get("comprovante") as File).name).toBe("protocolo-orgao.pdf");
    });

    it("com o número já gravado, mandar só o comprovante não apaga o número", async () => {
      apiForm.mockResolvedValueOnce(ENVIADO);
      tela(ENVIADO);
      fireEvent.change(await screen.findByLabelText("Anexar o comprovante do órgão (PDF)"), { target: { files: [pdf()] } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalled());
      expect((apiForm.mock.calls[0][1] as FormData).get("numero")).toBe("X-1");   // o campo vem preenchido com o gravado
    });

    it("enquanto envia, o Salvar fica travado (clique duplo não manda duas vezes) e o arquivo escolhido é limpo ao gravar", async () => {
      let terminar: (v: unknown) => void = () => {};
      apiForm.mockReturnValueOnce(new Promise(r => { terminar = r; }));
      tela(ENVIADO);
      const entrada = await screen.findByLabelText("Anexar o comprovante do órgão (PDF)") as HTMLInputElement;
      fireEvent.change(entrada, { target: { files: [pdf()] } });
      const salvar = screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
      fireEvent.click(salvar);
      await waitFor(() => expect(salvar.disabled).toBe(true));
      fireEvent.click(salvar);
      expect(apiForm).toHaveBeenCalledTimes(1);
      terminar(ENVIADO);
      await waitFor(() => expect(salvar.disabled).toBe(false));
      expect(entrada.value).toBe("");                 // escolher o mesmo arquivo de novo dispara onChange
    });

    // issue #11: o vazio que o servidor recusaria com certeza para no clique, com o erro no campo
    it("nº vazio sem comprovante e sem link novo: o clique mostra o erro no campo e não chama o servidor", async () => {
      apiForm.mockResolvedValueOnce({ ...ENVIADO, numero_orgao: "X-9" });
      tela({ ...ENVIADO, numero_orgao: "" });
      const campo = await screen.findByLabelText("Nº do protocolo no órgão");
      const salvar = screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
      fireEvent.click(salvar);
      expect(apiForm).not.toHaveBeenCalled();
      expect(campo.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(campo.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Informe o número do protocolo no órgão.");
      expect(document.activeElement).toBe(campo);
      // com o comprovante e sem número gravado, o servidor também recusaria: o erro diz o que falta
      fireEvent.change(screen.getByLabelText("Anexar o comprovante do órgão (PDF)"), { target: { files: [pdf()] } });
      fireEvent.click(salvar);
      expect(apiForm).not.toHaveBeenCalled();
      expect(screen.getByText("Informe o número do protocolo junto com o comprovante.")).toBeTruthy();
      fireEvent.change(campo, { target: { value: "X-9" } });
      expect(campo.getAttribute("aria-invalid")).toBeNull();
      fireEvent.click(salvar);
      await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
      const fd = apiForm.mock.calls[0][1] as FormData;
      expect(fd.get("numero")).toBe("X-9");
      expect((fd.get("comprovante") as File).name).toBe("protocolo-orgao.pdf");
    });

    it("nº vazio com o comprovante e o número já gravado segue ao servidor, sem erro no campo", async () => {
      apiForm.mockResolvedValueOnce(ENVIADO);
      tela(ENVIADO);
      const campo = await screen.findByLabelText("Nº do protocolo no órgão");
      fireEvent.change(campo, { target: { value: "" } });
      fireEvent.change(screen.getByLabelText("Anexar o comprovante do órgão (PDF)"), { target: { files: [pdf()] } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
      expect((apiForm.mock.calls[0][1] as FormData).get("numero")).toBe("");
      expect(campo.getAttribute("aria-invalid")).toBeNull();
    });

    it("sem arquivo escolhido, não manda o campo do comprovante", async () => {
      apiForm.mockResolvedValueOnce(ENVIADO);
      tela(ENVIADO);
      fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalled());
      expect((apiForm.mock.calls[0][1] as FormData).has("comprovante")).toBe(false);
    });

    it("com comprovante gravado, mostra o link para baixar na própria tela", async () => {
      tela({ ...ENVIADO, comprovante_arquivo: "protocolos/c.pdf" });
      const link = await screen.findByRole("link", { name: "Baixar o comprovante" });
      expect(link.getAttribute("href")).toBe("/api/protocolos/9/comprovante");
    });

    it("sem comprovante gravado, não mostra link", async () => {
      tela(ENVIADO);
      await screen.findByLabelText("Nº do protocolo no órgão");
      expect(screen.queryByRole("link", { name: "Baixar o comprovante" })).toBeNull();
    });

    it("mostra a recusa do servidor em português (arquivo que não é PDF ou grande demais)", async () => {
      const { ApiErro } = await import("./api");
      const e = new ApiErro(413, "");
      e.message = "Arquivo acima do limite de 10 MB";                 // o mock de ApiErro acima so' guarda a mensagem
      apiForm.mockRejectedValueOnce(e);
      tela(ENVIADO);
      fireEvent.change(await screen.findByLabelText("Anexar o comprovante do órgão (PDF)"), { target: { files: [pdf()] } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      expect(await screen.findByText("Arquivo acima do limite de 10 MB")).toBeTruthy();
    });
  });

  // issue #328: o link do SIGA na etapa 4 e a linha "No SIGA"
  describe("link do SIGA", () => {
    const LINK = "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234";
    const SIGA = { codigo: "AbCdEf1234", link: LINK, setor: null as string | null, com_quem: null as string | null,
      dias_uteis: null as number | null, dias_sem_movimentacao: null as number | null,
      situacao_tempo: null as "andamento" | "breve" | "critico" | "feito" | null, lido_em: null as string | null,
      registrado_em: "2026-10-20 12:00:00" };
    const ENVIADO = { ...PROT, situacao: "enviado", envio_id: 3, numero_orgao: "X-1" };
    const tela = (p: Record<string, unknown>, podeEditar = true) => {
      const carregar = vi.fn(async () => {});
      render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [p as typeof PROT] }}
        carregar={carregar} podeEditar={podeEditar} aoMudar={() => {}} />);
      return carregar;
    };

    it("abaixo do nº do órgão, o campo “Link do SIGA” manda o link e, gravado, mostra “Abrir no SIGA”", async () => {
      apiForm.mockResolvedValueOnce({ ...ENVIADO, siga: SIGA });
      const { rerender } = render(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [ENVIADO] }}
        carregar={async () => {}} podeEditar aoMudar={() => {}} />);
      expect(screen.queryByRole("link", { name: "Abrir no SIGA" })).toBeNull();
      fireEvent.change(await screen.findByLabelText("Link do SIGA"), { target: { value: ` ${LINK} ` } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalled());
      const [caminho, fd] = apiForm.mock.calls[0] as [string, FormData];
      expect(caminho).toBe("/api/protocolos/9/numero-orgao");
      expect(fd.get("link_siga")).toBe(LINK);
      rerender(<ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...ENVIADO, siga: SIGA }] }}
        carregar={async () => {}} podeEditar aoMudar={() => {}} />);
      const abrir = await screen.findByRole("link", { name: "Abrir no SIGA" });
      expect(abrir.getAttribute("href")).toBe(LINK);
      expect(abrir.getAttribute("rel")).toContain("noopener");
      expect(screen.queryByText(/^No SIGA:/)).toBeNull();        // sem leitura do robô, só o link
    });

    it("sem link digitado, não manda o campo (vazio não apaga o gravado)", async () => {
      apiForm.mockResolvedValueOnce(ENVIADO);
      tela(ENVIADO);
      fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalled());
      expect((apiForm.mock.calls[0][1] as FormData).has("link_siga")).toBe(false);
    });

    it("com o link já gravado, salvar sem mexer nele não manda link_siga; mudar o link manda o novo", async () => {
      apiForm.mockResolvedValue({ ...ENVIADO, siga: SIGA });
      tela({ ...ENVIADO, siga: SIGA });
      const campo = await screen.findByLabelText("Link do SIGA") as HTMLInputElement;
      expect(campo.value).toBe(LINK);
      fireEvent.change(screen.getByLabelText("Nº do protocolo no órgão"), { target: { value: "X-2" } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
      expect((apiForm.mock.calls[0][1] as FormData).has("link_siga")).toBe(false);
      fireEvent.change(campo, { target: { value: "ZzYyXx9988" } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(2));
      expect((apiForm.mock.calls[1][1] as FormData).get("link_siga")).toBe("ZzYyXx9988");
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));          // de novo, já gravado: não repete
      await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(3));
      expect((apiForm.mock.calls[2][1] as FormData).has("link_siga")).toBe(false);
    });

    it("mostra a recusa do servidor para um link de outro site", async () => {
      const e = new ApiErro(422, "");
      e.message = "Link do SIGA inválido: cole o link que o órgão mandou";
      apiForm.mockRejectedValueOnce(e);
      tela(ENVIADO);
      fireEvent.change(await screen.findByLabelText("Link do SIGA"), { target: { value: "https://outro.exemplo.com.br/?n=AbCdEf1234" } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      expect(await screen.findByText("Link do SIGA inválido: cole o link que o órgão mandou")).toBeTruthy();
    });

    it.each([
      [2, "andamento", null], [6, "breve", "Atenção"], [11, "critico", "Crítico"],
    ] as const)("sem movimentação há %i dias úteis (#840): a linha “No SIGA” e o selo da leitura do servidor (%s)", async (dias, situacao, selo) => {
      // no setor ha' 30 dias uteis: o tempo no setor nao entra na linha nem no selo
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "COFIN", com_quem: "Fulano", dias_uteis: 30, dias_sem_movimentacao: dias,
        situacao_tempo: situacao, lido_em: "2026-10-28T15:00:00+00:00" } });
      expect(await screen.findByText(`No SIGA: COFIN · com Fulano · sem movimentação há ${dias} dias úteis`)).toBeTruthy();
      const linha = screen.getByText(/^No SIGA:/).parentElement!;
      expect(within(linha).queryByText("Atenção") !== null).toBe(selo === "Atenção");
      expect(within(linha).queryByText("Crítico") !== null).toBe(selo === "Crítico");
      expect(within(linha).getByRole("link", { name: "Abrir no SIGA" })).toBeTruthy();
    });

    it("zero dias sem movimentação, em andamento: “menos de 1 dia útil”, o texto do quadro do SIGA (#860)", async () => {
      // a ultima movimentacao caiu no fim de semana depois do ultimo dia util: o servidor manda zero
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "COFIN", com_quem: "Fulano", dias_uteis: 3, dias_sem_movimentacao: 0,
        situacao_tempo: "andamento", lido_em: "2026-10-28T15:00:00+00:00" } });
      expect(await screen.findByText("No SIGA: COFIN · com Fulano · sem movimentação há menos de 1 dia útil")).toBeTruthy();
      expect(screen.queryByText(/0 dias úteis/)).toBeNull();
    });

    it("andou hoje e sobrestado: a palavra no lugar dos dias, como no quadro do SIGA", async () => {
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "COFIN", dias_uteis: 0, dias_sem_movimentacao: 0,
        situacao_tempo: "feito", lido_em: "2026-10-28T15:00:00+00:00" } });
      expect(await screen.findByText("No SIGA: COFIN · andou hoje")).toBeTruthy();
      cleanup();
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "COFIN", dias_uteis: 30, dias_sem_movimentacao: 30,
        situacao_tempo: "sobrestado", lido_em: "2026-10-28T15:00:00+00:00" } });
      expect(await screen.findByText("No SIGA: COFIN · sobrestado")).toBeTruthy();
    });

    it("na caixa de entrada não há “com quem”, e um dia útil fica no singular", async () => {
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "GABIN", dias_uteis: 1, dias_sem_movimentacao: 1, situacao_tempo: "andamento",
        lido_em: "2026-10-28T15:00:00+00:00" } });
      expect(await screen.findByText("No SIGA: GABIN · sem movimentação há 1 dia útil")).toBeTruthy();
    });

    it("quem só consulta não vê o campo, mas vê a linha “No SIGA” e o link", async () => {
      tela({ ...ENVIADO, siga: { ...SIGA, setor: "COFIN", com_quem: "Fulano", dias_uteis: 6, dias_sem_movimentacao: 6,
        situacao_tempo: "breve", lido_em: "2026-10-28T15:00:00+00:00" } }, false);
      expect(await screen.findByText("No SIGA: COFIN · com Fulano · sem movimentação há 6 dias úteis")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Abrir no SIGA" })).toBeTruthy();
      expect(screen.queryByLabelText("Link do SIGA")).toBeNull();
    });

    it("sem link gravado, não mostra nada do SIGA", async () => {
      tela(ENVIADO);
      await screen.findByLabelText("Link do SIGA");
      expect(screen.queryByRole("link", { name: "Abrir no SIGA" })).toBeNull();
      expect(screen.queryByText(/^No SIGA:/)).toBeNull();
    });
  });

  // issue #27: carta editada pede confirmação; protocolo enviado não prende a tela
  it("carta editada pede confirmação ao sair; protocolo enviado não prende a tela", () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const tela = (situacao: string) => (
      <ProtocolosDaMedicao contratoId={1} medicaoId={5} dados={{ ...LISTA, protocolos: [{ ...PROT, situacao }] }}
        carregar={async () => {}} podeEditar aoMudar={() => {}} />);
    const { rerender } = render(tela("rascunho"));
    fireEvent.change(document.getElementById("carta-9")!, { target: { value: "Texto alterado  " } });
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/obras/1/medicoes/5");
    rerender(tela("enviado"));
    ir({ tela: "avisos" });
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/avisos");
    vi.restoreAllMocks();
  });
});

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import EnvioNotaTa from "./EnvioNotaTa";
import type { Envio } from "./NotasAEnviar";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// Issue #925: o passo 5 da medicao na identidade TA. Com documento faltando o envio fica travado e diz o que falta;
// a saida e' "Enviar sem ela, com justificativa", e a justificativa vai com a lista confirmada.
const ENVIO: Envio = {
  chave: "c1:m10", contrato_id: 1, obra: "Obra Própria", orgao: "SINFRA", familia: "sinfra", grupo: "SINFRA", a_pedido: false,
  medicao_ids: [10], descricao: "12ª medição", valor_centavos: 118465040, emitida_em: "2026-11-20", dias: 2, situacao: "pendente",
  aviso: "Falta a regularidade", protocolo_id: 7,
  notas: [{ numero: "2318", natureza: "execucao", municipio: "Cidade de Exemplo", valor_centavos: 118465040 }],
  itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "ok", sem_pdf: [] },
    { chave: "regularidade:alfa", rotulo: "Regularidade mensal", estado: "falta", acao: "anexar_regularidade", entidade_id: 1, competencia: "2026-11-01" }],
};
const FALTA = "Alfa: Regularidade mensal sem validade hoje";
const det = (extra: Record<string, unknown> = {}) => ({
  envio: ENVIO, situacao_protocolo: "rascunho",
  previa: { para: ["protocolo@exemplo.com.br"], copia: [], assunto: "NF 2318", corpo: "Prezados,", anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" }], links: [] },
  bloqueio: null, pendencias: [FALTA], exige_justificativa: false, extras: [], ...extra,
});
const JUST = "A regularidade chega amanhã; o fiscal pediu hoje";

function responder(d: unknown, extra: (caminho: string, opts?: RequestInit) => unknown = () => undefined) {
  api.mockImplementation((caminho: string, opts?: RequestInit) => {
    const r = extra(caminho, opts);
    if (r !== undefined) return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    if (caminho === "/api/notas/envio/7") return Promise.resolve(d);
    if (caminho.startsWith("/api/contratos/1/checklist-protocolo")) return Promise.resolve({ itens: [] });
    if (caminho === "/api/notas/envio/iniciar") return Promise.resolve({ protocolo_id: 7 });
    return Promise.resolve([]);
  });
}
const enviados = () => api.mock.calls.filter(c => c[0] === "/api/notas/envio/7/enviar");

function montar(props: Partial<React.ComponentProps<typeof EnvioNotaTa>> = {}) {
  const aoMudar = vi.fn(), recarregarEnvios = vi.fn(() => Promise.resolve()), aoIrNotas = vi.fn();
  render(
    <EnvioNotaTa envio={ENVIO} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
      aoMudar={aoMudar} pronta={null} aoSemAOutra={() => {}} aoIrNotas={aoIrNotas} {...props}>
      {(email, anexos) => <><div data-testid="email">{email}</div><div data-testid="anexos">{anexos}</div></>}
    </EnvioNotaTa>);
  return { aoMudar, recarregarEnvios, aoIrNotas };
}

describe("Envio da nota na identidade TA (#925)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("com documento faltando o envio fica travado e diz o que falta; sem justificativa nada sai", async () => {
    responder(det());
    montar();
    const travado = await screen.findByRole("button", { name: "Falta a regularidade de novembro" }) as HTMLButtonElement;
    expect(travado.disabled).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();          // o aviso "ATENÇÃO" da #213 nao existe mais aqui
    fireEvent.click(screen.getByRole("button", { name: "Enviar sem ela, com justificativa" }));
    expect(screen.getByText(FALTA)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    expect(screen.getByText(/Escreva a justificativa/)).toBeTruthy();
    expect(enviados()).toHaveLength(0);
  });

  it("com a justificativa, o envio leva o texto e a lista confirmada, e avisa a página com a hora", async () => {
    responder(det());
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalledWith(expect.stringMatching(/^Nota enviada às \d\d:\d\d\.$/)));
    const corpo = JSON.parse(enviados()[0][1].body);
    expect(corpo).toMatchObject({ justificativa: JUST, confirmadas: [FALTA], anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000 }] });
  });

  it("Cancelar fecha a justificativa e o envio volta a ficar travado", async () => {
    responder(det());
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByLabelText("Justificativa")).toBeNull();
    expect((screen.getByRole("button", { name: "Falta a regularidade de novembro" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sem nada faltando, o envio sai direto, sem justificativa nem confirmação", async () => {
    responder(det({ pendencias: [] }));
    const { aoMudar } = montar({ envio: { ...ENVIO, situacao: "pronto", itens: [ENVIO.itens[0]] } });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar o e-mail" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    const corpo = JSON.parse(enviados()[0][1].body);
    expect(corpo.confirmadas).toBeNull();
    expect(corpo).not.toHaveProperty("justificativa");
  });

  it("o que falta mudou no servidor: a lista nova toma o lugar e nada é dado como enviado", async () => {
    const NOVA = [FALTA, "Alfa: CND Federal sem validade hoje"];
    responder(det(), caminho => caminho === "/api/notas/envio/7/enviar" && enviados().length === 1
      ? new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: NOVA }) : undefined);
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    expect(await screen.findByText("Alfa: CND Federal sem validade hoje")).toBeTruthy();
    expect(screen.getByText("O que falta mudou: confira a lista e envie de novo.")).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(JSON.parse(enviados()[1][1].body).confirmadas).toEqual(NOVA);
  });

  it("certidão vencida trava o envio, sem a saída com justificativa", async () => {
    const vencida = { ...ENVIO, situacao: "bloqueado", itens: [{ chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "vencida" as const, entidade_id: 1 }] };
    responder(det({ bloqueio: "Certidão vencida", envio: vencida }));
    montar({ envio: vencida });
    expect(await screen.findByText(/Certidão vencida: emita a nova em/)).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Enviar o e-mail" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /com justificativa/ })).toBeNull();
  });

  it("a lista dos anexos fica ao lado, com a contagem e o Anexar na linha do que falta", async () => {
    responder(det());
    montar();
    const lado = within(screen.getByTestId("anexos"));
    expect(await lado.findByText("Regularidade mensal de novembro de 2026")).toBeTruthy();
    expect(lado.getByText("1 de 2")).toBeTruthy();
    expect(lado.getByLabelText("Anexar Regularidade mensal de novembro de 2026")).toBeTruthy();
    expect(lado.getByRole("button", { name: "Anexar documento ou link do OneDrive" })).toBeTruthy();
  });

  it("anexar a regularidade na linha manda o PDF e relê o envio", async () => {
    responder(det());
    apiForm.mockResolvedValue({});
    const { recarregarEnvios } = montar();
    const campo = await screen.findByLabelText("Anexar Regularidade mensal de novembro de 2026");
    fireEvent.change(campo, { target: { files: [new File(["%PDF"], "reg.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledWith("/api/documentos/regularidades", expect.any(FormData)));
    expect((apiForm.mock.calls[0][1] as FormData).get("entidade_id")).toBe("1");
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
  });

  it("o link do OneDrive entra pelo Anexar documento ou link, não por um formulário sempre aberto", async () => {
    responder(det());
    montar();
    await screen.findByRole("button", { name: "Anexar documento ou link do OneDrive" });
    expect(screen.queryByLabelText("Link do OneDrive")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Anexar documento ou link do OneDrive" }));
    fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: "Fotos" } });
    fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: "https://exemplo.sharepoint.com/f" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/protocolos/7/links", expect.objectContaining({ method: "POST" })));
  });

  it("a outra nota desta obra ainda não enviada aparece logo de saída e se junta ao e-mail", async () => {
    responder(det());
    const outra = { ...ENVIO, chave: "c1:m12", medicao_ids: [12], descricao: "11ª medição", valor_centavos: 51230000,
      notas: [{ numero: "2302", natureza: "execucao", valor_centavos: 51230000 }] };
    const { recarregarEnvios } = montar({ outras: [outra] });
    expect(await screen.findByText("Há 1 nota desta obra ainda não enviada:")).toBeTruthy();
    expect(screen.getByText("11ª medição · NF 2302 · R$ 512.300,00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Juntar 11ª medição neste e-mail" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/notas/envio/iniciar", expect.objectContaining({ method: "POST" })));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/notas/envio/iniciar")![1].body);
    expect(corpo).toEqual({ contrato_id: 1, medicao_ids: [10, 12] });
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
  });

  it("o envio sem protocolo começa sozinho para quem edita, uma vez só; quem só consulta não começa nada", async () => {
    responder(det());
    const semProtocolo = { ...ENVIO, protocolo_id: null };
    const { recarregarEnvios } = montar({ envio: semProtocolo });
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalledTimes(1));
    const aberturas = api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar");
    expect(aberturas).toHaveLength(1);
    // `manter`: o servidor devolve o envio que ja' existe, sem recompor o que outra aba juntou (segunda revisao)
    expect(JSON.parse(aberturas[0][1].body)).toEqual({ contrato_id: 1, medicao_ids: [10], manter: true });
    cleanup(); api.mockClear();
    montar({ envio: semProtocolo, podeEditar: false });
    await new Promise(r => setTimeout(r, 0));
    expect(api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar")).toHaveLength(0);
  });

  it("a abertura que falha diz o motivo e oferece tentar de novo", async () => {
    let vezes = 0;
    responder(det(), caminho => caminho === "/api/notas/envio/iniciar" && ++vezes === 1
      ? new ApiErro(422, "A medição não está com a nota emitida") : undefined);
    const { recarregarEnvios } = montar({ envio: { ...ENVIO, protocolo_id: null } });
    expect(await screen.findByText(/não está com a nota emitida/)).toBeTruthy();
    expect(screen.queryByText("Montando o e-mail…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    // le' os envios antes de tentar (o estado pode ter mudado) e, aberto, le' de novo
    await waitFor(() => expect(vezes).toBe(2));
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalledTimes(2));
  });

  it("a abertura que falhou não oferece tentar de novo quando o envio deixou de poder abrir", async () => {
    responder(det(), caminho => caminho === "/api/notas/envio/iniciar" ? new ApiErro(422, "Esperando o reajuste") : undefined);
    const props = { envio: { ...ENVIO, protocolo_id: null } };
    const recarregarEnvios = vi.fn(() => Promise.resolve());
    const filhos = (email: React.ReactNode) => <>{email}</>;
    const { rerender } = render(
      <EnvioNotaTa {...props} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{filhos}</EnvioNotaTa>);
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    rerender(
      <EnvioNotaTa envio={{ ...ENVIO, protocolo_id: null, situacao: "esperando" }} outras={[]} podeEditar versaoDocs={0}
        recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}} aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}}
        aoIrNotas={() => {}}>{filhos}</EnvioNotaTa>);
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("a lista do que falta que volta vazia fecha a justificativa e libera o envio", async () => {
    responder(det(), caminho => caminho === "/api/notas/envio/7/enviar" && enviados().length === 1
      ? new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: [] }) : undefined);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    expect(await screen.findByRole("button", { name: "Enviar o e-mail" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
    expect(screen.queryByLabelText("Justificativa")).toBeNull();
  });

  it("quem só consulta lê o e-mail montado, sem ações", async () => {
    responder(det());
    montar({ podeEditar: false });
    expect(await screen.findByText("protocolo@exemplo.com.br")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Enviar|Anexar|Juntar/ })).toBeNull();
  });
});

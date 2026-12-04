import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import EnvioNotaTa from "./EnvioNotaTa";
import type { Envio } from "./NotasAEnviar";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// O passo 5 da medicao no kit (prototipo aprovado em 03/12/2026): o e-mail montado no corpo e os anexos ao lado. Com
// documento faltando o envio trava e diz o que falta; a saida e' "Enviar sem ela, com justificativa". "Enviar a nota"
// abre antes a confirmacao, que e' quem envia. Certidao vencida trava o envio pelo sistema; o registro externo segue.
const ENVIO: Envio = {
  chave: "c1:m10", contrato_id: 1, obra: "Obra Própria", orgao: "SINFRA", familia: "sinfra", grupo: "SINFRA", a_pedido: false,
  medicao_ids: [10], descricao: "12ª medição", valor_centavos: 118465040, emitida_em: "2026-11-20", dias: 2, situacao: "pendente",
  aviso: "Falta a regularidade", protocolo_id: 7,
  notas: [{ numero: "2318", natureza: "execucao", municipio: "Cidade de Exemplo", valor_centavos: 118465040 }],
  itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "ok", sem_pdf: [] },
    { chave: "regularidade:alfa", rotulo: "Regularidade mensal", estado: "falta", acao: "anexar_regularidade", entidade_id: 1, competencia: "2026-11-01" }],
};
const PRONTO: Envio = { ...ENVIO, situacao: "pronto", itens: [ENVIO.itens[0]] };
const FALTA = "Alfa: Regularidade mensal sem validade hoje";
const det = (extra: Record<string, unknown> = {}) => ({
  envio: ENVIO, situacao_protocolo: "rascunho",
  previa: { para: ["protocolo@exemplo.com.br"], copia: ["fiscal@exemplo.com.br"], assunto: "Nota fiscal 2318", corpo: "Prezados,",
    anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" }], links: [] },
  bloqueio: null, pendencias: [FALTA], exige_justificativa: false, extras: [], ...extra,
});
const JUST = "A regularidade chega amanhã; o fiscal pediu hoje";
const EMPRESA = { entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "00000000000100", papel: "contratada", regularidade_exigida: true,
  regularidade: null, certidoes: [{ tipo_id: 1, chave: "cnd_federal", tipo: "CND Federal", link_emissao: "https://emissor.exemplo.com.br/cnd",
    exigida: true, situacao: "vencida", dias: -5, certidao: null }] };

function responder(d: unknown, extra: (caminho: string, opts?: RequestInit) => unknown = () => undefined, certidoes: unknown[] = []) {
  api.mockImplementation((caminho: string, opts?: RequestInit) => {
    const r = extra(caminho, opts);
    if (r !== undefined) return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    if (caminho === "/api/notas/envio/7") return Promise.resolve(d);
    if (caminho.startsWith("/api/contratos/1/checklist-protocolo")) return Promise.resolve({ itens: certidoes });
    if (caminho === "/api/notas/envio/iniciar") return Promise.resolve({ protocolo_id: 7 });
    if (caminho === "/api/documentos") return Promise.resolve({ empresas: [EMPRESA] });
    if (caminho === "/api/correio/remetente") return Promise.resolve({ remetente: "engenharia@exemplo.com.br" });
    return Promise.resolve([]);
  });
}
const enviados = () => api.mock.calls.filter(c => c[0] === "/api/notas/envio/7/enviar");
const confirmacao = () => screen.getByRole("dialog", { name: "Enviar a nota ao órgão?" });

type Props = Partial<React.ComponentProps<typeof EnvioNotaTa>>;
function montar(props: Props = {}) {
  const aoMudar = vi.fn(), recarregarEnvios = vi.fn(() => Promise.resolve()), aoIrNotas = vi.fn();
  const r = render(
    <EnvioNotaTa envios={[ENVIO]} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
      aoMudar={aoMudar} pronta={null} aoSemAOutra={() => {}} aoIrNotas={aoIrNotas} {...props}>
      {(email, anexos) => <><div data-testid="email">{email}</div><div data-testid="anexos">{anexos}</div></>}
    </EnvioNotaTa>);
  return { aoMudar, recarregarEnvios, aoIrNotas, ...r };
}

describe("Envio da nota no kit", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); vi.restoreAllMocks(); });

  it("com documento faltando o envio fica travado e diz o que falta; sem justificativa nada sai", async () => {
    responder(det());
    montar();
    const travado = await screen.findByRole("button", { name: "Falta a regularidade de novembro" }) as HTMLButtonElement;
    expect(travado.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Enviar sem ela, com justificativa" }));
    expect(screen.getByText("Itens ausentes neste envio:")).toBeTruthy();
    expect(screen.getByText(FALTA)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    expect(screen.getByText("Escreva a justificativa, com 10 caracteres ou mais.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(enviados()).toHaveLength(0);
  });

  it("com a justificativa, a confirmação diz para quem vai e quantos anexos; enviar leva o texto e a lista confirmada", async () => {
    responder(det());
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText(/^Justificativa/), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    const janela = within(confirmacao());
    expect(janela.getByText("protocolo@exemplo.com.br")).toBeTruthy();
    expect(janela.getByText("fiscal@exemplo.com.br")).toBeTruthy();
    expect(janela.getByText("1 arquivo")).toBeTruthy();
    expect(janela.getByText("Depois de enviado, o e-mail não pode ser cancelado.")).toBeTruthy();
    expect(enviados()).toHaveLength(0);
    fireEvent.click(janela.getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalledWith(expect.stringMatching(/^Nota enviada às \d\d:\d\d\.$/)));
    expect(JSON.parse(enviados()[0][1].body)).toMatchObject({ justificativa: JUST, confirmadas: [FALTA],
      anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000 }] });
  });

  it("Voltar para o e-mail sem justificativa fecha a justificativa e o envio volta a ficar travado", async () => {
    responder(det());
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar para o e-mail sem justificativa" }));
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
    expect((screen.getByRole("button", { name: "Falta a regularidade de novembro" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sem nada faltando: Enviar a nota pede a confirmação; Voltar para o e-mail não envia", async () => {
    responder(det({ pendencias: [] }));
    const { aoMudar } = montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Voltar para o e-mail" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(enviados()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    const corpo = JSON.parse(enviados()[0][1].body);
    expect(corpo.confirmadas).toBeNull();
    expect(corpo).not.toHaveProperty("justificativa");
    expect(corpo.para).toEqual(["protocolo@exemplo.com.br"]);
  });

  it("a recusa do servidor fica na janela de confirmação, sem dar a nota como enviada", async () => {
    responder(det({ pendencias: [] }), c => (c === "/api/notas/envio/7/enviar" ? new ApiErro(502, "O Outlook não respondeu") : undefined));
    const { aoMudar } = montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await within(confirmacao()).findByText(/O Outlook não respondeu/)).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("o que falta mudou no servidor: a lista nova toma o lugar e nada é dado como enviado", async () => {
    const NOVA = [FALTA, "Alfa: CND Federal sem validade hoje"];
    responder(det(), caminho => caminho === "/api/notas/envio/7/enviar" && enviados().length === 1
      ? new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: NOVA }) : undefined);
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText(/^Justificativa/), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await screen.findByText("Alfa: CND Federal sem validade hoje")).toBeTruthy();
    expect(screen.getByText("O que falta mudou: confira a lista e envie novamente.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(JSON.parse(enviados()[1][1].body).confirmadas).toEqual(NOVA);
  });

  it("a lista do que falta que volta vazia fecha a justificativa e libera o envio", async () => {
    responder(det(), caminho => caminho === "/api/notas/envio/7/enviar" && enviados().length === 1
      ? new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: [] }) : undefined);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar sem ela, com justificativa" }));
    fireEvent.change(screen.getByLabelText(/^Justificativa/), { target: { value: JUST } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar com justificativa" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await screen.findByRole("button", { name: "Enviar a nota" })).toBeTruthy();
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
  });

  it("certidão vencida trava o envio pelo sistema: diz qual venceu, Anexar abre a janela do anexo e o registro externo segue", async () => {
    const vencida: Envio = { ...ENVIO, situacao: "bloqueado", itens: [{ chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "vencida", entidade_id: 1 }] };
    responder(det({ bloqueio: "Certidão vencida", envio: vencida, pendencias: [] }), undefined,
      [{ entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "CND Federal", chave: "cnd_federal", situacao: "pendente", validade: "2026-11-20", dias: -5 }]);
    const escolha = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    montar({ envios: [vencida] });
    expect(await screen.findByText(/CND Federal venceu em 20\/11\/2026/)).toBeTruthy();
    expect((await screen.findByRole("button", { name: "Envio bloqueado: certidão vencida" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /com justificativa/ })).toBeNull();
    // Emitir: o site do emissor numa aba nova, com o CNPJ copiado no mesmo clique
    const emitir = await within(screen.getByTestId("anexos")).findByRole("link", { name: /^Emitir CND Federal de Construtora Alfa Ltda/ });
    expect(emitir.getAttribute("href")).toBe("https://emissor.exemplo.com.br/cnd");
    fireEvent.click(screen.getByRole("button", { name: "Anexar a certidão nova" }));
    expect(escolha).toHaveBeenCalled();
  });

  it("a lista dos anexos fica ao lado, com a contagem e o Anexar na linha do que falta", async () => {
    responder(det());
    montar();
    const lado = within(screen.getByTestId("anexos"));
    expect(await lado.findByText("Regularidade mensal de novembro de 2026")).toBeTruthy();
    expect(lado.getByText("Anexos do e-mail")).toBeTruthy();
    expect(lado.getByText("1 de 2")).toBeTruthy();
    expect(lado.getByText("não anexada")).toBeTruthy();
    expect(lado.getByLabelText("Anexar Regularidade mensal de novembro de 2026")).toBeTruthy();
    expect(lado.getByText("Anexar documento ou link do OneDrive")).toBeTruthy();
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

  it("o link do OneDrive entra pelo Anexar documento ou link do OneDrive", async () => {
    responder(det());
    montar();
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: "Fotos" } });
    fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: "https://exemplo.sharepoint.com/f" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/protocolos/7/links", expect.objectContaining({ method: "POST" })));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/7/links")![1].body)).toEqual({ nome: "Fotos", url: "https://exemplo.sharepoint.com/f" });
  });

  it("a outra nota desta obra ainda não enviada aparece logo de saída e se junta ao e-mail", async () => {
    responder(det());
    const outra = { ...ENVIO, chave: "c1:m12", medicao_ids: [12], descricao: "11ª medição", valor_centavos: 51230000,
      notas: [{ numero: "2302", natureza: "execucao", valor_centavos: 51230000 }] };
    const { recarregarEnvios } = montar({ outras: [outra] });
    expect(await screen.findByText(/Há 1 nota desta obra ainda não enviada:/)).toBeTruthy();
    expect(screen.getByText("11ª medição · Nota 2302 · R$ 512.300,00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Juntar 11ª medição neste e-mail" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/notas/envio/iniciar", expect.objectContaining({ method: "POST" })));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/notas/envio/iniciar")![1].body);
    expect(corpo).toEqual({ contrato_id: 1, medicao_ids: [10, 12] });
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
  });

  it("o envio sem protocolo começa sozinho para quem edita, uma vez só; quem só consulta não começa nada", async () => {
    responder(det());
    const semProtocolo = { ...ENVIO, protocolo_id: null };
    const { recarregarEnvios } = montar({ envios: [semProtocolo] });
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalledTimes(1));
    const aberturas = api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar");
    expect(aberturas).toHaveLength(1);
    expect(JSON.parse(aberturas[0][1].body)).toEqual({ contrato_id: 1, medicao_ids: [10], manter: true });
    cleanup(); api.mockClear();
    montar({ envios: [semProtocolo], podeEditar: false });
    await new Promise(r => setTimeout(r, 0));
    expect(api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar")).toHaveLength(0);
  });

  it("órgão que pede ofício: o nº do ofício antes do e-mail, sem começar sozinho", async () => {
    responder(det());
    const mtpar = { ...ENVIO, familia: "mtpar", orgao: "MT-PAR", protocolo_id: null };
    const { recarregarEnvios } = montar({ envios: [mtpar] });
    fireEvent.click(await screen.findByRole("button", { name: "Montar o e-mail" }));
    expect(screen.getByText("Informe o nº do ofício.")).toBeTruthy();
    expect(api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar")).toHaveLength(0);
    fireEvent.change(screen.getByRole("textbox", { name: /^Nº do ofício/ }), { target: { value: "362/2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/notas/envio/iniciar")![1].body))
      .toEqual({ contrato_id: 1, medicao_ids: [10], numero_oficio: "362/2026" });
  });

  it("com carta, Enviar só libera depois do assinado; a carta assinada volta pela área de soltar", async () => {
    responder(det({ pendencias: [], situacao_protocolo: "montado", carta: { oficio: "362/2026", paginas: ["Carta"] } }));
    apiForm.mockResolvedValue({ conferencia: { ok: true, avisos: [] } });
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    const enviar = await screen.findByRole("button", { name: "Enviar a nota" });
    expect(enviar.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Libera depois de anexar o assinado.")).toBeTruthy();
    fireEvent.click(enviar);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "Baixar para assinar" }).getAttribute("href")).toBe("/api/protocolos/7/pacote");
    expect(screen.getByText(/Arraste a carta assinada/)).toBeTruthy();
  });

  it("a abertura que falha diz o motivo e oferece tentar novamente", async () => {
    let vezes = 0;
    responder(det(), caminho => caminho === "/api/notas/envio/iniciar" && ++vezes === 1
      ? new ApiErro(422, "A medição não está com a nota emitida") : undefined);
    const { recarregarEnvios } = montar({ envios: [{ ...ENVIO, protocolo_id: null }] });
    expect(await screen.findByText(/não está com a nota emitida/)).toBeTruthy();
    expect(screen.queryByText("Montando o e-mail…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(vezes).toBe(2));
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalledTimes(2));
  });

  it("a abertura que falhou não oferece tentar novamente quando o envio passou a esperar a outra metade", async () => {
    responder(det(), caminho => caminho === "/api/notas/envio/iniciar" ? new ApiErro(422, "Esperando o reajuste") : undefined);
    const { rerender } = montar({ envios: [{ ...ENVIO, protocolo_id: null }] });
    expect(await screen.findByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    rerender(
      <EnvioNotaTa envios={[{ ...ENVIO, protocolo_id: null, situacao: "esperando", espera: { medicao_id: 11, titulo: "Reajuste", tipo: "reajuste", texto: "A nota do reajuste ainda não chegou." } }]}
        medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(screen.getByText("Aguardando as notas do reajuste.")).toBeTruthy();
  });

  it("nota divergente: a tabela espelho x nota e o motivo pedido desde a abertura", async () => {
    const diverge: Envio = { ...PRONTO, divergencias: [{ medicao_id: 10, nota_id: 5, numero: "2318", campo: "iss", espelho: 787521, nota: 767521, grau: "divergente" }] };
    responder(det({ pendencias: [], exige_justificativa: true }));
    montar({ envios: [diverge] });
    expect(await screen.findByText("Nota 2318 diverge do espelho")).toBeTruthy();
    expect(screen.getByText("ISS")).toBeTruthy();
    expect(await screen.findByLabelText(/^Motivo do envio com a nota divergente/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dois e-mails (medição e reajuste em ofícios separados): o seletor troca o e-mail aberto", async () => {
    responder(det({ pendencias: [] }));
    const reajuste: Envio = { ...PRONTO, chave: "c1:m11", medicao_ids: [11], descricao: "Reajuste da 12ª medição", protocolo_id: null, familia: "mtpar",
      notas: [{ numero: "2411", natureza: "reajuste", valor_centavos: 100 }], itens: [{ chave: "regularidade:alfa", rotulo: "Regularidade", estado: "falta" }] };
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }, reajuste] });
    const grupo = within(await screen.findByRole("group", { name: "E-mails desta medição" }));
    const medicao = grupo.getByRole("button", { name: /^Medição · Nota 2318/ });
    expect(medicao.getAttribute("aria-pressed")).toBe("true");
    expect(grupo.getByText("Falta 1")).toBeTruthy();
    fireEvent.click(grupo.getByRole("button", { name: /^Reajuste · Nota 2411/ }));
    expect(await screen.findByRole("button", { name: "Montar o e-mail" })).toBeTruthy();
  });

  it("Registrar envio externo abre a janela do registro", async () => {
    responder(det({ pendencias: [] }));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" })).toBeTruthy();
  });

  it("quem só consulta lê o e-mail montado e os anexos, sem ações", async () => {
    responder(det());
    montar({ podeEditar: false });
    expect(await screen.findByText("protocolo@exemplo.com.br")).toBeTruthy();
    expect(screen.getByText("Aguardando o registro do envio pela engenharia")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Enviar|Anexar|Juntar|Registrar/ })).toBeNull();
    expect(screen.queryByLabelText(/^Anexar/)).toBeNull();
    // o remetente só é lido por quem envia: o servidor responde 403 à diretoria
    expect(api.mock.calls.some(c => c[0] === "/api/correio/remetente")).toBe(false);
  });

  it("sem envio na lista, o passo diz por quê e não há anexos", () => {
    responder(det());
    montar({ envios: [] });
    expect(screen.getByText(/não aparece em Notas a enviar/)).toBeTruthy();
    expect(screen.getByTestId("anexos").textContent).toBe("");
  });
});

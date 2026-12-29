import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { PODE_SAIR } from "./AndamentoEnvio";
import { demorar, sairDaVista } from "./arquivosTeste";
import { motivoDoEnvio } from "./emailAoOrgao";
import EnvioNotaTa from "./EnvioNotaTa";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { MS_PERGUNTA } from "./pedidoConferido";
import { haRascunho } from "./rascunho";
import { hojeLocal } from "./tempo";
import type { Envio } from "./NotasAEnviar";
import { TEMPO_DE_VER } from "./tempoDeVer";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

// O passo 5 da medicao no kit (prototipo aprovado em 03/12/2026): o e-mail montado no corpo e os anexos ao lado.
// Issue #956: acima do e-mail, a escolha das certidoes; nenhum envio pede motivo pelo que falta nem pela certidao vencida.
// "Enviar a nota" abre a confirmacao, que lista o que vai, o que falta e o que vai vencido, e e' quem envia.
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
    anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, sha256: "a".repeat(64), origem: "nota" }], links: [] },
  bloqueio: null, pendencias: [FALTA], exige_justificativa: false, extras: [], ...extra,
});
const EMPRESA = { entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "00000000000100", papel: "contratada", regularidade_exigida: true,
  regularidade: null, certidoes: [{ tipo_id: 1, chave: "cnd_federal", tipo: "CND Federal", link_emissao: "https://emissor.exemplo.com.br/cnd",
    exigida: true, situacao: "vencida", dias: -5, certidao: null }] };

function responder(d: unknown, extra: (caminho: string, opts?: RequestInit) => unknown = () => undefined, certidoes: unknown[] = []) {
  api.mockImplementation((caminho: string, opts?: RequestInit) => {
    const r = extra(caminho, opts);
    if (r !== undefined) return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    if (caminho === "/api/notas/envio/7") return Promise.resolve(d);
    if (caminho.startsWith("/api/notas/envio-externo/pendencias?")) return Promise.resolve({ itens: [] });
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
    </EnvioNotaTa>, { wrapper: ProvedorMensagens });
  return { aoMudar, recarregarEnvios, aoIrNotas, ...r };
}

/** Recarregar a pagina agora faz o navegador perguntar? */
function recarregarPergunta() {
  const ev = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

describe("Envio da nota no kit", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); vi.restoreAllMocks(); });

  it("com documento faltando o Enviar segue: a confirmação lista o que vai e o que falta; enviar leva a lista, sem motivo", async () => {
    responder(det());
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
    const janela = within(confirmacao());
    expect(janela.getByText("protocolo@exemplo.com.br")).toBeTruthy();
    expect(janela.getByText("fiscal@exemplo.com.br")).toBeTruthy();
    expect(janela.getByText("1 arquivo")).toBeTruthy();
    expect(janela.getByText("NFS 2318.pdf")).toBeTruthy();
    expect(within(janela.getByRole("group", { name: "Falta" })).getByText(FALTA)).toBeTruthy();
    expect(janela.queryByRole("group", { name: "Vai vencida" })).toBeNull();
    expect(janela.getByText("Depois de enviado, o e-mail não pode ser cancelado.")).toBeTruthy();
    expect(enviados()).toHaveLength(0);
    fireEvent.click(janela.getByRole("button", { name: "Enviar a nota" }));
    // #1006: o fim do envio e' um marco que diz o que saiu, para quem e quando
    await waitFor(() => expect(aoMudar).toHaveBeenCalledWith(expect.objectContaining({
      titulo: "Nota enviada ao órgão.", marco: true, texto: expect.stringMatching(/^Para .+@.+, às \d\d:\d\d\.$/) })));
    const corpo = JSON.parse(enviados()[0][1].body);
    expect(corpo).toMatchObject({ confirmadas: [FALTA], anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, sha256: "a".repeat(64) }] });
    expect(corpo).not.toHaveProperty("justificativa");
  });

  it("a nota de empresa fora do contrato aparece em alerta antes de montar a carta, com o caminho para Notas, e na confirmação", async () => {
    const LINHA = "23ª Medição: a nota NFS 7788.pdf é de uma empresa que não é deste contrato e vai ao órgão.";
    const envio = { ...PRONTO, itens: [{ chave: "notas", rotulo: "Notas fiscais (2)", estado: "aviso", sem_pdf: [], sem_leitura: [] }],
      notas: [...PRONTO.notas, { numero: "7788", natureza: "execucao", arquivo: "NFS 7788.pdf", valor_centavos: null, de_fora: true }] } as typeof PRONTO;
    responder(det({ envio, pendencias: [LINHA], pendencias_itens: [{ codigo: "nota_de_fora", mensagem: LINHA }] }));
    const { aoIrNotas } = montar({ envios: [envio] });
    const aviso = (await screen.findByText("Nota de empresa fora do contrato:")).closest<HTMLElement>("[role=status]")!;
    expect(aviso.textContent).toContain("NFS 7788.pdf vai ao órgão. Se foi anexada por engano, use Tirar das notas.");
    fireEvent.click(within(aviso).getByRole("button", { name: "Ver em Notas" }));
    expect(aoIrNotas).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(within(within(confirmacao()).getByRole("group", { name: "Atenção" })).getByText(LINHA)).toBeTruthy();
  });

  it("o PDF de nota sem leitura leva ao passo Notas por Informar dados, não por Anexar", async () => {
    const envio = { ...ENVIO, itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "falta", sem_pdf: [],
      sem_leitura: [{ arquivo: "NFS nova.pdf", natureza: "execucao", medicao_id: 10 }] }] } as typeof ENVIO;
    responder(det({ envio }));
    const { aoIrNotas } = montar({ envios: [envio] });
    fireEvent.click(await screen.findByRole("button", { name: "Informar dados: NFS nova.pdf, no passo Notas" }));
    expect(aoIrNotas).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Anexar NFS nova/ })).toBeNull();
  });

  it("a escolha das certidões: marcadas as exigidas, emissão e validade de cada uma; desmarcar grava sem motivo e o envio leva a escolha", async () => {
    const OFERECIDAS = [
      { chave: "1:federal", entidade_id: 1, entidade: "Alfa", tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok",
        certidao_id: 11, emissao: "2026-09-01", validade: "2026-12-31", marcada: true },
      { chave: "1:fgts", entidade_id: 1, entidade: "Alfa", tipo: "fgts", rotulo: "CRF FGTS", exigida: true, situacao: "faltando",
        certidao_id: null, emissao: null, validade: null, marcada: false },
      { chave: "1:estadual", entidade_id: 1, entidade: "Alfa", tipo: "estadual", rotulo: "CND Estadual", exigida: false, situacao: "ok",
        certidao_id: 12, emissao: "2026-10-02", validade: "2027-01-30", marcada: false },
    ];
    let escolha = ["1:federal"];
    responder(det({ pendencias: [], envio: PRONTO }), (caminho, opts) => {
      if (caminho === "/api/notas/envio/7/certidoes") { escolha = JSON.parse(String(opts!.body)).certidoes; return { ok: true }; }
      if (caminho === "/api/notas/envio/7") {
        return det({ envio: PRONTO, certidoes: escolha, certidoes_oferecidas: OFERECIDAS.map(x => ({ ...x, marcada: escolha.includes(x.chave) })),
          pendencias: escolha.includes("1:federal") ? ["Alfa: CRF FGTS sem certidão"] : ["Alfa: CRF FGTS sem certidão", "Alfa: CND Federal fora do envio"] });
      }
      return undefined;
    });
    const { aoMudar } = montar({ envios: [PRONTO] });
    // issue #997: a escolha abre dentro do e-mail, junto dos anexos; fechada enquanto nada pede atenção
    const abrir = await within(await screen.findByRole("group", { name: "Anexos do e-mail" })).findByRole("button", { name: "Escolher as certidões" });
    expect(abrir.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(abrir);
    const grupo = within(screen.getByRole("group", { name: "Certidões do envio" }));
    const federal = grupo.getByRole("checkbox", { name: /CND Federal/ }) as HTMLInputElement;
    expect(federal.checked).toBe(true);
    expect(federal.closest("label")!.getAttribute("title")).toBe("Exigida · emissão 01/09/2026 · validade 31/12/2026");
    // a exigida sem certidão fica só no que falta, ao lado, com o Anexar: cada certidão aparece uma vez
    expect(grupo.queryByRole("checkbox", { name: /CRF FGTS/ })).toBeNull();
    const lado = within(screen.getByTestId("anexos"));
    expect(lado.getByText("CRF FGTS")).toBeTruthy();
    expect(lado.getByText("não cadastrada")).toBeTruthy();
    expect(lado.getByLabelText(/^Anexar CRF FGTS/)).toBeTruthy();
    expect(screen.getAllByText("CRF FGTS")).toHaveLength(1);
    expect((grupo.getByRole("checkbox", { name: /CND Estadual/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(federal);
    await waitFor(() => expect(escolha).toEqual([]));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: /CND Federal/ }) as HTMLInputElement).checked).toBe(false));
    // a desmarcada fica na escolha, desmarcada (a confirmação a lista no que falta), sem campo de motivo
    expect(within(screen.getByTestId("anexos")).queryByText("fora do envio")).toBeNull();
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
    expect(screen.queryByText(/Os anexos foram alterados/)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /CND Estadual/ }));
    await waitFor(() => expect(escolha).toEqual(["1:estadual"]));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: /CND Estadual/ }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    const janela = within(confirmacao());
    expect(within(janela.getByRole("group", { name: "Falta" })).getByText("Alfa: CND Federal fora do envio")).toBeTruthy();
    fireEvent.click(janela.getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(JSON.parse(enviados()[0][1].body)).toMatchObject({ certidoes: ["1:estadual"],
      confirmadas: ["Alfa: CRF FGTS sem certidão", "Alfa: CND Federal fora do envio"] });
  });

  // segunda revisao da PR #984
  const OFERECIDAS_2 = [
    { chave: "1:federal", entidade_id: 1, entidade: "Alfa", tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok",
      certidao_id: 11, emissao: "2026-09-01", validade: "2026-12-31", marcada: true },
    { chave: "1:estadual", entidade_id: 1, entidade: "Alfa", tipo: "estadual", rotulo: "CND Estadual", exigida: false, situacao: "ok",
      certidao_id: 12, emissao: "2026-10-02", validade: "2027-01-30", marcada: false },
  ];

  // cada gravacao da escolha fica na mao do teste; o servidor de mentira so' muda quando ela e' aceita
  function escolhaNoServidor(inicio: string[], extra: Record<string, unknown> = {}) {
    const servidor = { escolha: inicio, tamanhoDoZip: 1024, leitura: null as Promise<unknown> | null, posts: [] as { certidoes: string[]; aceitar: () => void; recusar: (e: unknown) => void }[] };
    responder(null, (caminho, opts) => {
      if (caminho === "/api/notas/envio/7/certidoes") {
        const { certidoes } = JSON.parse(String(opts!.body));
        return new Promise((ok, recusar) => servidor.posts.push({ certidoes, recusar, aceitar: () => { servidor.escolha = certidoes; ok({ ok: true }); } }));
      }
      if (caminho === "/api/notas/envio/7") {
        return servidor.leitura ?? det({ pendencias: [], envio: PRONTO, ...extra, certidoes: servidor.escolha, certidoes_oferecidas: OFERECIDAS_2.map(x => ({ ...x, marcada: servidor.escolha.includes(x.chave) })),
          previa: { ...det().previa, anexos: [...det().previa.anexos, { nome: "Certidoes.zip", tamanho: servidor.tamanhoDoZip, origem: "certidoes" }] } });
      }
      return undefined;
    });
    return servidor;
  }
  const caixa = (nome: RegExp) => screen.getByRole("checkbox", { name: nome }) as HTMLInputElement;
  const lidos = () => api.mock.calls.filter(c => c[0] === "/api/notas/envio/7").length;

  it("a caixa da certidão muda no clique; os cliques seguintes não se perdem: grava uma vez de cada vez, sempre a escolha inteira", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    const antes = lidos();
    caixa(/CND Federal/).focus();
    fireEvent.click(caixa(/CND Federal/));
    // antes da resposta, a caixa ja' mudou, sem perder o foco, e a contagem acompanha
    expect(caixa(/CND Federal/).checked).toBe(false);
    expect(document.activeElement).toBe(caixa(/CND Federal/));
    expect(screen.getByText("0 de 2 no envio")).toBeTruthy();
    // a gravacao que demora se anuncia na propria conta: um texto a mais quebrava a linha no celular e as caixas desciam
    expect(await screen.findByText("0 de 2 no envio · Salvando…")).toBeTruthy();
    const enviar = screen.getByRole("button", { name: "Enviar a nota" });
    expect([enviar.getAttribute("aria-busy"), enviar.getAttribute("aria-disabled")]).toEqual([null, "true"]);
    fireEvent.click(caixa(/CND Estadual/));
    fireEvent.click(caixa(/CND Federal/));
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([true, true]);
    expect(servidor.posts.map(p => p.certidoes)).toEqual([[]]);
    await act(async () => servidor.posts[0].aceitar());
    expect(servidor.posts.map(p => p.certidoes)).toEqual([[], ["1:estadual", "1:federal"]]);
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([true, true]);
    await act(async () => servidor.posts[1].aceitar());
    // o e-mail se monta de novo uma vez so', no fim
    expect(lidos()).toBe(antes + 1);
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([true, true]);
    await sairDaVista();
    expect(screen.queryByText(/Salvando…/)).toBeNull();
    expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("a gravação que passa pouco da espera não faz “Salvando…” piscar: uma vez na tela, dá para ler", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const servidor = escolhaNoServidor(["1:federal"]);
      montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
      fireEvent.click(caixa(/CND Federal/));
      await act(() => vi.advanceTimersByTimeAsync(320));
      expect(screen.getByText("0 de 2 no envio · Salvando…")).toBeTruthy();
      await act(async () => servidor.posts[0].aceitar());
      expect(screen.getByText("0 de 2 no envio · Salvando…")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(screen.getByText("0 de 2 no envio")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("com o mesmo texto do servidor, o e-mail não se monta de novo: a caixa clicada continua com o foco e a tela não pula", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    const email = screen.getByRole("article", { name: "E-mail ao órgão" }), federal = caixa(/CND Federal/);
    federal.focus();
    fireEvent.click(federal);
    servidor.tamanhoDoZip = 2048;                  // outra escolha, outro .zip
    await act(async () => servidor.posts[0].aceitar());
    expect(screen.getByText(/^ZIP · 2.KB/)).toBeTruthy();
    expect(screen.getByRole("article", { name: "E-mail ao órgão" })).toBe(email);
    expect(document.activeElement).toBe(federal);
  });

  it("com o e-mail editado, a escolha das certidões grava no clique e o que a pessoa escreveu fica", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "Nota fiscal 2318 (editado)" } });
    fireEvent.click(screen.getByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Federal/));
    expect(servidor.posts.map(p => p.certidoes)).toEqual([[]]);
    servidor.tamanhoDoZip = 2048;
    await act(async () => servidor.posts[0].aceitar());
    expect(screen.getByText(/^ZIP · 2.KB/)).toBeTruthy();
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Nota fiscal 2318 (editado)");
  });

  it("a escolha que não gravou: as caixas voltam ao que está salvo, com o motivo junto delas", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Estadual/));
    await act(async () => servidor.posts[0].aceitar());
    fireEvent.click(caixa(/CND Federal/));
    fireEvent.click(caixa(/CND Estadual/));
    await act(async () => servidor.posts[1].recusar(new ApiErro(0, "Sem conexão com o servidor.")));
    // volta ao ultimo gravado, e nao ao do comeco; o que estava na fila nao sai depois da recusa
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([true, true]);
    expect(servidor.posts).toHaveLength(2);
    const motivo = within(screen.getByRole("group", { name: "Certidões do envio" })).getByRole("alert");
    expect(motivo.textContent).toBe("As certidões não foram salvas. Sem conexão com o servidor.");
    expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(caixa(/CND Estadual/));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(servidor.posts[2].certidoes).toEqual(["1:federal"]);
  });

  it("o motivo da escolha que não gravou fica logo embaixo das caixas, e não depois da lista do que está fora ou vencendo", async () => {
    const servidor = escolhaNoServidor([]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Estadual/));
    await act(async () => servidor.posts[0].recusar(new ApiErro(500, "Falha ao gravar")));
    const motivo = within(screen.getByRole("group", { name: "Certidões do envio" })).getByRole("alert");
    expect(motivo.previousElementSibling).toBe(screen.getByRole("table", { name: "Certidões do envio por empresa" }).parentElement);
    expect(motivo.nextElementSibling!.textContent).toContain("CND Federal");
  });

  it("a escolha recusada depois de outra que gravou: a caixa volta junto com o motivo, sem esperar a releitura", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Estadual/));
    fireEvent.click(caixa(/CND Federal/));
    await act(async () => servidor.posts[0].aceitar());
    servidor.leitura = new Promise(() => {});
    await act(async () => servidor.posts[1].recusar(new ApiErro(500, "Falha ao gravar")));
    expect(screen.getByRole("alert").textContent).toContain("As certidões não foram salvas.");
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([true, true]);
  });

  it("a escolha que gravou e a resposta se perdeu: a releitura mostra que valeu, sem dizer que falhou", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Federal/));
    servidor.escolha = [];
    await act(async () => servidor.posts[0].recusar(new ApiErro(0, "Sem conexão com o servidor.")));
    expect(caixa(/CND Federal/).checked).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // a segunda caixa, que ja' aparecia marcada, voltava sozinha, sem ninguem dizer que nao foi salva
  it("a escolha que gravou sem resposta com outra esperando: a que esperava vai em seguida", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Federal/));
    fireEvent.click(caixa(/CND Estadual/));
    servidor.escolha = [];
    await act(async () => servidor.posts[0].recusar(new ApiErro(0, "Sem conexão com o servidor.")));
    expect(servidor.posts.map(p => p.certidoes)).toEqual([[], ["1:estadual"]]);
    expect(caixa(/CND Estadual/).checked).toBe(true);
    await act(async () => servidor.posts[1].aceitar());
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([false, true]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a escolha sem resposta que tinha gravado: com o servidor de volta, as caixas mostram o que ele tem", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
      const servidor = escolhaNoServidor(["1:federal"]);
      montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
      fireEvent.click(caixa(/CND Estadual/));
      servidor.leitura = Promise.reject(QUEDA);
      await act(async () => servidor.posts[0].recusar(QUEDA));
      expect(caixa(/CND Estadual/).checked).toBe(false);
      Object.assign(servidor, { leitura: null, escolha: ["1:estadual", "1:federal"] });
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      expect(caixa(/CND Estadual/).checked).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("a escolha sem resposta, com o servidor ainda fora: diz que não deu para confirmar, e não que não salvou", async () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Estadual/));
    servidor.leitura = Promise.reject(QUEDA);
    await act(async () => servidor.posts[0].recusar(QUEDA));
    // um aviso so', junto das caixas: a releitura que tambem caiu nao abre outro no alto
    expect(screen.getAllByRole("alert").map(x => x.textContent)).toEqual(["Não foi possível confirmar se as certidões foram salvas. Sem conexão com o servidor."]);
  });

  it("o clique dado enquanto a tela confere uma escolha sem resposta: a gravação seguinte leva as duas, sem dizer que falhou", async () => {
    const servidor = escolhaNoServidor(["1:federal"]);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    let ler: (d: unknown) => void = () => {};
    servidor.leitura = new Promise(r => { ler = r; });
    fireEvent.click(caixa(/CND Estadual/));
    await act(async () => servidor.posts[0].recusar(new ApiErro(0, "Sem conexão com o servidor.")));
    fireEvent.click(caixa(/CND Federal/));
    servidor.leitura = null;
    await act(async () => ler(det({ pendencias: [], envio: PRONTO, certidoes: ["1:federal"], certidoes_oferecidas: OFERECIDAS_2 })));
    expect(servidor.posts[1].certidoes).toEqual(["1:estadual"]);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => servidor.posts[1].aceitar());
    expect([caixa(/CND Federal/).checked, caixa(/CND Estadual/).checked]).toEqual([false, true]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a escolha gravada com a releitura que falhou: a caixa continua como foi salva", async () => {
    let falha = false;
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7/certidoes") { falha = true; return { ok: true }; }
      if (caminho !== "/api/notas/envio/7") return undefined;
      return falha ? new ApiErro(502, "Servidor reiniciando") : det({ pendencias: [], envio: PRONTO, certidoes: ["1:federal"], certidoes_oferecidas: OFERECIDAS_2 });
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(caixa(/CND Federal/));
    expect(await screen.findByText("Servidor reiniciando")).toBeTruthy();
    expect(caixa(/CND Federal/).checked).toBe(false);
  });

  it("a confirmação separa pelo código do servidor: falta, vencida, carta assinada e atenção, cada linha uma vez", async () => {
    const ITENS = [
      { codigo: "certidao", mensagem: FALTA },
      { codigo: "certidao_vencida", mensagem: "Alfa: CND Federal vencida em 20/11/2026" },
      { codigo: "conferencia", mensagem: "A carta assinada tem 2 páginas; a montada, 3" },
      { codigo: "oficio_repetido", mensagem: "Ofício 361/2026 já usado em outro envio" },
      { codigo: "frc_sem_carimbo", mensagem: "14ª Medição: a FRC não tem o carimbo do DocuSign e parece não assinada" },
      { codigo: "nota_reimpressa", mensagem: "14ª Medição: a NF 812 chegou mais de uma vez: confira se ela não foi cancelada" },
    ];
    responder(det({ pendencias: ITENS.map(x => x.mensagem), pendencias_itens: ITENS, vencidas: [] }));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    const janela = within(confirmacao());
    expect(within(janela.getByRole("group", { name: "Falta" })).getAllByRole("listitem").map(x => x.textContent)).toEqual([FALTA]);
    expect(within(janela.getByRole("group", { name: "Vai vencida" })).getByText(ITENS[1].mensagem)).toBeTruthy();
    expect(within(janela.getByRole("group", { name: "Carta assinada" })).getByText(ITENS[2].mensagem)).toBeTruthy();
    expect(within(janela.getByRole("group", { name: "Atenção" })).getByText(ITENS[3].mensagem)).toBeTruthy();
    expect(within(janela.getByRole("group", { name: "Atenção" })).getByText(ITENS[4].mensagem)).toBeTruthy();
    expect(within(janela.getByRole("group", { name: "Atenção" })).getByText(ITENS[5].mensagem)).toBeTruthy();
    for (const x of ITENS) expect(janela.getAllByText(x.mensagem)).toHaveLength(1);
  });

  it("certidão renovada depois da montagem: o alerta diz qual e pede montar de novo, sem travar o envio", async () => {
    responder(det({ pendencias: [], renovadas: ["Alfa: CND Federal"], remontar: true, remontar_liberado: true }));
    montar({ envios: [PRONTO] });
    expect(await screen.findByText(/Alfa: CND Federal\. Monte a carta de novo para levá-la\./)).toBeTruthy();
    expect(screen.queryByText(/Envio bloqueado/)).toBeNull();
  });

  it("carta com o A/C que o cadastro trocou: o aviso aparece no passo, com o botão de montar de novo", async () => {
    const AVISO = "Carta diz A/C: Fiscal A, e o cadastro agora diz A/C: Fiscal B: confira e monte a carta de novo";
    responder(det({ pendencias: [AVISO], pendencias_itens: [{ codigo: "carta_ac", mensagem: AVISO }], situacao_protocolo: "assinado",
      remontar: true, remontar_liberado: true, carta: { oficio: "362/2026", paginas: ["Carta"], data: null } }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    const aviso = await screen.findByText(AVISO);
    expect(aviso.closest("[role=status]")).toBeTruthy();
    expect((screen.getByLabelText(/Data da carta/) as HTMLInputElement).value).toBe(hojeLocal());
    fireEvent.click(screen.getByRole("button", { name: "Montar novamente" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/7/montar")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/7/montar")![1].body)).toEqual({ refazer_texto: true });
  });

  it("pacote antigo com a exigida anexada depois da montagem: aviso próprio e, na confirmação, a linha de que ela não vai", async () => {
    const LINHA = "Alfa: CND Municipal anexada depois da montagem: não vai no pacote";
    responder(det({ pendencias: [LINHA], pendencias_itens: [{ codigo: "certidao", mensagem: LINHA }], anexadas: ["Alfa: CND Municipal"],
      remontar: true, remontar_liberado: true }));
    montar({ envios: [PRONTO] });
    expect(await screen.findByText(/Alfa: CND Municipal\. Monte a carta de novo para levá-la\./)).toBeTruthy();
    expect(screen.getByText("Certidão anexada depois da montagem:")).toBeTruthy();
    expect(screen.queryByText("Certidão renovada depois da montagem:")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(within(within(confirmacao()).getByRole("group", { name: "Falta" })).getByText(LINHA)).toBeTruthy();
  });

  it("issue #1094: no consórcio, as certidões numa linha (só o problema), a grade certidão × empresa e um .zip só", async () => {
    const EMPRESAS = ["Consórcio", "Alfa", "Beta", "Gama"];
    const TIPOS = [["estadual", "CND Estadual"], ["federal", "CND Federal"], ["fgts", "CRF FGTS"], ["municipal", "CND Municipal"], ["trabalhista", "CNDT"]];
    const OFERECIDAS = EMPRESAS.flatMap((entidade, e) => TIPOS.map(([tipo, rotulo], t) => ({
      chave: `${e + 1}:${tipo}`, entidade_id: e + 1, entidade, tipo, rotulo, exigida: true,
      situacao: e === 0 && tipo === "fgts" ? "vencida" : "ok", certidao_id: 100 + e * 10 + t, emissao: "2026-11-01",
      validade: e === 0 && tipo === "fgts" ? "2026-12-08" : "2027-02-01", marcada: true })));
    let escolha = OFERECIDAS.map(x => x.chave).sort();
    responder(det({ pendencias: [], envio: PRONTO }), (caminho, opts) => {
      if (caminho === "/api/notas/envio/7/certidoes") { escolha = JSON.parse(String(opts!.body)).certidoes; return { ok: true }; }
      if (caminho === "/api/notas/envio/7") {
        return det({ pendencias: [], envio: PRONTO, certidoes: escolha, certidoes_oferecidas: OFERECIDAS.map(x => ({ ...x, marcada: escolha.includes(x.chave) })),
          previa: { para: ["protocolo@exemplo.com.br"], copia: [], assunto: "Nota fiscal 2318", corpo: "Prezados,",
            anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" },
              ...EMPRESAS.map(n => ({ nome: `Certidoes - ${n}.zip`, tamanho: 1024 * 1024, origem: "certidoes" }))] } });
      }
      return undefined;
    });
    montar({ envios: [PRONTO] });
    const anexos = within(await screen.findByRole("group", { name: "Anexos do e-mail" }));
    // os 4 .zip numa ficha só, com a contagem
    expect(anexos.getAllByRole("listitem").filter(li => li.classList.contains("k-anexo-arquivo"))).toHaveLength(2);
    expect(anexos.getByText("Certidões · 4 arquivos .zip")).toBeTruthy();
    expect(anexos.getByText(/^ZIP · 4[,.]?0? MB · 20 certidões$/)).toBeTruthy();
    // fechada: a contagem e só o problema, com o Emitir; nenhuma caixa à vista
    const grupo = within(anexos.getByRole("group", { name: "Certidões do envio" }));
    expect(grupo.getByText("20 de 20 no envio · 4 empresas")).toBeTruthy();
    expect(grupo.getByText("venceu em 08/12/2026")).toBeTruthy();
    expect(grupo.getByText("CRF FGTS · Consórcio")).toBeTruthy();
    expect(grupo.queryAllByRole("checkbox")).toHaveLength(0);
    // o corpo do e-mail vem antes dos anexos
    const corpo = screen.getByRole("textbox", { name: "Corpo do e-mail" });
    expect(corpo.compareDocumentPosition(screen.getByRole("group", { name: "Anexos do e-mail" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // aberta: a grade, uma linha por certidão e uma coluna por empresa
    fireEvent.click(grupo.getByRole("button", { name: "Escolher as certidões" }));
    const grade = within(grupo.getByRole("table", { name: "Certidões do envio por empresa" }));
    expect(grade.getAllByRole("columnheader").map(c => c.textContent)).toEqual(["Certidão", ...EMPRESAS]);
    expect(grade.getAllByRole("rowheader").map(c => c.textContent)).toEqual(TIPOS.map(t => t[1]));
    expect(grade.getAllByRole("checkbox")).toHaveLength(20);
    const vencida = grade.getByRole("checkbox", { name: "CRF FGTS de Consórcio: vencida" }) as HTMLInputElement;
    expect(vencida.checked).toBe(true);
    // desligar a célula tira a certidão do envio; a linha passa a dizer que a exigida ficou fora
    fireEvent.click(grade.getByRole("checkbox", { name: "CNDT de Beta: em dia" }));
    await waitFor(() => expect(escolha).not.toContain("3:trabalhista"));
    expect(await screen.findByText("exigida fora do envio")).toBeTruthy();
    expect(screen.getByText("19 de 20 no envio · 4 empresas")).toBeTruthy();
  });

  it("a certidão do pacote revogada depois da montagem: a linha diz revogada e a caixa fica desligada", async () => {
    responder(det({ pendencias: [], envio: PRONTO, certidoes: [], certidoes_oferecidas: [
      { chave: "1:federal", entidade_id: 1, entidade: "Alfa", tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "faltando",
        certidao_id: null, emissao: null, validade: null, marcada: false, revogada: true }] }));
    montar({ envios: [PRONTO] });
    // #1094: fechada, a linha das certidões já diz o problema; aberta, a célula da grade fica desligada
    const grupo = within(await screen.findByRole("group", { name: "Certidões do envio" }));
    expect(grupo.getByText("revogada: monte de novo")).toBeTruthy();
    fireEvent.click(grupo.getByRole("button", { name: "Escolher as certidões" }));
    const federal = grupo.getByRole("checkbox", { name: /CND Federal/ }) as HTMLInputElement;
    expect([federal.checked, federal.disabled]).toEqual([false, true]);
    fireEvent.click(federal);
    expect(api.mock.calls.some(c => c[0] === "/api/notas/envio/7/certidoes")).toBe(false);
  });

  it("a certidão do pacote revogada com outra no lugar: diz revogada, o envio fica bloqueado e a de hoje segue marcada", async () => {
    responder(det({ pendencias: [], envio: PRONTO, bloqueio: "As certidões escolhidas mudaram: monte o pacote de novo", remontar: true,
      remontar_liberado: true, renovadas: [], certidoes: ["1:federal"], certidoes_oferecidas: [
        { chave: "1:federal", entidade_id: 1, entidade: "Alfa", tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok",
          certidao_id: 54, emissao: "2026-09-01", validade: "2026-12-31", marcada: true, revogada: true }] }));
    montar({ envios: [PRONTO] });
    const grupo = within(await screen.findByRole("group", { name: "Certidões do envio" }));
    expect(grupo.getByText("revogada: monte de novo")).toBeTruthy();
    expect(screen.queryByText("Certidão renovada depois da montagem:")).toBeNull();
    const enviar = screen.queryByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement | null;
    expect(enviar === null || enviar.disabled).toBe(true);
    fireEvent.click(grupo.getByRole("button", { name: "Escolher as certidões" }));
    expect((grupo.getByRole("checkbox", { name: /CND Federal/ }) as HTMLInputElement).checked).toBe(true);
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

  it("issue #1018: durante o envio, a janela mostra o anexo que sobe e os bytes, lidos do servidor a cada segundo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let solta: (v: unknown) => void = () => {};
      responder(det({ pendencias: [] }), c => {
        if (c === "/api/notas/envio/7/enviar") return new Promise(r => { solta = r; });
        if (c === "/api/notas/envio/7/andamento") return { andamento: { fase: "anexos", anexo: 5, anexos: 7, nome: "assinados.zip",
          enviados: 10 * 1024 * 1024, total: 20 * 1024 * 1024, segundos: 30 }, enviado: false, envio_reservado_em: "2026-12-16 10:00:00" };
        return undefined;
      });
      const { aoMudar } = montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
      await vi.advanceTimersByTimeAsync(1100);
      const barra = await within(confirmacao()).findByRole("progressbar", { name: "Andamento do envio" });
      expect(barra.getAttribute("aria-valuenow")).toBe("50");
      expect(within(confirmacao()).getByText("Subindo anexo 5 de 7: assinados.zip")).toBeTruthy();
      expect(within(confirmacao()).getByText(/o envio continua no servidor/)).toBeTruthy();
      solta({ envio_id: 1 });
      await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    } finally { vi.useRealTimers(); }
  });

  it("issue #1018: aberto de novo com o e-mail saindo (recarregou no meio), mostra o andamento em vez de retido e relê ao acabar", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let vez = 0;
      responder(det({ pendencias: [] }), c => {
        if (c !== "/api/notas/envio/7/andamento") return undefined;
        vez += 1;
        return vez === 1
          ? { andamento: { fase: "anexos", anexo: 6, anexos: 7, nome: "assinados.zip", enviados: 1, total: 2, segundos: 40 }, enviado: false, envio_reservado_em: "x" }
          : { andamento: null, enviado: true, envio_reservado_em: null };
      });
      const andando = { ...PRONTO, envio_reservado_em: "2026-12-16 10:00:00",
        envio_andamento: { fase: "anexos" as const, anexo: 5, anexos: 7, nome: "assinados.zip", enviados: 1, total: 4, segundos: 30 } };
      const { aoMudar } = montar({ envios: [andando] });
      expect(await screen.findByText("Subindo anexo 5 de 7: assinados.zip")).toBeTruthy();
      expect(screen.queryByText(/Há um envio retido/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Enviar a nota" })).toBeNull();
      await vi.advanceTimersByTimeAsync(1100);
      expect(await screen.findByText("Subindo anexo 6 de 7: assinados.zip")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(1100);
      // saiu: a pagina inteira se le de novo, com a mesma confirmacao de quem ficou na tela
      await waitFor(() => expect(aoMudar).toHaveBeenCalledTimes(1));
      expect(aoMudar.mock.calls[0][0]).toMatchObject({ titulo: "Nota enviada ao órgão.", texto: expect.stringContaining("Nota 2318"), marco: true });
      expect(enviados()).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("aberto de novo com o e-mail saindo, e ele não saiu: o envio se lê de novo, sem dar a nota como enviada", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      responder(det({ pendencias: [] }), c => (c === "/api/notas/envio/7/andamento" ? { andamento: null, enviado: false, envio_reservado_em: null } : undefined));
      const { aoMudar, recarregarEnvios } = montar({ envios: [{ ...PRONTO, envio_reservado_em: "2026-12-16 10:00:00",
        envio_andamento: { fase: "anexos" as const, anexo: 1, anexos: 7, nome: "assinados.zip", enviados: 1, total: 4, segundos: 30 } }] });
      await screen.findByText("Subindo anexo 1 de 7: assinados.zip");
      await vi.advanceTimersByTimeAsync(1100);
      await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
      expect(aoMudar).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("a recusa do servidor fica na janela de confirmação, sem dar a nota como enviada, e a página se lê de novo", async () => {
    const trazidos: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
    responder(det({ pendencias: [] }), c => (c === "/api/notas/envio/7/enviar" ? new ApiErro(502, "O Outlook não respondeu") : undefined));
    const { aoMudar, recarregarEnvios } = montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await within(confirmacao()).findByText(/O Outlook não respondeu/)).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
    // o motivo nasce no fim do corpo da janela: vem para a vista (o jsdom não tem scrollIntoView)
    expect(trazidos.at(-1)?.textContent).toContain("O Outlook não respondeu");
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());       // o envio que ficou retido aparece no alto
  });

  // o corpo da janela rola: com muitos anexos, o andamento e o motivo nasciam abaixo do que se ve, e parecia que nada acontecia
  it("a janela traz à vista o andamento e, na recusa, o motivo", async () => {
    const aVista = vi.fn();
    Element.prototype.scrollIntoView = aVista;
    let recusar!: (e: unknown) => void;
    responder(det({ pendencias: [], envio: PRONTO }), c => (c === "/api/notas/envio/7/enviar" ? new Promise((_ok, erro) => { recusar = erro; }) : undefined));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    aVista.mockClear();
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    const trazidos = () => aVista.mock.instances.map(el => (el as unknown as Element).textContent);
    expect(trazidos()).toEqual([PODE_SAIR]);
    await act(async () => recusar(new ApiErro(502, "O Outlook não respondeu")));
    expect(trazidos()).toEqual([PODE_SAIR, "O Outlook não respondeu"]);
  });

  // ela diz "Pode sair desta página", e o X e o Esc nao faziam nada; insistindo no Esc, sumia com o motivo da recusa
  it("a janela se fecha no meio do envio: o andamento fica no passo, sem oferecer outro envio, e a recusa aparece junto do botão", async () => {
    let recusar!: (e: unknown) => void;
    responder(det({ pendencias: [], envio: PRONTO }), c => (c === "/api/notas/envio/7/enviar" ? new Promise((_ok, erro) => { recusar = erro; }) : undefined));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("E-mail ao órgão saindo")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Andamento do envio" })).toBeTruthy();
    const enviando = screen.getByRole("button", { name: "Enviando…" });
    expect(enviando.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(enviando);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => recusar(new ApiErro(502, "O Outlook não respondeu")));
    expect(screen.getByRole("alert").textContent).toBe("O Outlook não respondeu");
    expect(screen.getByRole("alert").parentElement!.contains(screen.getByRole("button", { name: "Enviar a nota" }))).toBe(true);
    expect(screen.queryByText("E-mail ao órgão saindo")).toBeNull();
    expect(enviados()).toHaveLength(1);
  });

  // o servidor nao para o envio porque a conexao caiu: a nota saia, a janela mandava conferir os Enviados e o passo sumia
  describe("a conexão que cai durante o envio", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const SAINDO = { andamento: { fase: "enviando", anexo: 1, anexos: 1, nome: null, enviados: 1, total: 1, segundos: 9 }, enviado: false, envio_reservado_em: "x" };
    const PARADO = { andamento: null, enviado: false, envio_reservado_em: null }, SAIU = { andamento: null, enviado: true, envio_reservado_em: null };
    /** O envio perde a resposta; `andamentos`: o que o servidor diz dele a cada leitura (o ultimo se repete). `fora`: nada mais responde. */
    async function enviarSemResposta(...andamentos: unknown[]) {
      let caiu = false;
      const servidor = { fora: false };
      responder(det({ pendencias: [], envio: PRONTO }), c => {
        if (c === "/api/notas/envio/7/enviar") { caiu = true; return QUEDA; }
        if (caiu && servidor.fora) return QUEDA;
        return c === "/api/notas/envio/7/andamento" ? (andamentos.length > 1 ? andamentos.shift() : andamentos[0]) : undefined;
      });
      const r = montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      return { ...r, servidor, enviar: () => act(async () => { fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" })); }) };
    }

    it("a nota saiu e só a resposta se perdeu: a confirmação de sempre, sem mandar conferir nada", async () => {
      const { aoMudar, enviar } = await enviarSemResposta(SAIU);
      await enviar();
      await waitFor(() => expect(aoMudar).toHaveBeenCalledTimes(1));
      expect(aoMudar.mock.calls[0][0]).toMatchObject({ titulo: "Nota enviada ao órgão.", marco: true,
        texto: "Para protocolo@exemplo.com.br." });                  // a hora daqui e' a de quem ficou sabendo, e nao a do e-mail
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("o e-mail ainda está saindo: a janela segue em “Enviando…” até o servidor acabar", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { aoMudar, enviar } = await enviarSemResposta(SAINDO, SAINDO, SAIU);
        await enviar();
        expect(within(confirmacao()).getByRole("button", { name: "Enviando…" })).toBeTruthy();
        await act(() => vi.advanceTimersByTimeAsync(3500));
        expect(aoMudar.mock.calls).toEqual([[expect.objectContaining({ titulo: "Nota enviada ao órgão." })]]);
      } finally { vi.useRealTimers(); }
    });

    it("o servidor diz que o e-mail não saiu: a janela diz isso, sem mandar olhar o Outlook", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { aoMudar, enviar } = await enviarSemResposta(PARADO);
        await enviar();
        expect(within(confirmacao()).getByRole("button", { name: "Enviando…" })).toBeTruthy();       // o pedido pode ainda estar chegando
        await act(() => vi.advanceTimersByTimeAsync(3000));
        expect(within(confirmacao()).getByRole("alert").textContent).toMatch(/o e-mail não saiu\. Tente novamente/);
        expect(aoMudar).not.toHaveBeenCalled();
        expect(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-busy")).toBeNull();
      } finally { vi.useRealTimers(); }
    });

    it("o servidor só volta depois que a janela desistiu de esperar: ela ainda descobre que saiu", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { aoMudar, enviar, servidor } = await enviarSemResposta(SAIU);
        servidor.fora = true;
        await enviar();
        await act(() => vi.advanceTimersByTimeAsync(8000));
        expect(within(confirmacao()).getByRole("alert").textContent).toBe(motivoDoEnvio(QUEDA));
        servidor.fora = false;
        await act(() => vi.advanceTimersByTimeAsync(2000));
        expect(aoMudar.mock.calls).toEqual([[expect.objectContaining({ titulo: "Nota enviada ao órgão." })]]);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(enviados()).toHaveLength(1);
      } finally { vi.useRealTimers(); }
    });

    // o aviso do envio retido e' o da pagina, fora deste passo: a pergunta daqui seguia, e repetia o fim por cima do dela
    it.each<[string, Envio[], unknown]>([
      ["liberado", [PRONTO], PARADO], ["concluído, com a nota já fora da lista", [], SAIU],
    ])("o envio retido %s pelo aviso da página: o passo não diz mais nada dele", async (_caso, depois, andamento) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const RETIDO = { andamento: null, enviado: false, envio_reservado_em: "2026-12-16 10:00:00" };
        let agora: unknown = RETIDO;
        responder(det({ pendencias: [], envio: PRONTO }), c => (c === "/api/notas/envio/7/enviar" ? QUEDA : c === "/api/notas/envio/7/andamento" ? agora : undefined));
        const aoMudar = vi.fn();
        const passo = (envios: Envio[]) => (
          <EnvioNotaTa envios={envios} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
            aoMudar={aoMudar} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
        const { rerender } = render(passo([PRONTO]), { wrapper: ProvedorMensagens });
        fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
        await act(async () => { fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" })); });
        await act(() => vi.advanceTimersByTimeAsync(3000));
        expect(within(confirmacao()).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
        rerender(passo([{ ...PRONTO, envio_reservado_em: "2026-12-16 10:00:00" }]));      // a página mostra o aviso do envio retido
        await act(() => vi.advanceTimersByTimeAsync(2000));
        agora = andamento;
        aoMudar.mockClear();
        rerender(passo(depois));
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(aoMudar.mock.calls.filter(c => c.length > 0)).toEqual([]);                 // nem "Nota enviada" de novo
        expect(screen.queryByText(/nada foi feito/)).toBeNull();
        expect(screen.queryByText(/o e-mail pode ter saído/)).toBeNull();                 // resolvido: a frase de antes também sai
      } finally { vi.useRealTimers(); }
    });

    // a tela dizia para conferir os Enviados e nunca mostrava o aviso que resolve o envio: só recarregando a página
    it("o servidor só volta depois, e o envio ficou retido: a lista se lê de novo sozinha", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { enviar, recarregarEnvios, servidor } = await enviarSemResposta({ andamento: null, enviado: false, envio_reservado_em: "2026-12-16 10:00:00" });
        servidor.fora = true;
        await enviar();
        await act(() => vi.advanceTimersByTimeAsync(6000));
        expect(within(confirmacao()).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
        expect(recarregarEnvios).not.toHaveBeenCalled();
        servidor.fora = false;
        await act(() => vi.advanceTimersByTimeAsync(20_000));
        expect(recarregarEnvios).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });

    it("sem resposta, e com o servidor de volta: a lista se lê de novo, e o aviso do envio retido aparece na página", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { enviar, recarregarEnvios } = await enviarSemResposta({ andamento: null, enviado: false, envio_reservado_em: "2026-12-16 10:00:00" });
        await enviar();
        expect(recarregarEnvios).not.toHaveBeenCalled();
        await act(() => vi.advanceTimersByTimeAsync(3000));
        expect(recarregarEnvios).toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });

    it("registrado por fora o envio que ficou sem resposta, ninguém manda enviar de novo", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { enviar, servidor, rerender } = await enviarSemResposta(PARADO);
        servidor.fora = true;
        await enviar();
        await act(() => vi.advanceTimersByTimeAsync(6000));
        fireEvent.click(within(confirmacao()).getByRole("button", { name: "Voltar para o e-mail" }));
        servidor.fora = false;
        apiForm.mockResolvedValue({});
        fireEvent.click(screen.getByRole("button", { name: "Registrar envio externo" }));
        const janela = within(screen.getByRole("dialog", { name: "Registrar envio externo" }));
        fireEvent.change(janela.getByLabelText(/^Como e para quem/), { target: { value: "Pelo Outlook, ao protocolo do órgão" } });
        await waitFor(() => expect((janela.getByRole("button", { name: "Registrar" }) as HTMLButtonElement).disabled).toBe(false));
        await act(async () => { fireEvent.click(janela.getByRole("button", { name: "Registrar" })); });
        expect(screen.getByText("Envio registrado.")).toBeTruthy();
        rerender(<p>A medição, já protocolada</p>);
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(screen.queryByText("Não foi possível enviar a nota")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
      } finally { vi.useRealTimers(); }
    });

    it("nem o andamento responde: um aviso só, na janela, sem outra falha atrás dela", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { aoMudar, enviar, servidor } = await enviarSemResposta();
        servidor.fora = true;
        await enviar();
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(screen.getAllByRole("alert").map(x => x.textContent)).toEqual([motivoDoEnvio(QUEDA)]);
        expect(aoMudar).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });
  });

  // a lista de Notas a enviar volta sem a medicao: a nota saiu (outra aba, a conexao caida), e a tela culpava o cadastro da obra
  it("o envio que some da lista com o passo aberto: a página se lê de novo, e só depois, se seguir aqui, a frase do cadastro", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    let leu!: () => void;
    const aoMudar = vi.fn(() => new Promise<void>(ok => { leu = ok; }));
    const passo = (envios: Envio[]) => (
      <EnvioNotaTa envios={envios} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
        aoMudar={aoMudar} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    const { rerender } = render(passo([PRONTO]));
    await screen.findByLabelText("Assunto");
    rerender(passo([]));
    expect(aoMudar.mock.calls).toEqual([[]]);
    expect(screen.queryByText(/não aparece em Notas a enviar/)).toBeNull();
    rerender(passo([]));                                 // a releitura traz a lista vazia de novo
    await act(async () => leu());
    expect(screen.getByText(/não aparece em Notas a enviar/)).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a queda no meio de uma ação: um aviso só, no lugar dela, e o “Tentar novamente” da leitura não o apaga", async () => {
    let fora = false, ocupado = false;
    responder(null, caminho => {
      if (caminho.endsWith("/remover")) { fora = true; return new ApiErro(0, "Sem conexão com o servidor."); }
      if (fora) return new ApiErro(0, "Sem conexão com o servidor.");
      return caminho === "/api/notas/envio/7" ? (ocupado ? new ApiErro(503, "Banco de dados ocupado") : COM_DOCUMENTO(true)) : undefined;
    });
    const recarregarEnvios = vi.fn(() => Promise.resolve());
    const passo = (v: number) => (
      <EnvioNotaTa envios={[PRONTO]} medicaoId={10} outras={[]} podeEditar versaoDocs={v} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    const { rerender } = render(passo(0));
    const remover = await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" });
    await act(async () => { fireEvent.click(remover); });
    const NAO_SABE = "Não foi possível confirmar se o anexo foi removido. Sem conexão com o servidor.";
    expect(screen.getAllByRole("alert").map(x => x.textContent)).toEqual([NAO_SABE]);
    expect(recarregarEnvios).not.toHaveBeenCalled();     // com o servidor fora, a lista traria a segunda falha
    fora = false; ocupado = true;
    await act(async () => rerender(passo(1)));
    ocupado = false;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
    expect(screen.getAllByRole("alert").map(x => x.textContent)).toEqual([NAO_SABE]);
  });

  it("o que falta mudou no servidor: a lista nova toma o lugar e nada é dado como enviado", async () => {
    const NOVA = [FALTA, "Alfa: CND Federal fora do envio"];
    responder(det(), caminho => {
      if (caminho === "/api/notas/envio/7/enviar" && enviados().length === 1) {
        return new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: NOVA });
      }
      if (caminho === "/api/notas/envio/7" && enviados().length > 0) return det({ pendencias: NOVA });
      return undefined;
    });
    const { aoMudar } = montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await screen.findByText("O que falta mudou: confira a lista e envie novamente.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(within(within(confirmacao()).getByRole("group", { name: "Falta" })).getByText("Alfa: CND Federal fora do envio")).toBeTruthy();
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(JSON.parse(enviados()[1][1].body).confirmadas).toEqual(NOVA);
  });

  it("a lista do que falta que volta vazia: o envio segue, sem aviso", async () => {
    responder(det(), caminho => caminho === "/api/notas/envio/7/enviar" && enviados().length === 1
      ? new ApiErro(422, "mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: [] }) : undefined);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Enviar a nota" })).toBeTruthy();
    expect(screen.queryByText(/O que falta mudou/)).toBeNull();
  });

  it("certidão vencida não trava (issue #956): o alerta diz qual venceu, Anexar abre a janela do anexo e a confirmação a lista em alerta", async () => {
    const VENC = "Alfa: CND Federal vencida em 20/11/2026";
    const comVencida: Envio = { ...ENVIO, situacao: "pendente", itens: [{ chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "vencida", entidade_id: 1 }] };
    responder(det({ envio: comVencida, pendencias: [VENC], vencidas: [VENC], certidoes: ["1:cnd_federal"],
      certidoes_oferecidas: [{ chave: "1:cnd_federal", entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "cnd_federal", rotulo: "CND Federal",
        exigida: true, situacao: "vencida", certidao_id: 11, emissao: "2026-05-20", validade: "2026-11-20", marcada: true }] }));
    const escolha = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { aoMudar } = montar({ envios: [comVencida] });
    expect(await screen.findByText(/CND Federal venceu em 20\/11\/2026/)).toBeTruthy();
    expect(screen.queryByText(/Envio bloqueado/)).toBeNull();
    expect(screen.getByRole("button", { name: "Registrar envio externo" })).toBeTruthy();
    // Emitir: o site do emissor numa aba nova, com o CNPJ copiado no mesmo clique
    // issue #997: na escolha das certidões, dentro do e-mail, que abre sozinha com a vencida
    const emitir = await within(screen.getByRole("group", { name: "Certidões do envio" })).findByRole("link", { name: /^Emitir CND Federal de Construtora Alfa Ltda/ });
    expect(emitir.getAttribute("href")).toBe("https://emissor.exemplo.com.br/cnd");
    fireEvent.click(screen.getByRole("button", { name: "Anexar a certidão nova" }));
    expect(escolha).toHaveBeenCalled();
    escolha.mockRestore();
    const enviar = screen.getByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(false);
    fireEvent.click(enviar);
    const janela = within(confirmacao());
    expect(within(janela.getByRole("group", { name: "Vai vencida" })).getByText(VENC)).toBeTruthy();
    expect(janela.queryByRole("group", { name: "Falta" })).toBeNull();
    fireEvent.click(janela.getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    const corpo = JSON.parse(enviados()[0][1].body);
    expect(corpo).toMatchObject({ confirmadas: [VENC], certidoes: ["1:cnd_federal"] });
    expect(corpo).not.toHaveProperty("justificativa");
  });

  it("a certidão que ficou por salvar na janela do anexo volta por Reabrir a fila, o botão que existe neste passo", async () => {
    const comVencida: Envio = { ...ENVIO, itens: [{ chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "vencida", entidade_id: 1 }] };
    responder(det({ envio: comVencida, pendencias: [], vencidas: [], certidoes: ["1:cnd_federal"],
      certidoes_oferecidas: [{ chave: "1:cnd_federal", entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "cnd_federal", rotulo: "CND Federal",
        exigida: true, situacao: "vencida", certidao_id: 11, emissao: "2026-05-20", validade: "2026-11-20", marcada: true }] }));
    apiForm.mockResolvedValue({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." });
    montar({ envios: [comVencida] });
    fireEvent.change(await screen.findByLabelText("Escolher PDFs para anexar"), { target: { files: [new File(["%PDF"], "foto.pdf", { type: "application/pdf" })] } });
    const janela = () => within(screen.getByRole("dialog", { name: "Anexar PDF" }));
    await janela().findByText("Digite os dados");
    fireEvent.click(janela().getAllByRole("button", { name: "Fechar" })[0]);
    expect(screen.getByText("Ficou 1 arquivo não salvo.")).toBeTruthy();
    expect(screen.queryByText(/O botão Anexar PDF/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reabrir a fila" }));
    expect(janela().getByRole("article", { name: "foto.pdf" })).toBeTruthy();
    expect(screen.queryByText("Ficou 1 arquivo não salvo.")).toBeNull();
  });

  it("issue #1031: a FRC sem a assinada mostra o mesmo selo \"não anexada\" da regularidade", async () => {
    const semAssinada: Envio = { ...ENVIO, itens: [ENVIO.itens[0],
      { chave: "frc:10", rotulo: "FRC assinada · 12ª Medição", estado: "falta", acao: "anexar_frc", medicao_id: 10 }] };
    responder(det({ envio: semAssinada }));
    montar({ envios: [semAssinada] });
    const lado = within(screen.getByTestId("anexos"));
    const linha = (await lado.findByText("FRC assinada · 12ª Medição")).closest("li") ?? lado.getByText("FRC assinada · 12ª Medição").parentElement!;
    expect(within(linha as HTMLElement).getByText("não anexada")).toBeTruthy();
    expect(lado.queryByText("falta a assinada")).toBeNull();
  });

  it("issue #997: os anexos que vão ficam dentro do e-mail; ao lado, só o que falta, com o Anexar", async () => {
    responder(det());
    montar();
    const lado = within(screen.getByTestId("anexos"));
    expect(await lado.findByText("Regularidade mensal de novembro de 2026")).toBeTruthy();
    expect(lado.getByText("Falta no e-mail")).toBeTruthy();
    expect(lado.getByText("não anexada")).toBeTruthy();
    expect(lado.getByLabelText("Anexar Regularidade mensal de novembro de 2026")).toBeTruthy();
    // a nota que vai não se repete ao lado: está no e-mail, numa ficha
    expect(lado.queryByText("NFS 2318.pdf")).toBeNull();
    expect(lado.queryByText("Nota 2318")).toBeNull();
    const anexos = within(await screen.findByRole("group", { name: "Anexos do e-mail" }));
    expect(anexos.getByText("NFS 2318.pdf").closest("[title]")?.getAttribute("title")).toBe("NFS 2318.pdf");
    expect(anexos.getByText("Anexar documento ou link do OneDrive")).toBeTruthy();
  });

  it("issue #997: uma ficha por arquivo da prévia, o .zip com a contagem e a escolha; o link é link; o remover age no clique, com o texto editado ou não", async () => {
    const NOME_LONGO = "Relatório fotográfico da execução dos serviços de terraplenagem e pavimentação do trecho norte.pdf";
    const OFERECIDAS = [
      { chave: "1:federal", entidade_id: 1, entidade: "Alfa", tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok",
        certidao_id: 11, emissao: "2026-09-01", validade: "2026-12-31", marcada: true },
      { chave: "1:fgts", entidade_id: 1, entidade: "Alfa", tipo: "fgts", rotulo: "CRF FGTS", exigida: true, situacao: "ok",
        certidao_id: 12, emissao: "2026-11-20", validade: "2026-12-19", marcada: true },
    ];
    responder(det({ pendencias: [], envio: PRONTO, certidoes: ["1:federal", "1:fgts"], certidoes_oferecidas: OFERECIDAS,
      extras: [{ id: 3, nome: NOME_LONGO, tamanho: 3000 }],
      previa: { para: ["protocolo@exemplo.com.br"], copia: [], assunto: "Nota fiscal 2318", corpo: "Prezados,",
        anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" }, { nome: "Certidoes - Alfa - 2026-12-09.zip", tamanho: 4096, origem: "certidoes" },
          { nome: "Regularidade mensal - Alfa - 11-2026.pdf", tamanho: 2048, origem: "regularidade" }, { nome: NOME_LONGO, tamanho: 3000, origem: "anexo" }],
        links: [{ id: 4, nome: "Fotos da obra", url: "https://exemplo.sharepoint.com/f" }] } }));
    montar({ envios: [PRONTO] });
    const anexos = within(await screen.findByRole("group", { name: "Anexos do e-mail" }));
    expect(anexos.getAllByRole("listitem")).toHaveLength(5);
    expect(anexos.getByText(/^ZIP · .* · 2 certidões$/)).toBeTruthy();
    expect(anexos.getByText(NOME_LONGO).closest("[title]")?.getAttribute("title")).toBe(NOME_LONGO);
    expect(anexos.getByRole("link", { name: "Fotos da obra" }).getAttribute("href")).toBe("https://exemplo.sharepoint.com/f");
    // nada falta: o cartão ao lado sai (a página mostra o Resumo)
    expect(screen.getByTestId("anexos").textContent).toBe("");
    // a escolha pela ficha do .zip; cada certidão uma vez só na tela
    fireEvent.click(anexos.getByRole("button", { name: "Escolher as certidões" }));
    expect(within(screen.getByRole("group", { name: "Certidões do envio" })).getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getAllByText("CND Federal")).toHaveLength(1);
    // só o complementar e o link se tiram, e o que se escreveu fica
    expect(anexos.queryByRole("button", { name: "Remover NFS 2318.pdf do e-mail" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: "Nota fiscal 2318 (editado)" } });
    fireEvent.click(anexos.getByRole("button", { name: `Remover ${NOME_LONGO} do e-mail` }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/protocolos/7/pecas/3/remover", expect.objectContaining({ method: "POST" })));
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Nota fiscal 2318 (editado)");
  });

  it("issue #997: sem o texto editado, o X do link tira do e-mail na hora", async () => {
    responder(det({ pendencias: [], envio: PRONTO,
      previa: { ...det().previa, links: [{ id: 4, nome: "Fotos da obra", url: "https://exemplo.sharepoint.com/f" }] } }));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover Fotos da obra do e-mail" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/protocolos/7/links/4/remover", expect.objectContaining({ method: "POST" })));
    // o servidor ainda nao desfaz a remocao do link: a mensagem confirma, sem prometer
    expect((await screen.findByText("Link removido.")).closest("[role=status]")!.textContent).toContain("Fotos da obra");
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  it("o link apagado do texto: a janela diz que ele ainda vai, e o envio leva os links que a tela mostrou", async () => {
    const links = [{ id: 4, nome: "Fotos da obra", url: "https://exemplo.sharepoint.com/f?a=1&b=2" }, { id: 5, nome: "Diário", url: "https://exemplo.sharepoint.com/d" }];
    responder(det({ pendencias: [], envio: PRONTO, previa: { ...det().previa, corpo: `Fotos: ${links[0].url}\nDiário: ${links[1].url}`, links } }));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    expect(within(confirmacao()).queryByText(/apagado do texto/)).toBeNull();
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Voltar para o e-mail" }));
    const corpo = screen.getByRole("textbox", { name: "Corpo do e-mail" });
    corpo.innerHTML = "<div>Fotos: https://exemplo.sharepoint.com/f?a=1&amp;b=2</div>";
    fireEvent.input(corpo);
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(within(confirmacao()).getByText("Link apagado do texto, mas vai no e-mail").closest(".k-aviso")!.textContent)
      .toContain("Diário. Para não mandar, volte e remova dos anexos.");
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(enviados()).toHaveLength(1));
    expect(JSON.parse(enviados()[0][1].body).links).toEqual([4, 5]);
  });

  // #1046: remover age no clique e tem o Desfazer de 15 s, que o servidor ja' aceita para o documento
  const COM_DOCUMENTO = (dentro: boolean) => det({ pendencias: [], envio: PRONTO, extras: dentro ? [{ id: 3, nome: "fotos.pdf", tamanho: 3000 }] : [],
    previa: { ...det().previa, anexos: [...det().previa.anexos, ...(dentro ? [{ nome: "fotos.pdf", tamanho: 3000, origem: "anexo" }] : [])] } });

  it("remover o documento: “Removendo…” na ficha dele, e a mensagem com o Desfazer, que o traz de volta", async () => {
    let dentro = true, responde: (v: unknown) => void = () => {};
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return COM_DOCUMENTO(dentro);
      return caminho.startsWith("/api/protocolos/7/pecas/3/") ? new Promise(r => { responde = r; }) : undefined;
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    const ficha = screen.getByText("fotos.pdf").closest("li")!;
    expect(ficha.textContent).toContain("Removendo…");
    // so' ela muda; o Enviar espera parado
    expect(screen.getByText("NFS 2318.pdf").closest("li")!.textContent).not.toContain("Removendo…");
    expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-busy")).toBeNull();
    dentro = false;
    await act(async () => responde({}));
    const mensagem = screen.getByText("Anexo removido.").closest("[role=status]") as HTMLElement;
    expect(mensagem.textContent).toContain("fotos.pdf");
    expect(screen.queryByRole("button", { name: "Remover fotos.pdf do e-mail" })).toBeNull();
    fireEvent.click(within(mensagem).getByRole("button", { name: "Desfazer" }));
    // a resposta do Desfazer vem no mesmo canto, desde o clique
    expect(screen.getByText("Trazendo de volta…")).toBeTruthy();
    expect(api).toHaveBeenLastCalledWith("/api/protocolos/7/pecas/3/desfazer-remocao", expect.objectContaining({ method: "POST" }));
    dentro = true;
    await act(async () => responde({}));
    expect(screen.getByText("Anexo de volta.")).toBeTruthy();
    expect(screen.queryByText("Trazendo de volta…")).toBeNull();
    expect(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })).toBeTruthy();
  });

  // o servidor fazia, a resposta se perdia, e a tela dizia "Sem conexão com o servidor." com o e-mail de antes
  describe("a resposta que se perde numa ação do e-mail", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const LINK = { id: 4, nome: "Fotos", url: "https://exemplo.sharepoint.com/f" };
    const MTPAR = { ...PRONTO, familia: "mtpar", orgao: "MT-PAR" };
    const daCarta = (situacao_protocolo: string, carta: Record<string, unknown> = {}) =>
      det({ pendencias: [], envio: MTPAR, situacao_protocolo, carta: { oficio: "CT/362/EX/2026", paginas: [], data: situacao_protocolo === "rascunho" ? null : hojeLocal(), ...carta } });
    const lista = (medicao_ids: number[]) => ({ "/api/notas/a-enviar": { envios: [{ ...ENVIO, medicao_ids, protocolo_id: 9 }] }, "/api/protocolos/9": { numero_oficio: "CT-362-EX-2026" } });
    const pdf = new File(["%PDF"], "arquivo.pdf", { type: "application/pdf" }), sha256 = "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027";
    const escolher = async (rotulo: string | RegExp) => { fireEvent.change(await screen.findByLabelText(rotulo), { target: { files: [pdf] } }); };
    const clicar = async (nome: string) => { fireEvent.click(await screen.findByRole("button", { name: nome })); };

    type Caso = { rota: string; props?: Props; clicar: () => Promise<void>; antes: object; depois: object; rotas?: Record<string, unknown>; motivo: RegExp; feito?: string };
    const CASOS: [string, Caso][] = [
      ["Remover o documento", { rota: "/api/protocolos/7/pecas/3/remover", clicar: () => clicar("Remover fotos.pdf do e-mail"), antes: COM_DOCUMENTO(true), depois: COM_DOCUMENTO(false),
        motivo: /se o anexo foi removido/, feito: "Anexo removido." }],
      ["Remover o link", { rota: "/api/protocolos/7/links/4/remover", clicar: () => clicar("Remover Fotos do e-mail"), antes: det({ previa: { ...det().previa, links: [LINK] } }), depois: det(),
        motivo: /se o link foi removido/, feito: "Link removido." }],
      ["Montar a carta", { rota: "/api/protocolos/7/montar", props: { envios: [MTPAR] }, clicar: () => clicar("Montar a carta"), antes: daCarta("rascunho"), depois: daCarta("montado"),
        motivo: /se a carta foi montada/, feito: "Carta montada." }],
      ["Montar a carta na virada do ano", { rota: "/api/protocolos/7/montar", props: { envios: [MTPAR] }, clicar: () => clicar("Montar a carta"), antes: daCarta("rascunho"), depois: daCarta("montado", { oficio: "CT/362/EX/2027" }),
        motivo: /se a carta foi montada/, feito: "Nº CT/362/EX/2027, com o ano da data da carta." }],
      ["Tentar novamente a conferência", { rota: "/api/protocolos/7/conferir", props: { envios: [MTPAR] }, clicar: () => clicar("Tentar novamente a conferência da carta assinada"),
        antes: daCarta("assinado", { conferencia: { situacao: "nao_terminou", motivo: "O servidor reiniciou" } }), depois: daCarta("assinado", { conferencia: { situacao: "terminou", ok: true, avisos: [] } }),
        motivo: /se a conferência da carta recomeçou/ }],
      ["Juntar a outra nota", { rota: "/api/notas/envio/iniciar", props: { outras: [OUTRA] }, clicar: () => clicar("Juntar 11ª medição neste e-mail"), antes: det(), depois: det(), rotas: lista([12, 10]),
        motivo: /se a nota entrou no e-mail/, feito: "Nota juntada ao e-mail." }],
      ["Montar o e-mail com o nº do ofício", { rota: "/api/notas/envio/iniciar", props: { envios: [{ ...MTPAR, protocolo_id: null }] }, antes: det(), depois: det(), rotas: lista([10]),
        clicar: async () => { fireEvent.change(await screen.findByRole("textbox", { name: /Nº do ofício/ }), { target: { value: "362" } }); fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" })); },
        motivo: /se o e-mail foi montado/ }],
      ["Anexar a carta assinada", { rota: "/api/protocolos/7/assinado", props: { envios: [MTPAR] }, clicar: async () => { await screen.findByText("Baixar para assinar"); fireEvent.drop(document.querySelector(".k-soltar")!, { dataTransfer: { files: [pdf] } }); },
        antes: daCarta("montado"), depois: daCarta("assinado"), rotas: { "/api/protocolos/7": { assinado_sha256: sha256 } }, motivo: /Confira se ele entrou/, feito: "Carta assinada anexada." }],
      ["Anexar a regularidade", { rota: "/api/documentos/regularidades", clicar: () => escolher(/^Anexar Regularidade/), antes: det(), depois: det(),
        rotas: { "/api/documentos": { empresas: [{ ...EMPRESA, regularidade: { situacao: "ok", regularidade: { sha256 } } }] } }, motivo: /Confira se ele entrou/, feito: "Regularidade anexada." }],
      ["Anexar o documento", { rota: "/api/protocolos/7/pecas", clicar: async () => { fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive")); fireEvent.change(document.querySelector('.medicao-recolhe input[type="file"]')!, { target: { files: [pdf] } }); },
        antes: det({ extras: [{ id: 3, nome: "arquivo.pdf", tamanho: 4 }] }), depois: det({ extras: [{ id: 3, nome: "arquivo.pdf", tamanho: 4 }, { id: 8, nome: "arquivo.pdf", tamanho: 4 }] }),
        motivo: /Confira se ele entrou/, feito: "Documento anexado." }],
    ];

    it.each(CASOS)("%s: sem servidor, a tela diz que não sabe; com ele de volta, termina como sempre, sem fazer de novo", async (_nome, { rota, props, clicar: agir, antes, depois, rotas = {}, motivo, feito }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const servidor = { fora: false, gravou: false, pedidos: 0 };
        const gravar = () => { servidor.pedidos += 1; servidor.gravou = servidor.fora = true; return QUEDA; };
        responder(null, (caminho, opts) => {
          if (servidor.fora) return QUEDA;
          if (caminho === rota && opts?.method === "POST") return gravar();
          if (caminho === "/api/notas/envio/7") return servidor.gravou ? depois : antes;
          return servidor.gravou ? rotas[caminho] : undefined;
        });
        apiForm.mockImplementation(async (_rota: string, _fd: FormData, aoProgresso: (p: object) => void) => { aoProgresso({ enviados: 4, total: 4 }); throw gravar(); });
        const { recarregarEnvios } = montar(props);
        await agir();
        const alerta = () => screen.queryAllByRole("alert").filter(x => motivo.test(x.textContent!));
        await waitFor(() => expect(alerta()).toHaveLength(1));
        await act(async () => { await vi.advanceTimersByTimeAsync(2 * MS_PERGUNTA); });
        expect(alerta()).toHaveLength(1);
        servidor.fora = false;
        recarregarEnvios.mockClear();
        await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
        await waitFor(() => expect(alerta()).toEqual([]));       // a conta do sha256 nao e' do relogio de mentira
        if (feito) expect(screen.getByText(feito)).toBeTruthy(); else if (rota.endsWith("/iniciar")) expect(recarregarEnvios).toHaveBeenCalledTimes(1);
        expect(servidor.pedidos).toBe(1);
      } finally { vi.useRealTimers(); }
    });

    it("a FRC, que o servidor reconhece: perguntar por ela é mandá-la de novo", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const comFrc: Envio = { ...ENVIO, itens: [...ENVIO.itens, { chave: "frc:10", rotulo: "FRC assinada", estado: "falta", acao: "anexar_frc", medicao_id: 10 }] };
        let fora = true;
        responder(det({ envio: comFrc }));
        apiForm.mockImplementation(async (_rota: string, _fd: FormData, aoProgresso: (p: object) => void) => { aoProgresso({ enviados: 4, total: 4 }); if (fora) throw QUEDA; return { repetido: true }; });
        montar({ envios: [comFrc] });
        await escolher("Anexar FRC assinada");
        await screen.findByText(/Confira se ele entrou/);
        fora = false;
        await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
        expect(screen.getByText("FRC assinada anexada.")).toBeTruthy();
        expect(screen.queryByText(/Confira se ele entrou/)).toBeNull();
      } finally { vi.useRealTimers(); }
    });
  });

  // o que se clicou segue no servidor para quem sai do passo (e a janela do envio diz que se pode sair): o que nao deu certo
  // vai para a mensagem flutuante, com a obra e a medicao, e fica ate' ser fechada
  describe("quem saiu do passo fica sabendo do que não deu certo", () => {
    async function sairERecusar(fim: string, clicar: () => Promise<void>, erro: ApiErro) {
      let recusar: (e: unknown) => void = () => {};
      responder({ ...COM_DOCUMENTO(true), certidoes: ["1:federal"], certidoes_oferecidas: OFERECIDAS_2 },
        c => (c.endsWith(fim) ? new Promise((_, r) => { recusar = r; }) : undefined));
      const { rerender } = montar({ envios: [PRONTO] });
      await clicar();
      rerender(<p>Outra página</p>);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => recusar(erro));
      const mensagem = screen.getByRole("alert");
      expect(within(mensagem).getByRole("button", { name: /Fechar/ })).toBeTruthy();
      return mensagem.textContent;
    }
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const desmarcar = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
      fireEvent.click(caixa(/CND Federal/));
    };
    const enviar = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    };

    it("a certidão que ele viu mudar no clique", async () => {
      const texto = await sairERecusar("/certidoes", desmarcar, new ApiErro(422, "A certidão foi revogada"));
      expect(texto).toContain("As certidões não foram salvas");
      expect(texto).toContain("Obra Própria, 12ª medição. A certidão foi revogada.");
    });
    // o servidor pode ter feito: "não foi possível" mandaria fazer de novo
    it.each([
      ["/certidoes", "Confira se as certidões foram salvas", () => desmarcar()],
      ["/remover", "Confira se o anexo foi removido", async () => { fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })); }],
    ])("a resposta de %s que se perdeu: pede para conferir", async (fim, titulo, clicar) => {
      const texto = await sairERecusar(fim, clicar, QUEDA);
      expect(texto).toContain(titulo);
      expect(texto).toContain("Obra Própria, 12ª medição. A resposta do servidor não chegou.");
    });
    it("o anexo que não saiu do e-mail", async () => {
      const texto = await sairERecusar("/remover", async () => { fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })); }, new ApiErro(500, "Falha ao gravar"));
      expect(texto).toContain("Não foi possível remover o anexo");
      expect(texto).toContain("Obra Própria, 12ª medição. Falha ao gravar.");
    });
    it("a nota que o servidor não enviou", async () => {
      const texto = await sairERecusar("/enviar", enviar, new ApiErro(502, "O Outlook não respondeu"));
      expect(texto).toContain("Não foi possível enviar a nota");
      expect(texto).toContain("Obra Própria, 12ª medição. O Outlook não respondeu.");
    });
    it("a nota que pode ter saído", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let caiu = false, cair: () => void = () => {};
        responder(det({ pendencias: [] }), c => (caiu ? QUEDA : c.endsWith("/enviar") ? new Promise((_, r) => { cair = () => { caiu = true; r(QUEDA); }; }) : undefined));
        const { rerender } = montar({ envios: [PRONTO] });
        await enviar();
        rerender(<p>Outra página</p>);
        await act(async () => cair());
        await act(() => vi.advanceTimersByTimeAsync(6000));
        const texto = screen.getByRole("alert").textContent;
        expect(texto).toContain("Envio da nota não confirmado");
        expect(texto).toContain(`Obra Própria, 12ª medição. ${motivoDoEnvio(QUEDA)}`);
      } finally { vi.useRealTimers(); }
    });
  });

  it("a leitura atrasada do envio não desfaz a mais nova", async () => {
    const leituras: ((d: unknown) => void)[] = [];
    responder(null, caminho => (caminho === "/api/notas/envio/7" ? new Promise(r => { leituras.push(r); }) : undefined));
    const passo = (versaoDocs: number) => (
      <EnvioNotaTa envios={[PRONTO]} medicaoId={10} outras={[]} podeEditar versaoDocs={versaoDocs} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    const { rerender } = render(passo(0));
    rerender(passo(1));
    expect(leituras).toHaveLength(2);
    const com = (assunto: string) => det({ pendencias: [], previa: { ...det().previa, assunto } });
    await act(async () => leituras[1](com("o de agora")));
    await act(async () => leituras[0](com("o de antes")));
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("o de agora");
  });

  it("o Desfazer clicado com a janela do envio aberta segura o Enviar até o anexo voltar, e aí pede nova conferência", async () => {
    let dentro = true, responde: (v: unknown) => void = () => {};
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return COM_DOCUMENTO(dentro);
      if (caminho.endsWith("/remover")) { dentro = false; return {}; }
      return caminho.endsWith("/desfazer-remocao") ? new Promise(r => { responde = r; }) : undefined;
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    const desfazer = await screen.findByRole("button", { name: "Desfazer" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    const enviar = () => within(confirmacao()).getByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement;
    expect(enviar().disabled).toBe(false);
    fireEvent.click(desfazer);
    expect(enviar().disabled).toBe(true);
    dentro = true;
    await act(async () => responde({}));
    expect(await screen.findByText("O e-mail mudou: confira o texto e os anexos e envie novamente.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(enviados()).toHaveLength(0);
  });

  it("o Desfazer cuja resposta se perdeu, com o anexo já de volta: diz que voltou, e não que não deu", async () => {
    let dentro = true;
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return COM_DOCUMENTO(dentro);
      if (caminho.endsWith("/remover")) { dentro = false; return {}; }
      if (!caminho.endsWith("/desfazer-remocao")) return undefined;
      dentro = true;
      return new ApiErro(0, "Sem conexão com o servidor.");
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    expect((await screen.findByText("Anexo de volta.")).closest(".k-toast")!.textContent).toContain("fotos.pdf");
    expect(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /** O passo do envio, que se fecha e se abre de novo dentro da mesma pagina. */
  function comOutroPasso() {
    const passo = (aberto: boolean) => aberto
      ? <EnvioNotaTa envios={[PRONTO]} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
          aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{(email, anexos) => <>{email}{anexos}</>}</EnvioNotaTa>
      : <p>Notas</p>;
    const { rerender } = render(passo(true), { wrapper: ProvedorMensagens });
    const sair = () => rerender(passo(false));
    return { sair, irEVoltar: async () => { sair(); rerender(passo(true)); await screen.findByText("NFS 2318.pdf"); } };
  }

  it("o Desfazer clicado depois de ir a outro passo e voltar, ou na segunda tentativa: o anexo aparece na lista que está aberta", async () => {
    let dentro = true, cai = true;
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return COM_DOCUMENTO(dentro);
      if (caminho.endsWith("/remover")) { dentro = false; return {}; }
      if (!caminho.endsWith("/desfazer-remocao")) return undefined;
      if (cai) return new ApiErro(0, "Sem conexão com o servidor.");
      dentro = true;
      return {};
    });
    const { irEVoltar } = comOutroPasso();
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    await screen.findByText("Anexo removido.");
    await irEVoltar();
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    await screen.findByText("Confira se fotos.pdf voltou").catch(() => screen.findByText(/Não foi possível trazer fotos.pdf/));
    cai = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByText("Anexo de volta.");
    expect(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })).toBeTruthy();
  });

  it("o documento que termina de subir depois de ir a outro passo e voltar aparece na lista que está aberta", async () => {
    let dentro = false, responde: (v: unknown) => void = () => {};
    responder(null, caminho => (caminho === "/api/notas/envio/7" ? COM_DOCUMENTO(dentro) : undefined));
    apiForm.mockImplementation(() => new Promise(r => { responde = r; }));
    const { irEVoltar } = comOutroPasso();
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    fireEvent.change(document.querySelector(".medicao-recolhe input[type=file]")!, { target: { files: [pdf("fotos.pdf")] } });
    await irEVoltar();
    dentro = true;
    await act(async () => responde({}));
    expect(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" })).toBeTruthy();
  });

  it("quem foi a outro passo com o documento em dúvida lê uma vez só que ele entrou", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const semServidor = new ApiErro(0, "Sem conexão com o servidor.");
      let dentro = false, fora = false;
      responder(null, caminho => {
        if (fora) return semServidor;
        if (caminho !== "/api/notas/envio/7") return undefined;
        const d = COM_DOCUMENTO(dentro);
        return { ...d, extras: (d.extras as object[]).map(x => ({ ...x, nome: "fotos.pdf", tamanho: pdf("fotos.pdf").size, sha256: undefined })) };
      });
      apiForm.mockImplementation(async (_rota: string, _fd: FormData, andamento: (p: object) => void) => {
        andamento({ enviados: 10, total: 10 }); dentro = fora = true; throw semServidor;
      });
      const mensagens = () => [...document.querySelectorAll(".k-toast")].map(t => t.textContent);
      const { sair } = comOutroPasso();
      fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
      fireEvent.change(document.querySelector(".medicao-recolhe input[type=file]")!, { target: { files: [pdf("fotos.pdf")] } });
      await screen.findByRole("alert");
      sair();
      expect(mensagens()).toEqual([expect.stringContaining("Confira se fotos.pdf entrou")]);
      fora = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(mensagens()).toEqual(["Documento anexado.fotos.pdf"]);
    } finally { vi.useRealTimers(); }
  });

  it("aberta a confirmação, o clique impaciente não manda a nota sem a pessoa ler a lista", async () => {
    TEMPO_DE_VER.ms = 1000;
    responder(det({ pendencias: [], envio: PRONTO }), c => (c.endsWith("/enviar") ? { envio_id: 1 } : undefined));
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    const enviar = within(confirmacao()).getByRole("button", { name: "Enviar a nota" });
    fireEvent.click(enviar);
    await act(async () => {});
    expect(enviados()).toHaveLength(0);
    await waitFor(() => expect(enviar.matches(":disabled, [aria-disabled=true]")).toBe(false), { timeout: 3000 });
    fireEvent.click(enviar);
    await waitFor(() => expect(enviados()).toHaveLength(1));
  });

  it("a janela do envio aberta enquanto a carta se confere e um colega troca o anexo: ela fecha e diz, em vez de trocar a lista calada", async () => {
    const carta = { oficio: "CT-090/2026", paginas: [], conferencia: { situacao: "conferindo", ok: false, avisos: [] } };
    let nome = "Relatorio de ensaios.pdf";
    responder(null, caminho => (caminho === "/api/notas/envio/7" ? det({ pendencias: [], envio: PRONTO, carta, situacao_protocolo: "assinado",
      previa: { ...det().previa, anexos: [{ nome, tamanho: 3000, sha256: nome, origem: "anexo" }] } }) : undefined));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      expect(within(confirmacao()).getByText("Relatorio de ensaios.pdf")).toBeTruthy();
      nome = "Planta da obra vizinha.pdf";
      await act(() => vi.advanceTimersByTimeAsync(3500));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("O e-mail mudou: confira o texto e os anexos e envie novamente.")).toBeTruthy();
      expect(enviados()).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("anexar um documento ou um link depois de escrever: o recado, o assunto e a cópia ficam, e vão no e-mail", async () => {
    const corpo = (fim: string) => `Prezados,\n\nSeguem, em anexo, nota fiscal${fim}\n\nAtenciosamente,`;
    const LINK = "Arquivos por link (OneDrive):\nDiário: https://exemplo.sharepoint.com/d";
    let agora = det({ pendencias: [], envio: PRONTO, previa: { ...det().previa, corpo: corpo(".") } });
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return agora;
      if (caminho === "/api/protocolos/7/links") {
        agora = det({ pendencias: [], envio: PRONTO, previa: { ...det().previa, corpo: corpo(`.\n\n${LINK}`), links: [{ id: 4, nome: "Diário", url: "https://exemplo.sharepoint.com/d" }] } });
        return {};
      }
      return caminho.endsWith("/enviar") ? { envio_id: 1 } : undefined;
    });
    montar({ envios: [PRONTO] });
    const texto = await screen.findByLabelText("Corpo do e-mail");
    texto.children[2].insertAdjacentHTML("afterend", "<div>Favor juntar ao processo 123/2026.</div>");
    fireEvent.input(texto);
    fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: "URGENTE" } });
    const copia = screen.getByRole("combobox", { name: "Cc" });
    fireEvent.change(copia, { target: { value: "diretor@exemplo.gov.br" } });
    fireEvent.blur(copia);
    fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: "Diário" } });
    fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: "https://exemplo.sharepoint.com/d" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
    expect(await screen.findByRole("link", { name: "Diário" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(enviados()).toHaveLength(1));
    const saiu = JSON.parse(enviados()[0][1].body);
    expect([saiu.assunto, saiu.copia]).toEqual(["URGENTE", ["fiscal@exemplo.com.br", "diretor@exemplo.gov.br"]]);
    expect(saiu.corpo).toContain("Favor juntar ao processo 123/2026.");
    expect(saiu.corpo).toContain("Diário: https://exemplo.sharepoint.com/d");
  });

  it("sair do passo e voltar, ou juntar outra nota, não perde o e-mail escrito nem a justificativa; enviado, ele se esquece", async () => {
    const comMotivo = (extra = {}) => det({ pendencias: [], envio: PRONTO, exige_justificativa: true, ...extra });
    responder(null, caminho => (/\/api\/notas\/envio\/[78]$/.test(caminho) ? comMotivo() : caminho.endsWith("/enviar") ? { envio_id: 1 } : undefined));
    const confirmar = vi.spyOn(window, "confirm");
    const { unmount } = montar({ envios: [PRONTO] });
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "URGENTE" } });
    const corpo = screen.getByLabelText("Corpo do e-mail");
    corpo.innerHTML = "<div>Prezados,</div><div>O empenho vence dia 30.</div>";
    fireEvent.input(corpo);
    fireEvent.change(screen.getByLabelText(/^Justificativa/), { target: { value: "Apostilamento em trâmite no órgão" } });
    expect(haRascunho()).toBe(false);           // trocar de passo nao pergunta: nada se perde
    unmount();
    // a outra nota entrou: outro protocolo e outra chave, da mesma medicao
    montar({ envios: [{ ...PRONTO, chave: "c1:m10-m11", medicao_ids: [10, 11], protocolo_id: 8 }] });
    expect(((await screen.findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe("URGENTE");
    expect(screen.getByLabelText("Corpo do e-mail").textContent).toBe("Prezados,O empenho vence dia 30.");
    expect((screen.getByLabelText(/^Justificativa/) as HTMLTextAreaElement).value).toBe("Apostilamento em trâmite no órgão");
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/notas/envio/8/enviar")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    cleanup();
    montar({ envios: [PRONTO] });
    expect(((await screen.findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe("Nota fiscal 2318");
    expect(confirmar).not.toHaveBeenCalled();
  });

  describe("o texto guardado é do e-mail, e não da página em que se escreveu", () => {
    const CORPO = "Prezados,\n\nSegue a nota.\n\nAtenciosamente,";
    const comTexto = (assunto = "Nota fiscal 2318", corpo = CORPO, extra = {}) => det({ pendencias: [], envio: PRONTO, ...extra, previa: { ...det().previa, assunto, corpo } });
    const JUNTO: Envio = { ...PRONTO, chave: "c1:m10-m11", medicao_ids: [10, 11] };
    const assunto = async () => ((await screen.findByLabelText("Assunto")) as HTMLTextAreaElement).value;
    const linhas = () => [...screen.getByLabelText("Corpo do e-mail").children].map(x => x.textContent);
    const copias = () => [...document.querySelectorAll(".k-chip--ficha")].map(x => x.getAttribute("title"));
    async function escrever({ titulo, recado, copia }: { titulo?: string; recado: string; copia: string }) {
      const corpo = await screen.findByLabelText("Corpo do e-mail");
      corpo.children[2].insertAdjacentHTML("afterend", `<div>${recado}</div>`);
      fireEvent.input(corpo);
      if (titulo) fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: titulo } });
      const cc = screen.getByRole("combobox", { name: "Cc" });
      fireEvent.change(cc, { target: { value: copia } });
      fireEvent.blur(cc);
    }

    it("o e-mail de duas medições, escrito na página de uma, abre igual na da outra; enviado por ela, não sobra nada guardado", async () => {
      responder(null, caminho => (caminho === "/api/notas/envio/7" ? comTexto() : caminho.endsWith("/enviar") ? { envio_id: 1 } : undefined));
      montar({ envios: [JUNTO], medicaoId: 10 });
      await escrever({ titulo: "URGENTE", recado: "Favor juntar ao processo.", copia: "diretor@exemplo.gov.br" });
      cleanup();
      montar({ envios: [JUNTO], medicaoId: 11 });
      expect(await assunto()).toBe("URGENTE");
      expect(linhas()).toContain("Favor juntar ao processo.");
      expect(copias()).toContain("diretor@exemplo.gov.br");
      fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
      await act(async () => { fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" })); });
      expect(JSON.parse(enviados()[0][1].body)).toMatchObject({ assunto: "URGENTE", copia: ["fiscal@exemplo.com.br", "diretor@exemplo.gov.br"] });
      cleanup();
      expect(recarregarPergunta()).toBe(false);
    });

    it("juntar leva o que se escreveu nos dois e-mails", async () => {
      const OUTRO: Envio = { ...PRONTO, chave: "c1:m11", medicao_ids: [11], protocolo_id: 9 };
      responder(null, caminho => {
        if (caminho === "/api/notas/envio/7") return comTexto();
        if (caminho === "/api/notas/envio/9") return comTexto("Nota fiscal 2319", CORPO.replace("a nota", "a nota do reajuste"));
        return caminho === "/api/notas/envio/8" ? comTexto("Notas fiscais 2318 e 2319", CORPO.replace("Segue a nota", "Seguem as notas")) : undefined;
      });
      montar({ envios: [PRONTO], medicaoId: 10 });
      await escrever({ recado: "O empenho vence dia 30.", copia: "gestora@exemplo.gov.br" });
      cleanup();
      montar({ envios: [OUTRO], medicaoId: 11 });
      await escrever({ titulo: "URGENTE", recado: "Favor juntar ao processo.", copia: "diretor@exemplo.gov.br" });
      cleanup();
      montar({ envios: [{ ...JUNTO, protocolo_id: 8 }], medicaoId: 10 });
      expect(await assunto()).toBe("URGENTE");
      await waitFor(() => expect(linhas()).toEqual(["Prezados,", "", "Seguem as notas.", "O empenho vence dia 30.", "Favor juntar ao processo.", "", "Atenciosamente,"]));
      expect(copias()).toEqual(expect.arrayContaining(["gestora@exemplo.gov.br", "diretor@exemplo.gov.br"]));
    });

    it("juntar leva também os avisos dos dois: o link removido que continua no texto e o que falta conferir", async () => {
      const LINK = "https://exemplo.sharepoint.com/errado";
      let comLink = true;
      const OUTRO: Envio = { ...PRONTO, chave: "c1:m11", medicao_ids: [11], protocolo_id: 9 };
      const doOutro = () => det({ pendencias: [], envio: OUTRO, previa: { ...det().previa, assunto: comLink ? "Nota fiscal 2319" : "Nota fiscal 2319 e fotos",
        corpo: comLink ? CORPO.replace("\n\nAtenciosamente", `\n\nFotos: ${LINK}\n\nAtenciosamente`) : CORPO, links: comLink ? [{ id: 4, nome: "Fotos", url: LINK }] : [] } });
      responder(null, caminho => {
        if (caminho === "/api/protocolos/9/links/4/remover") { comLink = false; return {}; }
        return caminho === "/api/notas/envio/9" ? doOutro() : /envio\/[78]$/.test(caminho) ? comTexto() : undefined;
      });
      montar({ envios: [PRONTO], medicaoId: 10 });
      await escrever({ recado: "O empenho vence dia 30.", copia: "gestora@exemplo.gov.br" });
      cleanup();
      montar({ envios: [OUTRO], medicaoId: 11 });
      const corpo = await screen.findByLabelText("Corpo do e-mail");
      const linha = [...corpo.children].find(x => x.textContent!.includes(LINK))!;
      linha.textContent += " (de outubro)";
      fireEvent.input(corpo);
      fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: "URGENTE" } });
      fireEvent.click(await screen.findByRole("button", { name: "Remover Fotos do e-mail" }));
      expect((await screen.findByText(/O link removido continua no texto/)).textContent).toContain(LINK);
      const avisoDoAssunto = () => screen.queryByText(/Confira.*assunto/);
      expect(avisoDoAssunto()).toBeTruthy();
      cleanup();
      montar({ envios: [{ ...JUNTO, protocolo_id: 8 }], medicaoId: 10 });
      expect((await screen.findByText(/O link removido continua no texto/)).textContent).toContain(LINK);
      expect(avisoDoAssunto()).toBeTruthy();
    });

    it("registrar por fora só o outro e-mail do par não esquece o que se escreveu neste", async () => {
      const REAJUSTE: Envio = { ...PRONTO, chave: "c1:m11", medicao_ids: [11], descricao: "Reajuste da 12ª medição", protocolo_id: 9 };
      responder(null, caminho => (/envio\/[79]$/.test(caminho) ? comTexto() : undefined));
      apiForm.mockResolvedValue({});
      montar({ envios: [PRONTO, REAJUSTE], medicaoId: 10 });
      await escrever({ recado: "O empenho vence dia 30.", copia: "diretor@exemplo.gov.br" });
      const registrar = async (nome: RegExp) => {
        fireEvent.click(screen.getByRole("button", { name: "Registrar envio externo" }));
        const janela = within(screen.getByRole("dialog", { name: "Registrar envio externo" }));
        for (const x of janela.getAllByRole("checkbox") as HTMLInputElement[]) if (x.checked !== nome.test(x.closest("label")!.textContent!)) fireEvent.click(x);
        fireEvent.change(janela.getByLabelText(/^Como e para quem/), { target: { value: "Entregue no balcão do órgão" } });
        await waitFor(() => expect((janela.getByRole("button", { name: "Registrar" }) as HTMLButtonElement).disabled).toBe(false));
        await act(async () => { fireEvent.click(janela.getByRole("button", { name: "Registrar" })); });
      };
      await registrar(/^Reajuste/);
      expect(apiForm.mock.calls.map(c => (c[1] as FormData).getAll("medicao_ids"))).toEqual([["11"]]);
      expect(recarregarPergunta()).toBe(true);
      cleanup();
      montar({ envios: [PRONTO], medicaoId: 10 });
      await screen.findByLabelText("Corpo do e-mail");
      expect(linhas()).toContain("O empenho vence dia 30.");
      await registrar(/^12ª/);
      expect(recarregarPergunta()).toBe(false);
    });
  });

  // o texto cita os anexos ("Seguem, em anexo, …"): ia o de antes, com o anexo que voltou sem ser citado
  it("o Desfazer muda o texto do e-mail com a janela do envio aberta: ela fecha e pede para conferir, e o que sai é o texto novo", async () => {
    let dentro = true;
    const texto = () => `Bom dia.\n\nSeguem, em anexo, nota fiscal${dentro ? " e documento complementar" : ""}.`;
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") { const d = COM_DOCUMENTO(dentro); return { ...d, previa: { ...d.previa, corpo: texto() } }; }
      if (caminho.endsWith("/remover")) { dentro = false; return {}; }
      if (caminho.endsWith("/desfazer-remocao")) { dentro = true; return {}; }
      return caminho.endsWith("/enviar") ? { envio_id: 1 } : undefined;
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    const desfazer = await screen.findByRole("button", { name: "Desfazer" });
    const pronto = () => waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
    await pronto();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(within(confirmacao()).getByText("1 arquivo")).toBeTruthy();
    fireEvent.click(desfazer);
    expect(await screen.findByText("O e-mail mudou: confira o texto e os anexos e envie novamente.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await pronto();
    fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
    expect(screen.queryByText("O e-mail mudou: confira o texto e os anexos e envie novamente.")).toBeNull();
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    await waitFor(() => expect(enviados()).toHaveLength(1));
    const saiu = JSON.parse(enviados()[0][1].body);
    expect(saiu.corpo).toContain("e documento complementar");
    expect(saiu.anexos).toHaveLength(2);
  });

  // o servidor escreve "Bom dia." até o meio-dia e "Boa tarde." depois
  describe("o e-mail que a pessoa editou, com só a saudação do servidor mudada", () => {
    const comSaudacao = (saudacao: string, extra = {}) => det({ pendencias: [], envio: PRONTO, ...extra, previa: { ...det().previa, corpo: `${saudacao}\n\nSegue a nota.` } });
    const assunto = () => screen.getByLabelText("Assunto") as HTMLTextAreaElement;
    const corpo = () => screen.getByLabelText("Corpo do e-mail");
    const escrever = () => {
      fireEvent.change(assunto(), { target: { value: "Nota fiscal 2318, em substituição à de 10/12" } });
      corpo().innerHTML = "<div>Bom dia.</div><div>Segue a nota, em substituição à de 10/12.</div>";
      fireEvent.input(corpo());
    };

    it("a releitura não joga fora o que foi escrito; sem edição, o e-mail se atualiza", async () => {
      let saudacao = "Bom dia.";
      responder(null, caminho => (caminho === "/api/notas/envio/7" ? comSaudacao(saudacao) : undefined));
      const passo = (v: number) => (
        <EnvioNotaTa envios={[PRONTO]} medicaoId={10} outras={[]} podeEditar versaoDocs={v} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
          aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
      const { rerender } = render(passo(0));
      await screen.findByLabelText("Assunto");
      escrever();
      saudacao = "Boa tarde.";
      await act(async () => rerender(passo(1)));
      expect(assunto().value).toBe("Nota fiscal 2318, em substituição à de 10/12");
      expect(corpo().textContent).toContain("em substituição à de 10/12");
      // descartado o que se escreveu, vale o que o servidor escreve agora
      fireEvent.click(screen.getByRole("button", { name: "Descartar o e-mail" }));
      fireEvent.click(within(screen.getByRole("group", { name: "Confirmar o descarte" })).getByRole("button", { name: "Descartar o e-mail" }));
      await waitFor(() => expect(corpo().textContent).toContain("Boa tarde."));
      saudacao = "Boa noite.";
      await act(async () => rerender(passo(2)));
      expect(corpo().textContent).toContain("Boa noite.");
    });

    it("o que falta mudou no meio do envio: a segunda tentativa leva o que foi escrito", async () => {
      let saudacao = "Bom dia.", vez = 0;
      responder(null, caminho => {
        if (caminho === "/api/notas/envio/7") return comSaudacao(saudacao);
        if (!caminho.endsWith("/enviar")) return undefined;
        vez += 1;
        if (vez > 1) return { envio_id: 1 };
        saudacao = "Boa tarde.";
        return new ApiErro(422, "O que falta mudou", { codigo: "CONFIRMAR_PENDENCIAS", pendencias: ["Alfa: CND Federal vencida"] });
      });
      montar({ envios: [PRONTO] });
      await screen.findByLabelText("Assunto");
      escrever();
      const enviar = async () => {
        fireEvent.click(screen.getByRole("button", { name: "Enviar a nota" }));
        await act(async () => { fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" })); });
      };
      await enviar();
      expect(await screen.findByText("O que falta mudou: confira a lista e envie novamente.")).toBeTruthy();
      await waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
      await enviar();
      const [, segundo] = enviados().map(c => JSON.parse(c[1].body));
      expect(segundo.assunto).toBe("Nota fiscal 2318, em substituição à de 10/12");
      expect(segundo.corpo).toContain("em substituição à de 10/12");
    });
  });

  it("o documento que não saiu diz por quê junto das fichas; o Desfazer que o servidor recusa responde na mensagem", async () => {
    let passo = 0;
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return COM_DOCUMENTO(passo < 2);
      if (caminho.endsWith("/remover")) return ++passo === 1 ? new ApiErro(500, "Falha ao gravar") : {};
      return caminho.endsWith("/desfazer-remocao") ? new ApiErro(409, "O prazo para desfazer passou") : undefined;
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    expect((await within(screen.getByRole("group", { name: "Anexos do e-mail" })).findByRole("alert")).textContent).toBe("Falha ao gravar");
    fireEvent.click(screen.getByRole("button", { name: "Remover fotos.pdf do e-mail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    const recusa = (await screen.findByText("Não foi possível trazer fotos.pdf de volta")).closest("[role=alert]")!;
    expect(recusa.textContent).toContain("O prazo para desfazer passou.");
    expect(within(recusa as HTMLElement).queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("anexar a regularidade na linha manda o PDF e relê o envio", async () => {
    responder(det());
    apiForm.mockResolvedValue({});
    const { recarregarEnvios } = montar();
    const campo = await screen.findByLabelText("Anexar Regularidade mensal de novembro de 2026");
    fireEvent.change(campo, { target: { files: [new File(["%PDF"], "reg.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledWith("/api/documentos/regularidades", expect.any(FormData), expect.any(Function)));
    expect((apiForm.mock.calls[0][1] as FormData).get("entidade_id")).toBe("1");
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalled());
  });

  it("a folha que estava em outra empresa ou outro mês: o passo diz de onde ela saiu, até o próximo anexo", async () => {
    responder(det());
    apiForm.mockResolvedValueOnce({ id: 2, saiu_de: { competencia: "2026-10", entidade: "Consórcio Exemplo" } })
      .mockResolvedValueOnce({ id: 3, saiu_de: { competencia: "2026-10", entidade: null } }).mockResolvedValueOnce({ id: 4, saiu_de: null });
    montar();
    const anexar = async () => fireEvent.change(await screen.findByLabelText("Anexar Regularidade mensal de novembro de 2026"),
      { target: { files: [new File(["%PDF"], "reg.pdf", { type: "application/pdf" })] } });
    await anexar();
    expect((await screen.findByText("Este arquivo saiu de Consórcio Exemplo, 10/2026.")).closest("[role=status]")).toBeTruthy();
    await anexar();
    expect(await screen.findByText("Este arquivo saiu de 10/2026.")).toBeTruthy();
    await anexar();
    await waitFor(() => expect(screen.queryByText(/Este arquivo saiu de/)).toBeNull());
    expect(apiForm).toHaveBeenCalledTimes(3);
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
    expect(await screen.findByText("Link adicionado.")).toBeTruthy();
    // o formulario volta limpo, sem cobrar o proximo link
    expect((screen.getByLabelText("Nome do arquivo") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("Escreva o nome do arquivo.")).toBeNull();
  });

  // cada clique a mais poria o mesmo link outra vez no texto que vai ao orgao
  it("o link que entrou e ficou sem resposta vale como adicionado, também quando a rede só volta depois", async () => {
    const caiu = new ApiErro(0, "Sem conexão com o servidor."), FOTOS = { nome: "Fotos", url: "https://exemplo.sharepoint.com/f" };
    for (const voltaDepois of [false, true]) {
      let links = [{ id: 30, ...FOTOS }], foraDoAr = false;          // ja' havia um igual: nao e' ele
      responder(null, caminho => {
        if (caminho === "/api/protocolos/7/links") { links = [...links, { id: 31, ...FOTOS }]; foraDoAr = voltaDepois; return Promise.reject(caiu); }
        if (caminho !== "/api/notas/envio/7") return undefined;
        const d = det();
        return foraDoAr ? Promise.reject(caiu) : { ...d, previa: { ...d.previa, links } };
      });
      montar();
      fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
      fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: FOTOS.nome } });
      fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: FOTOS.url } });
      const adicionar = () => fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
      adicionar();
      if (voltaDepois) { await screen.findByText("Não foi possível confirmar se o link entrou no e-mail. Sem conexão com o servidor."); foraDoAr = false; adicionar(); }
      expect(await screen.findByText("Link adicionado.")).toBeTruthy();
      expect(api.mock.calls.filter(c => c[0] === "/api/protocolos/7/links")).toHaveLength(1);
      expect(screen.queryByText(/Sem conexão com o servidor\./)).toBeNull();
      cleanup(); api.mockClear();
    }
  });

  it("o link recusado: “Adicionando…” no botão, e o motivo junto do campo, com o que foi escrito", async () => {
    let recusar: (e: unknown) => void = () => {};
    responder(det(), caminho => (caminho === "/api/protocolos/7/links" ? new Promise((_, r) => { recusar = r; }) : undefined));
    montar();
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: "Fotos" } });
    fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: "https://outro.exemplo.com.br/f" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
    expect(screen.getByRole("button", { name: "Adicionando…" }).getAttribute("aria-busy")).toBe("true");
    recusar(new ApiErro(422, "Cole um link do OneDrive ou SharePoint da Lotufo"));
    const motivo = await screen.findByText("Cole um link do OneDrive ou SharePoint da Lotufo");
    expect(motivo.closest(".medicao-recolhe")).not.toBeNull();
    expect((screen.getByLabelText("Link do OneDrive") as HTMLInputElement).value).toBe("https://outro.exemplo.com.br/f");
  });

  it("o documento de tipo errado diz o motivo com o nome do arquivo e não sobe", async () => {
    responder(det());
    montar();
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    fireEvent.change(document.querySelector('input[type="file"][accept^=".pdf,.zip"]')!, { target: { files: [new File(["x"], "ata.docx")] } });
    expect(await screen.findByText("Somente PDF ou .zip: ata.docx")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  // o arquivo que sobe assim que se solta: cada pedido do `apiForm` fica na mao do teste (o andamento e a resposta)
  type Pedido = { caminho: string; nome: string; progresso: (p: { enviados: number; total: number }) => void; responder: (v?: unknown) => void; recusar: (e: unknown) => void };
  function pedidosDeArquivo() {
    const pedidos: Pedido[] = [];
    apiForm.mockImplementation((caminho: string, fd: FormData, progresso: Pedido["progresso"]) => new Promise((responder, recusar) => {
      pedidos.push({ caminho, nome: (fd.get("arquivo") as File).name, progresso, responder, recusar });
    }));
    return pedidos;
  }
  const pdf = (nome: string) => new File(["%PDF"], nome, { type: "application/pdf" });
  const soltarDocumentos = async (...arquivos: File[]) => {
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    await act(() => new Promise<void>(r => { setTimeout(r); }));       // o `toggle` do <details> chega depois do clique
    fireEvent.change(document.querySelector('.medicao-recolhe input[type="file"]')!, { target: { files: arquivos } });
  };
  const fichas = () => [...document.querySelectorAll(".medicao-recolhe .k-anexo-arquivo")].map(x => x.textContent);

  const COM_FRC: Envio = { ...ENVIO, itens: [...ENVIO.itens, { chave: "frc:10", rotulo: "FRC assinada", estado: "falta", acao: "anexar_frc", medicao_id: 10 }] };

  it("anexar a FRC assinada: “Enviando…” no lugar do “Anexar”, a ficha do arquivo embaixo, e no fim a confirmação", async () => {
    responder(det({ envio: COM_FRC }));
    const pedidos = pedidosDeArquivo();
    const { recarregarEnvios } = montar({ envios: [COM_FRC] });
    fireEvent.change(await screen.findByLabelText("Anexar FRC assinada"), { target: { files: [pdf("FRC 43 assinada.pdf")] } });
    expect(pedidos.map(p => p.caminho)).toEqual(["/api/medicoes/10/notas"]);
    expect((apiForm.mock.calls[0][1] as FormData).get("tipo_doc")).toBe("fatura");
    const lado = within(screen.getByTestId("anexos"));
    // so' a linha dela muda; a da regularidade continua pronta para anexar
    expect(lado.getAllByText("Enviando…")[0].closest("li")!.textContent).toContain("FRC assinada");
    expect(lado.getAllByText("Anexar")).toHaveLength(1);
    expect((lado.getByLabelText("Anexar Regularidade mensal de novembro de 2026") as HTMLInputElement).disabled).toBe(false);
    act(() => pedidos[0].progresso({ enviados: 1, total: 1 }));
    await demorar();
    expect(lado.getByText("FRC 43 assinada.pdf").closest(".k-anexo-arquivo")!.textContent).toContain("Conferindo…");
    expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-busy")).toBeNull();
    await act(async () => pedidos[0].responder({}));
    expect(await screen.findByText("FRC assinada anexada.")).toBeTruthy();
    expect(recarregarEnvios).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("a FRC que muda de número diz qual era e qual ficou, com data da assinada = %s", async daAssinada => {
    responder(det({ envio: COM_FRC }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [COM_FRC] });
    fireEvent.change(await screen.findByLabelText("Anexar FRC assinada"), { target: { files: [pdf("FRC assinada.pdf")] } });
    await act(async () => pedidos[0].responder({ frc_renumerada: 43, frc_numero_anterior: 41, frc_data_da_assinada: daAssinada }));
    expect(await screen.findByText("FRC gerada de novo com o nº 43 da assinada.")).toBeTruthy();
    const texto = screen.getByText(/Antes era o nº 41/).textContent;
    expect(texto?.includes("data de hoje")).toBe(!daAssinada);
    expect(screen.queryByText("FRC assinada anexada.")).toBeNull();
  });

  it("o arquivo que não é PDF, na FRC e na regularidade: diz o motivo com o nome, e não sobe", async () => {
    responder(det({ envio: COM_FRC }));
    montar({ envios: [COM_FRC] });
    for (const rotulo of ["Anexar FRC assinada", "Anexar Regularidade mensal de novembro de 2026"]) {
      fireEvent.change(await screen.findByLabelText(rotulo), { target: { files: [new File(["x"], "ata.docx")] } });
    }
    expect(within(screen.getByTestId("anexos")).getAllByRole("alert").map(x => x.textContent)).toEqual(["Somente PDF: ata.docx", "Somente PDF: ata.docx"]);
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("a FRC recusada pelo servidor: o motivo na linha dela, e Tentar novamente manda o mesmo arquivo; outro arquivo limpa a recusa", async () => {
    responder(det({ envio: COM_FRC }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [COM_FRC] });
    const campo = await screen.findByLabelText("Anexar FRC assinada");
    fireEvent.change(campo, { target: { files: [pdf("outra.pdf")] } });
    await act(async () => pedidos[0].recusar(new ApiErro(422, "Este PDF não é a FRC nº 43 vigente")));
    const recusada = within(screen.getByTestId("anexos")).getByRole("alert");
    expect(recusada.textContent).toContain("Este PDF não é a FRC nº 43 vigente");
    fireEvent.click(within(recusada).getByRole("button", { name: "Tentar novamente" }));
    await act(async () => pedidos[1].recusar(new ApiErro(422, "Este PDF não é a FRC nº 43 vigente")));
    fireEvent.change(campo, { target: { files: [pdf("FRC 43.pdf")] } });
    expect(pedidos.map(p => p.nome)).toEqual(["outra.pdf", "outra.pdf", "FRC 43.pdf"]);
    expect(within(screen.getByTestId("anexos")).queryByRole("alert")).toBeNull();
  });

  it("a regularidade de outro mês entra, mas a do mês continua faltando: a linha diz por quê, só com o envio relido", async () => {
    responder(det());
    const pedidos = pedidosDeArquivo();
    let releu = false;
    const recarregarEnvios = vi.fn(async () => { if (releu) rerender(passo({ ...ENVIO })); });
    const passo = (envio: Envio) => (
      <EnvioNotaTa envios={[envio]} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{(_, anexos) => <>{anexos}</>}</EnvioNotaTa>);
    const { rerender } = render(passo(ENVIO), { wrapper: ProvedorMensagens });
    const anexar = async () => fireEvent.change(await screen.findByLabelText("Anexar Regularidade mensal de novembro de 2026"), { target: { files: [pdf("folha 09.pdf")] } });
    // entrou e a lista de envios nao se leu de novo: nao da' para dizer que e' de outro mes
    await anexar();
    await act(async () => pedidos[0].responder({ id: 3 }));
    expect(screen.queryByText("O arquivo foi anexado, mas é de outro mês.")).toBeNull();
    releu = true;
    await anexar();
    await act(async () => pedidos[1].responder({ id: 4 }));
    expect(await screen.findByText("O arquivo foi anexado, mas é de outro mês.")).toBeTruthy();
    expect(screen.getAllByText("Regularidade anexada.")[0].closest("[role=status]")!.textContent).toContain("folha 09.pdf");
  });

  it("anexar documento: a ficha dele mostra o andamento, o Enviar espera parado, e no fim o e-mail é lido de novo", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("fotos.pdf"));
    expect(pedidos.map(p => [p.caminho, p.nome])).toEqual([["/api/protocolos/7/pecas", "fotos.pdf"]]);
    await demorar();
    expect(fichas()).toEqual(["fotos.pdfEnviando…"]);
    act(() => pedidos[0].progresso({ enviados: 400, total: 1000 }));
    expect(fichas()[0]).toContain("Enviando… 40%");
    act(() => pedidos[0].progresso({ enviados: 1000, total: 1000 }));
    expect(fichas()[0]).toContain("Conferindo…");
    // quem gira e' a ficha; o Enviar diz por que espera
    const enviar = screen.getByRole("button", { name: "Enviar a nota" });
    expect([enviar.getAttribute("aria-busy"), enviar.getAttribute("aria-disabled")]).toEqual([null, "true"]);
    expect(screen.getByText("O e-mail está sendo atualizado")).toBeTruthy();
    const lidos = () => api.mock.calls.filter(c => c[0] === "/api/notas/envio/7").length;
    const antes = lidos();
    await act(async () => pedidos[0].responder({}));
    expect(screen.getByText("Documento anexado.").closest("[role=status]")!.textContent).toContain("fotos.pdf");
    await waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
    expect(lidos()).toBe(antes + 1);
    await sairDaVista();
    expect(fichas()).toEqual([]);
    expect((document.querySelector(".medicao-recolhe") as HTMLDetailsElement).open).toBe(false);
  });

  it("vários documentos: um por vez, os outros na fila; o recusado fica com o motivo, não segura os outros e tenta de novo sozinho", async () => {
    let extras: { id: number; nome: string; tamanho: number }[] = [];
    responder(null, caminho => caminho === "/api/notas/envio/7" ? det({ pendencias: [], envio: PRONTO, extras,
      previa: { ...det().previa, anexos: [...det().previa.anexos, ...extras.map(x => ({ ...x, origem: "anexo" }))] } }) : undefined);
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"));
    expect(pedidos).toHaveLength(1);
    await demorar();
    expect(fichas()).toEqual(["a.pdfEnviando…", "b.pdfNa fila", "c.pdfNa fila"]);
    await act(async () => pedidos[0].responder({}));
    await act(async () => pedidos[1].recusar(new ApiErro(415, "O arquivo não é um PDF")));
    expect(pedidos.map(p => p.nome)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    extras = [{ id: 1, nome: "a.pdf", tamanho: 4 }, { id: 3, nome: "c.pdf", tamanho: 4 }];
    await act(async () => pedidos[2].responder({}));
    expect(await screen.findByText("2 documentos anexados.")).toBeTruthy();
    // o e-mail foi montado de novo com os dois, e o motivo do que nao entrou continua na tela, com o painel aberto
    await screen.findByRole("button", { name: "Remover c.pdf do e-mail" });
    const recusado = screen.getByRole("alert");
    expect(recusado.textContent).toContain("b.pdf");
    expect(recusado.textContent).toContain("O arquivo não é um PDF");
    expect((document.querySelector(".medicao-recolhe") as HTMLDetailsElement).open).toBe(true);
    fireEvent.click(within(recusado).getByRole("button", { name: "Tentar novamente" }));
    expect(pedidos.map(p => p.nome)).toEqual(["a.pdf", "b.pdf", "c.pdf", "b.pdf"]);
    await act(async () => pedidos[3].recusar(new ApiErro(415, "O arquivo não é um PDF")));
    fireEvent.click(screen.getByRole("button", { name: "Desistir de b.pdf" }));
    await sairDaVista();
    expect(fichas()).toEqual([]);
  });

  const painel = () => document.querySelector(".medicao-recolhe") as HTMLDetailsElement;
  const recusados = () => within(painel()).queryAllByRole("alert").map(x => x.querySelector(".k-anexo-arquivo__nome")?.textContent);

  // o painel fechava com o primeiro que entrasse, e o outro recusado ficava dentro dele, sem ninguém saber
  it("dois recusados: quando um entra na segunda tentativa, o painel segue aberto com o outro; sem nenhum, fecha", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("ART.pdf"), pdf("relatório.pdf"));
    const ocupado = new ApiErro(503, "Banco de dados ocupado: tente de novo em instantes");
    for (const i of [0, 1]) await act(async () => pedidos[i].recusar(ocupado));
    expect(recusados()).toEqual(["ART.pdf", "relatório.pdf"]);
    fireEvent.click(within(painel()).getAllByRole("button", { name: "Tentar novamente" })[0]);
    await act(async () => pedidos[2].responder({}));
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
    expect([painel().open, recusados()]).toEqual([true, ["relatório.pdf"]]);
    fireEvent.click(within(painel()).getByRole("button", { name: "Tentar novamente" }));
    await act(async () => pedidos[3].responder({}));
    await waitFor(() => expect(painel().open).toBe(false));
  });

  it("a recusa que chega com o painel fechado o abre: o motivo só existe ali", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("ART.pdf"));
    fireEvent.click(painel().querySelector("summary")!);
    await act(() => new Promise<void>(r => { setTimeout(r); }));
    expect(painel().open).toBe(false);
    await act(async () => pedidos[0].recusar(new ApiErro(415, "O PDF está protegido por senha")));
    expect(painel().open).toBe(true);
    expect(within(painel()).getByRole("alert").textContent).toContain("O PDF está protegido por senha");
  });

  it("soltos juntos um PDF e uma foto: o PDF sobe, e só a foto é recusada, pelo nome", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("relatório.pdf"), new File(["x"], "foto.jpg", { type: "image/jpeg" }));
    expect(screen.getByText("Somente PDF ou .zip: foto.jpg")).toBeTruthy();
    expect(pedidos.map(p => p.nome)).toEqual(["relatório.pdf"]);
    await act(async () => pedidos[0].responder({}));
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
    expect(painel().open).toBe(true);                    // com o que diz da foto
  });

  it("o documento solto enquanto a outra nota se junta espera: iria para o envio que o servidor acabou de trocar", async () => {
    responder(det());
    const pedidos = pedidosDeArquivo();
    montar({ outras: [OUTRA], recarregarEnvios: () => new Promise(() => {}) });
    fireEvent.click(await screen.findByText("Anexar documento ou link do OneDrive"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Juntar 11ª medição neste e-mail" })); });
    await act(() => new Promise<void>(r => { setTimeout(r); }));
    fireEvent.change(painel().querySelector('input[type="file"]')!, { target: { files: [pdf("fotos.pdf")] } });
    expect(pedidos).toHaveLength(0);
    expect(screen.getByText("Espere a outra nota entrar neste e-mail e solte de novo: fotos.pdf")).toBeTruthy();
  });

  it("o documento solto enquanto outro sobe entra na fila, sem se perder", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("a.pdf"));
    fireEvent.change(document.querySelector('.medicao-recolhe input[type="file"]')!, { target: { files: [pdf("b.zip")] } });
    expect(pedidos).toHaveLength(1);
    await demorar();
    expect(fichas()).toEqual(["a.pdfEnviando…", "b.zipNa fila"]);
    await act(async () => pedidos[0].responder({}));
    expect(pedidos.map(p => p.nome)).toEqual(["a.pdf", "b.zip"]);
    await act(async () => pedidos[1].responder({}));
    expect(await screen.findByText("2 documentos anexados.")).toBeTruthy();
  });

  it("a conexão que cai com o documento já entregue: pede para conferir e lê o e-mail de novo", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [PRONTO] });
    await soltarDocumentos(pdf("fotos.pdf"));
    act(() => pedidos[0].progresso({ enviados: 10, total: 10 }));
    const antes = api.mock.calls.filter(c => c[0] === "/api/notas/envio/7").length;
    await act(async () => pedidos[0].recusar(new ApiErro(0, "Sem conexão com o servidor.")));
    expect(screen.getByRole("alert").textContent).toContain("Confira se ele entrou antes de enviar novamente.");
    expect(api.mock.calls.filter(c => c[0] === "/api/notas/envio/7")).toHaveLength(antes + 1);
  });

  const OUTRA: Envio = { ...ENVIO, chave: "c1:m12", medicao_ids: [12], descricao: "11ª medição", valor_centavos: 51230000,
    notas: [{ numero: "2302", natureza: "execucao", valor_centavos: 51230000 }] };
  it("enquanto um documento sobe, Juntar espera: o e-mail juntado é outro, e o documento ficaria no de antes", async () => {
    responder(det());
    const pedidos = pedidosDeArquivo();
    montar({ outras: [OUTRA] });
    await soltarDocumentos(pdf("diario.pdf"));
    const juntar = () => screen.getByRole("button", { name: "Juntar 11ª medição neste e-mail" }) as HTMLButtonElement;
    expect(juntar().disabled).toBe(true);
    await act(async () => pedidos[0].responder({ id: 3 }));
    expect(juntar().disabled).toBe(false);
  });

  it("a outra nota desta obra ainda não enviada aparece logo de saída e se junta ao e-mail", async () => {
    responder(det());
    const { recarregarEnvios } = montar({ outras: [OUTRA] });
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

  it("outro nº de ofício com a carta do colega já assinada: a recusa diz de quem é, e descartar é um segundo clique", async () => {
    const semEnvio: Envio = { ...PRONTO, familia: "mtpar", orgao: "MTPAR", protocolo_id: null };
    const motivo = "O ofício CT-073/2026 já tem a carta assinada, anexada por engenharia em 20/12/2026. Continuar descarta essa carta";
    const corpos: Record<string, unknown>[] = [];
    responder(null, (caminho, opts) => {
      if (caminho !== "/api/notas/envio/iniciar") return undefined;
      const corpo = JSON.parse(String(opts!.body));
      corpos.push(corpo);
      return corpo.descartar_carta ? { protocolo_id: 8 } : new ApiErro(409, motivo, { codigo: "CARTA_PRONTA", mensagem: motivo });
    });
    const { recarregarEnvios } = montar({ envios: [semEnvio] });
    fireEvent.change(await screen.findByRole("textbox", { name: /Nº do ofício/ }), { target: { value: "074" } });
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    expect((await screen.findByRole("alert")).textContent).toContain(motivo);
    expect(corpos).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Abrir esse envio" }));
    await waitFor(() => expect(recarregarEnvios).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Descartar a carta" }));
    await waitFor(() => expect(corpos.at(-1)).toMatchObject({ numero_oficio: "074", descartar_carta: true }));
  });

  it("enquanto o e-mail se monta, o nº do ofício fica preso: a mudança do meio se perderia calada", async () => {
    responder(null, caminho => (caminho === "/api/notas/envio/iniciar" ? new Promise(() => {}) as never : undefined));
    montar({ envios: [{ ...ENVIO, familia: "mtpar", protocolo_id: null }] });
    const campo = await screen.findByRole("textbox", { name: /Nº do ofício/ });
    fireEvent.change(campo, { target: { value: "074" } });
    expect(campo.matches(":disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    await waitFor(() => expect(campo.matches(":disabled")).toBe(true));
  });

  it("o link que não se sabe se saiu do e-mail: a frase fala em link", async () => {
    let fora = false;
    responder(null, caminho => {
      if (caminho.endsWith("/remover")) { fora = true; return new ApiErro(0, "Sem conexão com o servidor."); }
      if (fora) return new ApiErro(0, "Sem conexão com o servidor.");
      return caminho === "/api/notas/envio/7" ? det({ previa: { ...det().previa, links: [{ id: 4, nome: "Fotos", url: "https://exemplo.sharepoint.com/f" }] } }) : undefined;
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Remover Fotos do e-mail" }));
    expect(await screen.findByText("Não foi possível confirmar se o link foi removido. Sem conexão com o servidor.")).toBeTruthy();
  });

  it("o nº digitado se esquece quando o envio nasce ou se abre; o registro por fora leva o nº da carta, e não o recusado", async () => {
    const semEnvio: Envio = { ...PRONTO, familia: "mtpar", orgao: "MTPAR", protocolo_id: null };
    responder(det({ pendencias: [], envio: PRONTO, situacao_protocolo: "montado", carta: { oficio: "CT-073-EX-2026", paginas: ["Carta"] } }), (caminho, opts) => {
      if (caminho !== "/api/notas/envio/iniciar") return undefined;
      return JSON.parse(String(opts!.body)).numero_oficio === "073" ? { protocolo_id: 7 } : new ApiErro(409, "O ofício CT-073-EX-2026 já tem a carta montada", { codigo: "CARTA_PRONTA" });
    });
    const passo = (e: Envio) => (
      <EnvioNotaTa envios={[e]} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={() => Promise.resolve()} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    const { rerender } = render(passo(semEnvio), { wrapper: ProvedorMensagens });
    const digitar = async (n: string) => {
      fireEvent.change(await screen.findByRole("textbox", { name: /Nº do ofício/ }), { target: { value: n } });
      expect(recarregarPergunta()).toBe(true);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" })); });
    };
    await digitar("074");
    fireEvent.click(await screen.findByRole("button", { name: "Abrir esse envio" }));
    rerender(passo({ ...semEnvio, protocolo_id: 7 }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const janela = within(await screen.findByRole("dialog", { name: "Registrar envio externo" }));
    expect((janela.getByLabelText(/^Nº do ofício/) as HTMLInputElement).value).toBe("CT-073-EX-2026");
    expect(recarregarPergunta()).toBe(false);
    cleanup();
    // o que nasce daqui, com a pessoa ja' em outra pagina quando a lista volta
    const tela = render(passo(semEnvio), { wrapper: ProvedorMensagens });
    await digitar("073");
    tela.unmount();
    expect(recarregarPergunta()).toBe(false);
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

  // #1080 (A21, A23): quem so' registra o que ja' saiu por fora nao precisa montar o e-mail; o nº digitado vai junto
  it("órgão que pede ofício: Registrar envio externo à vista antes do e-mail, com o nº do ofício já preenchido", async () => {
    responder(det());
    montar({ envios: [{ ...ENVIO, familia: "mtpar", orgao: "MT-PAR", protocolo_id: null }] });
    fireEvent.change(await screen.findByRole("textbox", { name: /^Nº do ofício/ }), { target: { value: "306/2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar envio externo" }));
    const janela = await screen.findByRole("dialog", { name: "Registrar envio externo" });
    expect((within(janela).getByLabelText(/^Nº do ofício/) as HTMLInputElement).value).toBe("306/2026");
    expect(api.mock.calls.filter(c => c[0] === "/api/notas/envio/iniciar")).toHaveLength(0);
  });

  const comCarta = (estado: string) => det({ pendencias: [], situacao_protocolo: estado, carta: { oficio: "EX", paginas: ["Carta"] },
    previa: { ...det().previa, anexos: [{ origem: "pacote", nome: "Carta.pdf", tamanho: 1000, sha256: "a".repeat(64) }] } });

  it("remove só a carta do e-mail aberto, preserva o texto editado e oferece Desfazer", async () => {
    let assinada = true;
    const remover = "/api/protocolos/9/assinado/remover";
    responder(comCarta("assinado"), caminho => {
      if (caminho === remover) { assinada = false; return { remocao_id: 14 }; }
      if (caminho === "/api/protocolos/9/assinado/14/desfazer-remocao") { assinada = true; return {}; }
      if (caminho === "/api/notas/envio/9") return comCarta(assinada ? "assinado" : "montado");
    });
    const reajuste: Envio = { ...PRONTO, chave: "c1:m11", medicao_ids: [11], protocolo_id: 9, familia: "mtpar",
      notas: PRONTO.notas.map(n => ({ ...n, natureza: "reajuste" })) };
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }, reajuste] });
    const botao = { name: "Remover Carta.pdf do e-mail" };
    expect(await screen.findByRole("button", botao)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Reajuste/ }));
    const tirar = await screen.findByRole("button", botao);
    fireEvent.change(screen.getByLabelText("Assunto"), { target: { value: "Assunto editado" } });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      fireEvent.click(tirar);
      expect(confirmar).toHaveBeenCalledWith(expect.stringContaining("texto editado"));
      expect(api.mock.calls.some(([url]) => url === remover)).toBe(false);
      fireEvent.click(tirar);
      expect(await screen.findByText("Libera depois de anexar o assinado.")).toBeTruthy();
      expect(api).toHaveBeenCalledWith(remover, { method: "POST", body: JSON.stringify({ sha256: "a".repeat(64) }) });
      expect(screen.queryByRole("button", botao)).toBeNull();
      expect(screen.queryByTitle("Carta.pdf")).toBeNull();
      expect(screen.getByText(/Arraste a carta assinada/)).toBeTruthy();
      expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Assunto editado");
      fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
      expect(await screen.findByRole("button", botao)).toBeTruthy();
      expect(api.mock.calls.some(([url]) => url === "/api/protocolos/7/assinado/remover")).toBe(false);
    } finally { confirmar.mockRestore(); }
  });

  it.each(["enviado", "descartado"])("com o protocolo %s não se oferece remover a carta", async estado => {
    responder(comCarta(estado));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    await screen.findByTitle("Carta.pdf");
    expect(screen.queryByRole("button", { name: "Remover Carta.pdf do e-mail" })).toBeNull();
  });

  it("com carta, Enviar só libera depois do assinado; a carta assinada volta pela área de soltar", async () => {
    responder(det({ pendencias: [], situacao_protocolo: "montado", carta: { oficio: "362/2026", paginas: ["Carta"] } }));
    apiForm.mockResolvedValue({ conferencia: { situacao: "conferindo" } });
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    const enviar = await screen.findByRole("button", { name: "Enviar a nota" });
    expect(enviar.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Libera depois de anexar o assinado.")).toBeTruthy();
    fireEvent.click(enviar);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "Baixar para assinar" }).getAttribute("href")).toMatch(/^\/api\/protocolos\/7\/pacote\?v=\d+$/);
    expect(screen.getByText(/Arraste a carta assinada/)).toBeTruthy();
  });

  it("o nº do ofício digitado errado se troca com o e-mail já montado; o nº já usado avisa enquanto se digita", async () => {
    const MTPAR = { ...PRONTO, familia: "mtpar" };
    responder(det({ situacao_protocolo: "assinado", pendencias: ["Ofício CT-060-EX-2026 já usado em protocolo 15"],
      pendencias_itens: [{ codigo: "oficio_repetido", mensagem: "Ofício CT-060-EX-2026 já usado em protocolo 15" }],
      carta: { oficio: "CT/060/EX/2026", paginas: ["Carta"], conferencia: { situacao: "terminou", ok: true, avisos: [] } } }),
    c => (c.startsWith("/api/notas/envio/numero?") ? { numero_oficio: "CT-080-EX-2026", na_carta: "CT/080/EX/2026", usos: ["protocolo 9 (Obra Beta)"] }
      : c === "/api/protocolos/7/numero-oficio" ? { numero_oficio: "CT-080-EX-2026" } : undefined));
    montar({ envios: [MTPAR] });
    // o repetido fica à vista no passo, e não só na janela de confirmação
    expect((await screen.findByText("Ofício CT-060-EX-2026 já usado em protocolo 15")).closest(".k-aviso")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trocar o nº" }));
    const campo = screen.getByRole("textbox", { name: /^Nº do ofício/ }) as HTMLInputElement;
    expect(campo.value).toBe("CT/060/EX/2026");
    expect(haRascunho()).toBe(false);
    expect(screen.getByText("A carta assinada deixa de valer: ela leva o nº de antes.")).toBeTruthy();
    fireEvent.change(campo, { target: { value: "080" } });
    expect(await screen.findByText("Nº CT/080/EX/2026 já usado")).toBeTruthy();
    expect(screen.getByText("protocolo 9 (Obra Beta)")).toBeTruthy();
    expect(haRascunho()).toBe(true);           // trocar de passo pergunta
    fireEvent.click(screen.getByRole("button", { name: "Salvar o nº" }));
    expect(await screen.findByText("Nº do ofício trocado.")).toBeTruthy();
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/7/numero-oficio")![1].body)).toEqual({ numero_oficio: "080" });
    expect(screen.queryByRole("textbox", { name: /^Nº do ofício/ })).toBeNull();
  });

  it("a carta assinada do nº de antes é recusada, e a página passa a mostrar o nº de agora", async () => {
    const MUDOU = "A carta mudou depois de baixada: monte de novo e assine a de agora";
    let trocado = false;
    apiForm.mockImplementation(async () => { trocado = true; throw new ApiErro(422, MUDOU); });
    responder(null, c => (c === "/api/notas/envio/7" ? det({ situacao_protocolo: trocado ? "rascunho" : "montado",
      carta: { oficio: trocado ? "CT/096/EX/2026" : "CT/095/EX/2026", paginas: ["Carta"] } }) : undefined));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    expect(await screen.findByText(/CT\/095\/EX\/2026/)).toBeTruthy();
    fireEvent.drop(document.querySelector(".k-soltar")!, { dataTransfer: { files: [new File(["%PDF"], "assinada.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText(MUDOU)).toBeTruthy();
    expect(await screen.findByText(/CT\/096\/EX\/2026/)).toBeTruthy();
    expect(screen.getByText(MUDOU)).toBeTruthy();
    // montada a de agora, a assinada da de antes sai da ficha: "Tentar novamente" a poria nela
    trocado = false;
    fireEvent.click(screen.getByRole("button", { name: "Montar a carta" }));
    expect(await screen.findByText("Carta montada.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(MUDOU)).toBeNull());
    expect(screen.queryByText("assinada.pdf")).toBeNull();
  });

  it("antes de montar o e-mail, o nº do ofício já usado avisa junto do campo", async () => {
    responder(det(), c => (c.startsWith("/api/notas/envio/numero?")
      ? { numero_oficio: "CT-070-EX-2026", na_carta: "CT/070/EX/2026", usos: ["carta da 3ª Medição (Obra Beta)"] } : undefined));
    montar({ envios: [{ ...ENVIO, familia: "mtpar", orgao: "MT-PAR", protocolo_id: null }] });
    const campo = await screen.findByRole("textbox", { name: /^Nº do ofício/ });
    fireEvent.change(campo, { target: { value: "070" } });
    expect(await screen.findByText("Nº CT/070/EX/2026 já usado")).toBeTruthy();
    fireEvent.change(campo, { target: { value: "071" } });
    expect(screen.queryByText("Nº CT/070/EX/2026 já usado")).toBeNull();       // o aviso é do nº de antes
  });

  const MONTADA = () => det({ pendencias: [], situacao_protocolo: "montado", carta: { oficio: "CT/080/EX/2026", paginas: ["Carta"] } });

  it("Baixar para assinar: “Baixando…” no clique, um pedido só, e no fim o nome que o servidor deu", async () => {
    responder(MONTADA());
    let chegar: (nome: string) => void = () => {};
    baixarArquivo.mockImplementation(() => new Promise(r => { chegar = r; }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("link", { name: "Baixar para assinar" }));
    const botao = screen.getByRole("link", { name: "Baixando…" });
    fireEvent.click(botao);
    expect(baixarArquivo.mock.calls.map(c => c.slice(0, 2))).toEqual([[expect.stringMatching(/^\/api\/protocolos\/7\/pacote\?/), "Ofício CT-080-EX-2026.pdf"]]);
    // o link da carta, ao lado, e' outro pedido: continua com o nome dele
    expect(screen.getByRole("link", { name: "Ofício CT-080-EX-2026.pdf" })).toBeTruthy();
    chegar("CT-080-EX-2026 - Obra Própria.pdf");
    expect(await screen.findByText("Baixado: CT-080-EX-2026 - Obra Própria.pdf")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar para assinar" })).toBeTruthy();
  });

  // o navegador guarda o PDF do endereco e o entregava de novo: a pessoa montava outra carta, baixava e assinava a velha
  it("montada de novo, a carta se baixa de um endereço novo, e não do que o navegador guardou", async () => {
    let remontar = true;
    responder(null, caminho => {
      if (caminho === "/api/protocolos/7/montar") { remontar = false; return {}; }
      return caminho === "/api/notas/envio/7" ? { ...MONTADA(), remontar } : undefined;
    });
    const endereco = () => ["Baixar para assinar", "Ofício CT-080-EX-2026.pdf"].map(name => screen.getByRole("link", { name }).getAttribute("href"));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Montar novamente" }));
    const [velho] = endereco();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Montar/ })).toBeNull());
    expect(endereco()[0]).not.toBe(velho);
    expect(endereco()[1]).toBe(endereco()[0]);
  });

  it("a carta que o servidor recusa não troca a página: o motivo e o Tentar novamente ficam embaixo do botão", async () => {
    responder(MONTADA());
    baixarArquivo.mockRejectedValue(new ApiErro(404, "Arquivo não encontrado"));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    const botao = await screen.findByRole("link", { name: "Baixar para assinar" });
    expect(fireEvent.click(botao)).toBe(false);                       // o navegador nao segue o endereco
    const falha = await within(screen.getByTestId("email")).findByRole("alert");
    expect(falha.textContent).toContain("Não foi possível baixar. Arquivo não encontrado.");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(baixarArquivo).toHaveBeenCalledTimes(2);
    // o link com o nome da carta, no meio dos dados, responde pela mensagem
    fireEvent.click(screen.getByRole("link", { name: "Ofício CT-080-EX-2026.pdf" }));
    expect(await screen.findByText("Não foi possível baixar Ofício CT-080-EX-2026.pdf")).toBeTruthy();
  });

  it("#1090: a data da carta vai na montagem quando não é hoje; hoje não manda nada", async () => {
    responder(det({ pendencias: [], carta: { oficio: "362/2026", paginas: ["Carta"] } }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    const campo = await screen.findByLabelText(/Data da carta/) as HTMLInputElement;
    expect(campo.value).toBe(hojeLocal());
    expect(campo.max).toBe(hojeLocal());
    fireEvent.click(screen.getByRole("button", { name: "Montar a carta" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/7/montar")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/7/montar")![1].body)).toEqual({ refazer_texto: true });
    api.mockClear();
    fireEvent.change(campo, { target: { value: "2026-12-14" } });
    fireEvent.click(screen.getByRole("button", { name: "Montar a carta" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/7/montar")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/protocolos/7/montar")![1].body))
      .toEqual({ refazer_texto: true, data: "2026-12-14" });
  });

  it("montar de novo relê a situação do envio: o bloqueio de antes sai sem recarregar a página", async () => {
    let montada = false;
    responder(det(), (caminho) => {
      if (caminho === "/api/protocolos/7/montar") { montada = true; return { ok: true }; }
      if (caminho !== "/api/notas/envio/7") return undefined;
      return det({ pendencias: [], bloqueio: montada ? null : "As certidões escolhidas mudaram: monte o pacote de novo",
        remontar: !montada, remontar_liberado: !montada,
        carta: { oficio: "362/2026", paginas: ["Carta"], montado: true, assinado: true } });
    });
    const SOLTO: Envio = { ...PRONTO, familia: "mtpar" };
    const PRESO: Envio = { ...SOLTO, situacao: "bloqueado", aviso: "Pacote com as certidões de antes: monte de novo" };
    const props = { envios: [PRESO] } as Props;
    const recarregarEnvios = vi.fn(async () => { props.envios = [montada ? SOLTO : PRESO]; desenhar(); });
    const tela = () => (
      <EnvioNotaTa envios={props.envios!} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios}
        aoAnexarItem={() => {}} aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>
        {(email, anexos) => <>{email}{anexos}</>}
      </EnvioNotaTa>);
    const r = render(tela());
    const desenhar = () => r.rerender(tela());
    expect(await screen.findByText("Envio bloqueado.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Montar novamente" }));
    expect(await screen.findByRole("button", { name: "Enviar a nota" })).toBeTruthy();
    expect(screen.queryByText("Envio bloqueado.")).toBeNull();
  });

  it("#1090: montar de novo começa na data da última montagem, não em hoje", async () => {
    responder(det({ pendencias: [], remontar: true, situacao_protocolo: "montado",
      carta: { oficio: "362/2026", paginas: ["Carta"], data: "2026-12-14" } }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    await waitFor(() => expect((screen.getByLabelText(/Data da carta/) as HTMLInputElement).value).toBe("2026-12-14"));
  });

  // o bloqueio vem do envio aberto e da lista de envios: as duas leituras se renovam juntas
  function comListaDoServidor(motivo: string) {
    const servidor = { bloqueado: true };
    const carta = { oficio: "362/2026", paginas: ["Carta"] };
    const cert = { chave: "1:cnd_federal", entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "cnd_federal", rotulo: "CND Federal",
      certidao_id: 5, emissao: "2026-12-01", validade: "2027-06-01", situacao: "ok", exigida: true, sem_arquivo: false };
    api.mockImplementation((caminho: string) => {
      if (caminho === "/api/protocolos/7/montar" || caminho === "/api/notas/envio/7/certidoes") { servidor.bloqueado = false; return Promise.resolve({}); }
      if (caminho === "/api/notas/envio/7") {
        return Promise.resolve(det({ pendencias: [], situacao_protocolo: "assinado", carta, bloqueio: servidor.bloqueado ? motivo : null,
          remontar: servidor.bloqueado, remontar_liberado: servidor.bloqueado,
          certidoes: servidor.bloqueado ? [] : [cert.chave], certidoes_oferecidas: [{ ...cert, marcada: !servidor.bloqueado }] }));
      }
      return Promise.resolve([]);
    });
    const lista = (): Envio[] => [{ ...PRONTO, familia: "mtpar", ...(servidor.bloqueado ? { situacao: "bloqueado", aviso: motivo } : {}) }];
    function Pagina() {
      const [envios, setEnvios] = useState(lista);
      return (
        <EnvioNotaTa envios={envios} medicaoId={10} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={async () => setEnvios(lista())}
          aoAnexarItem={() => {}} aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>
          {(email, anexos) => <><div>{email}</div><div>{anexos}</div></>}
        </EnvioNotaTa>
      );
    }
    render(<Pagina />);
  }

  it("Montar novamente resolve o bloqueio na hora, sem recarregar a página", async () => {
    comListaDoServidor("Pacote com as notas de antes: monte de novo");
    expect((await screen.findByRole("button", { name: "Envio bloqueado" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "Montar novamente" }));
    expect((await screen.findByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Envio bloqueado.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Montar novamente" })).toBeNull();
  });

  it("voltar a escolha das certidões à da carta resolve o bloqueio na hora", async () => {
    comListaDoServidor("Pacote com as certidões de antes: monte de novo");
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /CND Federal/ }));
    expect(await screen.findByRole("button", { name: "Enviar a nota" })).toBeTruthy();
    expect(screen.queryByText("Envio bloqueado.")).toBeNull();
  });

  const soltarCarta = async (...arquivos: File[]) => {
    await screen.findByText(/Arraste a carta assinada/);
    fireEvent.change(document.querySelector(".k-soltar--linha input[type=file]") as HTMLInputElement, { target: { files: arquivos } });
  };

  it("#1090: a carta assinada mostra o andamento na ficha dela; duas soltas juntas são recusadas, sem descartar uma", async () => {
    responder(MONTADA());
    const pedidos = pedidosDeArquivo();
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    await soltarCarta(pdf("medicao.pdf"), pdf("reajuste.pdf"));
    expect(await screen.findByText("Solte uma carta assinada por vez.")).toBeTruthy();
    expect(pedidos).toHaveLength(0);
    await soltarCarta(pdf("medicao.pdf"));
    expect(pedidos.map(p => [p.caminho, p.nome])).toEqual([["/api/protocolos/7/assinado", "medicao.pdf"]]);
    const ficha = () => screen.getByText("medicao.pdf", { selector: ".k-anexo-arquivo__nome" }).closest(".k-anexo-arquivo")!.textContent;
    await demorar();
    expect(ficha()).toContain("Enviando…");
    expect(screen.queryByText("Solte uma carta assinada por vez.")).toBeNull();
    act(() => pedidos[0].progresso({ enviados: 800, total: 800 }));
    expect(ficha()).toContain("Conferindo…");
    // outra solta no meio nao toma o lugar da que sobe, nem some calada
    await soltarCarta(pdf("outra.pdf"));
    expect(screen.getByText("Espere a carta que está subindo.")).toBeTruthy();
    expect(pedidos).toHaveLength(1);
    const antes = lidos();
    await act(async () => pedidos[0].responder({ conferencia: { situacao: "conferindo" } }));
    expect(screen.getByText("Carta assinada anexada.").closest("[role=status]")!.textContent).toContain("medicao.pdf");
    expect(screen.queryByText("Espere a carta que está subindo.")).toBeNull();
    expect(lidos()).toBe(antes + 1);
  });

  it("a carta assinada recusada fica na ficha, com o motivo e o Tentar novamente; a que não é PDF nem sobe", async () => {
    responder(det({ pendencias: [], situacao_protocolo: "montado", remontar: true, carta: { oficio: "CT/080/EX/2026", paginas: ["Carta"] } }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    await soltarCarta(new File(["x"], "carta.docx"));
    expect(screen.getByText("Somente PDF: carta.docx")).toBeTruthy();
    expect(pedidos).toHaveLength(0);
    await soltarCarta(pdf("carta.pdf"));
    // montar de novo no meio faria o servidor recusar a que sobe
    expect((screen.getByRole("button", { name: "Montar novamente" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => pedidos[0].recusar(new ApiErro(422, "O assinado não traz a FRC nº 43 vigente")));
    const recusada = screen.getByRole("alert");
    expect(recusada.textContent).toContain("carta.pdf");
    expect(recusada.textContent).toContain("O assinado não traz a FRC nº 43 vigente");
    fireEvent.click(within(recusada).getByRole("button", { name: "Tentar novamente" }));
    expect(pedidos.map(p => p.nome)).toEqual(["carta.pdf", "carta.pdf"]);
  });

  it("carta assinada (issue #956, parte B): o selo da conferência em segundo plano, relida até terminar; Divergente diz o porquê", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const carta = (conferencia: unknown) => det({ pendencias: [], situacao_protocolo: "assinado",
        carta: { oficio: "362/2026", paginas: ["Carta"], conferencia } });
      let vez = 0;
      const AVISO = "Página 1 sem a assinatura na âncora da diretoria.";
      responder(null, caminho => caminho === "/api/notas/envio/7"
        ? (vez++ === 0 ? carta({ situacao: "conferindo" })
          : carta({ situacao: "terminou", ok: false, avisos: [{ codigo: "ancora_sem_assinatura", mensagem: AVISO }] }))
        : undefined);
      montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
      expect(await screen.findByText("Conferindo")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Tentar novamente/ })).toBeNull();
      await vi.advanceTimersByTimeAsync(3100);
      expect(await screen.findByText("Divergente")).toBeTruthy();
      expect(screen.getByText(AVISO)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Tentar novamente/ })).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("a releitura da conferência que falha mostra a falha e segue tentando, sem ficar presa em Conferindo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const carta = (conferencia: unknown) => det({ pendencias: [], situacao_protocolo: "assinado",
        carta: { oficio: "362/2026", paginas: ["Carta"], conferencia } });
      let vez = 0;
      responder(null, caminho => {
        if (caminho !== "/api/notas/envio/7") return undefined;
        vez += 1;
        if (vez === 1) return carta({ situacao: "conferindo" });
        if (vez === 2) return new ApiErro(502, "Servidor reiniciando");
        return carta({ situacao: "terminou", ok: true, avisos: [] });
      });
      montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
      expect(await screen.findByText("Conferindo")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3100);
      expect(await screen.findByText("Servidor reiniciando")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3100);
      expect(await screen.findByText("Conferida")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("a conferência que não terminou: Não conferida e Tentar novamente, que pede outra rodada ao servidor", async () => {
    responder(det({ pendencias: [], situacao_protocolo: "assinado",
      carta: { oficio: "362/2026", paginas: ["Carta"], conferencia: { situacao: "nao_terminou", motivo: "parou" } } }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    expect(await screen.findByText("Não conferida")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente a conferência da carta assinada" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/protocolos/7/conferir"
      && (c[1] as RequestInit).method === "POST")).toBe(true));
  });

  it("MTPAR com duas notas: os dois ofícios, uma carta por NF, no mesmo e-mail", async () => {
    responder(det({ pendencias: [], situacao_protocolo: "montado", carta: { oficio: "301/2026 e 302/2026", paginas: [],
      cartas: [{ numero_oficio: "CT-301-LT-2026", na_carta: "CT/301/LT/2026", nf: "9100" },
        { numero_oficio: "CT-302-LT-2026", na_carta: "CT/302/LT/2026", nf: "9101" }] } }));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    expect(await screen.findByText("Ofícios")).toBeTruthy();
    expect(screen.getByText("301/2026 e 302/2026")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ofício CT-301-LT-2026 e CT-302-LT-2026.pdf" })).toBeTruthy();
  });

  it("na confirmação, a conferência que roda ou não terminou fica em Carta assinada, não em Falta", async () => {
    const ITENS = [{ codigo: "carta_conferindo", mensagem: "A conferência da assinatura ainda está rodando" }];
    responder(det({ pendencias: ITENS.map(x => x.mensagem), pendencias_itens: ITENS, vencidas: [] }));
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    const janela = within(confirmacao());
    expect(janela.queryByRole("group", { name: "Falta" })).toBeNull();
    expect(within(janela.getByRole("group", { name: "Carta assinada" })).getByText(ITENS[0].mensagem)).toBeTruthy();
  });

  // uma acao por vez, cada uma com o andamento no proprio botao: antes todas giravam o "Enviar a nota", como se o e-mail
  // estivesse saindo, e a recusa ia para o alto do passo, fora da vista
  it("montar a carta: “Montando…” no botão dela, o Enviar parado, e no fim “Carta montada.”; a recusa fica na carta", async () => {
    let responde: (v: unknown) => void = () => {}, vez = 0;
    responder(det({ pendencias: [], extras: [], carta: { oficio: "362/2026", paginas: ["Carta"] } }), caminho => {
      if (caminho !== "/api/protocolos/7/montar") return undefined;
      vez += 1;
      return vez === 1 ? new ApiErro(422, "Falta a certidão federal") : new Promise(r => { responde = r; });
    });
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Montar a carta" }));
    const recusa = await screen.findByText("Falta a certidão federal");
    expect(recusa.compareDocumentPosition(screen.getByRole("article", { name: "E-mail ao órgão" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recusa.compareDocumentPosition(screen.getByRole("button", { name: "Montar a carta" })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Montar a carta" }));
    const botao = await screen.findByRole("button", { name: "Montando…" });
    expect(botao.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("Falta a certidão federal")).toBeNull();
    expect(document.querySelectorAll("[aria-busy=true]")).toHaveLength(1);
    responde({});
    expect(await screen.findByText("Carta montada.")).toBeTruthy();
  });

  it("a carta montada com a data de outro ano diz o nº que passou a ter", async () => {
    responder(det({ pendencias: [], carta: { oficio: "CT/480/EX/2027", paginas: ["Carta"] } }), caminho =>
      (caminho === "/api/protocolos/7/montar" ? { numero_oficio: "CT-480-EX-2026", numero_mudou: true } : undefined));
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Montar a carta" }));
    expect(await screen.findByText("Nº CT-480-EX-2026, com o ano da data da carta.")).toBeTruthy();
  });

  it("a carta não se monta no meio da gravação das certidões: sairia com a escolha de antes", async () => {
    const servidor = escolhaNoServidor(["1:federal"], { carta: { oficio: "362/2026", paginas: ["Carta"] } });
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Escolher as certidões" }));
    const montarCarta = () => screen.getByRole("button", { name: "Montar a carta" }) as HTMLButtonElement;
    fireEvent.click(caixa(/CND Estadual/));
    expect(montarCarta().disabled).toBe(true);
    await act(async () => servidor.posts[0].aceitar());
    expect(montarCarta().disabled).toBe(false);
  });

  it("a carta assinada solta enquanto a nova é montada não sobe: é a da carta de antes, e a montagem a apagaria", async () => {
    let responde: (v: unknown) => void = () => {};
    responder({ ...MONTADA(), remontar: true }, c => (c.endsWith("/montar") ? new Promise(r => { responde = r; }) : undefined));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [{ ...PRONTO, familia: "mtpar" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Montar novamente" }));
    await soltarCarta(pdf("assinada.pdf"));
    expect(pedidos).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toBe("Espere a carta nova, que está sendo montada.");
    await act(async () => responde({}));
    expect(screen.queryByRole("alert")).toBeNull();
    await soltarCarta(pdf("assinada.pdf"));
    expect(pedidos).toHaveLength(1);
  });

  it("a ação rápida não pisca o Enviar a nota nem muda a largura dele; a que demora o deixa parado, com o porquê", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const respostas: (() => void)[] = [];
      responder(null, caminho => (caminho === "/api/notas/envio/7" ? COM_DOCUMENTO(true)
        : caminho.endsWith("/links") ? new Promise(ok => { respostas.push(() => ok({})); }) : undefined));
      montar({ envios: [PRONTO] });
      const enviar = await screen.findByRole("button", { name: "Enviar a nota" }), fora = screen.getByRole("button", { name: "Registrar envio externo" }) as HTMLButtonElement;
      fireEvent.click(screen.getByText("Anexar documento ou link do OneDrive"));
      const adicionar = () => {
        fireEvent.change(screen.getByLabelText("Nome do arquivo"), { target: { value: "Diário" } });
        fireEvent.change(screen.getByLabelText("Link do OneDrive"), { target: { value: "https://exemplo.com.br/f" } });
        fireEvent.click(screen.getByRole("button", { name: "Adicionar link" }));
      };
      const parado = () => [enviar.isConnected, enviar.getAttribute("aria-disabled"), fora.disabled];
      adicionar();
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(parado()).toEqual([true, null, false]);
      // clicado nesse meio tempo, a janela abre e espera o e-mail ficar pronto
      fireEvent.click(enviar);
      expect((within(confirmacao()).getByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => respostas[0]());
      await waitFor(() => expect((within(confirmacao()).getByRole("button", { name: "Enviar a nota" }) as HTMLButtonElement).disabled).toBe(false));
      expect(parado()).toEqual([true, null, false]);
      fireEvent.click(within(confirmacao()).getByRole("button", { name: "Voltar para o e-mail" }));
      adicionar();
      await act(() => vi.advanceTimersByTimeAsync(350));
      expect(parado()).toEqual([true, "true", true]);          // o mesmo botao, no mesmo lugar
      expect(screen.getByText("O e-mail está sendo atualizado")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  // o segundo clique caia no X do anexo que subiu para o lugar do removido; por meio segundo, nenhum clique valia
  it("depois de remover um anexo, o X do seguinte vale na hora, menos para o que sobrou de um clique duplo", async () => {
      const nomes = new Map([[3, "fotos.pdf"], [4, "ART.pdf"]]);
      responder(null, caminho => {
        if (caminho === "/api/notas/envio/7") {
          const extras = [...nomes].map(([id, nome]) => ({ id, nome, tamanho: 9 }));
          return det({ pendencias: [], envio: PRONTO, extras, previa: { ...det().previa, anexos: [...det().previa.anexos, ...extras.map(x => ({ ...x, origem: "anexo" }))] } });
        }
        const id = /pecas\/(\d+)\/remover$/.exec(caminho);
        if (id) nomes.delete(Number(id[1]));
        return id ? {} : undefined;
      });
      montar({ envios: [PRONTO] });
      const removidos = () => api.mock.calls.filter(c => String(c[0]).endsWith("/remover")).map(c => c[0]);
      const primeiro = await screen.findByRole("button", { name: "Remover fotos.pdf do e-mail" });
      await act(async () => { fireEvent.click(primeiro); });
      const seguinte = screen.getByRole("button", { name: "Remover ART.pdf do e-mail" });
      await act(async () => { fireEvent.click(seguinte, { detail: 2 }); });
      expect(removidos()).toEqual(["/api/protocolos/7/pecas/3/remover"]);
      await act(async () => { fireEvent.click(seguinte, { detail: 1 }); });
      expect(removidos()).toEqual(["/api/protocolos/7/pecas/3/remover", "/api/protocolos/7/pecas/4/remover"]);
  });

  it("enquanto outra ação muda o e-mail, Enviar a nota fica parado e diz por quê, sem girar", async () => {
    let responde: (v: unknown) => void = () => {};
    const outra = { ...ENVIO, chave: "c1:m12", medicao_ids: [12], descricao: "11ª medição", notas: [{ numero: "2302", natureza: "execucao", valor_centavos: 51230000 }] };
    responder(det({ pendencias: [], envio: PRONTO }), caminho => (caminho === "/api/notas/envio/iniciar" ? new Promise(r => { responde = r; }) : undefined));
    montar({ envios: [PRONTO], outras: [outra] });
    fireEvent.click(await screen.findByRole("button", { name: "Juntar 11ª medição neste e-mail" }));
    expect(screen.getByRole("button", { name: "Juntando 11ª medição neste e-mail" }).getAttribute("aria-busy")).toBe("true");
    const enviar = screen.getByRole("button", { name: "Enviar a nota" });
    await demorar();
    expect([enviar.getAttribute("aria-busy"), enviar.getAttribute("aria-disabled")]).toEqual([null, "true"]);
    expect(screen.getByText("O e-mail está sendo atualizado")).toBeTruthy();
    fireEvent.click(enviar);
    expect(screen.queryByRole("dialog")).toBeNull();
    responde({ protocolo_id: 7 });
    expect(await screen.findByText("Nota juntada ao e-mail.")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Enviar a nota" }).getAttribute("aria-disabled")).toBeNull());
  });

  it("a recusa que fecha a janela do envio aparece junto do Enviar a nota, e não no alto do passo", async () => {
    responder(det({ pendencias: [], envio: PRONTO }), caminho => caminho === "/api/notas/envio/7/enviar"
      ? new ApiErro(422, "Os anexos mudaram desde a prévia: confira e envie novamente", { codigo: "ANEXOS_MUDARAM" }) : undefined);
    const { aoMudar } = montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    const recusa = await screen.findByText("Os anexos mudaram desde a prévia: confira e envie novamente");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(recusa.closest(".medicao-email__pe")!.contains(screen.getByRole("button", { name: "Enviar a nota" }))).toBe(true);
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("o fiscal trocado com o e-mail aberto: o envio leva quem a prévia sugeriu, e a recusa traz a fiscal nova no Para", async () => {
    const motivo = "Quem recebe este e-mail mudou depois que ele foi aberto (entrou: nova@exemplo.gov.br; saiu: antigo@exemplo.gov.br): confira o Para e o Cc e envie novamente";
    let para = ["antigo@exemplo.gov.br"];
    responder(null, caminho => {
      if (caminho === "/api/notas/envio/7") return det({ pendencias: [], envio: PRONTO, previa: { ...det().previa, para } });
      if (caminho !== "/api/notas/envio/7/enviar") return undefined;
      para = ["nova@exemplo.gov.br"];
      return new ApiErro(422, motivo, { codigo: "ANEXOS_MUDARAM" });
    });
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    expect(await screen.findByText("nova@exemplo.gov.br")).toBeTruthy();
    expect(screen.queryByText("antigo@exemplo.gov.br")).toBeNull();
    expect(screen.getByText(motivo)).toBeTruthy();
    expect(JSON.parse(enviados()[0][1].body).sugeridos).toEqual({ para: ["antigo@exemplo.gov.br"], copia: ["fiscal@exemplo.com.br"] });
  });

  const RESERVA = { mensagem: "Este envio foi iniciado às 10:05", codigo: "ENVIO_RESERVADO", reservado_em: "2026-12-16T10:05:00-04:00",
    reservado_por_nome: "Engenharia", liberavel_a_partir_de: "2026-12-16T10:20:00-04:00" };
  it("o envio retido por outra pessoa (409): o Liberar aparece junto do Enviar a nota, e confirma ali mesmo", async () => {
    responder(det({ pendencias: [], envio: PRONTO }), caminho => caminho === "/api/notas/envio/7/enviar" ? new ApiErro(409, RESERVA.mensagem, RESERVA) : undefined);
    montar({ envios: [PRONTO] });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    const liberar = await screen.findByRole("button", { name: "Liberar envio" });
    expect(liberar.closest(".medicao-email__pe")).not.toBeNull();
    expect(screen.getByText(/Iniciado às 10:05 por Engenharia/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Conferi a caixa de Enviados/ }));
    await act(async () => { fireEvent.click(liberar); });
    expect(api).toHaveBeenCalledWith("/api/envios/liberar", expect.objectContaining({ method: "POST" }));
    expect(screen.getByText("Trava removida. Confira os dados e envie de novo.").closest(".medicao-email__pe")).not.toBeNull();
  });

  it("a nota que já tinha saído (409): Concluir registro relê a página inteira, com a frase do servidor; só liberado, relê o passo", async () => {
    const SAIU = "Este e-mail já saiu em 12/11 às 10:05. Não envie de novo: conclua o registro do envio.";
    let concluido: string | undefined = "O registro do envio foi concluído: não envie de novo.";
    let recusa: object = { ...RESERVA, mensagem: SAIU, ja_saiu: true };
    responder(det({ pendencias: [], envio: PRONTO }), caminho => caminho === "/api/notas/envio/7/enviar" ? new ApiErro(409, "Reservado", recusa)
      : caminho === "/api/envios/liberar" ? { ok: true, concluido } : undefined);
    const enviar = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
    };
    const { aoMudar, unmount } = montar({ envios: [PRONTO] });
    await enviar();
    expect(await screen.findByText(SAIU)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Concluir registro" })); });
    // concluida, a medicao sai de Notas a enviar: so' com a pagina relida o passo vira "feito"
    expect(aoMudar).toHaveBeenCalledWith(concluido);
    unmount();
    concluido = undefined; recusa = RESERVA;
    const outra = montar({ envios: [PRONTO] });
    await enviar();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Conferi a caixa de Enviados/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Liberar envio" })); });
    expect(outra.recarregarEnvios).toHaveBeenCalled();
    expect(outra.aoMudar).not.toHaveBeenCalled();
  });

  it("o envio sem confirmação: a mensagem que manda não repetir vem para a vista, embaixo da lista da confirmação", async () => {
    const trazidos: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
    try {
      const NAO_CONFIRMADO = "Não deu para confirmar se o e-mail saiu. NÃO envie de novo agora: confira a caixa de Enviados do Outlook.";
      responder(det({ envio: PRONTO }), caminho => caminho === "/api/notas/envio/7/enviar" ? new ApiErro(500, NAO_CONFIRMADO) : undefined);
      montar({ envios: [PRONTO] });
      fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
      fireEvent.click(within(confirmacao()).getByRole("button", { name: "Enviar a nota" }));
      const recusa = await within(confirmacao()).findByText(NAO_CONFIRMADO);
      expect(trazidos.some(t => t.contains(recusa) && confirmacao().contains(t))).toBe(true);
    } finally { Reflect.deleteProperty(Element.prototype, "scrollIntoView"); }
  });

  it("o envio retido que recusou a FRC: o Liberar fica no cartão dela e sai na tentativa seguinte", async () => {
    responder(det({ envio: COM_FRC }));
    const pedidos = pedidosDeArquivo();
    montar({ envios: [COM_FRC] });
    const campo = await screen.findByLabelText("Anexar FRC assinada");
    fireEvent.change(campo, { target: { files: [pdf("FRC 43.pdf")] } });
    await act(async () => pedidos[0].recusar(new ApiErro(409, RESERVA.mensagem, RESERVA)));
    expect(within(screen.getByTestId("anexos")).getByRole("button", { name: "Liberar envio" })).toBeTruthy();
    fireEvent.change(campo, { target: { files: [pdf("FRC 43.pdf")] } });
    expect(screen.queryByRole("button", { name: "Liberar envio" })).toBeNull();
  });

  it("a abertura que falha diz o motivo e oferece tentar novamente", async () => {
    let vezes = 0;
    responder(det(), caminho => caminho === "/api/notas/envio/iniciar" && ++vezes === 1
      ? new ApiErro(422, "A medição não está com a nota emitida") : undefined);
    const { recarregarEnvios } = montar({ envios: [{ ...ENVIO, protocolo_id: null }] });
    expect(await screen.findByText(/não está com a nota emitida/)).toBeTruthy();
    expect(screen.queryByText("Montando o e-mail…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByRole("button", { name: "Tentar novamente" }).getAttribute("aria-busy")).toBe("true");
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
    // #1079: o aviso nao repete o mesmo fato em seguida
    expect(screen.getByText("Aguardando as notas do reajuste.").parentElement!.textContent).not.toContain("ainda não chegou");
  });

  it("a lista de envios que não se leu tem o Tentar novamente; a releitura que falha não desmonta o e-mail aberto", async () => {
    responder(det({ pendencias: [], envio: PRONTO }));
    let ler: () => void = () => {};
    const recarregarEnvios = vi.fn(() => new Promise<void>(r => { ler = r; }));
    const { rerender } = montar({ envios: null, erro: "Sem conexão com o servidor.", recarregarEnvios });
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Tentar novamente" }));
    expect(recarregarEnvios).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Tentar novamente" }).getAttribute("aria-busy")).toBe("true");
    // a leitura que falha traz o erro, e a lista pode vir vazia
    const passo = (envios: Envio[], erro = "", medicaoId = 10) => (
      <EnvioNotaTa envios={envios} erro={erro} medicaoId={medicaoId} outras={[]} podeEditar versaoDocs={0} recarregarEnvios={recarregarEnvios} aoAnexarItem={() => {}}
        aoMudar={() => {}} pronta={null} aoSemAOutra={() => {}} aoIrNotas={() => {}}>{email => <>{email}</>}</EnvioNotaTa>);
    await act(async () => ler());
    rerender(passo([PRONTO]));
    fireEvent.change(await screen.findByLabelText("Assunto"), { target: { value: "Escrito pela pessoa" } });
    rerender(passo([], "Servidor reiniciando"));
    expect((screen.getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Escrito pela pessoa");
    // um aviso so', mesmo com a previa tambem sem se ler, e o Tentar novamente le as duas
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível atualizar o envio.");
    const antes = lidos();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(recarregarEnvios).toHaveBeenCalledTimes(2);
    await act(async () => ler());
    expect(lidos()).toBe(antes + 1);
    expect(screen.queryByText(/não aparece em Notas a enviar/)).toBeNull();
    // o que se guardou e' desta medicao: na de outra, so' a falha
    rerender(passo([], "Servidor reiniciando", 99));
    expect(screen.queryByLabelText("Assunto")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível ler o envio da nota.");
  });

  it("nota divergente: a tabela espelho x nota, sem motivo escrito (#996: a nota validada não pede texto)", async () => {
    const diverge: Envio = { ...PRONTO, divergencias: [{ medicao_id: 10, nota_id: 5, numero: "2318", campo: "iss", espelho: 787521, nota: 767521, grau: "divergente" }] };
    responder(det({ pendencias: [] }));
    montar({ envios: [diverge] });
    expect(await screen.findByText("Nota 2318 diverge do espelho")).toBeTruthy();
    expect(screen.getByText("ISS")).toBeTruthy();
    expect(screen.queryByLabelText(/Motivo do envio com a nota divergente/)).toBeNull();
  });

  it("#1015: IRRF e líquido com 1 centavo de arredondamento na mesma nota viram um aviso só, um por nota", async () => {
    const irrf = (nota_id: number, numero: string) => [
      { medicao_id: 10, nota_id, numero, campo: "irrf", espelho: 123456, nota: 123457, grau: "arredondamento" as const },
      { medicao_id: 10, nota_id, numero, campo: "liquido", espelho: 2345679, nota: 2345678, grau: "arredondamento" as const }];
    responder(det({ pendencias: [] }));
    montar({ envios: [{ ...PRONTO, divergencias: [...irrf(5, "2318"), ...irrf(6, "2319")] }] });
    const avisos = (await screen.findAllByText(/diferença de arredondamento/)).map(a => a.textContent?.replace(/\s/g, " "));
    expect(avisos).toEqual([
      "Nota 2318: diferença de arredondamento em IRRF (R$ 1.234,56 no espelho, R$ 1.234,57 na nota) e Líquido (R$ 23.456,79 no espelho, R$ 23.456,78 na nota).",
      "Nota 2319: diferença de arredondamento em IRRF (R$ 1.234,56 no espelho, R$ 1.234,57 na nota) e Líquido (R$ 23.456,79 no espelho, R$ 23.456,78 na nota).",
    ]);
  });

  it("#996: reajuste sem apostilamento com nota divergente já validada: o campo é só a justificativa", async () => {
    const diverge: Envio = { ...PRONTO, divergencias: [{ medicao_id: 10, nota_id: 5, numero: "2318", campo: "iss", espelho: 787521, nota: 767521, grau: "divergente" }] };
    responder(det({ pendencias: [], exige_justificativa: true }));
    montar({ envios: [diverge] });
    expect(await screen.findByLabelText(/^Justificativa/)).toBeTruthy();
    expect(screen.queryByLabelText(/nota divergente/)).toBeNull();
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

  it("no reajuste, a divergência da carta fica no e-mail e só o apostilamento pede confirmação no registro externo", async () => {
    const reajuste: Envio = { ...PRONTO, familia: "mtpar", descricao: "Reajuste da 12ª medição" };
    const aviso = "Nenhum apostilamento cobre a competência do reajuste.";
    const divergencia = "O ofício da carta assinada é outro.";
    responder(det({ envio: reajuste, situacao_protocolo: "assinado", carta: { oficio: "12/2026", paginas: ["Carta"] },
      pendencias: [aviso, divergencia] }), caminho => caminho.startsWith("/api/notas/envio-externo/pendencias?")
        ? { itens: [{ codigo: "sem_apostilamento", mensagem: aviso }] } : undefined);
    apiForm.mockResolvedValue({ ok: true });
    montar({ envios: [reajuste] });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    const janela = within(screen.getByRole("dialog", { name: "Registrar envio externo" }));
    expect(await janela.findByText(aviso)).toBeTruthy();
    expect(janela.queryByText(divergencia)).toBeNull();
    const como = janela.getByLabelText(/^Como e para quem/);
    expect(como.getAttribute("aria-required")).toBe("true");
    fireEvent.change(como, { target: { value: "Pelo Outlook, ao protocolo do órgão" } });
    fireEvent.click(janela.getByLabelText("Registrar apesar das pendências"));
    fireEvent.click(janela.getByRole("button", { name: "Registrar" }));
    expect(await screen.findByText("Envio registrado.")).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect((apiForm.mock.calls[0][1] as FormData).getAll("confirmadas")).toEqual([aviso]);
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
    // issue #997: as mesmas fichas dentro do e-mail, sem o remover nem o Anexar documento
    const anexos = within(screen.getByRole("group", { name: "Anexos do e-mail" }));
    expect(anexos.getByText("NFS 2318.pdf")).toBeTruthy();
    expect(anexos.queryByRole("button")).toBeNull();
    expect(anexos.queryByText("Anexar documento ou link do OneDrive")).toBeNull();
    expect(screen.queryByRole("button", { name: /Enviar|Anexar|Juntar|Registrar|Remover/ })).toBeNull();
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

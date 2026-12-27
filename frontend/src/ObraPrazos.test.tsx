import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { demorar } from "./arquivosTeste";
import { SEM_RESPOSTA_DO_ENVIO, SEM_RESPOSTA_DO_REGISTRO } from "./arquivosKit";
import { JanelaEnvioExterno } from "./JanelaEnvioExterno";
import { ProvedorMensagens, type Mensagem } from "./mensagemFlutuante";
import type { Cabecalho } from "./obraDados";
import ObraPrazos, {
  JanelaCartaExterna, JanelaRemoverCarta, JanelaRespostaProrrogacao, type CartaExterna, type PleitoObra,
} from "./ObraPrazos";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";

// As quatro janelas da aba Prazos (25/12/2026): o botao so' ficava cinza, com o mesmo texto; dava para fechar a janela no
// meio, e a recusa que chegava depois nao aparecia em lugar nenhum. O servidor e' simulado; o dado, inventado.

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const HOJE = "2026-12-16";
const PLEITO = { id: 5, rotulo: "Pedido de prorrogação", numero_oficio: "CT-001-EX-2026", criado_em: "2026-12-10 13:00:00", enviado_em: "2026-12-11" } as PleitoObra;
const CARTA: CartaExterna = { id: 8, tipo: "aditivo", rotulo: "Ofício de aditivo", numero_oficio: "CT-438-EX-2026", assunto: null,
  enviado_em: "2026-12-01", meio: "email", protocolo: null, arquivo: null };
const PDF = new File(["%PDF-1.7"], "carta enviada.pdf", { type: "application/pdf" });

type Volta = { aoFechar: () => void; aoGravar: (m: Mensagem, naTela: boolean) => void };
type Gravado = Record<string, string>;
type Caso = {
  titulo: string; botao: string; gerundio: string; pedir: typeof api; rota: string; janela: (v: Volta) => ReactElement; preencher: () => void; feito: Mensagem;
  /** o que o GET traz depois de o servidor gravar isto */
  lido: (gravados: Gravado[]) => object;
  /** a pessoa corrige um campo: o que vai no pedido, e o que a tela confirma se o servidor aceitar outro registro */
  corrigir: () => void; corrigido: Gravado; feitoDeNovo?: Mensagem;
};
const marcar = (nome: string) => fireEvent.click(screen.getByLabelText(nome));
const dataCorrigida = () => fireEvent.change(document.querySelector("input[type=date]")!, { target: { value: "2026-12-12" } });
const CASOS: Caso[] = [
  { titulo: "Registrar envio externo", botao: "Registrar envio", gerundio: "Registrando…", pedir: apiForm, rota: "/api/pleitos/5/envio-externo",
    janela: v => <JanelaEnvioExterno p={PLEITO} hoje={HOJE} {...v} />, preencher: () => marcar("SIGA/SEI"),
    lido: ([g]) => ({ ...PLEITO, ...(g ? { situacao: "enviado", enviado_em: g.data, envio_externo_meio: g.meio } : { situacao: "assinado" }) }),
    corrigir: dataCorrigida, corrigido: { data: "2026-12-12", meio: "siga_sei" },
    feito: { titulo: "Envio externo registrado.", texto: "CT-001-EX-2026, em 16/12/2026 (SIGA/SEI). Nenhum e-mail saiu do sistema." } },
  { titulo: "Registrar carta enviada", botao: "Registrar carta", gerundio: "Registrando…", pedir: apiForm, rota: "/api/contratos/7/cartas-externas",
    janela: v => <JanelaCartaExterna contratoId={7} hoje={HOJE} registradas={[CARTA]} {...v} />, preencher: () => { marcar("Ofício de aditivo"); marcar("E-mail"); },
    lido: gravados => ({ cartas_externas: [CARTA, ...gravados.map((g, i) => ({ ...CARTA, id: 9 + i, enviado_em: g.data, meio: g.meio, numero_oficio: null }))] }),
    corrigir: dataCorrigida, corrigido: { tipo: "aditivo", data: "2026-12-12", meio: "email" },
    feitoDeNovo: { titulo: "Carta registrada.", texto: "Ofício de aditivo, enviada em 12/12/2026. Nenhum e-mail saiu do sistema." },
    feito: { titulo: "Carta registrada.", texto: "Ofício de aditivo, enviada em 16/12/2026. Nenhum e-mail saiu do sistema." } },
  { titulo: "Remover carta registrada", botao: "Remover", gerundio: "Removendo…", pedir: api, rota: "/api/cartas-externas/8/remover",
    janela: v => <JanelaRemoverCarta contratoId={7} carta={CARTA} {...v} />,
    preencher: () => fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Registrada na obra errada" } }),
    lido: ([g]) => ({ cartas_externas: g ? [] : [CARTA] }),
    corrigir: () => fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Registrada duas vezes" } }), corrigido: { motivo: "Registrada duas vezes" },
    feito: { titulo: "Carta removida da lista.", texto: "Ofício de aditivo CT-438-EX-2026" } },
  { titulo: "Registrar resposta do órgão", botao: "Registrar resposta", gerundio: "Registrando…", pedir: api, rota: "/api/pleitos/5/resposta-prorrogacao",
    janela: v => <JanelaRespostaProrrogacao p={PLEITO} hoje={HOJE} {...v} />,
    preencher: () => fireEvent.change(screen.getByLabelText("Resposta"), { target: { value: "deferido" } }),
    lido: gravados => ({ ...PLEITO, resposta_prorrogacao: gravados.length ? { id: gravados.length, ...gravados.at(-1) } : null }),
    corrigir: dataCorrigida, corrigido: { resultado: "deferido", data: "2026-12-12" },
    feitoDeNovo: { titulo: "Resposta do órgão registrada.", texto: "CT-001-EX-2026: deferido em 12/12/2026." },
    feito: { titulo: "Resposta do órgão registrada.", texto: "CT-001-EX-2026: deferido em 16/12/2026." } },
];
const RESPOSTA = { id: 1, rotulo: "Ofício de aditivo", numero_oficio: null, enviado_em: HOJE };

function abrir(c: Caso) {
  const v = { aoFechar: vi.fn(), aoGravar: vi.fn() };
  render(c.janela(v));
  c.preencher();
  return v;
}
const botao = (nome: string) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const trava = () => document.querySelector<HTMLFieldSetElement>(".k-janela__corpo .k-form__trava")!;
const janela = () => document.querySelector("dialog")!;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); api.mockReset(); apiForm.mockReset(); });

describe.each(CASOS)("Janela $titulo", caso => {
  it("gira e diz o que faz, não grava duas vezes nem fecha no meio; no fim, confirma", async () => {
    let responder!: (r: unknown) => void;
    caso.pedir.mockReturnValue(new Promise(ok => { responder = ok; }));
    const { aoFechar, aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    const girando = botao(caso.gerundio);
    expect(girando.getAttribute("aria-busy")).toBe("true");
    expect(girando.querySelector(".k-girador")).not.toBeNull();
    fireEvent.click(girando);
    expect(caso.pedir.mock.calls.map(x => x[0])).toEqual([caso.rota]);
    expect(trava().disabled).toBe(true);                // o que ja' foi enviado nao se muda no meio
    // nao da' para fechar, e nada parece que da': sem o X, com o Cancelar desligado
    expect(screen.queryByRole("button", { name: "Fechar" })).toBeNull();
    expect(botao("Cancelar").disabled).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(aoFechar).not.toHaveBeenCalled();
    await act(async () => { responder(RESPOSTA); });
    expect(aoGravar.mock.calls).toEqual([[caso.feito, true]]);
  });

  // insistir no Esc fecha a <dialog> sem passar pelo "cancel": a janela sumia, a recusa nao aparecia em lugar nenhum e o botao
  // que a abre nao fazia mais nada ate' recarregar a pagina
  it("fechada pelo navegador enquanto grava, volta, e a recusa aparece nela", async () => {
    let recusar!: (e: unknown) => void;
    caso.pedir.mockReturnValue(new Promise((_ok, erro) => { recusar = erro; }));
    const { aoFechar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    act(() => (janela() as HTMLDialogElement).close());
    await waitFor(() => expect(janela().hasAttribute("open")).toBe(true));
    await act(async () => { recusar(new ApiErro(422, "Este registro não pode ser feito agora")); });
    expect(within(janela()).getByRole("alert").textContent).toBe("Este registro não pode ser feito agora");
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it("recusado, o motivo fica no fim da janela, junto do botão, e vem à vista; a janela destrava", async () => {
    const aVista = vi.fn();
    Element.prototype.scrollIntoView = aVista;
    caso.pedir.mockRejectedValue(new ApiErro(422, "Este registro não pode ser feito agora"));
    const { aoFechar, aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Este registro não pode ser feito agora");
    const corpo = document.querySelector(".k-janela__corpo")!;
    const depois = [...corpo.querySelectorAll("input, select, textarea, button")].filter(x => recusa.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(depois).toEqual([]);                                   // nada do formulario depois dela
    expect(aVista.mock.instances.some(el => (el as unknown as Element).contains(recusa))).toBe(true);
    expect(aoGravar).not.toHaveBeenCalled();
    expect(botao(caso.botao).disabled).toBe(false);
    expect(trava().disabled).toBe(false);
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);       // o que se preencheu se perde ao fechar
    fireEvent.click(botao("Cancelar"));
    expect(confirmar).not.toHaveBeenCalled();
    fireEvent.click(botao("Fechar"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(aoFechar).toHaveBeenCalledTimes(3);
    confirmar.mockRestore();
  });
});

// A resposta se perdia, a pessoa corrigia a data e clicava de novo: a janela confirmava a data nova, e o servidor ficava com a velha
describe.each(CASOS)("Janela $titulo: a resposta se perde e o servidor fica fora", caso => {
  const CAIU = new ApiErro(0, "Sem conexão com o servidor.");
  const servidor = { gravados: [] as Gravado[], fora: false };
  const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(servidor, { gravados: [], fora: false });
    const gravar = async (corpo: Gravado) => {
      if (servidor.fora) throw CAIU;
      if (servidor.gravados.length > 0 && !caso.feitoDeNovo) throw new ApiErro(409, "Já registrado");
      servidor.gravados.push(corpo);
      if (servidor.gravados.length === 1) { servidor.fora = true; throw CAIU; }
      return { ...RESPOSTA, enviado_em: corpo.data };
    };
    apiForm.mockImplementation((_rota: string, fd: FormData, aoProgresso: (p: object) => void) => { aoProgresso({ enviados: 9, total: 9 }); return gravar(Object.fromEntries(fd) as Gravado); });
    api.mockImplementation(async (_rota: string, pedido?: RequestInit) => {
      if (pedido?.method === "POST") return gravar(JSON.parse(String(pedido.body)));
      if (servidor.fora) throw CAIU;
      return caso.lido(servidor.gravados);
    });
  });
  afterEach(() => vi.useRealTimers());
  async function perder() {
    const v = abrir(caso);
    fireEvent.click(botao(caso.botao));
    await passar(0);
    expect(screen.getByRole("alert").textContent).toMatch(/Não foi possível confirmar|Confira se o registro entrou/);
    expect(v.aoGravar).not.toHaveBeenCalled();
    return v;
  }

  it("quando ele volta, a janela confirma sozinha", async () => {
    const { aoGravar } = await perder();
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect(aoGravar.mock.calls).toEqual([[caso.feito, true]]);
    expect(caso.pedir.mock.calls.filter(c => c[0] === caso.rota)).toHaveLength(1);
  });

  it("quem corrige quando ele volta lê que a primeira entrou, em alerta e não em falha", async () => {
    await perder();
    caso.corrigir();
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    const aviso = screen.getByRole("alert");
    expect([aviso.textContent, aviso.className]).toEqual([JA_ENTROU, expect.stringContaining("k-aviso--alerta")]);
  });

  it("o campo corrigido vai ao servidor no segundo clique, e a janela só confirma o que ele gravou", async () => {
    const { aoGravar } = await perder();
    servidor.fora = false;
    caso.corrigir();
    fireEvent.click(botao(caso.botao));
    await passar(0);
    const [, corpo] = caso.pedir.mock.calls.filter(c => c[0] === caso.rota)[1] as [string, FormData | RequestInit];
    expect(corpo instanceof FormData ? Object.fromEntries(corpo) : JSON.parse(String(corpo.body))).toMatchObject(caso.corrigido);
    if (caso.feitoDeNovo) expect(aoGravar.mock.calls).toEqual([[caso.feitoDeNovo, true]]);
    else {
      expect(aoGravar).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toBe(`Já registrado. ${JA_ENTROU}`);
    }
  });
});

describe("Janela com o PDF da carta", () => {
  const COM_ARQUIVO = CASOS.filter(c => c.pedir === apiForm);

  it.each(COM_ARQUIVO)("$titulo: a barra, trazida à vista, e o botão dizem quanto do arquivo já subiu", async caso => {
    const aVista = vi.fn();
    Element.prototype.scrollIntoView = aVista;
    apiForm.mockReturnValue(new Promise(() => {}));
    abrir(caso);
    fireEvent.change(document.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files: [PDF] } });
    fireEvent.click(botao(caso.botao));
    expect(botao("Registrando…")).toBeTruthy();          // o clique responde na hora; a barra, so' no que demora
    await demorar();
    const barra = screen.getByRole("progressbar", { name: "Envio dos arquivos" });
    expect(barra.textContent).toBe("Enviando 1 arquivo…");
    expect(aVista.mock.instances.some(el => (el as unknown as Element).contains(barra))).toBe(true);
    act(() => { apiForm.mock.calls[0][2]({ enviados: 1024, total: 4096 }); });
    expect(botao("Enviando… 25%")).toBeTruthy();
    expect(barra.textContent).toMatch(/^Enviando 1 arquivo, 4\sKB: 25%$/);
    act(() => { apiForm.mock.calls[0][2]({ enviados: 4096, total: 4096 }); });
    expect(botao("Registrando…")).toBeTruthy();
    expect(within(barra).getByText("Arquivo enviado. Registrando…")).toBeTruthy();
    expect(aVista).toHaveBeenCalledTimes(1);             // so' quando aparece: a porcentagem nao puxa a rolagem de volta
  });

  it.each(COM_ARQUIVO)("$titulo: sem arquivo, nem barra nem “Enviando”, que faria pensar em e-mail", async caso => {
    apiForm.mockReturnValue(new Promise(() => {}));
    abrir(caso);
    fireEvent.click(botao(caso.botao));
    expect(screen.queryByRole("progressbar")).toBeNull();
    act(() => { apiForm.mock.calls[0][2]({ enviados: 300, total: 300 }); });
    expect(botao("Registrando…")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Enviando/);
  });

  // o servidor grava e a resposta se perde: repetir registraria a carta duas vezes
  const semResposta = () => apiForm.mockImplementation((_rota, _fd, aoProgresso) => { aoProgresso({ enviados: 9, total: 9 }); return Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")); });
  /** O que a releitura do servidor traz: com o registro la', e sem ele. */
  const lido = (caso: Caso, la: boolean) => api.mockImplementation(async () => caso.lido(la ? [{ data: HOJE, meio: caso.rota.includes("externas") ? "email" : "siga_sei" }] : []));

  it.each(COM_ARQUIVO)("$titulo: a resposta que se perde, com o registro no servidor: confirma e fecha, sem mandar conferir", async caso => {
    semResposta();
    lido(caso, true);
    const { aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    await waitFor(() => expect(aoGravar.mock.calls).toEqual([[caso.feito, true]]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(COM_ARQUIVO)("$titulo: a resposta que se perde, sem o registro no servidor: pede para conferir antes de repetir", async caso => {
    semResposta();
    lido(caso, false);
    const { aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    expect((await screen.findByRole("alert")).textContent).toBe(SEM_RESPOSTA_DO_REGISTRO);
    fireEvent.change(document.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files: [PDF] } });
    fireEvent.click(botao(caso.botao));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_ENVIO));
    expect(aoGravar).not.toHaveBeenCalled();
  });

  // a rede ainda fora na conferencia: a segunda tentativa registrava outra carta igual
  it.each(COM_ARQUIVO)("$titulo: a rede volta, e tentar de novo confirma o que já entrou, sem registrar outra vez", async caso => {
    semResposta();
    api.mockRejectedValue(new ApiErro(0, "Sem conexão com o servidor."));
    const { aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    await screen.findByRole("alert");
    lido(caso, true);
    apiForm.mockResolvedValue(RESPOSTA);
    fireEvent.click(botao(caso.botao));
    await waitFor(() => expect(aoGravar.mock.calls).toEqual([[caso.feito, true]]));
    expect(apiForm).toHaveBeenCalledTimes(1);
  });
});

// Quem sai da pagina com a janela gravando (o voltar do navegador) nao via mais a recusa em lugar nenhum
describe("Janela sem arquivo: a resposta que se perde, e quem saiu da página", () => {
  const caiu = new ApiErro(0, "Sem conexão com o servidor.");
  const SEM_ARQUIVO = CASOS.filter(c => c.pedir === api);
  /** O POST cai; a releitura traz a carta fora da lista e a resposta registrada (`la`), ou tudo como antes. */
  const comServidor = (la: boolean) => api.mockImplementation(async (rota: string, pedido?: RequestInit) => {
    if (pedido?.method === "POST") throw caiu;
    return rota === "/api/pleitos/5" ? { ...PLEITO, resposta_prorrogacao: la ? { id: 9, resultado: "deferido", data: HOJE } : null }
      : { cartas_externas: la ? [] : [CARTA] };
  });

  it.each(SEM_ARQUIVO)("$titulo: com o registro no servidor, confirma e fecha", async caso => {
    comServidor(true);
    const { aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    await waitFor(() => expect(aoGravar.mock.calls).toEqual([[caso.feito, true]]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(SEM_ARQUIVO)("$titulo: sem o registro no servidor, o motivo fica na janela", async caso => {
    comServidor(false);
    const { aoGravar } = abrir(caso);
    fireEvent.click(botao(caso.botao));
    expect((await screen.findByRole("alert")).textContent).toBe("Sem conexão com o servidor.");
    expect(aoGravar).not.toHaveBeenCalled();
  });

  it.each([
    [SEM_ARQUIVO[0], "Não foi possível remover a carta registrada", "Confira se a carta registrada saiu da lista", "Ofício de aditivo CT-438-EX-2026"],
    [SEM_ARQUIVO[1], "Não foi possível registrar a resposta do órgão", "Confira se a resposta do órgão foi registrada", "Ofício CT-001-EX-2026"],
  ])("$titulo: quem saiu da página lê na mensagem", async (caso, naoDeu, confira, qual) => {
    for (const [erro, titulo, texto] of [[new ApiErro(422, "Data futura"), naoDeu, `${qual}. Data futura.`], [caiu, confira, `${qual}. A resposta do servidor não chegou.`]] as const) {
      let recusar!: (e: unknown) => void;
      api.mockImplementation((_rota: string, pedido?: RequestInit) => (pedido?.method === "POST" ? new Promise((_ok, r) => { recusar = r; }) : Promise.reject(caiu)));
      const v = { aoFechar: vi.fn(), aoGravar: vi.fn() };
      const { rerender } = render(<ProvedorMensagens>{caso.janela(v)}</ProvedorMensagens>);
      caso.preencher();
      fireEvent.click(botao(caso.botao));
      rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
      await act(async () => { recusar(erro); });
      const alerta = await screen.findByRole("alert");
      expect([".k-toast__titulo", ".k-toast__texto"].map(c => alerta.querySelector(c)!.textContent)).toEqual([titulo, texto]);
      cleanup();
    }
  });
});

// O servidor confirma com 204, sem corpo: a carta saia da lista e a janela dizia "Algo deu errado. Tente de novo."
describe("Remover carta registrada, com a resposta de verdade do servidor", () => {
  const comServidor = async (r: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(r));
    api.mockImplementation((await vi.importActual<typeof import("./api")>("./api")).api);
    const v = abrir(CASOS[2]);
    fireEvent.click(botao("Remover"));
    return v;
  };

  it("204 sem corpo: a carta saiu, e a janela diz isso", async () => {
    const { aoGravar } = await comServidor(async () => new Response(null, { status: 204 }));
    await waitFor(() => expect(aoGravar).toHaveBeenCalledWith(CASOS[2].feito, true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("recusa e queda continuam sendo recusa e queda", async () => {
    const { aoGravar } = await comServidor(async () => new Response(JSON.stringify({ detail: "Carta não encontrada" }), { status: 404 }));
    expect((await screen.findByRole("alert")).textContent).toBe("Carta não encontrada");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    fireEvent.click(botao("Remover"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Não foi possível confirmar se a carta registrada saiu da lista. Sem conexão com o servidor."));
    expect(aoGravar).not.toHaveBeenCalled();
  });
});

// O ato gravou e a leitura seguinte caiu: a aba inteira virava "Não foi possível ler os prazos" e levava junto a carta que a
// pessoa escrevia. A confirmacao das janelas ficava no alto do cartao, fora da vista de quem estava no fim da lista.
describe("A aba Prazos depois de um ato", () => {
  const CAB = { id: 7, obra: "001/2026 · Obra de Exemplo", status: "ativo" } as Cabecalho;
  const SITUACAO = { execucao_fim: "2027-01-31", dias_execucao: 46, vigencia_fim: "2027-06-30", dias_vigencia: 196, vigencia_automatica: false,
    folga: { exigida: null, real: null, quebrada: false }, paralisacao: null, pedido: null, endosso: null, encerramento: null, instrumentos: [] };
  const RASCUNHO = { id: 4, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "CT-301-EX-2026", situacao: "rascunho",
    corpo_carta: "Texto da carta", nome_documento: null, montado_paginas: null, assinado_arquivo: null, conferencia: null, pendencias: [], anexos: [],
    exigidos: [{ tipo: "cronograma", rotulo: "Cronograma" }], enviado_em: null, envio_justificativa: null } as unknown as PleitoObra;
  /** GET dos prazos: cada chamada responde o proximo da fila (`null`: a conexao cai); o ultimo se repete. */
  function comLeituras(...fila: (object | null)[]) {
    const lidas: string[] = [];
    api.mockImplementation(async (rota: string) => {
      if (rota.endsWith("/cabecalho") || rota.endsWith("/remover")) return CAB;
      if (!rota.endsWith("/prazos")) throw new ApiErro(404, "sem dado neste teste");
      lidas.push(rota);
      const r = fila.length > 1 ? fila.shift() : fila[0];
      if (!r) throw new ApiErro(0, "Sem conexão com o servidor.");
      return r;
    });
    return lidas;
  }
  const dados = (...pleitos: PleitoObra[]) => ({ situacao: SITUACAO, historico: "", pleitos });
  const aba = (contratoId = 7) => (
    <ProvedorMensagens><ObraPrazos c={CAB} ficha={null} contratoId={contratoId} podeEditar versao={0} aoMudar={() => {}} hoje={HOJE} ir={() => {}} /></ProvedorMensagens>
  );

  it("depois de um ato, a aba fica como estava, com a carta em edição, e a mensagem oferece tentar de novo", async () => {
    const lidas = comLeituras(dados(RASCUNHO), null, dados({ ...RASCUNHO, anexos: [{ id: 1, tipo: "cronograma", nome: "cronograma.pdf", tamanho: 9 }] }));
    apiForm.mockResolvedValue({});
    render(aba());
    const carta = () => document.getElementById("carta-pleito-4") as HTMLTextAreaElement;
    await waitFor(() => expect(carta()).not.toBeNull());
    fireEvent.change(carta(), { target: { value: "Parágrafo que a pessoa escreveu" } });
    fireEvent.change(screen.getByLabelText("Anexar Cronograma"), { target: { files: [PDF] } });
    const falha = (await screen.findByText("Não foi possível atualizar os prazos")).closest<HTMLElement>(".k-toast")!;
    expect(falha.textContent).toContain("Sem conexão com o servidor.");
    expect(carta().value).toBe("Parágrafo que a pessoa escreveu");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("cronograma.pdf")).toBeTruthy();
    expect(lidas).toHaveLength(3);
    expect(carta().value).toBe("Parágrafo que a pessoa escreveu");
    expect(screen.queryByText("Não foi possível atualizar os prazos")).toBeNull();
  });

  it("a releitura que dá certo, de outro ato, tira a mensagem da que falhou; sair da aba também", async () => {
    comLeituras(dados(RASCUNHO), null, dados(RASCUNHO), null);
    const tela = (versao: number) => <ProvedorMensagens><ObraPrazos c={CAB} ficha={null} contratoId={7} podeEditar versao={versao} aoMudar={() => {}} hoje={HOJE} ir={() => {}} /></ProvedorMensagens>;
    const { rerender } = render(tela(0));
    await screen.findByText("Pedido de prorrogação · CT-301-EX-2026");
    rerender(tela(1));
    await screen.findByText("Não foi possível atualizar os prazos");
    rerender(tela(2));
    await waitFor(() => expect(screen.queryByText("Não foi possível atualizar os prazos")).toBeNull());
    rerender(tela(3));
    await screen.findByText("Não foi possível atualizar os prazos");
    rerender(<ProvedorMensagens><p>Aba Contrato</p></ProvedorMensagens>);
    expect(screen.queryByText("Não foi possível atualizar os prazos")).toBeNull();
  });

  it("a primeira leitura que falha continua dizendo isso no lugar da aba, e a de outra obra não deixa a anterior na tela", async () => {
    comLeituras(null, dados(RASCUNHO), null);
    const { rerender } = render(aba());
    fireEvent.click(within((await screen.findByText("Não foi possível ler os prazos")).closest<HTMLElement>(".k-falha")!).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Pedido de prorrogação · CT-301-EX-2026")).toBeTruthy();
    rerender(aba(8));
    expect(await screen.findByText("Não foi possível ler os prazos")).toBeTruthy();
    expect(screen.queryByText("Pedido de prorrogação · CT-301-EX-2026")).toBeNull();
  });

  it("o cartão do ofício só destrava com a lista relida: o clique que sobra não cai no que ela pôs no lugar", async () => {
    let chegar!: () => void;
    const espera = new Promise<void>(ok => { chegar = ok; });
    let lidas = 0;
    api.mockImplementation(async (rota: string) => {
      if (!rota.endsWith("/prazos")) return rota.endsWith("/montar") ? {} : Promise.reject(new ApiErro(404, "sem dado neste teste"));
      lidas += 1;
      if (lidas > 1) await espera;
      return dados(RASCUNHO);
    });
    render(aba());
    fireEvent.click(await screen.findByRole("button", { name: "Montar carta" }));
    expect(await screen.findByText("Carta montada.")).toBeTruthy();
    expect(botao("Montando…").getAttribute("aria-busy")).toBe("true");
    expect(lidas).toBe(2);
    await act(async () => { chegar(); });
    expect(botao("Montar carta").getAttribute("aria-busy")).toBeNull();
    expect(lidas).toBe(2);
  });

  // a carta montada aumenta o cartao, e o terceiro clique seguido em "Montar carta" caia no botao de baixo
  it("o clique que sobrou de outro botão não abre a janela do envio externo", async () => {
    comLeituras(dados(RASCUNHO));
    render(aba());
    const abre = await screen.findByRole("button", { name: "Registrar envio externo" });
    fireEvent.click(abre, { detail: 3 });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(abre, { detail: 1 });
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" })).toBeTruthy();
  });

  it("o registro fecha a janela e confirma na mensagem flutuante, à vista também para quem está no fim da lista", async () => {
    comLeituras({ ...dados(), cartas_externas: [CARTA] }, dados());
    render(aba());
    fireEvent.click(within((await screen.findByText("Ofício de aditivo · CT-438-EX-2026")).closest("li")!).getByRole("button", { name: "Remover" }));
    CASOS[2].preencher();
    fireEvent.click(within(document.querySelector("dialog")!).getByRole("button", { name: "Remover" }));
    expect((await screen.findByText("Carta removida da lista.")).closest(".k-toast")).not.toBeNull();
    expect(document.querySelector("dialog")).toBeNull();
    await waitFor(() => expect(screen.queryByText("Ofício de aditivo · CT-438-EX-2026")).toBeNull());
  });

  it("a resposta do registro se perdeu: a janela fecha com a confirmação, e a lista mostra a carta que entrou", async () => {
    const nova = { ...CARTA, enviado_em: HOJE };
    comLeituras(dados(), { ...dados(), cartas_externas: [nova] });
    apiForm.mockImplementation((_rota, _fd, aoProgresso) => { aoProgresso({ enviados: 9, total: 9 }); return Promise.reject(new ApiErro(0, "Sem conexão com o servidor.")); });
    render(aba());
    fireEvent.click(await screen.findByRole("button", { name: "Registrar carta enviada" }));
    CASOS[1].preencher();
    fireEvent.change(screen.getByLabelText(/Nº do ofício/), { target: { value: "438" } });
    fireEvent.click(botao("Registrar carta"));
    expect(await screen.findByText("Carta registrada.")).toBeTruthy();
    expect(await screen.findByText("Ofício de aditivo · CT-438-EX-2026")).toBeTruthy();
    expect(document.querySelector("dialog")).toBeNull();
  });
});

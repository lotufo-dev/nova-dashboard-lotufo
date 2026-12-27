import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { SEM_RESPOSTA_DO_ENVIO, SEM_RESPOSTA_DO_REGISTRO } from "./arquivosKit";
import { demorar, sairDaVista } from "./arquivosTeste";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { PassoPlanilha, type PropsPassoPlanilha } from "./PassoPlanilha";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";
import type { DetalhePlanilha } from "./PlanilhaCarta";
import { haRascunho } from "./rascunho";
import * as rota from "./rota";
import { hojeLocal, mesAtualLocal } from "./tempo";
import { TEMPO_DE_VER } from "./tempoDeVer";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

// o passo mora dentro da Moldura, que traz o provedor da mensagem flutuante
const montar = (el: ReactElement) => render(<ProvedorMensagens>{el}</ProvedorMensagens>);

const M = { id: 5, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "planilha_gerada", protocolos: [] } as unknown as Medicao;
const V1 = { id: 31, versao: 1, periodo_inicio: "2026-08-01", periodo_fim: "2026-08-31", valor_pedido_centavos: 12_345_67,
  acumulado_anterior_centavos: 0, motivo: null, criado_em: "2026-09-01 12:00:00", usuario: "Engenharia" };
const V2 = { ...V1, id: 32, versao: 2, valor_pedido_centavos: 12_000_00, motivo: "Fiscal pediu a retirada do item 3.2" };
function detalhe(extra: Partial<DetalhePlanilha> = {}, envio: Partial<DetalhePlanilha["envio_planilha"]> = {}): DetalhePlanilha {
  return { id: 5, contrato_id: 9, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "planilha_gerada", planilha_enviada_em: null,
    planilha_envio_origem: null, planilhas: [V1], planilha_siga: null, ...extra,
    envio_planilha: { disponivel: true, motivo: null, envios: [], reserva: null, pecas: [], pecas_do_orgao: [], ...envio } };
}
const PREVIA = { numero_oficio: "CT-301-LT-2026", versao: 1, para: ["protocolo@exemplo.com.br"], copia: ["fiscal@exemplo.com.br"],
  assunto: "CT-301-LT-2026 - 4ª Medição (08_2026) - Obra Exemplo", corpo: "Encaminho arquivo para protocolo.",
  anexos: [{ nome: "CT-301-LT-2026.pdf", tamanho: 1200, sha256: "a".repeat(64) },
    { nome: "Planilha - 4a Medicao.zip", tamanho: 3400, sha256: "b".repeat(64) }], total: 4600, limite: 10_000_000, pendencias: [] };
const ENVIADA = { estado: "planilha_enviada", planilha_enviada_em: "2026-09-02", planilha_envio_origem: "externo" } as const;
const externo = (versao: number, extra = {}) => ({ planilha_id: 30 + versao, versao, numero_oficio: "CT-301-LT-2026", enviado_em: "2026-09-02",
  usuario: "Engenharia", origem: "externo" as const, meio: "SIGA", numero_protocolo: "0041872-33.2026", ...extra });

function servidor(det: () => DetalhePlanilha, outros: Record<string, unknown> = {}) {
  api.mockImplementation(async (url: string) => {
    if (url === "/api/medicoes/5") return det();
    if (url in outros) { const v = outros[url]; if (v instanceof Error) throw v; return v; }
    return [];
  });
}
/** O que foi trazido para a vista (o jsdom não tem scrollIntoView). */
function vigiarAVista(): Element[] {
  const trazidos: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { trazidos.push(this); };
  return trazidos;
}
afterEach(() => { Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });
/** O envio de arquivo que anda, responde e recusa quando o teste manda. */
function envioNaMao() {
  const e = { andar: (_pct: number) => {}, fim: async (_r: unknown) => {} };
  apiForm.mockImplementation((_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => new Promise((ok, erro) => {
    e.andar = pct => act(() => aoProgresso({ enviados: pct * 1024, total: 100 * 1024 }));
    e.fim = r => act(async () => { if (r instanceof Error) erro(r); else ok(r); });
  }));
  return e;
}
const passo = (props: Partial<PropsPassoPlanilha> = {}) => montar(
  <PassoPlanilha m={M} contratoId={9} titulo="4ª medição" obra="034/2025 · Obra Exemplo" podeEditar admin={false} aoMudar={() => {}} {...props} />);

/** Recarregar a pagina agora faz o navegador perguntar? */
function recarregarPergunta() {
  const ev = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

describe("Passo Planilha e carta: a vez", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

  it("devolução por caixa cheia não manda corrigir o endereço certo", async () => {
    servidor(() => detalhe({}, { falha_entrega: "destino@exemplo.com.br", falha_endereco: false, endereco_existe: true }));
    passo({ podeEditar: true });
    expect(await screen.findByText(/voltou sem entrega\. O endereço existe: a caixa pode estar cheia/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reenviar" })).toBeTruthy();
    expect(screen.queryByText(/Corrija o destinatário/)).toBeNull();
  });

  it("devolução que não diz o motivo pede para conferir o endereço, sem afirmar que ele existe", async () => {
    servidor(() => detalhe({}, { falha_entrega: "destino@exemplo.com.br", falha_endereco: false, endereco_existe: false }));
    passo({ podeEditar: true });
    expect(await screen.findByText(/voltou sem entrega\. O aviso não diz se o endereço está certo: confira com o órgão antes de reenviar\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reenviar" })).toBeTruthy();
    expect(screen.queryByText(/O endereço existe/)).toBeNull();
  });

  it.each([true, false])("devolução mostra o histórico e respeita a permissão para editar (%s)", async (podeEditar) => {
    servidor(() => detalhe({}, { falha_entrega: "destino@exemplo.com.br", envios: [
      { planilha_id: 31, versao: 1, numero_oficio: "CT-337", enviado_em: "2026-09-01 13:00:00",
        usuario: "Engenharia", origem: "sistema", nao_entregue: true },
    ] }));
    passo({ podeEditar });
    expect(await screen.findByText(/destino@exemplo.com.br/)).toBeTruthy();
    expect(!!screen.queryByRole("button", { name: "Corrigir e reenviar" })).toBe(podeEditar);
    expect(screen.getByText("Não entregue")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("registrada e não enviada: os pares, o envio externo aberto, Enviar ao órgão, o conteúdo e sem o aviso antigo", async () => {
    servidor(() => detalhe({ pacote_planilha: { carta: 220 * 1024, planilha: 1_150_000, pecas: 0, total: 0, limite: 1 } }));
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    expect(screen.getByText("Versão 1")).toBeTruthy();
    expect(screen.getByText("01/08/2026 a 31/08/2026")).toBeTruthy();
    expect(screen.getByText(/12\.345,67/)).toBeTruthy();
    expect(screen.getByText(/01\/09\/2026 por Engenharia/)).toBeTruthy();
    expect((within(form).getByLabelText(/Data do envio/) as HTMLInputElement).value).toBe(hojeLocal());
    expect([...(within(form).getByLabelText(/Meio/) as HTMLSelectElement).options].map(o => o.value)).toEqual(["SIGA", "E-mail", "Portal", "Balcão do órgão", "Outro"]);
    expect(within(form).getByRole("button", { name: "Registrar revisão" })).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Enviar ao órgão" })).toBeTruthy();
    expect(screen.getByText("Carta assinada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar Carta assinada" }).getAttribute("href")).toBe("/api/medicoes/5/planilhas/31/oficio");
    expect(screen.getByRole("link", { name: "Baixar Planilha da 4ª medição · versão 1" }).getAttribute("href")).toBe("/api/medicoes/5/planilhas/31/planilha");
    expect(screen.getByText("PDF · 220 KB")).toBeTruthy();
    expect(screen.queryByText(/não registrado/)).toBeNull();
    expect(document.querySelector("[class^='ta-'], [class*=' ta-'], [class^='med-'], [class*=' med-'], .btn, .cartao, .campo, .tabela")).toBeNull();
  });

  it("registra o envio externo com data, meio, ofício e processo; a mensagem traz o Desfazer, que desfaz e relê", async () => {
    let atual = detalhe();
    const posts: string[] = [];
    const corpos: unknown[] = [];
    servidor(() => atual);
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (opts?.method === "POST") { posts.push(url); corpos.push(opts.body); atual = detalhe(); return { ok: true }; }
      return [];
    });
    // o registro devolve o id do evento do envio, que o Desfazer manda de volta (desfaz este, e nao outro)
    apiForm.mockImplementation(async () => {
      atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] });
      return { versao: 1, envio_auditoria_id: 77 };
    });
    const aoMudar = vi.fn();
    passo({ aoMudar });
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    fireEvent.change(within(form).getByLabelText(/Data do envio/), { target: { value: "2026-09-02" } });
    fireEvent.change(within(form).getByLabelText(/Meio/), { target: { value: "Balcão do órgão" } });
    fireEvent.change(within(form).getByLabelText(/Nº do ofício/), { target: { value: "301/2026" } });
    fireEvent.change(within(form).getByLabelText(/Processo ou link do SIGA/), { target: { value: "https://siga.exemplo.gov.br/processo/123" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/planilhas/envio-externo");
    expect([fd.get("versao"), fd.get("enviado_em"), fd.get("meio"), fd.get("numero_oficio"), fd.get("numero_protocolo"), fd.get("eml")])
      .toEqual(["1", "2026-09-02", "Balcão do órgão", "301/2026", "https://siga.exemplo.gov.br/processo/123", null]);
    const toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    expect(aoMudar).toHaveBeenCalledTimes(1);
    // relido, o passo ja' e' o feito: a tabela dos envios
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    fireEvent.click(within(toast).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(posts).toEqual(["/api/medicoes/5/planilhas/envio-externo/desfazer"]));
    expect(corpos).toEqual([JSON.stringify({ envio_auditoria_id: 77 })]);
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Registrar envio externo" })).toBeTruthy();
    expect(aoMudar).toHaveBeenCalledTimes(2);
  });

  it("a revisão que entrou com a página aberta: a mensagem diz de que versão é o envio e qual falta enviar", async () => {
    servidor(() => detalhe());
    apiForm.mockResolvedValue({ versao: 1, envio_auditoria_id: 77, versao_por_enviar: 2 });
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect(await screen.findByText("Envio da Versão 1 registrado.")).toBeTruthy();
    expect(screen.getByText("A Versão 2 entrou enquanto esta página estava aberta e ainda precisa ser enviada.")).toBeTruthy();
  });

  it("a versão que um colega descartou: o formulário diz quem e por quê, o digitado fica, e só o segundo clique registra o envio dela", async () => {
    servidor(() => detalhe());
    const AVISO = "A versão 1 foi descartada por Engenharia em 05/11/2026, às 10:12 (achei que era engano). Se ela foi ao órgão, registre assim mesmo: ela volta a ser a versão da medição";
    apiForm.mockRejectedValueOnce(new ApiErro(409, AVISO, { codigo: "VERSAO_DESCARTADA", mensagem: AVISO }))
      .mockResolvedValue({ versao: 1, envio_auditoria_id: 77, desfaz: false, versao_por_enviar: null, repetida: { versao: 3 } });
    const aoRecusar = vi.fn();
    passo({ aoRecusar });
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    fireEvent.change(within(form).getByLabelText(/Nº do ofício/), { target: { value: "301/2026" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect(await within(form).findByText(AVISO)).toBeTruthy();
    expect((within(form).getByLabelText(/Nº do ofício/) as HTMLInputElement).value).toBe("301/2026");
    expect(aoRecusar).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Registrar assim mesmo" }));
    const toast = (await screen.findByText("Envio da Versão 1 registrado.")).closest(".k-toast") as HTMLElement;
    expect(toast.textContent).toContain("Ela volta a ser a versão da medição.");
    expect(within(toast).queryByRole("button", { name: "Desfazer" })).toBeNull();
    expect(apiForm.mock.calls.map(c => (c[1] as FormData).get("descartada_vista"))).toEqual([null, "true"]);
  });

  it("data futura não sai; a recusa do servidor aparece no formulário, sem a mensagem flutuante", async () => {
    servidor(() => detalhe());
    apiForm.mockRejectedValue(new ApiErro(422, "Processo ou link do SIGA longo demais (até 300 caracteres)"));
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    fireEvent.change(within(form).getByLabelText(/Data do envio/), { target: { value: "2999-01-01" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect(await within(form).findByText("Não aceita data futura.")).toBeTruthy();
    fireEvent.change(within(form).getByLabelText(/Data do envio/), { target: { value: "0026-09-02" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect(within(form).getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    // antes do periodo medido (o ano velho): avisa e deixa registrar, como na Nova medicao
    fireEvent.change(within(form).getByLabelText(/Data do envio/), { target: { value: "2025-09-02" } });
    expect(within(form).getByText(/^Antes do início do período, .*Não impede o registro\.$/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText(/Data do envio/), { target: { value: "2026-09-02" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect((await within(form).findByRole("alert")).textContent).toContain("longo demais");
    expect(document.querySelector(".k-toast")).toBeNull();
  });

  it("o envio externo com o .eml diz quanto já subiu; sem arquivo, só “Registrando…”, sem falar em enviar", async () => {
    servidor(() => detalhe());
    const envio = envioNaMao();
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    const registrar = within(form).getByRole("button", { name: "Registrar envio externo" });
    fireEvent.click(registrar);
    expect(registrar.textContent).toBe("Registrando…");
    envio.andar(100);
    expect(registrar.textContent).toBe("Registrando…");
    expect(within(form).queryByRole("progressbar")).toBeNull();
    await envio.fim(new ApiErro(422, "A data é futura"));
    expect(within(form).getByRole("alert").textContent).toBe("A data é futura");
    fireEvent.change(form.querySelector("input[type=file]")!, { target: { files: [new File(["From: a"], "envio.eml")] } });
    fireEvent.click(registrar);
    expect(within(form).queryByRole("alert")).toBeNull();
    envio.andar(40);
    expect(registrar.textContent).toBe("Enviando… 40%");
    await demorar();
    expect(within(form).getByRole("progressbar", { name: "Envio dos arquivos" }).textContent).toMatch(/^Enviando 1 arquivo, 100\sKB: 40%$/);
  });

  it("com o envio retido, avisa que o registro externo não se desfaz, e a mensagem sai sem o Desfazer", async () => {
    let atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "por_fora" } });
    servidor(() => atual);
    apiForm.mockImplementation(async () => {
      atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] });
      return { versao: 1, envio_auditoria_id: 77, desfaz: false };
    });
    passo();
    const form = within(await screen.findByRole("region", { name: "Registrar envio externo" }));
    expect(form.getByText("Este registro encerra o envio retido, iniciado por Engenharia, e não se desfaz depois.")).toBeTruthy();
    fireEvent.click(form.getByRole("button", { name: "Registrar envio externo" }));
    const toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    expect(within(toast).queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  it("com o envio retido, a revisão espera: Registrar revisão só volta depois de resolvido", async () => {
    let atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "por_fora" } });
    api.mockImplementation(async (url: string) => {
      if (url === "/api/envios/liberar") { atual = detalhe(); return { ok: true }; }
      return url === "/api/medicoes/5" ? atual : [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Liberar o envio" }));
    expect(screen.queryByRole("button", { name: "Registrar revisão" })).toBeNull();
    const janela = within(screen.getByRole("dialog"));
    fireEvent.change(janela.getByLabelText(/Motivo da liberação/), { target: { value: "a conexão caiu no envio" } });
    fireEvent.click(janela.getByRole("checkbox"));
    fireEvent.click(janela.getByRole("button", { name: "Liberar envio" }));
    expect(await screen.findByRole("button", { name: "Registrar revisão" })).toBeTruthy();
  });

  it("com a versão anterior retida, o aviso encerra o envio dela e o registro externo não promete encerrá-lo", async () => {
    servidor(() => detalhe({ planilhas: [V1, V2] }, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "encerrar" } }));
    passo();
    // o botao diz de qual versao e' o registro, tambem antes do primeiro envio
    expect(await screen.findByRole("button", { name: "Registrar envio externo · Versão 2" })).toBeTruthy();
    expect(screen.queryByText(/Este registro encerra o envio retido/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" })).toBeTruthy();
  });

  it("o registro externo recusado relê o passo: a revisão que um colega registrou no meio e o aviso da versão retida aparecem", async () => {
    let atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "por_fora" } });
    servidor(() => atual);
    const RECUSA = "O envio da versão 1 não foi concluído: resolva-o no aviso do envio retido antes de registrar o da versão 2";
    apiForm.mockImplementation(async () => {
      atual = detalhe({ planilhas: [V1, V2] }, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "encerrar" } });
      throw new ApiErro(422, RECUSA);
    });
    passo();
    const form = within(await screen.findByRole("region", { name: "Registrar envio externo" }));
    fireEvent.change(form.getByLabelText("Nº do ofício"), { target: { value: "338" } });
    fireEvent.click(form.getByRole("button", { name: "Registrar envio externo" }));
    const relido = within(await screen.findByRole("region", { name: "Registrar envio externo · Versão 2" }));
    expect(relido.getByRole("alert").textContent).toBe(RECUSA);
    expect(relido.queryByText(/Este registro encerra o envio retido/)).toBeNull();
    expect((relido.getByLabelText("Nº do ofício") as HTMLInputElement).value).toBe("338");          // o digitado fica
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" })).toBeTruthy();
  });

  it("o registro externo recusado porque um colega já registrou o envio: o passo relido vira feito e o motivo segue no alto", async () => {
    let atual = detalhe();
    servidor(() => atual);
    const RECUSA = "A versão 1 da planilha/carta já foi enviada: para enviar de novo, registre uma revisão";
    apiForm.mockImplementation(async () => { atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }); throw new ApiErro(422, RECUSA); });
    passo();
    fireEvent.click(within(await screen.findByRole("region", { name: "Registrar envio externo" })).getByRole("button", { name: "Registrar envio externo" }));
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Registrar envio externo" })).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toBe(RECUSA);      // sem ele, pareceria que o registro da pessoa entrou
  });

  // o botao voltava antes de o formulario sair da tela: o segundo clique registrava de novo, era recusado, e a recusa ficava
  // num aviso que nao saia, sobre um registro que deu certo
  it("registrado o envio, o botão só volta com o passo relido: o segundo clique não registra outro nem deixa aviso", async () => {
    let atual = detalhe(), reler: (() => void) | null = null;
    api.mockImplementation((url: string) => (url !== "/api/medicoes/5" ? Promise.resolve([])
      : apiForm.mock.calls.length > 0 ? new Promise(ok => { reler = () => ok(atual); }) : Promise.resolve(atual)));
    apiForm.mockImplementation(async () => { atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }); return { envio_auditoria_id: 77 }; });
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    const registrar = within(form).getByRole("button", { name: "Registrar envio externo" });
    fireEvent.click(registrar);
    expect(await screen.findByText("Envio registrado.")).toBeTruthy();
    expect([registrar.textContent, registrar.getAttribute("aria-busy")]).toEqual(["Registrando…", "true"]);
    fireEvent.click(registrar);
    fireEvent.submit(form.querySelector("form") ?? form.closest("form")!);
    await act(async () => reler!());
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(apiForm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // o servidor gravava, a resposta se perdia, e o passo mandava conferir numa lista de antes; corrigido um campo, a tela dizia que a
  // correcao tinha entrado, com o dado de antes no servidor
  describe("a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
    const SHA: Record<string, string> = { "%PDF": "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027", PK: "fcab7fcc2b4cffd9bb45003bfc2e468a04ef6f77ca8200a7341f027631584d25" };
    // a revisao vai em PDF: a .xlsx e' lida na hora, e a leitura e' de outro teste
    const XLSX = new File(["PK"], "planilha.xlsx"), REVISTA = new File(["PK"], "planilha.pdf"), PDF = new File(["%PDF"], "laudo.pdf", { type: "application/pdf" });
    const irDeVerdade = rota.ir, ir = vi.spyOn(rota, "ir").mockImplementation(() => {});
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); ir.mockClear(); });
    afterEach(() => { vi.useRealTimers(); });

    /** Grava o que recebe; a primeira resposta se perde, com o servidor `fora` depois dela; as seguintes, `depois` diz. */
    function guarda(det: DetalhePlanilha, depois: () => unknown = () => ({})) {
      const s = { fora: false, pedidos: 0, det, reajuste: null as { valor: number } | null };
      const responder = () => { s.pedidos += 1; if (s.pedidos === 1) { s.fora = true; throw QUEDA; } return depois(); };
      const mudar = (extra: Partial<DetalhePlanilha>, envio: Partial<DetalhePlanilha["envio_planilha"]> = {}) => { s.det = { ...s.det, ...extra, envio_planilha: { ...s.det.envio_planilha, ...envio } }; };
      api.mockImplementation(async (url: string) => {
        if (s.fora) throw QUEDA;
        const removida = /pecas\/(\d+)\/remover$/.exec(url);
        if (removida) { mudar({}, { pecas: s.det.envio_planilha.pecas.filter(p => p.id !== Number(removida[1])) }); return responder(); }
        if (url === "/api/medicoes/5") return s.det;
        if (url === "/api/medicoes/77") return { ...detalhe(), planilhas: [{ ...V1, valor_pedido_centavos: s.reajuste!.valor, sha256_planilha: SHA.PK }] };
        return url !== "/api/contratos/9/medicoes" ? [] : [{ id: 70, numero: 3, tipo: "reajuste", competencia: "2026-07", estado: "planilha_gerada" },
          ...(s.reajuste ? [{ id: 77, numero: 4, tipo: "reajuste", competencia: "2026-08", estado: "planilha_gerada" }] : [])];
      });
      apiForm.mockImplementation(async (url: string, fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => {
        if (s.fora) throw QUEDA;
        aoProgresso({ enviados: 9, total: 9 });
        const texto = (k: string) => String(fd.get(k) ?? ""), centavos = Number(texto("valor").replace(/\D/g, "")), jaGravou = s.pedidos > 0;
        if (jaGravou && !url.endsWith("/anexos-fora")) return responder();
        if (url.endsWith("/envio-externo")) mudar({ ...ENVIADA }, { envios: [externo(1, { enviado_em: texto("enviado_em"), meio: texto("meio"), numero_protocolo: texto("numero_protocolo") || null })] });
        else if (url.endsWith("/planilhas")) mudar({ planilhas: [V1, { ...V2, motivo: texto("motivo"), valor_pedido_centavos: centavos, sha256: null, sha256_planilha: SHA.PK }] });
        else if (url.endsWith("/reajuste-atrasado")) s.reajuste = { valor: centavos };
        else if (url.endsWith("/pecas")) mudar({}, { pecas: [...s.det.envio_planilha.pecas, { id: 9, tipo: texto("tipo"), nome: PDF.name, tamanho: PDF.size, sha256: SHA["%PDF"] }] as never });
        else mudar({ anexos_fora: [{ id: 7, tipo: "carta", nome: PDF.name, tamanho: PDF.size, criado_em: "2026-09-03 12:00:00", usuario: null }] });
        return responder();
      });
      return s;
    }
    const LAUDO = { tipo: "laudo", rotulo: "Laudo dos ensaios", exigida: true, no_oficio: false } as never;
    const enviada = { ...M, estado: "planilha_enviada" } as Medicao;
    const clicar = (nome: string) => act(async () => { fireEvent.click(screen.getAllByRole("button", { name: nome }).at(-1)!); });
    const mudarCampo = (rotulo: RegExp, value: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });
    const escolher = (dentro: ParentNode, f: File) => act(async () => { fireEvent.change(dentro.querySelector("input[type=file]")!, { target: { files: [f] } }); });
    const segundo = () => act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
    const alerta = () => screen.queryByRole("alert")?.textContent ?? "";
    async function preencherRevisao() {
      fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
      mudarCampo(/Motivo/, "Fiscal pediu a retirada do item 3.2");
      await escolher(screen.getByRole("region", { name: "Registrar revisão Versão 2" }), REVISTA);
    }
    async function preencherReajuste() {
      fireEvent.click(await screen.findByRole("button", { name: "Registrar reajuste atrasado" }));
      mudarCampo(/Valor do reajuste/, "1.234,56");
      await escolher(screen.getByRole("region", { name: "Registrar reajuste atrasado" }), XLSX);
    }

    it("a revisão enquanto grava: os campos ficam presos, porque o que se corrigisse não iria no pedido", async () => {
      servidor(() => detalhe({}, { carta_montada: true }));
      apiForm.mockReturnValue(new Promise(() => {}));
      passo();
      await preencherRevisao();
      const motivo = screen.getByLabelText(/Motivo/);
      expect(motivo.matches(":disabled")).toBe(false);
      await clicar("Registrar revisão");
      expect(motivo.matches(":disabled")).toBe(true);
    });

    type Caso = [string, { det: () => DetalhePlanilha; m?: Medicao; agir: () => Promise<unknown>; naoSabe: string; feito: string; desfazer?: boolean; fecha?: string }];
    const CASOS: Caso[] = [
      ["o envio externo", { det: () => detalhe(), agir: async () => { await screen.findByRole("region", { name: "Registrar envio externo" }); await clicar("Registrar envio externo"); },
        naoSabe: SEM_RESPOSTA_DO_REGISTRO, feito: "Envio registrado.", desfazer: true, fecha: "Registrar envio externo" }],
      ["a revisão", { det: () => detalhe({}, { carta_montada: true }), agir: async () => { await preencherRevisao(); await clicar("Registrar revisão"); }, naoSabe: SEM_RESPOSTA_DO_ENVIO,
        feito: "Revisão registrada: Versão 2 da 4ª medição.", fecha: "Registrar revisão Versão 2" }],
      ["o reajuste atrasado", { det: () => detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }), m: enviada, agir: async () => { await preencherReajuste(); await clicar("Registrar reajuste"); },
        naoSabe: SEM_RESPOSTA_DO_ENVIO, feito: "Reajuste da 4ª medição registrado." }],
      ["anexar o documento", { det: () => detalhe({}, { pecas_do_orgao: [LAUDO] }), agir: async () => { fireEvent.click(await screen.findByRole("button", { name: "Anexar Laudo dos ensaios" }));
        await escolher(document.querySelector("input[accept='.xlsx,application/pdf']")!.parentElement!, PDF); }, naoSabe: `laudo.pdf${SEM_RESPOSTA_DO_ENVIO}`, feito: "Documento anexado." }],
      ["remover o documento", { det: () => detalhe({}, { pecas_do_orgao: [LAUDO], pecas: [{ id: 9, tipo: "laudo", nome: "laudo.pdf", tamanho: 4 }] as never }),
        agir: async () => { await screen.findByRole("button", { name: "Remover laudo.pdf" }); await clicar("Remover laudo.pdf"); },
        naoSabe: "Não foi possível confirmar se o documento foi removido. Sem conexão com o servidor.", feito: "Documento removido." }],
      ["o anexo do passo não feito", { det: () => detalhe({ estado: "espelho_gerado", planilhas: [], anexos_fora: [], pode_anexar_fora: true, passos_nao_feitos: [1, 2] }), m: { ...M, estado: "espelho_gerado" } as Medicao,
        agir: async () => { fireEvent.click(await screen.findByRole("button", { name: "Anexar carta" })); await escolher(document.body, PDF); }, naoSabe: `laudo.pdf${SEM_RESPOSTA_DO_ENVIO}`, feito: "Carta anexada." }],
      // o registro que encerra o envio retido nao se desfaz, e a resposta que o diria se perdeu
      ["o envio externo que encerra o retido", { det: () => detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "por_fora" } }),
        agir: async () => { await screen.findByRole("region", { name: "Registrar envio externo" }); await clicar("Registrar envio externo"); },
        naoSabe: SEM_RESPOSTA_DO_REGISTRO, feito: "Envio registrado.", desfazer: false, fecha: "Registrar envio externo" }],
    ];
    it.each(CASOS)("%s: sem servidor, diz que não sabe; com ele de volta, termina como sempre", async (_nome, { det, m = M, agir, naoSabe, feito, desfazer, fecha }) => {
      const s = guarda(det()), aoMudar = vi.fn();
      passo({ m, aoMudar });
      await agir();
      const recusa = document.querySelector('[data-estado="erro"] .k-anexo-arquivo__texto')?.textContent ?? alerta();
      expect([recusa, aoMudar.mock.calls.length]).toEqual([naoSabe, 0]);
      s.fora = false;
      await segundo();
      const aviso = (await screen.findByText(feito)).closest<HTMLElement>(".k-toast")!;
      expect(!!within(aviso).queryByRole("button", { name: "Desfazer" })).toBe(!!desfazer);
      expect([alerta(), fecha && screen.queryByRole("region", { name: fecha })]).toEqual(["", fecha && null]);
    }, 10_000);

    it.each<Caso>(CASOS.slice(0, 3))("%s: com o servidor de pé, confirma na hora, sem mandar conferir", async (_nome, { det, m = M, agir, feito }) => {
      const s = guarda(det());
      Object.defineProperty(s, "fora", { get: () => false, set: () => {} });
      passo({ m });
      await agir();
      expect(await screen.findByText(feito)).toBeTruthy();
      expect([alerta(), s.pedidos]).toEqual(["", 1]);
    });

    it("o envio externo da versão que via, com uma revisão que entrou no meio: a mensagem diz que ela ainda precisa ser enviada", async () => {
      const s = guarda(detalhe());
      passo();
      await screen.findByRole("region", { name: "Registrar envio externo" });
      await clicar("Registrar envio externo");
      s.det = { ...s.det, planilhas: [V1, V2] };
      s.fora = false;
      await segundo();
      expect((await screen.findByText("Envio da Versão 1 registrado.")).closest(".k-toast")!.textContent).toContain("A Versão 2 entrou enquanto esta página estava aberta");
    });

    it("o reajuste atrasado que entrou leva à página dele; quem já fechou o formulário só lê que entrou", async () => {
      for (const fechou of [false, true]) {
        ir.mockClear();
        const s = guarda(detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
        passo({ m: enviada });
        await preencherReajuste();
        await clicar("Registrar reajuste");
        if (fechou) await clicar("Cancelar");
        s.fora = false;
        await segundo();
        expect(await screen.findByText("Reajuste da 4ª medição registrado.")).toBeTruthy();
        expect(ir.mock.calls).toEqual(fechou ? [] : [[{ tela: "medicao", obra: 9, id: 77 }, { forcar: true }]]);
        cleanup();
      }
    });

    it("o reajuste atrasado registrado segue para a página dele sem perguntar pelo formulário que acabou de ir", async () => {
      ir.mockImplementationOnce(irDeVerdade);
      window.history.replaceState(null, "", "/obras/9/medicoes/5");
      const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
      servidor(() => detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
      apiForm.mockResolvedValue({ medicao_id: 77 });
      passo({ m: enviada });
      await preencherReajuste();
      expect(haRascunho()).toBe(true);
      await clicar("Registrar reajuste");
      expect([confirmar.mock.calls.length, window.location.pathname]).toEqual([0, "/obras/9/medicoes/77"]);
      confirmar.mockRestore();
    });

    it("o pedido que não chegou, com o reajuste de outra pessoa já registrado: não é o que se mandou", async () => {
      const s = guarda(detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
      s.reajuste = { valor: 999 };
      apiForm.mockImplementation(async (_url: string, _fd: FormData, aoProgresso: (p: ProgressoDoEnvio) => void) => { aoProgresso({ enviados: 9, total: 9 }); throw QUEDA; });
      passo({ m: enviada });
      await preencherReajuste();
      await clicar("Registrar reajuste");
      await waitFor(() => expect(alerta()).toBe(SEM_RESPOSTA_DO_ENVIO));
      await segundo();
      expect([ir.mock.calls, alerta()]).toEqual([[], SEM_RESPOSTA_DO_ENVIO]);
    });

    it.each([
      ["o envio externo", CASOS[0][1], () => mudarCampo(/Data do envio/, "2026-09-01"), "Registrar envio externo", "A versão 1 da planilha/carta já foi enviada"],
      ["o reajuste atrasado", CASOS[2][1], () => mudarCampo(/Valor do reajuste/, "9.999,99"), "Registrar reajuste", "Reajuste da medição 4 já está com planilha própria"],
    ] as const)("%s: corrigir um campo e registrar de novo vai de verdade; recusado, diz que a primeira tentativa entrou", async (_nome, caso, corrigir, botao, recusa) => {
      const s = guarda(caso.det(), () => { throw new ApiErro(422, recusa); });
      passo({ m: "m" in caso ? caso.m : M });
      await caso.agir();
      s.fora = false;
      corrigir();
      await clicar(botao);
      await waitFor(() => expect([alerta(), s.pedidos]).toEqual([`${recusa}. ${JA_ENTROU}`, 2]));
      expect(screen.queryByText(caso.feito)).toBeNull();
      expect(ir).not.toHaveBeenCalled();
    });

    it("a revisão: corrigir o valor e registrar de novo leva o valor corrigido", async () => {
      const s = guarda(detalhe({}, { carta_montada: true }), () => ({ versao: 3 }));
      passo();
      await preencherRevisao();
      await clicar("Registrar revisão");
      s.fora = false;
      mudarCampo(/Valor solicitado/, "11.000,00");
      await clicar("Registrar revisão");
      expect(apiForm.mock.calls.map(c => (c[1] as FormData).get("valor"))).toEqual(["12.345,67", "11.000,00"]);
      expect(await screen.findByText("Revisão registrada: Versão 3 da 4ª medição.")).toBeTruthy();
    });
  });

  it("o Desfazer recusado aparece no passo; com o passo fora da tela, vai para a página", async () => {
    const MSG = "Passou o prazo para desfazer o registro do envio.";
    servidor(() => detalhe(), { "/api/medicoes/5/planilhas/envio-externo/desfazer": new ApiErro(409, MSG) });
    apiForm.mockResolvedValue({ versao: 1 });
    passo();
    fireEvent.click(within(await screen.findByRole("region", { name: "Registrar envio externo" })).getByRole("button", { name: "Registrar envio externo" }));
    let toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    fireEvent.click(within(toast).getByRole("button", { name: "Desfazer" }));
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe(MSG);
    expect(document.querySelector(".k-toast")).toBeNull();
    cleanup();

    const aoFalharDesfazer = vi.fn();
    const { rerender } = passo({ aoFalharDesfazer });
    fireEvent.click(within(await screen.findByRole("region", { name: "Registrar envio externo" })).getByRole("button", { name: "Registrar envio externo" }));
    toast = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
    rerender(<ProvedorMensagens><p>Análise do órgão</p></ProvedorMensagens>);
    fireEvent.click(within(screen.getByText("Envio registrado.").closest(".k-toast") as HTMLElement).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(aoFalharDesfazer).toHaveBeenCalledWith(MSG));
  });

  it("o Desfazer sem resposta do servidor: a falha no passo oferece tentar novamente, que desfaz", async () => {
    let vezes = 0, registrado = false;
    const ENVIO = { planilha_id: 1, versao: 1, numero_oficio: null, enviado_em: "2026-12-04", usuario: "x", origem: "externo" as const };
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return registrado ? detalhe({}, { envios: [ENVIO] }) : detalhe();
      if (!url.endsWith("/envio-externo/desfazer")) return [];
      registrado = true;
      vezes += 1;
      if (vezes === 1) throw new ApiErro(0, "Sem conexão com o servidor.");
      return {};
    });
    apiForm.mockResolvedValue({ versao: 1 });
    passo();
    fireEvent.click(within(await screen.findByRole("region", { name: "Registrar envio externo" })).getByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(within((await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement).getByRole("button", { name: "Desfazer" }));
    const falha = await screen.findByRole("alert");
    expect(falha.textContent).toContain("Não foi possível desfazer o registro do envio. Sem conexão com o servidor.");
    expect(document.querySelector(".k-toast")).toBeNull();
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(vezes).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("com a pessoa em outra página, a falha do Desfazer diz no canto de que obra e medição é", async () => {
    servidor(() => detalhe(), { "/api/medicoes/5/planilhas/envio-externo/desfazer": new ApiErro(409, "O prazo para desfazer passou") });
    apiForm.mockResolvedValue({ versao: 1 });
    const { rerender } = passo({ aoFalharDesfazer: () => false });
    fireEvent.click(within(await screen.findByRole("region", { name: "Registrar envio externo" })).getByRole("button", { name: "Registrar envio externo" }));
    await screen.findByText("Envio registrado.");
    rerender(<ProvedorMensagens><p>Medições</p></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível desfazer o registro do envio034/2025 · Obra Exemplo, 4ª medição. O prazo para desfazer passou.");
  });

  it("órgão pelo portal: Baixar pacote no lugar de Enviar ao órgão, com o nº do ofício digitado, e o meio Portal", async () => {
    servidor(() => detalhe({}, { disponivel: false, motivo: null, pacote: true }));
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    expect(within(form).queryByRole("button", { name: "Enviar ao órgão" })).toBeNull();
    expect((within(form).getByLabelText(/Meio/) as HTMLSelectElement).value).toBe("Portal");
    fireEvent.change(within(form).getByLabelText(/Nº do ofício/), { target: { value: "301/2026" } });
    fireEvent.click(within(form).getByRole("button", { name: "Baixar pacote" }));
    await waitFor(() => expect(baixarArquivo).toHaveBeenCalledWith("/api/medicoes/5/envio-planilha/pacote?numero_oficio=301%2F2026", "pacote.zip", expect.any(Function)));
    expect(within(form).getByRole("button", { name: "Baixando…" })).toBeTruthy();
  });

  it("pacote do portal: o que falta aparece ao lado, e a recusa do download aparece no formulário", async () => {
    servidor(() => detalhe({}, { disponivel: false, motivo: null, pacote: true,
      pendencias_pacote: [{ codigo: "peca", mensagem: "Falta a peça que o órgão exige: Registro fotográfico" }] }));
    baixarArquivo.mockRejectedValueOnce(new ApiErro(422, "Informe o número do ofício (ex.: 301)"));
    passo();
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    expect(within(form).getByText("Falta a peça que o órgão exige: Registro fotográfico")).toBeTruthy();
    fireEvent.click(within(form).getByRole("button", { name: "Baixar pacote" }));
    const falha = (await within(form).findByText(/Informe o número do ofício/)).closest<HTMLElement>(".k-falha")!;
    expect(falha.textContent).toContain("Não foi possível baixar.");
    // "Tentar novamente" leva o nº que esta' no campo agora, e nao o vazio que o servidor recusou
    fireEvent.change(within(form).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    baixarArquivo.mockResolvedValueOnce("Pacote - 4ª medição.zip");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: Pacote - 4ª medição.zip")).toBeTruthy();
    expect(baixarArquivo.mock.calls.map(c => c[0])).toEqual(["/api/medicoes/5/envio-planilha/pacote", "/api/medicoes/5/envio-planilha/pacote?numero_oficio=301"]);
    expect(within(form).queryByText("Não foi possível baixar.")).toBeNull();
  });

  it("portal com revisão pendente: o registro por fora aparece; quem só consulta não vê o Baixar pacote", async () => {
    servidor(() => detalhe({ ...ENVIADA, planilhas: [V1, V2] }, { disponivel: false, motivo: null, pacote: true, envios: [externo(1)] }));
    passo();
    const form = await screen.findByRole("region", { name: /Registrar envio externo/ });
    expect(within(form).getByRole("button", { name: "Baixar pacote" })).toBeTruthy();
    cleanup();
    servidor(() => detalhe({}, { disponivel: false, motivo: null, pacote: true }));
    passo({ podeEditar: false });
    await screen.findByText("Versão 1");
    expect(screen.queryByRole("button", { name: "Baixar pacote" })).toBeNull();
  });

  it("Enviar ao órgão abre a janela: o ofício monta o e-mail pela prévia, com os anexos e o medidor, e o envio sai", async () => {
    let atual = detalhe();
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (url === "/api/medicoes/5/envio-planilha/previa") return PREVIA;
      if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") {
        atual = detalhe({ ...ENVIADA, planilha_envio_origem: "sistema" }, { disponivel: false, envios: [
          { planilha_id: 31, versao: 1, numero_oficio: "CT-301-LT-2026", enviado_em: "2026-09-03 13:00:00", usuario: "Engenharia", origem: "sistema" }] });
        return { envio_id: 1 };
      }
      return [];
    });
    const aoMudar = vi.fn();
    passo({ aoMudar });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    expect(janela.className).toContain("k-janela--tela-cheia");
    // sem o e-mail montado, o envio diz o que falta
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    expect(await within(janela).findByText("Informe o nº do ofício.")).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(((await within(janela).findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(PREVIA.assunto);
    expect(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha/previa")![1].body).toBe(JSON.stringify({ numero_oficio: "301" }));
    const anexos = within(janela).getByRole("list", { name: "Anexos" });
    expect(within(anexos).getByText("CT-301-LT-2026.pdf")).toBeTruthy();
    expect(within(janela).getByRole("progressbar", { name: "Tamanho dos anexos" }).getAttribute("aria-valuetext")).toMatch(/^4\sKB de 9,5\sMB$/);
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/medicoes/5/envio-planilha")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha")![1].body);
    expect(corpo.numero_oficio).toBe("CT-301-LT-2026");
    expect(corpo.para).toEqual(["protocolo@exemplo.com.br"]);
    expect(corpo.anexos_previa).toEqual(PREVIA.anexos);
    expect(corpo.pendencias_previa).toEqual([]);          // #953 (parte C): o que a pessoa viu na previa
    expect(corpo.justificativa).toBeUndefined();       // #993: nenhum envio pede motivo
    const aviso = (await screen.findByText("Planilha enviada ao órgão.")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.querySelector(".k-toast__texto")!.textContent).toMatch(/^Para protocolo@exemplo\.com\.br, às \d\d:\d\d\. Ofício CT-301-LT-2026\.$/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aoMudar).toHaveBeenCalled();
    const linha = within(await screen.findByRole("table", { name: "Envios da planilha e carta" })).getAllByRole("row")[1];
    expect(within(linha).getByText("Pelo sistema")).toBeTruthy();
  });

  it("a revisão com a carta pronta: o conteúdo não leva o nº da carta antiga, e a janela sugere o lido da nova e avisa o já usado", async () => {
    servidor(() => detalhe({ ...ENVIADA, planilhas: [{ ...V1, sha256: "a" } as typeof V1, { ...V2, sha256: "b" } as typeof V2] }, { envios: [externo(1, { numero_oficio: "CT-071-EX-2026" })] }), {
      "/api/medicoes/5/envio-planilha/numero": { na_carta: "CT/090/EX/2026" },
      "/api/medicoes/5/cartas/numero?numero=CT%2F090%2FEX%2F2026": { numero_oficio: "CT-090-EX-2026", na_carta: "CT/090/EX/2026", usos: [] },
      "/api/medicoes/5/cartas/numero?numero=071": { numero_oficio: "CT-071-EX-2026", na_carta: "CT/071/EX/2026", usos: ["carta desta medição já enviada"] } });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    expect(await screen.findByText("Carta assinada")).toBeTruthy();
    expect(screen.queryByText(/Carta CT-071/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" }));
    const campo = janela.getByLabelText(/Nº do ofício/) as HTMLInputElement;
    await waitFor(() => expect(campo.value).toBe("CT/090/EX/2026"));
    expect(janela.getByText("Lido da carta assinada.")).toBeTruthy();
    expect(janela.queryByText("A carta é emitida com este número.")).toBeNull();
    fireEvent.change(campo, { target: { value: "071" } });
    expect(await janela.findByText("A carta assinada traz o nº CT/090/EX/2026.")).toBeTruthy();
    expect(janela.getByText("carta desta medição já enviada")).toBeTruthy();
  });

  it("a leitura das cartas que falha diz a falha no lugar do bloco; a janela de envio lê de novo e não pede nº nem diz que há carta assinada", async () => {
    const cartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: false, carta_da_versao: false, com_envio: true, pronta: null, arquivos: [],
      cartas: [{ papel: "medicao", rotulo: "Carta da medição", data: "2026-12-06", destinatario: [], ac: [], referencia: "",
        assunto: "", vocativo: "", corpo: "", numero_oficio: "CT-072-EX-2026", na_carta: null, montada: null, faltam: [] }] };
    let caido = true;
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe({ planilhas: [{ ...V1, sha256: null } as unknown as typeof V1] });
      if (url === "/api/medicoes/5/cartas") { if (caido) throw new ApiErro(500, "erro"); return cartas; }
      return url === "/api/medicoes/5/envio-planilha/previa" ? PREVIA : [];
    });
    passo();
    const bloco = (await screen.findByText("Não foi possível ler as cartas da medição.")).closest("section, div.k-pilha")!;
    expect(within(bloco as HTMLElement).getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" }));
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/medicoes/5/cartas")).toHaveLength(2));       // abrir a janela lê de novo
    expect(janela.queryByLabelText(/Nº do ofício/)).toBeNull();
    expect(janela.queryByText("Carta assinada")).toBeNull();
    expect(janela.getByText("Carta da medição")).toBeTruthy();
    caido = false;
    fireEvent.click(await janela.findByRole("button", { name: "Tentar novamente" }));
    expect(((await janela.findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(PREVIA.assunto);
  });

  it("o e-mail que não se monta diz o motivo, que fica, e Tentar novamente monta; até lá o Enviar fica desligado", async () => {
    const cartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: false, carta_da_versao: false, com_envio: true, pronta: null, arquivos: [],
      cartas: [{ papel: "medicao", rotulo: "Carta da medição", data: "2026-12-06", destinatario: [], ac: [], referencia: "",
        assunto: "", vocativo: "", corpo: "", numero_oficio: "CT-301-LT-2026", na_carta: null, montada: null, faltam: [] }] };
    const MOTIVO = "O valor solicitado é diferente do total da planilha";
    let recusa = true;
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe({ planilhas: [{ ...V1, sha256: null } as unknown as typeof V1] });
      if (url === "/api/medicoes/5/cartas") return cartas;
      if (url === "/api/medicoes/5/envio-planilha/previa") { if (recusa) throw new ApiErro(422, MOTIVO); return PREVIA; }
      return [];
    });
    passo();
    await screen.findByRole("table", { name: "Cartas da medição" });
    fireEvent.click(screen.getByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" }));
    expect(await janela.findByText(MOTIVO)).toBeTruthy();
    const enviar = janela.getByRole("button", { name: "Enviar a 4ª medição ao órgão" }) as HTMLButtonElement;
    expect([enviar.disabled, janela.queryByText("Falta montar o e-mail.") !== null]).toEqual([true, true]);
    fireEvent.click(enviar);
    expect(janela.getByText(MOTIVO)).toBeTruthy();
    recusa = false;
    fireEvent.click(janela.getByRole("button", { name: "Tentar novamente" }));
    expect(((await janela.findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(PREVIA.assunto);
    expect([janela.queryByText(MOTIVO), enviar.disabled]).toEqual([null, false]);
  });

  it.each([["sem pendência, o e-mail que acaba de se montar", []], ["com pendência, a lista que acaba de abrir", PREVIA.pendencias]])("%s: o clique impaciente não manda", async (_caso, pendencias) => {
    TEMPO_DE_VER.ms = 1000;
    api.mockImplementation(async (url: string) => (url === "/api/medicoes/5" ? detalhe()
      : url === "/api/medicoes/5/envio-planilha/previa" ? { ...PREVIA, pendencias } : url === "/api/medicoes/5/envio-planilha" ? { envio_id: 1 } : []));
    const saidas = () => api.mock.calls.filter(c => c[0] === "/api/medicoes/5/envio-planilha").length;
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog"));
    fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    await janela.findByLabelText("Assunto");
    let enviar = janela.getByRole("button", { name: "Enviar a 4ª medição ao órgão" });
    if (pendencias.length > 0) {
      TEMPO_DE_VER.ms = 0;
      fireEvent.click(enviar);
      enviar = await screen.findByRole("button", { name: "Confirmar e enviar" });
      TEMPO_DE_VER.ms = 1000;
    }
    fireEvent.click(enviar);
    await act(async () => {});
    expect(saidas()).toBe(0);
    await waitFor(() => expect(enviar.matches(":disabled, [aria-disabled=true]")).toBe(false), { timeout: 3000 });
    fireEvent.click(enviar);
    await waitFor(() => expect(saidas()).toBe(1));
  });

  it("envio pelo sistema com pendência abre a confirmação da lista e sai sem justificativa (#993)", async () => {
    servidor(() => detalhe(), { "/api/medicoes/5/envio-planilha/previa": { ...PREVIA, pendencias: [{ codigo: "peca", mensagem: "Falta a peça que o órgão exige: Memória de cálculo" }] } });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog");
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(await within(janela).findByText("Falta a peça que o órgão exige: Memória de cálculo")).toBeTruthy();
    expect(within(janela).queryByLabelText(/Justificativa/)).toBeNull();
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    // a janela de confirmacao lista o que falta; nada sai antes do "Confirmar e enviar"
    const conf = await screen.findByRole("dialog", { name: "Enviar a 4ª medição com pendências?" });
    expect(within(conf).getByText("Falta a peça que o órgão exige: Memória de cálculo")).toBeTruthy();
    expect(within(conf).getByText("protocolo@exemplo.com.br")).toBeTruthy();
    expect(api.mock.calls.some(c => c[0] === "/api/medicoes/5/envio-planilha")).toBe(false);
    // voltar para o e-mail nao envia
    fireEvent.click(within(conf).getByRole("button", { name: "Voltar para o e-mail" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /com pendências/ })).toBeNull());
    expect(api.mock.calls.some(c => c[0] === "/api/medicoes/5/envio-planilha")).toBe(false);
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: /com pendências/ })).getByRole("button", { name: "Confirmar e enviar" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/medicoes/5/envio-planilha")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha")![1].body);
    expect(corpo.pendencias_previa).toEqual(["Falta a peça que o órgão exige: Memória de cálculo"]);
    expect(corpo.justificativa).toBeUndefined();
  });

  it("pendências que mudaram depois da prévia (#953, parte C): a confirmação fecha e a prévia volta com a lista nova", async () => {
    const antes = { ...PREVIA, pendencias: [{ codigo: "carta_conferindo", mensagem: "Carta da medição: a conferência da assinatura ainda está rodando" }] };
    const depois = { ...PREVIA, pendencias: [{ codigo: "carta_conferencia", mensagem: "Carta da medição: Nenhuma página tem o carimbo do DocuSign" }] };
    let previas = 0;
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe();
      if (url === "/api/medicoes/5/envio-planilha/previa") return previas++ === 0 ? antes : depois;
      if (url === "/api/medicoes/5/envio-planilha") {
        throw new ApiErro(422, "As pendências mudaram depois da prévia: confira a prévia de novo antes de enviar",
          { codigo: "ANEXOS_MUDARAM", mensagem: "As pendências mudaram depois da prévia: confira a prévia de novo antes de enviar" });
      }
      return [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog");
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(await within(janela).findByText(/ainda está rodando/)).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: /com pendências/ })).getByRole("button", { name: "Confirmar e enviar" }));
    expect(await within(janela).findByText(/Nenhuma página tem o carimbo/)).toBeTruthy();
    expect(within(janela).getByText(/As pendências mudaram depois da prévia/)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: /com pendências/ })).toBeNull();
  });

  it("o fiscal trocado com o e-mail aberto: o envio leva quem a prévia sugeriu, e a recusa traz a fiscal nova no Para", async () => {
    const motivo = "Quem recebe este e-mail mudou depois que ele foi aberto (entrou: nova@exemplo.gov.br; saiu: antigo@exemplo.gov.br): confira o Para e o Cc e envie novamente";
    let previas = 0;
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe();
      if (url === "/api/medicoes/5/envio-planilha/previa") return { ...PREVIA, para: [previas++ === 0 ? "antigo@exemplo.gov.br" : "nova@exemplo.gov.br"] };
      if (url === "/api/medicoes/5/envio-planilha") throw new ApiErro(422, motivo, { codigo: "ANEXOS_MUDARAM", mensagem: motivo });
      return [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog");
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(await within(janela).findByText("antigo@exemplo.gov.br")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    expect(await within(janela).findByText("nova@exemplo.gov.br")).toBeTruthy();
    expect(within(janela).queryByText("antigo@exemplo.gov.br")).toBeNull();
    expect(within(janela).getByText(motivo)).toBeTruthy();
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha")![1].body);
    expect(corpo.sugeridos).toEqual({ para: ["antigo@exemplo.gov.br"], copia: PREVIA.copia });
  });

  it("um colega anexa um documento enquanto se escreve: a recusa traz os anexos de agora, e o segundo clique manda o que a pessoa escreveu", async () => {
    const corpoDe = (oQue: string) => `Prezados,\n\nSeguem ${oQue}.\n\nAtenciosamente,`;
    const antes = { ...PREVIA, pendencias: [], corpo: corpoDe("a carta e a planilha") };
    const fotos = { nome: "Fotos.pdf", tamanho: 9, sha256: "f".repeat(64) };
    const depois = { ...antes, corpo: corpoDe("a carta, a planilha e o registro fotográfico"), anexos: [...PREVIA.anexos, fotos] };
    let previas = 0;
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return detalhe();
      if (url === "/api/medicoes/5/envio-planilha/previa") return previas++ === 0 ? antes : depois;
      if (url !== "/api/medicoes/5/envio-planilha") return [];
      if (JSON.parse(String(opts!.body)).anexos_previa.length === depois.anexos.length) return { envio_id: 1 };
      throw new ApiErro(422, "Os anexos mudaram depois da prévia: confira o que vai no e-mail e envie novamente", { codigo: "ANEXOS_MUDARAM" });
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog"));
    fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    const texto = await janela.findByLabelText("Corpo do e-mail");
    texto.lastElementChild!.insertAdjacentHTML("beforebegin", "<div>Considerem o item 3.1 pela quantidade de outubro.</div>");
    fireEvent.input(texto);
    fireEvent.change(janela.getByRole("combobox", { name: "Cc" }), { target: { value: "supervisora@orgao-a.exemplo.com.br;" } });
    fireEvent.blur(janela.getByRole("combobox", { name: "Cc" }));
    const enviar = () => fireEvent.click(janela.getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    enviar();
    expect(await janela.findByText("Fotos.pdf")).toBeTruthy();
    expect(janela.getByText(/Os anexos mudaram/)).toBeTruthy();
    enviar();
    const idas = () => api.mock.calls.filter(c => c[0] === "/api/medicoes/5/envio-planilha").map(c => JSON.parse(c[1].body));
    await waitFor(() => expect(idas()).toHaveLength(2));
    expect(idas()[1].corpo).toContain("Considerem o item 3.1 pela quantidade de outubro.");
    expect(idas()[1].corpo).toContain("o registro fotográfico");
    expect(idas()[1].copia).toContain("supervisora@orgao-a.exemplo.com.br");
  });

  it("fechar a janela pelo Esc guarda o e-mail escrito; Descartar pergunta, e só aí ele se perde", async () => {
    api.mockImplementation(async (url: string) => (url === "/api/medicoes/5" ? detalhe()
      : url === "/api/medicoes/5/envio-planilha/previa" ? { ...PREVIA, pendencias: [] } : []));
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    passo();
    const abrir = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
      return within(screen.getByRole("dialog"));
    };
    let janela = await abrir();
    fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    fireEvent.change(await janela.findByLabelText("Assunto"), { target: { value: "Planilha com o item 4 revisto" } });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(confirmar).not.toHaveBeenCalled();
    janela = await abrir();
    expect((await janela.findByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Planilha com o item 4 revisto");
    fireEvent.click(janela.getByRole("button", { name: "Descartar" }));
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeTruthy();
    confirmar.mockReturnValue(true);
    fireEvent.click(janela.getByRole("button", { name: "Descartar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    janela = await abrir();
    expect((janela.getByLabelText(/Nº do ofício/) as HTMLInputElement).value).toBe("");
    confirmar.mockRestore();
  });

  it("o e-mail escrito volta também quando o nº veio da carta e a pessoa não o digitou", async () => {
    api.mockImplementation(async (url: string) => (url === "/api/medicoes/5" ? detalhe()
      : url === "/api/medicoes/5/envio-planilha/numero" ? { na_carta: "CT/301/EX/2026" }
      : url === "/api/medicoes/5/envio-planilha/previa" ? { ...PREVIA, pendencias: [] } : []));
    passo();
    const abrir = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
      return within(screen.getByRole("dialog"));
    };
    let janela = await abrir();
    await waitFor(() => expect((janela.getByLabelText(/Nº do ofício/) as HTMLInputElement).value).toBe("CT/301/EX/2026"));
    expect(janela.queryByLabelText("Assunto")).toBeNull();          // sem nada escrito, quem monta e' a pessoa
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    fireEvent.change(await janela.findByLabelText("Assunto"), { target: { value: "Planilha com o item 4 revisto" } });
    fireEvent.keyDown(document.body, { key: "Escape" });
    janela = await abrir();
    expect((await janela.findByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Planilha com o item 4 revisto");
  });

  describe("o e-mail escrito e fechado, quando ele sai por outro caminho", () => {
    let atual: DetalhePlanilha;
    beforeEach(() => {
      atual = detalhe();
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (url === "/api/medicoes/5") return atual;
        if (url.endsWith("/previa")) return { ...PREVIA, pendencias: [] };
        if (url === "/api/envios/liberar") { atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }); return { ok: true, concluido: "Registro do envio concluído." }; }
        if (op?.method === "POST") atual = detalhe();         // o Desfazer
        return url.endsWith("/desfazer") ? { ok: true } : [];
      });
    });
    const abrir = async () => { fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" })); return within(screen.getByRole("dialog")); };
    async function escreverEFechar() {
      const janela = await abrir();
      fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
      fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
      fireEvent.change(await janela.findByLabelText("Assunto"), { target: { value: "Planilha com o item 4 revisto" } });
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(recarregarPergunta()).toBe(true);
    }

    it("registrado por fora, não sobra nada guardado; o Desfazer traz o texto de volta", async () => {
      apiForm.mockImplementation(async () => { atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }); return { versao: 1, envio_auditoria_id: 77 }; });
      passo();
      await escreverEFechar();
      const form = within(screen.getByRole("region", { name: "Registrar envio externo" }));
      fireEvent.click(form.getByRole("button", { name: "Registrar envio externo" }));
      const aviso = (await screen.findByText("Envio registrado.")).closest(".k-toast") as HTMLElement;
      await waitFor(() => expect(recarregarPergunta()).toBe(false));
      fireEvent.click(within(aviso).getByRole("button", { name: "Desfazer" }));
      expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
      expect((await (await abrir()).findByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Planilha com o item 4 revisto");
    });

    it("concluído o registro do envio retido, também não", async () => {
      passo();
      await escreverEFechar();
      cleanup();
      atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 02/09 às 10:00." } });
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Concluir registro" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
      expect(await screen.findByText("Registro do envio concluído.")).toBeTruthy();
      await waitFor(() => expect(recarregarPergunta()).toBe(false));
    });

    it("a revisão registrada antes do envio não o perde: ele abre na versão nova, com o que se escreveu", async () => {
      passo();
      await escreverEFechar();
      cleanup();
      atual = detalhe({ planilhas: [V1, V2] });
      passo();
      expect((await (await abrir()).findByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Planilha com o item 4 revisto");
    });
  });

  it("onde o sistema não envia (MT-PAR, SES), o motivo aparece e fica só o registro externo", async () => {
    const motivo = "Na SES-MT não há envio da planilha/carta: a medição vai com a nota";
    servidor(() => detalhe({}, { disponivel: false, motivo }));
    passo();
    expect(await screen.findByText(motivo)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar ao órgão" })).toBeNull();
    expect(screen.getByRole("button", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.queryByText("Documentos que o órgão exige")).toBeNull();
  });

  it("Registrar revisão abre a caixa: motivo com 10 caracteres ou mais, os arquivos, e a confirmação na mensagem", async () => {
    let atual = detalhe();
    servidor(() => atual, { "/api/contratos/9/planilhas/avisos?tipo=execucao&numero=4&competencia=2026-08&periodo_inicio=2026-08-01": { avisos: ["O período se sobrepõe ao da 3ª medição"] } });
    apiForm.mockImplementation(async () => { atual = detalhe({ planilhas: [V1, V2] }); return { versao: 2 }; });
    const aoMudar = vi.fn();
    passo({ aoMudar });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    expect(screen.getByText("Versão vigente")).toBeTruthy();
    expect((within(form).getByLabelText(/Valor solicitado/) as HTMLInputElement).value).toBe("12.345,67");
    expect(await within(form).findByText("O período se sobrepõe ao da 3ª medição")).toBeTruthy();
    fireEvent.change(within(form).getByLabelText(/Motivo/), { target: { value: "curto" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
    expect(await within(form).findByText("Escreva o motivo da revisão, com 10 caracteres ou mais.")).toBeTruthy();
    expect(within(form).getByText("Anexe a carta de ofício assinada.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    const [entradaOficio, entradaPlanilha] = form.querySelectorAll<HTMLInputElement>("input[type=file]");
    fireEvent.change(entradaOficio, { target: { files: [new File(["%PDF-1.4"], "oficio-rev01.pdf", { type: "application/pdf" })] } });
    fireEvent.change(entradaPlanilha, { target: { files: [new File(["PK"], "planilha-rev01.xlsx")] } });
    expect(within(form).getByText("oficio-rev01.pdf")).toBeTruthy();
    // o valor colado que o campo recusa nao vai calado com o antigo
    const valor = within(form).getByLabelText(/Valor solicitado/);
    fireEvent.paste(valor, { clipboardData: { getData: () => "11000.00" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
    expect(apiForm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(valor);
    fireEvent.change(valor, { target: { value: "12.345,60" } });
    fireEvent.change(valor, { target: { value: "12.345,67" } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/planilhas");
    expect([fd.get("motivo"), fd.get("periodo_inicio"), fd.get("periodo_fim"), fd.get("valor")])
      .toEqual(["Fiscal pediu a retirada do item 3.2", "2026-08-01", "2026-08-31", "12.345,67"]);
    expect((fd.get("oficio") as File).name).toBe("oficio-rev01.pdf");
    // no alto do passo, ficava fora da vista de quem clicou no fim da caixa
    const aviso = (await screen.findByText("Revisão registrada: Versão 2 da 4ª medição.")).closest(".k-toast")!;
    expect(aviso.querySelector(".k-toast__texto")!.textContent).toBe("Falta registrar o envio da Versão 2 ao órgão.");
    expect(aoMudar).toHaveBeenCalled();
    expect(await screen.findByRole("table", { name: "Versões da planilha e carta" })).toBeTruthy();
  });

  it("a revisão lê a planilha: o digitado por cima fica, com o aviso do que ela diz; sem leitura, volta o valor da versão vigente", async () => {
    servidor(() => detalhe());
    const lido = { valor_centavos: 11_000_01 as number | null, arquivo: "v2.xlsx", origem: "Resumo!E10", confirmou: "Medição!H6", motivo: null as string | null, avisos: [] };
    let medicao = lido;
    apiForm.mockImplementation(async () => ({ medicao, reajuste: { ...lido, valor_centavos: null, motivo: "sem aba" } }));
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    const valor = () => within(form).getByLabelText(/Valor solicitado/) as HTMLInputElement;
    const anexar = (nome: string) => fireEvent.change([...form.querySelectorAll("input[type=file]")].at(-1)!, { target: { files: [new File(["PK"], nome)] } });
    anexar("v2.xlsx");
    await waitFor(() => expect(valor().value).toBe("11.000,01"));
    expect(["numero", "medicao_id"].map(k => (apiForm.mock.calls[0][1] as FormData).get(k))).toEqual(["4", "5"]);
    fireEvent.click(within(form).getByRole("button", { name: "Tirar v2.xlsx" }));
    await waitFor(() => expect(valor().value).toBe("12.345,67"));
    medicao = { ...lido, valor_centavos: null, motivo: "falta outra aba para conferir" };
    anexar("v3.xlsx");
    expect(valor().value).toBe("");
    expect(await within(form).findByText("Planilha não lida: falta outra aba para conferir.")).toBeTruthy();
    expect(valor().value).toBe("12.345,67");
    fireEvent.click(within(form).getByRole("button", { name: "Tirar v3.xlsx" }));
    fireEvent.change(valor(), { target: { value: "9.000,00" } });
    medicao = lido;
    anexar("v4.xlsx");
    expect(await within(form).findByText(/A planilha diz R\$\s11\.000,01, lido de Resumo!E10/)).toBeTruthy();
    expect(valor().value).toBe("9.000,00");
  });

  it("a revisão da planilha do reajuste usa o total do reajuste, e não o da medição que a planilha também traz", async () => {
    servidor(() => ({ ...detalhe(), tipo: "reajuste", pedido_da_principal_centavos: 888_888_87 }));
    const lido = { arquivo: "reajuste-v2.xlsx", confirmou: "Controle!F8", motivo: null, avisos: [] };
    apiForm.mockImplementation(async () => ({ medicao: { ...lido, valor_centavos: 888_888_87, origem: "Resumo!E10" },
      reajuste: { ...lido, valor_centavos: 41_000_03, origem: "Reajuste!H12" } }));
    passo({ m: { ...M, tipo: "reajuste" } });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    fireEvent.change([...form.querySelectorAll("input[type=file]")].at(-1)!, { target: { files: [new File(["PK"], "reajuste-v2.xlsx")] } });
    expect(await within(form).findByText(/Lido de Reajuste!H12, conferido com Controle!F8/)).toBeTruthy();
    expect((within(form).getByLabelText(/Valor solicitado/) as HTMLInputElement).value).toBe("41.000,03");
    // o arquivo so' de reajuste se confere contra o pedido da medicao
    expect((apiForm.mock.calls[0][1] as FormData).get("medicao_valor")).toBe("888.888,87");
  });

  it("na revisão do reajuste, os avisos de período são os da medição que ele acompanha; sem ela, nada se pergunta", async () => {
    const avisos = () => api.mock.calls.map(([u]) => String(u)).filter(u => u.includes("/planilhas/avisos"));
    const daMedicao = "/api/contratos/9/planilhas/avisos?tipo=projeto&numero=4&competencia=2026-08&periodo_inicio=2026-08-01";
    servidor(() => ({ ...detalhe(), tipo: "reajuste", tipo_da_principal: "projeto" }), { [daMedicao]: { avisos: ["O período pula dias: a 3ª medição terminou em 25/07/2026"] } });
    passo({ m: { ...M, tipo: "reajuste" } });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    expect(await screen.findByText("O período pula dias: a 3ª medição terminou em 25/07/2026")).toBeTruthy();
    expect(avisos()).toEqual([daMedicao]);
    cleanup(); api.mockClear();
    servidor(() => ({ ...detalhe(), tipo: "reajuste", tipo_da_principal: null }));
    passo({ m: { ...M, tipo: "reajuste" } });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    await new Promise(ok => setTimeout(ok, 400));
    expect(avisos()).toEqual([]);
  });

  it("a versão que o colega já enviou: a recusa fica no alto do passo relido, e não some com o formulário", async () => {
    const JA = "A versão 1 da planilha/carta já foi enviada: para enviar de novo, registre uma revisão";
    let atual = detalhe();
    servidor(() => atual);
    const aoRecusar = vi.fn();
    apiForm.mockImplementation(async () => { atual = detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }); throw new ApiErro(422, JA); });
    passo({ aoRecusar });
    const form = await screen.findByRole("region", { name: "Registrar envio externo" });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo" }));
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(screen.getByText(JA)).toBeTruthy();
    expect(aoRecusar).toHaveBeenCalledTimes(1);
  });

  it("a revisão que entrou no meio: o servidor diz de quem é, o digitado fica, e só o segundo clique registra no lugar dela", async () => {
    servidor(() => detalhe());
    const AVISO = "A versão 2 foi registrada por Administração em 05/11/2026, às 10:12, com R$ 30.000,01, depois de esta página abrir. Confira antes: a sua entra no lugar dela";
    apiForm.mockRejectedValueOnce(new ApiErro(409, AVISO, { codigo: "REVISAO_MAIS_NOVA", mensagem: AVISO, versao: 2 })).mockResolvedValue({ versao: 3 });
    const aoRecusar = vi.fn();
    passo({ aoRecusar });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    fireEvent.change(within(form).getByLabelText(/^Motivo/), { target: { value: "ajuste pedido pelo órgão" } });
    for (const [i, nome] of ["oficio.pdf", "planilha.pdf"].entries()) {
      fireEvent.change(form.querySelectorAll("input[type=file]")[i === 0 ? 0 : form.querySelectorAll("input[type=file]").length - 1],
        { target: { files: [new File(["x"], nome)] } });
    }
    fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
    expect(await screen.findByText(AVISO)).toBeTruthy();
    expect((screen.getByLabelText(/^Motivo/) as HTMLTextAreaElement).value).toBe("ajuste pedido pelo órgão");
    expect(aoRecusar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Registrar como Versão 3" }));
    expect(await screen.findByText("Revisão registrada: Versão 3 da 4ª medição.")).toBeTruthy();
    expect(apiForm.mock.calls.map(c => (c[1] as FormData).get("versao_vista"))).toEqual(["1", "2"]);
  });

  it("Registrar revisão diz quanto dos arquivos já subiu e que o servidor confere; a recusa deixa tudo preenchido", async () => {
    servidor(() => detalhe());
    const envio = envioNaMao();
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    fireEvent.change(within(form).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    const [entradaOficio, entradaPlanilha] = form.querySelectorAll<HTMLInputElement>("input[type=file]");
    fireEvent.change(entradaOficio, { target: { files: [new File(["%PDF-1.4"], "oficio-rev01.pdf", { type: "application/pdf" })] } });
    fireEvent.change(entradaPlanilha, { target: { files: [new File(["PK"], "planilha-rev01.pdf")] } });
    const registrar = within(form).getByRole("button", { name: "Registrar revisão" });
    fireEvent.click(registrar);
    expect(registrar.textContent).toBe("Registrando…");
    envio.andar(40);
    expect(registrar.textContent).toBe("Enviando… 40%");
    await demorar();
    expect(within(form).getByRole("progressbar", { name: "Envio dos arquivos" }).textContent).toMatch(/^Enviando 2 arquivos, 100\sKB: 40%$/);
    fireEvent.click(registrar);
    expect(apiForm).toHaveBeenCalledTimes(1);
    envio.andar(100);
    expect(registrar.textContent).toBe("Conferindo…");
    await envio.fim(new ApiErro(422, "A planilha não abre"));
    expect(within(form).getByRole("alert").textContent).toBe("A planilha não abre");
    expect(within(form).queryByRole("progressbar")).toBeNull();
    expect(registrar.textContent).toBe("Registrar revisão");
    expect((within(form).getByLabelText(/Motivo/) as HTMLTextAreaElement).value).toBe("Fiscal pediu a retirada do item 3.2");
    expect([within(form).getByText("oficio-rev01.pdf"), within(form).getByText("planilha-rev01.pdf")]).toHaveLength(2);
  });

  it("obra com a carta montada pelo sistema: a revisão vai sem a carta assinada e a confirmação manda montar (#954, parte D)", async () => {
    let atual = detalhe({}, { carta_montada: true });
    servidor(() => atual);
    apiForm.mockImplementation(async () => { atual = detalhe({ planilhas: [V1, V2] }, { carta_montada: true }); return { versao: 2 }; });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
    expect(within(form).queryByText("Carta de Ofício assinada (PDF)")).toBeNull();
    fireEvent.change(within(form).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu a retirada do item 3.2" } });
    const entradas = form.querySelectorAll<HTMLInputElement>("input[type=file]");
    expect(entradas).toHaveLength(1);
    fireEvent.change(entradas[0], { target: { files: [new File(["PK"], "planilha-rev01.pdf")] } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(fd.get("oficio")).toBeNull();
    expect((fd.get("planilha") as File).name).toBe("planilha-rev01.pdf");
    expect(await screen.findByText("Falta montar a carta e registrar o envio da Versão 2 ao órgão.")).toBeTruthy();
  });

  it("revisão registrada e não enviada é a vez: “… · Versão 2”, sem Registrar revisão, com Versões e Comparar versões; avisa a página", async () => {
    const lido = (v: number) => ({ valor_centavos: v, motivo: null });
    const comparacao = { comparavel: true, estrutura_mudou: false,
      de: { versao: 1, planilha_id: 31, total_centavos: 12_345_67, medicao: lido(12_345_67), reajuste: { valor_centavos: null, motivo: "sem a aba de reajuste" } },
      para: { versao: 2, planilha_id: 32, total_centavos: 12_000_00, medicao: lido(12_000_00), reajuste: lido(617_29) },
      diferenca_centavos: -345_67, itens: [{ codigo: "3.2", discriminacao: "Fresagem", unidade: "m²", situacao: "alterado", quantidade_de: "4380",
        quantidade_para: "4200", valor_de_centavos: 182_646_00, valor_para_centavos: 175_140_00, diferenca_centavos: -7_506_00 }] };
    servidor(() => detalhe({ ...ENVIADA, planilhas: [V1, V2] }, { envios: [externo(1)] }), { "/api/medicoes/5/planilhas/comparacao?de=1&para=2": comparacao });
    const aoRevisaoPendente = vi.fn();
    passo({ aoRevisaoPendente });
    const form = await screen.findByRole("region", { name: "Registrar envio externo · Versão 2" });
    expect(within(form).getByRole("button", { name: "Registrar envio externo · Versão 2" })).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Registrar revisão" })).toBeNull();
    expect(screen.getByRole("table", { name: "Versões da planilha e carta" })).toBeTruthy();
    expect(screen.getByText("Fiscal pediu a retirada do item 3.2")).toBeTruthy();
    const resumo = await screen.findByText("Comparar versões");
    expect(resumo.closest("details")).toBeTruthy();
    expect((await screen.findByRole("table", { name: "Alterações da versão 1 para a versão 2" })).textContent).toContain("−R$ 7.506,00");
    // os totais do leitor sempre: o que ele nao leu aparece como "Não lido", sem diferenca
    const totais = within(screen.getByRole("table", { name: "Totais da versão 1 e da versão 2" })).getAllByRole("row");
    expect(totais[1].textContent).toBe("MediçãoR$ 12.345,67R$ 12.000,00−R$ 345,67");
    expect(totais[2].textContent).toBe("ReajusteNão lidoR$ 617,29—");
    expect(within(totais[2]).getByText("Não lido").getAttribute("title")).toBe("sem a aba de reajuste");
    await waitFor(() => expect(aoRevisaoPendente).toHaveBeenCalledWith(true));
  });

  it("revisão por enviar: corrige-se (outra versão no lugar) ou, registrada por engano, volta-se à versão enviada, com motivo", async () => {
    const V3 = { ...V1, id: 33, versao: 3, motivo: "Volta à versão 1", volta_a: 1, fato: "anexada" as const, fato_em: "2026-09-05T12:00:00Z" };
    let atual = detalhe({ ...ENVIADA, planilhas: [V1, V2] }, { envios: [externo(1)] });
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (opts?.method === "POST") { atual = detalhe({ ...ENVIADA, planilhas: [V1, V2, V3] }, { disponivel: false, envios: [externo(1)] }); return { versao: 3 }; }
      return url === "/api/medicoes/5" ? atual : [];
    });
    const aoRevisaoPendente = vi.fn();
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao, aoRevisaoPendente });
    fireEvent.click(await screen.findByRole("button", { name: "Corrigir a revisão" }));
    const form = screen.getByRole("region", { name: "Registrar revisão Versão 3" });
    expect((within(form).getByLabelText(/Valor solicitado/) as HTMLInputElement).value).toBe("12.000,00");
    fireEvent.click(within(form).getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar à versão enviada" }));
    const janela = within(screen.getByRole("dialog", { name: "Voltar à versão enviada" }));
    fireEvent.click(janela.getByRole("button", { name: "Descartar a revisão" }));
    expect(janela.getByText("Escreva o motivo, com 10 caracteres ou mais.")).toBeTruthy();
    fireEvent.change(janela.getByLabelText(/Motivo/), { target: { value: "a planilha era de outra obra" } });
    fireEvent.click(janela.getByRole("button", { name: "Descartar a revisão" }));
    expect(await screen.findByText("Revisão descartada: a versão 2 não vai ao órgão.")).toBeTruthy();
    const post = api.mock.calls.find(c => c[1]?.method === "POST")!;
    expect([post[0], JSON.parse(post[1].body)]).toEqual(["/api/medicoes/5/planilhas/voltar", { versao: 2, motivo: "a planilha era de outra obra" }]);
    // a vez passou: o envio não se oferece de novo, e a tabela diz o que houve
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(screen.getByText("Volta à versão 1 em 05/09/2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Voltar à versão enviada" })).toBeNull();
    expect(aoRevisaoPendente).toHaveBeenLastCalledWith(false);
  });

  it("documentos que o órgão exige: “N de M”, o que vai no ofício, o anexado com o X e o que falta com Anexar", async () => {
    servidor(() => detalhe({}, { pecas: [{ id: 8, tipo: "fotos", nome: "fotos.pdf", tamanho: 4_800_000, criado_em: "2026-09-01 12:00:00" } as never], pecas_do_orgao: [
      { tipo: "fotos", rotulo: "Relatório fotográfico", exigida: true, no_oficio: false },
      { tipo: "memoria", rotulo: "Memória de cálculo", exigida: true, no_oficio: true },
      { tipo: "laudo", rotulo: "Laudo dos ensaios", exigida: true, no_oficio: false }] }));
    apiForm.mockResolvedValue({ id: 9 });
    passo();
    const titulo = await screen.findByText("Documentos que o órgão exige");
    const bloco = titulo.closest(".k-pilha--3") as HTMLElement;
    expect(within(bloco).getByText("2 de 3")).toBeTruthy();
    expect(within(bloco).getByText("incluída no ofício")).toBeTruthy();
    expect(within(bloco).getByText(/fotos\.pdf · 4,6 MB · anexado em 01\/09\/2026/)).toBeTruthy();
    expect(within(bloco).getByRole("button", { name: "Remover fotos.pdf" })).toBeTruthy();
    expect(within(bloco).getByText("faltando")).toBeTruthy();
    fireEvent.click(within(bloco).getByRole("button", { name: "Anexar Laudo dos ensaios" }));
    fireEvent.change(bloco.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "laudo.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/envio-planilha/pecas");
    expect(fd.get("tipo")).toBe("laudo");
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
  });

  it("Anexar mostra o arquivo subindo; na recusa, “Tentar novamente” manda o mesmo arquivo para o mesmo documento", async () => {
    servidor(() => detalhe({}, { pecas_do_orgao: [
      { tipo: "fotos", rotulo: "Relatório fotográfico", exigida: true, no_oficio: false },
      { tipo: "laudo", rotulo: "Laudo dos ensaios", exigida: true, no_oficio: false }] }));
    const envio = envioNaMao();
    const trazidos = vigiarAVista();
    const aoMudar = vi.fn();
    passo({ aoMudar });
    const bloco = (await screen.findByText("Documentos que o órgão exige")).closest(".k-pilha--3") as HTMLElement;
    fireEvent.click(within(bloco).getByRole("button", { name: "Anexar Laudo dos ensaios" }));
    fireEvent.change(bloco.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF"], "laudo.pdf", { type: "application/pdf" })] } });
    const ficha = () => bloco.querySelector<HTMLElement>(".k-anexo-arquivo")!;
    await demorar();
    expect(ficha().textContent).toBe("laudo.pdfEnviando…");
    expect(trazidos).toEqual([ficha()]);       // nasce no fim da lista, que pode ser comprida
    envio.andar(40);
    expect(ficha().textContent).toMatch(/^laudo\.pdfEnviando… 40% de 100\sKB$/);
    // parado sem `disabled`, que tiraria o foco de quem acabou de escolher o arquivo
    const outro = within(bloco).getByRole("button", { name: "Anexar Relatório fotográfico" }) as HTMLButtonElement;
    expect([outro.disabled, outro.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await envio.fim(new ApiErro(422, "O PDF não abre"));
    expect(within(bloco).getByRole("alert").textContent).toContain("O PDF não abre");
    // a pessoa abre a escolha de outro documento e desiste: a ficha continua sendo do laudo
    fireEvent.click(within(bloco).getByRole("button", { name: "Anexar Relatório fotográfico" }));
    fireEvent.click(within(bloco).getByRole("button", { name: "Tentar novamente" }));
    await envio.fim({ id: 9 });
    expect(apiForm.mock.calls.map(c => [(c[1] as FormData).get("tipo"), ((c[1] as FormData).get("arquivo") as File).name])).toEqual([["laudo", "laudo.pdf"], ["laudo", "laudo.pdf"]]);
    expect(await screen.findByText("Documento anexado.")).toBeTruthy();
    await sairDaVista();
    expect(ficha()).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("envio iniciado e não concluído: avisa a página, mostra o aviso e abre a liberação", async () => {
    servidor(() => detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia" } }));
    const aoEnvioReservado = vi.fn();
    passo({ aoEnvioReservado });
    expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();
    await waitFor(() => expect(aoEnvioReservado).toHaveBeenCalledWith(true));
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    expect(screen.getByRole("dialog", { name: "Liberar o envio retido" })).toBeTruthy();
  });

  it("o envio que saiu e ficou sem o registro final: o aviso diz que saiu e oferece concluir", async () => {
    servidor(() => detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 12/11 às 10:05, pela conta engenharia@exemplo.com.br, com o assunto “Nota fiscal”. Não envie de novo: conclua o registro do envio." } }));
    passo();
    expect(await screen.findByText(/^Este e-mail já saiu em 12\/11/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Liberar o envio" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Concluir registro" }));
    expect(screen.getByRole("dialog", { name: "Concluir o registro do envio" })).toBeTruthy();
  });

  it("depois do erro no envio pelo sistema, o passo se lê de novo e mostra o aviso do envio retido", async () => {
    let atual = detalhe();
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (url === "/api/medicoes/5/envio-planilha/previa") return PREVIA;
      if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") {
        atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 02/09 às 10:00." } });
        throw new ApiErro(500, "O e-mail SAIU, mas o registro no sistema falhou.");
      }
      return [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" }));
    fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    await janela.findByLabelText("Assunto");
    fireEvent.click(janela.getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    expect(await janela.findByText(/O e-mail SAIU/)).toBeTruthy();
    // no passo, atras da janela, e na propria janela
    await waitFor(() => expect(screen.getAllByText("Este e-mail já saiu em 02/09 às 10:00.")).toHaveLength(2));
    expect(screen.getAllByRole("button", { name: "Concluir registro" })).toHaveLength(2);
  });

  it.each([["a sessão acabou", 401], ["a rede caiu", 0], ["o servidor reiniciou", 502]])("o e-mail escrito fica na janela quando o envio e a releitura falham: %s", async (_, status) => {
    let caiu = false;
    api.mockImplementation(async (url: string) => {
      if (caiu) throw new ApiErro(status, "O pedido falhou.");
      return url === "/api/medicoes/5" ? detalhe({ ...ENVIADA, planilhas: [V1, V2] }) : url === "/api/medicoes/5/envio-planilha/previa" ? PREVIA : [];
    });
    const aoRevisaoPendente = vi.fn();
    passo({ aoRevisaoPendente });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" }));
    fireEvent.change(janela.getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(janela.getByRole("button", { name: "Montar o e-mail" }));
    fireEvent.change(await janela.findByLabelText("Assunto"), { target: { value: "Assunto que a pessoa escreveu" } });
    caiu = true;
    fireEvent.click(janela.getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    // sem a resposta, o e-mail pode ter saido: a tela pergunta por uns segundos antes de dizer que nao sabe
    expect(await janela.findByText(status === 0 ? /o e-mail pode ter saído\. Confira a caixa de Enviados/ : "O pedido falhou.", {}, { timeout: 8000 })).toBeTruthy();
    await new Promise(ok => setTimeout(ok, 20));
    expect((janela.getByLabelText("Assunto") as HTMLInputElement).value).toBe("Assunto que a pessoa escreveu");
    // sem saber da revisao, a pagina trocaria o passo pela falha e fecharia a janela
    expect(aoRevisaoPendente).not.toHaveBeenCalledWith(null);
  }, 10_000);

  it("a leitura falha: avisa a página com null e oferece Tentar novamente", async () => {
    // so' a leitura da medicao falha (#953: as cartas sao lidas ao lado, na mesma montagem)
    servidor(() => { throw new Error("falhou"); });
    const aoRevisaoPendente = vi.fn();
    passo({ aoRevisaoPendente });
    await waitFor(() => expect(aoRevisaoPendente).toHaveBeenCalledWith(null));
    servidor(() => detalhe());
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("region", { name: "Registrar envio externo" })).toBeTruthy();
    await waitFor(() => expect(aoRevisaoPendente).toHaveBeenCalledWith(false));
  });

  it("#953: com as cartas do sistema, o bloco Cartas aparece no passo; sem envio pelo sistema, não", async () => {
    const cartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: false, carta_da_versao: false, com_envio: true, pronta: null, arquivos: [],
      cartas: [{ papel: "medicao", rotulo: "Carta da medição", data: "2026-12-06", destinatario: ["Secretaria de Exemplo"], ac: [], referencia: "",
        assunto: "", vocativo: "", corpo: "", numero_oficio: null, na_carta: null, montada: null, faltam: [] }] };
    servidor(() => detalhe({ planilhas: [{ ...V1, arquivo: null } as typeof V1] }), { "/api/medicoes/5/cartas": cartas });
    passo();
    const tabela = await screen.findByRole("table", { name: "Cartas da medição" });
    expect(within(tabela).getByRole("button", { name: "Montar PDF" })).toBeTruthy();
    cleanup();
    servidor(() => detalhe(), { "/api/medicoes/5/cartas": { ...cartas, com_envio: false } });
    passo();
    await screen.findByRole("region", { name: "Registrar envio externo" });
    expect(screen.queryByRole("table", { name: "Cartas da medição" })).toBeNull();
  });

  it("revisão pendente com a carta por montar: o passo deixa montar a carta, anexar os documentos e registrar o envio externo", async () => {
    const cartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: false, carta_da_versao: false, com_envio: true, pronta: null, arquivos: [],
      cartas: [{ papel: "medicao", rotulo: "Carta da medição", data: "2026-12-06", destinatario: ["Secretaria de Exemplo"], ac: [], referencia: "",
        assunto: "", vocativo: "", corpo: "", numero_oficio: null, na_carta: null, montada: null, faltam: [] }] };
    servidor(() => detalhe({ ...ENVIADA, planilhas: [V1, { ...V2, arquivo: null } as typeof V2] }, { disponivel: false, motivo: "Monte a carta da medição",
      envios: [externo(1)], pecas_do_orgao: [{ tipo: "laudo", rotulo: "Laudo dos ensaios", exigida: true, no_oficio: false }] }), { "/api/medicoes/5/cartas": cartas });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    const tabela = await screen.findByRole("table", { name: "Cartas da medição" });
    expect(within(tabela).getByRole("button", { name: "Montar PDF" })).toBeTruthy();
    const form = within(screen.getByRole("region", { name: "Registrar envio externo · Versão 2" }));
    expect(form.getByText("Monte a carta da medição")).toBeTruthy();
    expect(form.queryByRole("button", { name: "Enviar ao órgão" })).toBeNull();
    expect(screen.getByRole("button", { name: /Anexar.*Laudo dos ensaios/ })).toBeTruthy();
  });

  it("#953 (Q14): obra sem texto cadastrado, com a carta pronta anexada: o envio pede o nº do ofício digitado", async () => {
    const cartas = { medicao_id: 5, cadastrado: false, aviso: "Sem texto cadastrado", com_reajuste: false, carta_da_versao: false,
      com_envio: true, pronta: { arquivo: "carta.pdf" }, arquivos: [], cartas: [] };
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe({ planilhas: [{ ...V1, arquivo: null } as typeof V1] });
      if (url === "/api/medicoes/5/cartas") return cartas;
      if (url === "/api/medicoes/5/envio-planilha/previa") return PREVIA;
      return [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(((await within(janela).findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(PREVIA.assunto);
    expect(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha/previa")![1].body).toBe(JSON.stringify({ numero_oficio: "301" }));
  });

  it("#953: as cartas do sistema chegam depois de a janela de envio abrir: o e-mail se monta sozinho", async () => {
    const cartas = { medicao_id: 5, cadastrado: true, aviso: null, com_reajuste: false, carta_da_versao: false, com_envio: true, pronta: null, arquivos: [],
      cartas: [{ papel: "medicao", rotulo: "Carta da medição", data: "2026-12-06", destinatario: [], ac: [], referencia: "",
        assunto: "", vocativo: "", corpo: "", numero_oficio: "CT-301-LT-2026", na_carta: null, montada: null, faltam: [] }] };
    let soltar: (v: unknown) => void = () => {};
    const chegam = new Promise(r => { soltar = r; });
    api.mockImplementation(async (url: string) => {
      if (url === "/api/medicoes/5") return detalhe({ planilhas: [{ ...V1, arquivo: null } as typeof V1] });
      if (url === "/api/medicoes/5/cartas") return chegam;
      if (url === "/api/medicoes/5/envio-planilha/previa") return PREVIA;
      return [];
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    expect(within(janela).getByLabelText(/Nº do ofício/)).toBeTruthy();
    soltar(cartas);
    expect(((await within(janela).findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(PREVIA.assunto);
    expect(within(janela).queryByLabelText(/Nº do ofício/)).toBeNull();
  });

  it("#953 (Q10): com a carta montada, o que vai no ofício se anexa no passo; a peça que é a planilha impressa, não", async () => {
    const pecas_do_orgao = [
      { tipo: "boletim", rotulo: "Memória de cálculo", exigida: true, no_oficio: true, na_planilha: true },
      { tipo: "croqui", rotulo: "Croqui de localização", exigida: true, no_oficio: true },
      { tipo: "fotos", rotulo: "Registro fotográfico", exigida: false, no_oficio: false }];
    servidor(() => detalhe({}, { pecas_do_orgao, carta_montada: true }));
    passo();
    const bloco = (await screen.findByText("Documentos que o órgão exige")).closest(".k-pilha--3") as HTMLElement;
    expect(within(bloco).getByText("incluída no PDF da planilha")).toBeTruthy();
    expect(within(bloco).queryByRole("button", { name: "Anexar Memória de cálculo" })).toBeNull();
    expect(within(bloco).getByRole("button", { name: "Anexar Croqui de localização" })).toBeTruthy();
    expect(within(bloco).getByText("1 de 2")).toBeTruthy();
    cleanup();
    servidor(() => detalhe({}, { pecas_do_orgao }));           // sem a carta montada: as duas vao na carta assinada
    passo();
    const antes = (await screen.findByText("Documentos que o órgão exige")).closest(".k-pilha--3") as HTMLElement;
    expect(within(antes).getAllByText("incluída no ofício")).toHaveLength(2);
    expect(within(antes).queryByRole("button", { name: "Anexar Croqui de localização" })).toBeNull();
  });

  it("a carta do reajuste que foi por fora aparece no conteúdo do envio, com Baixar (#1078)", async () => {
    servidor(() => detalhe({ carta_reajuste: { id: 31, nome: "carta reajuste.pdf", tamanho: 2048 } }));
    passo({ podeEditar: false });
    expect(await screen.findByText("Conteúdo do envio ao órgão")).toBeTruthy();
    expect(screen.getByText("Carta do reajuste · carta reajuste.pdf")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Baixar a carta do reajuste" }).getAttribute("href")).toBe("/api/medicoes/5/planilha-arquivos/31");
  });

  it("diretoria: aguardando a engenharia, os pares e o conteúdo, sem formulário nem botão", async () => {
    servidor(() => detalhe());
    passo({ podeEditar: false });
    expect(await screen.findByText("Aguardando o registro do envio pela engenharia")).toBeTruthy();
    expect(screen.getByText("Enviada em")).toBeTruthy();
    expect(screen.getByText("Conteúdo do envio ao órgão")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("Passo Planilha e carta: feito", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("a tabela dos envios (mais novo em cima) com o selo, a nota, as versões e o conteúdo", async () => {
    servidor(() => detalhe({ ...ENVIADA, planilhas: [V1, V2] }, { disponivel: false, envios: [
      externo(1, { meio: "E-mail", numero_protocolo: null }),
      externo(2, { enviado_em: "2026-09-05", numero_oficio: "CT-318-LT-2026", link_siga: "https://siga.exemplo.gov.br/p/1", numero_protocolo: null })] }));
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao, atual: "Análise do órgão", aoIrAtual: vi.fn() });
    // #1072: sem o aviso "Feito em … Ir ao passo atual" (pedido do dono)
    const linhas = within(await screen.findByRole("table", { name: "Envios da planilha e carta" })).getAllByRole("row");
    expect(within(linhas[1]).getByRole("rowheader").textContent).toBe("Versão 2");
    expect(within(linhas[1]).getByText("CT-318-LT-2026")).toBeTruthy();
    expect(within(linhas[1]).getByRole("link", { name: "Abrir no SIGA" }).getAttribute("href")).toBe("https://siga.exemplo.gov.br/p/1");
    expect(within(linhas[1]).getByText("Fora do sistema")).toBeTruthy();
    expect(within(linhas[2]).getByText("E-mail")).toBeTruthy();
    expect(screen.getByText(/Registrar solicitação de revisão/)).toBeTruthy();
    expect(screen.getByRole("table", { name: "Versões da planilha e carta" })).toBeTruthy();
    expect(screen.getByText("Carta CT-318-LT-2026 assinada")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /Registrar envio externo/ })).toBeNull();
  });

  it.each([true, false])("a versão que ficou retida segue com o aviso depois do boletim, que o espelho espera ela se resolver (quem edita: %s)", async podeEditar => {
    servidor(() => detalhe({ ...ENVIADA, estado: "boletim_recebido", planilhas: [V1, V2] }, { disponivel: false, envios: [externo(2)],
      reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "encerrar" } }));
    passo({ podeEditar });
    await screen.findByRole("table", { name: "Envios da planilha e carta" });
    expect(!!screen.queryByText("Envio iniciado e não concluído por Engenharia.")).toBe(podeEditar);
    if (!podeEditar) return;
    fireEvent.click(screen.getByRole("button", { name: "Liberar o envio" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" })).toBeTruthy();
  });

  it("#966: Registrar reajuste atrasado pede valor e planilha, grava e leva à página do reajuste", async () => {
    servidor(() => detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
    apiForm.mockResolvedValue({ medicao_id: 77, versao: 1, estado: "planilha_gerada" });
    const ir = vi.spyOn(rota, "ir").mockImplementation(() => {});
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar reajuste atrasado" }));
    const form = screen.getByRole("region", { name: "Registrar reajuste atrasado" });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar reajuste" }));
    expect(await within(form).findByText("Informe o valor do reajuste.")).toBeTruthy();
    expect(within(form).getByText("Anexe a planilha de reajuste.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText(/Valor do reajuste/), { target: { value: "1.234,56" } });
    fireEvent.change(form.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files: [new File(["PK"], "reajuste.xlsx")] } });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar reajuste" }));
    await waitFor(() => expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 9, id: 77 }, { forcar: true }));
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/reajuste-atrasado");
    expect([fd.get("valor"), fd.get("data_base_mes"), (fd.get("planilha") as File).name]).toEqual(["1.234,56", null, "reajuste.xlsx"]);
    ir.mockRestore();
  });

  it("#966: Registrar reajuste diz quanto da planilha já subiu; a recusa deixa a planilha escolhida", async () => {
    servidor(() => detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
    const envio = envioNaMao();
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Registrar reajuste atrasado" }));
    const form = screen.getByRole("region", { name: "Registrar reajuste atrasado" });
    fireEvent.change(within(form).getByLabelText(/Valor do reajuste/), { target: { value: "1.234,56" } });
    fireEvent.change(form.querySelector<HTMLInputElement>("input[type=file]")!, { target: { files: [new File(["PK"], "reajuste.xlsx")] } });
    const registrar = within(form).getByRole("button", { name: "Registrar reajuste" });
    fireEvent.click(registrar);
    envio.andar(70);
    expect(registrar.textContent).toBe("Enviando… 70%");
    await demorar();
    expect(within(form).getByRole("progressbar", { name: "Envio dos arquivos" })).toBeTruthy();
    await envio.fim(new ApiErro(422, "A planilha não abre"));
    expect(within(form).getByRole("alert").textContent).toBe("A planilha não abre");
    expect(within(form).getByText("reajuste.xlsx")).toBeTruthy();
  });

  it("#966: o reajuste e quem só consulta não veem Registrar reajuste atrasado", async () => {
    servidor(() => detalhe({ ...ENVIADA }, { disponivel: false, envios: [externo(1)] }));
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao, podeEditar: false });
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Registrar reajuste atrasado" })).toBeNull();
    cleanup();
    servidor(() => detalhe({ ...ENVIADA, tipo: "reajuste" }, { disponivel: false, envios: [externo(1)] }));
    passo({ m: { ...M, tipo: "reajuste", estado: "planilha_enviada" } as Medicao });
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Registrar reajuste atrasado" })).toBeNull();
  });
});

describe("Passo Planilha e carta: complemento na mesma conversa (#954)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const enviadaPeloSistema = (complemento: { disponivel: boolean; documentos: string[] }) => detalhe(
    { ...ENVIADA, planilha_envio_origem: "sistema" }, { disponivel: false, complemento,
      conversa: { assunto: PREVIA.assunto, enviado_em: "2026-09-03 13:00:00" },
      envios: [{ planilha_id: 31, versao: 1, numero_oficio: "CT-301-LT-2026", enviado_em: "2026-09-03 13:00:00", usuario: "Engenharia", origem: "sistema" }],
      pecas: [{ id: 8, tipo: "laudo", nome: "laudo.pdf", tamanho: 2_000, criado_em: "2026-09-04 09:00:00" } as never],
      pecas_do_orgao: [{ tipo: "laudo", rotulo: "Laudo dos ensaios", exigida: true, no_oficio: false }] });
  const PREVIA_COMPLEMENTO = { ...PREVIA, assunto: `RE: ${PREVIA.assunto}`, corpo: "Segue o documento complementar.",
    anexos: [{ nome: "laudo.pdf", tamanho: 2_000, sha256: "c".repeat(64) }], total: 2_000,
    resposta: { assunto: PREVIA.assunto, enviado_em: "2026-09-03 13:00:00" } };

  it("o documento novo depois do envio: Enviar complemento abre a janela em resposta ao e-mail e o envio sai", async () => {
    let atual = enviadaPeloSistema({ disponivel: true, documentos: ["laudo.pdf"] });
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (url === "/api/medicoes/5/envio-planilha/complemento/previa") return PREVIA_COMPLEMENTO;
      if (url === "/api/medicoes/5/envio-planilha/complemento" && opts?.method === "POST") {
        atual = enviadaPeloSistema({ disponivel: false, documentos: [] });
        return { envio_id: 2, na_conversa: true };
      }
      return [];
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    expect(await screen.findByText("laudo.pdf")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enviar complemento" }));
    const janela = screen.getByRole("dialog", { name: "Enviar complemento ao órgão" });
    // sem nº do oficio a digitar: o e-mail se monta sozinho, como resposta
    expect(within(janela).queryByLabelText(/Nº do ofício/)).toBeNull();
    expect(((await within(janela).findByLabelText("Assunto")) as HTMLTextAreaElement).value).toBe(`RE: ${PREVIA.assunto}`);
    expect(within(janela).getByText(`${PREVIA.assunto} · 03/09/2026`)).toBeTruthy();
    expect(within(within(janela).getByRole("list", { name: "Anexos" })).getByText("laudo.pdf")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar complemento" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/medicoes/5/envio-planilha/complemento")).toBe(true));
    const corpo = JSON.parse(api.mock.calls.find(c => c[0] === "/api/medicoes/5/envio-planilha/complemento")![1].body);
    expect(corpo.anexos_previa).toEqual(PREVIA_COMPLEMENTO.anexos);
    expect(corpo).not.toHaveProperty("numero_oficio");
    expect(await screen.findByText("Complemento enviado ao órgão.")).toBeTruthy();
    expect(screen.getByText(/^Para protocolo@exemplo\.com\.br, às \d\d:\d\d\. Na mesma conversa do envio anterior\.$/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Enviar complemento" })).toBeNull());
  });

  it("fora da conversa (não está na caixa de quem envia): a mensagem diz que saiu como e-mail novo", async () => {
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return enviadaPeloSistema({ disponivel: true, documentos: ["laudo.pdf"] });
      if (url === "/api/medicoes/5/envio-planilha/complemento/previa") return PREVIA_COMPLEMENTO;
      if (url === "/api/medicoes/5/envio-planilha/complemento" && opts?.method === "POST") return { envio_id: 2, na_conversa: false };
      return [];
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar complemento" }));
    const janela = screen.getByRole("dialog", { name: "Enviar complemento ao órgão" });
    await within(janela).findByLabelText("Assunto");
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar complemento" }));
    expect(await screen.findByText(/^Para protocolo@exemplo\.com\.br, às \d\d:\d\d\. Saiu como e-mail novo, fora da conversa do envio anterior\.$/)).toBeTruthy();
  });

  /** A conexão cai com o complemento a caminho, e a medição relida responde `depois`. */
  async function conexaoCai(depois: DetalhePlanilha) {
    let atual = enviadaPeloSistema({ disponivel: true, documentos: ["laudo.pdf"] });
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (url === "/api/medicoes/5/envio-planilha/complemento/previa") return PREVIA_COMPLEMENTO;
      if (url === "/api/medicoes/5/envio-planilha/complemento" && opts?.method === "POST") { atual = depois; throw new ApiErro(0, "Sem conexão com o servidor."); }
      return [];
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar complemento" }));
    const janela = screen.getByRole("dialog", { name: "Enviar complemento ao órgão" });
    await within(janela).findByLabelText("Assunto");
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar complemento" }));
    return janela;
  }

  it("a conexão cai com o complemento já enviado: o documento segue anexado e não falta mais, e a mensagem diz que saiu", async () => {
    await conexaoCai(enviadaPeloSistema({ disponivel: false, documentos: [] }));
    const aviso = (await screen.findByText("Complemento enviado ao órgão.")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("Para protocolo@exemplo.com.br.");       // sem a hora: a daqui nao e' a do e-mail
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a conexão cai e outra pessoa removeu o documento: não se sabe se tinha ido, e nem “enviado” nem “não saiu” se diz", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const removido = enviadaPeloSistema({ disponivel: false, documentos: [] });
    removido.envio_planilha.pecas = [];
    try {
      const janela = await conexaoCai(removido);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(within(janela).getByRole("alert").textContent).toContain("o e-mail pode ter saído. Confira a caixa de Enviados do Outlook");
      expect(screen.queryByText("Complemento enviado ao órgão.")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("o complemento retido se encerra de dentro da janela quando o e-mail consta nos Enviados, e ela fecha", async () => {
    let atual = enviadaPeloSistema({ disponivel: true, documentos: ["laudo.pdf"] });
    api.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return atual;
      if (url === "/api/medicoes/5/envio-planilha/complemento/previa") return PREVIA_COMPLEMENTO;
      if (url === "/api/medicoes/5/envio-planilha/complemento" && opts?.method === "POST") {
        atual = { ...atual, envio_planilha: { ...atual.envio_planilha, reserva: { id: 4, tabela: "medicao_complemento_envios",
          envio_reservado_em: "2026-09-04 10:00:00", reservado_por: "Engenharia", saida: "encerrar" } } };
        throw new ApiErro(500, "Não deu para confirmar se o e-mail saiu");
      }
      if (url === "/api/envios/liberar") {
        atual = enviadaPeloSistema({ disponivel: false, documentos: [] });
        return { ok: true, concluido: "Envio encerrado: o e-mail consta nos Enviados. Não envie de novo." };
      }
      return [];
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar complemento" }));
    const janela = within(screen.getByRole("dialog", { name: "Enviar complemento ao órgão" }));
    await janela.findByLabelText("Assunto");
    fireEvent.click(janela.getByRole("button", { name: "Enviar complemento" }));
    fireEvent.click(await janela.findByRole("button", { name: "Liberar o envio" }));
    fireEvent.click(screen.getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" }));
    expect(await screen.findByText(/^Envio encerrado: o e-mail consta nos Enviados/)).toBeTruthy();
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/envios/liberar")![1].body)).toMatchObject({
      tabela: "medicao_complemento_envios", id: 4, consta_nos_enviados: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sem documento novo, ou para quem só consulta, não há Enviar complemento", async () => {
    servidor(() => enviadaPeloSistema({ disponivel: false, documentos: [] }));
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    expect(await screen.findByText(/laudo\.pdf · /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar complemento" })).toBeNull();
    cleanup();
    servidor(() => enviadaPeloSistema({ disponivel: true, documentos: ["laudo.pdf"] }));
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao, podeEditar: false });
    expect(await screen.findByText(/laudo\.pdf/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar complemento" })).toBeNull();
  });

  it("a revisão responde na conversa: a janela de envio mostra Em resposta a", async () => {
    servidor(() => detalhe({ ...ENVIADA, planilha_envio_origem: "sistema", planilhas: [V1, V2] }, {
      conversa: { assunto: PREVIA.assunto, enviado_em: "2026-09-03 13:00:00" } }),
    { "/api/medicoes/5/envio-planilha/previa": { ...PREVIA, versao: 2, assunto: `RE: ${PREVIA.assunto}`,
      resposta: { assunto: PREVIA.assunto, enviado_em: "2026-09-03 13:00:00" } },
      "/api/medicoes/5/envio-planilha": { envio_id: 3, na_conversa: false } });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "318" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    expect(await within(janela).findByText(`${PREVIA.assunto} · 03/09/2026`)).toBeTruthy();
    expect(within(janela).getByText("Em resposta a")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    expect(await screen.findByText(/às \d\d:\d\d\. Ofício CT-301-LT-2026\. Saiu como e-mail novo, fora da conversa do envio anterior\.$/)).toBeTruthy();
  });
});

describe("Passo Planilha e carta: o e-mail ao órgão enquanto sai", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const SAIU = () => detalhe({ ...ENVIADA, planilha_envio_origem: "sistema" }, { disponivel: false, envios: [
    { planilha_id: 31, versao: 1, numero_oficio: "CT-301-LT-2026", enviado_em: "2026-09-03 13:00:00", usuario: "Engenharia", origem: "sistema" }] });

  /** Abre a janela com o e-mail montado e clica em enviar; o envio responde ou cai quando o teste manda. */
  async function enviando(det: { atual: DetalhePlanilha } = { atual: detalhe() }, aoMudar = () => {}) {
    const envio = { ok: (_r: unknown) => {}, erro: (_e: Error) => {} };
    api.mockImplementation((url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return Promise.resolve(det.atual);
      if (url === "/api/medicoes/5/envio-planilha/previa") return Promise.resolve(PREVIA);
      if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") return new Promise((ok, erro) => { envio.ok = ok; envio.erro = erro; });
      return Promise.resolve([]);
    });
    const tela = passo({ aoMudar });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    await within(janela).findByLabelText("Assunto");
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    return { ...tela, janela, envio };
  }

  it("anexos acima do que o e-mail leva: o Enviar fica desligado, com o motivo ao lado e a saída", async () => {
    const MB = 1024 * 1024;
    api.mockImplementation(async (url: string) => (url === "/api/medicoes/5" ? detalhe()
      : url === "/api/medicoes/5/envio-planilha/previa" ? { ...PREVIA, total: 26 * MB, limite: 25 * MB } : []));
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    await within(janela).findByLabelText("Assunto");
    const enviar = within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(true);
    expect(within(janela).getByText("Os anexos passam do limite do e-mail.")).toBeTruthy();
    expect(within(janela).getByText("Anexe uma versão mais leve da planilha, sem as abas de memória, ou envie por fora e registre o envio externo.")).toBeTruthy();
  });

  it("a revisão com planilha acima do que o e-mail leva avisa ao anexar; no órgão pelo portal, não", async () => {
    const MB = 1024 * 1024;
    const pacote_planilha = { carta: 0, planilha: 0, pecas: 2 * MB, total: 0, limite: 25 * MB };
    for (const [pacote, avisa] of [[false, true], [true, false]] as const) {
      api.mockImplementation(async (url: string) => (url === "/api/medicoes/5" ? detalhe({ pacote_planilha }, { pacote }) : []));
      passo();
      fireEvent.click(await screen.findByRole("button", { name: "Registrar revisão" }));
      const form = screen.getByRole("region", { name: "Registrar revisão Versão 2" });
      const grande = new File(["PK"], "rev.xlsx");
      Object.defineProperty(grande, "size", { value: 24 * MB });
      fireEvent.change(form.querySelectorAll<HTMLInputElement>("input[type=file]")[1], { target: { files: [grande] } });
      expect(!!within(form).queryByText(/^Os arquivos somam 26,0\sMB, e o e-mail ao órgão leva até 25,0\sMB/)).toBe(avisa);
      cleanup();
    }
  });

  it("enquanto envia, diz que pode sair da página; a recusa aparece na janela, à vista", async () => {
    const { janela, envio } = await enviando();
    expect(within(janela).getByRole("button", { name: "Enviando…" })).toBeTruthy();
    expect(within(janela).getByText(/^Pode sair desta página: o envio continua no servidor/)).toBeTruthy();
    const trazidos = vigiarAVista();
    await act(async () => { envio.erro(new ApiErro(422, "Anexos acima do limite do e-mail")); });
    expect(within(janela).getByRole("alert").textContent).toBe("Anexos acima do limite do e-mail");
    expect(trazidos).toEqual([within(janela).getByRole("alert")]);       // embaixo do e-mail, com o botão no rodapé
    expect(within(janela).queryByText(/^Pode sair desta página/)).toBeNull();
  });

  // dizia "Pode sair desta página" e trancava a saida: sem o X, com o Esc morto
  it.each([
    ["sai", (e: { ok: (r: unknown) => void }) => e.ok({ envio_id: 1 }), "Planilha enviada ao órgão.", /^Para protocolo@exemplo\.com\.br, às/],
    ["é recusado", (e: { erro: (e: Error) => void }) => e.erro(new ApiErro(422, "Anexos acima do limite do e-mail")), "Não foi possível enviar a planilha", /^034\/2025 · Obra Exemplo, 4ª medição\. Anexos acima do limite do e-mail\.$/],
  ])("a janela se fecha no meio do envio; quando o e-mail %s, a mensagem diz", async (_caso, fim, titulo, texto) => {
    const { janela, envio } = await enviando();
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { fim(envio as never); });
    const aviso = (await screen.findByText(titulo)).closest<HTMLElement>(".k-toast")!;
    expect(aviso.querySelector(".k-toast__texto")!.textContent).toMatch(texto);
  });

  it("com pendência, a janela da confirmação também se fecha no meio, e o e-mail segue saindo na de trás", async () => {
    const pendente = { ...PREVIA, pendencias: [{ codigo: "anexo", mensagem: "Falta o laudo" }] };
    let recusar!: (e: Error) => void;
    api.mockImplementation((url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5") return Promise.resolve(detalhe());
      if (url === "/api/medicoes/5/envio-planilha/previa") return Promise.resolve(pendente);
      if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") return new Promise((_ok, erro) => { recusar = erro; });
      return Promise.resolve([]);
    });
    passo();
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    await within(janela).findByLabelText("Assunto");
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    const confirmar = screen.getByRole("dialog", { name: "Enviar a 4ª medição com pendências?" });
    fireEvent.click(within(confirmar).getByRole("button", { name: "Confirmar e enviar" }));
    fireEvent.click(within(confirmar).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog", { name: /com pendências/ })).toBeNull();
    expect(within(janela).getByRole("button", { name: "Enviando…" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => recusar(new ApiErro(422, "Anexos acima do limite do e-mail")));
    expect(within(janela).getByRole("alert").textContent).toBe("Anexos acima do limite do e-mail");
  });

  it("a conexão cai com o e-mail já enviado: a medição relida confirma, e a mensagem diz que saiu e para quem", async () => {
    const det = { atual: detalhe() };
    const { envio } = await enviando(det);
    det.atual = SAIU();
    await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
    const aviso = (await screen.findByText("Planilha enviada ao órgão.")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("Para protocolo@exemplo.com.br.");       // sem a hora: a daqui nao e' a do e-mail
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
  });

  // mandava olhar o Outlook com o servidor ali para dizer
  it.each([
    ["não saiu", detalhe(), 3000, /o e-mail não saiu\. Tente novamente\./],
    ["ficou reservado", detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia" } }), 121_000, /o e-mail pode ter saído\. Confira a caixa de Enviados/],
  ])("a conexão cai e o servidor diz que o e-mail %s: a janela espera por ele, e só então diz", async (_caso, depois, prazo, motivo) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const det = { atual: detalhe() };
      const { janela, envio } = await enviando(det);
      det.atual = depois;
      await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      expect(within(janela).getByRole("button", { name: "Enviando…" })).toBeTruthy();
      expect(within(janela).queryByRole("alert")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(prazo));
      expect(within(janela).getByRole("alert").textContent).toMatch(motivo);
      expect(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" })).toBeTruthy();
      det.atual = SAIU();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(screen.getByText("Planilha enviada ao órgão.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  // a pessoa achou o e-mail nos Enviados e o registrou por fora; dez segundos depois a tela dizia que nada tinha sido feito
  it("registrado por fora o envio que ficou sem resposta, ninguém manda enviar de novo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const det = { atual: detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia" } }) }, retido = det.atual;
      det.atual = detalhe();
      const { janela, envio } = await enviando(det);
      det.atual = retido;
      await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      await act(() => vi.advanceTimersByTimeAsync(121_000));
      expect(within(janela).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
      const form = within(await screen.findByRole("region", { name: "Registrar envio externo" }));
      apiForm.mockImplementation(async () => {
        det.atual = detalhe({ ...ENVIADA, planilha_envio_origem: "externo" }, { disponivel: false, envios: [
          { planilha_id: 31, versao: 1, numero_oficio: null, enviado_em: "2026-09-02", usuario: "Engenharia", origem: "externo" }] });
        return { envio_auditoria_id: 9, desfaz: false };
      });
      fireEvent.click(form.getByRole("button", { name: "Registrar envio externo" }));
      expect(await screen.findByText("Envio registrado.")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByText("Não foi possível enviar a planilha")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  // a tela dizia para conferir os Enviados e nunca mostrava o aviso que resolve o envio: só recarregando a página
  it("o servidor volta e o envio ficou retido: o aviso dele aparece sozinho, na janela e no passo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { janela, envio } = await enviando(), servidor = api.getMockImplementation()!;
      api.mockImplementation(async () => { throw new ApiErro(0, "Sem conexão com o servidor."); });
      await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(within(janela).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      api.mockImplementation((url: string, op?: RequestInit) => (url === "/api/medicoes/5"
        ? Promise.resolve(detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia" } })) : servidor(url, op)));
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(await screen.findAllByText("Envio iniciado e não concluído por Engenharia.")).toHaveLength(2);
      expect(within(janela).getByRole("button", { name: "Liberar o envio" })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("concluído no aviso o envio que ficou retido, a pergunta que seguia atrás dele não repete o fim", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const det = { atual: detalhe() }, { janela, envio } = await enviando(det), servidor = api.getMockImplementation()!;
      det.atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", ja_saiu: "Este e-mail já saiu em 02/09 às 10:00." } });
      api.mockImplementation((url: string, op?: RequestInit) => {
        if (url !== "/api/envios/liberar") return servidor(url, op);
        det.atual = SAIU();
        return Promise.resolve({ ok: true, concluido: "Registro do envio concluído." });
      });
      await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      await act(() => vi.advanceTimersByTimeAsync(3000));          // retido: esperar não resolve, e a janela logo diz
      expect(within(janela).getByRole("alert").textContent).toMatch(/o e-mail pode ter saído/);
      fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
      fireEvent.click(await screen.findByRole("button", { name: "Concluir registro" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Concluir registro" }));
      expect(await screen.findByText("Registro do envio concluído.")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByText("Planilha enviada ao órgão.")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("o envio incerto do servidor relê o passo, que mostra o envio retido", async () => {
    const det = { atual: detalhe() };
    const { envio } = await enviando(det);
    det.atual = detalhe({}, { reserva: { id: 3, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia" } });
    await act(async () => { envio.erro(new ApiErro(500, "Não deu para confirmar se o e-mail saiu")); });
    expect(await screen.findAllByText("Envio iniciado e não concluído por Engenharia.")).toHaveLength(2);     // no passo e na janela
  });

  const RETIDO = { id: 3, tabela: "medicao_planilha_envios" as const, envio_reservado_em: "2026-09-02 10:00:00", reservado_por: "Engenharia", saida: "por_fora" as const };
  /** O envio não se confirma e o passo relido traz o envio retido; `liberacao`: a resposta do servidor a quem o resolve. */
  async function retidoNaJanela(liberacao: () => unknown, reserva: DetalhePlanilha["envio_planilha"]["reserva"] = RETIDO) {
    const det = { atual: detalhe() };
    const aoMudar = vi.fn();
    const { envio, janela } = await enviando(det, aoMudar);
    const responder = api.getMockImplementation()!;
    api.mockImplementation((url: string, opts?: RequestInit) => (url === "/api/envios/liberar" ? Promise.resolve(liberacao()) : responder(url, opts)));
    fireEvent.change(within(janela).getByLabelText("Assunto"), { target: { value: "Assunto que a pessoa escreveu" } });
    det.atual = detalhe({}, { reserva });
    const trazidos = vigiarAVista();
    await act(async () => { envio.erro(new ApiErro(500, "Não deu para confirmar se o e-mail saiu")); });
    return { det, janela, aoMudar, trazidos };
  }

  it("o envio retido se libera de dentro da janela, junto da mensagem: o e-mail escrito fica e pode sair de novo", async () => {
    const { det, janela, trazidos } = await retidoNaJanela(() => { det.atual = detalhe(); return { ok: true }; });
    const abrir = await within(janela).findByRole("button", { name: "Liberar o envio" });
    expect(trazidos.some(t => t.contains(abrir))).toBe(true);
    fireEvent.click(abrir);
    const liberar = within(screen.getByRole("dialog", { name: "Liberar o envio retido" }));
    fireEvent.change(liberar.getByLabelText(/Motivo da liberação/), { target: { value: "a conexão caiu no envio" } });
    fireEvent.click(liberar.getByRole("checkbox"));
    fireEvent.click(liberar.getByRole("button", { name: "Liberar envio" }));
    await waitFor(() => expect(within(janela).queryByText(/não concluído por Engenharia/)).toBeNull());
    expect(within(janela).queryByRole("alert")).toBeNull();
    expect((within(janela).getByLabelText("Assunto") as HTMLTextAreaElement).value).toBe("Assunto que a pessoa escreveu");
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    const envios = () => api.mock.calls.filter(c => c[0] === "/api/medicoes/5/envio-planilha");
    await waitFor(() => expect(envios()).toHaveLength(2));
    expect(JSON.parse(envios()[1][1].body).assunto).toBe("Assunto que a pessoa escreveu");
  });

  it("concluído o registro de dentro da janela, ela fecha e a página se lê de novo: não há mais o que enviar", async () => {
    const { det, janela, aoMudar } = await retidoNaJanela(() => { det.atual = SAIU(); return { ok: true, concluido: "O registro do envio foi concluído." }; },
      { ...RETIDO, ja_saiu: "Este e-mail já saiu em 02/09 às 10:00." });
    fireEvent.click(await within(janela).findByRole("button", { name: "Concluir registro" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Concluir o registro do envio" })).getByRole("button", { name: "Concluir registro" }));
    expect(await screen.findByText("O registro do envio foi concluído.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(await screen.findByRole("table", { name: "Envios da planilha e carta" })).toBeTruthy();
  });

  // a pergunta seguia atras do e-mail que a pessoa ja' tinha resolvido ali mesmo: dez segundos depois a janela dizia que nada tinha sido
  // feito, ou a mensagem do canto repetia o fim
  it.each([
    ["liberado", RETIDO, "Liberar o envio", { ok: true }],
    ["concluído", { ...RETIDO, ja_saiu: "Este e-mail já saiu em 02/09 às 10:00." }, "Concluir registro", { ok: true, concluido: "O registro do envio foi concluído." }],
  ])("%s de dentro da janela o envio que ficou sem resposta, ninguém pergunta mais por ele", async (caso, reserva, botao, resposta) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const det = { atual: detalhe() }, { janela, envio } = await enviando(det), servidor = api.getMockImplementation()!;
      api.mockImplementation((url: string, op?: RequestInit) => {
        if (url !== "/api/envios/liberar") return servidor(url, op);
        det.atual = caso === "concluído" ? SAIU() : detalhe();
        return Promise.resolve(resposta);
      });
      det.atual = detalhe({}, { reserva });
      await act(async () => { envio.erro(new ApiErro(0, "Sem conexão com o servidor.")); });
      await act(() => vi.advanceTimersByTimeAsync(caso === "concluído" ? 3000 : 121_000));
      fireEvent.click(await within(janela).findByRole("button", { name: botao }));
      const resolver = within(screen.getAllByRole("dialog").at(-1)!);
      if (caso === "liberado") {
        fireEvent.change(resolver.getByLabelText(/Motivo da liberação/), { target: { value: "a conexão caiu no envio" } });
        fireEvent.click(resolver.getByRole("checkbox"));
      }
      await act(async () => { fireEvent.click(resolver.getByRole("button", { name: caso === "liberado" ? "Liberar envio" : botao })); });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText("Planilha enviada ao órgão.")).toBeNull();
      expect(!!screen.queryByRole("dialog")).toBe(caso === "liberado");       // liberado, a janela fica com o e-mail escrito
      expect(api.mock.calls.filter(c => c[0] === "/api/medicoes/5/envio-planilha")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("o envio retido de uma versão anterior não aparece na janela: esta versão ainda tem de sair", async () => {
    const { janela } = await retidoNaJanela(() => ({ ok: true }), { ...RETIDO, saida: "encerrar" });
    expect(await screen.findByText("Envio iniciado e não concluído por Engenharia.")).toBeTruthy();      // so' no passo
    expect(within(janela).queryByRole("button", { name: "Liberar o envio" })).toBeNull();
  });

  it("quem saiu da página fica sabendo da recusa, na mensagem", async () => {
    const { rerender, envio } = await enviando();
    rerender(<ProvedorMensagens><p>Início</p></ProvedorMensagens>);
    await act(async () => { envio.erro(new ApiErro(422, "Anexos acima do limite do e-mail")); });
    const aviso = (await screen.findByText("Não foi possível enviar a planilha")).closest<HTMLElement>(".k-toast")!;
    expect(aviso.textContent).toContain("Anexos acima do limite do e-mail.");
  });
});

describe("Passo Planilha e carta: prevista", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const mes = mesAtualLocal();
  const anterior = (() => { const [a, m] = mes.split("-").map(Number); return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`; })();
  const prevista = (extra: Partial<Medicao> = {}) => ({ ...M, numero: 8, estado: "prevista", competencia: mes, ...extra }) as Medicao;

  it("só a caixa da prevista com os pares e Iniciar esta medição, que leva à Nova medição com o nº e a competência", async () => {
    passo({ m: prevista({ periodo_inicio: `${mes}-01`, periodo_fim: `${mes}-28` }) });
    expect(screen.getByRole("heading", { name: "8ª medição prevista no cronograma" })).toBeTruthy();
    expect(screen.getByText("Prevista")).toBeTruthy();
    const iniciar = screen.getByRole("link", { name: "Iniciar esta medição" });
    expect(iniciar.getAttribute("href")).toBe(`/obras/9/medicoes/nova?numero=8&competencia=${mes}`);
    expect(iniciar.className).toContain("k-botao--cheio");
    expect(screen.queryByRole("button", { name: "Dar baixa" })).toBeNull();
    expect(api).not.toHaveBeenCalled();
  });

  it("prevista antiga: o selo Competência anterior e, só para a administração, Dar baixa abre a janela", async () => {
    passo({ m: prevista({ competencia: anterior }) });
    expect(screen.getByText("Competência anterior")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dar baixa" })).toBeNull();
    cleanup();
    passo({ m: prevista({ competencia: anterior }), admin: true });
    fireEvent.click(screen.getByRole("button", { name: "Dar baixa" }));
    expect(screen.getByRole("dialog", { name: "Dar baixa na 8ª medição prevista" })).toBeTruthy();
  });

  it("com baixa, só os pares e a nota; a diretoria não vê botão", async () => {
    passo({ m: prevista({ baixa_em: "2026-11-01" }), admin: true });
    expect(screen.getByText(/Medição com baixa/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    passo({ m: prevista({ competencia: anterior }), admin: true, podeEditar: false });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("Versões em sequência e comparação (issue #954)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("cada versão com o fato e a data; duas versões quaisquer; a estrutura mudou manda ao Excel", async () => {
    const V3 = { ...V1, id: 33, versao: 3, valor_pedido_centavos: 11_999_99, motivo: "Recebida na resposta do órgão de 10/11/2026 (p.xlsx)",
      sha256: null, fato: "recebida" as const, fato_em: "2026-11-10T14:00:00Z" };
    const planilhas = [{ ...V1, fato: "enviada" as const, fato_em: "2026-09-02T13:00:00+00:00" },
      { ...V2, fato: "anexada" as const, fato_em: "2026-09-05T13:00:00+00:00" }, V3];
    const lado = (versao: number, medicao: number | null) => ({ versao, planilha_id: 30 + versao,
      medicao: { valor_centavos: medicao, motivo: medicao === null ? "nenhum total da medição reconhecido em aba visível" : null },
      reajuste: { valor_centavos: null, motivo: "sem reajuste" } });
    servidor(() => detalhe({ ...ENVIADA, planilhas }, { envios: [externo(1), externo(2)] }), {
      "/api/medicoes/5/planilhas/comparacao?de=2&para=3": { comparavel: false, estrutura_mudou: true,
        mensagem: "A estrutura mudou; compare no Excel", de: lado(2, 12_000_00), para: lado(3, null) },
      "/api/medicoes/5/planilhas/comparacao?de=1&para=3": { comparavel: false, estrutura_mudou: false,
        mensagem: "Não reconheci a planilha desta versão para comparar; abra os dois arquivos", de: lado(1, 12_345_67), para: lado(3, 11_999_99) },
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    const tabela = await screen.findByRole("table", { name: "Versões da planilha e carta" });
    const linhas = within(tabela).getAllByRole("row");
    expect(within(linhas[1]).getByRole("rowheader").textContent).toBe("Versão 3");
    expect(linhas[1].textContent).toContain("Recebida na resposta do e-mail em 10/11/2026");
    expect(within(linhas[1]).queryByRole("link", { name: "Ofício" })).toBeNull();
    expect(linhas[2].textContent).toContain("Anexada à mão em 05/09/2026");
    expect(linhas[3].textContent).toContain("Enviada pelo sistema em 02/09/2026");
    // a versao recebida nao e' revisao a enviar: o passo fica feito
    expect(screen.queryByRole("region", { name: "Registrar envio externo · Versão 3" })).toBeNull();
    expect(await screen.findByText("A estrutura mudou; compare no Excel")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Planilha da versão 3" }).getAttribute("href")).toBe("/api/medicoes/5/planilhas/33/planilha");
    let totais = within(screen.getByRole("table", { name: "Totais da versão 2 e da versão 3" })).getAllByRole("row");
    expect(totais[1].textContent).toBe("MediçãoR$ 12.000,00Não lido—");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "1" } });
    expect(await screen.findByText("Não reconheci a planilha desta versão para comparar; abra os dois arquivos")).toBeTruthy();
    totais = within(screen.getByRole("table", { name: "Totais da versão 1 e da versão 3" })).getAllByRole("row");
    expect(totais[1].textContent).toBe("MediçãoR$ 12.345,67R$ 11.999,99−R$ 345,68");
    fireEvent.change(screen.getByLabelText("Para"), { target: { value: "1" } });
    expect(screen.getByText("Escolha duas versões diferentes")).toBeTruthy();
  });

  it("enquanto compara, o esqueleto; a falha diz o motivo, e “Tentar novamente” compara de novo", async () => {
    const igual = { comparavel: true, de: { versao: 1, planilha_id: 31 }, para: { versao: 2, planilha_id: 32 }, diferenca_centavos: 0, itens: [] };
    let responder!: { ok: (c: unknown) => void; erro: (e: Error) => void };
    api.mockImplementation((url: string) => {
      if (url === "/api/medicoes/5") return Promise.resolve(detalhe({ ...ENVIADA, planilhas: [V1, V2] }, { envios: [externo(1)] }));
      if (url.includes("/planilhas/comparacao")) return new Promise((ok, erro) => { responder = { ok, erro }; });
      return Promise.resolve([]);
    });
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    const caixa = (await screen.findByText("Comparar versões")).closest("details")!;
    expect(within(caixa).getByText("Comparando as versões…")).toBeTruthy();
    expect(caixa.querySelector(".k-esqueleto")).not.toBeNull();
    await act(async () => { responder.erro(new ApiErro(500, "Falha ao abrir a planilha")); });
    expect(within(caixa).queryByText("Comparando as versões…")).toBeNull();
    const falha = within(caixa).getByRole("alert");
    expect(falha.textContent).toContain("Não foi possível comparar as versões: Falha ao abrir a planilha");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(within(caixa).getByRole("button", { name: "Tentar novamente" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => { responder.ok(igual); });
    expect(within(caixa).queryByRole("alert")).toBeNull();
    expect(within(caixa).getByText("A planilha da versão 2 tem os mesmos itens e valores da versão 1")).toBeTruthy();
  });
});


// #955 (P32): a medicao criada pelo espelho direto passou da Planilha e carta sem ela
describe("Passo Planilha e carta: não feito pelo sistema", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });
  const ESPELHO = { ...M, estado: "espelho_gerado" } as unknown as Medicao;
  const ANEXO = { id: 7, tipo: "carta" as const, nome: "carta.pdf", tamanho: 2048, criado_em: "2026-09-03 12:00:00", usuario: "Engenharia" };

  it("mostra Não feito pelo sistema e anexa a carta depois, sem mexer em versão", async () => {
    let atual = detalhe({ estado: "espelho_gerado", planilhas: [], anexos_fora: [], pode_anexar_fora: true, passos_nao_feitos: [1, 2] });
    servidor(() => atual);
    apiForm.mockImplementation(async () => { atual = { ...atual, anexos_fora: [ANEXO] }; return { id: 7 }; });
    const aoMudar = vi.fn();
    passo({ m: ESPELHO, aoMudar });
    expect(await screen.findByText("Não feito pelo sistema")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Anexar carta" }));
    const arquivo = new File(["%PDF-1"], "carta.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Escolher o arquivo do anexo"), { target: { files: [arquivo] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/anexos-fora");
    expect(fd.get("tipo")).toBe("carta");
    expect(await screen.findByText("Carta anexada.")).toBeTruthy();
    expect(await screen.findByRole("link", { name: "carta.pdf" })).toBeTruthy();
    expect(aoMudar).toHaveBeenCalled();
  });

  it("o anexo mostra quanto já subiu; recusado, tenta de novo como o mesmo tipo", async () => {
    servidor(() => detalhe({ estado: "espelho_gerado", planilhas: [], anexos_fora: [], pode_anexar_fora: true, passos_nao_feitos: [1, 2] }));
    const envio = envioNaMao();
    passo({ m: ESPELHO });
    fireEvent.click(await screen.findByRole("button", { name: "Anexar planilha" }));
    fireEvent.change(screen.getByLabelText("Escolher o arquivo do anexo"), { target: { files: [new File(["PK"], "planilha.xlsx")] } });
    envio.andar(30);
    await demorar();
    expect(screen.getByRole("progressbar", { name: "Envio de planilha.xlsx" })).toBeTruthy();
    expect(screen.getByText(/^Enviando… 30% de 100\sKB$/)).toBeTruthy();
    await envio.fim(new ApiErro(422, "A planilha não abre"));
    fireEvent.click(screen.getByRole("button", { name: "Anexar carta" }));          // abre a escolha e desiste
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await envio.fim({ id: 7 });
    expect(apiForm.mock.calls.map(c => (c[1] as FormData).get("tipo"))).toEqual(["planilha", "planilha"]);
    expect(await screen.findByText("Planilha anexada.")).toBeTruthy();
  });

  it("quem só consulta vê os anexos sem os botões; medição sem nada a anexar mostra o traço", async () => {
    servidor(() => detalhe({ estado: "espelho_gerado", planilhas: [], anexos_fora: [ANEXO], pode_anexar_fora: true, passos_nao_feitos: [1, 2] }));
    passo({ m: ESPELHO, podeEditar: false });
    expect(await screen.findByRole("link", { name: "carta.pdf" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Anexar carta" })).toBeNull();
    cleanup();
    servidor(() => detalhe({ estado: "espelho_gerado", planilhas: [], anexos_fora: [], pode_anexar_fora: false, passos_nao_feitos: [] }));
    passo({ m: ESPELHO });
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByText("Não feito pelo sistema")).toBeNull();
  });
});

describe("Baixar os arquivos do passo", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });
  const links = () => [...document.querySelectorAll<HTMLAnchorElement>('a[href^="/api/"]')];
  const V3 = { ...V1, id: 33, versao: 3, sha256: null, fato: "recebida" as const, fato_em: "2026-11-10T14:00:00Z" };
  const lado = (versao: number) => ({ versao, planilha_id: 30 + versao, medicao: { valor_centavos: null, motivo: "sem total" } });

  it("nenhum link troca a página pelo arquivo: conteúdo do envio, versões, comparação e a carta do reajuste", async () => {
    servidor(() => detalhe({ ...ENVIADA, planilhas: [V1, V2, V3], carta_reajuste: { id: 31, nome: "carta reajuste.pdf", tamanho: 2048 } }, { envios: [externo(1)] }),
      { "/api/medicoes/5/planilhas/comparacao?de=2&para=3": { comparavel: false, mensagem: "Compare no Excel", de: lado(2), para: lado(3) } });
    baixarArquivo.mockResolvedValue("arquivo.pdf");
    passo({ m: { ...M, estado: "planilha_enviada" } as Medicao });
    await screen.findByText("Compare no Excel");
    const de = links();
    expect(de.map(a => a.getAttribute("href")!.replace("/api/medicoes/5/", ""))).toEqual([
      "planilhas/33/planilha", "planilhas/32/oficio", "planilhas/32/planilha", "planilhas/31/oficio", "planilhas/31/planilha",
      "planilhas/32/planilha", "planilhas/33/planilha", "planilhas/33/planilha", "planilha-arquivos/31"]);
    expect(de.map(a => fireEvent.click(a))).toEqual(de.map(() => false));       // o clique fica na tela (o navegador não abre a rota)
    expect(baixarArquivo.mock.calls.map(c => c[0])).toEqual(de.map(a => a.getAttribute("href")));
    await waitFor(() => expect(screen.queryByRole("link", { name: /^Baixando/ })).toBeNull());
  });

  it("no clique, “Baixando…” no próprio link; na recusa, o documento, o motivo e “Tentar novamente”, com o passo na tela", async () => {
    servidor(() => detalhe());
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Arquivo não encontrado")).mockResolvedValueOnce("planilha-medicao-4-versao-1.xlsx");
    passo();
    fireEvent.click(await screen.findByRole("link", { name: "Baixar Planilha da 4ª medição · versão 1" }));
    expect(screen.getByRole("link", { name: "Baixando…: Baixar Planilha da 4ª medição · versão 1" }).textContent).toBe("Baixando…");
    const falha = (await screen.findByText("Não foi possível baixar Planilha da 4ª medição · versão 1")).closest<HTMLElement>(".k-toast")!;
    expect(falha.textContent).toContain("Arquivo não encontrado.");
    expect(screen.getByRole("region", { name: "Registrar envio externo" })).toBeTruthy();
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: planilha-medicao-4-versao-1.xlsx")).toBeTruthy();
  });

  it("o anexo do passo não feito pelo sistema também: a recusa não some na lista", async () => {
    servidor(() => detalhe({ estado: "espelho_gerado", planilhas: [], pode_anexar_fora: true, passos_nao_feitos: [1, 2],
      anexos_fora: [{ id: 7, tipo: "carta", nome: "carta.pdf", tamanho: 2048, criado_em: "2026-09-03 12:00:00", usuario: "Engenharia" }] }));
    baixarArquivo.mockRejectedValueOnce(new ApiErro(0, "Sem conexão com o servidor."));
    passo({ m: { ...M, estado: "espelho_gerado" } as unknown as Medicao });
    fireEvent.click(await screen.findByRole("link", { name: "carta.pdf" }));
    expect(baixarArquivo.mock.calls[0].slice(0, 2)).toEqual(["/api/medicoes/5/anexos-fora/7", "carta.pdf"]);
    expect(await screen.findByText("Não foi possível baixar carta.pdf")).toBeTruthy();
  });
});

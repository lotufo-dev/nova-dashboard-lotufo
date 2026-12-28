import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { EnvioFeito, enviosDoGrupo } from "./PassoEnvio";
import { MS_PERGUNTA } from "./pedidoConferido";
import type { ProtocoloDet } from "./Protocolo";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// Envio da nota feito (prototipo aprovado em 03/12/2026): os envios da medicao, o processo no orgao com Salvar e
// "Registrar novo envio externo" (o reprotocolo). Onde o orgao junta medicao e reajuste o processo e' um so'.
const reg = (id: number, data: string, extra: Record<string, unknown> = {}) =>
  ({ id, data, numero_oficio: null, numero_processo: null, origem: "manual", protocolo_id: null, ...extra });
const med = (extra: Record<string, unknown> = {}) => ({ id: 5, numero: 16, tipo: "execucao", estado: "protocolada",
  protocolos: [reg(9, "2026-11-14", { protocolo_id: 31 })], notas: [], ...extra }) as unknown as Medicao;
const REAJUSTE = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14", { protocolo_id: 31 })] });
const PROTOCOLO = { id: 31, situacao: "enviado", medicoes: [{ id: 5 }, { id: 6 }], criado_em: "2026-11-13 10:00:00",
  enviado_em: "2026-11-14 09:30:00", enviado_por: "Operação", numero_orgao: "PROC-0001" } as unknown as ProtocoloDet;

const SEM_PROCESSO = { ...PROTOCOLO, numero_orgao: null } as ProtocoloDet;

type Props = Partial<React.ComponentProps<typeof EnvioFeito>>;
function montar(props: Props = {}) {
  const aoMudar = vi.fn();
  const m = props.m ?? med();
  render(<ProvedorMensagens>
    <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} protocolos={[PROTOCOLO]} podeEditar aoMudar={aoMudar} {...props} />
  </ProvedorMensagens>);
  return { aoMudar };
}
const textos = () => [...document.querySelectorAll("p.k-texto")].map(p => (p.textContent ?? "").replace(/\s+/g, " ").trim());

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

describe("Envio da nota feito", () => {
  it("o envio pelo sistema diz quando e por quem; o externo, com o ofício e a observação, ganha o selo Externo", () => {
    const m = med({ protocolos: [reg(9, "2026-11-14", { protocolo_id: 31 }), reg(11, "2026-11-20", { numero_oficio: "362/2026" })],
      envio_externo_em: "2026-11-20 16:00:00", envio_externo_obs: "Protocolada no balcão do órgão" });
    montar({ m, grupo: [m] });
    expect(textos()).toEqual(expect.arrayContaining([
      "Enviada em 14/11/2026 · pelo sistema por Operação",
      "Envio externo registrado em 20/11/2026 · ofício 362/2026 · Protocolada no balcão do órgão Externo",
    ]));
  });

  it("o par registrado fora de uma vez só aparece uma vez", () => {
    const a = med({ protocolos: [reg(9, "2026-11-14")] });
    const b = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14")] });
    expect(enviosDoGrupo([a, b], [])).toHaveLength(1);
  });

  // issue #1114: o que esta' gravado se le, e nao parece um campo por preencher; "Trocar" abre o campo
  it("com o processo gravado: o número e o Trocar, sem campo e sem Salvar", () => {
    montar();
    expect(screen.getByText("PROC-0001")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Trocar o processo" })).toBeTruthy();
  });

  it("aberto antes de a lista de envios chegar, não parece vazio: diz que está lendo e mostra o gravado quando chega", () => {
    const m = med();
    const passo = (protocolos: ProtocoloDet[] | null) => <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} protocolos={protocolos} podeEditar aoMudar={() => {}} />;
    const { rerender } = render(passo(null));
    expect((screen.getByLabelText("Nº do processo no órgão") as HTMLInputElement).placeholder).toBe("Lendo…");
    rerender(passo([PROTOCOLO]));
    expect(screen.getByText("PROC-0001")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    // quem ja' tinha comecado a escrever nao perde o que escreveu
    cleanup();
    const { rerender: chegar } = render(passo(null));
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-00" } });
    chegar(passo([PROTOCOLO]));
    expect((screen.getByLabelText("Nº do processo no órgão") as HTMLInputElement).value).toBe("PROC-00");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByText("PROC-0001")).toBeTruthy();
  });

  // a leitura que falha ficava em "Lendo…" para sempre, com o campo pronto para gravar por cima do processo que ja' existe
  it("a lista de envios que não se leu: o motivo e o Tentar novamente, sem dizer que não há envio nem oferecer o campo", async () => {
    let ler!: () => void;
    const aoLerProtocolos = vi.fn(() => new Promise<void>(ok => { ler = ok; }));
    const m = med();
    const passo = (protocolos: ProtocoloDet[] | null, erroProtocolos = "") => (
      <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} protocolos={protocolos} erroProtocolos={erroProtocolos} aoLerProtocolos={aoLerProtocolos} podeEditar aoMudar={() => {}} />);
    const { rerender } = render(passo(null, "Banco de dados ocupado"));
    const falha = screen.getByRole("alert");
    expect(falha.textContent).toContain("Não foi possível ler o envio e o processo no órgão.");
    expect(falha.textContent).toContain("Banco de dados ocupado");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("—")).toBeNull();
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByRole("button", { name: "Tentar novamente" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => ler());
    rerender(passo([PROTOCOLO]));
    expect(screen.getByText("PROC-0001")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // quem ja' escrevia quando a leitura falhou nao perde o que escreveu
    cleanup();
    const { rerender: falhar } = render(passo(null));
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-00" } });
    falhar(passo(null, "Banco de dados ocupado"));
    expect((screen.getByLabelText("Nº do processo no órgão") as HTMLInputElement).value).toBe("PROC-00");
  });

  it("a medição só com envio externo não depende dessa lista: o campo aparece mesmo com ela sem se ler", () => {
    const m = med({ protocolos: [reg(9, "2026-11-14", { numero_processo: "PROC-0009" })] });
    montar({ m, grupo: [m], protocolos: null, erroProtocolos: "Banco de dados ocupado" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("PROC-0009")).toBeTruthy();
  });

  it("Salvar grava o link do SIGA: no lugar do campo fica o que foi gravado, por quem e quando, e a página lê de novo", async () => {
    api.mockResolvedValue({ ok: true });
    const { aoMudar } = montar({ comSiga: true, protocolos: [SEM_PROCESSO] });
    fireEvent.change(screen.getByLabelText("Processo ou link do SIGA"), { target: { value: " https://siga.exemplo.com.br/processo/1 " } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const trocar = await screen.findByRole("button", { name: "Trocar o processo" });
    expect(api).toHaveBeenCalledWith("/api/notas/5/numero-orgao",
      { method: "POST", body: JSON.stringify({ numero: "https://siga.exemplo.com.br/processo/1" }) });
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Salv/ })).toBeNull();
    expect(screen.getByText("Processo no SIGA")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir no SIGA" }).getAttribute("href")).toBe("https://siga.exemplo.com.br/processo/1");
    expect(screen.getByText(/^Salvo por você às \d\d:\d\d$/)).toBeTruthy();
    // o foco nao cai no vazio quando o botao Salvar sai da tela
    expect(document.activeElement).toBe(trocar);
    expect(screen.getByText("Processo salvo.").closest("[role=status]")).not.toBeNull();
  });

  it("o link gravado antes se le ao abrir de novo, com o endereço, também para quem só consulta", () => {
    const LIGADO = { ...PROTOCOLO, numero_orgao: null, siga: { codigo: "AbCd1234", link: "https://siga.exemplo.com.br/a?n=AbCd1234" } } as unknown as ProtocoloDet;
    montar({ comSiga: true, protocolos: [LIGADO] });
    // sem o nº, o codigo do link: e' o que o Resumo, ao lado, mostra
    expect(screen.getByText("Processo no SIGA")).toBeTruthy();
    expect(screen.getByText("AbCd1234")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir no SIGA" }).getAttribute("href")).toBe("https://siga.exemplo.com.br/a?n=AbCd1234");
    cleanup();
    montar({ comSiga: true, protocolos: [LIGADO], podeEditar: false });
    expect(screen.getByRole("link", { name: "Abrir no SIGA" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    // no envio externo, a lista da obra so' diz que ha' um link gravado
    const m = med({ protocolos: [reg(11, "2026-11-20")], siga_registrado_em: "2026-11-21 12:00:00" });
    montar({ m, grupo: [m], comSiga: true, protocolos: [] });
    expect(screen.getByText("Processo no SIGA")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("trocado o link, o código de antes sai junto; o novo aparece com a leitura do servidor", async () => {
    api.mockResolvedValue({ ok: true });
    const m = med();
    const passo = (codigo: string) => <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} podeEditar comSiga aoMudar={() => {}}
      protocolos={[{ ...SEM_PROCESSO, siga: { codigo, link: `https://siga.exemplo.com.br/a?n=${codigo}` } } as unknown as ProtocoloDet]} />;
    const { rerender } = render(passo("AbCd1234"));
    fireEvent.click(screen.getByRole("button", { name: "Trocar o processo" }));
    fireEvent.change(screen.getByLabelText("Processo ou link do SIGA"), { target: { value: "https://siga.exemplo.com.br/a?n=EfGh5678" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText(/^Salvo por você às/)).toBeTruthy();
    expect(screen.queryByText(/AbCd1234/)).toBeNull();
    rerender(passo("EfGh5678"));
    expect(screen.getByText(/^EfGh5678 · Salvo por você às \d\d:\d\d$/)).toBeTruthy();
  });

  it("Trocar abre o campo com o que está gravado; o Salvar só aparece com o texto mudado, e Cancelar deixa como estava", async () => {
    api.mockResolvedValue({ ok: true });
    const { aoMudar } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Trocar o processo" }));
    const campo = screen.getByLabelText("Nº do processo no órgão") as HTMLInputElement;
    expect(campo.value).toBe("PROC-0001");
    expect(document.activeElement).toBe(campo);
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    fireEvent.change(campo, { target: { value: "PROC-0002" } });
    expect(screen.getByRole("button", { name: "Salvar" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByText("PROC-0001")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Trocar o processo" }));
    // Enter sem mudar nada fecha o campo, sem gravar de novo
    fireEvent.click(screen.getByRole("button", { name: "Trocar o processo" }));
    expect((screen.getByLabelText("Nº do processo no órgão") as HTMLInputElement).value).toBe("PROC-0001");
    fireEvent.submit(screen.getByLabelText("Nº do processo no órgão"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api).not.toHaveBeenCalled();
    expect(aoMudar).not.toHaveBeenCalled();
    // trocado: vale o novo, antes mesmo de a pagina reler
    fireEvent.click(screen.getByRole("button", { name: "Trocar o processo" }));
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("PROC-0002")).toBeTruthy();
    expect(screen.queryByText("PROC-0001")).toBeNull();
  });

  it("depois de salvar, a leitura nova do servidor é a que vale", async () => {
    api.mockResolvedValue({ ok: true });
    const m = med();
    const passo = (numero: string | null) => <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} podeEditar aoMudar={() => {}}
      protocolos={[{ ...PROTOCOLO, numero_orgao: numero } as ProtocoloDet]} />;
    const { rerender } = render(passo(null));
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("PROC-0002")).toBeTruthy();
    rerender(passo("PROC-0002"));
    expect(screen.getByText(/^Salvo por você às/)).toBeTruthy();
    // outra pessoa trocou depois: o numero e' o dela, e o "por voce" sai
    rerender(passo("PROC-0003"));
    expect(screen.getByText("PROC-0003")).toBeTruthy();
    expect(screen.queryByText(/^Salvo por você às/)).toBeNull();
  });

  it("a recusa fica junto do campo, com o texto da pessoa para corrigir", async () => {
    api.mockRejectedValueOnce(new ApiErro(422, "Link do SIGA inválido: cole o link que o órgão mandou"));
    const { aoMudar } = montar({ comSiga: true, protocolos: [SEM_PROCESSO] });
    fireEvent.change(screen.getByLabelText("Processo ou link do SIGA"), { target: { value: "https://outro.exemplo.com.br/1" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Link do SIGA inválido");
    expect((screen.getByLabelText("Processo ou link do SIGA") as HTMLInputElement).value).toBe("https://outro.exemplo.com.br/1");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it.each([
    ["recusou", new ApiErro(422, "Link do SIGA inválido"), "O processo não foi salvo", "16ª Medição. Link do SIGA inválido."],
    ["não respondeu", new ApiErro(0, "Sem conexão com o servidor."), "Confira se o processo foi salvo", "16ª Medição. A resposta do servidor não chegou."],
  ])("quem saiu da página antes da resposta lê na mensagem quando o servidor %s", async (_caso, erro, titulo, texto) => {
    let recusar: (e: unknown) => void = () => {};
    api.mockImplementation((_rota: string, pedido?: RequestInit) => (pedido?.method === "POST" ? new Promise((_, r) => { recusar = r; }) : Promise.reject(erro)));
    const m = med();
    const { rerender } = render(<EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} protocolos={[SEM_PROCESSO]} podeEditar aoMudar={() => {}} />, { wrapper: ProvedorMensagens });
    fireEvent.change(screen.getByRole("textbox", { name: "Nº do processo no órgão" }), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    rerender(<p>Outra página</p>);
    recusar(erro);
    const mensagem = await screen.findByRole("alert");
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => mensagem.querySelector(c)!.textContent)).toEqual([titulo, texto]);
  });

  // o servidor tinha salvo, e a tela dizia "Sem conexão com o servidor."
  it.each([
    ["o nº, no envio pelo sistema", "PROC-0002", { numero_orgao: "PROC-0002" }, {}],
    ["o link, no envio pelo sistema", "https://siga.exemplo.gov.br/p?codigo=SIGA-77", { siga: { codigo: "SIGA-77", link: null } }, {}],
    ["o nº, no envio externo", "PROC-0002", null, { protocolos: [reg(9, "2026-11-14", { numero_processo: "PROC-0002" })] }],
    ["o link, no envio externo", "https://siga.exemplo.gov.br/p?codigo=SIGA-77", null, { protocolos: [reg(9, "2026-11-14")], siga_registrado_em: "2026-12-25" }],
  ])("a resposta que se perde: com o servidor de volta, ele diz que salvou (%s)", async (_caso, digitado, protocolo, medicao) => {
    vi.useFakeTimers();
    try {
      let fora = true;
      api.mockImplementation(async (rota: string, pedido?: RequestInit) => {
        if (fora || pedido?.method === "POST") throw new ApiErro(0, "Sem conexão com o servidor.");
        return rota.endsWith("/protocolos") ? { protocolos: protocolo ? [{ ...SEM_PROCESSO, ...protocolo }] : [] } : med(medicao);
      });
      const m = protocolo ? med() : med({ protocolos: [reg(9, "2026-11-14")] });
      const { aoMudar } = montar({ m, comSiga: true, protocolos: protocolo ? [SEM_PROCESSO] : [] });
      fireEvent.change(screen.getByRole("textbox"), { target: { value: digitado } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("alert").textContent).toBe("Não foi possível confirmar se o processo foi salvo. Sem conexão com o servidor.");
      expect(aoMudar).not.toHaveBeenCalled();
      fora = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      expect(screen.getByText("Processo salvo.")).toBeTruthy();
      expect(screen.getByText(/Salvo por você$/)).toBeTruthy();      // sem a hora: a daqui e' a da volta da internet
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(aoMudar).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("o processo de antes não passa pelo que se mandou", async () => {
    api.mockImplementation(async (rota: string, pedido?: RequestInit) => {
      if (pedido?.method === "POST") throw new ApiErro(0, "Sem conexão com o servidor.");
      return rota.endsWith("/protocolos") ? { protocolos: [PROTOCOLO] } : med();
    });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Trocar o processo" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Sem conexão com o servidor.");
    expect(screen.queryByText("Processo salvo.")).toBeNull();
  });

  it("vazio, Salvar diz o que falta e não grava", () => {
    montar({ protocolos: [SEM_PROCESSO] });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(screen.getByText("Informe o nº do processo no órgão.")).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it("órgão que junta medição e reajuste: um campo só, gravado nas duas; falha na segunda diz o que já ficou", async () => {
    api.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new ApiErro(500, "Falha ao gravar"));
    const m = med({ protocolos: [reg(9, "2026-11-14")] }), reajuste = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14")] });
    const aoMudar = vi.fn();
    const passo = (grupo: Medicao[]) => <EnvioFeito m={m} grupo={grupo} junta contratoId={20} protocolos={[]} podeEditar aoMudar={aoMudar} />;
    const { rerender } = render(passo([m, reajuste]));
    expect(screen.getAllByRole("button", { name: "Salvar" })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Falha ao gravar. O processo já ficou na 16ª Medição; salve novamente para a outra.");
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/notas/5/numero-orgao", "/api/notas/6/numero-orgao"]);
    expect(aoMudar).toHaveBeenCalled();
    // a pagina rele e ja' acha o processo na primeira: o campo continua aberto, porque falta a outra
    rerender(passo([med({ protocolos: [reg(9, "2026-11-14", { numero_processo: "PROC-0002" })] }), reajuste]));
    expect(screen.getByRole("alert")).toBeTruthy();
    api.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByRole("button", { name: "Trocar o processo" })).toBeTruthy();
  });

  it("salvar o mesmo link nos dois campos confirma os dois protocolos do par", async () => {
    const m = med(), reajuste = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14", { protocolo_id: 32 })] });
    const protocolos = [5, 6].map(id => ({ ...SEM_PROCESSO, id: 26 + id, medicoes: [{ id }] }) as ProtocoloDet);
    const link = "https://siga.exemplo.com.br/acompanhar?n=PAR222";
    api.mockResolvedValue({ ok: true });
    montar({ m, grupo: [m, reajuste], junta: false, comSiga: true, protocolos });
    for (const qual of ["16ª Medição", "Reajuste da 16ª Medição"]) {
      const campo = screen.getByLabelText("Processo ou link do SIGA · " + qual);
      fireEvent.change(campo, { target: { value: link } });
      fireEvent.click(within(campo.closest("form")!).getByRole("button", { name: "Salvar" }));
      expect(await screen.findByRole("button", { name: "Trocar o processo " + (qual.startsWith("Reajuste") ? "do " : "da ") + qual })).toBeTruthy();
    }
    expect(api.mock.calls.map(([rota, op]) => [rota, JSON.parse(op.body).numero])).toEqual([
      ["/api/notas/5/numero-orgao", link], ["/api/notas/6/numero-orgao", link],
    ]);
    expect(screen.getAllByRole("link", { name: "Abrir no SIGA" })).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([true, false])("reabre o link do par por fora, mesmo com o processo da planilha antes (%s)", planilhaAntes => {
    const grupo = [5, 6].map(id => med({ id, tipo: id === 5 ? "execucao" : "reajuste",
      protocolos: [reg(id, "2026-11-14")], siga_registrado_em: "2026-11-15 12:00:00" }));
    const link = "https://siga.exemplo.com.br/acompanhar?n=PAR222";
    const nota = { medicao_id: 5, medicao_ids: [5, 6], medicao_ids_sem_protocolo: [5, 6], protocolo_id: null, codigo: "PAR222", link };
    const planilha = { ...nota, protocolo_id: 20, medicao_ids_sem_protocolo: [], codigo: "OUTRO", link: link.replace("PAR222", "OUTRO") };
    const processos = (planilhaAntes ? [planilha, nota] : [nota, planilha]) as Props["processos"];
    montar({ m: grupo[0], grupo, junta: false, comSiga: true, protocolos: [], processos });
    expect(screen.getAllByRole("link", { name: "Abrir no SIGA" }).map(a => a.getAttribute("href"))).toEqual([link, link]);
  });

  it("órgão que separa: cada medição com o seu processo, dizendo de qual é", () => {
    const m = med();
    montar({ m, grupo: [m, REAJUSTE], junta: false, protocolos: [SEM_PROCESSO] });
    expect(screen.getByLabelText("Nº do processo no órgão · 16ª Medição")).toBeTruthy();
    expect(screen.getByLabelText("Nº do processo no órgão · Reajuste da 16ª Medição")).toBeTruthy();
    cleanup();
    const so = (id: number) => ({ ...PROTOCOLO, id: 30 + id, medicoes: [{ id }], numero_orgao: id === 5 ? "PROC-0005" : null }) as unknown as ProtocoloDet;
    montar({ m, grupo: [m, REAJUSTE], junta: false, protocolos: [so(5), so(6)] });
    expect(screen.getByText("PROC-0005").closest("li")!.textContent).toContain("16ª Medição");
    expect(screen.getByRole("button", { name: "Trocar o processo da 16ª Medição" })).toBeTruthy();
    expect(screen.getByLabelText("Nº do processo no órgão · Reajuste da 16ª Medição")).toBeTruthy();
  });

  it("“Registrar novo envio externo” abre a janela do reprotocolo", () => {
    api.mockResolvedValue({ itens: [] });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Registrar novo envio externo" }));
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.getByText("16ª Medição · reprotocolo")).toBeTruthy();
  });

  it("quem só consulta lê o processo, sem campo, sem Salvar e sem registrar", () => {
    montar({ podeEditar: false });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("PROC-0001")).toBeTruthy();
  });
});

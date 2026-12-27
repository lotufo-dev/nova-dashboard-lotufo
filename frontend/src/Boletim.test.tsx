import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { ApiErro, type ProgressoDoEnvio } from "./api";
import { demorar } from "./arquivosTeste";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { CaixaBoletim, JanelaAceiteDiferenca, JanelaBoletim, PassoBoletim, percentual, useAgirLocal } from "./Boletim";
import type { Agir } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA } from "./pedidoConferido";

const { apiForm, api } = vi.hoisted(() => ({ apiForm: vi.fn(), api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), apiForm, api }));

const M = { id: 5, numero: 7, tipo: "execucao", competencia: "2026-07", estado: "planilha_enviada",
  valor_protocolado_centavos: 1234567, valor_protocolado_origem: null, valor_atestado_centavos: null,
  valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [] } as Medicao;
const PDF = new File(["%PDF-1.4"], "boletim.pdf", { type: "application/pdf" });
const LIDA = { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 1200001 } };

/** A caixa do passo com o `agir` local de verdade (a recusa dentro da caixa; a confirmacao na mensagem flutuante). */
function NoPasso({ m, aoConcluir }: { m: Medicao; aoConcluir: () => void }) {
  const l = useAgirLocal();
  return <CaixaBoletim m={m} agir={l.agir} salvando={l.ocupado} erro={l.erro} aoConcluir={aoConcluir} id="form-boletim" />;
}
function montar(m: Medicao = M) {
  const aoConcluir = vi.fn();
  const r = render(<ProvedorMensagens><NoPasso m={m} aoConcluir={aoConcluir} /></ProvedorMensagens>);
  return { ...r, aoConcluir };
}
function soltarPdf(container: HTMLElement, arquivo = PDF) {
  fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [arquivo] } });
}
function abrir(leitura: unknown, m: Medicao = M, resposta: unknown = { id: 1, par: null }) {
  apiForm.mockImplementation(async (url: string) => (url.endsWith("/leitura") ? leitura : resposta));
  const r = montar(m);
  soltarPdf(r.container);
  return r;
}
const campo = (rotulo: RegExp) => screen.getByLabelText(rotulo) as HTMLInputElement;
const enviado = () => apiForm.mock.calls.find(c => c[0] === "/api/medicoes/5/boletim")?.[1] as FormData | undefined;
const registrar = () => fireEvent.click(screen.getByRole("button", { name: "Registrar boletim" }));
const total = (container: HTMLElement) => container.querySelector(".k-total")!.textContent ?? "";

describe("percentual da diferença", () => {
  it("uma casa; abaixo de 0,1%, duas", () => {
    expect(percentual(34566, 1234567)).toBe("2,8%");
    expect(percentual(3600, 19844010)).toBe("0,02%");
  });
});

describe("Boletim no passo (issue #290, no kit)", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); api.mockReset(); });

  it("a capa lida preenche nº, data e valor, marca os três como lidos e pergunta pela diferença ao vivo", async () => {
    const { container } = abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    expect(apiForm.mock.calls[0][0]).toBe("/api/medicoes/5/boletim/leitura");
    expect(campo(/Data do boletim/).value).toBe("2026-08-10");
    expect(campo(/Valor aprovado/).value).toBe("12.000,01");
    expect(screen.getAllByText("Lido da capa")).toHaveLength(3);
    expect((screen.getByLabelText("Meio") as HTMLSelectElement).value).toBe("smo");
    // pedido 12.345,67, aprovado 12.000,01 (centavo impar): diferenca de -345,66 (sinal de menos U+2212)
    expect(total(container)).toContain("12.345,67");
    expect(total(container)).toContain("12.000,01");
    expect(total(container)).toContain("−R$ 345,66 (−2,8%)");
    expect(screen.getByText(/O órgão aprovou R\$\s345,66 a menos \(2,8%\)\. A diferença é aceita\?/)).toBeTruthy();
    expect(screen.getByText("Para registrar, responda se a diferença é aceita.")).toBeTruthy();
    expect(screen.getByText(/PDF · 1\sKB · capa lida/)).toBeTruthy();
  });

  it("pelo teclado: escolhido o PDF, o Tab apertado enquanto a capa é lida não pula o formulário; lida, o foco vai ao primeiro campo", async () => {
    let ler: (r: unknown) => void = () => {};
    apiForm.mockImplementation(() => new Promise(ok => { ler = ok; }));
    const { container } = montar();
    const escolha = screen.getByRole("button", { name: /escolha/ });
    escolha.focus();
    fireEvent.keyDown(escolha, { key: "Enter" });
    soltarPdf(container);
    const caixa = document.activeElement as HTMLElement;
    expect(caixa.textContent).toContain("Lendo a capa…");
    fireEvent.keyDown(caixa, { key: "Tab" });
    act(() => { screen.getByRole("button", { name: "Registrar boletim" }).focus(); });       // o formulário está desligado: o Tab caiu depois dele
    await act(async () => { ler(LIDA); });
    expect(document.activeElement).toBe(campo(/Nº no órgão/));
  });

  it("solto com o mouse, o foco não vai sozinho para o campo", async () => {
    abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    expect(document.activeElement).not.toBe(campo(/Nº no órgão/));
  });

  it("com o valor colado recusado o boletim não se registra, e o foco volta ao campo", async () => {
    const { aoConcluir } = abrir({ ...LIDA, campos: { ...LIDA.campos, valor_centavos: 1234567 } });
    await waitFor(() => expect(campo(/Valor aprovado/).value).toBe("12.345,67"));
    fireEvent.paste(campo(/Valor aprovado/), { clipboardData: { getData: () => "12000.00" } });
    registrar();
    await act(async () => {});
    expect(enviado()).toBeUndefined();
    expect(document.activeElement).toBe(campo(/Valor aprovado/));
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "12.345,60" } });
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    registrar();
    await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
    expect(enviado()!.get("valor")).toBe("12.345,60");
  });

  it("PDF sem leitura deixa os campos vazios; o clique diz o que falta em cada campo e nada é gravado", async () => {
    const { aoConcluir } = abrir({ lido: false, fonte: null, avisos: [], campos: {} });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect([campo(/Nº no órgão/).value, campo(/Data do boletim/).value, campo(/Valor aprovado/).value]).toEqual(["", "", ""]);
    expect(screen.queryByText("Lido da capa")).toBeNull();
    registrar();
    expect(screen.getByText("Informe o nº do boletim no órgão.")).toBeTruthy();
    expect(screen.getByText("Informe a data do boletim.")).toBeTruthy();
    expect(screen.getByText("Informe o valor aprovado.")).toBeTruthy();
    expect(screen.getByText("Falta preencher os campos marcados.")).toBeTruthy();
    expect(document.activeElement).toBe(campo(/Nº no órgão/));
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "SMO 14/2026" } });
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2026-08-10" } });
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "12.000,01" } });
    // aprovado abaixo do pedido: a pergunta precisa de resposta
    registrar();
    expect(screen.getByText("Para registrar, responda se a diferença é aceita.").closest("[role=alert]")).not.toBeNull();
    expect(enviado()).toBeUndefined();
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    registrar();
    await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
    expect(enviado()!.get("numero_orgao")).toBe("SMO 14/2026");
    expect(api).not.toHaveBeenCalled();     // "Não aceitar agora": so' o boletim
    expect(await screen.findByText("Boletim registrado. A diferença ficou \"não aceita\".")).toBeTruthy();
  });

  it("data futura não passa", async () => {
    abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2999-01-01" } });
    registrar();
    expect(screen.getByText("A data do boletim não pode ser futura.")).toBeTruthy();
    fireEvent.change(campo(/Data do boletim/), { target: { value: "0026-08-10" } });
    expect(screen.getByText("Confira o ano: digite os quatro números.")).toBeTruthy();
    registrar();
    expect(enviado()).toBeUndefined();
  });

  it("boletim anterior ao envio da planilha: avisa com as duas datas e deixa registrar", async () => {
    abrir(LIDA, { ...M, planilha_enviada_em: "2026-08-03" });
    await waitFor(() => expect(campo(/Data do boletim/).value).toBe("2026-08-10"));
    expect(screen.queryByText(/antes do envio da planilha/)).toBeNull();
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2025-08-10" } });
    expect(screen.getByText("Boletim de 10/08/2025, antes do envio da planilha em 03/08/2026. Não impede o registro.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    registrar();
    await waitFor(() => expect(enviado()?.get("data")).toBe("2025-08-10"));
  });

  // MT-PAR não envia planilha; e o envio com o ano errado não pode calar o aviso do boletim com o mesmo ano
  it.each([null, "2025-08-03"])("boletim de antes do período medido mostra o mesmo aviso e deixa registrar: planilha enviada em %s", async (planilha_enviada_em) => {
    abrir(LIDA, { ...M, competencia: "2026-07", periodo_inicio: "2026-06-26", planilha_enviada_em });
    await waitFor(() => expect(campo(/Data do boletim/).value).toBe("2026-08-10"));
    expect(screen.queryByText(/Não impede o registro/)).toBeNull();
    // o período quebrado começa antes do mês da competência: o dia em que ele começa vale
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2026-06-26" } });
    expect(screen.queryByText(/Não impede o registro/)).toBeNull();
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2025-08-10" } });
    expect(screen.getByText("Boletim de 10/08/2025, antes do início do período em 26/06/2026. Não impede o registro.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    registrar();
    await waitFor(() => expect(enviado()?.get("data")).toBe("2025-08-10"));
  });

  it("Sim, aceitar: o motivo de 10+ caracteres é obrigatório; grava o boletim e depois a diferença", async () => {
    api.mockResolvedValue({ id: 3 });
    const { aoConcluir } = abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    // mexer num campo lido tira a marca; voltar ao valor lido a devolve (gate Sol, rodada 1)
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "8" } });
    expect(screen.getAllByText("Lido da capa")).toHaveLength(2);
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "7" } });
    expect(screen.getAllByText("Lido da capa")).toHaveLength(3);
    fireEvent.click(screen.getByLabelText("Sim, aceitar"));
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "curto" } });
    registrar();
    expect(screen.getByText("Escreva o motivo, com 10 caracteres ou mais.")).toBeTruthy();
    expect(enviado()).toBeUndefined();
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "  glosa de itens não executados " } });
    registrar();
    await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
    // a origem e' do servidor (confere o PDF e os campos contra a leitura dele): a tela nao manda "lido"
    expect([enviado()!.get("numero_orgao"), enviado()!.get("lido"), enviado()!.get("meio")]).toEqual(["7", null, "smo"]);
    expect(api).toHaveBeenCalledWith("/api/medicoes/5/diferenca-aceita",
      { method: "POST", body: JSON.stringify({ justificativa: "glosa de itens não executados" }) });
    expect(await screen.findByText("Boletim registrado. Diferença aceita.")).toBeTruthy();
  });

  it("o aceite falhou depois do boletim gravado: a recusa diz isso e o botão aceita só a diferença", async () => {
    api.mockRejectedValueOnce(new ApiErro(422, "Justificativa recusada"));
    const { aoConcluir } = abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.click(screen.getByLabelText("Sim, aceitar"));
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "glosa de itens não executados" } });
    registrar();
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toContain("O boletim foi registrado, mas a diferença não foi aceita.");
    expect(recusa.textContent).toContain("Justificativa recusada");
    expect(aoConcluir).not.toHaveBeenCalled();
    expect(campo(/Nº no órgão/).closest("fieldset")!.disabled).toBe(true);
    api.mockResolvedValueOnce({ id: 3 });
    fireEvent.click(screen.getByRole("button", { name: "Aceitar a diferença" }));
    await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
    expect(apiForm.mock.calls.filter(c => c[0] === "/api/medicoes/5/boletim")).toHaveLength(1);    // o boletim nao se repete
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("recusa do servidor: aparece dentro da caixa, sem perder o digitado", async () => {
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/leitura")) return LIDA;
      throw new ApiErro(422, "A data do boletim é futura");
    });
    const { container, aoConcluir } = montar();
    soltarPdf(container);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    registrar();
    const recusa = await screen.findByRole("alert");
    expect(recusa.textContent).toBe("Não foi possível registrar o boletim. A data do boletim é futura. Os dados informados foram mantidos.");
    expect(container.querySelector("#form-boletim")!.contains(recusa)).toBe(true);
    expect(campo(/Nº no órgão/).value).toBe("7");
    expect(aoConcluir).not.toHaveBeenCalled();
  });

  it("diz quanto do PDF já subiu e que o servidor confere; caiu depois de entregue, pede para conferir em vez de dizer que não registrou", async () => {
    let andar!: (p: ProgressoDoEnvio) => void, recusar!: (e: Error) => void;
    apiForm.mockImplementation((url: string, _fd: FormData, aoProgresso?: (p: ProgressoDoEnvio) => void) => (url.endsWith("/leitura") ? Promise.resolve(LIDA)
      : new Promise((_, erro) => { andar = aoProgresso!; recusar = erro; })));
    const { container, aoConcluir } = montar();
    soltarPdf(container);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    const botao = screen.getByRole("button", { name: "Registrar boletim" });
    fireEvent.click(botao);
    expect(botao.textContent).toBe("Registrando…");
    act(() => andar({ enviados: 3 * 1024, total: 4 * 1024 }));
    expect(botao.textContent).toBe("Enviando… 75%");
    await demorar();
    expect(screen.getByRole("progressbar", { name: "Envio dos arquivos" }).textContent).toMatch(/^Enviando 1 arquivo, 4\sKB: 75%$/);
    act(() => andar({ enviados: 4 * 1024, total: 4 * 1024 }));
    expect(botao.textContent).toBe("Conferindo…");
    await act(async () => { recusar(new ApiErro(0, "Sem conexão com o servidor.")); });
    expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_ENVIO);
    expect(botao.textContent).toBe("Registrar boletim");
    expect(campo(/Nº no órgão/).value).toBe("7");
    expect(aoConcluir).not.toHaveBeenCalled();
  });

  describe("a resposta que se perde", () => {
    const QUEDA = new ApiErro(0, "Sem conexão com o servidor."), MOTIVO = "glosa de itens não executados";
    const SHA = "e16fa5d9b51928755db85b917f0297babaf22c7a47e97d9212adab56e61ba04e";       // do PDF
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });

    /** O servidor grava e, enquanto `cai` disser, a resposta se perde; `fora`: nem a leitura responde. */
    function servidor(cai: (rota: string) => boolean = () => true) {
      const s = { fora: false, boletins: [] as object[], aceita: null as object | null, pedidos: [] as string[], fora_ao_cair: false };
      const gravar = (rota: string) => { s.pedidos.push(rota); if (cai(rota)) { s.fora = s.fora_ao_cair; throw QUEDA; } };
      apiForm.mockImplementation(async (url: string, fd: FormData, aoProgresso?: (p: ProgressoDoEnvio) => void) => {
        if (url.endsWith("/leitura")) return LIDA;
        aoProgresso!({ enviados: 9, total: 9 });
        s.boletins.push({ id: 12 + s.boletins.length, tem_arquivo: true, sha256: SHA, valor_centavos: Number(String(fd.get("valor")).replace(/\D/g, "")),
          atestado_em: fd.get("data"), numero_orgao: fd.get("numero_orgao"), meio: fd.get("meio") });
        gravar("boletim");
        return { id: 1, par: null };
      });
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (s.fora) throw QUEDA;
        if (url === "/api/medicoes/5") return { valor_protocolado_centavos: M.valor_protocolado_centavos, boletins: s.boletins, diferenca_aceita: s.aceita };
        s.aceita = JSON.parse(op!.body as string);
        gravar("diferença");
        return { id: 3 };
      });
      return s;
    }
    async function responderA(diferenca: "Sim, aceitar" | RegExp) {
      const r = montar();
      soltarPdf(r.container);
      await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
      fireEvent.click(screen.getByLabelText(diferenca));
      if (diferenca === "Sim, aceitar") fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: MOTIVO } });
      return r;
    }
    const recusa = () => screen.queryByRole("alert")?.textContent ?? "";
    const segundo = () => act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });

    it.each([false, true])("o boletim e o aceite entraram: o ato termina, sem gravar de novo (servidor fora depois da queda: %s)", async fora => {
      const s = servidor();
      s.fora_ao_cair = fora;
      const { aoConcluir } = await responderA("Sim, aceitar");
      await act(async () => registrar());
      if (fora) {
        expect(recusa()).toBe(SEM_RESPOSTA_DO_ENVIO);
        s.fora = false;
        await segundo();
        await waitFor(() => expect(recusa()).toBe("O boletim foi registrado. Não foi possível confirmar se a diferença foi aceita. Sem conexão com o servidor."));
        s.fora = false;
        await segundo();
      }
      await waitFor(() => expect(aoConcluir.mock.calls.map(c => c[0])).toEqual([true]));
      expect(await screen.findByText("Boletim registrado. Diferença aceita.")).toBeTruthy();
      expect([s.pedidos, recusa(), (s.aceita as { justificativa: string }).justificativa]).toEqual([["boletim", "diferença"], "", MOTIVO]);
      // o aceite vale so' para o boletim que acabou de entrar, mesmo quando quem disse que ele entrou foi a pergunta
      expect(s.aceita).toMatchObject({ visto: { boletim_id: 12, aprovado_centavos: 1200001, pedido_centavos: M.valor_protocolado_centavos } });
    });

    it("corrigir a data e registrar de novo leva a data corrigida", async () => {
      const s = servidor(() => s.boletins.length < 2);
      s.fora_ao_cair = true;
      const { aoConcluir } = await responderA(/Não aceitar agora/);
      await act(async () => registrar());
      s.fora = false;
      fireEvent.change(campo(/Data do boletim/), { target: { value: "2026-08-11" } });
      await act(async () => registrar());
      await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
      expect(s.boletins.map(b => (b as { atestado_em: string }).atestado_em)).toEqual(["2026-08-10", "2026-08-11"]);
      expect(recusa()).toContain("A tentativa anterior também foi registrada");       // os dois boletins ficaram
    });

    it("a correção que o servidor recusa diz que a primeira tentativa entrou", async () => {
      const s = servidor();
      s.fora_ao_cair = true;
      await responderA(/Não aceitar agora/);
      await act(async () => registrar());
      s.fora = false;
      apiForm.mockRejectedValue(new ApiErro(422, "Medição cancelada: não recebe boletim"));
      fireEvent.change(campo(/Valor aprovado/), { target: { value: "11.000,01" } });
      await act(async () => registrar());
      await waitFor(() => expect(recusa()).toContain(`Medição cancelada: não recebe boletim. ${JA_ENTROU}`));
    });

    it("quem fechou o formulário não leva o aceite junto: o boletim fica com a diferença não aceita", async () => {
      const s = servidor();
      s.fora_ao_cair = true;
      const { rerender } = await responderA("Sim, aceitar");
      await act(async () => registrar());
      rerender(<ProvedorMensagens><p>Outro passo</p></ProvedorMensagens>);
      s.fora = false;
      await segundo();
      expect(await screen.findByText('Boletim registrado. A diferença ficou "não aceita".')).toBeTruthy();
      expect(s.pedidos).toEqual(["boletim"]);
    });
  });

  it("registrado, o botão só volta com a página relida: o segundo clique não registra outro boletim", async () => {
    apiForm.mockImplementation(async (url: string) => (url.endsWith("/leitura") ? LIDA : { id: 1, par: null }));
    let reler!: () => void;
    const { container, aoConcluir } = montar();
    aoConcluir.mockImplementation(() => new Promise<void>(ok => { reler = ok; }));
    soltarPdf(container);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.click(screen.getByLabelText(/Não aceitar agora/));
    const botao = screen.getByRole("button", { name: "Registrar boletim" });
    fireEvent.click(botao);
    await waitFor(() => expect(aoConcluir).toHaveBeenCalled());
    expect(botao.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao);
    fireEvent.submit(container.querySelector("form")!);
    await act(async () => reler());
    expect(apiForm.mock.calls.filter(c => c[0] === "/api/medicoes/5/boletim")).toHaveLength(1);
    expect(botao.getAttribute("aria-busy")).toBeNull();
  });

  it("valor negativo vindo da leitura não é proposto", async () => {
    abrir({ lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: -1234 } });
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    expect(campo(/Valor aprovado/).value).toBe("");
    expect(screen.getAllByText("Lido da capa")).toHaveLength(2);
  });

  it("reajuste negativo: em vez do formulário, que perderia o sinal, diz que ele é descontado na nota", () => {
    montar({ ...M, tipo: "reajuste", valor_protocolado_centavos: -100001 });
    expect(screen.getByText(/Reajuste negativo não recebe boletim, porque é descontado na nota da medição/)).toBeTruthy();
    expect(screen.queryByLabelText(/Valor aprovado/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Registrar boletim" })).toBeNull();
  });

  it("aprovado negativo no reajuste pedido positivo: o sinal fica no campo, a tela diz na hora o que fazer e nada é registrado", async () => {
    abrir({ lido: false, fonte: null, avisos: [], campos: {} }, { ...M, tipo: "reajuste", valor_protocolado_centavos: 100001 });
    await waitFor(() => expect(campo(/Nº no órgão/).disabled).toBe(false));
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "7" } });
    fireEvent.change(campo(/Data do boletim/), { target: { value: "2026-08-10" } });
    fireEvent.paste(campo(/Valor aprovado/), { clipboardData: { getData: () => "-1.000,01" } });
    expect(campo(/Valor aprovado/).value).toBe("-1.000,01");
    expect(screen.getByText(/aprovado com valor negativo não vira boletim, porque é descontado na nota da medição\. Gere o espelho/)).toBeTruthy();
    expect(screen.queryByText(/A diferença é aceita\?/)).toBeNull();
    expect(screen.getByText("−R$ 2.000,02").className).toContain("k-num--negativo");      // abaixo do pedido, em vermelho, sem a pergunta
    registrar();
    await waitFor(() => expect(document.activeElement).toBe(campo(/Valor aprovado/)));
    expect(enviado()).toBeUndefined();
  });

  it("tirar o PDF tira o que veio da leitura e mantém o que a pessoa digitou", async () => {
    const { container } = abrir(LIDA);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "SMO 7/2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Remover o PDF" }));
    expect(campo(/Valor aprovado/).value).toBe("");
    expect([campo(/Nº no órgão/).value, campo(/Data do boletim/).value]).toEqual(["SMO 7/2026", ""]);
    expect(container.querySelector("input[type=file]")).not.toBeNull();
  });

  it.each([[415, "com-senha.pdf: PDF inválido ou corrompido"], [413, "Arquivo acima de 25 MB"]])(
    "o PDF que o servidor não aceita (%s) sai na hora, sem mandar digitar; o digitado fica, e outro PDF entra", async (status, motivo) => {
    apiForm.mockImplementation(async () => { throw new ApiErro(status, motivo); });
    const { container } = montar();
    fireEvent.change(campo(/Nº no órgão/), { target: { value: "SMO 7/2026" } });
    soltarPdf(container);
    expect(await screen.findByText(`${motivo}. Escolha outro PDF.`, { exact: false })).toBeTruthy();
    expect(screen.queryByText(/fica anexado/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Remover o PDF" })).toBeNull();
    expect([campo(/Nº no órgão/).value, container.querySelector("input[type=file]") !== null]).toEqual(["SMO 7/2026", true]);
  });

  it("o arquivo que não é PDF é recusado sem ir ao servidor", async () => {
    const { container } = montar();
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["PK"], "relatorio.docx")] } });
    expect(await screen.findByText("Somente PDF: relatorio.docx. Escolha outro PDF.", { exact: false })).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("a leitura que falha deixa o PDF anexado e os campos para digitar", async () => {
    apiForm.mockImplementation(async () => { throw new ApiErro(422, "O arquivo não tem texto"); });
    const { container } = montar();
    soltarPdf(container);
    expect(await screen.findByText(/Não foi possível ler o PDF: O arquivo não tem texto\. Digite os campos abaixo; o PDF fica anexado\./)).toBeTruthy();
    expect(screen.getByText("boletim.pdf")).toBeTruthy();
    expect(campo(/Nº no órgão/).disabled).toBe(false);
  });

  it("a capa não aprovada mostra o aviso do servidor e não preenche nada", async () => {
    abrir({ lido: false, fonte: "texto", campos: {},
      avisos: ["A capa não está aprovada (situação: EM ANÁLISE); digite os valores do boletim"] });
    expect(await screen.findByText(/A capa não está aprovada/)).toBeTruthy();
    expect(campo(/Valor aprovado/).value).toBe("");
  });
});

describe("confirmação do boletim com o par (issue #625)", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); });
  const SEM_DIFERENCA = { ...LIDA, campos: { ...LIDA.campos, valor_centavos: 1234567 } };

  async function confirmacao(m: Medicao, resposta: unknown) {
    abrir(SEM_DIFERENCA, m, resposta);
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    registrar();
    return (await screen.findByText(/^Boletim registrado/)).textContent;
  }

  it("registrado também no reajuste: nomeia o par e o valor", async () => {
    expect(await confirmacao(M, { id: 1, par: { medicao_id: 6, tipo: "reajuste", numero: 7, aprovado_centavos: 8000001 } }))
      .toBe("Boletim registrado na 7ª medição e no reajuste (R$ 80.000,01).");
  });

  it("registrado no reajuste e também na medição", async () => {
    expect(await confirmacao({ ...M, tipo: "reajuste" } as Medicao,
      { id: 1, par: { medicao_id: 4, tipo: "execucao", numero: 7, aprovado_centavos: 120000005 } }))
      .toBe("Boletim registrado no reajuste e na medição (R$ 1.200.000,05).");
  });

  it("par de fora: o motivo numa linha", async () => {
    expect(await confirmacao(M, { id: 1, par: { motivo: "Reajuste nº 7 sem boletim: registre o envio da planilha/carta antes do boletim do órgão" } }))
      .toBe("Boletim registrado. Reajuste nº 7 sem boletim: registre o envio da planilha/carta antes do boletim do órgão.");
  });

  it("sem par e sem diferença: a confirmação de sempre, sem pergunta", async () => {
    expect(await confirmacao(M, { id: 1, par: null })).toBe("Boletim registrado.");
  });

  it("o boletim de outra obra: a confirmação diz de que contrato é a capa e que o par ficou sem boletim", async () => {
    expect(await confirmacao(M, { id: 1, par: { motivo: "Reajuste nº 7 sem boletim" },
      outra_obra: "A capa deste boletim é do contrato 82/2025, e o desta obra é o 1/2026" }))
      .toBe("Boletim registrado. A capa deste boletim é do contrato 82/2025, e o desta obra é o 1/2026. Reajuste nº 7 sem boletim.");
  });
});

describe("JanelaBoletim (Mais ações, obra sem o passo Análise)", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); });

  it("o mesmo formulário na janela, com o agir e o erro da página; gravado, fecha", async () => {
    apiForm.mockImplementation(async (url: string) => (url.endsWith("/leitura") ? { ...LIDA, campos: { ...LIDA.campos, valor_centavos: 1234567 } } : { id: 1 }));
    const agir = vi.fn<Agir>(async (fn, _feito, op) => { await op?.depois?.(true, await fn()); return true; });
    const aoFechar = vi.fn();
    const { rerender } = render(<JanelaBoletim m={M} titulo="7ª medição" obra="001/2026 · Obra Alfa" salvando={false} agir={agir}
      aoFechar={aoFechar} erro="" />);
    const janela = screen.getByRole("dialog", { name: "Registrar boletim" });
    expect(janela.textContent).toContain("001/2026 · Obra Alfa · 7ª medição");
    fireEvent.change(janela.querySelector("input[type=file]")!, { target: { files: [PDF] } });
    await waitFor(() => expect(campo(/Nº no órgão/).value).toBe("7"));
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(aoFechar).toHaveBeenCalled());
    expect(enviado()!.get("valor")).toBe("12.345,67");
    rerender(<JanelaBoletim m={M} titulo="7ª medição" obra="001/2026 · Obra Alfa" salvando={false} agir={agir}
      aoFechar={aoFechar} erro="Medição cancelada: não recebe boletim" />);
    expect(within(janela).getByRole("alert").textContent).toContain("Medição cancelada: não recebe boletim");
  });

  // cancelar fechava a janela, e o boletim era registrado assim mesmo
  it("enquanto grava, não dá para cancelar", () => {
    const aoFechar = vi.fn();
    render(<JanelaBoletim m={M} titulo="7ª medição" obra="001/2026 · Obra Alfa" salvando agir={vi.fn()} aoFechar={aoFechar} erro="" />);
    const janela = within(screen.getByRole("dialog", { name: "Registrar boletim" }));
    expect((janela.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(janela.queryByRole("button", { name: "Fechar" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(aoFechar).not.toHaveBeenCalled();
  });
});

describe("JanelaAceiteDiferenca (issue #288)", () => {
  afterEach(() => { cleanup(); api.mockReset(); });
  const COM_BOLETIM = { ...M, estado: "boletim_recebido", valor_atestado_centavos: 1200001,
    boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1200001 }] } as Medicao;

  it("o motivo de 10+ caracteres é obrigatório; aceita e fecha", async () => {
    api.mockResolvedValue({ id: 1 });
    const agir = vi.fn<Agir>(async (fn, _feito, op) => { await op?.depois?.(true, await fn()); return true; });
    const aoFechar = vi.fn();
    render(<JanelaAceiteDiferenca m={COM_BOLETIM} salvando={false} agir={agir} aoFechar={aoFechar} erro="" />);
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    expect(janela.querySelector(".k-total")!.textContent).toContain("−R$ 345,66 (−2,8%)");
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "curta" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Aceitar a diferença" }));
    expect(within(janela).getByText("Escreva o motivo, com 10 caracteres ou mais.")).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "  glosa de itens não executados " } });
    fireEvent.click(within(janela).getByRole("button", { name: "Aceitar a diferença" }));
    await waitFor(() => expect(aoFechar).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/5/diferenca-aceita");
    expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ justificativa: "glosa de itens não executados",
      visto: { boletim_id: 9, aprovado_centavos: 1200001, pedido_centavos: 1234567 } });      // o corte que a janela mostrou
  });

  // dizia "Sem conexão com o servidor", com a diferença aceita
  it("a resposta que se perde: aceita no servidor, a janela fecha; sem ele, diz que não sabe", async () => {
    const NoPassoFeito = ({ aoFechar }: { aoFechar: () => void }) => {
      const l = useAgirLocal();
      return <JanelaAceiteDiferenca m={COM_BOLETIM} salvando={l.ocupado} agir={l.agir} aoFechar={aoFechar} erro={l.erro} />;
    };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let aceita: object | null = null, fora = true;
      api.mockImplementation(async (_url: string, op?: RequestInit) => {
        if (op) aceita = JSON.parse(op.body as string);
        if (op || fora) throw new ApiErro(0, "Sem conexão com o servidor.");
        return { diferenca_aceita: aceita };
      });
      const aoFechar = vi.fn();
      render(<ProvedorMensagens><NoPassoFeito aoFechar={aoFechar} /></ProvedorMensagens>);
      const janela = within(screen.getByRole("dialog", { name: "Aceitar a diferença" }));
      fireEvent.change(janela.getByLabelText(/^Motivo/), { target: { value: "glosa de itens não executados" } });
      await act(async () => { fireEvent.click(janela.getByRole("button", { name: "Aceitar a diferença" })); });
      expect(janela.getByRole("alert").textContent).toBe("Não foi possível confirmar se a diferença foi aceita. Sem conexão com o servidor.");
      expect(aoFechar).not.toHaveBeenCalled();
      fora = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      expect(aoFechar).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Diferença aceita.")).toBeTruthy();
      expect(api.mock.calls.filter(c => c[1])).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("enquanto grava, não dá para cancelar", () => {
    render(<JanelaAceiteDiferenca m={COM_BOLETIM} salvando agir={vi.fn()} aoFechar={() => {}} erro="" />);
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    expect((within(janela).getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(janela).queryByRole("button", { name: "Fechar" })).toBeNull();
  });

  it("a capa do SMO divergente do cadastro é aceita junto (issue #286)", () => {
    render(<JanelaAceiteDiferenca m={{ ...COM_BOLETIM, valor_atestado_centavos: 1234567,
      capa_divergencias: ["Fim da execução: capa do SMO diz 31/03/2028, cadastro diz 31/12/2027"] }}
      salvando={false} agir={vi.fn()} aoFechar={() => {}} erro="" />);
    expect(screen.getByRole("list", { name: "Divergências da capa do SMO aceitas junto" }).textContent)
      .toBe("Fim da execução: capa do SMO diz 31/03/2028, cadastro diz 31/12/2027");
  });
});

describe("boletim da MT-PAR (issue #753)", () => {
  afterEach(() => { cleanup(); apiForm.mockReset(); });
  const MT = { ...M, estado: "prevista", boletim_modelo: "mtpar" } as Medicao;
  const soltar = (leitura: unknown, m: Medicao = MT) => abrir(leitura, m);

  it("as duas leituras batem: nº, data e valor vêm lidos do boletim, sem o campo Meio", async () => {
    soltar({ modelo: "mtpar", lido: true, fonte: "texto", avisos: [], recusa: null,
      campos: { numero_orgao: "7", data: "2026-08-01", valor_centavos: 1234567 },
      leituras: [{ fonte: "Visto", valor_centavos: 1234567 }, { fonte: "Controle financeiro", valor_centavos: 1234567 }] });
    await waitFor(() => expect(campo(/Valor aprovado/).value).toBe("12.345,67"));
    expect(screen.getAllByText("Lido da capa")).toHaveLength(3);
    expect(screen.queryByLabelText("Meio")).toBeNull();
    // com o valor proposto, as duas leituras não se repetem na tela
    expect(screen.queryByRole("group", { name: "Leituras do valor" })).toBeNull();
    registrar();
    await waitFor(() => expect(enviado()).toBeTruthy());
    expect([enviado()!.get("numero_orgao"), enviado()!.get("data"), enviado()!.get("valor"), enviado()!.get("meio")])
      .toEqual(["7", "2026-08-01", "12.345,67", null]);
  });

  it("o valor não veio proposto: as duas leituras aparecem para conferir e a pessoa digita", async () => {
    soltar({ modelo: "mtpar", lido: true, fonte: "texto", recusa: null,
      avisos: ["O valor não saiu ao lado do rótulo no boletim: confira no PDF e digite o valor aprovado"],
      campos: { numero_orgao: "7", data: "2026-08-01" },
      leituras: [{ fonte: "Visto", valor_centavos: null }, { fonte: "Controle financeiro", valor_centavos: 12345679 }] });
    const quadro = await screen.findByRole("group", { name: "Leituras do valor" });
    expect(quadro.textContent).toBe("Leitura do Visto—Leitura do Controle financeiroR$ 123.456,79");
    expect(screen.getByText(/O valor não saiu ao lado do rótulo/)).toBeTruthy();
    expect(campo(/Valor aprovado/).value).toBe("");
    registrar();
    expect(screen.getByText("Informe o valor aprovado.")).toBeTruthy();
    expect(enviado()).toBeUndefined();
  });

  it("leitura só do controle financeiro: \"Usar este valor\" preenche o campo, sem virar valor lido", async () => {
    soltar({ modelo: "mtpar", lido: true, fonte: "texto", recusa: null, avisos: [],
      campos: { numero_orgao: "7", data: "2026-08-01" },
      leituras: [{ fonte: "Visto", valor_centavos: null, pode_usar: false },
        { fonte: "Controle financeiro", valor_centavos: 1234567, pode_usar: true }] });
    const quadro = await screen.findByRole("group", { name: "Leituras do valor" });
    expect(screen.getAllByRole("button", { name: "Usar este valor" })).toHaveLength(1);
    expect(within(quadro).getByText("confiável")).toBeTruthy();
    expect(within(quadro).getByText("igual ao solicitado")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Usar este valor" }));
    expect(campo(/Valor aprovado/).value).toBe("12.345,67");
    // o valor entrou como digitado: só o nº e a data levam o selo de lido, e nenhum aviso de valor diferente
    expect(screen.getAllByText("Lido da capa")).toHaveLength(2);
    expect(screen.queryByText(/o formulário diz/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Usar este valor" })).toBeNull();
    expect(enviado()).toBeUndefined();                    // o clique não registra
    registrar();
    await waitFor(() => expect(enviado()!.get("valor")).toBe("12.345,67"));
  });

  it("sem `pode_usar` não há botão", async () => {
    soltar({ modelo: "mtpar", lido: true, fonte: "texto", recusa: null,
      avisos: ["As duas leituras do valor não batem: confira no PDF e digite o valor aprovado"],
      campos: { numero_orgao: "7", data: "2026-08-01" },
      leituras: [{ fonte: "Visto", valor_centavos: 12345679, pode_usar: false },
        { fonte: "Controle financeiro", valor_centavos: 12345678, pode_usar: false }] });
    const quadro = await screen.findByRole("group", { name: "Leituras do valor" });
    expect(quadro.textContent).toContain("123.456,79");
    expect(quadro.textContent).toContain("123.456,78");
    expect(screen.queryByRole("button", { name: "Usar este valor" })).toBeNull();
  });

  it("valor digitado diferente da leitura: avisa com os dois valores e deixa registrar", async () => {
    soltar({ modelo: "mtpar", lido: true, fonte: "texto", recusa: null, avisos: [],
      campos: { numero_orgao: "7", data: "2026-08-01" },
      leituras: [{ fonte: "Total do reajuste", valor_centavos: 1234567, pode_usar: false },
        { fonte: "Controle financeiro", valor_centavos: 1234566, pode_usar: false }] });
    await screen.findByRole("group", { name: "Leituras do valor" });
    expect(screen.queryByText(/o formulário diz/)).toBeNull();          // campo vazio: nada a comparar
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "12.345,67" } });
    expect(screen.getByText(/o formulário diz/).textContent)
      .toBe("Valor aprovado: o formulário diz R$ 12.345,67, o boletim diz R$ 12.345,66 no controle financeiro.");
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "1,00" } });
    expect(screen.getByText(/o formulário diz/).textContent)
      .toBe("Valor aprovado: o formulário diz R$ 1,00, o boletim diz R$ 12.345,67 no total do reajuste e R$ 12.345,66 no controle financeiro.");
  });

  it("boletim de outra medição: \"PDF recusado.\" com a frase do servidor, e o PDF sai do formulário", async () => {
    soltar({ modelo: "mtpar", lido: false, fonte: null, avisos: [], campos: {}, leituras: [],
      recusa: "Este boletim é da 6ª medição, e esta é a 7ª: escolha o PDF da 7ª medição" });
    expect((await screen.findByRole("alert")).textContent).toBe("PDF recusado. Este boletim é da 6ª medição, e esta é a 7ª: escolha o PDF da 7ª medição");
    expect(screen.queryByText("boletim.pdf")).toBeNull();
    registrar();
    expect(screen.getByText("Arraste ou escolha o PDF do boletim.")).toBeTruthy();
    expect(enviado()).toBeUndefined();
  });

  it("o passo mostra um cartão por metade: o boletim anexado com o PDF, e o formulário na que falta", () => {
    const execucao = { ...MT, estado: "boletim_recebido", valor_atestado_centavos: 12345679, valor_protocolado_centavos: 12345679,
      atestado_em: "2026-08-01", boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 12345679, atestado_em: "2026-08-01" }] } as Medicao;
    const reajuste = { ...MT, id: 6, tipo: "reajuste", valor_protocolado_centavos: null, boletins: [] } as Medicao;
    render(<PassoBoletim ms={[execucao, reajuste]} podeEditar aoMudar={vi.fn()} />);
    const daMedicao = screen.getByRole("region", { name: "Boletim · 7ª medição" });
    expect(daMedicao.textContent).toContain("Anexado");
    expect(daMedicao.textContent).toContain("123.456,79");
    expect(daMedicao.textContent).toContain("01/08/2026");
    expect(within(daMedicao).getByRole("link", { name: "Abrir o PDF" }).getAttribute("href")).toBe("/api/medicoes/5/boletins/9");
    // o reajuste tem o PDF próprio: o formulário já abre nele, que é a que falta
    const doReajuste = screen.getByRole("region", { name: "Boletim · Reajuste da 7ª medição" });
    expect(doReajuste.textContent).toContain("Não anexado");
    expect(doReajuste.closest("form")).not.toBeNull();
    expect(daMedicao.closest("form")).toBeNull();
    // um formulário por vez: abrir o da medição (boletim novo) fecha o do reajuste
    fireEvent.click(screen.getByRole("button", { name: "Registrar boletim novo" }));
    expect(screen.getByRole("region", { name: "Boletim · 7ª medição" }).closest("form")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Boletim · Reajuste da 7ª medição" }).closest("form")).toBeNull();
    expect(screen.getByRole("button", { name: "Anexar o boletim assinado" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preparar PDF para assinatura" })).toBeTruthy();
  });

  it("passo já passado com a metade sem boletim: sem \"Feito em\", o Anexar e o PDF para assinatura ficam", () => {
    const execucao = { ...MT, estado: "espelho_gerado", boletins: [] } as Medicao;
    render(<PassoBoletim ms={[execucao]} podeEditar feito atual="Espelhos" aoIrAtual={vi.fn()} aoMudar={vi.fn()} />);
    expect(screen.queryByText(/Feito em/)).toBeNull();
    expect(screen.getByRole("button", { name: "Anexar o boletim assinado" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preparar PDF para assinatura" })).toBeTruthy();
  });

  it("o reajuste negativo do par não pede boletim: o passo fica feito com o da medição", () => {
    const boletim = { id: 9, valor_centavos: 1234567, atestado_em: "2026-08-10", meio: null, numero_orgao: "7", tem_arquivo: true };
    render(<ProvedorMensagens><PassoBoletim ms={[{ ...M, estado: "nota_emitida", boletim_modelo: "mtpar", boletins: [boletim] } as unknown as Medicao,
      { ...M, id: 6, tipo: "reajuste", estado: "nota_emitida", boletim_modelo: "mtpar", valor_protocolado_centavos: -100001 } as Medicao]}
      podeEditar feito aoMudar={() => {}} /></ProvedorMensagens>);
    expect(screen.getByText(/descontado na nota da medição/)).toBeTruthy();
    expect(screen.queryByText("Não anexado")).toBeNull();
    expect(screen.queryByRole("button", { name: "Anexar o boletim assinado" })).toBeNull();
  });

  it("dois centavos a menos são arredondamento do órgão: não pergunta ao registrar nem marca \"não aceita\" no cartão", async () => {
    abrir(LIDA);
    await waitFor(() => expect(campo(/Valor aprovado/).value).toBe("12.000,01"));
    expect(screen.getByText(/A diferença é aceita\?/)).toBeTruthy();
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "12.345,65" } });
    expect(screen.queryByText(/A diferença é aceita\?/)).toBeNull();
    fireEvent.change(campo(/Valor aprovado/), { target: { value: "12.345,61" } });
    expect(screen.getByText(/A diferença é aceita\?/)).toBeTruthy();
    cleanup();
    const aprovado = MT.valor_protocolado_centavos! - 2;
    render(<PassoBoletim ms={[{ ...MT, estado: "boletim_recebido", valor_atestado_centavos: aprovado, atestado_em: "2026-08-01",
      boletins: [{ id: 9, tem_arquivo: true, valor_centavos: aprovado, atestado_em: "2026-08-01" }] } as Medicao]} podeEditar aoMudar={vi.fn()} />);
    expect(screen.queryByText("não aceita")).toBeNull();
    expect(screen.queryByRole("button", { name: "Aceitar a diferença" })).toBeNull();
  });

  it("diferença não aceita no cartão anexado: o selo e o \"Aceitar a diferença\"", () => {
    const x = { ...MT, estado: "boletim_recebido", valor_atestado_centavos: 1230967, atestado_em: "2026-08-01",
      boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1230967, atestado_em: "2026-08-01" }] } as Medicao;
    render(<PassoBoletim ms={[x]} podeEditar aoMudar={vi.fn()} />);
    expect(screen.getByText("não aceita")).toBeTruthy();
    expect(screen.getByText(/^−R\$\s36,00$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Aceitar a diferença" }));
    expect(screen.getByRole("dialog", { name: "Aceitar a diferença" })).toBeTruthy();
  });

  it("boletim novo do colega com a janela do aceite aberta: a recusa troca os valores, e o segundo clique aceita o que ela mostra", async () => {
    const com = (id: number, aprovado: number) => ({ ...MT, estado: "boletim_recebido", valor_protocolado_centavos: 30000001, valor_atestado_centavos: aprovado,
      boletins: [{ id, tem_arquivo: true, valor_centavos: aprovado, atestado_em: "2026-08-01" }] } as Medicao);
    const vistos: unknown[] = [];
    api.mockImplementation(async (_: string, o?: RequestInit) => {
      const { visto } = JSON.parse(String(o?.body)); vistos.push(visto.aprovado_centavos);
      if (visto.boletim_id !== 10) throw new ApiErro(409, "O aprovado agora é R$ 280.000,01. Confira a diferença e aceite de novo");
      return { id: 1 };
    });
    function Pagina() {
      const [x, setX] = useState(com(9, 29000001));
      return <PassoBoletim ms={[x]} podeEditar aoMudar={() => {}} aoRecusar={() => setX(com(10, 28000001))} />;
    }
    render(<Pagina />);
    fireEvent.click(screen.getByRole("button", { name: "Aceitar a diferença" }));
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "glosa conferida com a obra" } });
    const aceitar = () => fireEvent.click(within(janela).getByRole("button", { name: "Aceitar a diferença" }));
    aceitar();
    expect(await within(janela).findByText(/Confira a diferença e aceite de novo/)).toBeTruthy();
    expect(janela.querySelector(".k-total")!.textContent).toMatch(/280\.000,01/);
    expect((within(janela).getByLabelText(/^Motivo/) as HTMLTextAreaElement).value).toBe("glosa conferida com a obra");
    aceitar();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(vistos).toEqual([29000001, 28000001]);
  });

  it("quem só consulta vê a situação do boletim, sem formulário nem botão", () => {
    render(<PassoBoletim ms={[{ ...MT, boletins: [] } as Medicao]} podeEditar={false} aoMudar={vi.fn()} />);
    expect(screen.getByText("Aguardando o boletim assinado pelo fiscal")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Boletim" }).textContent).toContain("Não anexado");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

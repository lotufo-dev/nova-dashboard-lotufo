import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import {
  JanelaAncoras, JanelaCancelarOuDesistir, JanelaCorrigirValor, JanelaDarBaixa, JanelaDesmarcarFinal, JanelaFinal, JanelaLiberarEnvio,
  JanelaReajusteAtrasado, JanelaRecebimento, JanelaSemAOutra,
} from "./MedicaoJanelas";
import type { Agir } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";

const { api, apiForm, baixarArquivoForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivoForm: vi.fn() }));
vi.mock("./api", async original => ({
  ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivoForm,
  mensagemDeErro: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const base: Medicao = {
  id: 9, numero: 3, tipo: "execucao", competencia: "2026-10", estado: "prevista",
  valor_protocolado_centavos: null, valor_protocolado_origem: null, valor_atestado_centavos: null, valor_atestado_origem: null,
  atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0, protocolos: [],
};
const OBRA = "001/2026 · Obra de Exemplo";

function agirQueGrava(ok = true) {
  return vi.fn<Agir>(async fn => { await fn(); return ok; });
}
const props = (agir: Agir, extra: Partial<{ erro: string; aoFechar: () => void; m: Medicao; titulo: string }> = {}) => ({
  m: base, titulo: "3ª medição", obra: OBRA, salvando: false, agir, aoFechar: () => {}, erro: "", ...extra,
});
const corpoEnviado = (i = 0) => JSON.parse((api.mock.calls[i][1] as { body: string }).body);

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivoForm.mockReset(); });

describe("JanelaDarBaixa", () => {
  it("pede o motivo, grava pela rota da baixa e fecha", async () => {
    api.mockResolvedValue({ ok: true });
    const agir = agirQueGrava();
    const aoFechar = vi.fn();
    render(<JanelaDarBaixa {...props(agir, { aoFechar })} />);
    const janela = screen.getByRole("dialog", { name: "Dar baixa na 3ª medição prevista" });
    expect(within(janela).getByText(`${OBRA} · prevista para outubro de 2026`)).toBeTruthy();
    expect(within(janela).getByText(/deixa a Fila de Medições e a Início/)).toBeTruthy();

    fireEvent.click(within(janela).getByRole("button", { name: "Dar baixa" }));
    expect(await within(janela).findByText("Informe o motivo.")).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();
    const motivo = within(janela).getByLabelText(/^Motivo/);
    expect(motivo.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(motivo, { target: { value: "Sem serviço executado em outubro" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Dar baixa" }));
    await waitFor(() => expect(aoFechar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/9/baixa", expect.objectContaining({ method: "POST" }));
    expect(corpoEnviado()).toEqual({ motivo: "Sem serviço executado em outubro" });
    expect(agir.mock.calls[0][1]).toMatch(/^Baixa registrada/);
  });

  it("a recusa do servidor aparece dentro da janela, sem perder o digitado", async () => {
    const agir = vi.fn<Agir>(async () => false);
    const aoFechar = vi.fn();
    const { rerender } = render(<JanelaDarBaixa {...props(agir, { aoFechar })} />);
    const motivo = screen.getByLabelText(/^Motivo/) as HTMLTextAreaElement;
    fireEvent.change(motivo, { target: { value: "Nada a medir" } });
    fireEvent.click(screen.getByRole("button", { name: "Dar baixa" }));
    await waitFor(() => expect(agir).toHaveBeenCalled());
    rerender(<JanelaDarBaixa {...props(agir, { aoFechar, erro: "Só a administração dá baixa em medição." })} />);
    const janela = screen.getByRole("dialog");
    expect(within(janela).getByRole("alert").textContent).toContain("Só a administração dá baixa em medição.");
    expect((screen.getByLabelText(/^Motivo/) as HTMLTextAreaElement).value).toBe("Nada a medir");
    expect(aoFechar).not.toHaveBeenCalled();
  });
});

describe("JanelaRecebimento", () => {
  const recebivel: Medicao = { ...base, id: 21, tipo: "reajuste", estado: "protocolada" };

  it("no par diz que é o reajuste e exige data e motivo de 10 caracteres", async () => {
    api.mockResolvedValue({});
    const agir = agirQueGrava();
    render(<JanelaRecebimento {...props(agir, { m: recebivel })} doPar />);
    const janela = screen.getByRole("dialog", { name: "Registrar recebimento do reajuste" });
    expect(within(janela).getByText(/O registro marca o reajuste como recebido integralmente/)).toBeTruthy();
    expect(janela.textContent).not.toMatch(/atraso|cobran/i);

    fireEvent.click(within(janela).getByRole("button", { name: "Registrar recebimento" }));
    expect(await within(janela).findByText("Informe a data em que o dinheiro entrou.")).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText(/^Data do recebimento/), { target: { value: "2026-11-30" } });
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "curto" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar recebimento" }));
    expect(await within(janela).findByText("Escreva o motivo, com pelo menos 10 caracteres.")).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();

    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "  crédito no extrato  " } });
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar recebimento" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/21/estado");
    expect(corpoEnviado()).toEqual({ estado: "recebida", motivo: "crédito no extrato", data: "2026-11-30" });
    // o fim do ciclo confirma com a comemoracao curta (#1012)
    expect(agir.mock.calls[0].slice(1)).toEqual(["Recebimento registrado.", { comemorar: true }]);
  });

  it("fora do par o título é só Registrar recebimento", () => {
    render(<JanelaRecebimento {...props(agirQueGrava(), { m: { ...recebivel, tipo: "execucao" } })} />);
    expect(screen.getByRole("dialog", { name: "Registrar recebimento" })).toBeTruthy();
  });
});

describe("JanelaCorrigirValor", () => {
  const medicao: Medicao = { ...base, id: 31, numero: 7, estado: "espelho_gerado", valor_protocolado_centavos: 1000000,
    valor_protocolado_origem: "manual", valor_atestado_centavos: 900000 };
  const reajuste: Medicao = { ...medicao, id: 32, tipo: "reajuste", estado: "nota_emitida", valor_protocolado_centavos: 50000,
    valor_protocolado_origem: "aceito" };

  it("no par pergunta de qual metade e grava o solicitado da escolhida", async () => {
    api.mockResolvedValue({});
    const agir = agirQueGrava();
    // o espelho gerado trava o solicitado da medicao: so' o reajuste fica na lista, sem a pergunta
    const { unmount } = render(<JanelaCorrigirValor {...props(agir, { m: medicao })} campo="protocolado" metades={[medicao, reajuste]} />);
    expect(screen.queryByRole("group", { name: "De qual metade" })).toBeNull();
    unmount();

    const editavel = { ...medicao, estado: "protocolada", valor_protocolado_origem: "manual" };
    render(<JanelaCorrigirValor {...props(agir, { m: editavel, titulo: "7ª medição e reajuste" })} campo="protocolado" metades={[editavel, reajuste]} />);
    const janela = screen.getByRole("dialog", { name: "Corrigir o valor solicitado" });
    const grupo = within(janela).getByRole("group", { name: "De qual metade" });
    expect(within(grupo).getByRole("button", { name: "7ª medição" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(janela).getByLabelText(/^Valor solicitado/) as HTMLInputElement).value).toBe("10.000,00");
    fireEvent.click(within(grupo).getByRole("button", { name: "Reajuste" }));
    expect((within(janela).getByLabelText(/^Valor solicitado/) as HTMLInputElement).value).toBe("500,00");
    fireEvent.click(within(janela).getByRole("button", { name: "Corrigir" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/32/valor");
    expect(corpoEnviado()).toEqual({ campo: "protocolado", valor: "500,00" });
    expect(agir.mock.calls[0][1]).toBe("Valor solicitado corrigido.");
  });

  it("o aprovado leva a data da aprovação quando preenchida", async () => {
    api.mockResolvedValue({});
    render(<JanelaCorrigirValor {...props(agirQueGrava(), { m: medicao })} campo="atestado" />);
    const janela = screen.getByRole("dialog", { name: "Corrigir o valor aprovado" });
    expect(within(janela).getByText(/aprovado registrado sem o PDF do boletim/)).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText("Data da aprovação"), { target: { value: "2026-11-18" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Corrigir" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(corpoEnviado()).toEqual({ campo: "atestado", valor: "9.000,00", data: "2026-11-18" });
  });
});

describe("JanelaCancelarOuDesistir", () => {
  it("cancelar com a nota já enviada avisa que as notas do RM não são canceladas", async () => {
    api.mockResolvedValue({});
    const enviada: Medicao = { ...base, numero: 7, estado: "protocolada",
      protocolos: [{ id: 1, data: "2026-11-26", numero_oficio: null, numero_processo: null, origem: "sistema" }],
      notas: [{ numero: "2322" }, { numero: "2323" }] as unknown as Medicao["notas"] };
    const agir = agirQueGrava();
    render(<JanelaCancelarOuDesistir {...props(agir, { m: enviada })} estado="cancelada" />);
    const janela = screen.getByRole("dialog", { name: "Cancelar a 7ª medição?" });
    expect(janela.className).toContain("k-janela--perigo");
    expect(janela.textContent).toContain("Notas 2322 e 2323, enviadas em 26/11/2026");
    expect(janela.textContent).toContain("não cancela as notas no RM");
    expect(document.activeElement).toBe(within(janela).getByRole("button", { name: "Voltar" }));
    const ato = within(janela).getByRole("button", { name: "Cancelar a medição" });
    expect(ato.className).toContain("k-botao--perigo");
    fireEvent.click(ato);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(corpoEnviado()).toEqual({ estado: "cancelada" });
  });

  it("a desistência do reajuste leva o motivo quando escrito", async () => {
    api.mockResolvedValue({});
    render(<JanelaCancelarOuDesistir {...props(agirQueGrava(), { m: { ...base, tipo: "reajuste", numero: 7 } })} estado="desistida" />);
    const janela = screen.getByRole("dialog", { name: "Registrar desistência do reajuste da 7ª medição?" });
    expect(janela.textContent).not.toContain("já foi enviada");
    fireEvent.change(within(janela).getByLabelText("Motivo (opcional)"), { target: { value: "Competência sem cobrança" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar desistência" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(corpoEnviado()).toEqual({ estado: "desistida", motivo: "Competência sem cobrança" });
  });
});

describe("JanelaFinal e JanelaDesmarcarFinal", () => {
  it("marca a medição final", async () => {
    api.mockResolvedValue({});
    render(<JanelaFinal {...props(agirQueGrava())} />);
    fireEvent.click(screen.getByRole("button", { name: "Marcar como medição final" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/9/final", expect.objectContaining({ method: "POST" })));
  });

  it("desmarcar exige o motivo", async () => {
    api.mockResolvedValue({});
    const agir = agirQueGrava();
    render(<JanelaDesmarcarFinal {...props(agir)} />);
    fireEvent.click(screen.getByRole("button", { name: "Desmarcar" }));
    expect(await screen.findByText("Escreva o motivo.")).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "Aditivo de prazo" } });
    fireEvent.click(screen.getByRole("button", { name: "Desmarcar" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/9/final/desmarcar");
    expect(corpoEnviado()).toEqual({ motivo: "Aditivo de prazo" });
  });
});

describe("JanelaSemAOutra", () => {
  it("exige a justificativa de 10 caracteres e libera só a medição", async () => {
    api.mockResolvedValue({});
    const agir = agirQueGrava();
    const pronta = { medicao_id: 41, tipo: "execucao", titulo: "7ª Medição", estado: "nota_emitida", faltam: 0, esperadas: [],
      completa: true, espera: null, liberacao: null };
    render(<JanelaSemAOutra titulo="7ª medição e reajuste" obra={OBRA} salvando={false} agir={agir} aoFechar={() => {}} erro="" pronta={pronta} />);
    const janela = screen.getByRole("dialog", { name: "Enviar a medição sem o reajuste" });
    const ato = within(janela).getByRole("button", { name: "Liberar o envio somente da medição" });
    fireEvent.click(ato);
    expect(await within(janela).findByText("Escreva a justificativa, com 10 caracteres ou mais.")).toBeTruthy();
    fireEvent.change(within(janela).getByLabelText(/^Justificativa/), { target: { value: "O reajuste sai no mês que vem" } });
    fireEvent.click(ato);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/medicoes/41/envio-sem-a-outra");
    expect(corpoEnviado()).toEqual({ justificativa: "O reajuste sai no mês que vem" });
  });
});

describe("JanelaLiberarEnvio", () => {
  it("mostra o horário da reserva e só libera com o motivo e a conferência dos Enviados", async () => {
    api.mockResolvedValue({});
    const agir = agirQueGrava();
    const reserva = { mensagem: "", codigo: "ENVIO_RESERVADO", reservado_em: "2026-12-02T10:05:00-04:00", reservado_por_nome: null,
      liberavel_a_partir_de: "2026-12-02T10:20:00-04:00" };
    render(<JanelaLiberarEnvio titulo="7ª medição e reajuste" obra={OBRA} salvando={false} agir={agir} aoFechar={() => {}} erro=""
      envios={[{ tabela: "protocolos", id: 77, reserva }]} />);
    const janela = screen.getByRole("dialog", { name: "Liberar o envio retido" });
    expect(janela.textContent).toContain("Iniciado às 10:05; pode ser liberado a partir das 10:20.");
    fireEvent.change(within(janela).getByLabelText(/^Motivo da liberação/), { target: { value: "O Outlook travou no envio" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Liberar envio" }));
    expect(await within(janela).findByText(/marque a declaração/)).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();
    fireEvent.click(within(janela).getByRole("checkbox", { name: /Conferi a caixa de Enviados/ }));
    fireEvent.click(within(janela).getByRole("button", { name: "Liberar envio" }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(api.mock.calls[0][0]).toBe("/api/envios/liberar");
    expect(corpoEnviado()).toEqual({ tabela: "protocolos", id: 77, justificativa: "O Outlook travou no envio", conferi_enviados: true });
  });
});

describe("JanelaAncoras", () => {
  const pdf = (nome: string) => new File(["%PDF"], nome, { type: "application/pdf" });

  it("lê cada PDF, diz páginas e âncoras e baixa o pacote com as marcações na numeração juntada", async () => {
    apiForm.mockImplementation(async (_url: string, f: FormData) => {
      const nome = (f.getAll("arquivos")[0] as File).name;
      return nome === "a.pdf"
        ? { paginas: [{ pagina: 1, motivo: "nome", papeis: ["fiscal"] }, { pagina: 2, motivo: null, papeis: [] }] }
        : { paginas: [{ pagina: 1, motivo: null, papeis: [] }] };
    });
    baixarArquivoForm.mockResolvedValue(undefined);
    render(<JanelaAncoras aoFechar={() => {}} />);
    const janela = screen.getByRole("dialog", { name: "Preparar PDF para assinatura" });
    expect(janela.className).toContain("k-janela--tela-cheia");
    expect(within(janela).getByText(/Nada é salvo no sistema/)).toBeTruthy();

    fireEvent.click(within(janela).getByRole("checkbox", { name: "Fiscal do órgão" }));
    fireEvent.change(within(janela).getByLabelText("Nome como está impresso"), { target: { value: "Fulano de Tal" } });
    const entrada = janela.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(entrada, { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });

    expect(await within(janela).findByText("2 páginas · 1 âncora encontrada", {}, { timeout: 2000 })).toBeTruthy();
    expect(await within(janela).findByText("1 página · 0 âncoras encontradas")).toBeTruthy();
    const pedido = apiForm.mock.calls.at(-1)![1] as FormData;
    expect(JSON.parse(pedido.get("papeis") as string)).toEqual({ fiscal: "Fulano de Tal" });

    // a pagina 1 do segundo PDF e' a 3 do pacote
    const ver = within(janela).getAllByRole("button", { name: "Ver as páginas com âncora" });
    fireEvent.click(ver[1]);
    fireEvent.click(within(janela).getByRole("checkbox", { name: "Pôr âncoras no rodapé da página 1" }));
    fireEvent.click(within(janela).getByRole("checkbox", { name: /Mostrar âncoras/ }));
    fireEvent.click(within(janela).getByRole("button", { name: "Baixar PDF com âncoras" }));
    await waitFor(() => expect(baixarArquivoForm).toHaveBeenCalled());
    const f = baixarArquivoForm.mock.calls[0][1] as FormData;
    expect(f.getAll("arquivos").map(a => (a as File).name)).toEqual(["a.pdf", "b.pdf"]);
    expect(JSON.parse(f.get("marcar") as string)).toEqual([3]);
    expect(f.get("mostrar")).toBe("true");
  });

  it("os avisos olham o pacote juntado: o nome impresso num PDF e ancorado no outro não é aviso (#1024)", async () => {
    apiForm.mockImplementation(async (_url: string, f: FormData) => {
      const nome = (f.getAll("arquivos")[0] as File).name;
      return nome === "a.pdf"
        ? { paginas: [{ pagina: 1, motivo: "nome", papeis: ["executora2"], sobras: ["Gina Rocha"], impressos: ["executora2"] }] }
        : { paginas: [{ pagina: 1, motivo: "nome", papeis: ["executora2"], sobras: [], impressos: ["executora2"] }] };
    });
    render(<JanelaAncoras aoFechar={() => {}} />);
    const janela = screen.getByRole("dialog", { name: "Preparar PDF para assinatura" });
    fireEvent.click(within(janela).getByRole("checkbox", { name: "Segundo responsável da executora" }));
    fireEvent.change(within(janela).getByLabelText("Nome como está impresso"), { target: { value: "Fabio Anjos" } });
    fireEvent.change(janela.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });
    expect(await within(janela).findByText("Gina Rocha está na linha de assinatura (1 página) e fica sem âncora: informe o nome no papel de quem assina.",
      {}, { timeout: 2000 })).toBeTruthy();
    expect(within(janela).queryByText(/Segundo responsável da executora:/)).toBeNull();
  });

  it("o PDF que não se lê fica com o erro na linha dele", async () => {
    apiForm.mockRejectedValue(new Error("O PDF está corrompido."));
    render(<JanelaAncoras aoFechar={() => {}} />);
    const entrada = document.querySelector<HTMLInputElement>('dialog input[type="file"]')!;
    fireEvent.change(entrada, { target: { files: [pdf("ruim.pdf")] } });
    expect(await screen.findByText("O PDF está corrompido.", {}, { timeout: 2000 })).toBeTruthy();
  });

  describe("a fila de leitura", () => {
    // cada pedido fica em aberto ate' o teste responder, como no servidor que demora
    type Pedido = { arquivo: string; papeis: Record<string, string>; ok: (r: unknown) => void; erro: (e: unknown) => void };
    let pedidos: Pedido[] = [];
    let noAr = 0;
    let juntos = 0;
    beforeEach(() => {
      vi.useFakeTimers();
      pedidos = []; noAr = 0; juntos = 0;
      apiForm.mockImplementation((_url: string, f: FormData) => new Promise((ok, erro) => {
        juntos = Math.max(juntos, ++noAr);
        pedidos.push({ arquivo: (f.get("arquivos") as File).name, papeis: JSON.parse(f.get("papeis") as string), ok, erro });
      }).finally(() => { noAr -= 1; }));
    });
    afterEach(() => { vi.useRealTimers(); });

    const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const responder = (n: number) => act(async () => { pedidos[n].ok({ paginas: [{ pagina: 1, motivo: null, papeis: [] }] }); await vi.advanceTimersByTimeAsync(0); });
    const recusar = (n: number, e: unknown) => act(async () => { pedidos[n].erro(e); await vi.advanceTimersByTimeAsync(0); });
    const feitos = () => pedidos.map(p => p.arquivo);
    const linhas = () => screen.getAllByRole("listitem").map(l => /Lendo…/.test(l.textContent!) ? "lendo" : /1 página/.test(l.textContent!) ? "lido" : "erro");
    const soltar = (...nomes: string[]) =>
      fireEvent.change(document.querySelector<HTMLInputElement>('dialog input[type="file"]')!, { target: { files: nomes.map(pdf) } });
    const OCUPADO = "Há leituras de PDF demais em andamento — tente de novo em alguns segundos.";
    const naFila = () => new ApiErro(422, OCUPADO, { codigo: "LEITURA_OCUPADA", mensagem: OCUPADO });

    it("lê um PDF por vez, na ordem da lista: os oito juntos se recusavam uns aos outros", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf", "c.pdf");
      await passar(400);
      expect(feitos()).toEqual(["a.pdf"]);
      await passar(30_000);
      expect(feitos()).toEqual(["a.pdf"]);
      await responder(0);
      expect(feitos()).toEqual(["a.pdf", "b.pdf"]);
      expect(linhas()).toEqual(["lido", "lendo", "lendo"]);
      await responder(1);
      await responder(2);
      await passar(30_000);
      expect(linhas()).toEqual(["lido", "lido", "lido"]);
      expect([feitos(), juntos]).toEqual([["a.pdf", "b.pdf", "c.pdf"], 1]);
    });

    it("recomeça 1,5 s depois da última letra do nome, sem passar na frente do PDF em curso", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf");
      await passar(400);
      fireEvent.click(screen.getByRole("checkbox", { name: "Fiscal do órgão" }));
      const nome = screen.getByLabelText("Nome como está impresso");
      for (const texto of ["A", "An", "Ana", "Ana Souza"]) { fireEvent.change(nome, { target: { value: texto } }); await passar(1400); }
      await responder(0);                                 // a leitura sem nome terminou: o resto dela nao segue
      expect(feitos()).toEqual(["a.pdf"]);
      expect(linhas()).toEqual(["lendo", "lendo"]);
      await passar(100);
      expect(pedidos.map(p => [p.arquivo, p.papeis])).toEqual([["a.pdf", {}], ["a.pdf", { fiscal: "Ana Souza" }]]);
      fireEvent.change(nome, { target: { value: "Ana Souza Lima" } });
      await passar(5000);
      expect(pedidos).toHaveLength(2);                    // espera o que esta' no servidor, em vez de disputar a vaga com ele
      await responder(1);
      await responder(2);
      await responder(3);
      expect(pedidos.slice(2).map(p => [p.arquivo, p.papeis.fiscal])).toEqual([["a.pdf", "Ana Souza Lima"], ["b.pdf", "Ana Souza Lima"]]);
      expect([linhas(), juntos]).toEqual([["lido", "lido"], 1]);
    });

    it("desfazer o nome com a leitura no servidor volta ao que já estava lido, com o aviso", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf");
      fireEvent.click(screen.getByRole("checkbox", { name: "Fiscal do órgão" }));
      const nome = screen.getByLabelText("Nome como está impresso");
      fireEvent.change(nome, { target: { value: "Ana Souza" } });
      await passar(1500);
      await responder(0);
      await responder(1);
      const doNomeCerto = () => [linhas(), screen.queryAllByRole("button", { name: "Ver as páginas com âncora" }).length,
        screen.queryAllByText(/^Fiscal do órgão: o nome informado não aparece impresso no pacote/).length];
      expect(doNomeCerto()).toEqual([["lido", "lido"], 2, 1]);
      fireEvent.change(nome, { target: { value: "Ana Souzaa" } });
      await passar(1500);
      expect(pedidos.map(p => p.papeis.fiscal)).toEqual(["Ana Souza", "Ana Souza", "Ana Souzaa"]);
      fireEvent.change(nome, { target: { value: "Ana Souza" } });
      expect(doNomeCerto()).toEqual([["lido", "lido"], 2, 1]);
      await responder(2);                                 // a resposta do nome desfeito chega depois
      await passar(30_000);
      expect([doNomeCerto(), pedidos.length]).toEqual([[["lido", "lido"], 2, 1], 3]);
    });

    it("o PDF que entra no meio não faz ler de novo os que já estão na conta", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf");
      await passar(400);
      soltar("b.pdf");
      await passar(400);
      expect(feitos()).toEqual(["a.pdf"]);
      await responder(0);
      await responder(1);
      await passar(5000);
      expect([feitos(), linhas()]).toEqual([["a.pdf", "b.pdf"], ["lido", "lido"]]);
    });

    it("a recusa de fila não fica na tela: tenta de novo sozinha, pelo código e não pela frase", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf");
      await passar(400);
      await recusar(0, naFila());
      expect(linhas()).toEqual(["lendo", "lendo"]);
      await passar(1499);
      expect(feitos()).toEqual(["a.pdf"]);
      await passar(1);
      expect(feitos()).toEqual(["a.pdf", "a.pdf"]);
      await responder(1);
      expect(linhas()).toEqual(["lido", "lendo"]);
      await recusar(2, new ApiErro(422, OCUPADO, OCUPADO));      // a mesma frase sem o codigo e' uma recusa como as outras
      await passar(30_000);
      expect([feitos(), linhas()]).toEqual([["a.pdf", "a.pdf", "b.pdf"], ["lido", "erro"]]);
      expect(screen.getByText(OCUPADO)).toBeTruthy();
    });

    it("o servidor que não desocupa em doze tentativas aparece na linha do PDF, e o seguinte é lido", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf");
      await passar(400);
      for (let n = 0; n < 12; n++) { expect(linhas()[0]).toBe("lendo"); await recusar(n, naFila()); await passar(1500); }
      expect(linhas()).toEqual(["erro", "lendo"]);
      expect(feitos()).toEqual([...Array(12).fill("a.pdf"), "b.pdf"]);
    });

    it("o PDF que não se lê não deixa os seguintes em Lendo… para sempre", async () => {
      render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("ruim.pdf", "b.pdf");
      await passar(400);
      await recusar(0, new ApiErro(422, "O PDF está corrompido.", "O PDF está corrompido."));
      expect(linhas()).toEqual(["erro", "lendo"]);
      await responder(1);
      expect(linhas()).toEqual(["erro", "lido"]);
      expect(screen.queryByRole("button", { name: "Ver as páginas com âncora" })).toBeNull();     // sem a conta do pacote não há o que marcar
    });

    it("fechar a janela encerra a fila", async () => {
      const { unmount } = render(<JanelaAncoras aoFechar={() => {}} />);
      soltar("a.pdf", "b.pdf");
      await passar(400);
      unmount();
      await responder(0);
      await passar(30_000);
      expect(feitos()).toEqual(["a.pdf"]);
    });
  });
});

describe("JanelaReajusteAtrasado", () => {
  it("#1073: sugere o valor da data-base do cadastro, deixa escolher entre duas e grava sem planilha", async () => {
    api.mockResolvedValue({ data_base_mes: null, bases: [
      { data_base_mes: "2025-03", valor_centavos: 647244, origem_texto: "apostilado no termo 2", aviso: null },
      { data_base_mes: "2026-03", valor_centavos: null, origem_texto: null, aviso: null }] });
    apiForm.mockResolvedValue({ medicao_id: 21, estado: "prevista" });
    const agir = agirQueGrava();
    const aoFechar = vi.fn();
    const m = { ...base, numero: 12, estado: "protocolada" };
    render(<JanelaReajusteAtrasado {...props(agir, { aoFechar, m })} contratoId={4} />);
    const janela = screen.getByRole("dialog", { name: "Registrar reajuste" });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/contratos/4/reajuste/sugestao?competencia=2026-10&numero=12&tipo=execucao"));
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar reajuste" }));
    expect(await within(janela).findByText("Informe o valor do reajuste.")).toBeTruthy();
    fireEvent.change(await within(janela).findByLabelText(/Data-base/), { target: { value: "2025-03" } });
    expect((within(janela).getByLabelText(/Valor do reajuste/) as HTMLInputElement).value).toBe("6.472,44");
    expect(within(janela).getByText("Sugerido: apostilado no termo 2")).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar reajuste" }));
    await waitFor(() => expect(aoFechar).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/9/reajuste-atrasado");
    expect([fd.get("valor"), fd.get("data_base_mes"), fd.get("planilha")]).toEqual(["6.472,44", "2025-03", null]);
  });
});

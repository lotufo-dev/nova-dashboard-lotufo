import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormAssinatura, FormMotivo, FormProtocoloManual, FormRecebimento, FormValor, valorEditavel } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", () => ({ api, apiForm }));

const base: Medicao = {
  id: 631, numero: 7, tipo: "execucao", competencia: "2026-09", estado: "nota_emitida",
  valor_protocolado_centavos: 900000000, valor_protocolado_origem: "espelho",
  valor_atestado_centavos: null, valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null,
  recebida_em: null, congelada: 0, protocolos: [],
};

describe("valorEditavel", () => {
  it("valor que veio do espelho não se edita à mão (testes de quebra 10/10, A-16)", () => {
    expect(valorEditavel(base, "protocolado", true)).toBe(false);
    expect(valorEditavel(base, "atestado", true)).toBe(true);
  });

  it("com boletim do órgão registrado, o atestado não se edita à mão (#284)", () => {
    expect(valorEditavel({ ...base, boletins: [{ id: 1, tem_arquivo: true }] }, "atestado", true)).toBe(false);
    expect(valorEditavel({ ...base, boletins: [{ id: 1, tem_arquivo: false }] }, "atestado", true)).toBe(true);   // carga
  });

  it("valor aceito ou manual segue editável depois da nota", () => {
    expect(valorEditavel({ ...base, valor_protocolado_origem: "aceito" }, "protocolado", true)).toBe(true);
    expect(valorEditavel({ ...base, valor_protocolado_origem: null, valor_protocolado_centavos: null }, "protocolado", true)).toBe(true);
  });

  it("da planilha/carta ao boletim o pedido só muda por revisão; o atestado segue editável (#281)", () => {
    for (const estado of ["planilha_gerada", "planilha_enviada", "boletim_recebido"]) {
      const m = { ...base, estado, valor_protocolado_origem: "manual" };
      expect(valorEditavel(m, "protocolado", true)).toBe(false);
      expect(valorEditavel(m, "atestado", true)).toBe(true);
    }
  });
});

// issue #190: o valor se digita como em caixa registradora e vai ao servidor no mesmo formato de antes
// gate Sol S6 (10/10/2026): o servidor exige 10 caracteres para protocolar com pendencia; a tela acompanha
describe("FormProtocoloManual", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  const PENDENTE = { entidade: "Lotufo", pronto: false,
    itens: [{ entidade_id: 1, entidade: "Lotufo", tipo: "CND Federal", situacao: "pendente" }] };

  // issue #11: o botão não fica apagado; o clique diz o que falta, junto do campo
  it("clicar sem a data mostra o erro no campo da data e não grava", async () => {
    api.mockResolvedValueOnce({ entidade: "Lotufo", pronto: true, itens: [] });
    const agir = vi.fn(async () => true);
    render(<FormProtocoloManual contratoId={1} m={base} salvando={false} agir={agir} aoFechar={() => {}} />);
    await screen.findByText("Documentos em dia");
    expect(screen.queryByText(/congela o valor protocolado/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Anexar em Documentos" })).toBeNull();
    const botao = screen.getByRole("button", { name: "Registrar protocolo" }) as HTMLButtonElement;
    expect(botao.disabled).toBe(false);
    fireEvent.click(botao);
    const data = screen.getByLabelText("Data do protocolo");
    expect(data.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(data.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Informe a data do protocolo.");
    for (const [dia, frase] of [["0026-10-13", "Confira o ano: digite os quatro números."], ["2999-10-13", "A data do protocolo não pode ser futura."]]) {
      fireEvent.change(data, { target: { value: dia } });
      expect(screen.getByText(frase)).toBeTruthy();
      fireEvent.click(botao);
    }
    expect(agir).not.toHaveBeenCalled();
    fireEvent.change(data, { target: { value: "2026-10-13" } });
    expect(screen.queryByText("Informe a data do protocolo.")).toBeNull();
    fireEvent.click(botao);
    expect(agir).toHaveBeenCalledTimes(1);
  });

  it("com certidão pendente, o clique pede para assumir e justificar com 10 caracteres", async () => {
    api.mockResolvedValueOnce(PENDENTE);
    const agir = vi.fn(async () => true);
    render(<FormProtocoloManual contratoId={1} m={base} salvando={false} agir={agir} aoFechar={() => {}} />);
    const apesar = await screen.findByLabelText(/Protocolar apesar das pendências/);
    // a pendencia e' acionavel: o aviso leva aos Documentos
    expect(screen.getByRole("link", { name: "Anexar em Documentos" }).getAttribute("href")).toBe("/documentos");
    fireEvent.change(screen.getByLabelText("Data do protocolo"), { target: { value: "2026-10-13" } });
    const botao = screen.getByRole("button", { name: "Registrar protocolo" }) as HTMLButtonElement;
    expect(botao.disabled).toBe(false);
    fireEvent.click(botao);
    expect(document.getElementById(apesar.getAttribute("aria-describedby") ?? "")?.textContent)
      .toContain("Marque “Protocolar apesar das pendências” e justifique");
    fireEvent.click(apesar);
    expect(screen.queryByText(/Marque “Protocolar apesar/)).toBeNull();
    const just = screen.getByLabelText("Justificativa");
    fireEvent.change(just, { target: { value: "  curta   " } });
    fireEvent.click(botao);
    expect(just.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(just.getAttribute("aria-describedby") ?? "")?.textContent).toContain("pelo menos 10 caracteres");
    expect(agir).not.toHaveBeenCalled();
    fireEvent.change(just, { target: { value: "órgão aceita a CND em 5 dias" } });
    fireEvent.click(botao);
    expect(agir).toHaveBeenCalledTimes(1);
  });

  // issue #562 (revisor, rodada 1 da PR #581): a nota que espera o "Validar" (#996) trava como a certidao pendente; a
  // lista e' a do servidor (segunda revisao da #996): a nota da resposta no grupo 1, sem divergencia, tambem conta
  it("com nota esperando o Validar e certidões em dia, avisa a NF e pede para assumir e justificar", async () => {
    api.mockResolvedValue({ entidade: "Lotufo", pronto: true, itens: [] });
    const agir = vi.fn(async () => true);
    const nota = { nota_id: 9, coligada: 1, numero: "2275", serie: null, emissao: null, valor_centavos: 20000000, recebido_centavos: 0,
      recebido_em: null, origem: "pdf", regra: null, situacao: "ativa", conferencia: [] };
    render(<FormProtocoloManual contratoId={1} m={{ ...base, notas: [nota],
      notas_a_validar_mensagens: ["27ª Medição: a NF 2275 espera o Validar no passo Notas"] }}
      salvando={false} agir={agir} aoFechar={() => {}} />);
    expect(await screen.findByText("27ª Medição: a NF 2275 espera o Validar no passo Notas")).toBeTruthy();
    const apesar = screen.getByLabelText(/Protocolar apesar das pendências/);
    fireEvent.change(screen.getByLabelText("Data do protocolo"), { target: { value: "2026-10-13" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar protocolo" }));
    expect(agir).not.toHaveBeenCalled();
    fireEvent.click(apesar);
    // #722: a justificativa obrigatoria fica na caixa propria (CaixaJustificativa)
    expect(screen.getByLabelText("Justificativa").closest(".justificativa")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "NF substituta a caminho" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar protocolo" }));
    expect(agir).toHaveBeenCalledTimes(1);
  });

  it("a nota divergente que o servidor não lista (validada) não pede nada", async () => {
    api.mockResolvedValue({ entidade: "Lotufo", pronto: true, itens: [] });
    const nota = { nota_id: 9, coligada: 1, numero: "2275", serie: null, emissao: null, valor_centavos: 20000000, recebido_centavos: 0,
      recebido_em: null, origem: "pdf", regra: null, situacao: "ativa", validada_em: "2026-09-15 10:00:00",
      conferencia: [{ campo: "iss", espelho: 100, nota: 300, grau: "divergente" }] };
    render(<FormProtocoloManual contratoId={1} m={{ ...base, notas: [nota], notas_a_validar_mensagens: [] }}
      salvando={false} agir={vi.fn(async () => true)} aoFechar={() => {}} />);
    expect(await screen.findByText("Documentos em dia")).toBeTruthy();
    expect(screen.queryByLabelText(/Protocolar apesar das pendências/)).toBeNull();
  });
});

// issue #190: o valor se digita como em caixa registradora e vai ao servidor no mesmo formato de antes
describe("FormValor (CampoValor)", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("digitar 5000000 manda \"50.000,00\" ao servidor", async () => {
    api.mockResolvedValue({});
    const agir = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); return true; });
    const m = { ...base, valor_protocolado_origem: null, valor_protocolado_centavos: null };
    render(<FormValor m={m} campo="protocolado" salvando={false} agir={agir} aoFechar={() => {}} />);
    const valor = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(valor.value).toBe("");
    for (const c of "5000000") fireEvent.input(valor, { target: { value: valor.value + c }, inputType: "insertText", data: c });
    expect(valor.value).toBe("50.000,00");
    fireEvent.click(screen.getByRole("button", { name: "Salvar valor" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/631/valor",
      { method: "PUT", body: JSON.stringify({ campo: "protocolado", valor: "50.000,00" }) }));
  });

  // gate Sol S2: com o painel aberto, trocar de campo nao pode levar o valor do outro
  it("trocar de protocolado para atestado com o formulário aberto mostra o valor do atestado", async () => {
    api.mockResolvedValue({});
    const agir = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); return true; });
    const m = { ...base, valor_protocolado_origem: null, valor_atestado_centavos: 12345 };
    const { rerender } = render(<FormValor m={m} campo="protocolado" salvando={false} agir={agir} aoFechar={() => {}} />);
    expect((screen.getByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("9.000.000,00");
    rerender(<FormValor m={m} campo="atestado" salvando={false} agir={agir} aoFechar={() => {}} />);
    expect((screen.getByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("123,45");
    fireEvent.click(screen.getByRole("button", { name: "Salvar valor" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/631/valor",
      { method: "PUT", body: JSON.stringify({ campo: "atestado", valor: "123,45" }) }));
  });

  it("o valor gravado abre formatado e apagar tira o último dígito", () => {
    render(<FormValor m={base} campo="protocolado" salvando={false} agir={vi.fn()} aoFechar={() => {}} />);
    const valor = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(valor.value).toBe("9.000.000,00");
    fireEvent.input(valor, { target: { value: valor.value.slice(0, -1) }, inputType: "deleteContentBackward" });
    expect(valor.value).toBe("900.000,00");
  });

  // rodada 2 da PR #193 (C3): o aviso de colar invalido segura o envio; nada de gravar o valor antigo calado
  it("colar em formato inválido e clicar em Salvar valor não chama o servidor", () => {
    const agir = vi.fn(async () => true);
    render(<FormValor m={{ ...base, valor_atestado_centavos: 890000000 }} campo="atestado" salvando={false} agir={agir} aoFechar={() => {}} />);
    const valor = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(valor.value).toBe("8.900.000,00");   // valor ja' gravado: o required nao segura
    fireEvent.paste(valor, { clipboardData: { getData: () => "8900000.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar valor" }));
    expect(agir).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("formato inválido");
  });
});

// issue #53: o recebimento a mao exige o motivo (o servidor recusa com menos de 10 caracteres)
describe("FormRecebimento", () => {
  afterEach(() => { cleanup(); api.mockReset(); });
  const protocolada: Medicao = { ...base, estado: "protocolada", congelada: 1 };

  it("sem o motivo mostra o erro no campo e não grava", () => {
    const agir = vi.fn(async () => true);
    render(<FormRecebimento m={protocolada} salvando={false} agir={agir} aoFechar={() => {}} />);
    const motivo = screen.getByLabelText("Motivo");
    fireEvent.change(screen.getByLabelText("Data do recebimento"), { target: { value: "2026-09-30" } });
    fireEvent.change(motivo, { target: { value: "  curto  " } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recebimento" }));
    expect(agir).not.toHaveBeenCalled();
    expect(motivo.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(motivo.getAttribute("aria-describedby") ?? "")?.textContent)
      .toContain("pelo menos 10 caracteres");
    // conta caractere como o servidor: 5 emojis sao 10 unidades UTF-16, mas 5 caracteres
    fireEvent.change(motivo, { target: { value: "😀😀😀😀😀" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recebimento" }));
    expect(agir).not.toHaveBeenCalled();
  });

  it("sem a data mostra o erro no campo e não grava, mesmo com o motivo", () => {
    const agir = vi.fn(async () => true);
    render(<FormRecebimento m={protocolada} salvando={false} agir={agir} aoFechar={() => {}} />);
    const data = screen.getByLabelText("Data do recebimento");
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "a baixa não entrou no RM" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recebimento" }));
    expect(agir).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    expect(data.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(data.getAttribute("aria-describedby") ?? "")?.textContent)
      .toContain("Informe a data em que o dinheiro entrou.");
  });

  it("com o motivo manda o motivo e a data ao servidor", async () => {
    api.mockResolvedValue({ ok: true });
    const agir = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); return true; });
    render(<FormRecebimento m={protocolada} salvando={false} agir={agir} aoFechar={() => {}} />);
    fireEvent.change(screen.getByLabelText("Data do recebimento"), { target: { value: "2026-09-30" } });
    // #722: a justificativa obrigatoria fica na caixa propria (CaixaJustificativa)
    expect(screen.getByLabelText("Motivo").closest(".justificativa")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: " a baixa não entrou no RM " } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recebimento" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/631/estado", {
      method: "POST", body: JSON.stringify({ estado: "recebida", motivo: "a baixa não entrou no RM", data: "2026-09-30" }) }));
  });
});


describe("FormAssinatura (issue #287)", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("manda data e envelope ao servidor", async () => {
    api.mockResolvedValue({});
    const agir = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); return true; });
    render(<FormAssinatura m={base} salvando={false} agir={agir} aoFechar={() => {}} />);
    fireEvent.change(screen.getByLabelText("Data da assinatura"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText(/Nome do envelope/), { target: { value: "  Boletim 7  " } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar assinatura" }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const [url, opcoes] = api.mock.calls[0];
    expect(url).toBe("/api/medicoes/631/assinatura");
    expect(JSON.parse(opcoes.body)).toEqual({ data: "2026-10-01", envelope: "Boletim 7" });
  });

  it("com o PDF assinado vai pela rota do PDF, e o envelope em branco fica para o servidor ler (issue #627)", async () => {
    apiForm.mockResolvedValue({});
    const agir = vi.fn(async (fn: () => Promise<unknown>) => { await fn(); return true; });
    render(<FormAssinatura m={base} salvando={false} agir={agir} aoFechar={() => {}} />);
    fireEvent.change(screen.getByLabelText("Data da assinatura"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText("PDF assinado (opcional)"),
      { target: { files: [new File(["%PDF-1.4"], "assinado.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar assinatura" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/631/assinatura-com-pdf");
    expect(fd.get("data")).toBe("2026-10-01");
    expect(fd.get("envelope")).toBeNull();
    expect(fd.get("arquivo")).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
    apiForm.mockReset();
  });

  it("recusa data futura e vazia sem chamar o servidor", () => {
    const agir = vi.fn(async () => true);
    render(<FormAssinatura m={base} salvando={false} agir={agir} aoFechar={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Registrar assinatura" }));
    expect(screen.getByText("Informe a data da assinatura.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Data da assinatura"), { target: { value: "2999-01-01" } });
    expect(screen.getByText("A data da assinatura não pode ser futura.")).toBeTruthy();
    expect(agir).not.toHaveBeenCalled();
  });

  it("mostra a mensagem de erro (422) da API", () => {
    render(<FormAssinatura m={base} salvando={false} agir={vi.fn(async () => false)} aoFechar={() => {}}
      erro="A data da assinatura não pode ser futura" />);
    expect(screen.getByRole("alert").textContent).toContain("A data da assinatura não pode ser futura");
  });
});

// issue #11: o botão do motivo só fica apagado enquanto grava; o clique vazio diz o que falta no campo
describe("FormMotivo", () => {
  afterEach(() => { cleanup(); });

  it("clicar sem o motivo mostra o erro no campo e não confirma; com o motivo, confirma o texto aparado", () => {
    const aoConfirmar = vi.fn();
    render(<FormMotivo id="campo-motivo-teste" titulo="Descartar este protocolo" rotulo="Motivo (obrigatório)"
      acao="Descartar" acaoOcupada="Descartando…" ocupado={false} aoConfirmar={aoConfirmar} aoFechar={() => {}} />);
    const botao = screen.getByRole("button", { name: "Descartar" }) as HTMLButtonElement;
    expect(botao.disabled).toBe(false);
    const campo = screen.getByLabelText("Motivo (obrigatório)");
    fireEvent.change(campo, { target: { value: "   " } });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(botao);
    expect(aoConfirmar).not.toHaveBeenCalled();
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(campo.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Escreva o motivo.");
    expect(document.activeElement).toBe(campo);
    fireEvent.change(campo, { target: { value: "  ofício em duplicidade " } });
    expect(screen.queryByText("Escreva o motivo.")).toBeNull();
    expect(campo.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(botao);
    expect(aoConfirmar).toHaveBeenCalledWith("ofício em duplicidade");
  });

  it("enquanto grava, o botão fica apagado", () => {
    render(<FormMotivo id="campo-motivo-teste" titulo="t" rotulo="Motivo (obrigatório)"
      acao="Descartar" acaoOcupada="Descartando…" ocupado aoConfirmar={vi.fn()} aoFechar={() => {}} />);
    expect((screen.getByRole("button", { name: "Descartando…" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

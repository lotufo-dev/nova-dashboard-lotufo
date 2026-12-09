import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { centavosDoTexto, dataDoEnvio, fatoDaVersao, NovaPlanilhaCarta, revisaoPendente, rotuloVersao, type DetalhePlanilha } from "./PlanilhaCarta";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const SUGESTAO = { tipo: "execucao", numero: 4, numero_orgao: null, competencia: "2026-08", periodo_inicio: "2026-08-01",
  periodo_fim: "2026-08-31", vigente_centavos: 100_000_00, acumulado_anterior_centavos: 30_000_01, saldo_centavos: 69_999_99 };
const SOBREPOE = "O período se sobrepõe ao da 3ª medição, que vai até 05/08/2026";

const pdf = (nome: string) => new File(["%PDF-1.4"], nome, { type: "application/pdf" });

function anexar(rotulo: string, f: File) {
  fireEvent.change(screen.getByLabelText(rotulo), { target: { files: [f] } });
}

describe("Nova planilha/carta", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  // a conferencia devolve o acumulado DO nº consultado: 10.000,00 por medicao anterior, contrato de 100.000,00
  function responder(avisos: (inicio: string) => string[] = () => []) {
    api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/contratos/9/planilhas/sugestao")) return SUGESTAO;
      if (url.startsWith("/api/contratos/9/planilhas/avisos")) {
        const q = new URLSearchParams(url.split("?")[1]);
        const acumulado = (Number(q.get("numero")) - 1) * 10_000_00;
        return { avisos: avisos(q.get("periodo_inicio") ?? ""), acumulado_anterior_centavos: acumulado,
          saldo_centavos: 100_000_00 - acumulado };
      }
      return {};
    });
  }

  it("sugere nº e período, mostra o acumulado anterior e o saldo, e o saldo depois do pedido", async () => {
    api.mockImplementation(async (url: string) => (url.includes("/sugestao") ? SUGESTAO : new Promise(() => {})));
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Nº da medição")) as HTMLInputElement).value).toBe("4");
    expect((screen.getByLabelText("Período: de") as HTMLInputElement).value).toBe("2026-08-01");
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe("2026-08-31");
    const saldo = screen.getByText("Acumulado anterior").closest("dl")!;
    expect(saldo.textContent).toContain("R$ 30.000,01");
    expect(saldo.textContent).toContain("R$ 69.999,99");
    expect(within(saldo).queryByText("Saldo depois do pedido")).toBeNull();
    // centavo impar: 69.999,99 - 12.345,67 = 57.654,32, em centavos inteiros
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "12.345,67" } });
    expect(within(saldo).getByText("Saldo depois do pedido").nextElementSibling!.textContent).toBe("R$ 57.654,32");
  });

  it("avisa o período sobreposto enquanto a pessoa digita, e o aviso some quando corrige", async () => {
    responder(inicio => (inicio <= "2026-08-05" ? [SOBREPOE] : []));
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(await screen.findByText(SOBREPOE)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Período: de"), { target: { value: "2026-08-06" } });
    await waitFor(() => expect(screen.queryByText(SOBREPOE)).toBeNull());
    // a leitura e' so' de aviso: nada foi gravado
    expect(apiForm).not.toHaveBeenCalled();
  });

  it("sem o ofício ou a planilha não grava; com os dois, registra e devolve a medição", async () => {
    responder();
    apiForm.mockResolvedValue({ medicao_id: 77, versao: 1, estado: "planilha_gerada", avisos: [] });
    const aoRegistrar = vi.fn();
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={aoRegistrar} />);
    await screen.findByLabelText("Nº da medição");
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "12.345,67" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    expect(await screen.findByText("Anexe a carta de ofício assinada.")).toBeTruthy();
    expect(screen.getByText("Anexe a planilha.")).toBeTruthy();
    expect(apiForm).not.toHaveBeenCalled();
    anexar("Carta de Ofício assinada (PDF)", pdf("oficio.pdf"));
    anexar("Planilha (.xlsx ou PDF)", new File(["PK"], "planilha.xlsx"));
    // #925: o nº no órgão fica sob demanda
    fireEvent.click(screen.getByRole("button", { name: "Outro número no órgão" }));
    fireEvent.change(screen.getByLabelText("Nº no órgão"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    await waitFor(() => expect(aoRegistrar).toHaveBeenCalledWith(expect.objectContaining({ medicao_id: 77 })));
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/contratos/9/planilhas");
    expect([fd.get("numero"), fd.get("tipo"), fd.get("competencia"), fd.get("periodo_inicio"), fd.get("periodo_fim"),
      fd.get("valor"), fd.get("numero_orgao")]).toEqual(["4", "execucao", "2026-08", "2026-08-01", "2026-08-31", "12.345,67", "12"]);
    expect((fd.get("oficio") as File).name).toBe("oficio.pdf");
    expect((fd.get("planilha") as File).name).toBe("planilha.xlsx");
    // sem reajuste digitado, a planilha/carta nao leva o campo
    expect(fd.get("reajuste_valor")).toBeNull();
  });

  // issue #276: o reajuste da competencia vem preenchido com a sugestao e a origem
  const BASE = { data_base_mes: "2024-06", aplica_a: "", ciclo: 2026, valor_centavos: 1_300_01, origem: "apostilamento",
    origem_texto: "apostilado no termo 001/2026" };
  function responderReajuste(reajuste: object) {
    api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/contratos/9/reajuste/sugestao")) return reajuste;
      if (url.startsWith("/api/contratos/9/planilhas/sugestao")) return SUGESTAO;
      return { avisos: [], acumulado_anterior_centavos: 0, saldo_centavos: 0 };
    });
  }

  it("o reajuste vem com o valor apostilado e a origem, e vai junto no registro", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: "2024-06", bases: [BASE] });
    apiForm.mockResolvedValue({ medicao_id: 77, versao: 1, estado: "planilha_gerada", avisos: [] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("1.300,01"));
    expect(screen.getByText("apostilado no termo 001/2026")).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/contratos/9/reajuste/sugestao?competencia=2026-08&numero=4");
    expect(screen.queryByLabelText("Data-base")).toBeNull();      // uma base so': nada a escolher
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "12.345,67" } });
    anexar("Carta de Ofício assinada (PDF)", pdf("oficio.pdf"));
    anexar("Planilha (.xlsx ou PDF)", new File(["PK"], "planilha.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const fd = apiForm.mock.calls[0][1] as FormData;
    expect([fd.get("reajuste_valor"), fd.get("reajuste_data_base")]).toEqual(["1.300,01", "2024-06"]);
  });

  it("issue #589: o apostilado negativo vem com o sinal no Reajuste e vai assim no registro", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: "2024-06",
      bases: [{ ...BASE, valor_centavos: -10_01, origem_texto: "apostilado no termo 002/2026" }] });
    apiForm.mockResolvedValue({ medicao_id: 77, versao: 1, estado: "planilha_gerada", avisos: [] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("-10,01"));
    expect(screen.getByText("apostilado no termo 002/2026")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "12.345,67" } });
    anexar("Carta de Ofício assinada (PDF)", pdf("oficio.pdf"));
    anexar("Planilha (.xlsx ou PDF)", new File(["PK"], "planilha.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const fd = apiForm.mock.calls[0][1] as FormData;
    expect([fd.get("valor"), fd.get("reajuste_valor")]).toEqual(["12.345,67", "-10,01"]);
  });

  it("sem previsão o reajuste fica vazio; contrato sem data-base não mostra o campo", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: "2024-06", bases: [{ ...BASE, valor_centavos: null, origem: null, origem_texto: null }] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Reajuste")) as HTMLInputElement).value).toBe("");
    expect(screen.queryByText(/apostilado|previsto/)).toBeNull();
    cleanup();
    responderReajuste({ competencia: "2026-08", data_base_mes: null, bases: [] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await screen.findByLabelText("Nº da medição");
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/contratos/9/reajuste/sugestao?competencia=2026-08&numero=4"));
    expect(screen.queryByLabelText("Reajuste")).toBeNull();
  });

  it("duas datas-base: a escolha troca a sugestão pela da base escolhida", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: null, bases: [
      { ...BASE, data_base_mes: "2024-04", aplica_a: "itens SICRO", valor_centavos: 500_03, origem: "pleito", origem_texto: "previsto no pleito" },
      { ...BASE, valor_centavos: null, origem: null, origem_texto: null }] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    const base = await screen.findByLabelText("Data-base") as HTMLSelectElement;
    expect(base.value).toBe("");
    expect([...base.options].map(o => o.textContent)).toEqual(["—", "04/2024 (itens SICRO)", "06/2024"]);
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    fireEvent.change(base, { target: { value: "2024-04" } });
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("500,03");
    expect(screen.getByText("previsto no pleito")).toBeTruthy();
  });

  it("a planilha/carta de projeto não tem o campo de reajuste", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: "2024-06", bases: [BASE] });
    render(<NovaPlanilhaCarta contratoId={9} tipo="projeto" aoRegistrar={() => {}} />);
    await screen.findByLabelText("Nº da medição");
    expect(screen.queryByLabelText("Reajuste")).toBeNull();
  });

  it("o valor digitado para uma competência não vai para outra, nem para a outra data-base (gate Sol)", async () => {
    api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/contratos/9/reajuste/sugestao?competencia=2026-08")) return { competencia: "2026-08", data_base_mes: "2024-06", bases: [BASE] };
      if (url.startsWith("/api/contratos/9/reajuste/sugestao")) return { competencia: "2026-09", data_base_mes: null, bases: [
        { ...BASE, data_base_mes: "2024-04", aplica_a: "itens SICRO", valor_centavos: 500_03, origem: "pleito", origem_texto: "previsto no pleito" },
        { ...BASE, valor_centavos: null, origem: null, origem_texto: null }] };
      if (url.startsWith("/api/contratos/9/planilhas/sugestao")) return SUGESTAO;
      return { avisos: [], acumulado_anterior_centavos: 0, saldo_centavos: 0 };
    });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("1.300,01"));
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "2.222,22" } });
    expect(screen.queryByText("apostilado no termo 001/2026")).toBeNull();
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "092026" } });
    const base = await screen.findByLabelText("Data-base") as HTMLSelectElement;
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
    fireEvent.change(base, { target: { value: "2024-04" } });
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("500,03");
    fireEvent.change(screen.getByLabelText("Reajuste"), { target: { value: "7,00" } });
    fireEvent.change(base, { target: { value: "2024-06" } });
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
  });

  it("o aviso do servidor aparece no lugar da origem: já pedido em outra medição", async () => {
    responderReajuste({ competencia: "2026-08", data_base_mes: "2024-06", bases: [
      { ...BASE, valor_centavos: null, origem: null, origem_texto: null, aviso: "já pedido na medição 6 de reajuste" }] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(await screen.findByText("já pedido na medição 6 de reajuste")).toBeTruthy();
    expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("");
  });

  it("a leitura da sugestão que falha esconde o campo e não manda o valor de outra competência (code-review)", async () => {
    api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/contratos/9/reajuste/sugestao?competencia=2026-08")) return { competencia: "2026-08", data_base_mes: "2024-06", bases: [BASE] };
      if (url.startsWith("/api/contratos/9/reajuste/sugestao")) throw new Error("falhou");
      if (url.startsWith("/api/contratos/9/planilhas/sugestao")) return SUGESTAO;
      return { avisos: [], acumulado_anterior_centavos: 0, saldo_centavos: 0 };
    });
    apiForm.mockResolvedValue({ medicao_id: 77, versao: 1, estado: "planilha_gerada", avisos: [] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("Reajuste") as HTMLInputElement).value).toBe("1.300,01"));
    fireEvent.change(screen.getByLabelText("Competência"), { target: { value: "092026" } });
    await waitFor(() => expect(screen.queryByLabelText("Reajuste")).toBeNull());
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "1,00" } });
    anexar("Carta de Ofício assinada (PDF)", pdf("oficio.pdf"));
    anexar("Planilha (.xlsx ou PDF)", new File(["PK"], "planilha.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const fd = apiForm.mock.calls[0][1] as FormData;
    expect([fd.get("competencia"), fd.get("reajuste_valor")]).toEqual(["2026-09", null]);
  });

  it("a medição prevista entra com o nº e a competência dela, sem o nº do órgão de outro nº", async () => {
    responder();
    api.mockImplementation(async (url: string) => (url.includes("/sugestao") ? { ...SUGESTAO, numero_orgao: 9 } : { avisos: [] }));
    render(<NovaPlanilhaCarta contratoId={9} inicial={{ numero: 6, competencia: "2026-02" }} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Nº da medição")) as HTMLInputElement).value).toBe("6");
    expect((screen.getByLabelText("Período: de") as HTMLInputElement).value).toBe("2026-02-01");
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe("2026-02-28");
    // o 9 e' o do nº sugerido (4): na prevista o campo fica vazio e o servidor mantem o que ela ja' tem
    // sem o nº do órgão de outro nº: o campo nem abre
    expect(screen.queryByLabelText("Nº no órgão")).toBeNull();
  });

  it("só a competência veio da janela Iniciar processo (#151): nº sugerido, período no mês civil dela", async () => {
    api.mockImplementation(async (url: string) => (url.includes("/sugestao") ? { ...SUGESTAO, numero_orgao: 9 } : { avisos: [] }));
    render(<NovaPlanilhaCarta contratoId={9} inicial={{ competencia: "2026-10" }} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Nº da medição")) as HTMLInputElement).value).toBe("4");
    expect((screen.getByLabelText("Período: de") as HTMLInputElement).value).toBe("2026-10-01");
    expect((screen.getByLabelText("até") as HTMLInputElement).value).toBe("2026-10-31");
    // o nº e' o sugerido, entao o nº do orgao sugerido vale
    expect((screen.getByLabelText("Nº no órgão") as HTMLInputElement).value).toBe("9");
  });

  it("issue #567: sem tipo, o servidor escolhe pelo da última medição e o campo Tipo vem com ele", async () => {
    // obra só de projeto (Terminais BRT): a sugestão vem de projeto, 3ª, competência seguinte, acumulado das duas
    const PROJETO = { ...SUGESTAO, tipo: "projeto", numero: 3, competencia: "2026-10", periodo_inicio: "2026-10-01",
      periodo_fim: "2026-10-31", acumulado_anterior_centavos: 35_693_13, saldo_centavos: null };
    api.mockImplementation(async (url: string) => (url.includes("/sugestao")
      ? (url.includes("tipo=execucao") ? SUGESTAO : PROJETO) : new Promise(() => {})));
    apiForm.mockResolvedValue({ medicao_id: 78, versao: 1, estado: "planilha_gerada", avisos: [] });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Nº da medição")) as HTMLInputElement).value).toBe("3");
    expect(api.mock.calls[0]![0]).toBe("/api/contratos/9/planilhas/sugestao");
    const tipo = screen.getByLabelText("Tipo") as HTMLSelectElement;
    expect(tipo.value).toBe("projeto");
    expect(Array.from(tipo.options).map(o => o.textContent)).toEqual(["Execução", "Projeto"]);
    expect((screen.getByLabelText("Período: de") as HTMLInputElement).value).toBe("2026-10-01");
    expect(screen.getByText("Acumulado anterior").closest("dl")!.textContent).toContain("R$\u00a035.693,13");
    // registrar vai com o tipo do campo
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "1,01" } });
    anexar("Carta de Ofício assinada (PDF)", pdf("oficio.pdf"));
    anexar("Planilha (.xlsx ou PDF)", new File(["PK"], "planilha.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Registrar planilha/carta" }));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    expect((apiForm.mock.calls[0] as [string, FormData])[1].get("tipo")).toBe("projeto");
  });

  it("issue #567: trocar o tipo pede a sugestão desse tipo e troca nº, competência e período", async () => {
    const PROJETO = { ...SUGESTAO, tipo: "projeto", numero: 3, competencia: "2026-10", periodo_inicio: "2026-10-01",
      periodo_fim: "2026-10-31" };
    api.mockImplementation(async (url: string) => (url.includes("/sugestao")
      ? (url.includes("tipo=execucao") ? SUGESTAO : PROJETO) : new Promise(() => {})));
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(((await screen.findByLabelText("Nº da medição")) as HTMLInputElement).value).toBe("3");
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    await waitFor(() => expect((screen.getByLabelText("Nº da medição") as HTMLInputElement).value).toBe("4"));
    expect(api.mock.calls.some(c => c[0] === "/api/contratos/9/planilhas/sugestao?tipo=execucao")).toBe(true);
    expect((screen.getByLabelText("Período: de") as HTMLInputElement).value).toBe("2026-08-01");
    expect((screen.getByLabelText("Tipo") as HTMLSelectElement).value).toBe("execucao");
  });

  it("issue #567: logo depois de trocar o tipo, o acumulado do tipo anterior não aparece", async () => {
    const PROJETO = { ...SUGESTAO, tipo: "projeto", numero: 3, acumulado_anterior_centavos: 35_693_13, saldo_centavos: null };
    api.mockImplementation(async (url: string) => (url.includes("tipo=execucao") ? new Promise(() => {})
      : url.includes("/sugestao") ? PROJETO : new Promise(() => {})));
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    const saldo = (await screen.findByText("Acumulado anterior")).closest("dl")!;
    expect(saldo.textContent).toContain("R$\u00a035.693,13");
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    expect(saldo.textContent).not.toContain("35.693,13");
    // nº e competência ainda são os de projeto: não grava até a sugestão de execução chegar
    expect((screen.getByRole("button", { name: "Registrar planilha/carta" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("issue #567: os avisos do tipo anterior somem ao trocar o tipo", async () => {
    const PROJETO = { ...SUGESTAO, tipo: "projeto", numero: 3 };
    api.mockImplementation(async (url: string) => {
      if (url.includes("/sugestao")) return url.includes("tipo=execucao") ? new Promise(() => {}) : PROJETO;
      if (url.includes("tipo=projeto")) return { avisos: [SOBREPOE], acumulado_anterior_centavos: 0, saldo_centavos: null };
      return new Promise(() => {});
    });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    expect(await screen.findByText(SOBREPOE)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    expect(screen.queryByText(SOBREPOE)).toBeNull();
  });

  it("issue #567: falha na sugestão depois de trocar o tipo não apaga o formulário", async () => {
    const PROJETO = { ...SUGESTAO, tipo: "projeto", numero: 3 };
    api.mockImplementation(async (url: string) => {
      if (url.includes("/sugestao")) {
        if (url.includes("tipo=execucao")) throw new Error("Servidor fora do ar");
        return PROJETO;
      }
      return new Promise(() => {});
    });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    await screen.findByLabelText("Nº da medição");
    fireEvent.change(screen.getByLabelText("Valor pedido"), { target: { value: "1,01" } });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "execucao" } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("Valor pedido") as HTMLInputElement).value).toBe("1,01");
  });

  it("issue #567: a medição prevista promovida mantém o tipo dela (campo travado)", async () => {
    api.mockImplementation(async (url: string) => (url.includes("/sugestao") ? { ...SUGESTAO, tipo: "projeto" } : { avisos: [] }));
    render(<NovaPlanilhaCarta contratoId={9} tipo="projeto" tipoFixo inicial={{ numero: 6, competencia: "2026-02" }} aoRegistrar={() => {}} />);
    await screen.findByLabelText("Nº da medição");
    expect(api.mock.calls[0]![0]).toBe("/api/contratos/9/planilhas/sugestao?tipo=projeto");
    const tipo = screen.getByLabelText("Tipo") as HTMLSelectElement;
    expect(tipo.value).toBe("projeto");
    expect(tipo.disabled).toBe(true);
  });

  it("trocar o nº troca o acumulado e o saldo pelos do nº digitado", async () => {
    responder();
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    const saldo = (await screen.findByText("Acumulado anterior")).closest("dl")!;
    await waitFor(() => expect(saldo.textContent).toContain("R$\u00a030.000,00"));
    fireEvent.change(screen.getByLabelText("Nº da medição"), { target: { value: "2" } });
    // antes da leitura do nº novo, nada de numero de outra medicao
    expect(saldo.textContent).not.toContain("R$\u00a030.000,00");
    await waitFor(() => expect(saldo.textContent).toContain("R$\u00a010.000,00"));
    expect(saldo.textContent).toContain("R$\u00a090.000,00");
  });

  it("#995: trocar a compet\u00eancia com o mesmo n\u00ba troca o acumulado pelo da compet\u00eancia nova", async () => {
    // na competencia seguinte, um projeto de 08/2026 passa a contar no acumulado da execucao
    api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/contratos/9/planilhas/sugestao")) return SUGESTAO;
      if (url.startsWith("/api/contratos/9/planilhas/avisos")) {
        const setembro = new URLSearchParams(url.split("?")[1]).get("competencia") === "2026-09";
        return { avisos: [], acumulado_anterior_centavos: setembro ? 35_000_03 : 30_000_01,
          saldo_centavos: setembro ? 64_999_97 : 69_999_99 };
      }
      return {};
    });
    render(<NovaPlanilhaCarta contratoId={9} aoRegistrar={() => {}} />);
    const saldo = (await screen.findByText("Acumulado anterior")).closest("dl")!;
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes("competencia=2026-08"))).toBe(true));
    fireEvent.change(screen.getByLabelText("Compet\u00eancia"), { target: { value: "09/2026" } });
    // antes da leitura da competencia nova, nada do acumulado da sugestao (de 08/2026)
    expect(saldo.textContent).not.toContain("R$\u00a030.000,01");
    await waitFor(() => expect(saldo.textContent).toContain("R$\u00a035.000,03"));
    expect(saldo.textContent).toContain("R$\u00a064.999,97");
  });
});

// O passo Planilha e carta da medicao registrada mora em PassoPlanilha.tsx (com teste proprio); daqui ficam as contas.
const V1 = { id: 31, versao: 1, periodo_inicio: "2026-08-01", periodo_fim: "2026-08-31", valor_pedido_centavos: 12_345_67,
  acumulado_anterior_centavos: 0, motivo: null, criado_em: "2026-09-01 12:00:00", usuario: "Opera\u00e7\u00e3o" };
function detalhe(extra: Partial<DetalhePlanilha> = {}, envio: Partial<DetalhePlanilha["envio_planilha"]> = {}): DetalhePlanilha {
  return { id: 5, contrato_id: 9, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "planilha_gerada", planilha_enviada_em: null, planilha_envio_origem: null,
    planilhas: [V1], planilha_siga: null, ...extra,
    envio_planilha: { disponivel: true, motivo: null, envios: [], reserva: null, pecas: [], pecas_do_orgao: [], ...envio } };
}

describe("Ajudantes da planilha/carta", () => {
  it("centavos inteiros, r\u00f3tulo da vers\u00e3o e dia do envio", () => {
    expect(centavosDoTexto("12.345,67")).toBe(1234567);
    expect(centavosDoTexto("")).toBeNull();
    expect([rotuloVersao(1), rotuloVersao(2), rotuloVersao(11)]).toEqual(["Versão 1", "Versão 2", "Versão 11"]);
    // gate Sol (PR #382): o envio pelo sistema as 21h30 em Cuiaba (01h30 UTC do dia seguinte) e' do dia 03
    const base = { planilha_id: 1, versao: 1, numero_oficio: null, usuario: null };
    expect(dataDoEnvio({ ...base, enviado_em: "2026-09-04 01:30:00", origem: "sistema" })).toBe("03/09/2026");
    expect(dataDoEnvio({ ...base, enviado_em: "2026-09-02", origem: "externo" })).toBe("02/09/2026");
  });

  it("revis\u00e3o registrada e n\u00e3o enviada \u00e9 pendente; enviada (por fora serve), deixa de ser", () => {
    const env = (versao: number, origem: "sistema" | "externo") =>
      ({ planilha_id: 30 + versao, versao, numero_oficio: null, enviado_em: "2026-09-02", usuario: null, origem });
    const rev = { estado: "planilha_enviada", planilha_enviada_em: "2026-09-02", planilhas: [V1, { ...V1, id: 32, versao: 2, motivo: "Rev01" }] };
    expect(revisaoPendente(detalhe(rev, { envios: [env(1, "sistema")] }))).toBe(true);
    // sem envio listado (historico), a 1a conta como enviada
    expect(revisaoPendente(detalhe(rev, { envios: [] }))).toBe(true);
    expect(revisaoPendente(detalhe(rev, { envios: [env(1, "sistema"), env(2, "externo")] }))).toBe(false);
    expect(revisaoPendente(detalhe({ estado: "planilha_enviada", planilha_enviada_em: "2026-09-02" }, { envios: [] }))).toBe(false);
    // #954: a versao recebida na resposta do orgao ja' esta' com ele; a registrada depois dela volta a ser pendente
    const recebida = { ...V1, id: 32, versao: 2, fato: "recebida" as const };
    expect(revisaoPendente(detalhe({ ...rev, planilhas: [V1, recebida] }, { envios: [env(1, "sistema")] }))).toBe(false);
    expect(revisaoPendente(detalhe({ ...rev, planilhas: [V1, recebida, { ...V1, id: 33, versao: 3 }] },
      { envios: [env(1, "sistema")] }))).toBe(true);
  });

  it("o fato de cada versão com o dia em Cuiabá (#954)", () => {
    expect(fatoDaVersao({ ...V1, fato: "enviada", fato_em: "2026-09-04T01:30:00+00:00" })).toBe("Enviada pelo sistema em 03/09/2026");
    expect(fatoDaVersao({ ...V1, fato: "recebida", fato_em: "2026-11-10T14:00:00Z" })).toBe("Recebida na resposta do e-mail em 10/11/2026");
    expect(fatoDaVersao({ ...V1, fato: "anexada", fato_em: "2026-09-01T12:00:00+00:00" })).toBe("Anexada à mão em 01/09/2026");
    expect(fatoDaVersao(V1)).toBeNull();
  });
});


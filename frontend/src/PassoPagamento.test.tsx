import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Medicao } from "./Medicoes";
import PassoPagamento, { aReceber, diasEntre } from "./PassoPagamento";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// O passo 6 no kit (prototipo aprovado em 03/12/2026): so' leitura. Tres numeros (em aberto, quando a nota foi enviada,
// ha' quantos dias esta' em aberto), as notas e os titulos do RM e o quanto ja' foi recebido. Sem prazo do orgao, sem
// sinal de atraso e sem botao de recebimento (a baixa e' do RM).

// bruto = valor nominal da nota; devido = os titulos do RM (liquidos); falta = titulo a titulo (servidor)
const nota = (nota_id: number, numero: string, bruto: number, devido: number, recebido = 0, extra: Record<string, unknown> = {}) => ({
  nota_id, coligada: 1, numero, serie: null, emissao: "2026-11-13", valor_centavos: bruto, recebido_centavos: recebido,
  devido_centavos: devido, falta_centavos: Math.max(0, devido - recebido), da_lotufo: true, da_cota: true, recebido_em: null,
  origem: "rm", regra: null, ...extra });
// o Em aberto da medicao, das linhas do Financeiro (fechamento.em_aberto_por_medicao)
const aberto = (valor: number, extra: Record<string, unknown> = {}) =>
  ({ valor_centavos: valor, repasse_centavos: 0, sem_nota_centavos: 0, sem_atualizacao_centavos: 0, sem_atualizacao_desde: null, ...extra });
// o resumo pronto do servidor (sincronizacao_rm.pagamento_cota)
const cota = (total: number | null, recebido: number | null, falta: number | null, parcial = false, extra: Record<string, unknown> = {}) =>
  ({ notas_faltam: 0, completo: total !== null, total_centavos: total, recebido_centavos: recebido, falta_centavos: falta, parcial, ...extra });
const protocolo = (id: number, data: string, extra: Record<string, unknown> = {}) =>
  ({ id, data, numero_oficio: null, numero_processo: null, origem: "manual", protocolo_id: null, ...extra });
// dados ficticios: consorcio, a Lotufo emite duas notas, com retencao
const MEDICAO = { id: 5, numero: 16, tipo: "execucao", competencia: "2026-10", estado: "protocolada",
  valor_protocolado_centavos: 900000000, valor_protocolado_origem: null, valor_atestado_centavos: 900000000,
  valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 1,
  protocolos: [protocolo(9, "2026-11-14")],
  notas: [nota(1, "2351", 400000000, 360000000), nota(2, "2352", 60000000, 55000000)], notas_faltam: 0,
  pagamento_cota: cota(415000000, 0, 415000000), em_aberto: aberto(460000000), documentos: [] } as unknown as Medicao;
const com = (extra: Record<string, unknown>) => ({ ...MEDICAO, ...extra }) as unknown as Medicao;

function montar(extra: Partial<Parameters<typeof PassoPagamento>[0]> = {}) {
  const props = { grupo: [MEDICAO], protocolos: [], percentualBp: 4900 as number | null, total: 900000000 as number | null, ...extra };
  render(<PassoPagamento {...props} />);
  return props;
}
const limpo = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
/** os tres numeros do alto: rotulo -> [valor, apoio] */
function numeros(): Record<string, [string, string]> {
  const r: Record<string, [string, string]> = {};
  for (const n of document.querySelectorAll(".k-numero")) {
    r[limpo(n.querySelector(".k-numero__rotulo")?.textContent)] =
      [limpo(n.querySelector(".k-numero__valor")?.textContent), limpo(n.querySelector(".k-numero__apoio")?.textContent)];
  }
  return r;
}
const linhas = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map(l => limpo(l.textContent));

describe("Passo Pagamento no kit", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-22T15:00:00Z")); });
  afterEach(() => { cleanup(); api.mockReset(); vi.useRealTimers(); });

  // #1080 (A25): no par enviado em dias diferentes, o reajuste conta do envio da nota DELE, e nao do da execucao
  it("par: a página do reajuste mostra o envio da nota do reajuste e os dias desde ele", () => {
    const REAJ = com({ id: 6, tipo: "reajuste", protocolos: [protocolo(10, "2026-11-20")] });
    montar({ grupo: [MEDICAO, REAJ], medicaoId: 6 });
    expect(numeros()["Nota enviada em"][0]).toBe("20/11/2026");
    expect(numeros()["Em aberto há"]).toEqual(["2 dias", "desde o envio da nota, em 20/11/2026"]);
    cleanup();
    // a pagina da execucao segue com a dela; sem medicaoId, o primeiro envio do par, como antes
    montar({ grupo: [MEDICAO, REAJ], medicaoId: 5 });
    expect(numeros()["Nota enviada em"][0]).toBe("14/11/2026");
    cleanup();
    montar({ grupo: [MEDICAO, com({ id: 6, tipo: "reajuste", protocolos: [] })], medicaoId: 6 });
    expect(numeros()["Nota enviada em"][0]).toBe("14/11/2026");
  });

  it("aguardando, em consórcio: em aberto na participação da Lotufo, a data do envio e os dias corridos, sem prazo nem atraso", () => {
    montar();
    expect(numeros()).toEqual({
      "Em aberto": ["R$ 4.600.000,00", "na participação da Lotufo (49%) · valor integral R$ 9.000.000,00"
        + "a entrar na conta, sem os impostos retidos: R$ 4.150.000,00"],
      "Nota enviada em": ["14/11/2026", "registrada fora do sistema"],
      "Em aberto há": ["8 dias", "desde o envio da nota, em 14/11/2026"],
    });
    expect(screen.getByText("Aguardando pagamento")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/atras|vence|prazo/i);
    expect(screen.queryByRole("button")).toBeNull();
    expect(api).not.toHaveBeenCalled();
    expect(screen.getByText("No RM da Lotufo consta somente a nota da participação da Lotufo.")).toBeTruthy();
  });

  it("a tabela do RM só tem as notas da Lotufo; a fatura do consórcio fora da conta aparece sem valor", () => {
    montar({ grupo: [com({ notas: [nota(1, "2351", 400000000, 360000000),
      nota(3, "21", 900000000, 820000000, 0, { coligada: 90, da_lotufo: false, da_cota: false }),
      nota(4, "2353", 900000000, 0, 0, { fora_da_conta: true })], pagamento_cota: cota(360000000, 0, 360000000) })] });
    expect(linhas()).toEqual([
      "Nota 2351medição · Lotufo · 13/11/20264.000.000,003.600.000,000,003.600.000,00em aberto",
      "Nota 2353medição · Lotufo · 13/11/2026————fatura do consórcio, fora da conta",
    ]);
  });

  it("obra só da Lotufo: o em aberto é o do Financeiro, com o que entra na conta embaixo, sem a nota da participação", () => {
    montar({ percentualBp: 10000 });
    expect(numeros()["Em aberto"]).toEqual(["R$ 4.600.000,00", "a entrar na conta, sem os impostos retidos: R$ 4.150.000,00"]);
    expect(screen.queryByText(/participação da Lotufo/)).toBeNull();
  });

  it("enviada pelo sistema: diz quem enviou", () => {
    montar({ grupo: [com({ protocolos: [protocolo(9, "2026-11-14", { protocolo_id: 31 })] })],
      protocolos: [{ numero_orgao: null, situacao: "enviado", medicoes: [{ id: 5 }], enviado_por: "Operação" }] });
    expect(numeros()["Nota enviada em"]).toEqual(["14/11/2026", "pelo sistema · por Operação"]);
  });

  it("registro externo: a observação gravada no envio aparece embaixo da data", () => {
    montar({ grupo: [com({ envio_origem: "externo", envio_externo_obs: "Protocolada no balcão do órgão" })] });
    expect(numeros()["Nota enviada em"]).toEqual(["14/11/2026", "registrada fora do sistema · Protocolada no balcão do órgão"]);
  });

  it("reapresentada: a data do último envio com o selo Rev. N; a espera conta do 1º protocolo", () => {
    montar({ grupo: [com({ protocolos: [protocolo(9, "2026-11-02"), protocolo(10, "2026-11-14")],
      revisao: { primeiro_protocolo_em: "2026-11-02", reapresentacoes: 1, ultimo_envio_em: "2026-11-14" } })] });
    expect(numeros()["Nota enviada em"]).toEqual(["14/11/2026 Rev. 1", "1º protocolo 02/11/2026 · último envio 14/11/2026"]);
    expect(numeros()["Em aberto há"]).toEqual(["20 dias", "desde o 1º protocolo da nota, em 02/11/2026"]);
  });

  it("pago em parte: o aviso diz o que falta de cada nota e há quantos dias, e a barra mostra o recebido", () => {
    montar({ grupo: [com({ notas: [nota(1, "2351", 400000000, 360000000, 100000000), nota(2, "2352", 60000000, 55000000)],
      pagamento_cota: cota(415000000, 100000000, 315000000, true) })] });
    expect(limpo(screen.getByRole("status").textContent)).toBe("Aguardando pagamento. Falta receber R$ 3.150.000,00: Nota 2351 em parte "
      + "(R$ 2.600.000,00) e Nota 2352 (R$ 550.000,00), em aberto há 8 dias desde o envio da nota (14/11/2026). A baixa é registrada pelo RM.");
    const barra = screen.getByRole("progressbar", { name: "Recebido" });
    expect(barra.getAttribute("aria-valuenow")).toBe("24");
    expect(limpo(barra.textContent)).toBe("Recebido 24%R$ 1.000.000,00 de R$ 4.150.000,00");
    expect(linhas()[0]).toMatch(/paga em parte$/);
    expect(screen.queryByText("Aguardando pagamento", { selector: ".k-selo" })).toBeNull();
  });

  it("recebida: nada em aberto, a data do recebimento e quantos dias depois do envio; o selo Recebida", () => {
    montar({ grupo: [com({ estado: "recebida", recebida_em: "2026-11-20",
      notas: [nota(1, "2351", 400000000, 360000000, 360000000, { recebido_em: "2026-11-20" }), nota(2, "2352", 60000000, 55000000, 55000000)],
      pagamento_cota: cota(415000000, 415000000, 0), em_aberto: aberto(0) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 0,00", "sem valores a receber"]);
    expect(numeros()["Recebida em"]).toEqual(["20/11/2026", "6 dias depois do envio da nota"]);
    expect(numeros()["Em aberto há"]).toBeUndefined();
    expect(screen.getByText("Recebida")).toBeTruthy();
    expect(linhas()[0]).toMatch(/paga em 20\/11\/2026$/);
    expect(screen.getByRole("progressbar", { name: "Recebido" }).getAttribute("aria-valuenow")).toBe("100");
  });

  it("recebida do consórcio sem o repasse: o que falta aparece, com quem deve, e o selo Recebida fica", () => {
    montar({ grupo: [com({ estado: "recebida", recebida_em: "2026-11-20", em_aberto: aberto(460000000, { repasse_centavos: 460000000 }) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 4.600.000,00", "o consórcio ainda não repassou a parte da Lotufo"
      + "a entrar na conta, sem os impostos retidos: R$ 4.150.000,00"]);
    expect(screen.getByText("Recebida")).toBeTruthy();
  });

  it("recebida à mão com o título ainda aberto no RM: nada a receber, como no Financeiro", () => {
    montar({ percentualBp: 10000, grupo: [com({ estado: "recebida", recebida_em: "2026-11-20", em_aberto: aberto(0) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 0,00", "sem valores a receber"]);
  });

  it("paga em parte, sem nota vinculada ou sem atualização do RM: o apoio diz só o que muda a leitura do valor", () => {
    montar({ percentualBp: 10000, grupo: [com({ em_aberto: aberto(415000000) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 4.150.000,00", ""]);
    cleanup();
    montar({ percentualBp: 10000, grupo: [com({ notas: [], pagamento_cota: null, em_aberto: aberto(900000000, { sem_nota_centavos: 900000000 }) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 9.000.000,00", "pelo valor da medição, sem nota vinculada"]);
    cleanup();
    montar({ percentualBp: 10000, grupo: [com({ em_aberto: aberto(0, { sem_atualizacao_centavos: 460000000, sem_atualizacao_desde: "2026-09-03" }) })] });
    expect(numeros()["Em aberto"]).toEqual(["R$ 0,00", "R$ 4.600.000,00 sem atualização do RM desde 03/09/2026, fora do em aberto"]);
  });

  it("nota e título excluídos no RM aparecem ditos como excluídos, fora das somas", () => {
    montar({ grupo: [com({
      notas: [nota(1, "2351", 400000000, 360000000, 0, { titulos_excluidos_rm: [
        { valor_original_centavos: 360000000, valor_baixado_centavos: 0, excluida_rm_em: "2026-11-17 18:00:00" }] })],
      notas_excluidas_rm: [{ nota_id: 7, coligada: 1, numero: "2340", serie: null, emissao: "2026-11-10",
        valor_centavos: 60000000, excluida_rm_em: "2026-11-17 18:00:00" }],
      pagamento_cota: cota(360000000, 0, 360000000), em_aberto: aberto(400000000) })] });
    expect(numeros()["Em aberto"][0]).toBe("R$ 4.000.000,00");
    expect(linhas()[0]).toMatch(/em abertotítulo de R\$ 3\.600\.000,00 excluído no RM$/);
    expect(linhas()[1]).toBe("Nota 2340medição · 10/11/2026600.000,00———excluída no RM");
    expect(screen.getByText("A Nota 2340 foi excluída no RM e fica fora das somas.")).toBeTruthy();
  });

  it("o em aberto que vem de nota divergente do espelho ganha o selo; sem divergência, não", () => {
    montar({ grupo: [com({ pagamento_cota: cota(415000000, 0, 415000000, false, { falta_divergente_centavos: 55000000 }) })] });
    // o apoio e' uma fileira flexivel: o texto e o selo vao num filho so', um embaixo do outro, para o selo nao ser cortado
    const apoio = screen.getByText("Nota divergente do espelho").closest(".k-numero__apoio")!;
    expect(apoio.childNodes).toHaveLength(1);
    cleanup();
    montar();
    expect(screen.queryByText("Nota divergente do espelho")).toBeNull();
  });

  it("resumo incompleto do servidor: sem o que entra na conta e sem barra", () => {
    montar({ grupo: [com({ notas: [nota(1, "2351", 400000000, 0)], pagamento_cota: cota(null, null, null) })] });
    expect(numeros()["Em aberto"][1]).not.toContain("a entrar na conta");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(linhas()[0]).toMatch(/sem título no RM$/);
  });

  it("obra sem envio da nota: a espera conta da emissão da nota", () => {
    montar({ grupo: [com({ protocolos: [], recebe_sem_protocolo: true, nota_emitida_em: "2026-11-12" })] });
    expect(numeros()["Nota emitida em"]).toEqual(["12/11/2026", "sem envio ao órgão nesta obra"]);
    expect(numeros()["Em aberto há"]).toEqual(["10 dias", "desde a emissão da nota, em 12/11/2026"]);
  });
});

describe("contas do pagamento", () => {
  it("dias corridos entre datas puras, sem fuso", () => {
    expect(diasEntre("2026-11-14", "2026-11-22")).toBe(8);
    expect(diasEntre("2026-02-28", "2026-03-01")).toBe(1);
    expect(diasEntre("x", "2026-03-01")).toBeNull();
  });

  it("aReceber só repassa o bloco do servidor; incompleto ou ausente vira null", () => {
    expect(aReceber([MEDICAO])).toEqual({ falta: 415000000, recebido: 0, total: 415000000, parcial: false, completo: true });
    expect(aReceber([com({ pagamento_cota: cota(null, null, null, true) })])).toEqual({ falta: null, recebido: null, total: null, parcial: true, completo: false });
    expect(aReceber([com({ pagamento_cota: undefined })]).falta).toBeNull();
    expect(aReceber([]).falta).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  casaBusca, compLonga, compSoma, compTitulo, competenciasDe, contagemPorContratante, contratantesDe, diasUteis, etapaDaBusca,
  filtrar, filtrosDaBusca, paraBusca, ROTULO_DO_ATO, semAcento, type Filtros, type LinhaDaLista,
} from "./listaMedicoes";

const linha = (obra: string, extra: Partial<LinhaDaLista> = {}) =>
  ({ obra, contratante: "SINFRA", competencia: "2026-10", com_quem: "orgao", ...extra }) as LinhaDaLista;
const LINHAS = [
  linha("041/2025 · Sede Alfa", { com_quem: "lotufo", obra_numero: "041/2025" }),
  linha("Estações Beta", { competencia: "2026-09" }),
  linha("Hospital Gama", { contratante: "SES-MT", com_quem: "lotufo", competencia: "2026-08" }),
  linha("Obra sem órgão", { contratante: null, com_quem: "faturamento" }),
];
const TUDO: Filtros = { busca: "", competencias: [], contratante: null };
const nomes = (f: Partial<Filtros>, semContratante = false) => filtrar(LINHAS, { ...TUDO, ...f }, semContratante).map(l => l.obra);

describe("listaMedicoes (#925)", () => {
  it("sem filtro passam todas, na ordem do servidor", () => {
    expect(nomes({})).toEqual(LINHAS.map(l => l.obra));
  });

  it("a busca acha pelo nome ou pelo nº da obra, sem acento nem caixa, e ignora espaço nas pontas", () => {
    expect(semAcento("Estações")).toBe("estacoes");
    expect(nomes({ busca: " estacoes " })).toEqual(["Estações Beta"]);
    expect(nomes({ busca: "GAMA" })).toEqual(["Hospital Gama"]);
    expect(nomes({ busca: "041/2025" })).toEqual(["041/2025 · Sede Alfa"]);
    expect(casaBusca({ obra: "Ponte" }, "")).toBe(true);
  });

  it("competência e contratante filtram juntos; o contratante é um só, e a contagem dos chips o ignora", () => {
    expect(nomes({ competencias: ["2026-10"] })).toEqual(["041/2025 · Sede Alfa", "Obra sem órgão"]);
    expect(nomes({ competencias: ["2026-09", "2026-08"] })).toEqual(["Estações Beta", "Hospital Gama"]);
    expect(nomes({ contratante: "SES-MT" })).toEqual(["Hospital Gama"]);
    expect(nomes({ competencias: ["2026-10"], contratante: "SINFRA" })).toEqual(["041/2025 · Sede Alfa"]);
    expect(nomes({ contratante: "SES-MT" }, true)).toEqual(LINHAS.map(l => l.obra));
    const n = contagemPorContratante(LINHAS);
    expect([...n.entries()]).toEqual([["", 4], ["SINFRA", 2], ["SES-MT", 1]]);
  });

  it("as competências do filtro vêm das linhas em aberto, com a quantidade, da mais recente para a mais antiga; as escolhidas ficam", () => {
    const d = { grupos: [{ com_quem: "orgao" as const, linhas: LINHAS }], concluidas: [linha("Ponte Delta", { competencia: "2026-07", contratante: "MTPAR" })] };
    expect(competenciasDe(d)).toEqual([["2026-10", 2], ["2026-09", 1], ["2026-08", 1]]);
    expect(competenciasDe(d, ["2025-12"])).toEqual([["2026-10", 2], ["2026-09", 1], ["2026-08", 1], ["2025-12", 0]]);
    expect(contratantesDe(d)).toEqual(["MTPAR", "SES-MT", "SINFRA"]);
  });

  it("os filtros vêm da busca do endereço; competência fora do formato é ignorada", () => {
    expect(filtrosDaBusca({})).toEqual({ busca: "", competencias: [], contratante: null });
    expect(filtrosDaBusca({ competencia: "2026-10;2026-13;x", contratante: "SINFRA", busca: "ponte" }))
      .toEqual({ busca: "ponte", competencias: ["2026-10"], contratante: "SINFRA" });
    expect(paraBusca([])).toBeNull();
    expect(paraBusca(["2026-10", "2026-09"])).toBe("2026-10;2026-09");
  });

  it("a etapa do Mês no endereço é a palavra sem acento; a desconhecida não filtra", () => {
    expect(etapaDaBusca("em-analise")).toBe("em_analise");
    expect(etapaDaBusca("a-enviar")).toBe("a_enviar");
    expect(etapaDaBusca("protocolado")).toBe("protocolado");
    expect(etapaDaBusca("atrasada")).toBeNull();
    expect(etapaDaBusca(undefined)).toBeNull();
  });

  it("a competência por extenso, no título e somada, atravessando o ano", () => {
    expect(compLonga("2026-11")).toBe("novembro de 2026");
    expect(compTitulo("2025-12")).toBe("Dezembro de 2025");
    expect(compSoma("2026-01", -1)).toBe("2025-12");
    expect(compSoma("2025-12", 11)).toBe("2026-11");
  });

  it("o botão diz o ato; o faturamento parado ganha o Anexar PDF da nota", () => {
    expect(ROTULO_DO_ATO).toEqual({
      corrigir_reenviar: "Corrigir e reenviar",
      iniciar_medicao: "Iniciar medição", enviar_planilha: "Enviar ao órgão", enviar_revisao: "Enviar revisão", registrar_boletim: "Registrar boletim",
      gerar_espelho: "Gerar espelho", enviar_espelho: "Enviar ao faturamento", validar_nota: "Validar a nota", enviar_nota: "Enviar a nota",
      anexar_nota: "Anexar PDF da nota", atender_pedido: "Atender pedido",
    });
    expect([diasUteis(0), diasUteis(1), diasUteis(12)]).toEqual(["menos de 1 dia útil", "1 dia útil", "12 dias úteis"]);
  });
});

describe("Atender pedido (#957)", () => {
  it("o pedido do órgão leva às respostas; os outros atos, ao passo da vez", async () => {
    const { secaoDoAto } = await import("./filaMedicoes");
    expect(secaoDoAto("atender_pedido", 6)).toBe("respostas");
    expect(secaoDoAto("gerar_espelho", 3)).toBe("passo-3");
    expect(secaoDoAto(null, 2)).toBe("passo-2");
  });
});

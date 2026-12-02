import { describe, expect, it } from "vitest";
import { alternar, competenciasDe, contratantesDe, diasUteis, filtrar, filtrosDaBusca, paraBusca, ROTULO_DO_ATO, semAcento,
         type Filtros, type LinhaDaLista } from "./listaMedicoes";

const linha = (obra: string, extra: Partial<LinhaDaLista> = {}) =>
  ({ obra, contratante: "SINFRA", competencia: "2026-10", com_quem: "orgao", ...extra }) as LinhaDaLista;
const LINHAS = [
  linha("Sede Alfa", { com_quem: "lotufo" }),
  linha("Estações Beta", { competencia: "2026-09" }),
  linha("Hospital Gama", { contratante: "SES-MT", com_quem: "lotufo", competencia: "2026-08" }),
  linha("Obra sem órgão", { contratante: null, com_quem: "faturamento" }),
];
const TUDO: Filtros = { busca: "", competencias: [], contratantes: [] };
const nomes = (f: Partial<Filtros>) => filtrar(LINHAS, { ...TUDO, ...f }).map(l => l.obra);

describe("listaMedicoes (#925)", () => {
  it("sem filtro passam todas, na ordem do servidor", () => {
    expect(nomes({})).toEqual(LINHAS.map(l => l.obra));
  });

  it("a busca por obra não diferencia acento nem caixa, e ignora espaço nas pontas", () => {
    expect(semAcento("Estações")).toBe("estacoes");
    expect(nomes({ busca: " estacoes " })).toEqual(["Estações Beta"]);
    expect(nomes({ busca: "GAMA" })).toEqual(["Hospital Gama"]);
  });

  it("competência e contratante filtram juntos; a linha sem contratante sai quando o filtro dele está ligado", () => {
    expect(nomes({ competencias: ["2026-10"] })).toEqual(["Sede Alfa", "Obra sem órgão"]);
    expect(nomes({ competencias: ["2026-09", "2026-08"] })).toEqual(["Estações Beta", "Hospital Gama"]);
    expect(nomes({ contratantes: ["SES-MT"] })).toEqual(["Hospital Gama"]);
    expect(nomes({ competencias: ["2026-10"], contratantes: ["SINFRA"] })).toEqual(["Sede Alfa"]);
  });

  it("as opções do filtro vêm das linhas, mais as já escolhidas; competência da mais recente para a mais antiga", () => {
    const d = { grupos: [{ com_quem: "orgao" as const, linhas: LINHAS }], concluidas: [linha("Ponte Delta", { competencia: "2026-07", contratante: "MTPAR" })] };
    expect(competenciasDe(d)).toEqual(["2026-10", "2026-09", "2026-08", "2026-07"]);
    expect(competenciasDe(d, ["2025-12"])).toEqual(["2026-10", "2026-09", "2026-08", "2026-07", "2025-12"]);
    expect(contratantesDe(d)).toEqual(["MTPAR", "SES-MT", "SINFRA"]);
    expect(contratantesDe(d, ["Pref. de Exemplo"])).toEqual(["MTPAR", "Pref. de Exemplo", "SES-MT", "SINFRA"]);
  });

  it("os filtros vêm da busca do endereço; competência fora do formato é ignorada", () => {
    expect(filtrosDaBusca({})).toEqual({ competencias: [], contratantes: [] });
    expect(filtrosDaBusca({ competencia: "2026-10;2026-13;x", contratante: "SINFRA; MTPAR" }))
      .toEqual({ competencias: ["2026-10"], contratantes: ["SINFRA", "MTPAR"] });
    expect(paraBusca([])).toBeNull();
    expect(paraBusca(["2026-10", "2026-09"])).toBe("2026-10;2026-09");
    expect(alternar(["a"], "b", true)).toEqual(["a", "b"]);
    expect(alternar(["a", "b"], "a", false)).toEqual(["b"]);
    expect(alternar(["a"], "a", true)).toEqual(["a"]);
  });

  it("o botão diz o ato; os dois passos do espelho são o mesmo 'Conferir espelhos'", () => {
    expect(ROTULO_DO_ATO).toEqual({
      iniciar_medicao: "Iniciar medição", enviar_planilha: "Enviar ao órgão", registrar_boletim: "Registrar boletim",
      gerar_espelho: "Conferir espelhos", enviar_espelho: "Conferir espelhos", enviar_nota: "Enviar a nota",
    });
    expect([diasUteis(0), diasUteis(1), diasUteis(12)]).toEqual(["0 dias úteis", "1 dia útil", "12 dias úteis"]);
  });
});

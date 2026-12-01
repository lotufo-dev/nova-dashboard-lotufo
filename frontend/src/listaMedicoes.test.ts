import { describe, expect, it } from "vitest";
import { alternar, contratantesDe, filtrar, filtrosDaBusca, paraBusca, semAcento, type Filtros, type LinhaDaLista } from "./listaMedicoes";
import { fmtMesAno } from "./tempo";
import { percentualDaBase } from "./valores";

const linha = (obra: string, extra: Partial<LinhaDaLista> = {}) =>
  ({ obra, contratante: "SINFRA", situacao: "enviada", com_quem: "orgao", ...extra }) as LinhaDaLista;
const LINHAS = [
  linha("Sede Alfa", { situacao: "pendente", com_quem: null }),
  linha("Estações Beta"),
  linha("Hospital Gama", { contratante: "SES-MT", com_quem: "lotufo" }),
  linha("Trincheira Delta", { situacao: "aprovada", com_quem: null }),
  linha("Obra sem órgão", { contratante: null, com_quem: "faturamento" }),
];
const TUDO: Filtros = { situacao: null, busca: "", quem: [], contratantes: [] };
const nomes = (f: Partial<Filtros>) => filtrar(LINHAS, { ...TUDO, ...f }).map(l => l.obra);

describe("listaMedicoes (#923)", () => {
  it("sem filtro passam todas, na ordem do servidor", () => {
    expect(nomes({})).toEqual(LINHAS.map(l => l.obra));
  });

  it("a aba da situação fica só com as linhas dela", () => {
    expect(nomes({ situacao: "pendente" })).toEqual(["Sede Alfa"]);
    expect(nomes({ situacao: "aprovada" })).toEqual(["Trincheira Delta"]);
  });

  it("a busca por obra não diferencia acento nem caixa, e ignora espaço nas pontas", () => {
    expect(semAcento("Estações")).toBe("estacoes");
    expect(nomes({ busca: " estacoes " })).toEqual(["Estações Beta"]);
    expect(nomes({ busca: "ÓRGÃO" })).toEqual(["Obra sem órgão"]);
    expect(nomes({ busca: "xyz" })).toEqual([]);
  });

  it("com quem está: a linha sem ninguém na vez (não iniciada, aprovada) sai quando há escolha", () => {
    expect(nomes({ quem: ["orgao"] })).toEqual(["Estações Beta"]);
    expect(nomes({ quem: ["lotufo", "faturamento"] })).toEqual(["Hospital Gama", "Obra sem órgão"]);
  });

  it("contratante: soma com os outros filtros; a linha sem contratante sai quando há escolha", () => {
    expect(nomes({ contratantes: ["SES-MT"] })).toEqual(["Hospital Gama"]);
    expect(nomes({ contratantes: ["SINFRA"], situacao: "enviada" })).toEqual(["Estações Beta"]);
    expect(nomes({ contratantes: ["SINFRA"], quem: ["lotufo"] })).toEqual([]);
  });

  it("os contratantes do filtro: os das linhas do mês e dos anteriores, sem repetir, em ordem; o escolhido continua à vista", () => {
    const d = { linhas: LINHAS, anteriores: [linha("Outra", { contratante: "MTPAR" })] };
    expect(contratantesDe(d)).toEqual(["MTPAR", "SES-MT", "SINFRA"]);
    expect(contratantesDe(d, ["Pref. de Cuiabá"])).toEqual(["MTPAR", "Pref. de Cuiabá", "SES-MT", "SINFRA"]);
  });

  it("os filtros vão e voltam da busca do endereço; o que não é situação nem quem conhecido é ignorado", () => {
    expect(filtrosDaBusca({})).toEqual({ situacao: null, quem: [], contratantes: [] });
    expect(filtrosDaBusca({ situacao: "enviada", quem: "orgao;lotufo;alguem", contratante: "SINFRA;Pref. de Cuiabá" }))
      .toEqual({ situacao: "enviada", quem: ["lotufo", "orgao"], contratantes: ["SINFRA", "Pref. de Cuiabá"] });
    expect(filtrosDaBusca({ situacao: "protocolada" }).situacao).toBeNull();
    expect(paraBusca(["SINFRA", "Pref. de Cuiabá"])).toBe("SINFRA;Pref. de Cuiabá");
    expect(paraBusca([])).toBeNull();
    expect(alternar(["a"], "b", true)).toEqual(["a", "b"]);
    expect(alternar(["a", "b"], "a", true)).toEqual(["a", "b"]);
    expect(alternar(["a", "b"], "a", false)).toEqual(["b"]);
  });

  it("os dois formatos que a lista escreve: a competência curta com o ano inteiro e o percentual da diferença sobre o protocolado", () => {
    expect([fmtMesAno("2026-08"), fmtMesAno("2025-12"), fmtMesAno("sem data")]).toEqual(["ago/2026", "dez/2025", "sem data"]);
    // 6.439,70 de 478.000,00 = 1,347%: uma casa; o que arredonda para zero não vira "0,0%"; sem base não há percentual
    expect(percentualDaBase(643970, 47800000)).toBe("1,3%");
    expect(percentualDaBase(224060, 55987015)).toBe("0,4%");
    expect(percentualDaBase(10, 5000000)).toBe("< 0,1%");
    expect(percentualDaBase(-643970, 47800000)).toBe("1,3%");
    expect([percentualDaBase(10, 0), percentualDaBase(10, null)]).toEqual([null, null]);
  });
});

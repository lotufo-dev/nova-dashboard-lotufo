import { describe, expect, it } from "vitest";
import { leituraDeTeste } from "./andamentoTeste";
import type { ObraLista } from "./listaObras";
import { buscaDoRecorte, casaBusca, casaFarol, casaTermina, csvDasObras, curto, estadoDe, faixaDoRanking, naSituacao, nomeDoCsv,
  numerosDe, ordenar, recorteDaBusca, RECORTE_PADRAO, type FarolDaObra } from "./obrasDados";

// obras inventadas, na cota (valores em centavos)
const obra = (id: number, extra: Partial<ObraLista> = {}): ObraLista => ({
  id, orgao: "SINFRA - SUEF II", contratante: "SINFRA", contratante_chave: "sinfra", numero_instrumento: `IC ${id}/2026`,
  nome_curto: `Obra ${id}`, estado: "ativo", dias_execucao: 300, dias_vigencia: 400,
  execucao_fim_vigente: "2027-09-30", vigencia_fim_vigente: "2027-12-31",
  posicao: { vigente_centavos: 1_000_000_00, medido_centavos: 250_000_00, saldo_centavos: 750_000_00, em_aberto_centavos: null },
  ...extra,
});
const ritmo = (r: number, n: number) => ({ andamento: { ritmo_centavos: r, necessario_centavos: n, leitura: leituraDeTeste(r, n) } });

describe("o recorte da lista de Obras mora no endereço", () => {
  it("valor desconhecido volta ao padrão; o padrão não entra no endereço", () => {
    expect(recorteDaBusca({})).toEqual(RECORTE_PADRAO);
    expect(recorteDaBusca({ situacao: "xyz", farol: "critico", termina: "90", ordem: "andamento", contratante: "sinfra", q: "ponte" }))
      .toEqual({ contratante: "sinfra", situacao: "andamento", farol: "critico", termina: "90", q: "ponte", ordem: "andamento" });
    expect(buscaDoRecorte({ situacao: "andamento", farol: "acao", ordem: "contratante" })).toEqual({ situacao: null, farol: "acao", ordem: null });
  });
});

describe("estado, situação, busca, farol e prazo", () => {
  it("o estado da obra pelo que o servidor manda", () => {
    expect(estadoDe(obra(1))).toBe("ativa");
    expect(estadoDe(obra(1, { paralisada_desde: "2026-10-01" }))).toBe("paralisada");
    expect(estadoDe(obra(1, { estado: "suspenso" }))).toBe("paralisada");
    expect(estadoDe(obra(1, { encerramento_iniciado_em: "2026-11-01" }))).toBe("encerramento");
    expect(estadoDe(obra(1, { estado: "encerrado" }))).toBe("encerrada");
    expect(estadoDe(obra(1, { estado: "rescindido" }))).toBe("rescindida");
  });

  it("Em andamento junta ativas, paralisadas e em encerramento; Encerradas não", () => {
    expect(naSituacao(obra(1, { paralisada_desde: "2026-10-01" }), "andamento")).toBe(true);
    expect(naSituacao(obra(1, { estado: "encerrado" }), "andamento")).toBe(false);
    expect(naSituacao(obra(1, { estado: "encerrado" }), "encerradas")).toBe(true);
    expect(naSituacao(obra(1, { estado: "encerrado" }), "todas")).toBe(true);
  });

  it("a busca acha por palavra, sem acento e sem caixa", () => {
    const o = obra(1, { nome_curto: "Ponte do Rio Cuiabá" });
    expect(casaBusca(o, "cuiaba ponte")).toBe(true);
    expect(casaBusca(o, "sinfra")).toBe(true);
    expect(casaBusca(o, "estrada")).toBe(false);
  });

  it("o farol filtra pelo nível; obra sem farol conta como sem aviso", () => {
    const critico: FarolDaObra = { farol: "vermelho", motivos: [] };
    expect(casaFarol(critico, "critico")).toBe(true);
    expect(casaFarol(critico, "com")).toBe(true);
    expect(casaFarol(undefined, "sem")).toBe(true);
    expect(casaFarol(undefined, "com")).toBe(false);
  });

  it("Termina em conta o prazo que vence primeiro, a paralisada pela vigência, e inclui as vencidas", () => {
    expect(casaTermina(obra(1, { dias_execucao: 80 }), "90")).toBe(true);
    expect(casaTermina(obra(1, { dias_execucao: -5 }), "90")).toBe(true);
    expect(casaTermina(obra(1, { dias_execucao: 80, paralisada_desde: "2026-10-01" }), "90")).toBe(false);
    expect(casaTermina(obra(1, { dias_execucao: 170 }), "180")).toBe(true);
    expect(casaTermina(obra(1, { estado: "encerrado", dias_execucao: 1 }), "90")).toBe(false);
  });
});

describe("a ordem por andamento (decisão 5)", () => {
  it("paralisadas e de execução vencida no alto, depois do menor para o maior %, e as sem leitura no fim", () => {
    const lenta = obra(1, { nome_curto: "Lenta", ...ritmo(30, 100) });
    const rapida = obra(2, { nome_curto: "Rápida", ...ritmo(120, 100) });
    const parada = obra(3, { nome_curto: "Parada", paralisada_desde: "2026-10-01", ...ritmo(10, 100) });
    const vencida = obra(4, { nome_curto: "Vencida", dias_execucao: -10 });
    const sem = obra(5, { nome_curto: "Sem leitura" });
    const fora = obra(6, { nome_curto: "Fora", andamento: { ritmo_centavos: 1, necessario_centavos: 1, leitura: leituraDeTeste(1, 1, { motivo: "prazo_no_fim" }) } });
    expect([parada, vencida, lenta, rapida, sem, fora].map(faixaDoRanking)).toEqual([-1, -1, 0, 0, 2, 1]);
    expect(ordenar([rapida, sem, fora, lenta, parada, vencida], "andamento").map(o => o.nome_curto))
      .toEqual(["Vencida", "Parada", "Lenta", "Rápida", "Fora", "Sem leitura"]);
  });

  it("saldo e em aberto do maior para o menor; o fim da execução com as encerradas por último", () => {
    const a = obra(1, { nome_curto: "A", posicao: { vigente_centavos: 10, medido_centavos: 0, saldo_centavos: 10, em_aberto_centavos: 5 } });
    const b = obra(2, { nome_curto: "B", posicao: { vigente_centavos: 30, medido_centavos: 0, saldo_centavos: 30, em_aberto_centavos: null } });
    expect(ordenar([a, b], "saldo").map(o => o.id)).toEqual([2, 1]);
    expect(ordenar([b, a], "aberto").map(o => o.id)).toEqual([1, 2]);
    const enc = obra(3, { estado: "encerrado", execucao_fim_vigente: "2020-01-01" });
    const cedo = obra(4, { execucao_fim_vigente: "2027-01-31" });
    expect(ordenar([enc, a, cedo], "fim").map(o => o.id)).toEqual([4, 1, 3]);
  });
});

describe("os números da faixa", () => {
  it("somam na cota; o em aberto fica nulo até o total ser liberado; N de M obras medidas conta só as esperadas", () => {
    const mm = (medida: boolean, esperada: boolean) => ({ medido_mes: { competencia: "2026-11", valor_centavos: 100_00, referencia_competencia: "2026-10",
      referencia_centavos: 50_00, medida, esperada } });
    const n = numerosDe([obra(1, { ...mm(true, true), ...ritmo(30, 100) }), obra(2, { ...mm(false, true), ...ritmo(90, 100) }),
      obra(3, mm(false, false))]);
    expect(n.vigente).toBe(3_000_000_00);
    expect(n.emAberto).toBeNull();
    expect(n.mes).toMatchObject({ competencia: "2026-11", valor: 300_00, valorReferencia: 150_00, medidas: 1, esperadas: 2 });
    expect([n.comLeitura, n.abaixo, n.semLeitura]).toEqual([2, 1, 1]);
    const liberado = numerosDe([obra(1, { posicao: { vigente_centavos: 0, medido_centavos: 0, saldo_centavos: 0, em_aberto_centavos: 7_00 } })]);
    expect(liberado.emAberto).toBe(7_00);
  });

  it("o valor abreviado (decisão 2)", () => {
    expect(curto(125_000_000_00)).toBe("R$ 125,0 mi");
    expect(curto(1_519_000_000_00)).toBe("R$ 1,51 bi");
    expect(curto(931_400_00)).toBe("R$ 931 mil");
    expect(curto(-2_500_000_00)).toBe("−R$ 2,5 mi");
  });
});

describe("o CSV da tabela", () => {
  it("BOM, ponto e vírgula, reais com vírgula, e texto que começa por sinal de fórmula vira texto", () => {
    const o = obra(1, { nome_curto: "=SOMA(A1)", ...ritmo(30, 100) });
    const csv = csvDasObras([o], new Map([[1, { farol: "vermelho", motivos: [{ tipo: "x", nivel: "critico", texto: "Prazo; vencendo" }] }]]));
    expect(csv.startsWith("﻿Contratante;Nº;Obra;")).toBe(true);
    const linha = csv.split("\r\n")[1].split(";");
    expect(linha[0]).toBe("SINFRA");
    expect(csv).toContain("'=SOMA(A1)");
    expect(csvDasObras([obra(2, { nome_curto: "linha\rquebrada" })], new Map())).toContain('"linha\rquebrada"');
    expect(csv).toContain(";1000000,00;250000,00;25;750000,00;Abaixo do ritmo · 30%;;Crítico;\"Prazo; vencendo\"");
  });

  it("o nome do arquivo diz o recorte", () => {
    expect(nomeDoCsv({ ...RECORTE_PADRAO, contratante: "sinfra", farol: "critico", termina: "90" }, "2026-12-04"))
      .toBe("obras-sinfra-critico-ate-90-dias-2026-12-04.csv");
    expect(nomeDoCsv(RECORTE_PADRAO, "2026-12-04")).toBe("obras-2026-12-04.csv");
  });
});

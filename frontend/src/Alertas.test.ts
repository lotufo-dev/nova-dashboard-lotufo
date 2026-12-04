import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import Alertas, { avisosDaObra, destinoDoAviso, type Aviso } from "./Alertas";
import { hrefDe } from "./rota";

const base: Omit<Aviso, "tipo" | "contrato_id" | "destino"> = {
  nivel: "acao", publico: ["operacao"], obra: null, dias: 3, valor_centavos: null, mensagem: "x" };

describe("destino do aviso", () => {
  it("a aba da obra vira a rota da obra; o de documento leva à empresa", () => {
    const prazo: Aviso = { ...base, tipo: "execucao_vencendo", contrato_id: 7, destino: { tela: "contrato", id: 7, aba: "prazos" } };
    const doc: Aviso = { ...base, tipo: "documentos_empresa", contrato_id: 7, destino: { tela: "documentos" }, entidade_id: 3 };
    const d1 = destinoDoAviso(prazo)!, d2 = destinoDoAviso(doc)!;
    expect(hrefDe(d1.para, undefined, d1.secao)).toBe("/obras/7/prazos");
    expect(hrefDe(d2.para, d2.busca, d2.secao)).toBe("/documentos?empresa=3");
    // docs/adr/0028: o aviso da regularidade do mes cai na aba dela, com o filtro da empresa
    const reg: Aviso = { ...base, tipo: "regularidade_mes", contrato_id: null, destino: { tela: "documentos" }, entidade_id: 3 };
    const dr = destinoDoAviso(reg)!;
    expect(hrefDe(dr.para, dr.busca, dr.secao)).toBe("/documentos/regularidade?empresa=3");
    // o aviso de documento sem empresa abre Documentos sem filtro
    const semEmpresa = destinoDoAviso({ ...doc, entidade_id: undefined })!;
    expect(hrefDe(semEmpresa.para, semEmpresa.busca, semEmpresa.secao)).toBe("/documentos");
    // A2: o aviso de nota leva as notas da medicao dela
    const nota: Aviso = { ...base, tipo: "nota_divergente", contrato_id: 7, medicao_id: 723, destino: { tela: "contrato", id: 7, aba: "notas" } };
    const d3 = destinoDoAviso(nota)!;
    expect(hrefDe(d3.para, undefined, d3.secao)).toBe("/obras/7/medicoes/723#notas");
    // #359: o aprovado mudou depois do espelho leva ao espelho da medicao
    const esp: Aviso = { ...base, tipo: "espelho_desatualizado", contrato_id: 7, medicao_id: 723, destino: { tela: "contrato", id: 7, aba: "espelho" } };
    const de = destinoDoAviso(esp)!;
    expect(hrefDe(de.para, undefined, de.secao)).toBe("/obras/7/medicoes/723#espelho");
    // A10: o aviso de reajuste leva ao ciclo da data-base
    const reaj: Aviso = { ...base, tipo: "reajuste_apostilamento", contrato_id: 7, data_base_mes: "2023-01", destino: { tela: "contrato", id: 7, aba: "reajuste" } };
    const d4 = destinoDoAviso(reaj)!;
    expect(hrefDe(d4.para, undefined, d4.secao)).toBe("/obras/7/reajuste#db-2023-01");
    // o aviso da aba Medicoes abre nas medicoes em andamento da obra; o pagamento atrasado saiu (#255) e,
    // mesmo com a medicao, nao leva mais ao recebimento dela
    const pag: Aviso = { ...base, tipo: "pagamento_atrasado", contrato_id: 9, medicao_id: 722, destino: { tela: "contrato", id: 9, aba: "medicoes" } };
    const d5 = destinoDoAviso(pag)!;
    expect(hrefDe(d5.para, undefined, d5.secao)).toBe("/obras/9/medicoes#em-andamento");
    // #330: o processo parado leva a tela SIGA com o processo aberto; o aviso do monitor, a tela
    const parado: Aviso = { ...base, tipo: "siga_parado", contrato_id: 7, medicao_id: 31, destino: { tela: "siga", processo: 4 } };
    const d6 = destinoDoAviso(parado)!;
    expect(hrefDe(d6.para, d6.busca, d6.secao)).toBe("/siga/processos/4");
    const sem: Aviso = { ...base, tipo: "siga_sem_leitura", contrato_id: null, destino: { tela: "siga" } };
    const d7 = destinoDoAviso(sem)!;
    expect(hrefDe(d7.para, d7.busca, d7.secao)).toBe("/siga");
    // #881: o processo da medicao arquivado ou juntado leva a pagina da medicao, onde a caixa pede o protocolo novo
    const novo: Aviso = { ...base, tipo: "siga_protocolo_novo", contrato_id: 7, medicao_id: 31, destino: { tela: "contrato", id: 7, aba: "medicao" } };
    const d8 = destinoDoAviso(novo)!;
    expect(hrefDe(d8.para, d8.busca, d8.secao)).toBe("/obras/7/medicoes/31");
  });
});

describe("avisos da obra", () => {
  it("só os da obra, do mais grave ao mais atrasado, sem o nome da obra no começo", () => {
    const a = (tipo: string, nivel: Aviso["nivel"], contrato_id: number | null, data: string | null, mensagem: string): Aviso =>
      ({ ...base, tipo, nivel, contrato_id, obra: contrato_id === 7 ? "MT-388" : "Outra", data, mensagem, destino: null });
    const lista = [
      a("prazo", "atencao", 7, "2026-10-20", "MT-388: execução termina em 22 dias"),
      a("pleito", "atencao", 7, "2026-03-22", "MT-388: pleito enviado há 187 dias"),
      a("nota", "critico", 7, null, "MT-388: nota 1843 diverge do espelho"),
      a("prazo", "critico", 9, "2026-09-01", "Outra: vigência vencida"),
    ];
    expect(avisosDaObra(lista, 7).map(x => x.mensagem)).toEqual([
      "nota 1843 diverge do espelho", "pleito enviado há 187 dias", "execução termina em 22 dias"]);
  });
});

describe("aviso de garantia (#161)", () => {
  it("leva à aba Garantias, filtrada pela empresa contratada", () => {
    for (const tipo of ["garantia_vencendo", "garantia_aquem_execucao"]) {
      const a: Aviso = { ...base, tipo, contrato_id: 7, destino: { tela: "documentos" }, entidade_id: 2 };
      const d = destinoDoAviso(a)!;
      expect(hrefDe(d.para, d.busca, d.secao)).toBe("/documentos/garantias?empresa=2");
    }
  });
});

describe("cartao de avisos (texto-na-tela, 26/10/2026)", () => {
  afterEach(cleanup);

  it("sem a contagem por nivel no cabecalho e sem o 'onde se resolve' sob o aviso que ja' e' link", () => {
    const a: Aviso = { ...base, tipo: "execucao_vencendo", contrato_id: 7, obra: "MT-388", mensagem: "execução termina em 3 dias",
      destino: { tela: "contrato", id: 7, aba: "prazos" } };
    const { container } = render(createElement(Alertas, { itens: [a], ir: () => {} }));
    expect(screen.getByRole("link").getAttribute("href")).toBe("/obras/7/prazos");
    expect(container.querySelector(".cartao__dica")).toBeNull();
    expect(container.querySelector(".alerta__onde")).toBeNull();
    expect(container.textContent).not.toMatch(/de\sação|Prazos/);
  });

  it("lista vazia: uma linha curta", () => {
    render(createElement(Alertas, { itens: [], ir: () => {} }));
    expect(screen.getByText("Nenhum aviso.")).toBeTruthy();
    expect(screen.queryByText(/Tudo em dia/)).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import { itensMaisAcoes, type CtxMaisAcoes } from "./medicaoMaisAcoes";
import type { Medicao } from "./Medicoes";

const base: Medicao = {
  id: 1, numero: 7, tipo: "execucao", competencia: "2026-10", estado: "protocolada",
  valor_protocolado_centavos: 1000000, valor_protocolado_origem: "espelho", valor_atestado_centavos: 900000, valor_atestado_origem: null,
  atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 1, boletins: [{ id: 1, tem_arquivo: true }],
  protocolos: [{ id: 1, data: "2026-11-26", numero_oficio: null, numero_processo: null, origem: "sistema" }],
};
const reajuste: Medicao = { ...base, id: 2, tipo: "reajuste" };

function ctx(extra: Partial<CtxMaisAcoes> = {}): CtxMaisAcoes {
  return { m: base, grupo: [base, reajuste], podeEditar: true, admin: true, recebiveis: [base, reajuste], boletim: null,
    aceitarDiferenca: false, envioRetido: false, ...extra };
}
const rotulos = (c: CtxMaisAcoes) => itensMaisAcoes(c, () => {}).map(i => i.rotulo);

describe("itensMaisAcoes", () => {
  it("administração no Pagamento do par: recebimento das duas metades, final e Cancelar em vermelho no fim", () => {
    const itens = itensMaisAcoes(ctx(), () => {});
    expect(itens.map(i => i.rotulo)).toEqual([
      "Registrar recebimento da medição", "Registrar recebimento do reajuste", "Preparar PDF para assinatura (DocuSign)", "Marcar como medição final", "Cancelar a medição",
    ]);
    const cancelar = itens[itens.length - 1];
    expect(cancelar.perigo).toBe(true);
    expect(cancelar.separadorAntes).toBe(true);
  });

  it("a engenharia não registra recebimento", () => {
    expect(rotulos(ctx({ admin: false }))).toEqual(["Preparar PDF para assinatura (DocuSign)", "Marcar como medição final", "Cancelar a medição"]);
  });

  it("quem só consulta não tem menu", () => {
    expect(rotulos(ctx({ podeEditar: false }))).toEqual([]);
  });

  it("os atos dos assinados e da assinatura não estão mais no menu", () => {
    const todos = rotulos(ctx({ boletim: "novo", aceitarDiferenca: true, envioRetido: true }));
    expect(todos).not.toContain("Registrar assinatura");
    expect(todos).not.toContain("Enviar documentos assinados");
    expect(todos).not.toContain("Registrar envio dos assinados por fora");
    expect(todos).toEqual(expect.arrayContaining(["Registrar boletim novo", "Aceitar a diferença", "Liberar o envio retido"]));
  });

  it("prevista: sem Dar baixa (mora no cartão da prevista antiga); desistência antes de Cancelar, depois do separador", () => {
    const prevista: Medicao = { ...base, estado: "prevista", valor_protocolado_centavos: null, valor_protocolado_origem: null,
      valor_atestado_centavos: null, congelada: 0, boletins: [], protocolos: [] };
    const c = ctx({ m: prevista, grupo: [prevista], recebiveis: [] });
    const itens = itensMaisAcoes(c, () => {});
    expect(itens.map(i => i.rotulo)).toEqual([
      "Corrigir o valor solicitado", "Preparar PDF para assinatura (DocuSign)", "Marcar como medição final", "Registrar desistência", "Cancelar a medição",
    ]);
    expect(itens[3].separadorAntes).toBe(true);
    expect(itens[4].separadorAntes).toBeUndefined();
  });

  it("o pedido que veio da planilha não se corrige à mão; no par, sobra a metade lançada à mão", () => {
    const daPlanilha: Medicao = { ...base, tipo: "execucao", estado: "nota_emitida", congelada: 0, valor_protocolado_origem: "manual", protocolos: [], pedido_da_planilha: true };
    const aMao: Medicao = { ...daPlanilha, id: 99, tipo: "reajuste", pedido_da_planilha: false };
    expect(rotulos(ctx({ m: daPlanilha, grupo: [daPlanilha] }))).not.toContain("Corrigir o valor solicitado");
    expect(rotulos(ctx({ m: daPlanilha, grupo: [daPlanilha, aMao] }))).toContain("Corrigir o valor solicitado");
  });

  it("com a nota já enviada não há desistência", () => {
    expect(rotulos(ctx())).not.toContain("Registrar desistência");
  });

  it("corrigir o aprovado só sem o PDF do boletim; o item abre a janela pelo id", () => {
    const semPdf: Medicao = { ...base, estado: "espelho_gerado", boletins: [{ id: 1, tem_arquivo: false }], protocolos: [] };
    const abrir = vi.fn();
    const itens = itensMaisAcoes(ctx({ m: semPdf, grupo: [semPdf], recebiveis: [] }), abrir);
    expect(itens[0].rotulo).toBe("Corrigir o valor aprovado");
    itens[0].aoEscolher();
    expect(abrir).toHaveBeenCalledWith("atestado");
    const comPdf = itensMaisAcoes(ctx({ recebiveis: [] }), () => {}).map(i => i.rotulo);
    expect(comPdf).not.toContain("Corrigir o valor aprovado");
  });

  it("medição final marcada: Desmarcar no lugar de Marcar", () => {
    expect(rotulos(ctx({ m: { ...base, final: 1 }, recebiveis: [] }))).toEqual(["Preparar PDF para assinatura (DocuSign)", "Desmarcar a medição final", "Cancelar a medição"]);
  });

  it("#1023: Preparar PDF para assinatura em todo estado da medição, com o boletim registrado ou não; abre a janela das âncoras", () => {
    const estados: Medicao["estado"][] = ["prevista", "planilha_enviada", "boletim_recebido", "espelho_gerado", "protocolada", "recebida"];
    for (const estado of estados) {
      const abrir = vi.fn();
      const x: Medicao = { ...base, estado };
      const item = itensMaisAcoes(ctx({ m: x, grupo: [x], recebiveis: [] }), abrir).find(i => i.rotulo === "Preparar PDF para assinatura (DocuSign)");
      expect(item, estado).toBeDefined();
      item!.aoEscolher();
      expect(abrir).toHaveBeenCalledWith("ancoras");
    }
    // quem so' consulta (a diretoria) nao tem a ferramenta
    expect(rotulos(ctx({ podeEditar: false }))).not.toContain("Preparar PDF para assinatura (DocuSign)");
  });

  it("#1073: obra sem o passo Planilha e carta, execução que já andou sem o reajuste: Registrar reajuste", () => {
    const so = { m: base, grupo: [base], recebiveis: [] };
    expect(rotulos(ctx({ ...so, semPassoPlanilha: true }))).toContain("Registrar reajuste");
    expect(rotulos(ctx({ ...so, semPassoPlanilha: false }))).not.toContain("Registrar reajuste");
    expect(rotulos(ctx({ semPassoPlanilha: true }))).not.toContain("Registrar reajuste");      // o par ja' tem o reajuste
    const prevista = { ...base, estado: "prevista" };
    expect(rotulos(ctx({ m: prevista, grupo: [prevista], recebiveis: [], semPassoPlanilha: true }))).not.toContain("Registrar reajuste");
  });
});

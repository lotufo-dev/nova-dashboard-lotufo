import { describe, expect, it } from "vitest";
import {
  celulasRegularidade, empresasDoFiltro, numeros, obrasDoFiltro, papelDe, previaZip, protocoloProximo, quebraRenovar,
  naturezaDe, regularidadesFaltando, resultadoZip, situacaoEfetiva, situacaoGarantia, situacaoLinha, textoCobranca, vencimentoDaLinha,
  type ConteudoZip, type LinhaCertidao, type ObraDoc,
} from "./documentosTela";
import { EMPRESAS, PAINEL } from "./documentosTeste";

// As regras de apresentacao da tela Documentos (docs/adr/0028), sobre o painel inventado de documentosTeste.ts.

const l = (extra: Partial<LinhaCertidao>): LinhaCertidao => ({
  tipo_id: 1, chave: "federal", tipo: "Federal", link_emissao: null, exigida: true, situacao: "ok", dias: 90, certidao: null, ...extra,
});
const empresa = (id: number) => EMPRESAS.find(e => e.entidade_id === id)!;

describe("certidões", () => {
  it("a situação da linha: vencida e sem registro sempre a renovar; vence hoje é grave; o resto segue o servidor", () => {
    expect(situacaoLinha(l({ situacao: "vencida", dias: null }))).toMatchObject({ cat: "renovar", texto: "Vencida", grave: true });
    expect(situacaoLinha(l({ situacao: "faltando", dias: null }))).toMatchObject({ cat: "renovar", texto: "Sem registro" });
    expect(situacaoLinha(l({ situacao: "vencendo", dias: 0 }))).toMatchObject({ cat: "renovar", texto: "Vence hoje", grave: true });
    expect(situacaoLinha(l({ situacao: "vencendo", dias: 12, renovar: true }))).toMatchObject({ cat: "renovar", grave: false, tipoRenovar: "antes" });
    expect(situacaoLinha(l({ situacao: "vencendo", dias: 1 }))).toMatchObject({ cat: "30dias", texto: "Vence amanhã" });
    expect(situacaoLinha(l({ dias: 31 }))).toMatchObject({ cat: "emdia", texto: "Em dia" });
    expect(situacaoLinha(l({ situacao: "nao_se_aplica" }))).toMatchObject({ cat: null, texto: "Não se aplica" });
    expect(situacaoLinha(l({ exigida: false }))).toMatchObject({ cat: null, texto: "Não exigida" });
  });

  it("#983: a cor do vencimento é fixa (7 dias), igual para todo tipo, e não segue o protocolo", () => {
    const hoje = "2026-12-07";
    const cert = (validade: string) => ({ id: 1, emissao: "2026-11-07", validade, natureza: "negativa" });
    expect(vencimentoDaLinha(l({ situacao: "vencida", dias: null, certidao: cert("2026-12-04") }), hoje)).toEqual({ tom: "ruim", texto: "Vencida há 3 dias" });
    expect(vencimentoDaLinha(l({ situacao: "vencida", dias: null, certidao: cert("2026-12-06") }), hoje)).toEqual({ tom: "ruim", texto: "Vencida há 1 dia" });
    expect(vencimentoDaLinha(l({ situacao: "faltando", dias: null }), hoje)).toEqual({ tom: "ruim", texto: "Sem registro" });
    expect(vencimentoDaLinha(l({ situacao: "vencendo", dias: 0 }), hoje)).toEqual({ tom: "ruim", texto: "Vence hoje" });
    expect(vencimentoDaLinha(l({ situacao: "vencendo", dias: 1 }), hoje)).toEqual({ tom: "alerta", texto: "Vence amanhã" });
    expect(vencimentoDaLinha(l({ chave: "fgts", situacao: "vencendo", dias: 7 }), hoje)).toEqual({ tom: "alerta", texto: "Vence em 7 dias" });
    // municipal com 18 dias e federal com 14: sem cor, mesmo a renovar antes do protocolo
    expect(vencimentoDaLinha(l({ chave: "municipal", situacao: "vencendo", dias: 18, renovar: true }), hoje)).toEqual({ tom: null, texto: "Vence em 18 dias" });
    expect(vencimentoDaLinha(l({ situacao: "vencendo", dias: 14 }), hoje)).toEqual({ tom: null, texto: "Vence em 14 dias" });
    expect(vencimentoDaLinha(l({ situacao: "nao_se_aplica" }), hoje)).toEqual({ tom: null, texto: "Não se aplica" });
    expect(vencimentoDaLinha(l({ exigida: false }), hoje)).toEqual({ tom: null, texto: "Não exigida" });
  });

  it("#983: a Situação é o efeito da certidão", () => {
    const c = (natureza: string | null) => ({ id: 1, emissao: "2026-11-07", validade: "2026-12-07", natureza });
    expect(naturezaDe(c("negativa"))).toBe("Negativa");
    expect(naturezaDe(c("positiva_efeito_negativa"))).toBe("Positiva com efeito de negativa");
    expect(naturezaDe(c(null))).toBeNull();
    expect(naturezaDe(null)).toBeNull();
  });

  it("os números e a quebra do A renovar agora", () => {
    const n = numeros(EMPRESAS);
    expect([n.renovar, n["30dias"], n.emdia, n.exigidas, n.linhas, n.grave]).toEqual([4, 1, 4, 9, 11, true]);
    expect(quebraRenovar(n)).toBe("1 vencida · 1 sem registro · 2 até o protocolo");
  });

  it("o número escolhido: o da busca; sem busca, A renovar agora quando há o que renovar e nenhuma empresa no filtro", () => {
    const n = numeros(EMPRESAS);
    expect(situacaoEfetiva(undefined, false, n)).toBe("renovar");
    expect(situacaoEfetiva(undefined, true, n)).toBeNull();
    expect(situacaoEfetiva("todas", false, n)).toBeNull();
    expect(situacaoEfetiva("emdia", true, n)).toBe("emdia");
    expect(situacaoEfetiva("qualquer", false, numeros([empresa(4)]))).toBeNull();
  });

  it("o filtro da empresa: o consórcio traz as consorciadas, na ordem do servidor; a consorciada diz de qual consórcio", () => {
    expect(empresasDoFiltro(EMPRESAS, empresa(2)).map(e => e.entidade_id)).toEqual([1, 2, 3]);
    expect(empresasDoFiltro(EMPRESAS, empresa(3)).map(e => e.entidade_id)).toEqual([3]);
    expect(papelDe(empresa(3), EMPRESAS)).toBe("consorciada de Consórcio Via Leste");
    expect(papelDe(empresa(1), EMPRESAS)).toBe("própria");
  });

  it("o protocolo previsto hoje, ou amanhã, com as certidões a renovar de cada empresa", () => {
    expect(protocoloProximo(EMPRESAS, "2026-12-02")).toMatchObject({ quando: "hoje", lista: [{ tipos: ["Municipal", "FGTS"] }] });
    const amanha = protocoloProximo(EMPRESAS, "2026-12-09")!;
    expect(amanha.quando).toBe("amanhã");
    expect(amanha.lista.map(x => [x.e.entidade, x.tipos])).toEqual([["Consórcio Via Leste", ["Federal"]], ["Beta Construções Ltda", ["Municipal"]]]);
    expect(protocoloProximo(EMPRESAS, "2026-12-20")).toBeNull();
  });
});

describe("cobrança automática", () => {
  it("a que saiu diz quando, para quem e quantas; a que não saiu hoje diz a última e quantas ficaram sem cobrança", () => {
    expect(textoCobranca(PAINEL.cobranca, "2026-12-02", 4)).toMatchObject({
      falha: false, valor: "Hoje às 08:00", apoio: "para faturamento@… +1 · 4 certidões",
      titulo: "Para faturamento@exemplo.com.br e engenharia@exemplo.com.br",
    });
    expect(textoCobranca({ ultima: "2026-11-30T08:00", certidoes: 1, para: [], nao_enviada_hoje: true }, "2026-12-02", 1))
      .toEqual({ falha: true, valor: "Não enviada hoje", apoio: "última em 30/11 às 08:00 · 1 a renovar não foi cobrada hoje" });
    expect(textoCobranca({ ultima: null, certidoes: 0, para: [], nao_enviada_hoje: true }, "2026-12-02", 0)?.apoio).toBe("nenhuma enviada antes");
    // o dia foi marcado e nenhum e-mail ficou registrado
    expect(textoCobranca({ ultima: "2026-12-01T08:00", certidoes: 4, para: [], nao_enviada_hoje: false, nao_confirmada: "2026-12-02T08:05" }, "2026-12-02", 4))
      .toEqual({ falha: true, valor: "Não confirmada", apoio: "o e-mail de hoje às 08:05 pode não ter saído · última em 01/12 às 08:00" });
    expect(textoCobranca({ ultima: null, certidoes: 0, para: [], nao_enviada_hoje: false, nao_confirmada: "2026-12-01T08:05" }, "2026-12-02", 4)?.apoio)
      .toBe("o e-mail de 01/12 às 08:05 pode não ter saído");
    expect(textoCobranca(null, "2026-12-02", 3)).toBeNull();
    expect(textoCobranca({ ultima: null, certidoes: 0, para: [], nao_enviada_hoje: false }, "2026-12-02", 0)).toBeNull();
  });
});

describe("regularidade mensal", () => {
  it("os seis meses: anexada, aguardando o DP, a esperada que falta e o traço com o motivo", () => {
    const c = celulasRegularidade(empresa(1), "2026-12-02");
    expect(c.map(x => x.competencia)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(c.map(x => x.celula.estado)).toEqual(["sem", "sem", "anexada", "anexada", "faltando", "aguardando"]);
    expect(c[0].celula).toEqual({ estado: "sem", motivo: "antes do 1º PDF" });
    expect(regularidadesFaltando(EMPRESAS, "2026-12-02")).toBe(1);
    // depois do dia 10, novembro passa a ser esperado; sem ser a esperada do protocolo, fica "não cobrada"
    expect(celulasRegularidade(empresa(1), "2026-12-11")[5].celula).toEqual({ estado: "sem", motivo: "não cobrada" });
  });
});

describe("garantias", () => {
  const obra = (id: number) => PAINEL.contratos!.find(o => o.contrato_id === id)!;
  it("a pendência: vence em até 30 dias, sem apólice, não cobre a execução; o último registro vencido pede conferência", () => {
    expect(situacaoGarantia(obra(5), PAINEL.hoje)).toMatchObject({ pendente: true, selo: { texto: "Vence em 12 dias" }, cobre: { texto: "Sim" } });
    expect(situacaoGarantia(obra(6), PAINEL.hoje)).toMatchObject({ pendente: true, apolice: null, selo: null });
    expect(situacaoGarantia(obra(7), PAINEL.hoje)).toMatchObject({ pendente: true, cobre: { texto: "Não cobre", tom: "alerta" } });
    expect(situacaoGarantia(obra(8), PAINEL.hoje).pendente).toBe(false);
    const vencida: ObraDoc = { ...obra(8), garantia: { apolice: "AP-0003", vigencia_fim: "2026-11-01", dias: -31, origem: "contrato", situacao: "vencida" } };
    expect(situacaoGarantia(vencida, PAINEL.hoje)).toMatchObject({ pendente: true, conferir: true, selo: { texto: "A conferir" } });
  });

  it("a consorciada vê as obras do consórcio, com a nota de quem contratou", () => {
    expect(obrasDoFiltro(PAINEL.contratos!, empresa(3), EMPRESAS)).toEqual([{ o: obra(7), nota: "Garantia contratada pelo Consórcio Via Leste" }]);
    expect(obrasDoFiltro(PAINEL.contratos!, empresa(1), EMPRESAS).map(x => x.o.contrato_id)).toEqual([5, 6, 8]);
  });
});

describe("ZIP", () => {
  const c = (x: Partial<ConteudoZip>): ConteudoZip => ({ entidade_id: 1, entidade: "Construtora Alfa Ltda", vao: [], faltam: [], total: 0, falha: null, ...x });
  it("a prévia de cada empresa: completo, o que falta, o arquivo que sumiu e a empresa sem exigência", () => {
    expect(previaZip(c({ vao: ["federal", "fgts"], total: 2 }), "2026-12-02")).toEqual({ tom: "bom", texto: "2 de 2 vigentes em 02/12: completo" });
    expect(previaZip(c({ vao: ["federal"], total: 2, faltam: [{ chave: "fgts", motivo: "emitida_depois", validade: null }] }), "2026-12-02"))
      .toEqual({ tom: "alerta", texto: "1 de 2 vigentes em 02/12 · falta FGTS (emitida depois da data)" });
    expect(previaZip(c({ total: 1, falha: { motivo: "arquivo", chave: "trabalhista" } }), "2026-12-02"))
      .toEqual({ tom: "ruim", texto: "o arquivo da Trabalhista não foi encontrado no servidor" });
    expect(previaZip(c({ falha: { motivo: "nenhuma_exigida" } }), "2026-12-02")).toEqual({ tom: null, texto: "nenhuma certidão exigida" });
  });

  it("o resultado: o nome do arquivo (uma pasta ou várias) e um item por empresa", () => {
    const uma = resultadoZip([c({ vao: ["federal"], total: 1 })], "2026-12-02");
    expect(uma).toMatchObject({ tom: "bom", arquivo: "construtora-alfa-ltda_certidoes_2026-12-02.zip", incompletos: 0, semPasta: 0 });
    expect(uma.titulo).toBe("ZIP baixado (construtora-alfa-ltda_certidoes_2026-12-02.zip), com 1 pasta e todas as exigidas.");
    const varias = resultadoZip([
      c({ vao: ["federal"], total: 2, faltam: [{ chave: "fgts", motivo: "vencida", validade: "2026-11-30" }] }),
      c({ entidade_id: 3, entidade: "Beta Construções Ltda", total: 2, falha: { motivo: "nenhuma_vigente" } }),
      c({ entidade_id: 2, entidade: "Consórcio Via Leste", vao: ["fgts"], total: 1 }),
    ], "2026-12-02");
    expect(varias.arquivo).toBe("certidoes_2026-12-02.zip");
    expect(varias.titulo).toBe("ZIP baixado (certidoes_2026-12-02.zip), com 2 pastas. Confira antes de enviar ao órgão: 1 pasta incompleta e 1 empresa sem pasta.");
    expect(varias.itens.map(i => [i.tom, i.titulo])).toEqual([["alerta", "Pasta Construtora Alfa Ltda"], ["bom", "Pasta Consórcio Via Leste"], ["ruim", "Sem pasta:"]]);
    expect(varias.itens[2].texto).toBe("Beta Construções Ltda: nenhuma certidão vigente em 02/12/2026.");
    expect(resultadoZip([c({ falha: { motivo: "nenhuma_exigida" } })], "2026-12-02")).toMatchObject({ tom: "ruim", arquivo: null, titulo: "Nenhum ZIP gerado." });
  });
});

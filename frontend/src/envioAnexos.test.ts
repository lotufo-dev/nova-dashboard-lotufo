import { describe, expect, it } from "vitest";
import { contagem, fraseDaFalta, gruposDeAnexos } from "./envioAnexos";
import type { Envio, ItemCertidao } from "./NotasAEnviar";

// Issue #925: a lista unica dos anexos do e-mail da nota e a frase do botao travado.
const envio = (extra: Partial<Envio> = {}): Envio => ({
  chave: "c1:m10-m11", contrato_id: 1, obra: "Obra Própria", orgao: "Secretaria de Exemplo", familia: "sinfra", grupo: "SINFRA",
  a_pedido: false, medicao_ids: [10, 11], descricao: "12ª medição e reajuste", valor_centavos: 141288010, emitida_em: "2026-11-20",
  dias: 2, situacao: "pendente", aviso: null, protocolo_id: 7,
  notas: [{ numero: "2318", natureza: "execucao", municipio: "Cidade de Exemplo", valor_centavos: 118465040 },
    { numero: "2319", natureza: "reajuste", municipio: "Cidade de Exemplo", valor_centavos: 22822970 }],
  itens: [{ chave: "notas", rotulo: "Notas fiscais (2)", estado: "ok", sem_pdf: [] },
    { chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "ok", entidade_id: 1 },
    { chave: "regularidade:alfa", rotulo: "Regularidade mensal", estado: "falta", acao: "anexar_regularidade", entidade_id: 1,
      competencia: "2026-11-01", detalhe: "O DP ainda não enviou o arquivo de 11/2026" }],
  ...extra,
});
const CERTIDOES: ItemCertidao[] = [
  { entidade_id: 1, entidade: "Alfa", tipo: "CND Federal", situacao: "ok", validade: "2027-01-14", dias: 40 },
  { entidade_id: 1, entidade: "Alfa", tipo: "CND Municipal", situacao: "vencendo", validade: "2026-12-19", dias: 10 },
  { entidade_id: 1, entidade: "Alfa", tipo: "FGTS", situacao: "pendente", validade: null, dias: null, nunca_cadastrada: true },
];
const PREVIA = { anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" }, { nome: "Certidões Alfa.zip", tamanho: 2000, origem: "certidoes" },
  { nome: "Boletim de medição 12.pdf", tamanho: 655360, origem: "pecas" }, { nome: "Justificativa técnica.pdf", tamanho: 1024, origem: "anexo" }],
  links: [{ id: 4, nome: "Fotos da obra", url: "https://exemplo.sharepoint.com/x" }] };

describe("gruposDeAnexos", () => {
  it("agrupa em Notas fiscais, Certidões e Documentos, com a natureza da NF quando o envio mistura, o valor e a validade", () => {
    const g = gruposDeAnexos(envio(), CERTIDOES, PREVIA, [{ id: 3, nome: "Justificativa técnica.pdf", tamanho: 1024 }]);
    expect(g.map(x => x.titulo)).toEqual(["Notas fiscais", "Certidões", "Documentos"]);
    expect(g[0].linhas.map(l => [l.texto, l.valor, l.estado])).toEqual([["Nota 2318 · medição", 118465040, "ok"], ["Nota 2319 · reajuste", 22822970, "ok"]]);
    expect(g[1].linhas.map(l => [l.texto, l.apoio, l.estado])).toEqual([
      ["CND Federal", "vale até 14/01/2027", "ok"], ["CND Municipal", "vence 19/12/2026", "aviso"], ["FGTS", "não cadastrada", "falta"]]);
    // a certidao que falta se anexa na janela do anexo, sem sair da medicao; a linha leva a empresa e o tipo (Emitir)
    expect(g[1].linhas[2].acao).toEqual({ tipo: "certidao", entidadeId: 1, chave: null });
    expect(g[1].linhas[2].certidao).toEqual({ entidadeId: 1, chave: null, entidade: "Alfa", tipo: "FGTS" });
    // o boletim anexado entra com o tamanho; o documento complementar e o link se tiram do e-mail; a regularidade falta
    expect(g[2].linhas.map(l => [l.texto, l.estado, l.acao?.tipo ?? null])).toEqual([
      ["Boletim de medição 12.pdf", "ok", null], ["Justificativa técnica.pdf", "ok", "extra"], ["Fotos da obra", "ok", "link"],
      ["Regularidade mensal de novembro de 2026", "falta", "regularidade"]]);
    expect(g[2].linhas[0].apoio).toBe("PDF · 640 KB");
    expect(contagem(g.flatMap(x => x.linhas))).toEqual({ prontas: 7, total: 9 });
  });

  it("a nota sem PDF vira linha que falta, com o número e o caminho para o passo Notas", () => {
    const e = envio({ notas: [], itens: [{ chave: "notas", rotulo: "Notas fiscais (0)", estado: "falta",
      sem_pdf: [{ numero: "2318", natureza: "execucao", medicao_id: 10, valor_centavos: 100 }] }] });
    const [notas] = gruposDeAnexos(e, null, null);
    expect(notas.linhas).toEqual([expect.objectContaining({ texto: "Nota 2318", apoio: "falta o PDF", estado: "falta", acao: { tipo: "notas" } })]);
    expect(fraseDaFalta([notas], 1)).toEqual({ botao: "Falta o PDF da Nota 2318", saida: "Enviar sem ele, com justificativa" });
  });

  it("a FRC recusada trava (não é só falta) e a regularidade em dia diz o mês do arquivo", () => {
    const e = envio({ itens: [{ chave: "frc:10", rotulo: "FRC assinada", estado: "falta", bloqueia: true, detalhe: "FRC fora do cadastro", medicao_id: 10 },
      { chave: "regularidade:alfa", rotulo: "Regularidade mensal", estado: "ok", detalhe: "10/2026", entidade_id: 1 }] });
    const g = gruposDeAnexos(e, null, { anexos: [{ nome: "Regularidade mensal - Alfa - 10-2026.pdf", tamanho: 2048, origem: "regularidade" }] });
    expect(g[0].linhas.find(l => l.chave === "frc:10")).toEqual(expect.objectContaining({ estado: "vencida", apoio: "FRC fora do cadastro" }));
    expect(g.at(-1)!.linhas).toEqual([expect.objectContaining({ texto: "Regularidade mensal de outubro de 2026", apoio: "PDF · 2 KB", estado: "ok" })]);
  });
});

describe("fraseDaFalta", () => {
  it("um documento: diz qual e a saída concorda com ele", () => {
    expect(fraseDaFalta(gruposDeAnexos(envio(), null, null), 1))
      .toEqual({ botao: "Falta a regularidade de novembro", saida: "Enviar sem ela, com justificativa" });
  });
  it("mais de um: a contagem", () => {
    expect(fraseDaFalta(gruposDeAnexos(envio(), CERTIDOES, null), 2)).toEqual({ botao: "Faltam 2 documentos", saida: "Enviar sem eles, com justificativa" });
  });
  it("o servidor conta mais do que a lista mostra: a frase não diz menos do que falta (segunda revisão)", () => {
    expect(fraseDaFalta(gruposDeAnexos(envio(), null, null), 2)).toEqual({ botao: "Faltam 2 itens", saida: "Enviar sem eles, com justificativa" });
  });
  it("sem documento faltando, a pendência do servidor (a outra metade fora do e-mail, p. ex.)", () => {
    const e = envio({ itens: [] });
    expect(fraseDaFalta(gruposDeAnexos(e, null, null), 1)).toEqual({ botao: "1 pendência no envio", saida: "Enviar com justificativa" });
  });
});

describe("certidão vencida e falta pelo resumo do envio", () => {
  it("a vencida diz quando venceu e se anexa na janela; sem o checklist, a do resumo vai para a janela da empresa", () => {
    const vencida: ItemCertidao[] = [{ entidade_id: 1, entidade: "Alfa", tipo: "CND Federal", chave: "cnd_federal", situacao: "pendente",
      validade: "2026-11-20", dias: -5 }];
    const [, certs] = gruposDeAnexos(envio(), vencida, null);
    expect(certs.linhas[0]).toEqual(expect.objectContaining({ apoio: "venceu em 20/11/2026", estado: "vencida",
      acao: { tipo: "certidao", entidadeId: 1, chave: "cnd_federal" } }));
    const semChecklist = envio({ itens: [{ chave: "certidoes:alfa", rotulo: "Certidões Alfa (5)", estado: "vencida", entidade_id: 1 }] });
    expect(gruposDeAnexos(semChecklist, null, null).find(g => g.titulo === "Certidões")!.linhas[0].acao).toEqual({ tipo: "certidao", entidadeId: 1, chave: null });
  });
});

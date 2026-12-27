import { describe, expect, it } from "vitest";
import { contagem, faltasDoEnvio, fichasDoEmail, gruposDeAnexos, type CertidaoOferecida } from "./envioAnexos";
import type { Envio, ItemCertidao } from "./NotasAEnviar";

// Issue #925: a lista unica dos anexos do e-mail da nota. Issue #956: as certidoes pela escolha do envio.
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

  it("a folha de um mês anterior que vai no lugar da pedida aparece na linha do que falta", () => {
    const item = { ...envio().itens[2], vai: "2026-10" };
    const [documentos] = gruposDeAnexos(envio({ notas: [], itens: [item] }), null, null).slice(-1);
    expect(documentos.linhas.map(l => [l.texto, l.apoio, l.estado, l.acao?.tipo])).toEqual([
      ["Regularidade mensal de novembro de 2026", "vai a de outubro de 2026", "falta", "regularidade"]]);
  });

  it("a nota sem PDF vira linha que falta, com o número e o caminho para o passo Notas", () => {
    const e = envio({ notas: [], itens: [{ chave: "notas", rotulo: "Notas fiscais (0)", estado: "falta",
      sem_pdf: [{ numero: "2318", natureza: "execucao", medicao_id: 10, valor_centavos: 100 }] }] });
    const [notas] = gruposDeAnexos(e, null, null);
    expect(notas.linhas).toEqual([expect.objectContaining({ texto: "Nota 2318", apoio: "falta o PDF", estado: "falta", acao: { tipo: "notas" } })]);
  });

  it("a nota cancelada diz que falta a nova, sem oferecer anexar o PDF dela, que seria recusado", () => {
    const e = envio({ notas: [], itens: [{ chave: "notas", rotulo: "Notas fiscais (0)", estado: "falta",
      sem_pdf: [{ numero: "3106", natureza: "execucao", medicao_id: 10, valor_centavos: 100, cancelada: true }] }] });
    const [linha] = gruposDeAnexos(e, null, null)[0].linhas;
    expect([linha.texto, linha.apoio, linha.estado, linha.acao]).toEqual(["Nota 3106", "cancelada: falta a nova", "falta", undefined]);
  });

  it("a nota ligada cujo PDF não vai aparece ao lado das que vão, com o número e o caminho para o passo Notas", () => {
    const e = envio({ itens: [{ chave: "notas", rotulo: "Notas fiscais (2)", estado: "falta",
      sem_pdf: [{ numero: "2320", natureza: "execucao", medicao_id: 10, valor_centavos: 100 }] }] });
    const [notas] = gruposDeAnexos(e, null, null);
    expect(notas.linhas.map(l => [l.texto, l.apoio ?? null, l.estado, l.acao?.tipo ?? null])).toEqual([
      ["Nota 2318 · medição", "Cidade de Exemplo", "ok", null], ["Nota 2319 · reajuste", "Cidade de Exemplo", "ok", null],
      ["Nota 2320 · medição", "falta o PDF", "falta", "notas"]]);
  });

  it("o PDF de nota sem leitura aparece como o que falta, com o nome do arquivo e o caminho para o passo Notas", () => {
    const e = envio({ itens: [{ chave: "notas", rotulo: "Notas fiscais (2)", estado: "falta", sem_pdf: [],
      sem_leitura: [{ arquivo: "NFS nova.pdf", natureza: "execucao", medicao_id: 10 }] }] });
    const [notas] = gruposDeAnexos(e, null, null);
    expect(notas.linhas.map(l => [l.texto, l.apoio ?? null, l.estado, l.acao?.tipo ?? null])).toEqual([
      ["Nota 2318 · medição", "Cidade de Exemplo", "ok", null], ["Nota 2319 · reajuste", "Cidade de Exemplo", "ok", null],
      ["NFS nova.pdf · medição", "sem leitura, fora do e-mail", "falta", "notas"]]);
    // o PDF já está anexado: o botão não pode dizer "Anexar"
    expect(notas.linhas[2].acao).toEqual({ tipo: "notas", rotulo: "Informar dados" });
  });

  it("o PDF sem leitura já dito de outra empresa do consórcio pede o original dela, e não os dados", () => {
    const e = envio({ itens: [{ chave: "notas", rotulo: "Notas fiscais (2)", estado: "falta", sem_pdf: [],
      sem_leitura: [{ arquivo: "NFS parceira.pdf", natureza: "execucao", medicao_id: 10, outra_empresa: true }] }] });
    const linha = gruposDeAnexos(e, null, null)[0].linhas[2];
    expect([linha.texto, linha.apoio, linha.acao]).toEqual(["NFS parceira.pdf · medição", "de outra empresa, sem leitura: falta o PDF original", { tipo: "notas" }]);
  });

  it("a FRC recusada trava (não é só falta) e a regularidade em dia diz o mês do arquivo", () => {
    const e = envio({ itens: [{ chave: "frc:10", rotulo: "FRC assinada", estado: "falta", bloqueia: true, detalhe: "FRC fora do cadastro", medicao_id: 10 },
      { chave: "regularidade:alfa", rotulo: "Regularidade mensal", estado: "ok", detalhe: "10/2026", entidade_id: 1 }] });
    const g = gruposDeAnexos(e, null, { anexos: [{ nome: "Regularidade mensal - Alfa - 10-2026.pdf", tamanho: 2048, origem: "regularidade" }] });
    expect(g[0].linhas.find(l => l.chave === "frc:10")).toEqual(expect.objectContaining({ estado: "vencida", apoio: "FRC fora do cadastro" }));
    expect(g.at(-1)!.linhas).toEqual([expect.objectContaining({ texto: "Regularidade mensal de outubro de 2026", apoio: "PDF · 2 KB", estado: "ok" })]);
  });
});

describe("certidões pela escolha do envio (issue #956)", () => {
  const of = (extra: Partial<CertidaoOferecida>): CertidaoOferecida => ({ chave: "1:federal", entidade_id: 1, entidade: "Alfa",
    tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok", certidao_id: 11, emissao: "2026-09-01",
    validade: "2027-01-14", marcada: true, ...extra });
  it("a marcada vai com a validade, a vencida em alerta com o Anexar, a exigida desmarcada falta e a não exigida desmarcada fica fora", () => {
    const oferecidas = [
      of({}),
      of({ chave: "1:municipal", tipo: "municipal", rotulo: "CND Municipal", situacao: "vencida", validade: "2026-11-20" }),
      of({ chave: "1:fgts", tipo: "fgts", rotulo: "CRF FGTS", marcada: false }),
      of({ chave: "1:trabalhista", tipo: "trabalhista", rotulo: "CNDT", certidao_id: null, emissao: null, validade: null, marcada: false }),
      of({ chave: "1:falencia", tipo: "falencia", rotulo: "Falência", exigida: false, marcada: false }),
    ];
    // o checklist do contrato perde para a escolha, quando ela existe
    const certs = gruposDeAnexos(envio(), CERTIDOES, null, [], oferecidas).find(g => g.titulo === "Certidões")!;
    expect(certs.linhas.map(l => [l.texto, l.apoio, l.estado, l.acao ?? null])).toEqual([
      ["CND Federal", "vale até 14/01/2027", "ok", null],
      ["CND Municipal", "venceu em 20/11/2026", "vencida", { tipo: "certidao", entidadeId: 1, chave: "municipal" }],
      ["CRF FGTS", "fora do envio", "falta", null],
      ["CNDT", "não cadastrada", "falta", { tipo: "certidao", entidadeId: 1, chave: "trabalhista" }],
    ]);
    expect(certs.linhas[0].certidao).toEqual({ entidadeId: 1, chave: "federal", entidade: "Alfa", tipo: "CND Federal" });
  });
  it("sem a escolha (lista vazia), o checklist do contrato", () => {
    const certs = gruposDeAnexos(envio(), CERTIDOES, null, [], []).find(g => g.titulo === "Certidões")!;
    expect(certs.linhas.map(l => l.texto)).toEqual(["CND Federal", "CND Municipal", "FGTS"]);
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

// Issue #997: os anexos dentro do e-mail (uma ficha por arquivo da previa) e, ao lado, so' o que falta
describe("fichas do e-mail e o que falta", () => {
  it("uma ficha por arquivo da prévia, na ordem do servidor, com tipo e tamanho; o link no fim; o remover só no complementar e no link", () => {
    const f = fichasDoEmail({ ...PREVIA, anexos: [...PREVIA.anexos, { nome: "Regularidade mensal - Alfa - 11-2026.pdf", tamanho: 2048, origem: "regularidade" }] },
      [{ id: 3, nome: "Justificativa técnica.pdf", tamanho: 1024 }]);
    expect(f.map(x => [x.nome, x.icone, x.origem ?? null, x.acao ?? null])).toEqual([
      ["NFS 2318.pdf", "documento", "nota", null], ["Certidões Alfa.zip", "pasta", "certidoes", null],
      ["Boletim de medição 12.pdf", "documento", "pecas", null], ["Justificativa técnica.pdf", "documento", "anexo", { tipo: "extra", id: 3 }],
      ["Regularidade mensal - Alfa - 11-2026.pdf", "documento", "regularidade", null],
      ["Fotos da obra", "externo", null, { tipo: "link", id: 4 }]]);
    expect(f[1].detalhe).toMatch(/^ZIP · /);
    expect(f[5]).toEqual(expect.objectContaining({ url: "https://exemplo.sharepoint.com/x", detalhe: "link do OneDrive" }));
  });
  it("o que falta deixa de fora o que vai e a certidão da escolha (ela aparece uma vez só, na escolha); a exigida não cadastrada fica", () => {
    const of = (extra: Partial<CertidaoOferecida>): CertidaoOferecida => ({ chave: "1:federal", entidade_id: 1, entidade: "Alfa",
      tipo: "federal", rotulo: "CND Federal", exigida: true, situacao: "ok", certidao_id: 11, emissao: "2026-09-01",
      validade: "2027-01-14", marcada: true, ...extra });
    const oferecidas = [of({}), of({ chave: "1:municipal", tipo: "municipal", rotulo: "CND Municipal", situacao: "vencida", validade: "2026-11-20" }),
      of({ chave: "1:fgts", tipo: "fgts", rotulo: "CRF FGTS", marcada: false }),
      of({ chave: "1:trabalhista", tipo: "trabalhista", rotulo: "CNDT", certidao_id: null, emissao: null, validade: null, marcada: false })];
    const linhas = gruposDeAnexos(envio(), null, PREVIA, [], oferecidas).flatMap(g => g.linhas);
    expect(faltasDoEnvio(linhas).map(l => [l.texto, l.apoio])).toEqual([
      ["CNDT", "não cadastrada"], ["Regularidade mensal de novembro de 2026", null]]);
    // sem a escolha (o checklist do contrato), a certidão que falta ou venceu continua no que falta
    expect(faltasDoEnvio(gruposDeAnexos(envio(), CERTIDOES, null).flatMap(g => g.linhas)).map(l => l.texto))
      .toEqual(["FGTS", "Regularidade mensal de novembro de 2026"]);
  });
});
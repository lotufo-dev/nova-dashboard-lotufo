import { describe, expect, it } from "vitest";
import { buscaDoFinanceiroAntigo, buscaDosAvisos, caminhoDe, hrefDe, mesDaBusca, origemPara, parseRota, substituir, type Rota } from "./rota";

describe("rota", () => {
  it("toda rota tem um caminho canônico e volta igual", () => {
    const rotas: Rota[] = [
      { tela: "inicio" }, { tela: "medicoes" }, { tela: "medicoes", aba: "mes" }, { tela: "medicoes", aba: "12-meses" },
      { tela: "financeiro" }, { tela: "financeiro", aba: "fechamento" }, { tela: "obras" },
      { tela: "obras", aba: "todas" }, { tela: "obras", aba: "andamento" }, { tela: "obras", aba: "qdop" },
      { tela: "contratante", chave: "sinfra" }, { tela: "contratante", chave: "pref-cuiaba" },
      { tela: "documentos" }, { tela: "admin" }, { tela: "conta" }, { tela: "avisos" }, { tela: "siga" },
      { tela: "siga-processo", id: 21 },
      { tela: "obra", id: 7, aba: "ficha" },
      { tela: "medicao", obra: 7, id: 723 },
      { tela: "obra", id: 7, aba: "documentos" },
      { tela: "obra", id: 12, aba: "reajuste" },
      { tela: "obra", id: 12, aba: "prazos" },
      { tela: "obra", id: 12, aba: "contrato" },
      { tela: "admin", aba: "conferencia" }, { tela: "admin", aba: "usuarios" }, { tela: "admin", aba: "auditoria" }, { tela: "admin", aba: "cadastro" },
      { tela: "admin", aba: "envios" },
      { tela: "notas-envio", id: 55 },
      { tela: "documentos-empresa", id: 3 }, { tela: "documentos-empresa", id: 3, aba: "regularidade" },
      { tela: "documentos-empresa", id: 3, aba: "garantia" },
      { tela: "medicoes" },
    ];
    for (const r of rotas) expect(parseRota(caminhoDe(r))).toEqual(r);
  });

  it("a página do processo do SIGA (04/12/2026): /siga/processos/:id, só com id válido", () => {
    expect(caminhoDe({ tela: "siga-processo", id: 21 })).toBe("/siga/processos/21");
    expect(parseRota("/siga/processos/21")).toEqual({ tela: "siga-processo", id: 21 });
    expect(parseRota("/siga/processos/abc").tela).not.toBe("siga-processo");
    expect(parseRota("/siga/processos/0").tela).not.toBe("siga-processo");
    expect(parseRota("/siga/processos").tela).not.toBe("siga-processo");
  });

  it("a empresa em Documentos tem endereço e cada aba tem o seu; a aba padrão não entra na URL (#161)", () => {
    expect(caminhoDe({ tela: "documentos-empresa", id: 3 })).toBe("/documentos/3");
    expect(caminhoDe({ tela: "documentos-empresa", id: 3, aba: "certidoes" })).toBe("/documentos/3");
    expect(caminhoDe({ tela: "documentos-empresa", id: 3, aba: "garantia" })).toBe("/documentos/3/garantia");
    expect(parseRota("/documentos/3/certidoes")).toEqual({ tela: "documentos-empresa", id: 3 });
    expect(parseRota("/documentos/abc")).toEqual({ tela: "raiz" });
    expect(parseRota("/documentos/3/outra")).toEqual({ tela: "raiz" });
    expect(parseRota("/documentos/3/garantia/x")).toEqual({ tela: "raiz" });
  });

  it("os caminhos antigos abrem a tela nova (o App troca a URL pela canônica)", () => {
    expect(parseRota("/contratos")).toEqual({ tela: "obras" });
    expect(parseRota("/contratos/7")).toEqual({ tela: "obra", id: 7, aba: "ficha" });
    expect(parseRota("/contratos/7/prazos")).toEqual({ tela: "obra", id: 7, aba: "prazos" });
    // #805: o Resumo da Carteira (os totais por contratante) e' a vista "Por contratante", a entrada de Obras
    expect(parseRota("/diretoria")).toEqual({ tela: "obras" });
    expect(parseRota("/painel")).toEqual({ tela: "obras" });
    expect(parseRota("/certidoes")).toEqual({ tela: "documentos" });
    expect(caminhoDe(parseRota("/contratos/7/prazos"))).toBe("/obras/7/prazos");
  });

  it("a Carteira saiu (#748): os links antigos abrem o Fechamento ou a vista de Obras que a absorveu", () => {
    expect(parseRota("/carteira")).toEqual({ tela: "obras" });
    expect(parseRota("/carteira/resumo")).toEqual({ tela: "obras" });
    expect(parseRota("/carteira/qdop")).toEqual({ tela: "obras", aba: "qdop" });
    expect(parseRota("/carteira/producao")).toEqual({ tela: "financeiro", aba: "fechamento" });
    expect(parseRota("/carteira/custo")).toEqual({ tela: "obras" });
    expect(caminhoDe(parseRota("/carteira/qdop"))).toBe("/obras/qdop");
    expect(parseRota("/obras/x")).toEqual({ tela: "raiz" });
  });

  it("Obras em níveis (#805): as quatro vistas, a página do contratante e os endereços de antes", () => {
    expect(caminhoDe({ tela: "obras" })).toBe("/obras");                                  // "Por contratante", a entrada
    expect(caminhoDe({ tela: "obras", aba: "todas" })).toBe("/obras/todas");
    expect(caminhoDe({ tela: "obras", aba: "andamento" })).toBe("/obras/andamento");
    expect(caminhoDe({ tela: "contratante", chave: "sinfra" })).toBe("/obras/contratante/sinfra");
    expect(parseRota("/obras/contratante/pref-cuiaba")).toEqual({ tela: "contratante", chave: "pref-cuiaba" });
    // a Posição era a tabela de todas as obras; o Resumo, os totais por contratante
    expect(parseRota("/obras/posicao")).toEqual({ tela: "obras", aba: "todas" });
    expect(caminhoDe(parseRota("/obras/posicao"))).toBe("/obras/todas");
    expect(parseRota("/obras/resumo")).toEqual({ tela: "obras" });
    // sem chave, com chave que não é chave ou com sobra no caminho: caminho desconhecido
    for (const c of ["/obras/contratante", "/obras/contratante/", "/obras/contratante/a%20b", "/obras/contratante/sinfra/x", "/obras/todas/x"]) {
      expect(parseRota(c)).toEqual({ tela: "raiz" });
    }
    // a página do contratante não é detalhe com origem: a obra aberta a partir dela guarda a página como origem
    expect(origemPara({ tela: "contratante", chave: "sinfra" }, "/obras/contratante/sinfra", { tela: "obra", id: 7, aba: "ficha" }, undefined))
      .toEqual({ tela: "contratante", href: "/obras/contratante/sinfra" });
  });

  it("as telas que saíram no bloco 9 caem na entrada do perfil", () => {
    expect(parseRota("/sugestoes")).toEqual({ tela: "raiz" });
    expect(parseRota("/engenharia")).toEqual({ tela: "raiz" });
  });

  it("links antigos das abas abrem a seção que as absorveu", () => {
    expect(parseRota("/contratos/7/protocolo")).toEqual({ tela: "obra", id: 7, aba: "medicoes" });
    expect(parseRota("/contratos/7/cronograma")).toEqual({ tela: "obra", id: 7, aba: "contrato" });
    expect(parseRota("/obras/7/aditivos")).toEqual({ tela: "obra", id: 7, aba: "contrato" });
    // a aba Notas saiu: as notas moram na medicao e na coluna Notas das medicoes da obra
    expect(caminhoDe(parseRota("/contratos/7/notas"))).toBe("/obras/7/medicoes");
  });

  it("a aba padrão (da obra, da Carteira) não entra na URL; filtros e seção entram", () => {
    expect(caminhoDe({ tela: "obra", id: 7, aba: "ficha" })).toBe("/obras/7");
    expect(caminhoDe({ tela: "obra", id: 7, aba: "medicoes" })).toBe("/obras/7/medicoes");
    expect(parseRota("/obras/7")).toEqual({ tela: "obra", id: 7, aba: "ficha" });
    expect(parseRota("/obras/7/medicoes")).toEqual({ tela: "obra", id: 7, aba: "medicoes" });
    expect(caminhoDe({ tela: "obras", aba: "contratantes" })).toBe("/obras");
    expect(parseRota("/obras/contratantes")).toEqual({ tela: "obras" });
    expect(caminhoDe({ tela: "obras", aba: "qdop" })).toBe("/obras/qdop");
    expect(parseRota("/admin/saude")).toEqual({ tela: "admin" });
    // os enderecos de antes da Administracao no kit (03/12/2026) abrem a aba de hoje
    expect(parseRota("/admin/monitoramento")).toEqual({ tela: "admin" });
    expect(parseRota("/admin/reconciliacao")).toEqual({ tela: "admin", aba: "conferencia" });
    expect(parseRota("/admin/pendencias")).toEqual({ tela: "admin", aba: "cadastro" });
    expect(caminhoDe({ tela: "admin", aba: "monitoramento" })).toBe("/admin");
    expect(caminhoDe({ tela: "admin", aba: "envios" })).toBe("/admin/envios");
    expect(hrefDe({ tela: "documentos" }, { pendentes: "1", vazio: "" }, "emp-3")).toBe("/documentos?pendentes=1#emp-3");
    expect(hrefDe({ tela: "avisos" }, { familia: "prazo", obra: "7" })).toBe("/avisos?familia=prazo&obra=7");
  });

  it("Medições abre na fila de trabalho; Iniciar medição e Em andamento levam a ela (#643, #805)", () => {
    expect(caminhoDe({ tela: "medicoes" })).toBe("/medicoes");
    expect(parseRota("/medicoes")).toEqual({ tela: "medicoes" });
    expect(parseRota("/medicoes/iniciar")).toEqual({ tela: "medicoes" });
    expect(parseRota("/medicoes/em-andamento")).toEqual({ tela: "medicoes" });
    for (const c of ["/medicoes/x", "/medicoes/enviar-nota/1", "/medicoes/em-andamento/1", "/medicoes/quadro/1"]) expect(parseRota(c)).toEqual({ tela: "raiz" });
  });

  it("as três vistas de Medições têm endereço; o Quadro do mês e o Resumo das medições abrem o Mês (#925)", () => {
    expect(parseRota("/medicoes/mes")).toEqual({ tela: "medicoes", aba: "mes" });
    expect(parseRota("/medicoes/12-meses")).toEqual({ tela: "medicoes", aba: "12-meses" });
    expect(caminhoDe({ tela: "medicoes", aba: "mes" })).toBe("/medicoes/mes");
    expect(caminhoDe({ tela: "medicoes", aba: "12-meses" })).toBe("/medicoes/12-meses");
    expect(parseRota("/medicoes/quadro")).toEqual({ tela: "medicoes", aba: "mes" });
    expect(parseRota("/resumo-medicoes")).toEqual({ tela: "medicoes", aba: "mes" });
    expect(parseRota("/medicoes/anteriores")).toEqual({ tela: "medicoes" });
    expect(parseRota("/medicoes/fila")).toEqual({ tela: "medicoes" });
    expect(caminhoDe({ tela: "medicoes", aba: "fila" })).toBe("/medicoes");
    // a competência vai na busca
    expect(hrefDe({ tela: "medicoes", aba: "mes" }, { competencia: "2026-09" })).toBe("/medicoes/mes?competencia=2026-09");
  });

  it("as abas antigas de Medições levam à fila", () => {
    for (const a of ["resumo", "sem-medicao", "planilha-gerada", "planilha-enviada", "boletim-recebido", "faturamento",
      "aguardando-nota", "enviar-nota", "aguardando-pagamento"]) {
      expect(parseRota(`/medicoes/${a}`)).toEqual({ tela: "medicoes" });
    }
  });

  it("as telas Notas antigas abrem o quadro; o envio de um protocolo continua", () => {
    expect(parseRota("/notas")).toEqual({ tela: "medicoes" });
    expect(parseRota("/notas/aguardando")).toEqual({ tela: "medicoes" });
    expect(caminhoDe({ tela: "notas-envio", id: 55 })).toBe("/notas/envio/55");
    for (const c of ["/notas/envio", "/notas/envio/abc", "/notas/x", "/notas/envio/5/x"]) expect(parseRota(c)).toEqual({ tela: "raiz" });
  });

  it("caminho desconhecido vira raiz, nunca uma obra inventada", () => {
    for (const c of ["/", "/nada", "/obras/abc", "/contratos/0", "/obras/1e3",
                     "/obras/9007199254740993",   // acima do inteiro seguro: arredondaria
                     "/obras/7/outra", "/obras/7/toString", "/contratos/7/protocolo/x", "/painel/x", "/carteira/x", "/admin/x"]) {
      expect(parseRota(c)).toEqual({ tela: "raiz" });
    }
  });

  it("o detalhe guarda de onde se veio; trocar de aba mantém a origem; o menu não guarda", () => {
    const obra: Rota = { tela: "obra", id: 7, aba: "medicoes" };
    const vinda = origemPara({ tela: "medicoes" }, "/medicoes?obra=7", obra, undefined);
    expect(vinda).toEqual({ tela: "medicoes", href: "/medicoes?obra=7" });
    expect(origemPara(obra, "/obras/7", { tela: "obra", id: 7, aba: "prazos" }, vinda)).toEqual(vinda);
    expect(origemPara(obra, "/obras/7", { tela: "documentos" }, vinda)).toBeUndefined();
  });

  it("/avisos é a página Avisos; o endereço de antes (/obras?avisos=1) leva para ela com os filtros equivalentes (#805)", () => {
    expect(parseRota("/avisos")).toEqual({ tela: "avisos" });
    expect(caminhoDe({ tela: "avisos" })).toBe("/avisos");
    // `c=todas` era o padrão; `avisos`, `nivel`, `agrupar` e os filtros da lista de Obras ficam para trás
    expect(buscaDosAvisos({ c: "todas", avisos: "1" })).toEqual({});
    expect(buscaDosAvisos({ c: "todas", avisos: "1", obra: "7", familia: "prazos", nivel: "critico", agrupar: "obra", q: "granito" }))
      .toEqual({ familia: "prazos", obra: "7" });
    // o contratante do link continua valendo, também no `?orgao=` mais antigo
    expect(buscaDosAvisos({ c: "SINFRA", avisos: "1" })).toEqual({ c: "SINFRA" });
    expect(buscaDosAvisos({ orgao: "SINFRA - SUEF II", avisos: "1" })).toEqual({ c: "SINFRA - SUEF II" });
    window.history.replaceState(null, "", "/obras?c=todas&avisos=1&obra=7#x");
    substituir({ tela: "avisos" }, { busca: buscaDosAvisos({ c: "todas", avisos: "1", obra: "7" }) });
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe("/avisos?obra=7#x");
    window.history.replaceState(null, "", "/contratos?q=x");
    substituir({ tela: "obras" });
    expect(window.location.pathname + window.location.search).toBe("/obras?q=x");
  });
});

// Licitações (#908): a Triagem em "/licitacoes" (a página padrão da área) e as Favoritas em "/licitacoes/favoritas".
describe("rota: as páginas de Licitações (#908)", () => {
  it("cada página tem um caminho canônico e volta igual", () => {
    expect(caminhoDe({ tela: "licitacoes" })).toBe("/licitacoes");
    expect(caminhoDe({ tela: "licitacoes-favoritas" })).toBe("/licitacoes/favoritas");
    expect(parseRota("/licitacoes")).toEqual({ tela: "licitacoes" });
    expect(parseRota("/licitacoes/favoritas")).toEqual({ tela: "licitacoes-favoritas" });
    for (const r of [{ tela: "licitacoes" }, { tela: "licitacoes-favoritas" }] as Rota[]) expect(parseRota(caminhoDe(r))).toEqual(r);
  });

  it("Todas e Grande vulto (fatia 3 da #906): dois endereços; as formas por extenso abrem e viram a canônica", () => {
    expect(caminhoDe({ tela: "licitacoes-todas" })).toBe("/licitacoes/todas");
    expect(caminhoDe({ tela: "licitacoes-todas", vista: "novas" })).toBe("/licitacoes/todas");
    expect(caminhoDe({ tela: "licitacoes-todas", vista: "grande-vulto" })).toBe("/licitacoes/grande-vulto");
    expect(parseRota("/licitacoes/todas")).toEqual({ tela: "licitacoes-todas" });
    expect(parseRota("/licitacoes/grande-vulto")).toEqual({ tela: "licitacoes-todas", vista: "grande-vulto" });
    expect(parseRota("/licitacoes/todas/grande-vulto")).toEqual({ tela: "licitacoes-todas", vista: "grande-vulto" });
    expect(parseRota("/licitacoes/todas/novas")).toEqual({ tela: "licitacoes-todas" });
    expect(parseRota("/licitacoes/todas/outra")).toEqual({ tela: "raiz" });
    expect(parseRota("/licitacoes/grande-vulto/x")).toEqual({ tela: "raiz" });
  });

  it("Resultados e Fontes (fatia 4 da #906): um endereço cada", () => {
    for (const [tela, caminho] of [["licitacoes-resultados", "/licitacoes/resultados"], ["licitacoes-fontes", "/licitacoes/fontes"]] as const) {
      expect(caminhoDe({ tela })).toBe(caminho);
      expect(parseRota(caminho)).toEqual({ tela });
    }
    expect(parseRota("/licitacoes/fontes/x")).toEqual({ tela: "raiz" });
  });

  it("a página padrão por extenso (/licitacoes/triagem) abre a Triagem, e a URL vira a canônica", () => {
    expect(parseRota("/licitacoes/triagem")).toEqual({ tela: "licitacoes" });
    expect(caminhoDe(parseRota("/licitacoes/triagem"))).toBe("/licitacoes");
  });

  it("caminho desconhecido dentro de Licitações vira raiz", () => {
    for (const c of ["/licitacoes/outra", "/licitacoes/favoritas/x", "/licitacoes/triagem/x", "/licitacoes-favoritas", "/favoritas",
      "/licitacoes/quadro", "/licitacoes/calendario", "/licitacoes/favoritas/quadro/x", "/licitacoes/favoritas/calendario/2026-12"]) {
      expect(parseRota(c)).toEqual({ tela: "raiz" });
    }
  });

  // fatia 2 da #906: as Favoritas ganham o quadro e o calendário, cada um no próprio endereço; a lista é a padrão
  it("as vistas das Favoritas: o quadro e o calendário têm endereço próprio; a lista não entra na URL", () => {
    expect(parseRota("/licitacoes/favoritas/quadro")).toEqual({ tela: "licitacoes-favoritas", vista: "quadro" });
    expect(parseRota("/licitacoes/favoritas/calendario")).toEqual({ tela: "licitacoes-favoritas", vista: "calendario" });
    expect(caminhoDe({ tela: "licitacoes-favoritas", vista: "quadro" })).toBe("/licitacoes/favoritas/quadro");
    expect(caminhoDe({ tela: "licitacoes-favoritas", vista: "calendario" })).toBe("/licitacoes/favoritas/calendario");
    for (const r of [{ tela: "licitacoes-favoritas", vista: "quadro" }, { tela: "licitacoes-favoritas", vista: "calendario" }] as Rota[]) {
      expect(parseRota(caminhoDe(r))).toEqual(r);
    }
    // a lista por extenso abre a lista, e a URL vira a canônica
    expect(parseRota("/licitacoes/favoritas/lista")).toEqual({ tela: "licitacoes-favoritas" });
    expect(caminhoDe({ tela: "licitacoes-favoritas", vista: "lista" })).toBe("/licitacoes/favoritas");
    // o mês do calendário vai na busca
    expect(hrefDe({ tela: "licitacoes-favoritas", vista: "calendario" }, { mes: "2026-12" })).toBe("/licitacoes/favoritas/calendario?mes=2026-12");
  });

  it("o mês do calendário só vale no formato AAAA-MM; fora dele, o servidor mostra o mês de hoje", () => {
    expect(mesDaBusca({ mes: "2026-12" })).toBe("2026-12");
    expect(mesDaBusca({ mes: "2027-01" })).toBe("2027-01");
    for (const mes of ["", "2026-13", "2026-00", "2026-1", "26-12", "1999-12", "2026-12-01", "dezembro", "2026-12&x=1"]) expect(mesDaBusca({ mes })).toBe("");
    expect(mesDaBusca({})).toBe("");
  });
});

// As rotas que nasceram com o menu em áreas (#814): A receber, as três páginas de Documentos e as abas do contratante.
describe("rota: as páginas novas do menu em áreas (#814)", () => {
  it("cada rota nova tem um caminho canônico e volta igual", () => {
    const rotas: Rota[] = [
      { tela: "financeiro" },
      { tela: "documentos" }, { tela: "documentos", pagina: "regularidade" }, { tela: "documentos", pagina: "garantias" },
      { tela: "contratante", chave: "sinfra", aba: "medicoes" }, { tela: "contratante", chave: "sinfra", aba: "a-receber" },
      { tela: "contratante", chave: "sinfra", aba: "siga" }, { tela: "contratante", chave: "pref-cuiaba", aba: "avisos" },
    ];
    for (const r of rotas) expect(parseRota(caminhoDe(r))).toEqual(r);
  });

  it("o Financeiro (docs/adr/0023): o Em aberto é /financeiro e o Fechamento /financeiro/fechamento; o resto vai na busca", () => {
    expect(parseRota("/financeiro")).toEqual({ tela: "financeiro" });
    expect(parseRota("/financeiro/em-aberto")).toEqual({ tela: "financeiro" });
    expect(parseRota("/financeiro/fechamento")).toEqual({ tela: "financeiro", aba: "fechamento" });
    expect(caminhoDe({ tela: "financeiro", aba: "em-aberto" })).toBe("/financeiro");
    expect(hrefDe({ tela: "financeiro" }, { contratante: "sinfra" })).toBe("/financeiro?contratante=sinfra");
    expect(hrefDe({ tela: "financeiro", aba: "fechamento" }, { vista: "comparar", ano: "2025" })).toBe("/financeiro/fechamento?vista=comparar&ano=2025");
    expect(parseRota("/financeiro/x")).toEqual({ tela: "raiz" });
    expect(parseRota("/a-receber/x")).toEqual({ tela: "raiz" });
    expect(parseRota("/fechamento/x")).toEqual({ tela: "raiz" });
  });

  it("os endereços de antes abrem a aba que ficou no lugar, com a vista na busca", () => {
    expect(parseRota("/a-receber")).toEqual({ tela: "financeiro" });
    for (const c of ["/fechamento", "/fechamento/meses", "/fechamento/comparacao", "/fechamento/contratantes"]) {
      expect(parseRota(c), c).toEqual({ tela: "financeiro", aba: "fechamento" });
    }
    expect(parseRota("/obras/contratante/sinfra/a-receber")).toEqual({ tela: "contratante", chave: "sinfra", aba: "a-receber" });
    // a busca com que o App troca a URL pela canônica
    expect(buscaDoFinanceiroAntigo("/a-receber", { contratante: "sinfra" })).toEqual({ contratante: "sinfra" });
    expect(buscaDoFinanceiroAntigo("/fechamento", { ano: "2025" })).toEqual({ ano: "2025" });
    expect(buscaDoFinanceiroAntigo("/fechamento/meses", {})).toEqual({});
    expect(buscaDoFinanceiroAntigo("/fechamento/comparacao", { ano: "2025" })).toEqual({ ano: "2025", vista: "comparar" });
    expect(buscaDoFinanceiroAntigo("/fechamento/contratantes", {})).toEqual({ vista: "contratantes" });
    expect(buscaDoFinanceiroAntigo("/obras/contratante/sinfra/a-receber", { x: "1" })).toEqual({ contratante: "sinfra" });
    expect(buscaDoFinanceiroAntigo("/financeiro", { aba: "fechamento", ano: "2025" })).toEqual({ ano: "2025" });
    // "/financeiro/em-aberto" é a aba padrão: volta a "/financeiro" com a mesma busca; a chave vai como veio
    expect(buscaDoFinanceiroAntigo("/financeiro/em-aberto", { contratante: "sinfra" })).toEqual({ contratante: "sinfra" });
    expect(buscaDoFinanceiroAntigo("/obras/contratante/SINFRA/a-receber", {})).toEqual({ contratante: "SINFRA" });
    // o endereço que já é do Financeiro não muda
    expect(buscaDoFinanceiroAntigo("/financeiro", { contratante: "sinfra" })).toBeNull();
    expect(buscaDoFinanceiroAntigo("/financeiro/fechamento", { vista: "comparar" })).toBeNull();
    expect(buscaDoFinanceiroAntigo("/obras/contratante/sinfra/siga", {})).toBeNull();
  });

  it("Documentos tem três endereços; as Certidões ficam no que a tela sempre teve (/documentos)", () => {
    expect(caminhoDe({ tela: "documentos" })).toBe("/documentos");
    expect(caminhoDe({ tela: "documentos", pagina: "certidoes" })).toBe("/documentos");
    expect(caminhoDe({ tela: "documentos", pagina: "regularidade" })).toBe("/documentos/regularidade");
    expect(caminhoDe({ tela: "documentos", pagina: "garantias" })).toBe("/documentos/garantias");
    expect(parseRota("/documentos")).toEqual({ tela: "documentos" });
    expect(parseRota("/documentos/regularidade")).toEqual({ tela: "documentos", pagina: "regularidade" });
    expect(parseRota("/documentos/garantias")).toEqual({ tela: "documentos", pagina: "garantias" });
    // "/documentos/certidoes" e o "/certidoes" de antes abrem as Certidões, e a URL vira a canônica
    expect(parseRota("/documentos/certidoes")).toEqual({ tela: "documentos" });
    expect(caminhoDe(parseRota("/documentos/certidoes"))).toBe("/documentos");
    expect(caminhoDe(parseRota("/certidoes"))).toBe("/documentos");
    // a página da empresa continua no endereço dela ("garantia", no singular, é a aba da empresa)
    expect(parseRota("/documentos/3")).toEqual({ tela: "documentos-empresa", id: 3 });
    expect(parseRota("/documentos/3/garantia")).toEqual({ tela: "documentos-empresa", id: 3, aba: "garantia" });
    for (const c of ["/documentos/garantia", "/documentos/outra", "/documentos/garantias/x", "/documentos/certidoes/3"]) {
      expect(parseRota(c)).toEqual({ tela: "raiz" });
    }
  });

  it("as abas da página do contratante têm endereço; Obras é a padrão e não entra na URL", () => {
    expect(caminhoDe({ tela: "contratante", chave: "sinfra", aba: "medicoes" })).toBe("/obras/contratante/sinfra/medicoes");
    expect(caminhoDe({ tela: "contratante", chave: "sinfra", aba: "a-receber" })).toBe("/obras/contratante/sinfra/a-receber");
    expect(caminhoDe({ tela: "contratante", chave: "sinfra", aba: "siga" })).toBe("/obras/contratante/sinfra/siga");
    expect(caminhoDe({ tela: "contratante", chave: "sinfra", aba: "avisos" })).toBe("/obras/contratante/sinfra/avisos");
    expect(caminhoDe({ tela: "contratante", chave: "sinfra", aba: "obras" })).toBe("/obras/contratante/sinfra");
    expect(parseRota("/obras/contratante/sinfra/obras")).toEqual({ tela: "contratante", chave: "sinfra" });
    expect(parseRota("/obras/contratante/sinfra/siga")).toEqual({ tela: "contratante", chave: "sinfra", aba: "siga" });
    for (const c of ["/obras/contratante/sinfra/outra", "/obras/contratante/sinfra/medicoes/x", "/obras/contratante/a%20b/medicoes"]) {
      expect(parseRota(c)).toEqual({ tela: "raiz" });
    }
    // a aba não muda de quem a obra aberta guarda a origem: a página do contratante, como estava
    expect(origemPara({ tela: "contratante", chave: "sinfra", aba: "medicoes" }, "/obras/contratante/sinfra/medicoes",
      { tela: "medicao", obra: 7, id: 1 }, undefined)).toEqual({ tela: "contratante", href: "/obras/contratante/sinfra/medicoes" });
  });
});

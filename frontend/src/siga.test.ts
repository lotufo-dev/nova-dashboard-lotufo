import { describe, expect, it } from "vitest";
import {
  casaComBusca, categoriaDaBusca, contagemPorTipo, detalheDoEvento, ehEntradaNoSetorAtual, filtrarMovimentacoes, naoLidoDe, nomeDoProcesso, periodoDe, porCategoria, situacaoDoAtraso,
  roboAtivo, setorPessoa, situacaoDoBotao, tempoNoSetor, textoSemMovimentacao, dataHoraCurta, tituloDoEvento, volumeDe, type Movimentacao, type ProcessoSiga, type Robo,
  buscaDosFiltros, casaComTexto, codigoDoLink, diasUteis, ehNumeroDeProcesso, filtrarLinhaDoTempo, filtrosDaBusca, filtrosDoPainel, fimNoSiga, jaAcompanhado, naoLidoPorExtenso,
  naSituacao, passaNosFiltros, passoDaMedicao, previaDoNome, rotaDaMovimentacao, rotuloDoDia, seloDoProcesso, textoDoAviso, tituloDoProcesso, unidadesDe,
} from "./siga";

const p = (extra: Partial<ProcessoSiga>): ProcessoSiga => ({
  id: 1, codigo: null, link: null, numero: null, nome: null, contrato_id: null, obra: null, medicao_id: null,
  categoria: "outros", complemento: null, o_que_e: "Outro", categoria_a_conferir: null, contratante: null, orgao_sub: null,
  situacao_tempo: null, medicao_titulo: null, protocolo_id: null, situacao: null, encerrado: null, setor: "", caixa_entrada: false, com_quem: "",
  desde: null, dias_uteis: null, dias_sem_movimentacao: null, hoje: 0, ultima: null, protocolado_em: null, movimentacoes: [], ...extra });

describe("siga", () => {
  it("o atraso (quadro de Medições) é a leitura do servidor sem o 'em andamento': só o atraso e o andou hoje levam marca (#840)", () => {
    expect((["feito", "andamento", "breve", "critico", null] as const).map(s => situacaoDoAtraso({ situacao_tempo: s })))
      .toEqual(["feito", undefined, "breve", "critico", undefined]);
  });

  it("Dias sem movimentação: andou hoje, dias úteis do servidor, menos de 1 dia útil e sem movimentação (#840)", () => {
    expect(textoSemMovimentacao(p({ hoje: 1, dias_sem_movimentacao: 0 }))).toBe("andou hoje");
    expect(textoSemMovimentacao(p({ dias_sem_movimentacao: 1 }))).toBe("1 dia útil");
    expect(textoSemMovimentacao(p({ dias_sem_movimentacao: 12 }))).toBe("12 dias úteis");
    expect(textoSemMovimentacao(p({ dias_sem_movimentacao: 0 }))).toBe("menos de 1 dia útil");
    expect(textoSemMovimentacao(p({}))).toBe("—");
  });

  it("sobrestado (#841): a palavra no lugar dos dias, sem marca de atraso no quadro de Medições", () => {
    expect(textoSemMovimentacao(p({ situacao_tempo: "sobrestado", dias_sem_movimentacao: 30 }))).toBe("Sobrestado");
    expect(situacaoDoAtraso({ situacao_tempo: "sobrestado" })).toBeUndefined();
  });

  it("Última movimentação em data e hora; o ano só quando não é o de hoje (#840)", () => {
    const agora = new Date("2026-10-26T15:00:00Z");
    expect(dataHoraCurta("2026-10-23T17:05:00-04:00", agora)).toBe("23/10 17:05");
    expect(dataHoraCurta("2025-12-30T08:00:00-04:00", agora)).toBe("30/12/2025 08:00");
  });

  it("a categoria escolhida vem da URL (?categoria=); sem ela, ou com valor que não é categoria, todas (#805)", () => {
    expect(categoriaDaBusca({ categoria: "aditivos" })).toBe("aditivos");
    expect(categoriaDaBusca({ categoria: "medicoes", processo: "3" })).toBe("medicoes");
    expect(categoriaDaBusca({})).toBeNull();
    expect(categoriaDaBusca({ categoria: "reajustes" })).toBeNull();   // nao e' categoria do sistema
    expect(categoriaDaBusca({ categoria: "toString" })).toBeNull();
  });

  it("o não lido do processo: o aviso do robô para ele, sem as palavras que viram a etiqueta (#805)", () => {
    const robo: Robo = { estado: "parado", rodada: null, pedidos: [], avisos: [
      { tipo: "nao_lidos", processo_id: null, texto: "1 de 2 processos não foi lido" },
      { tipo: "nao_lido", processo_id: 4, texto: "não lido às 11:02: A página não abriu" },
      { tipo: "falha", processo_id: 5, texto: "outro aviso" },
    ] };
    expect(naoLidoDe(robo, 4)).toBe("às 11:02: A página não abriu");
    expect(naoLidoDe(robo, 5)).toBeNull();     // so' o aviso de nao lido vira etiqueta
    expect(naoLidoDe(robo, 9)).toBeNull();
  });

  it("No setor há: dias úteis, depois minutos, horas e, passado um dia corrido sem dia útil, 'menos de 1 dia útil'", () => {
    const agora = new Date("2026-10-26T15:00:00Z");   // segunda, 11h00 em Cuiaba
    expect(tempoNoSetor(p({ desde: "2026-10-23T09:00:00-04:00", dias_uteis: 1 }), agora)).toBe("1 dia útil");
    expect(tempoNoSetor(p({ desde: "2026-10-23T09:00:00-04:00", dias_uteis: 8 }), agora)).toBe("8 dias úteis");
    expect(tempoNoSetor(p({ desde: "2026-10-26T10:45:00-04:00", dias_uteis: 0 }), agora)).toBe("15 min");
    expect(tempoNoSetor(p({ desde: "2026-10-26T08:00:00-04:00", dias_uteis: 0 }), agora)).toBe("3 h");
    expect(tempoNoSetor(p({ desde: "2026-10-24T09:00:00-04:00", dias_uteis: 0 }), agora)).toBe("menos de 1 dia útil");
    expect(tempoNoSetor(p({ desde: null, dias_uteis: null }), agora)).toBe("—");
    expect(tempoNoSetor(p({ desde: "ilegível", dias_uteis: 0 }), agora)).toBe("—");
  });

  // issue #512: histórico do processo
  const mv = (data: string, evento: string, tipo: Movimentacao["tipo"], extra: Partial<Movimentacao> = {}): Movimentacao => ({
    data, evento, tipo, cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Fulano", at_lotacao: "CCONT/ORGAO", at_pessoa: "", ...extra });
  const MOVS = [
    mv("2026-10-02T09:00:00-04:00", "Transferência", "transferencia"),
    mv("2026-10-23T17:05:00-04:00", "Recebimento", "recebimento", { at_pessoa: "Athayde" }),
    mv("2026-10-21T10:37:00-04:00", "Juntada | documento ORGAO-DIC-2026/96012-A", "juntada"),
    mv("2026-10-21T08:35:00-04:00", "Marcação", "marcacao"),
    mv("2026-10-22T08:00:00-04:00", "Anotação", "outras", { cad_pessoa: "Beltrano" }),
  ];

  it("contagem por tipo e filtro por tipo, mais recente primeiro", () => {
    expect(contagemPorTipo(MOVS)).toEqual({ transferencia: 1, recebimento: 1, juntada: 1, marcacao: 1, outras: 1 });
    expect(filtrarMovimentacoes(MOVS, null, "").map(m => m.evento?.split(" ")[0])).toEqual(["Recebimento", "Anotação", "Juntada", "Marcação", "Transferência"]);
    expect(filtrarMovimentacoes(MOVS, "juntada", "")).toHaveLength(1);
    expect(filtrarMovimentacoes(MOVS, "outras", "")[0].evento).toBe("Anotação");
  });

  it("busca por setor, pessoa ou documento, sem maiúscula nem acento; combina com o tipo", () => {
    expect(filtrarMovimentacoes(MOVS, null, "athayde")).toHaveLength(1);
    expect(filtrarMovimentacoes(MOVS, null, "ccont")).toHaveLength(5);
    expect(filtrarMovimentacoes(MOVS, null, "96012")[0].tipo).toBe("juntada");
    expect(filtrarMovimentacoes(MOVS, "marcacao", "96012")).toHaveLength(0);
    expect(filtrarMovimentacoes(MOVS, null, "beltrano")[0].evento).toBe("Anotação");
  });

  it("documento da juntada, setor · pessoa e período", () => {
    expect(detalheDoEvento("Juntada | documento ORGAO-DIC-2026/96012-A")).toBe("documento ORGAO-DIC-2026/96012-A");
    expect(detalheDoEvento("Recebimento")).toBe("");
    expect(setorPessoa("COFIN/ORGAO", "Fulano")).toBe("COFIN · Fulano");
    expect(setorPessoa("COFIN/ORGAO", "")).toBe("COFIN");
    expect(setorPessoa("", "")).toBe("");
    expect(periodoDe(MOVS, iso => iso.slice(8, 10))).toBe("02 a 23");
    expect(periodoDe([], iso => iso)).toBe("");
  });

  it("destaca só a movimentação da entrada no setor atual: recebimento ou transferência (não na caixa de entrada)", () => {
    const rec = MOVS[1];
    expect(ehEntradaNoSetorAtual(p({ desde: rec.data }), rec)).toBe(true);
    expect(ehEntradaNoSetorAtual(p({ desde: rec.data, caixa_entrada: true }), rec)).toBe(false);
    expect(ehEntradaNoSetorAtual(p({ desde: MOVS[0].data }), rec)).toBe(false);
    // #650: a entrada no setor pode ser a transferência que levou o processo para lá
    const transf = MOVS.find(m => m.tipo === "transferencia")!;
    expect(ehEntradaNoSetorAtual(p({ desde: transf.data }), transf)).toBe(true);
    const outra = MOVS.find(m => m.tipo !== "transferencia" && m.tipo !== "recebimento")!;
    expect(ehEntradaNoSetorAtual(p({ desde: outra.data }), outra)).toBe(false);
  });

  it("volume só aparece depois do primeiro, e vale o último da situação", () => {
    expect(volumeDe("1º Volume - Aguardando Andamento [COFIN, [X]]")).toBe("");
    expect(volumeDe("1º Volume - Arquivado [PROTOC, [Y]] | 2º Volume - Aguardando Andamento [COFIN, [X]]")).toBe("(2º Volume)");
    expect(volumeDe(null)).toBe("");
  });

  it("evento sem o texto depois de ' |'", () => {
    expect(tituloDoEvento("Recebimento | texto do órgão")).toBe("Recebimento");
    expect(tituloDoEvento(null)).toBe("");
  });

  it("seções por categoria na ordem fixa, cada uma na ordem do servidor, sem refazer a conta; a vazia não aparece (#663, #861)", () => {
    // a ordem da lista e' a do servidor (`siga._mais_parado`); aqui, de proposito, o contrario dos dias: a tela segue
    const lista = [
      p({ id: 1, categoria: "outros", dias_sem_movimentacao: 1 }), p({ id: 2, categoria: "medicoes", dias_sem_movimentacao: 2 }),
      p({ id: 3, categoria: "outros", dias_sem_movimentacao: 9 }), p({ id: 4, categoria: "medicoes", dias_sem_movimentacao: 7 }),
      p({ id: 5, categoria: "aditivos", dias_sem_movimentacao: 30 }),
    ];
    expect(porCategoria(lista).map(s => [s.rotulo, s.processos.map(x => x.id)])).toEqual(
      [["Medições", [2, 4]], ["Aditivos", [5]], ["Outros", [1, 3]]]);
    expect(porCategoria([])).toEqual([]);
  });

  it("nome montado: '<obra> · <o que é>', sem o número; sem obra, o complemento e depois o nome do robô (#663)", () => {
    const base = { nome: "Nome do robô", numero: "ORGAO-PRO-2026/00011", codigo: "ABC123" };
    expect(nomeDoProcesso(p({ ...base, obra: "Obra Alfa", categoria: "aditivos", complemento: "de prazo", o_que_e: "Aditivo de prazo" }))).toBe("Obra Alfa · Aditivo de prazo");
    expect(nomeDoProcesso(p({ ...base, obra: "Obra Alfa", categoria: "medicoes", medicao_id: 3, medicao_titulo: "7ª Medição", o_que_e: "7ª Medição" }))).toBe("Obra Alfa · 7ª Medição");
    expect(nomeDoProcesso(p({ ...base, complemento: "Licença ambiental", o_que_e: "Licença ambiental" }))).toBe("Licença ambiental");
    expect(nomeDoProcesso(p(base))).toBe("Nome do robô");
    expect(nomeDoProcesso(p({ ...base, nome: null }))).toBe("ORGAO-PRO-2026/00011");
    expect(nomeDoProcesso(p({}))).toBe("Processo sem nome");
  });

  it("busca por obra ignora maiúscula e acento e olha também o nome do robô e o número", () => {
    const x = p({ obra: "Obra Épsilon", nome: "Processo X", numero: "ORGAO-PRO-2026/00011", medicao_titulo: "2ª Medição" });
    expect(["epsilon", "PROCESSO x", "pro-2026/00011", "", "  "].map(q => casaComBusca(x, q))).toEqual([true, true, true, true, true]);
    expect(casaComBusca(x, "beta")).toBe(false);
    // a obra com nome novo continua sendo achada pelo nome curto de antes, que o nome da tela não traz
    const y = p({ obra: "041/2025 · Corredor Beta", obra_numero: "041/2025", nome_curto: "Integra Beta", nome: "Processo Y" });
    expect(["corredor", "041/2025", "integra"].map(q => casaComBusca(y, q))).toEqual([true, true, true]);
  });

  it("botão de atualizar: 'lendo' com a rodada que o cobre, 'na_fila' com pedido que o cobre, senão livre", () => {
    const robo = (extra: Partial<Robo>): Robo => ({ estado: "parado", rodada: null, pedidos: [], avisos: [], ...extra });
    const pedido = (processo_id: number | null, travado = false) =>
      ({ id: 1, processo_id, usuario: "Fulano", pedido_em: "2026-10-28T15:00:00+00:00", travado });
    const rodada = { id: 1, tipo: "pedido" as const, iniciada_em: "2026-10-28T15:00:00+00:00", processos: [1] };
    expect([situacaoDoBotao(robo({}), 1), situacaoDoBotao(robo({}), null)]).toEqual([null, null]);
    expect([1, 2, null].map(id => situacaoDoBotao(robo({ rodada }), id))).toEqual(["lendo", null, "lendo"]);
    expect([1, 2, null].map(id => situacaoDoBotao(robo({ pedidos: [pedido(1)] }), id))).toEqual(["na_fila", null, null]);
    expect([1, 2, null].map(id => situacaoDoBotao(robo({ pedidos: [pedido(null)] }), id))).toEqual(["na_fila", "na_fila", "na_fila"]);
    expect(situacaoDoBotao(robo({ rodada, pedidos: [pedido(2)] }), 2)).toBe("na_fila");
    // pedido travado (Windows recusou, robo nao comecou): o botao volta a valer para disparar de novo
    const travado = robo({ estado: "na_fila", pedidos: [pedido(null, true)] });
    expect([1, null].map(id => situacaoDoBotao(travado, id))).toEqual([null, null]);
    expect(situacaoDoBotao(robo({ pedidos: [pedido(null, true), pedido(1)] }), 1)).toBe("na_fila");
  });

  it("robô ativo (relê a cada 5 s): rodada ou pedido que vai andar sozinho; só pedido travado não conta", () => {
    const robo = (extra: Partial<Robo>): Robo => ({ estado: "na_fila", rodada: null, pedidos: [], avisos: [], ...extra });
    const pedido = (travado: boolean) => ({ id: 1, processo_id: null, usuario: "Fulano", pedido_em: "2026-10-28T15:00:00+00:00", travado });
    const rodada = { id: 1, tipo: "pedido" as const, iniciada_em: "2026-10-28T15:00:00+00:00", processos: [1] };
    expect(roboAtivo(robo({ estado: "parado" }))).toBe(false);
    expect(roboAtivo(robo({ pedidos: [pedido(false)] }))).toBe(true);
    expect(roboAtivo(robo({ pedidos: [pedido(true)] }))).toBe(false);
    expect(roboAtivo(robo({ estado: "lendo", rodada }))).toBe(true);
  });
});

describe("a lista do SIGA no kit (04/12/2026)", () => {
  const vazio = { categoria: null, situacao: null, contratantes: [], obra: null, semObra: false };

  it("os filtros vão e voltam pelo endereço; o que não é filtro fica de fora", () => {
    const f = filtrosDaBusca({ categoria: "aditivos", situacao: "parados", contratante: "SINFRA;SEDUC", obra: "7", "sem-obra": "1" });
    // com a obra escolhida, o "sem obra" nao vale
    expect(f).toEqual({ categoria: "aditivos", situacao: "parados", contratantes: ["SINFRA", "SEDUC"], obra: 7, semObra: false });
    expect(buscaDosFiltros(f)).toEqual({ categoria: "aditivos", situacao: "parados", contratante: "SINFRA;SEDUC", obra: "7" });
    expect(filtrosDaBusca({ categoria: "x", situacao: "y", obra: "0" })).toEqual(vazio);
    expect(filtrosDaBusca({ "sem-obra": "1" }).semObra).toBe(true);
    expect(filtrosDoPainel(f)).toBe(3);
  });

  it("a busca acha cada palavra sem acento; a unidade inteira vale exata", () => {
    const suef2 = p({ obra: "Obra Alfa", orgao_sub: "SUEF II", o_que_e: "7ª Medição", numero: "SINFRA-PRO-2026/00001" });
    const suef3 = p({ obra: "Obra Beta", orgao_sub: "SUEF III", o_que_e: "Aditivo de prazo" });
    const unidades = unidadesDe([suef2, suef3]);
    expect(unidades).toEqual(["suef iii", "suef ii"]);
    expect(casaComTexto(suef2, "suef ii", unidades)).toBe(true);
    expect(casaComTexto(suef3, "suef ii", unidades)).toBe(false);
    expect(casaComTexto(suef3, "SUEF III prazo", unidades)).toBe(true);
    expect(casaComTexto(suef2, "7a medicao", unidades)).toBe(true);
    expect(casaComTexto(suef2, "00001", unidades)).toBe(true);
    expect(casaComTexto(suef2, "alfa beta", unidades)).toBe(false);
  });

  it("situação e filtros: parados é o crítico do servidor; a contagem de um número ignora o próprio filtro", () => {
    const robo: Robo = { estado: "parado", rodada: null, pedidos: [], avisos: [{ tipo: "nao_lido", processo_id: 2, texto: "não lido às 11:00: erro" }] };
    const critico = p({ id: 1, situacao_tempo: "critico", contrato_id: 7, contratante: "SINFRA", categoria: "medicoes" });
    const naoLido = p({ id: 2, situacao_tempo: "andamento" });
    expect(naSituacao(critico, "parados", robo)).toBe(true);
    expect(naSituacao(naoLido, "nao-lidos", robo)).toBe(true);
    expect(naSituacao(critico, "andaram-hoje", robo)).toBe(false);
    const f = { ...vazio, situacao: "parados" as const, contratantes: ["SINFRA"] };
    expect(passaNosFiltros(critico, f, "", [], robo)).toBe(true);
    expect(passaNosFiltros(naoLido, f, "", [], robo)).toBe(false);
    expect(passaNosFiltros(naoLido, { ...f, contratantes: [], semObra: true }, "", [], robo, "situacao")).toBe(true);
    expect(passaNosFiltros(critico, { ...vazio, categoria: "aditivos" }, "", [], robo, "categoria")).toBe(true);
  });

  it("o aviso do robô no vocabulário da tela e o não lido por extenso", () => {
    expect(textoDoAviso({ tipo: "falha", processo_id: null, texto: "A rodada das 10:00 falhou: o SIGA não respondeu" }))
      .toBe("Falha na leitura das 10:00: o SIGA não respondeu");
    expect(textoDoAviso({ tipo: "nao_terminou", processo_id: null, texto: "A rodada das 10:00 não terminou" })).toBe("A leitura das 10:00 não terminou");
    expect(textoDoAviso({ tipo: "sem_inicio", processo_id: null, texto: "qualquer" })).toMatch(/^A leitura automática não foi iniciada/);
    const robo: Robo = { estado: "parado", rodada: null, pedidos: [], avisos: [{ tipo: "nao_lido", processo_id: 2, texto: "não lido às 11:00: erro" }] };
    expect(naoLidoPorExtenso(robo, 2)).toBe("Não lido às 11:00: erro");
    expect(naoLidoPorExtenso(robo, 3)).toBeNull();
    expect(diasUteis(1)).toBe("1 dia útil");
    expect(diasUteis(12)).toBe("12 dias úteis");
  });

  it("o link colado: só o código do ?n= ou o código solto, como o servidor; o número do processo não é código", () => {
    expect(codigoDoLink("https://siga.exemplo.com.br/acompanhar?n=ABC123")).toBe("ABC123");
    expect(codigoDoLink("https://siga.exemplo.com.br/acompanhar?n=ABC123&x=1")).toBe("ABC123");
    expect(codigoDoLink("  AbCdEf1234 ")).toBe("AbCdEf1234");
    // o numero do processo e os digitos dele nao viram codigo falso (o robo le pelo link)
    expect(codigoDoLink("sinfra-pro-2026/55120")).toBeNull();
    expect(codigoDoLink("55120")).toBeNull();
    expect(codigoDoLink("https://siga.exemplo.com.br/acompanhar?n=abc")).toBeNull();
    expect(codigoDoLink("https://siga.exemplo.com.br/acompanhar?n=SINFRA-PRO-2026/55120")).toBeNull();
    expect(codigoDoLink("lixo")).toBeNull();
    expect(ehNumeroDeProcesso("SEMA-PRO-2026/12345")).toBe(true);
    expect(ehNumeroDeProcesso("SINFRA-PRO-2026/ 00009")).toBe(true);
    expect(ehNumeroDeProcesso("AbCdEf1234")).toBe(false);
  });

  it("o já acompanhado: pelo código do link ou colado; pelos dígitos só quando o texto é o número do processo", () => {
    const lista = [p({ id: 1, codigo: "ABC123", numero: "SINFRA-PRO-2026/00001" }), p({ id: 2, codigo: null, numero: "SINFRA-PRO-2026/55120" }),
      p({ id: 3, codigo: "XYZ9990001", numero: "SEMA-PRO-2026/00120" })];
    expect(jaAcompanhado("abc123", lista)?.id).toBe(1);
    expect(jaAcompanhado("https://siga.exemplo.com.br/acompanhar?n=ABC123", lista)?.id).toBe(1);
    // codigo novo que termina com os digitos de um numero acompanhado nao trava o botao com o processo errado
    expect(jaAcompanhado("https://siga.exemplo.com.br/acompanhar?n=NOVO2026055120", lista)).toBeNull();
    expect(jaAcompanhado("NOVO00120", lista)).toBeNull();
    expect(jaAcompanhado("SINFRA-PRO-2026/55120", lista)?.id).toBe(2);
    expect(jaAcompanhado("sinfra-pro-2026/ 55120", lista)?.id).toBe(2);
    expect(jaAcompanhado("SINFRA-PRO-2026/55121", lista)).toBeNull();
    // o mesmo numero em outro orgao nao e' o mesmo processo
    expect(jaAcompanhado("SINFRA-PRO-2026/00120", lista)).toBeNull();
    expect(jaAcompanhado("", lista)).toBeNull();
  });

  it("a prévia do nome: obra · o que é; sem obra, só em Outros, o complemento", () => {
    expect(previaDoNome("medicoes", "Obra Alfa", "9ª Medição", "")).toBe("Obra Alfa · 9ª Medição");
    expect(previaDoNome("aditivos", "Obra Alfa", null, "de prazo")).toBe("Obra Alfa · Aditivo de prazo");
    expect(previaDoNome("outros", null, null, "Licença de operação")).toBe("Licença de operação");
    expect(previaDoNome("outros", "Obra Alfa", null, "")).toBe("Obra Alfa");
    expect(previaDoNome("aditivos", null, null, "x")).toBeNull();
    expect(previaDoNome("", "Obra Alfa", null, "")).toBeNull();
  });
});

describe("a página do processo (04/12/2026)", () => {
  it("o título não afirma medição que não foi vinculada", () => {
    const base = { obra: "Obra Alfa", categoria: "medicoes" as const, medicao_id: null, protocolo_id: null, o_que_e: "Medição a vincular" };
    expect(tituloDoProcesso(p(base))).toBe("Obra Alfa · Medição a vincular");
    expect(tituloDoProcesso(p({ ...base, medicao_proposta: { id: 3, contrato_id: 7, titulo: "8ª Medição", obra: "Obra Alfa", estado: "prevista" } })))
      .toBe("Obra Alfa · 8ª Medição (proposta)");
    expect(tituloDoProcesso(p({ ...base, medicao_id: 3, o_que_e: "8ª Medição" }))).toBe("Obra Alfa · 8ª Medição");
    expect(tituloDoProcesso(p({ complemento: "Licença", nome: "NOME DO SIGA" }))).toBe("Licença");
    // sem obra no processo, a obra da medicao proposta pelo nome
    expect(tituloDoProcesso(p({ ...base, obra: null, contrato_id: null, nome: "9ª MEDIÇÃO OBRA ALFA",
      medicao_proposta: { id: 3, contrato_id: 7, titulo: "9ª Medição", obra: "Obra Alfa", estado: "prevista" } }))).toBe("Obra Alfa · 9ª Medição (proposta)");
    expect(tituloDoProcesso(p({}))).toBe("Processo sem nome");
  });

  it("o selo da faixa: o encerramento, o sobrestado, o andou hoje ou os dias sem movimentação na régua do servidor", () => {
    const m: Movimentacao = { data: "2026-11-20T10:00:00-04:00", evento: "Recebimento", tipo: "recebimento", cad_lotacao: "", cad_pessoa: "", at_lotacao: "", at_pessoa: "" };
    expect(seloDoProcesso(p({ encerrado: "arquivado" }))).toEqual({ texto: "Encerrado · arquivado", tom: "neutro", regua: false });
    expect(seloDoProcesso(p({}))).toEqual({ texto: "Ainda sem movimentações", tom: "neutro", regua: false });
    expect(seloDoProcesso(p({ movimentacoes: [m], situacao_tempo: "sobrestado" })).texto).toBe("Sobrestado");
    expect(seloDoProcesso(p({ movimentacoes: [m], hoje: 1 }))).toEqual({ texto: "Movimentado hoje", tom: "bom", regua: true });
    expect(seloDoProcesso(p({ movimentacoes: [m], dias_sem_movimentacao: 12, situacao_tempo: "critico" })))
      .toEqual({ texto: "Sem movimentação há 12 dias úteis", tom: "ruim", regua: true });
    expect(seloDoProcesso(p({ movimentacoes: [m], dias_sem_movimentacao: 6, situacao_tempo: "breve" })).tom).toBe("alerta");
    expect(seloDoProcesso(p({ movimentacoes: [m], dias_sem_movimentacao: 0, situacao_tempo: "andamento" })).texto).toBe("Sem movimentação há menos de 1 dia útil");
  });

  it("a linha do tempo: de quem para quem, filtro por tipo e palavras em qualquer ordem, o dia por extenso", () => {
    const m = (data: string, evento: string, tipo: Movimentacao["tipo"], extra: Partial<Movimentacao> = {}): Movimentacao =>
      ({ data, evento, tipo, cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Fulano", at_lotacao: "", at_pessoa: "", ...extra });
    const t = m("2026-11-16T15:00:00-04:00", "Transferência", "transferencia", { at_lotacao: "GABIN/ORGAO" });
    const j = m("2026-11-14T09:00:00-04:00", "Juntada | documento DOC-1", "juntada");
    expect(rotaDaMovimentacao(t)).toEqual({ de: "COFIN · Fulano", para: "GABIN" });
    expect(rotaDaMovimentacao(m("2026-11-16T15:00:00-04:00", "Recebimento", "recebimento", { cad_lotacao: "", cad_pessoa: "", at_lotacao: "GABIN/ORGAO" })))
      .toEqual({ de: "GABIN", para: null });
    expect(filtrarLinhaDoTempo([j, t], null, "")).toEqual([t, j]);
    expect(filtrarLinhaDoTempo([j, t], "juntada", "")).toEqual([j]);
    expect(filtrarLinhaDoTempo([j, t], null, "fulano gabin")).toEqual([t]);
    expect(filtrarLinhaDoTempo([j, t], null, "doc-1")).toEqual([j]);
    expect(rotuloDoDia("2026-12-03", "2026-12-03")).toBe("Hoje");
    expect(rotuloDoDia("2026-12-02", "2026-12-03")).toBe("Ontem");
    expect(rotuloDoDia("2026-11-27", "2026-12-03")).toBe("27/11/2026 · sexta");
  });

  it("o fim no SIGA: o processo de destino da juntada ou o texto da última movimentação", () => {
    const m = (data: string, evento: string): Movimentacao => ({ data, evento, tipo: "outras", cad_lotacao: "", cad_pessoa: "", at_lotacao: "", at_pessoa: "" });
    expect(fimNoSiga([m("2026-11-01T10:00:00Z", "Recebimento"), m("2026-11-02T10:00:00Z", "Juntada | ao processo SINFRA-PRO-2026/04388")]))
      .toBe("Juntado ao SINFRA-PRO-2026/04388. ");
    expect(fimNoSiga([m("2026-11-02T10:00:00Z", "Arquivamento | processo arquivado")])).toBe("No SIGA: Processo arquivado. ");
    expect(fimNoSiga([m("2026-11-02T10:00:00Z", "Arquivamento")])).toBe("");
  });

  it("o passo da medição no cartão Processo", () => {
    const med = { id: 1, contrato_id: 7, titulo: "2ª Medição", competencia: null, passo: 2, passo_nome: "Análise do órgão", com_quem: null, acao: null, outros_processos: [] };
    expect(passoDaMedicao({ ...med, estado: "planilha_enviada" })).toBe("Análise do órgão · aguardando o boletim");
    expect(passoDaMedicao({ ...med, estado: "boletim_recebido" })).toBe("Análise do órgão · boletim registrado");
    expect(passoDaMedicao({ ...med, estado: "recebida" })).toBe("Recebida");
    expect(passoDaMedicao({ ...med, estado: "prevista", passo_nome: null })).toBe("—");
  });
});

// Respostas ficticias da API para os estados que o cadastro de exemplo nao alcanca (acabamento do redesenho, #717):
// o SIGA com processos, as listas vazias e as falhas de leitura. `telas.mjs` poe cada uma no `simular` da tela.
// Tudo inventado: orgao, pessoa, numero e obra daqui nao existem.

const mov = (data, evento, tipo, extra = {}) => ({
  data, evento, tipo, cad_lotacao: "PROTOC/ORGAO", cad_pessoa: "Beltrano", at_lotacao: "COFIN/ORGAO", at_pessoa: "Fulano", ...extra,
});

// a leitura de "parado", como o servidor a manda (`siga.parado`, #840: sobre os dias sem movimentacao): o encerrado
// nao tem
const tempoDe = p => (p.encerrado ? null : p.hoje > 0 ? "feito" : p.dias_sem_movimentacao === null ? null
  : p.dias_sem_movimentacao >= 10 ? "critico" : p.dias_sem_movimentacao >= 5 ? "breve" : "andamento");

const processo = extra => {
  const p = {
    id: 1, codigo: null, link: null, numero: null, nome: null, contrato_id: null, obra: null, contratante: null, orgao_sub: null,
    medicao_id: null, categoria: "outros", categoria_sugerida: false, categoria_a_conferir: null, complemento: null, o_que_e: "Outro",
    medicao_titulo: null, protocolo_id: null,
    situacao: "1º Volume - Aguardando Andamento [COFIN, [X]]", encerrado: null, setor: "COFIN", caixa_entrada: false,
    com_quem: "Fulano", desde: "2026-10-20T10:00:00-04:00", dias_uteis: 6, hoje: 0,
    ultima: mov("2026-10-20T10:00:00-04:00", "Recebimento", "recebimento"), protocolado_em: "2026-10-01T08:00:00-04:00",
    movimentacoes: [mov("2026-10-20T10:00:00-04:00", "Recebimento", "recebimento")], ...extra,
  };
  // #840: sem dizer, os dias sem movimentacao sao os do setor (o processo nao andou desde que entrou)
  if (!("dias_sem_movimentacao" in extra)) p.dias_sem_movimentacao = p.ultima === null ? null : p.dias_uteis;
  return { ...p, situacao_tempo: tempoDe(p) };
};

// a resposta de GET /api/siga com a faixa de numeros contada como o servidor conta (so' os vivos; parado = critico)
const painelDoSiga = (processos, avisos = []) => {
  const vivos = processos.filter(p => !p.encerrado);
  const naoLidos = new Set(avisos.filter(a => a.tipo === "nao_lido").map(a => a.processo_id));
  return {
    lido_em: "2026-10-28T15:00:00+00:00", atrasado: false, pode_atualizar: true,
    robo: { estado: "parado", rodada: null, pedidos: [], avisos },
    processos,
    numeros: { acompanhados: vivos.length, parados: vivos.filter(p => p.situacao_tempo === "critico").length,
      andaram_hoje: vivos.filter(p => p.hoje > 0).length, nao_lidos: vivos.filter(p => naoLidos.has(p.id)).length },
    limites: { dias_atencao: 5, dias_critico: 10 },
  };
};

// #805, um painel por categoria: processo em cada categoria (Medicoes, Aditivos, Indenizatorios, Outros) e em cada
// faixa do tempo parado (andou hoje, em andamento, vence em breve, critico, sem data de entrada), um na caixa de
// entrada, um com a categoria a conferir, um sem obra (so' o nome do robo), dois encerrados e um com o historico longo.
const sinfra = { contratante: "SINFRA", orgao_sub: "SUEF II" };
const mtpar = { contratante: "MTPAR", orgao_sub: null };
const PROCESSOS_DO_SIGA = [
  processo({
    id: 1, codigo: "ABC123", link: "https://siga.exemplo.com.br/acompanhar?n=ABC123", numero: "ORGAO-PRO-2026/00001",
    nome: "Processo Alfa", contrato_id: 2, obra: "Obra Própria", ...sinfra, medicao_id: 1, medicao_titulo: "1ª Medição",
    categoria: "medicoes", o_que_e: "1ª Medição", protocolo_id: 5, desde: "2026-10-28T08:00:00-04:00", dias_uteis: 0, hoje: 1,
    ultima: mov("2026-10-28T09:30:00-04:00", "Recebimento | texto escrito pelo órgão ao receber o processo no setor", "recebimento"),
    movimentacoes: [
      mov("2026-10-20T10:00:00-04:00", "Cadastro", "outras", { at_pessoa: "Beltrano", at_lotacao: "PROTOC/ORGAO" }),
      mov("2026-10-25T08:00:00-04:00", "Transferência", "transferencia", { cad_pessoa: "Sicrana", at_lotacao: "GABIN/ORGAO", at_pessoa: "" }),
      mov("2026-10-26T14:10:00-04:00", "Juntada | documento ORGAO-DIC-2026/96012-A", "juntada", { cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Bruna", at_lotacao: "", at_pessoa: "" }),
      mov("2026-10-27T09:00:00-04:00", "Marcação", "marcacao", { cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Camila", at_lotacao: "GSAGPM/ORGAO", at_pessoa: "Helia" }),
      mov("2026-10-28T08:00:00-04:00", "Recebimento", "recebimento", { cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Fulano" }),
    ],
  }),
  processo({ id: 2, nome: "Processo Delta", numero: "ORGAO-PRO-2026/00007", contrato_id: 1, obra: "Obra Consórcio", ...sinfra,
    categoria: "aditivos", complemento: "de prazo", o_que_e: "Aditivo de prazo", dias_uteis: 3 }),
  processo({ id: 3, nome: "Processo Beta", numero: "ORGAO-PRO-2026/00011", situacao: "2º Volume - Caixa de Entrada [GABIN, [X]]",
    setor: "GABIN", caixa_entrada: true, com_quem: "", dias_uteis: 6 }),
  processo({ id: 4, nome: "Processo Gama de nome comprido, como o órgão costuma escrever o assunto do processo", contrato_id: 2,
    obra: "Obra Própria", ...sinfra, categoria: "indenizatorios", o_que_e: "Indenizatório", dias_uteis: 28, setor: "CCONT",
    desde: "2026-09-17T10:00:00-04:00", protocolado_em: "2026-09-02T08:00:00-04:00" }),
  processo({ id: 5, nome: "Processo Ômega", numero: "ORGAO-PRO-2025/00090", contrato_id: 2, obra: "Obra Própria", ...sinfra, medicao_id: 2,
    medicao_titulo: "2ª Medição", categoria: "medicoes", o_que_e: "2ª Medição", encerrado: "recebida", dias_uteis: 40 }),
  processo({ id: 6, nome: "Processo Zeta", numero: "ORGAO-PRO-2026/00031", contrato_id: 9011, obra: "Complexo Lambda", ...mtpar, medicao_id: 9701,
    medicao_titulo: "24ª Medição", categoria: "medicoes", o_que_e: "24ª Medição", dias_uteis: 25, dias_sem_movimentacao: 11, setor: "NUCLEO-ADM", com_quem: "Sicrana",
    desde: "2026-09-22T10:00:00-04:00", ultima: mov("2026-10-13T11:00:00-04:00", "Juntada | despacho", "juntada"),
    protocolado_em: "2026-09-08T08:00:00-04:00" }),
  processo({ id: 7, nome: "Processo Eta", numero: "ORGAO-PRO-2026/00032", contrato_id: 9012, obra: "Ponte Mi", ...sinfra, protocolo_id: 6,
    medicao_titulo: "7ª Medição e Reajuste da 7ª Medição", categoria: "medicoes", o_que_e: "7ª Medição e Reajuste da 7ª Medição",
    dias_uteis: 17, setor: "CCONT", com_quem: "Beltrano", desde: "2026-10-02T10:00:00-04:00", protocolado_em: "2026-09-25T08:00:00-04:00",
    dias_sem_movimentacao: 1, ultima: mov("2026-10-27T16:20:00-04:00", "Recebimento", "recebimento", { at_lotacao: "CCONT/ORGAO", at_pessoa: "Beltrano" }) }),
  processo({ id: 8, nome: "Processo Teta", numero: "ORGAO-PRO-2026/00033", contrato_id: 1, obra: "Obra Consórcio", ...sinfra, medicao_id: 3,
    medicao_titulo: "7ª Medição", categoria: "medicoes", o_que_e: "7ª Medição", dias_uteis: 7, setor: "CCONT",
    desde: "2026-10-19T10:00:00-04:00" }),
  processo({ id: 9, nome: "Processo Iota", numero: "ORGAO-PRO-2026/00034", contrato_id: 9014, obra: "Rodovia Csi lote 2", ...mtpar, medicao_id: 9704,
    medicao_titulo: "3ª Medição", categoria: "medicoes", o_que_e: "3ª Medição", dias_uteis: 2, setor: "NUCLEO-ADM", com_quem: "Sicrana",
    desde: "2026-10-26T10:00:00-04:00" }),
  processo({ id: 10, nome: "Processo Capa", numero: "ORGAO-PRO-2026/00040", contrato_id: 9012, obra: "Ponte Mi", ...sinfra,
    categoria: "aditivos", complemento: "de valor", o_que_e: "Aditivo de valor", desde: "2026-10-28T09:00:00-04:00", dias_uteis: 0, hoje: 3,
    setor: "GEFOR", ultima: mov("2026-10-28T10:40:00-04:00", "Sobrestar", "outras") }),
  // a pessoa escolheu Outros e escreveu o que e' um aditivo: a linha avisa "categoria a conferir" e nada muda sozinho
  processo({ id: 11, nome: "Obra Consórcio · Aditivo de prazo de dezembro", numero: "ORGAO-PRO-2026/00041", contrato_id: 1,
    obra: "Obra Consórcio", ...sinfra, complemento: "Aditivo de prazo de dezembro", o_que_e: "Aditivo de prazo de dezembro",
    categoria_a_conferir: "aditivos", dias_uteis: 12, setor: "GSAGPM", desde: "2026-10-09T10:00:00-04:00" }),
  // o robo mandou so' o nome e a situacao ainda nao diz o setor: sem data de entrada, sem leitura de tempo
  processo({ id: 12, nome: "Terminais de exemplo - IC 044/2026 (ORGAO-PRO-2026/00042)", numero: "ORGAO-PRO-2026/00042",
    situacao: null, setor: "", com_quem: "", desde: null, dias_uteis: null, ultima: null, protocolado_em: null, movimentacoes: [] }),
  processo({ id: 13, nome: "Processo Lambda", numero: "ORGAO-PRO-2025/00077", contrato_id: 9013, obra: "Praça Ni", contratante: "Pref. Cuiabá",
    categoria: "aditivos", complemento: "de prazo", o_que_e: "Aditivo de prazo", encerrado: "arquivado", setor: "ARQUIVO", dias_uteis: 60 }),
];

export const SIGA_COM_PROCESSOS = painelDoSiga(PROCESSOS_DO_SIGA);

// #805: dois processos que o robo nao conseguiu ler na ultima rodada: a etiqueta "Nao lido" na linha de cada um, com a
// hora e o motivo, o numero da faixa e o resumo no alto
export const SIGA_COM_NAO_LIDOS = painelDoSiga(PROCESSOS_DO_SIGA, [
  { tipo: "nao_lido", processo_id: 8, texto: "não lido às 11:02: A página do processo não abriu" },
  { tipo: "nao_lido", processo_id: 2, texto: "não lido às 11:02: Processo sem código de acompanhamento" },
  { tipo: "nao_lidos", processo_id: null, texto: "2 de 11 processos não foram lidos" },
]);

// #805: a categoria escolhida sem processo em andamento (so' ha' medicoes): as escolhas continuam, com zero
export const SIGA_SO_MEDICOES = painelDoSiga(PROCESSOS_DO_SIGA.filter(p => p.categoria === "medicoes"));

// A medicao com a nota emitida e ainda nao enviada ao orgao: o passo "Envio da nota" aberto, com a lista de envios.
// O cadastro de exemplo so' tem medicao ja' protocolada, entao a resposta verdadeira e' ajustada (o estado volta um
// passo e os protocolos saem) e a lista de notas a enviar ganha o envio desta medicao. `familia` fora da SINFRA pede o
// numero do oficio antes do e-mail.
export const medicaoComNotaEmitida = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, estado: "nota_emitida", protocolos: [], nota_emitida_em: "2025-05-22", congelada: 0 } : m));

// O segundo e-mail de notasComOutraNota pertence ao reajuste da mesma medição e competência.
export const parComNotaEmitida = (medicoes, reg) => {
  const lista = medicaoComNotaEmitida(medicoes, reg);
  return [...lista, { ...lista.find(m => m.id === reg.medicao), id: 9301, tipo: "reajuste" }];
};

export const notasAEnviar = familia => reg => ({
  contadores: { Todas: 1 },
  envios: [{
    chave: `c${reg.obra}:m${reg.medicao}`, contrato_id: reg.obra, obra: "Obra Própria", orgao: "Secretaria de Exemplo", orgao_sub: null,
    familia, grupo: "Secretaria de Exemplo", a_pedido: false, medicao_ids: [reg.medicao], descricao: "1ª medição",
    notas: [{ numero: "2322", natureza: "execucao", valor_centavos: 41234567 }], valor_centavos: 41234567,
    emitida_em: "2025-05-22", dias: 2, situacao: "pronto", aviso: null, protocolo_id: null,
    itens: [{ chave: `frc:${reg.medicao}`, rotulo: "FRC assinada", estado: "falta", acao: "anexar_frc" }],
  }],
});

export const FALHA = { detail: "O servidor não respondeu a tempo." };

/** Uma leitura (GET) que falha com 500: a tela tem de mostrar o aviso de erro na forma de critico. */
export const falha = caminho => [{ caminho, status: 500, corpo: FALHA }];

/** O PDF que o sistema nao conseguiu ler: a fila do "Anexar PDF" abre a digitacao. */
export const PDF_ILEGIVEL = { ok: false, digitavel: true, mensagem: "Não deu para ler este PDF. Digite os dados da certidão." };

// ---- O que veio da master em 17/11/2026 e o cadastro de exemplo nao alcanca (a obra de exemplo e' da SINFRA e a prova
// nao fala com o RM): o passo do boletim da MT-PAR (#753) e o que o RM deixou de devolver (#755).

// A medicao como numa obra da MT-PAR: "Análise do órgão" sem "Planilha e carta" e' o passo do boletim assinado. Sem
// `boletim`, a medicao seguiu sem ele (a pendencia aparece na pagina e o passo abre o formulario); com ele, o passo
// mostra o boletim anexado, com a diferenca para o pedido.
export const medicaoDaMtpar = (boletim = false) => (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao ? {
  ...m, boletim_modelo: "mtpar", passos: [2, 3, 4, 5, 6], estado: "espelho_gerado", protocolos: [], congelada: 0,
  boletim_pendente: !boletim, diferenca_aceita: false,
  valor_protocolado_centavos: 41234567, valor_atestado_centavos: boletim ? 41000001 : null,
  boletins: boletim ? [{ id: 1, tem_arquivo: true, valor_centavos: 41000001, atestado_em: "2025-05-20" }] : [],
} : m));

// O passo Pagamento com uma nota que perdeu um titulo no RM e outra que o RM deixou de devolver inteira.
export const medicaoComExcluidosNoRm = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao ? {
  ...m,
  notas: [{ nota_id: 9001, coligada: 1, numero: "2322", serie: null, emissao: "2025-05-22", valor_centavos: 41234567,
    recebido_centavos: 0, devido_centavos: 38000001, falta_centavos: 38000001, da_lotufo: true, da_cota: true,
    recebido_em: null, origem: "rm", regra: null,
    titulos_excluidos_rm: [{ valor_original_centavos: 38000001, valor_baixado_centavos: 0, excluida_rm_em: "2025-06-02 12:00:00" }] }],
  notas_excluidas_rm: [{ nota_id: 9002, coligada: 1, numero: "2310", serie: null, emissao: "2025-05-20",
    valor_centavos: 41234567, excluida_rm_em: "2025-06-02 12:00:00" }],
} : m));

// A Saude com a ultima rodada do RM recusando uma exclusao em massa.
// O Monitoramento (GET /api/admin/monitoramento) com um servico trocado: a situacao vem pronta do servidor
// (`monitoramento.situacao`), entao a prova troca o servico inteiro, como o servidor o mandaria.
const trocarServico = (corpo, chave, troca) => ({ ...corpo, servicos: corpo.servicos.map(s => (s.chave === chave ? { ...s, ...troca } : s)) });

export const monitoramentoComExclusaoRecusada = corpo => trocarServico(corpo, "rm", {
  nivel: "atencao", estado: "exclusao", selo: "Atenção", tom: "alerta", atencao: "exclusão em massa recusada",
  exclusao_aviso: "Exclusão em massa recusada: 412 notas deixaram de vir do RM, inteiras ou em algum título (teto de 30). "
    + "Nada foi marcado como excluído. Ver docs/runbook.md, TOTVS RM.",
  ultima_rodada: { id: 2, disparo: "agendada", estado: "success", iniciado_em: new Date(Date.now() - 1200_000).toISOString(),
                   terminado_em: new Date(Date.now() - 1160_000).toISOString(), erro: null },
  lidas: { notas: 600, baixas: 900, ambiguas: 0, disparo: "agendada" },
});

export const monitoramentoComRadarComProblema = corpo => trocarServico(corpo, "radar", {
  nivel: "falha", estado: "problema", selo: "Com problema", tom: "ruim", atencao: null,
  ultima_leitura: new Date(Date.now() - 3600_000).toISOString(), atrasada: false,
  fontes: [{ fonte: "portal-estado", nome: "Portal de compras do Estado", situacao: "problema", lidos: 0, hora: null,
             problema: "a página não respondeu depois de três tentativas", aguardando: null },
           { fonte: "pncp", nome: "PNCP", situacao: "lida", lidos: 41, hora: new Date(Date.now() - 3600_000).toISOString(),
             problema: null, aguardando: null }],
});

// ---- Segunda passada do acabamento (#717): o que a primeira deixou sem estado na prova.

// O espelho gerado e ainda nao enviado ao faturamento: o passo "Espelhos" com o botao de enviar, e o e-mail aberto.
// A regra e' a verdadeira da obra de exemplo; so' o espelho e' posto.
export const medicaoComEspelhoGerado = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, estado: "espelho_gerado", protocolos: [], congelada: 0 } : m));

export const ESPELHO_ID = 9101;

// Issue #1084: a obra com tres locais (como os terminais da Terminais BRT), projeto e reajuste digitados por local, e a
// medicao com o boletim recebido e sem espelho: o "Gerar espelho" abre com a tabela Local | Medicao de projeto | Reajuste.
const LOCAIS = ["Terminal Norte", "Terminal Sul", "Terminal Centro"];
export const regraComLocais = resposta => ({ ...resposta, espelhos: [], regra: { ...resposta.regra, situacao: "ativa",
  entradas: [...LOCAIS.map((l, i) => ({ chave: `projeto-${i}`, rotulo: `Valor do projeto (${l})`, natureza: "projeto" })),
    ...LOCAIS.map((l, i) => ({ chave: `reajuste-${i}`, rotulo: `Valor do reajuste do projeto (${l})`, natureza: "reajuste" }))] } });
export const medicaoComBoletimSemEspelho = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, estado: "boletim_recebido", protocolos: [], congelada: 0 } : m));
export const espelhoGerado = (resposta, reg) => ({
  ...resposta,
  espelhos: [{
    id: ESPELHO_ID, numero: 1, competencia: "2025-04", versao: 1, situacao: "vigente",
    entradas: Object.fromEntries((resposta.regra?.entradas ?? []).map(e => [e.chave, 41234567])),
    periodo_inicio: "2025-04-01", periodo_fim: "2025-04-30", criado_em: "2025-05-20 10:00:00", criado_por_nome: "Engenharia",
    motivo: null,
    saidas: [{ chave: "nf", natureza: "execucao", rotulo: "Nota de execução", emissor: "Construtora Alfa Ltda", municipio: "Cidade de Exemplo",
      valor: 41234567, mo: 16493827, material: 24740740, inss: 1814321, iss: 824691, irrf: 494815, ibs: null, cbs: null,
      liquido: 38100740, nome_arquivo: "Espelho NF 1ª medição - Obra Própria.docx" }],
    medicoes: [{ id: reg.medicao, tipo: "execucao", estado: "espelho_gerado" }],
    arquivos: [{ documento_id: 9111, saida: "nf", nome: "Espelho NF 1ª medição - Obra Própria.docx", tamanho: 48211 }],
    envio: null,
  }],
});

// Issue #798: o mesmo espelho com o envio ao faturamento registrado como feito por fora. A medicao passa a "espelho
// enviado" e a linha do tempo ganha o registro, com quem fez.
export const medicaoComEspelhoEnviadoPorFora = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao ? {
  ...m, estado: "espelho_enviado", protocolos: [], congelada: 0,
  edicoes_valor: [...(m.edicoes_valor ?? []), { data: "2025-05-21",
    texto: "Espelho enviado ao faturamento por fora em 21/05/2025 (pelo Outlook), registrado por Engenharia" }],
} : m));

export const espelhoEnviadoPorFora = (resposta, reg) => {
  const gerado = espelhoGerado(resposta, reg);
  return { ...gerado, espelhos: gerado.espelhos.map(e => ({
    ...e, medicoes: [{ id: reg.medicao, tipo: "execucao", estado: "espelho_enviado" }],
    envio_externo: { enviado_em: "2025-05-21", observacao: "pelo Outlook", registrado_em: "2025-05-23 14:00:00",
      registrado_por_nome: "Engenharia" },
  })) };
};

// A previa do e-mail ao faturamento. O assunto e' comprido de proposito: o campo cresce para a segunda linha.
export const PREVIA_DO_ESPELHO = {
  para: ["faturamento@exemplo.com.br"], copia: ["controladoria@exemplo.com.br", "engenharia@exemplo.com.br"],
  assunto: "Espelho para emissão de nota fiscal: 1ª medição da Obra Própria, competência 04/2025, contrato 001/2025/00/00-EXEMPLO da Secretaria de Exemplo",
  corpo: "Bom dia,\n\nSegue o espelho da 1ª medição da Obra Própria para a emissão da nota fiscal.\n\nAtenciosamente,",
  anexos: [{ nome: "Espelho NF 1ª medição - Obra Própria.docx", tamanho: 48211 }], total: 48211, limite: 26214400,
  avisos: ["O boletim do órgão ainda não foi anexado a esta medição."],
};

// O envio da nota ao orgao ja' comecado (tem protocolo): a linha do envio abre o e-mail montado. `divergente` poe uma
// nota que diverge do espelho e ainda espera o "Validar" do passo Notas: a medicao fica no passo Notas e o Envio da
// nota nao abre (issue #996; o motivo escrito da #562 saiu).
export const PROTOCOLO_ID = 9201;
const DIVERGENCIA = reg => ({ medicao_id: reg.medicao, nota_id: 9001, numero: "2322", campo: "iss", espelho: 824691, nota: 804691, grau: "divergente" });

// Issue #925: os itens como no prototipo aprovado (envio-nota.html): a nota pronta e a regularidade de novembro faltando
const envioAberto = (reg, divergente) => ({
  ...notasAEnviar("sinfra")(reg).envios[0], protocolo_id: PROTOCOLO_ID, situacao: "pendente",
  notas: [{ numero: "2322", natureza: "execucao", municipio: "Cidade de Exemplo", valor_centavos: 41234567 }],
  itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "ok", sem_pdf: [] },
    { chave: "regularidade:exemplo", rotulo: "Regularidade mensal", estado: "falta", acao: "anexar_regularidade", entidade_id: 1,
      competencia: "2025-04-01", detalhe: "O DP ainda não enviou o arquivo de 04/2025" }],
  ...(divergente ? { divergencias: [DIVERGENCIA(reg)] } : {}),
});

export const notasComEnvioAberto = (divergente = false) => reg => ({ contadores: { Todas: 1 }, envios: [envioAberto(reg, divergente)] });

// Issue #925: outra nota da mesma obra ainda nao enviada: o passo oferece "Juntar neste e-mail" logo de saida
export const notasComOutraNota = reg => ({ contadores: { Todas: 2 }, envios: [envioAberto(reg, false), {
  ...notasAEnviar("sinfra")(reg).envios[0], chave: `c${reg.obra}:m9301`, medicao_ids: [9301], descricao: "Reajuste da 1ª medição",
  notas: [{ numero: "2323", natureza: "reajuste", valor_centavos: 5123400 }], valor_centavos: 5123400, itens: [] }] });

export const detalheDoEnvio = (divergente = false) => reg => ({
  envio: envioAberto(reg, divergente), familia: "sinfra", etapa: "nota", situacao_protocolo: "rascunho", carta: null,
  previa: {
    para: ["protocolo@exemplo.com.br"], copia: ["fiscal.do.contrato@exemplo.com.br"],
    assunto: "Nota fiscal 2322 da 1ª medição da Obra Própria, contrato 001/2025/00/00-EXEMPLO, com a FRC e as certidões de regularidade",
    corpo: "Prezados,\n\nEncaminhamos a nota fiscal 2322, referente à 1ª medição da Obra Própria, com os documentos de regularidade.\n\nAtenciosamente,",
    anexos: [{ nome: "NF 2322.pdf", origem: "nota", tamanho: 182044 }, { nome: "Certidões Construtora Alfa.zip", origem: "certidoes", tamanho: 1258291 },
      { nome: "Relatório de medição assinado.zip", origem: "pecas", tamanho: 1992294 }],
    links: [],
  },
  bloqueio: null, pendencias: ["Construtora Alfa: Regularidade mensal sem validade hoje", "Construtora Alfa: CND Municipal vencida em 10/05/2025"],
  vencidas: ["Construtora Alfa: CND Municipal vencida em 10/05/2025"], exige_justificativa: false, extras: [],
  // issue #956: a escolha das certidoes do envio (a Municipal vencida vai com alerta; a Estadual, nao exigida, fora)
  certidoes: ["1:federal", "1:fgts", "1:municipal", "1:trabalhista"],
  certidoes_oferecidas: [
    ["federal", "CND Federal", true, "ok", "2025-04-02", "2025-09-29"], ["fgts", "CRF FGTS", true, "ok", "2025-05-02", "2025-05-31"],
    ["trabalhista", "CNDT", true, "vencendo", "2025-01-20", "2025-05-28"], ["municipal", "CND Municipal", true, "vencida", "2025-02-10", "2025-05-10"],
    ["estadual", "CND Estadual", false, "ok", "2025-04-15", "2025-07-14"],
  ].map(([tipo, rotulo, exigida, situacao, emissao, validade], i) => ({ chave: `1:${tipo}`, entidade_id: 1, entidade: "Construtora Alfa", tipo,
    rotulo, exigida, situacao, certidao_id: 9400 + i, emissao, validade, marcada: exigida })),
});

// Issue #997: o e-mail com varios anexos de nome longo (as fichas dentro do e-mail cortam o nome no fim, com
// reticencias), um documento complementar, um link do OneDrive e o .zip das certidoes. `completo`: nada falta e
// nenhuma certidao vencida (o cartao ao lado sai e a escolha fica fechada); sem ele, falta a regularidade e a CND
// Municipal vai vencida (a escolha abre sozinha)
const envioCompleto = reg => ({ ...envioAberto(reg, false), situacao: "pronto", aviso: null,
  itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "ok", sem_pdf: [] },
    { chave: "regularidade:exemplo", rotulo: "Regularidade mensal", estado: "ok", entidade_id: 1, detalhe: "2025-04" }] });
export const notasComAnexosLongos = completo => reg => ({ contadores: { Todas: 1 },
  envios: [completo ? envioCompleto(reg) : envioAberto(reg, false)] });
export const detalheComAnexosLongos = completo => reg => {
  const d = detalheDoEnvio(false)(reg);
  const anexos = [
    { nome: "NF 2322 - Construtora Alfa - 1ª medição da Obra Própria - contrato 001-2025-00-00-EXEMPLO.pdf", origem: "nota", tamanho: 182044 },
    { nome: "Certidoes - Construtora Alfa Engenharia e Comercio Ltda - 2025-05-20.zip", origem: "certidoes", tamanho: 1258291 },
    ...(completo ? [{ nome: "Regularidade mensal - Construtora Alfa - 04-2025.pdf", origem: "regularidade", tamanho: 96256 }] : []),
    { nome: "Relatório de medição assinado pelo fiscal e pelo responsável técnico da obra.zip", origem: "pecas", tamanho: 1992294 },
    { nome: "Diário de obra de abril de 2025 com fotos da frente de serviço do trecho norte.pdf", origem: "anexo", tamanho: 734003 },
  ];
  return { ...d, envio: completo ? envioCompleto(reg) : d.envio,
    previa: { ...d.previa, anexos, links: [{ id: 9502, nome: "Levantamento topográfico completo dos trechos norte e sul (arquivo grande)",
      url: "https://exemplo.sharepoint.com/sites/exemplo/levantamento" }] },
    extras: [{ id: 9501, nome: anexos.find(a => a.origem === "anexo").nome, tamanho: 734003 }],
    ...(completo ? { pendencias: [], vencidas: [], certidoes_oferecidas: d.certidoes_oferecidas.map(x => ({ ...x,
      situacao: x.situacao === "vencida" ? "ok" : x.situacao, validade: x.situacao === "vencida" ? "2025-08-10" : x.validade })) } : {}) };
};

// Issue #1094: o envio em consorcio (4 empresas x 5 certidoes, um .zip por empresa), com o corpo do e-mail que nao
// pode sumir embaixo das certidoes. `vencida`: o CRF FGTS do consorcio vencido (a linha das certidoes diz o problema)
const EMPRESAS_DO_CONSORCIO = ["Consórcio Exemplo", "Construtora Alfa", "Construtora Beta", "Construtora Gama"];
const TIPOS_DO_CONSORCIO = [["estadual", "Certidão Conjunta Estadual"], ["federal", "CND Federal"], ["fgts", "CRF FGTS"],
  ["municipal", "Certidão de Débitos Gerais Municipal"], ["trabalhista", "CNDT"]];
export const detalheDoConsorcio = vencida => reg => {
  const d = detalheDoEnvio(false)(reg);
  const oferecidas = EMPRESAS_DO_CONSORCIO.flatMap((entidade, e) => TIPOS_DO_CONSORCIO.map(([tipo, rotulo], t) => {
    const venc = vencida && e === 0 && tipo === "fgts";
    const breve = e === 2 && tipo === "municipal";
    return { chave: `${e + 1}:${tipo}`, entidade_id: e + 1, entidade, tipo, rotulo, exigida: true,
      situacao: venc ? "vencida" : breve ? "vencendo" : "ok", certidao_id: 9600 + e * 10 + t, emissao: "2025-04-20",
      validade: venc ? "2025-05-10" : breve ? "2025-05-30" : "2025-08-20", marcada: true };
  }));
  const zips = EMPRESAS_DO_CONSORCIO.map(entidade => ({ nome: `Certidoes - ${entidade} - 2025-05-20.zip`, origem: "certidoes", tamanho: 1258291 }));
  const notas = EMPRESAS_DO_CONSORCIO.map((_, e) => ({ nome: `NF ${2322 + e}.pdf`, origem: "nota", tamanho: 182044 }));
  const VENC = "Consórcio Exemplo: CRF FGTS vencida em 10/05/2025";
  return { ...d, envio: envioCompleto(reg), previa: { ...d.previa, anexos: [...notas, ...zips] },
    pendencias: vencida ? [VENC] : [], vencidas: vencida ? [VENC] : [],
    certidoes: oferecidas.map(x => x.chave).sort(), certidoes_oferecidas: oferecidas };
};
export const notasDoConsorcio = reg => ({ contadores: { Todas: 1 }, envios: [envioCompleto(reg)] });
// Cada perfil e largura tem o proprio reg. Ao reler depois do anexo, a FRC sai das faltas e aparece no e-mail.
const recebeuAssinada = new WeakSet();
export const frcPorFora = {
  notas(reg) {
    if (recebeuAssinada.has(reg)) return notasDoConsorcio(reg);
    const e = envioCompleto(reg);
    const falta = { chave: `frc:${reg.medicao}`, rotulo: "FRC assinada", estado: "falta", acao: "anexar_frc", medicao_id: reg.medicao };
    return { contadores: { Todas: 1 }, envios: [{ ...e, situacao: "pendente", itens: [...e.itens, falta] }] };
  },
  detalhe(reg) {
    const d = detalheDoConsorcio(false)(reg);
    d.envio = frcPorFora.notas(reg).envios[0];
    if (recebeuAssinada.has(reg)) d.previa.anexos.push({ nome: "FRC assinada.pdf", origem: "frc", tamanho: 123456 });
    return d;
  },
  anexar(reg) {
    recebeuAssinada.add(reg);
    return { frc_renumerada: 43, frc_numero_anterior: 41, frc_data_da_assinada: false };
  },
};

// A medicao com a nota emitida que diverge do espelho no ISS: o passo "Notas" destaca a celula e diz a diferenca, e o
// resumo da pagina aponta a nota.
const DIFERENCA_NO_ISS = [{ campo: "iss", espelho: 824691, nota: 804691, grau: "divergente" }];
export const medicaoComNotaDivergente = (medicoes, reg) => medicaoComNotaEmitida(medicoes, reg).map(m => (m.id === reg.medicao ? {
  ...m, notas_a_validar: 1, notas_a_validar_mensagens: ["1ª Medição: a NF 2322 espera o Validar no passo Notas"],
  notas: [{ nota_id: 9001, coligada: 1, numero: "2322", serie: null, emissao: "2025-05-22", valor_centavos: 41234567,
    recebido_centavos: 0, devido_centavos: 38120740, falta_centavos: 38120740, da_lotufo: true, da_cota: true,
    recebido_em: null, origem: "pdf", regra: null, conferencia: DIFERENCA_NO_ISS, justificativa: null }],
} : m));

export const NOTAS_COM_DIVERGENCIA = {
  esperadas: [{ chave: "nf", natureza: "execucao", rotulo: "Nota de execução", emissor: "lotufo", municipio: "Cidade de Exemplo",
    valor: 41234567, iss: 824691, inss: 1814321, irrf: 494815, ibs: null, cbs: null, liquido: 38100740, nota_id: 9001 }],
  notas: [{ alocacao_id: 9301, nota_id: 9001, coligada: 1, numero: "2322", serie: null, emissao: "2025-05-22",
    valor_centavos: 41234567, valor_pdf_centavos: 41234567, origem_nota: "pdf", confirmacao: "aguardando_rm", documento_id: 9311,
    conferencia: DIFERENCA_NO_ISS, justificativa: null, leitura: null, municipio: "Cidade de Exemplo", regra: null,
    recebido_centavos: 0 }],
  faltam: 0, documentos_sem_nota: [], pode_declarar: false,
  a_validar: [{ nota_id: 9001, numero: 2322, emissao: "2025-05-22", valor_centavos: 41234567, grupo: 2, pela_resposta: false,
    diferencas: DIFERENCA_NO_ISS }],
};

// Issue #996: a nota que chegou pela resposta do faturamento ao e-mail do espelho, esperando o "Validar". `grupo` 2: o
// ISS acima do arredondamento (janela de confirmacao); 3: o valor bruto diferente (a janela que nao deixa seguir);
// "a_mais": a reemitida que nao corresponde a nenhuma nota esperada, com a antiga ainda na saida
const DIFERENCA_NO_VALOR = [{ campo: "valor", espelho: 41234567, nota: 41234568, grau: "divergente" }];
const SEM_SAIDA = [{ campo: "sem_saida", espelho: null, nota: 41234567, grau: "divergente", ocupada_por: 2322 }];
const notaDaResposta = (numero, conferencia, extra = {}) => ({ alocacao_id: 9300 + numero % 100, nota_id: 9000 + numero % 100,
  coligada: 1, numero: String(numero), serie: null, emissao: "2025-05-22", valor_centavos: 41234567, valor_pdf_centavos: 41234567,
  origem_nota: "pdf", confirmacao: "aguardando_rm", documento_id: 9311, conferencia, justificativa: null, leitura: "cidade",
  municipio: "Cidade de Exemplo", regra: null, recebido_centavos: 0, pela_resposta: true, ...extra });
export const notasDaResposta = grupo => {
  const conferencia = grupo === 2 ? DIFERENCA_NO_ISS : grupo === 3 ? DIFERENCA_NO_VALOR : grupo === "a_mais" ? SEM_SAIDA : [];
  const numero = grupo === "a_mais" ? 2330 : 2322;
  const antiga = notaDaResposta(2322, [{ campo: "tomador", espelho: "00.000.000/0001-00", nota: "00.000.000/0002-00",
    grau: "divergente" }], { pela_resposta: false });
  return {
    esperadas: [{ ...NOTAS_COM_DIVERGENCIA.esperadas[0], nota_id: grupo === "a_mais" ? antiga.nota_id : 9000 + numero % 100 }],
    notas: grupo === "a_mais" ? [antiga, notaDaResposta(numero, conferencia)] : [notaDaResposta(numero, conferencia)],
    faltam: 0, documentos_sem_nota: [], pode_declarar: false,
    a_validar: [{ nota_id: 9000 + numero % 100, numero, emissao: "2025-05-22", valor_centavos: 41234567,
      grupo: grupo === "a_mais" ? 3 : grupo, pela_resposta: true, diferencas: conferencia }],
  };
};
export const medicaoComNotaDaResposta = (medicoes, reg) => medicaoComNotaEmitida(medicoes, reg).map(m => (m.id === reg.medicao
  ? { ...m, estado: "espelho_enviado", nota_emitida_em: null, notas_a_validar: 1,
      notas_a_validar_mensagens: ["1ª Medição: a NF 2322 espera o Validar no passo Notas"] } : m));
// a resposta do faturamento ao e-mail do espelho: a nota lida (nº, data, valor) e um PDF que nao se leu
export const respostaDoFaturamento = reg => [{
  id: 9601, medicao_id: reg.medicao, remetente: "faturamento@exemplo.com.br", remetente_nome: "Faturamento",
  recebida_em: "2025-05-22T13:40:00Z", assunto: "RES: Espelho para emissão de nota fiscal: 1ª medição da Obra Própria",
  trecho: "Bom dia, segue a nota fiscal da 1ª medição. A digitalizada vai junto para conferência.", envio_tipo: "espelho",
  anexos: ["NFS-e 2322 - Construtora Alfa.pdf", "Digitalizacao do canhoto.pdf"], planilhas: [],
  notas: [
    { id: 9611, medicao_id: reg.medicao, nome: "NFS-e 2322 - Construtora Alfa.pdf", documento_id: 9311, nota_id: 9022,
      motivo: null, numero: 2322, emissao: "2025-05-22", valor_centavos: 41234567 },
    { id: 9612, medicao_id: reg.medicao, nome: "Digitalizacao do canhoto.pdf", documento_id: 9312, nota_id: null,
      motivo: "o PDF não tem texto", numero: null, emissao: null, valor_centavos: null },
  ],
}];

// 10/12/2026: obra de consorcio com o passo Notas feito (a nota da empresa propria chegou e foi validada) e a FRC ainda
// a' espera da nota da consorciada: a area de soltar continua no passo, e a resposta traz o PDF que nao achou a medicao
export const NOTAS_COMPLETAS = {
  esperadas: [{ ...NOTAS_COM_DIVERGENCIA.esperadas[0], nota_id: 9022 }],
  notas: [notaDaResposta(2322, [], { pela_resposta: false })],
  faltam: 0, documentos_sem_nota: [], pode_declarar: false, a_validar: [],
};
export const FRC_ESPERANDO_A_CONSORCIADA = {
  disponivel: true, consorcio: "Consórcio Exemplo", motivo: null,
  itens: [
    { chave: "alfa-cidade", empresa: "Alfa", emissor: "lotufo", municipio: "Cidade de Exemplo", esperado_centavos: 41234567,
      situacao: "anexada", documento_id: 9311, nome: "NFS-e 2322 - Construtora Alfa.pdf", numero: "2322", problema: null,
      valores: { bruto: 41234567, inss: 1814321, irrf: 494815, iss: 824691, retencoes: 3133827, liquido: 38100740 } },
    { chave: "beta-cidade", empresa: "Beta", emissor: "beta", municipio: "Cidade de Exemplo", esperado_centavos: 41234566,
      situacao: "falta", documento_id: null, nome: null, numero: null, problema: null, valores: null },
  ],
  nao_lidas: [], sobras: [], completa: false, bloqueio: "Falta 1 nota: Beta · Cidade de Exemplo", ultima: 40, sugerido: 41,
  frc: null, assinada: false, assinada_documento: null, assinada_recusa: null, assinada_controla: true,
};
export const respostaDaConsorciada = reg => [{
  id: 9602, medicao_id: reg.medicao, remetente: "administracao@exemplo.com.br", remetente_nome: "Administração Beta",
  recebida_em: "2025-05-22T19:20:00Z", assunto: "RES: Espelho para emissão de nota fiscal: 1ª medição da Obra Própria",
  trecho: "Boa noite, segue a nota da Beta.", envio_tipo: "espelho",
  anexos: ["NFS-e 812 - Engenharia Beta.pdf"], planilhas: [],
  notas: [{ id: 9613, medicao_id: reg.medicao, nome: "NFS-e 812 - Engenharia Beta.pdf", documento_id: null, nota_id: null,
    motivo: "a nota não casa com nenhuma medição deste e-mail: anexe na medição certa", numero: null, emissao: null,
    valor_centavos: null }],
}];

// O Em aberto do alto da obra (GET /api/contratos/{id}/em-aberto, docs/adr/0027), que saiu do cabecalho em 26/12/2026:
// valores compridos e uma parte fora do total, a celula mais alta que a tela desenha.
export const EM_ABERTO_DA_OBRA = { valor_centavos: 2345678901, linhas: 13, a_parte_centavos: 1234567809 };

// A obra com cadastro de custo: a aba Medicoes ganha a coluna do custo lancado no RM por competencia.
export const CUSTO_DA_OBRA = {
  linhas: [{ competencia: "2025-04", custo_centavos: 35000000 }, { competencia: "2025-05", custo_centavos: 40000000 },
    { competencia: "2025-06", custo_centavos: 0 }],
};

// Os meses de uma competencia: `mesAntes("2026-10", 1)` e' "2026-09"; negativo avanca.
const mesAntes = (mes, n) => {
  const [ano, m] = mes.split("-").map(Number), total = ano * 12 + m - 1 - n;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, "0")}`;
};

// A Inicio na identidade TA (GET /api/inicio/painel, contrato de 30/11/2026): o cadastro de exemplo so' tem medicoes de 2025,
// entao a tela e' provada com respostas inteiras no formato do contrato e dado inventado (centavos inteiros, na cota).
const iniCentavos = m => m * 1000000;   // m em centesimos de milhao de reais: 841 e' R$ 8,41 mi, em centavos
const INI_COMPETENCIA = "2026-10";
const INI_BARRAS = [["SINFRA", "sinfra", 4210], ["MT-PAR", "mt-par", 1864], ["Prefeitura de Exemplo", "prefeitura-de-exemplo", 1118],
  ["DNIT", "dnit", 742], ["Consórcio Intermunicipal de Desenvolvimento do Vale do Rio Exemplo", "consorcio-exemplo", 478], ["Autarquia Alfa", "autarquia-alfa", 301],
  ["Autarquia Beta", "autarquia-beta", 205]];
// 12 competencias: o medido sobe e desce, e o protocolado do mes recente ainda nao alcancou o medido
const INI_MESES = [610, 480, 560, 720, 690, 780, 840, 710, 890, 930, 758, 841];
const INI_PROTOCOLADO = [610, 480, 560, 700, 690, 760, 800, 700, 860, 870, 740, 693];

const venc = (tipo, grupo, providencia, detalhe, obra, contratante, dias, extra = {}) => {
  const [ano, mes, dia] = "2026-11-30".split("-").map(Number), d = new Date(Date.UTC(ano, mes - 1, dia + dias));
  return { tipo, grupo, providencia, detalhe, contrato_id: 3, obra, contratante, entidade_id: null, empresa: null,
    data: d.toISOString().slice(0, 10), dias, situacao: dias <= 15 ? "critico" : dias <= 45 ? "breve" : "neutro",
    destino: { tela: "contrato", id: 3, aba: "prazos" }, data_base_mes: null, ...extra };
};
// seis linhas, os tres tons e um vencido; so' a certidao leva a empresa no lugar da obra (a garantia tem obra e entidade)
const INI_VENCIMENTOS = [
  venc("garantia_vencendo", "garantia", "Renovar garantia", "Garantia contratual", "Obra Exemplo Norte", "Prefeitura de Exemplo", -3,
    { entidade_id: 2, destino: { tela: "documentos" } }),
  venc("reajuste_pleito", "reajuste", "Pedir reajuste", "Data-base 12/2025", "MT-388", "SINFRA", 0,
    { destino: { tela: "contrato", id: 3, aba: "reajuste" }, data_base_mes: "2025-12" }),
  venc("documentos_empresa", "certidao", "Renovar certidão", "CND federal", null, null, 9,
    { empresa: "Construtora Alfa Ltda", entidade_id: 1, destino: { tela: "documentos" } }),
  venc("execucao_vencendo", "prazo", "Pedir prorrogação", "Fim da execução", "Estações BRT", "SINFRA", 20, { contrato_id: 5 }),
  venc("vigencia_vencendo", "prazo", "Pedir prorrogação", "Fim da vigência", "Terminais BRT", "MT-PAR", 41, { contrato_id: 6 }),
  venc("vigencia_vencendo", "prazo", "Pedir prorrogação", "Fim da vigência", "Viaduto Exemplo", "SINFRA", 59, { contrato_id: 8 }),
];
const iniGrupos = itens => ["reajuste", "prazo", "certidao", "garantia"].map(id => ({ id,
  rotulo: { reajuste: "Reajuste", prazo: "Prazo", certidao: "Certidão", garantia: "Garantia" }[id], quantidade: itens.filter(i => i.grupo === id).length }));

// Os mesmos numeros e textos do prototipo aprovado (prototipos/inicio-tailadmin/previa.html), no formato do contrato: a prova
// compara a tela com ele medindo, e para isso os dois mostram o mesmo conteudo (competencia 2026-11, hoje 30/11/2026).
const protoVenc = (tipo, grupo, providencia, detalhe, obra, contratante, dias, extra = {}) =>
  venc(tipo, grupo, providencia, detalhe, obra, contratante, dias, extra);
const INI_PROTO_VENCIMENTOS = [
  protoVenc("reajuste_pleito", "reajuste", "Pedir reajuste", "Data-base do contrato", "MT-388", "SINFRA", 5,
    { destino: { tela: "contrato", id: 3, aba: "reajuste" }, data_base_mes: "2025-12" }),
  protoVenc("documentos_empresa", "certidao", "Renovar certidão", "CND federal", null, null, 9,
    { empresa: "Todas as obras", entidade_id: 1, destino: { tela: "documentos" } }),
  protoVenc("execucao_vencendo", "prazo", "Pedir prorrogação", "Fim da execução", "Estações BRT", "SINFRA", 20, { contrato_id: 5 }),
  protoVenc("garantia_vencendo", "garantia", "Renovar garantia", "Seguro-garantia", "Complexo Xtreme", "Pref. de Cuiabá", 35,
    { entidade_id: 2, destino: { tela: "documentos" } }),
  protoVenc("reajuste_pleito", "reajuste", "Pedir reajuste", "Data-base do contrato", "Viaduto do Centro de Eventos", "SINFRA", 41,
    { destino: { tela: "contrato", id: 3, aba: "reajuste" }, data_base_mes: "2026-01" }),
  protoVenc("vigencia_vencendo", "prazo", "Pedir prorrogação", "Fim da vigência", "Terminais BRT", "MTPAR", 59, { contrato_id: 6 }),
];
const inicioDoPrototipo = () => {
  const barras = [["SINFRA", "sinfra", 421030000, 500], ["MTPAR", "mtpar", 186390000, 222], ["Pref. de Cuiabá", "pref-de-cuiaba", 111845000, 133],
    ["DNIT", "dnit", 74200000, 88], ["SES-MT", "ses-mt", 47800000, 57]];
  const protocolado = 692730000, medido = 841265000;
  const meses = [[6.1, 5.2], [4.8, 5.9], [5.6, 4.4], [7.2, 5.8], [6.9, 7.0], [7.8, 6.3], [8.4, 7.5], [7.1, 8.0], [8.9, 6.6], [9.3, 8.7],
    [7.579, 7.62], [medido / 1e8, protocolado / 1e8]];   // em milhoes de reais
  return {
    hoje: "2026-11-30", competencia: "2026-11",
    medido: { valor_centavos: medido, anterior: { competencia: "2026-10", valor_centavos: 757900000 } },
    protocolado: { valor_centavos: protocolado, anterior: { competencia: "2026-10", ate: "2026-10-30", valor_centavos: 762000000 } },
    por_contratante: barras.map(([contratante, chave, valor, mil]) => ({ contratante, chave, valor_centavos: valor, participacao_por_mil: mil })),
    obras: { protocoladas: 14, ativas: 22, percentual_por_mil: 636 },
    etapas: { em_analise_centavos: 231000000, boletim_centavos: 118000000, protocolado_centavos: protocolado },
    meses: meses.map(([m, p], i) => ({ competencia: mesAntes("2026-11", 11 - i), medido_centavos: Math.round(m * 1e8), protocolado_centavos: Math.round(p * 1e8) })),
  };
};

/** Os vencimentos da Inicio, que vem com os avisos (GET /api/inicio?vencimentos=1, issue #947): muda so' o campo
 *  `vencimentos` da resposta verdadeira (para o `ajustar` da prova). `vazio`: nenhum; `prototipo`: os do prototipo
 *  aprovado; `mais`: linhas alem das seis da tela, para provar o "Ver todos" que abre a tabela. */
export const vencimentosSimulados = ({ vazio = false, prototipo = false, mais = 0 } = {}) => resposta => {
  const itens = vazio ? [] : prototipo ? INI_PROTO_VENCIMENTOS : [...INI_VENCIMENTOS, ...Array.from({ length: mais }, (_, i) =>
    venc("vigencia_vencendo", "prazo", "Pedir prorrogação", "Fim da vigência", `Obra Exemplo ${i + 1}`, "SINFRA", 60 + i, { contrato_id: 20 + i }))];
  return { ...resposta,
    vencimentos: { itens, total: itens.length, na_tela: 6, grupos: iniGrupos(itens), limites: { critico_ate_dias: 15, breve_ate_dias: 45 } } };
};

/** A resposta de GET /api/inicio/painel. `barras`: quantas contratantes o servidor mandaria (mais de seis viram cinco e "Outros");
 *  `vazio`: sem medido, sem barras e sem obra ativa; `prototipo`: o medido sobe e o protocolado cai. Os vencimentos
 *  nao vem mais no painel (`vencimentosSimulados`). */
export const inicioSimulado = ({ barras = 5, vazio = false, prototipo = false } = {}) => {
  if (prototipo) return inicioDoPrototipo();
  const medido = vazio ? 0 : iniCentavos(INI_MESES[11]), protocolado = vazio ? 0 : iniCentavos(INI_PROTOCOLADO[11]);
  const base = INI_BARRAS.slice(0, Math.min(barras, INI_BARRAS.length));
  const linhas = base.length > 6 ? [...base.slice(0, 5), ["Outros", null, base.slice(5).reduce((n, b) => n + b[2], 0)]] : base;
  const total = linhas.reduce((n, l) => n + l[2], 0);
  const porMil = linhas.map(l => Math.round(l[2] * 1000 / total));
  porMil[0] += 1000 - porMil.reduce((n, v) => n + v, 0);
  const valores = linhas.map(l => Math.round(medido * l[2] / total));
  valores[0] += medido - valores.reduce((n, v) => n + v, 0);   // as barras somam o medido, como no servidor
  return {
    hoje: "2026-11-30", competencia: INI_COMPETENCIA,
    medido: { valor_centavos: medido, anterior: vazio ? null : { competencia: mesAntes(INI_COMPETENCIA, 1), valor_centavos: 757900000 } },
    protocolado: { valor_centavos: protocolado,
      anterior: vazio ? null : { competencia: mesAntes(INI_COMPETENCIA, 1), ate: "2026-10-30", valor_centavos: 740000000 } },
    por_contratante: vazio ? [] : valores.map((v, i) => ({ contratante: linhas[i][0], chave: linhas[i][1], valor_centavos: v, participacao_por_mil: porMil[i] })),
    obras: vazio ? { protocoladas: 0, ativas: 0, percentual_por_mil: null } : { protocoladas: 14, ativas: 22, percentual_por_mil: 636 },
    etapas: { em_analise_centavos: vazio ? 0 : iniCentavos(231), boletim_centavos: vazio ? 0 : iniCentavos(118), protocolado_centavos: protocolado },
    meses: INI_MESES.map((m, i) => ({ competencia: mesAntes(INI_COMPETENCIA, 11 - i), medido_centavos: vazio ? 0 : iniCentavos(m),
      protocolado_centavos: vazio ? 0 : iniCentavos(INI_PROTOCOLADO[i]) })),
  };
};

// As familias de valor no Fechamento (#805): dois anos, para o medido de cada mes ter o mesmo mes do ano anterior, e
// as leituras da diferenca entre o aprovado e o pedido. Julho: um corte critico. Agosto: um corte que, no mes, fica
// pequeno, ao lado de uma medicao dentro da tolerancia de arredondamento (R$ 0,03). Setembro: uma medicao com o pedido
// gravado dez vezes menor (aprovado acima do pedido: so' aparece na linha dela) e outra igual; o mes sai "igual ao
// pedido". Outubro: so' arredondamento, mais uma medicao em analise, que nao e' diferenca. Novembro e' o mes em curso,
// sem variacao. Valores de centenas de milhoes, para a tabela ser provada com o numero largo. Tudo inventado; a obra
// e a primeira medicao de cada mes sao as da prova.
const FCH_TOLERANCIA = 5;      // o que o servidor conta como arredondamento do orgao, em centavos
const fchMedicao = (aprovado, pedido, recebido, emAnalise = 0) => {
  const falta = pedido - aprovado;
  return { medido_centavos: aprovado + emAnalise, aprovado_centavos: aprovado, protocolado_centavos: aprovado, recebido_centavos: recebido,
    em_aberto_centavos: aprovado - recebido, em_aberto_notas_centavos: aprovado - recebido, em_aberto_repasse_centavos: 0,
    sem_nota_centavos: 0, aprovado_com_pedido_centavos: aprovado, pedido_do_aprovado_centavos: pedido,
    abaixo_do_pedido_centavos: falta > FCH_TOLERANCIA ? falta : 0, acima_do_pedido_centavos: -falta > FCH_TOLERANCIA ? -falta : 0 };
};
const igual = v => [fchMedicao(v, v, v)];
// a medicao aprovada que ainda nao foi protocolada (o selo "N sem protocolo" do mes, Financeiro)
const semProtocolo = v => ({ ...fchMedicao(v, v, 0), protocolado_centavos: 0, em_aberto_centavos: 0, em_aberto_notas_centavos: 0 });
// a competencia atual dos simulados e o ultimo mes encerrado, o do acumulado "Ate' outubro"
const FCH_MES_ATUAL = "11";
const FCH_ATE = "10";
const FCH_MESES = [
  ["2025-07", igual(3391300001)], ["2025-08", igual(2644600003)], ["2025-09", igual(2341800005)], ["2025-10", igual(2273400007)],
  ["2026-07", [fchMedicao(2305000001, 2340000001, 2287000001)]],                                              // corte de 1,5%
  ["2026-08", [fchMedicao(1894000003, 1906400003, 1894000003), fchMedicao(1200000000, 1200000003, 1200000000)]],   // corte e arredondamento
  ["2026-09", [fchMedicao(1768000005, 1768000005, 842000005), fchMedicao(600000000, 60000000, 600000000)]],         // igual e acima
  ["2026-10", [fchMedicao(1873000007, 1873000009, 1624000007), fchMedicao(0, 0, 0, 555000000)]],                    // arredondamento e analise
  ["2026-11", [fchMedicao(0, 0, 0, 310000009), semProtocolo(450000011)]],                                    // o mes em curso
];
// o acima do pedido e' so' da medicao: nao soma
const FCH_SOMAVEIS = Object.keys(fchMedicao(0, 0, 0)).filter(k => k !== "acima_do_pedido_centavos");
const fchSoma = linhas => Object.fromEntries(FCH_SOMAVEIS.map(k => [k, linhas.reduce((t, x) => t + x[k], 0)]));
export const fechamentoComValores = reg => {
  let numero = 0;
  const meses = FCH_MESES.map(([comp, linhas]) => {
    const medicoes = linhas.map((x, j) => {
      numero += 1;
      const situacao = x.recebido_centavos && x.em_aberto_centavos ? "paga_em_parte" : x.recebido_centavos ? "recebida"
        : x.aprovado_centavos && !x.protocolado_centavos ? "aprovada_sem_protocolo" : !x.aprovado_centavos ? "em_analise" : "em_aberto";
      return { ...x, medicao_id: j === 0 ? reg.medicao : 9500 + numero, contrato_id: reg.obra, obra: "Obra Exemplo", obra_numero: null,
        numero, tipo: "execucao", competencia: comp, situacao,
        notas: x.protocolado_centavos ? [{ nota_id: 9400 + numero, numero: String(900 + numero) }] : [] };
    });
    const soma = fchSoma(medicoes);
    const semProtocolo = medicoes.filter(x => !x.protocolado_centavos && x.medido_centavos).length;
    return { competencia: comp, ...soma, sem_protocolo: semProtocolo,
      aprovadas_sem_protocolo: medicoes.filter(x => x.situacao === "aprovada_sem_protocolo").length,
      obras: [{ contrato_id: reg.obra, obra: "Obra Exemplo", obra_numero: null, ...soma, sem_protocolo: semProtocolo, medicoes }] };
  });
  const doAno = ano => meses.filter(m => m.competencia.startsWith(ano));
  const cobertura = ano => { const t = fchSoma(doAno(ano)); return { aprovado_centavos: t.aprovado_centavos,
    com_nota_centavos: t.aprovado_centavos, sem_nota_centavos: 0, medicoes_sem_nota: 0, percentual: 100, medicoes: [] }; };
  const ate = ano => fchSoma(doAno(ano).filter(m => m.competencia.slice(5) <= FCH_ATE));
  const porAno = { 2025: { ...fchSoma(doAno("2025")), meses: 4 }, 2026: { ...fchSoma(doAno("2026")), meses: 5 } };
  return {
    anos: ["2025", "2026"], competencia_atual: `2026-${FCH_MES_ATUAL}`, meses, por_ano: porAno,
    acumulado: { ate_mes: FCH_ATE, 2025: ate("2025"), 2026: ate("2026") },
    por_contratante: { 2025: fchPorContratante(porAno[2025]), 2026: fchPorContratante(porAno[2026]) },
    cobertura: { 2025: cobertura("2025"), 2026: cobertura("2026") }, notas_diferem: [], pares_mistos: [],
    diferenca_critica_por_mil: 5, total_a_receber_liberado: true,
    baixas_rm: { lidas_em: `${dataEm(hojeDaProva())}T08:10`, atrasadas: false },
  };
};

// #815 e Financeiro (docs/adr/0023): a vista Por contratante com o que o cadastro de exemplo nao tem (ele tem um
// orgao so'). O total de cada ano repartido entre quatro contratantes, o ultimo de nome comprido e sem pagina (sem
// orgao no cadastro); cada coluna das linhas soma o total do ano, como no servidor, com o resto no primeiro. `vazio`
// e' a pagina sem lancamento nenhum; `trava`, o total a receber nao liberado. Valores inventados.
const FCH_CONTRATANTES = [["SINFRA", "sinfra", 560], ["MTPAR", "mtpar", 250], ["Pref. Várzea Grande", "pref-vg", 120],
  ["Secretaria Municipal de Infraestrutura e Obras de Exemplo do Norte", null, 70]];
function fchPorContratante(total) {
  const linhas = FCH_CONTRATANTES.map(([contratante, chave, porMil]) => ({ contratante, contratante_chave: chave,
    ...Object.fromEntries(FCH_SOMAVEIS.map(k => [k, Math.floor(total[k] * porMil / 1000)])), participacao_medido_por_mil: porMil }));
  for (const k of FCH_SOMAVEIS) linhas[0][k] += total[k] - linhas.reduce((t, x) => t + x[k], 0);
  return linhas;
}
export const fechamentoEmAbas = ({ vazio = false, trava = false } = {}) => reg => {
  const f = fechamentoComValores(reg);
  if (trava) return { ...f, total_a_receber_liberado: false };
  if (!vazio) return f;
  const zero = fchSoma([]);
  const semCobertura = { aprovado_centavos: 0, com_nota_centavos: 0, sem_nota_centavos: 0, medicoes_sem_nota: 0, percentual: null, medicoes: [] };
  return { ...f, meses: [], por_ano: { 2025: { ...zero, meses: 0 }, 2026: { ...zero, meses: 0 } },
    acumulado: { ate_mes: null, 2025: zero, 2026: zero }, por_contratante: { 2025: [], 2026: [] },
    cobertura: { 2025: semCobertura, 2026: semCobertura } };
};

export const obrasComAParte = obras => obras.map((o, i) => ({ ...o, posicao: { ...o.posicao, a_receber_ano_inicial: "2025",
  a_receber_anterior_centavos: i === 0 ? 70003 : 0, a_receber_sem_atualizacao_centavos: i === 0 ? 40001 : 0 } }));

// #805, Resumo das medicoes em quadro por etapa: o mes que o cadastro de exemplo nao tem (ele tem uma obra com
// medicao). As obras e os contratantes sao os da carteira simulada acima; os valores sao inventados. Medicao em cada
// etapa; cartao com o tempo parado em cada situacao (chegou hoje, em andamento, vence em breve, critico), que e' o
// `parada` da fila de trabalho: no protocolado, sem prazo do orgao (a MTPAR), dentro do prazo e alem dele; aprovado
// abaixo do pedido (pequeno e critico) e acima dele; recebida com os dias da nota ao recebimento; planilha/carta
// ainda nao enviada; obras sem medicao (uma que nunca mediu) e meses anteriores em aberto de tres competencias.
// O protocolado tem a variacao do acumulado contra a mesma altura e o recebido vem sem lastro (sem variacao). `contratante` recorta
// como o servidor (a MTPAR fica com quatro etapas vazias); `vazio` e' o mes sem medicao nenhuma.
// A resposta verdadeira da' o dia, a competencia e de quando e' o dado; o resto e' trocado.
const ETAPAS_DO_RESUMO = ["em_analise", "boletim", "nota", "protocolado", "recebido"];
const porNome = (a, b) => a.localeCompare(b, "pt-BR");
export const resumoEmQuadro = ({ contratante = null, vazio = false } = {}) => resposta => {
  const hoje = Date.parse(`${resposta.hoje}T00:00:00Z`), mes = resposta.mes;
  let id = 9600;
  // a linha de uma medicao: a etapa da vez e, de cada etapa alcancada, a data (ha' quantos dias). O `parada` e' o da
  // fila de trabalho: os limites do SIGA fora do protocolado; nele, em andamento (sem prazo do orgao nem data esperada,
  // decisao do dono de 03/12/2026)
  const linha = (contrato_id, obra, quem, titulo, etapa, valor, dias, uteis, extra = {}) => {
    id += 1;
    const pos = ETAPAS_DO_RESUMO.indexOf(etapa), recebida = etapa === "recebido";
    const etapas = ETAPAS_DO_RESUMO.map((e, i) => ({ etapa: e,
      situacao: i > pos ? "futuro" : i < pos || recebida ? "feito" : "atual",
      data: i > pos || dias === null ? null : dataEm(hoje, -(dias + (pos - i) * 6)) }));
    const situacao = dias === null ? null : dias === 0 ? "feito"
      : etapa === "protocolado" || uteis < 5 ? "andamento" : uteis < 10 ? "breve" : "critico";
    const parada = recebida ? null : { desde: dias === null ? null : dataEm(hoje, -dias), dias_uteis: dias === null ? null : uteis,
      hoje: dias === 0, situacao, revisao: null };
    return { contrato_id, obra, contratante: quem, medicao_id: id, medicao_ids: [id], titulo, numero: parseInt(titulo, 10) || 1, tipo: "execucao",
      competencia: mes, etapa, etapas, valor_centavos: valor * REAIS, parada, recebida_em: recebida ? dataEm(hoje, -dias) : null,
      dias_da_nota_ao_recebimento: null,
      pedido_do_aprovado_centavos: null, abaixo_do_pedido_centavos: null, acima_do_pedido_centavos: null, ...extra };
  };
  const comPedido = (pedido, abaixo = 0, acima = 0) => ({ pedido_do_aprovado_centavos: pedido * REAIS,
    abaixo_do_pedido_centavos: abaixo * REAIS, acima_do_pedido_centavos: acima * REAIS });
  const doMes = vazio ? [] : [
    linha(9001, "Avenida Alfa", "SINFRA", "29ª Medição", "em_analise", 500_000, 12, 9),
    linha(9010, "Hospital Capa", "SES-MT", "5ª Medição", "em_analise", 200_000, 16, 11),
    linha(9005, "Bairros Épsilon", "SINFRA", "11ª Medição", "boletim", 400_000, 0, 0, comPedido(401_000, 1_000)),
    linha(9002, "Corredor Beta", "SINFRA", "6ª Medição", "nota", 3_000_000, 1, 1, comPedido(3_000_000)),
    linha(9009, "Orla Iota", "Pref. Cuiabá", "30ª Medição", "nota", 800_000, 8, 6, comPedido(790_000, 0, 10_000)),
    { ...linha(9007, "Trevo Eta", "MTPAR", "25ª Medição + Reajuste", "protocolado", 2_000_000, 6, 4, comPedido(2_000_000)), medicao_ids: [9690, 9691] },
    linha(9008, "Anel Teta", "MTPAR", "8ª Medição", "protocolado", 600_000, 11, 8),
    // #914: reapresentada duas vezes; os dias contam do primeiro protocolo, a revisao vai embaixo
    reapresentada(linha(9004, "Quartel Delta", "SINFRA", "14ª Medição", "protocolado", 200_000, 12, 8), 2, dataEm(hoje, -3)),
    linha(9015, "Viaduto Ômicron", "SES-MT", "3ª Medição", "protocolado", 250_000, 16, 11),
    linha(9003, "Estações Gama", "SINFRA", "8ª Medição", "recebido", 15_000_000, 5, null, { ...comPedido(15_000_000), dias_da_nota_ao_recebimento: 4 }),
    linha(9001, "Avenida Alfa", "SINFRA", "Reajuste da 28ª Medição", "recebido", 2_000_000, 9, null,
      { tipo: "reajuste", ...comPedido(2_500_000, 500_000), dias_da_nota_ao_recebimento: 31 }),
    // a planilha/carta gerada e ainda nao enviada: existe, sem valor e sem etapa
    { ...linha(9004, "Quartel Delta", "SINFRA", "1ª de Projeto", "antes", 0, 4, 3), tipo: "projeto", valor_centavos: null,
      etapas: ETAPAS_DO_RESUMO.map(e => ({ etapa: e, situacao: "futuro", data: null })) },
  ];
  const semMedicao = vazio ? [] : [
    { contrato_id: 9011, obra: "Complexo Lambda", contratante: "SINFRA", ultima: { medicao_id: 9701, titulo: "7ª Medição", competencia: mesAntes(mes, 3), etapa: "recebido" } },
    { contrato_id: 9012, obra: "Ponte Mi", contratante: "SINFRA", ultima: { medicao_id: 9702, titulo: "3ª Medição", competencia: mesAntes(mes, 1), etapa: "protocolado" } },
    { contrato_id: 9013, obra: "Praça Ni", contratante: "Pref. Cuiabá", ultima: { medicao_id: 9703, titulo: "14ª Medição", competencia: mesAntes(mes, 11), etapa: "recebido" } },
    { contrato_id: 9014, obra: "Rodovia Csi lote 2", contratante: "MTPAR", ultima: null },
  ];
  const deAntes = (meses, ...linhas) => linhas.map(l => ({ ...l, competencia: mesAntes(mes, meses) }));
  const anteriores = vazio ? [] : [
    ...deAntes(7, linha(9009, "Orla Iota", "Pref. Cuiabá", "23ª Medição", "protocolado", 900_000, 190, 128)),
    ...deAntes(2, linha(9002, "Corredor Beta", "SINFRA", "14ª Medição", "protocolado", 3_000_000, 48, 33, comPedido(3_010_000, 10_000)),
      linha(9007, "Trevo Eta", "MTPAR", "23ª Medição", "protocolado", 4_000_000, 51, 35)),
    ...deAntes(1, linha(9001, "Avenida Alfa", "SINFRA", "28ª Medição", "protocolado", 5_000_000, 20, 14),
      linha(9003, "Estações Gama", "SINFRA", "7ª Medição", "nota", 10_000_000, 15, 10),
      linha(9008, "Anel Teta", "MTPAR", "7ª Medição", "em_analise", 600_000, 40, 28)),
  ];
  const quantas = ls => ls.reduce((n, l) => n + l.medicao_ids.length, 0);
  const soma = ls => ls.reduce((n, l) => n + (l.valor_centavos ?? 0), 0);
  const porEtapa = ls => ["antes", ...ETAPAS_DO_RESUMO].map(e => {
    const daEtapa = ls.filter(l => l.etapa === e);
    return { etapa: e, medicoes: quantas(daEtapa), valor_centavos: soma(daEtapa) };
  });
  const contratantes = [...new Set([...doMes, ...anteriores].map(l => l.contratante))].sort(porNome).map(n => ({ contratante: n,
    medicoes: quantas(doMes.filter(l => l.contratante === n)), anteriores: quantas(anteriores.filter(l => l.contratante === n)) }));
  const recorte = ls => (contratante ? ls.filter(l => l.contratante === contratante) : ls);
  const linhasDoMes = recorte(doMes), linhasDeAntes = recorte(anteriores);
  const grupos = [...new Set(linhasDoMes.map(l => l.contratante))].sort(porNome).map(n => {
    const ls = linhasDoMes.filter(l => l.contratante === n).sort((a, b) => porNome(a.obra, b.obra));
    return { contratante: n, medicoes: quantas(ls), valor_centavos: soma(ls), linhas: ls };
  });
  const medido = soma(linhasDoMes);
  const acumulado = soma(linhasDoMes.filter(l => l.etapa === "protocolado" || l.etapa === "recebido"));
  // o mesmo dia de hoje, um mes antes (o dia 29 em diante fica no 28, para caber em qualquer mes)
  const d = new Date(hoje), ate = dataEm(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, Math.min(28, d.getUTCDate())));
  return { ...resposta, contratante, contratantes, etapas: porEtapa(linhasDoMes),
    // o medido subiu contra o mes anterior e ficou estavel contra o mesmo mes do ano anterior
    medido: { valor_centavos: medido, mes_anterior: medido ? { competencia: mesAntes(mes, 1), valor_centavos: Math.round(medido / 1.068) } : null,
      ano_anterior: medido ? { competencia: mesAntes(mes, 12), valor_centavos: Math.round(medido / 0.99) } : null },
    // o protocolado compara o acumulado (o que esta' na etapa e o que ja' foi recebido), que subiu contra o da
    // competencia anterior na mesma altura, embora o valor da etapa seja bem menor: o orgao pagou cedo. O recebido
    // nao tem lastro (sem variacao)
    protocolado_acumulado_centavos: acumulado,
    mesma_altura: medido ? { competencia: mesAntes(mes, 1), ate, protocolado_acumulado_centavos: Math.round(acumulado / 1.09), recebido_centavos: null } : null,
    diferenca_critica_por_mil: 5, grupos, sem_medicao: recorte(semMedicao), anteriores_etapas: porEtapa(linhasDeAntes),
    anteriores: [...new Set(linhasDeAntes.map(l => l.competencia))].sort().map(c => {
      const ls = linhasDeAntes.filter(l => l.competencia === c);
      return { competencia: c, medicoes: quantas(ls), valor_centavos: soma(ls), linhas: ls };
    }) };
};

// #805, Obras por contratante: a carteira que o cadastro de exemplo nao tem (ele tem um orgao so', duas obras em
// andamento e nenhuma medicao no mes fechado). Quatro contratantes (as siglas sao as que o codigo conhece; as obras e
// os valores sao inventados): obra devagar, em atencao e adiantada; obra paralisada, com a execucao vencida, em
// encerramento e encerrada; contratante com e sem prazo de pagamento; medido do mes subindo, caindo, estavel e sem
// medicao. `carteiraSimulada` troca o /api/contratos e `painelDaCarteira` ajusta o /api/diretoria com o farol, os
// motivos, os avisos criticos e o prazo de pagamento dessas obras. As competencias andam com o dia da prova.
const competenciaHa = meses => { const h = new Date(); return new Date(Date.UTC(h.getFullYear(), h.getMonth() - meses, 1)).toISOString().slice(0, 7); };
const REAIS = 100;
const daCarteira = (id, nome, contratante, chave, x) => {
  const vigente = x.vigente * REAIS, medido = x.medido * REAIS, fim = hojeDaProva() + (x.dias ?? 200) * DIA;
  return {
    id, orgao: x.orgao ?? contratante, contratante, contratante_chave: chave, orgao_sub: x.sub ?? null, numero_instrumento: `00${id - 9000}/2025/00/00-EXEMPLO`,
    nome_curto: nome, estado: x.estado ?? "ativo", encerramento_iniciado_em: x.encerramento ?? null, entidade_id: 1, percentual_direito_bp: x.bp ?? 10000,
    valor_vigente_centavos: vigente, valor_vigente_execucao_centavos: vigente, medido_centavos: medido, saldo_centavos: vigente - medido,
    execucao_fim_vigente: dataEm(fim), vigencia_fim_vigente: dataEm(fim, 90), dias_execucao: x.dias ?? 200, dias_vigencia: (x.dias ?? 200) + 90,
    vigencia_automatica: false, paralisada_desde: x.paralisada ?? null, pedido_prorrogacao: null,
    posicao: { vigente_centavos: vigente, medido_centavos: medido, saldo_centavos: vigente - medido, a_receber_centavos: (x.receber ?? 0) * REAIS,
      a_receber_ano_inicial: "2025", a_receber_anterior_centavos: 0, a_receber_sem_atualizacao_centavos: 0 },
    andamento: { ritmo_centavos: x.ritmo == null ? null : x.ritmo * REAIS, necessario_centavos: x.necessario == null ? null : x.necessario * REAIS,
      leitura: leituraSimulada(x.ritmo, x.necessario, x.fora) },
    medido_mes: { competencia: competenciaHa(1), valor_centavos: (x.mes ?? 0) * REAIS, referencia_competencia: competenciaHa(2),
      referencia_centavos: (x.antes ?? 0) * REAIS },
  };
};
const CARTEIRA = () => [
  // SINFRA: devagar (40% e 17% do necessario), adiantada, em atencao, em encerramento e uma encerrada
  daCarteira(9001, "Avenida Alfa", "SINFRA", "sinfra", { orgao: "SINFRA - SUEF II", sub: "SUEF II", vigente: 120_000_000, medido: 60_000_000,
    ritmo: 3_000_000, necessario: 7_500_000, mes: 4_000_000, antes: 5_000_000 }),
  daCarteira(9002, "Corredor Beta", "SINFRA", "sinfra", { orgao: "SINFRA - SUPU", sub: "SUPU", bp: 4900, vigente: 210_000_000, medido: 180_000_000,
    ritmo: 4_100_000, necessario: 3_600_000, mes: 3_300_000, antes: 2_800_000, receber: 3_900_000, dias: 90 }),
  daCarteira(9003, "Estações Gama", "SINFRA", "sinfra", { orgao: "SINFRA - SUPU", sub: "SUPU", vigente: 180_000_000, medido: 63_000_000,
    ritmo: 7_000_000, necessario: 39_000_000, mes: 15_000_000, antes: 10_000_000, dias: 40 }),
  daCarteira(9004, "Quartel Delta", "SINFRA", "sinfra", { orgao: "SINFRA - SUEF II", sub: "SUEF II", vigente: 12_000_000, medido: 5_600_000,
    ritmo: 500_000, necessario: 600_000, mes: 600_000, antes: 600_000, receber: 600_000, dias: 250 }),
  daCarteira(9005, "Bairros Épsilon", "SINFRA", "sinfra", { orgao: "SINFRA - SUPU", sub: "SUPU", vigente: 8_000_000, medido: 7_900_000,
    ritmo: 300_000, necessario: null, mes: 200_000, antes: 500_000, dias: 4, encerramento: dataEm(hojeDaProva(), -20) }),
  daCarteira(9006, "Travessia Zeta", "SINFRA", "sinfra", { orgao: "SINFRA - SUEF II", sub: "SUEF II", vigente: 30_000_000, medido: 30_000_000,
    estado: "encerrado", ritmo: null, necessario: null, dias: -400 }),
  // MTPAR, sem prazo de pagamento no sistema: uma com a execucao vencida e uma em atencao
  daCarteira(9007, "Trevo Eta", "MTPAR", "mtpar", { vigente: 90_000_000, medido: 75_000_000, ritmo: 900_000, necessario: null,
    mes: 3_100_000, antes: 4_000_000, receber: 7_100_000, dias: -25 }),
  daCarteira(9008, "Anel Teta", "MTPAR", "mtpar", { vigente: 125_000_000, medido: 50_000_000, ritmo: 2_000_000, necessario: 2_500_000, dias: 900 }),
  // Pref. Cuiaba: uma obra paralisada
  daCarteira(9009, "Orla Iota", "Pref. Cuiabá", "pref-cuiaba", { vigente: 65_000_000, medido: 37_000_000, estado: "suspenso",
    paralisada: dataEm(hojeDaProva(), -100), ritmo: 300_000, necessario: null, mes: 900_000, antes: 900_000, receber: 900_000 }),
  // SES-MT: uma obra adiantada, sem nada pendente e sem medicao no mes (o contratante fica "Em dia")
  daCarteira(9010, "Hospital Capa", "SES-MT", "ses-mt", { vigente: 170_000_000, medido: 160_000_000, ritmo: 5_000_000, necessario: 4_000_000, dias: 75 }),
  // SINFRA, decisao do dono de 18/11/2026: devagar (40% do necessario) e sem aviso nenhum. Na pagina do contratante a
  // Situacao diz o motivo do andamento, e nao "Em dia"
  daCarteira(9016, "Ponte Pi", "SINFRA", "sinfra", { orgao: "SINFRA - SUEF II", sub: "SUEF II", vigente: 54_000_000, medido: 16_200_000,
    ritmo: 3_000_000, necessario: 7_500_000, mes: 1_100_000, antes: 1_000_000, dias: 400 }),
];
export const carteiraSimulada = () => CARTEIRA_INTEIRA();

const farolDaCarteira = (o, farol, motivos = []) => ({
  contrato_id: o.id, seq: o.id - 9000, obra: o.nome_curto, contratante: o.contratante, empreita: o.percentual_direito_bp === 10000 ? "PRÓPRIA" : "CONSÓRCIO",
  direito: o.percentual_direito_bp / 10000, pi_va: o.posicao.vigente_centavos, faturados: o.posicao.medido_centavos, saldo: o.posicao.saldo_centavos,
  status: "EM ANDAMENTO", termino: o.execucao_fim_vigente, vigencia: o.vigencia_fim_vigente, farol,
  motivo: motivos.map(m => m[1]).join("; "),
  motivos: motivos.map(([nivel, texto]) => ({ tipo: "simulado", nivel, dias: null, valor_centavos: null, texto })) });
const MOTIVOS = {
  9001: ["vermelho", [["critico", "14ª Medição: aprovado 20% abaixo do pedido"], ["atencao", "garantia vence em 30 dias"]]],
  9002: ["atencao", [["atencao", "prorrogação pedida há 10 dias"]]],
  9003: ["vermelho", [["critico", "garantia não cobre o fim da execução"], ["acao", "execução termina em 40 dias"], ["atencao", "reajuste esperando apostilamento"]]],
  9005: ["acao", [["acao", "execução termina em 5 dias"]]],
  9007: ["vermelho", [["critico", "execução venceu há 25 dias"]]],
  9009: ["atencao", [["atencao", "obra paralisada há 100 dias"]]],
};
export const painelDaCarteira = painel => {
  const emAndamento = CARTEIRA_INTEIRA().filter(o => o.estado !== "encerrado");
  const obras = emAndamento.map(o => farolDaCarteira(o, ...(MOTIVOS[o.id] ?? ["verde", []])));
  return { ...painel, obras, prazo_pagamento: { SINFRA: 45, "Pref. Cuiabá": 60, "SES-MT": 40 },
    reajustes_apostilamento: { competencias: 3, valor_centavos: 40_000_000, obras: [
      { contrato_id: 9003, obra: "Estações Gama", competencias: 2, valor_centavos: 30_000_000 },
      { contrato_id: 9004, obra: "Quartel Delta", competencias: 1, valor_centavos: 10_000_000 }] },
    avisos: obras.flatMap(o => o.motivos.map(m => ({ tipo: m.tipo, nivel: m.nivel, publico: ["diretoria"], contrato_id: o.contrato_id, obra: o.obra,
      dias: null, valor_centavos: null, mensagem: `${o.obra}: ${m.texto}`, destino: { tela: "contrato", id: o.contrato_id, aba: "prazos" } }))) };
};

// A reconciliacao com o grupo "Títulos baixados no RM por valor menor" (docs/adr/0006): o banco da prova nao tem titulo
// baixado com diferenca. Uma linha com medicao e outra de nota sem medicao, na primeira obra da prova.
// A Conferencia com o RM com dois titulos baixados por valor menor: um da medicao da prova, outro de nota sem medicao.
export const conferenciaComBaixadas = (conf, reg) => ({ ...conf, baixados_com_diferenca: [
  { titulo_id: 9301, nota_id: 9311, contrato_id: reg.obra, obra: "Obra de exemplo", obra_numero: "001/2025", medicao_id: reg.medicao,
    titulo: "Medição 1", competencia: "2025-04", numero_nf: "101", serie: "1", valor_original_centavos: 38000001,
    valor_baixado_centavos: 37800000, diferenca_centavos: 200001, data_baixa: "2025-07-10" },
  { titulo_id: 9302, nota_id: 9312, contrato_id: reg.obra, obra: "Obra de exemplo", obra_numero: "001/2025", medicao_id: null,
    competencia: null, numero_nf: "115", serie: null, valor_original_centavos: 50001, valor_baixado_centavos: 40000,
    diferenca_centavos: 10001, data_baixa: null }] });

// A obra paralisada e a obra em encerramento: o cabecalho muda o selo do estado e a aba Prazos mostra a paralisacao
// (sem o selo dos dias da execucao) ou o cartao do encerramento.
// `extra`: desde quando a obra esta' assim (`status_desde`) e a ordem de paralisacao (`paralisada_desde`), que o
// painel "Prazo" mostra no lugar dos dias do prazo.
export const cabecalhoCom = (status, extra = {}) => cabecalho => ({ ...cabecalho, status, ...extra });
export const prazosParalisada = prazos => ({
  ...prazos, situacao: { ...prazos.situacao, paralisacao: { desde: "2026-08-03", numero: "OP-01/2026" }, encerramento: null },
});
export const prazosEmEncerramento = prazos => ({
  ...prazos, situacao: { ...prazos.situacao, paralisacao: null,
    encerramento: { desde: "2026-10-01", marcos: { recebimento_provisorio: "2026-10-15" }, conclusao_comunicada: false } },
});

// O oficio em elaboracao (25/12/2026): o cadastro de exemplo so' traz os ja' enviados, e o cartao dele nunca abria na prova.
// Aqui, o pedido de prazo com a carta assinada, pronto para a previa do e-mail. Numero e nomes inventados.
const OFICIO_SIMULADO = { id: 9601, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "CT-601-EX-2026",
  data_base_mes: null, ciclo: null, dias: 90, justificativa: "Atraso na liberação da frente de serviço.", situacao: "assinado",
  corpo_carta: "Pedimos a prorrogação do prazo de execução por 90 dias.", montado_paginas: 2, assinado_arquivo: "pleitos/exemplo.pdf",
  nome_documento: "CT-601-EX-2026 - Obra de Exemplo - Pedido de prorrogação.pdf", conferencia: { ok: true, avisos: [], paginas_montado: 2, certificado: 0 },
  pendencias: [], enviado_em: null, envio_justificativa: null, criado_em: "2026-12-01 12:00:00",
  anexos: [{ id: 9611, tipo: "cronograma", nome: "cronograma da obra.pdf", tamanho: 340_000 }], exigidos: [{ tipo: "cronograma", rotulo: "Cronograma físico-financeiro" }] };
const PREVIA_DO_OFICIO = { para: ["protocolo@exemplo.gov.br"], copia: ["engenharia@exemplo.com.br"], assunto: "CT-601-EX-2026: pedido de prazo, Obra de Exemplo",
  corpo: "Bom dia.\n\nSegue o pedido de prorrogação.", anexos: [{ nome: OFICIO_SIMULADO.nome_documento, tamanho: 180_000 }], total: 180_000, limite: 26_214_400, pendencias: [] };
/** `envio`: a resposta do servidor ao Enviar ({ corpo } ou { status, corpo }). */
export const comOficio = envio => [
  { caminho: /^\/api\/contratos\/\d+\/prazos$/, ajustar: prazos => ({ ...prazos, pleitos: [OFICIO_SIMULADO, ...prazos.pleitos] }) },
  { caminho: /^\/api\/pleitos\/9601\/previa$/, metodo: "POST", corpo: PREVIA_DO_OFICIO },
  ...(envio ? [{ caminho: /^\/api\/pleitos\/9601\/enviar$/, metodo: "POST", ...envio }] : []),
];

// #803: a obra com a execucao em dia, que a de exemplo nao tem (a dela venceu e nao ha' medicao na janela do ritmo:
// o painel "Prazo" mostra "—" no ritmo, no necessario e na conclusao). O fim da execucao vai para o ultimo dia do mes
// daqui a 4 meses, entao restam 5 competencias, e o necessario e' o saldo do topo dividido por elas. `noRitmo`: o
// ritmo acima do necessario (selo "No ritmo do prazo"); senao abaixo, com os dias da conclusao alem do fim. As datas
// andam com o dia da prova, para a linha do tempo nao mostrar vencida a execucao que o painel diz em dia.
const DIA = 86_400_000;
const hojeDaProva = () => { const h = new Date(); return Date.UTC(h.getFullYear(), h.getMonth(), h.getDate()); };
const fimEmDia = () => { const h = new Date(); return Date.UTC(h.getFullYear(), h.getMonth() + 5, 0); };
const dataEm = (ms, dias = 0) => new Date(ms + dias * DIA).toISOString().slice(0, 10);
const diasAte = ms => Math.round((ms - hojeDaProva()) / DIA);
export const cabecalhoEmDia = cabecalho => ({
  ...cabecalho, execucao_fim: dataEm(fimEmDia()), dias_execucao: diasAte(fimEmDia()), execucao_sem_prazo: false,
  nivel_execucao: "normal", vigencia_fim: dataEm(fimEmDia(), 90), dias_vigencia: diasAte(fimEmDia()) + 90, nivel_vigencia: "normal" });
export const fichaComNecessario = noRitmo => ficha => {
  const fim = fimEmDia(), necessario = Math.round(ficha.topo.saldo_centavos / 5);
  return { ...ficha,
    vencimentos: ficha.vencimentos.map(v => (v.chave === "execucao" ? { ...v, data: dataEm(fim), dias: diasAte(fim), nivel: "normal" } : v)),
    ritmo: { ritmo_centavos: Math.round(necessario * (noRitmo ? 5 : 3) / 4), necessario_centavos: necessario, competencias_restantes: 5,
      conclusao: dataEm(fim, noRitmo ? -13 : 70), situacao: noRitmo ? "no_prazo" : "atrasa", dias_alem: noRitmo ? null : 70,
      leitura: leituraSimulada(noRitmo ? 5 : 3, 4) } };
};

// #822: a leitura do andamento como o servidor a manda (`prazos.leitura_do_andamento`): a palavra e o percentual pelo
// corte dele (70% e 100%, por piso) ou, com `fora`, o motivo de a obra ficar fora da regua. A tela so' escreve o que
// vem aqui. `FORA_DA_REGUA`: as obras que a carteira simulada nao tinha, uma de cada motivo (prazo no fim, com e sem
// pedido de prorrogacao; prorrogacao pedida com prazo pela frente; sem medicao ha' tres competencias), com o aviso de
// prazo que elas teriam. `fichaForaDaRegua`: a pagina da obra nesses estados (o selo da conclusao continua, 19/11).
const SEM_LEITURA = { situacao: null, pct: null, motivo: null, prorrogacao_pedida: false, sem_medicao_desde: null,
  atencao_desde_pct: 70, adiantada_desde_pct: 100 };
const leituraSimulada = (ritmo, necessario, fora) => {
  if (fora || ritmo == null || necessario == null || necessario <= 0) return { ...SEM_LEITURA, ...fora };
  const pct = Math.floor(ritmo * 100 / necessario);
  return { ...SEM_LEITURA, pct, situacao: pct >= 100 ? "adiantada" : pct >= 70 ? "atencao" : "devagar" };
};
const FORA_DA_REGUA = () => [
  daCarteira(9011, "Viaduto Lambda", "SINFRA", "sinfra", { orgao: "SINFRA - SUPU", sub: "SUPU", vigente: 64_000_000, medido: 55_000_000,
    ritmo: 1_900_000, necessario: 9_000_000, mes: 2_100_000, antes: 1_700_000, dias: 10,
    fora: { motivo: "prazo_no_fim", prorrogacao_pedida: true, execucao_fim: dataEm(hojeDaProva(), 10) } }),
  daCarteira(9012, "Maternidade Mi", "SINFRA", "sinfra", { orgao: "SINFRA - SUEF II", sub: "SUEF II", vigente: 240_000_000, medido: 5_000_000,
    ritmo: 800_000, necessario: 17_000_000, mes: 900_000, antes: 800_000, dias: 400, fora: { motivo: "prorrogacao_pedida", prorrogacao_pedida: true } }),
  daCarteira(9013, "Complexo Ni", "MTPAR", "mtpar", { vigente: 52_000_000, medido: 47_000_000, ritmo: 750_000, necessario: 1_100_000,
    dias: 100, fora: { motivo: "sem_medicao", sem_medicao_desde: competenciaHa(5) } }),
  daCarteira(9014, "Praça Xi", "Pref. Cuiabá", "pref-cuiaba", { vigente: 9_500_000, medido: 6_500_000, ritmo: 400_000, necessario: 1_500_000,
    mes: 400_000, antes: 400_000, dias: 45, fora: { motivo: "prazo_no_fim", execucao_fim: dataEm(hojeDaProva(), 45) } }),
];
// a carteira que as telas recebem: a de sempre e as obras fora da regua
const CARTEIRA_INTEIRA = () => [...CARTEIRA(), ...FORA_DA_REGUA()];
Object.assign(MOTIVOS, {
  9011: ["vermelho", [["critico", "execução termina em 12 dias"], ["atencao", "prorrogação pedida há 14 dias"]]],
  9012: ["atencao", [["atencao", "prorrogação pedida há 218 dias"]]],
  // 9014 (prazo no fim) fica verde: o aviso de execucao terminando e' so' da operacao, e o farol e' o da diretoria.
  // A Situacao dela diz "Prazo no fim · execução até dd/mm" no lugar de "Em dia" (decisao do dono de 19/11/2026)
});
// a pagina da obra fora da regua. `noFim`: a execucao termina no ultimo dia do mes que vem (duas competencias, a de
// hoje e a seguinte); senao, daqui a 4 meses (cinco), como em `fichaComNecessario`
const fimNoFim = () => { const h = new Date(); return Date.UTC(h.getFullYear(), h.getMonth() + 2, 0); };
const nivelDosDias = dias => (dias <= 30 ? "critico" : dias <= 60 ? "atencao" : "normal");
export const cabecalhoNoFim = cabecalho => {
  const fim = fimNoFim(), dias = diasAte(fim);
  return { ...cabecalho, execucao_fim: dataEm(fim), dias_execucao: dias, execucao_sem_prazo: false, nivel_execucao: nivelDosDias(dias),
    vigencia_fim: dataEm(fim, 90), dias_vigencia: dias + 90, nivel_vigencia: "normal" };
};
export const fichaForaDaRegua = (fora, noFim = false) => ficha => {
  const fim = noFim ? fimNoFim() : fimEmDia(), competencias = noFim ? 2 : 5, dias = diasAte(fim);
  const necessario = Math.round(ficha.topo.saldo_centavos / competencias);
  return { ...ficha,
    vencimentos: ficha.vencimentos.map(v => (v.chave === "execucao" ? { ...v, data: dataEm(fim), dias, nivel: nivelDosDias(dias) } : v)),
    ritmo: { ritmo_centavos: Math.round(necessario / 4), necessario_centavos: necessario, competencias_restantes: competencias,
      // o selo da conclusao continua fora da regua (decisao do dono de 19/11/2026)
      conclusao: dataEm(fim, 190), situacao: "atrasa", dias_alem: 190,
      leitura: leituraSimulada(null, null, fora?.motivo === "prazo_no_fim" ? { ...fora, execucao_fim: dataEm(fim) } : fora) } };
};
export const semAvisoDePrazo = inicio => ({
  ...inicio, avisos: inicio.avisos.filter(a => !["instrumento_pendente", "execucao_vencendo"].includes(a.tipo)) });

// #805: a fila de avisos com o volume que o cadastro de exemplo nao tem: dezenas de vencidos em varias obras (e numa
// empresa), alguns de mais de dois anos, e a agenda dos proximos 90 dias, com pelo menos um aviso de cada assunto da
// pagina (Prazos, Reajustes, Garantias, Certidoes, Medicoes e SIGA). Os tipos sao os do servidor. `publico` e' o
// recorte que o servidor faz para o perfil ("operacao" ou "diretoria"): a diretoria nao recebe certidao, prazo a
// vencer, nota nem SIGA. A primeira obra e' a da prova (`reg.obra`), para o filtro `?obra=` ter o que mostrar; as
// outras nao existem no banco. As datas andam com o dia da prova.
const OBRAS_DOS_AVISOS = ["Obra Própria", "Ponte do Exemplo", "Escola Modelo", "Rodovia Alfa", "Hospital Beta", "Terminal Gama",
  "Praça Delta", "Viaduto Ômega", "Creche Sigma", "Ginásio Lambda", "Avenida Kappa", "Canal Teta", "Parque Zeta",
  "Complexo Esportivo e Cultural do Bairro de Exemplo, 2ª Etapa"];
const dataBR = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const TODOS_VEEM = ["operacao", "diretoria"], SO_OPERACAO = ["operacao"];
export const avisosEmVolume = publico => (inicio, reg) => {
  const hoje = hojeDaProva();
  const id = i => (i === 0 ? reg.obra : 9000 + i);
  // `dias` com sinal no prazo (negativo = venceu); no fato parado "desde", os dias que ja' passaram
  const base = (i, tipo, nivel, dias, sentido, fato, aba, quem = TODOS_VEEM) => {
    const data = dataEm(hoje, sentido === "desde" ? -dias : dias);
    return { tipo, nivel, natureza: "fato", publico: quem, contrato_id: id(i), obra: OBRAS_DOS_AVISOS[i], dias, valor_centavos: null,
      mensagem: `${OBRAS_DOS_AVISOS[i]}: ${fato(dataBR(data))}`, destino: { tela: "contrato", id: id(i), aba }, data, sentido };
  };
  const daMedicao = (i, aviso) => ({ ...aviso, medicao_id: i === 0 ? reg.medicao : 9100 + i });
  const emDocumentos = aviso => ({ ...aviso, destino: { tela: "documentos" }, entidade_id: reg.empresa });
  // Reajustes
  const semResposta = (i, dias) => base(i, "reajuste_sem_resposta", "acao", dias, "desde", d => `pleito de reajuste sem resposta do órgão desde ${d}`, "reajuste");
  const apostilamento = (i, dias) => base(i, "reajuste_apostilamento", "atencao", dias, "desde", d => `apostilamento do reajuste pendente desde ${d}`, "reajuste");
  // Prazos
  const execucao = (i, dias) => (dias < 0
    ? base(i, "instrumento_pendente", "critico", dias, "prazo", d => `execução vencida em ${d}, sem pedido de prorrogação`, "prazos")
    : base(i, "execucao_vencendo", "atencao", dias, "prazo", d => `execução termina em ${d}`, "prazos", SO_OPERACAO));
  const vigencia = (i, dias) => base(i, "vigencia_vencendo", dias < 0 ? "critico" : "atencao", dias, "prazo",
    d => (dias < 0 ? `vigência vencida em ${d}` : `vigência termina em ${d}`), "prazos", SO_OPERACAO);
  // Garantias: as tres abrem lugares diferentes (Documentos e a aba Prazos da obra) e sao do mesmo assunto
  const garantiaAquem = (i, dias) => emDocumentos(base(i, "garantia_aquem_execucao", dias < 0 ? "critico" : "acao", dias, "prazo",
    d => (dias < 0 ? `garantia venceu em ${d}, antes do fim da execução` : `garantia vence em ${d}, antes do fim da execução`), "prazos"));
  const garantia = (i, dias) => emDocumentos(base(i, "garantia_vencendo", "atencao", dias, "prazo", d => `garantia vence em ${d}`, "prazos"));
  const endosso = (i, dias) => base(i, "endosso_garantia", "atencao", dias, "prazo", d => `endosso do seguro-garantia do 2º aditivo vence em ${d}`,
    "prazos", SO_OPERACAO);
  // Medicoes: o pedido sem boletim, o aprovado abaixo do pedido (os dois com o destino padrao, a aba Medicoes) e a nota
  const medicao = (i, dias) => daMedicao(i, [
    base(i, "pedido_sem_boletim", "acao", dias, "desde", d => `3ª Medição: pedido enviado em ${d} sem boletim do órgão`, "medicoes"),
    base(i, "aprovado_abaixo_do_pedido", "acao", dias, "desde", d => `2ª Medição: aprovado abaixo do pedido desde ${d}`, "medicoes"),
    base(i, "nota_ausente_rm", "atencao", dias, "desde", d => `1ª Medição: nota ainda não confirmada no RM desde ${d}`, "notas", SO_OPERACAO),
  ][i % 3]);
  // Certidoes: da empresa, sem obra
  const certidao = (dias, qual) => {
    const data = dataEm(hoje, dias);
    return { tipo: "documentos_empresa", nivel: dias < 0 ? "critico" : "atencao", natureza: "fato", publico: SO_OPERACAO, contrato_id: null,
      obra: null, dias, valor_centavos: null, entidade_id: reg.empresa, entidade: "Construtora Alfa",
      mensagem: `Construtora Alfa: ${qual} ${dias < 0 ? "vencida" : "vence"} em ${dataBR(data)}`, destino: { tela: "documentos" }, data, sentido: "prazo" };
  };
  // SIGA: o processo parado no orgao
  const siga = (i, dias) => ({ ...base(i, "siga_parado", "acao", dias, "desde", d => `processo ORGAO-PRO-2026/00007 em COFIN sem movimentação desde ${d}`,
    "medicoes", SO_OPERACAO), destino: { tela: "siga", processo: 2 } });
  // os vencidos: de 2 a 6 por obra, o mais antigo de cada uma cada vez mais novo (890, 758, 641... dias)
  const vencidos = OBRAS_DOS_AVISOS.flatMap((_, i) => {
    const maisAntigo = Math.max(12, 890 - i * 66 - (i % 3) * 51);
    return [semResposta(i, maisAntigo),
      ...(i % 2 === 0 ? [execucao(i, -Math.round(maisAntigo / 2))] : [garantiaAquem(i, -Math.round(maisAntigo / 3))]),
      ...(i < 9 ? [apostilamento(i, Math.round(maisAntigo / 4))] : []),
      ...(i < 6 ? [medicao(i, 30 + i * 11)] : []),
      ...(i < 3 ? [vigencia(i, -(8 + i * 5)), semResposta(i, 61 + i * 30)] : [])];
  });
  const agenda = [certidao(0, "certidão estadual"), execucao(3, 0), execucao(5, 4), certidao(5, "certidão do FGTS"), vigencia(0, 7),
    garantia(7, 8), endosso(9, 12), garantia(0, 19), certidao(23, "certidão federal"), vigencia(11, 27), garantiaAquem(12, 30),
    garantia(13, 34), vigencia(6, 45), execucao(8, 60), certidao(72, "certidão trabalhista"), vigencia(10, 88)];
  const fila = [...vencidos, certidao(-18, "certidão municipal"), certidao(-3, "certidão trabalhista"), siga(2, 17), ...agenda];
  return { ...inicio, avisos: fila.filter(a => a.publico.includes(publico)) };
};
export const semAvisos = inicio => ({ ...inicio, avisos: [] });

// Uma resposta que a tela nao sabe desenhar: o Inicio cai e a ultima rede ("A tela parou de responder") aparece.
export const RESPOSTA_QUE_QUEBRA = { medido: null };

// #805, Medicoes como fila de trabalho: o mes cheio que o cadastro de exemplo nao tem (as medicoes dele sao de 2025).
// Medicao com cada um (a Lotufo, o faturamento, o orgao), parada ha' pouco e ha' muito, alem do prazo do orgao e
// dentro dele, com o aprovado abaixo (pouco e muito), acima e igual ao pedido, obra de cinco e de tres passos, medicao
// com o reajuste, concluida e obra sem medicao; nos meses anteriores, o que pede acao e o que so' espera pagamento.
// Obras, medicoes e valores inventados (os links das linhas nao abrem nada no banco da prova). As obras sem medicao e a
// lista de obras da janela "Iniciar" sao as verdadeiras, com mais tres inventadas.
// #914: a medicao reapresentada, com a revisao no `parada` (o primeiro protocolo e' o `desde` dele)
const reapresentada = (l, vezes, ultimo) => ({ ...l, parada: { ...l.parada,
  revisao: { primeiro_protocolo_em: l.parada.desde, reapresentacoes: vezes, ultimo_envio_em: ultimo } } });
const NOMES_DOS_PASSOS = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento"];
const paradaDaFila = (dias, situacao) => ({
  desde: dias === null ? null : dataEm(hojeDaProva(), -Math.round(dias * 1.4)), dias_uteis: dias, hoje: dias === 0, situacao,
  revisao: null,
});
const comparadosDaFila = (pedido, aprovado) => {
  const p = pedido === null ? null : pedido * REAIS, a = aprovado === null ? null : aprovado * REAIS, ha = p !== null && a !== null;
  return { pedido_centavos: p, aprovado_centavos: a, aprovado_com_pedido_centavos: ha ? a : null, pedido_do_aprovado_centavos: ha ? p : null,
    abaixo_do_pedido_centavos: ha ? Math.max(0, p - a) : null, acima_do_pedido_centavos: ha ? Math.max(0, a - p) : null };
};
const linhaDaFila = (reg, n, obra, titulo, quem, tem, atual, parada, pedido, aprovado, x = {}) => ({
  contrato_id: 9100 + n, obra, contratante: x.contratante ?? "SINFRA", orgao_sub: x.sub === undefined ? "SUEF II" : x.sub,
  medicao_id: reg.medicao + n * 1000, medicao_ids: [reg.medicao + n * 1000], titulo, competencia: x.competencia ?? competenciaHa(1), com_quem: quem,
  passo: { numero: atual, nome: NOMES_DOS_PASSOS[atual - 1], posicao: tem.indexOf(atual) + 1, total: tem.length },
  passos: tem.map(p => ({ numero: p, nome: NOMES_DOS_PASSOS[p - 1], situacao: p < atual ? "feito" : p === atual ? "atual" : "futuro" })),
  parada, ...comparadosDaFila(pedido, aprovado), acao: x.acao ?? null,
});
const SEIS = [1, 2, 3, 4, 5, 6], CINCO = [2, 3, 4, 5, 6], TRES = [3, 4, 6];
const somaDaFila = linhas => {
  const soma = k => { const v = linhas.map(l => l[k]).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  return { pedido_centavos: soma("pedido_centavos"), aprovado_centavos: soma("aprovado_centavos"),
    aprovado_com_pedido_centavos: soma("aprovado_com_pedido_centavos"), pedido_do_aprovado_centavos: soma("pedido_do_aprovado_centavos"),
    abaixo_do_pedido_centavos: soma("abaixo_do_pedido_centavos") };
};
export const filaSimulada = (resposta, reg) => {
  const mtpar = { contratante: "MTPAR", sub: null };
  const lotufo = [
    linhaDaFila(reg, 1, "Maternidade Alfa", "5ª Medição", "lotufo", CINCO, 3, paradaDaFila(12, "critico"), 170_000, 170_000,
      { acao: "gerar_espelho", contratante: "Pref. Várzea Grande", sub: null }),
    linhaDaFila(reg, 2, "Corredor Beta", "12ª Medição + Reajuste", "lotufo", SEIS, 5, paradaDaFila(6, "breve"), 1_700_000, 1_600_000, { acao: "enviar_nota", sub: "SUPU" }),
    linhaDaFila(reg, 3, "Estações Gama", "6ª Medição", "lotufo", SEIS, 3, paradaDaFila(4, "andamento"), 8_000_000, 7_990_000, { acao: "enviar_espelho", sub: "SUPU" }),
    linhaDaFila(reg, 4, "Terminais Delta", "3ª Medição de Projeto", "lotufo", SEIS, 1, paradaDaFila(0, "feito"), 1_000_000, null, { acao: "enviar_planilha" }),
    linhaDaFila(reg, 5, "Trevo Eta", "9ª Medição", "lotufo", CINCO, 2, paradaDaFila(null, null), 300_000, null, { acao: "registrar_boletim", ...mtpar }),
  ];
  const faturamento = [
    linhaDaFila(reg, 6, "Quartel Delta", "8ª Medição", "faturamento", SEIS, 4, paradaDaFila(7, "breve"), 600_000, 600_100),
    linhaDaFila(reg, 7, "Anel Teta", "11ª Medição", "faturamento", CINCO, 4, paradaDaFila(1, "andamento"), 2_000_000, 2_000_000, mtpar),
  ];
  const orgao = [
    // #914: reapresentada uma vez, os dias contados do primeiro protocolo
    { ...reapresentada(linhaDaFila(reg, 8, "Bairros Épsilon", "14ª Medição", "orgao", SEIS, 6, paradaDaFila(41, "critico"), 200_000, 200_000, { sub: "SUPU" }), 1, dataEm(hojeDaProva(), -12)) },
    linhaDaFila(reg, 9, "Rodovia Capa", "29ª Medição", "orgao", SEIS, 2, paradaDaFila(11, "critico"), 800_000, null),
    linhaDaFila(reg, 10, "Avenida Alfa", "11ª Medição", "orgao", SEIS, 2, paradaDaFila(5, "breve"), 4_000_000, null),
    linhaDaFila(reg, 11, "Complexo Lambda", "10ª Medição + Reajuste", "orgao", CINCO, 6, paradaDaFila(4, "andamento"), 2_000_000, 2_000_000, mtpar),
    linhaDaFila(reg, 12, "Praça Mi", "2ª Medição", "orgao", TRES, 6, paradaDaFila(3, "andamento"), 80_000, 80_000, { contratante: "Pref. Cuiabá", sub: null }),
  ];
  const doMes = [...lotufo, ...faturamento, ...orgao];
  const contar = ls => ({ quantidade: ls.length, criticas: ls.filter(l => l.parada.situacao === "critico").length,
    breves: ls.filter(l => l.parada.situacao === "breve").length });
  const concluidas = [
    { contrato_id: reg.obra, obra: "Ponte Ni", medicao_id: reg.medicao, titulo: "8ª Medição", recebida_em: dataEm(hojeDaProva(), -8) },
    { contrato_id: reg.obra, obra: "Rodovia Csi", medicao_id: reg.medicao + 500, titulo: "15ª Medição", recebida_em: dataEm(hojeDaProva(), -2) },
  ];
  const semMedicao = [...resposta.sem_medicao,
    ...["Orla Iota", "Hospital Ômicron", "Travessia Zeta"].map((obra, i) => ({ contrato_id: 9900 + i, obra, contratante: "SINFRA" }))];
  // o quadro: as mesmas medicoes, uma linha por obra, agrupadas pelo contratante
  const noQuadro = l => ({
    contrato_id: l.contrato_id, obra: l.obra, contratante: l.contratante, orgao_sub: l.orgao_sub, medicoes: [{ id: l.medicao_id, titulo: l.titulo }],
    iniciar: false, pedido_centavos: l.pedido_centavos, aprovado_centavos: l.aprovado_centavos,
    aprovado_com_pedido_centavos: l.aprovado_com_pedido_centavos, pedido_do_aprovado_centavos: l.pedido_do_aprovado_centavos,
    abaixo_do_pedido_centavos: l.abaixo_do_pedido_centavos, acima_do_pedido_centavos: l.acima_do_pedido_centavos,
    passos: l.passos.map(p => ({ ...p, data: p.situacao === "feito" ? dataEm(hojeDaProva(), -30 + p.numero * 3) : null,
      medicao_id: p.situacao === "atual" ? l.medicao_id : null, parada: p.situacao === "atual" ? l.parada : null,
      siga: p.situacao === "atual" && p.numero === 2 && l.parada.dias_uteis === 11
        ? { processo_id: 1, setor: "SUPE", dias_uteis: 6, desde: "2026-10-20T10:00:00-04:00", hoje: 0,
          dias_sem_movimentacao: 6, ultima_em: "2026-10-20T10:00:00-04:00", situacao_tempo: "breve" } : null })),
  });
  const contratantes = [...new Set(doMes.map(l => l.contratante))];
  const quadro = contratantes.map(c => { const ls = doMes.filter(l => l.contratante === c); return { contratante: c, ...somaDaFila(ls), linhas: ls.map(noQuadro) }; })
    .sort((a, b) => b.linhas.length - a.linhas.length);
  const anteriores = [
    linhaDaFila(reg, 13, "Corredor Beta", "9ª Medição", "lotufo", SEIS, 5, paradaDaFila(19, "critico"), 1_500_000, 1_450_000,
      { acao: "enviar_nota", sub: "SUPU", competencia: competenciaHa(2) }),
    linhaDaFila(reg, 14, "Trevo Eta", "8ª Medição", "faturamento", CINCO, 4, paradaDaFila(8, "breve"), 300_000, 300_000, { ...mtpar, competencia: competenciaHa(2) }),
    linhaDaFila(reg, 15, "Rodovia Capa", "27ª Medição", "orgao", SEIS, 2, paradaDaFila(33, "critico"), 600_000, null, { competencia: competenciaHa(3) }),
  ];
  return {
    ...resposta,
    numeros: { com: { lotufo: contar(lotufo), faturamento: contar(faturamento), orgao: contar(orgao) }, concluidas: concluidas.length,
      sem_medicao: semMedicao.length, ...somaDaFila(doMes) },
    grupos: [{ com_quem: "lotufo", linhas: lotufo }, { com_quem: "faturamento", linhas: faturamento }, { com_quem: "orgao", linhas: orgao }],
    concluidas, sem_medicao: semMedicao, quadro,
    anteriores: { linhas: anteriores, esperam_pagamento: 17, antes_do_ano_inicial: 4, ano_inicial: "2025" },
  };
};

// ------------------------------------------------------------------ caminho no alto (#814)
// O cabecalho da obra com nomes compridos, como os da producao: o contratante escrito por extenso e a obra com o
// trecho e o lote no nome. O caminho do topo ("Obras › contratante › obra › Medições › 15ª Medição") tem de quebrar
// em linhas a 390 px em vez de cortar ou de alargar a pagina. Nomes inventados.
export const cabecalhoDeNomeLongo = cabecalho => ({
  ...cabecalho,
  contratante: "Secretaria de Estado de Infraestrutura e Logística",
  obra: "Rodovia Exemplo, trecho do entroncamento ao distrito, lote 2",
});

// A Nova medicao com os rotulos compridos que o orgao exige (#994): o rotulo longo alargava a tabela "Documentos
// complementares" para baixo da coluna lateral. O primeiro documento que vai no oficio (com o selo) e o primeiro que se
// anexa ganham um rotulo de uns 130 caracteres. Rotulo inventado.
export const ROTULO_LONGO = "Relatório técnico de acompanhamento da execução com memorial descritivo dos serviços executados e anotação de responsabilidade";
export const documentosDeRotuloLongo = sugestao => {
  const longos = [sugestao.documentos?.find(d => d.no_oficio), sugestao.documentos?.find(d => !d.no_oficio)];
  return { ...sugestao, documentos: (sugestao.documentos ?? []).map(d => (longos.includes(d) ? { ...d, rotulo: `${ROTULO_LONGO} (${d.tipo})` } : d)) };
};

// ---- Tela de login (#821): o que o servidor responde a quem tenta entrar. Simuladas porque a recusa de verdade
// conta no limite de tentativas por computador, e a prova ja' entra uma vez por perfil e largura.
export const LOGIN_RECUSADO = { detail: "E-mail ou senha inválidos, ou usuário bloqueado" };
export const LOGIN_NO_LIMITE = { detail: "Muitas tentativas de entrar a partir deste computador. Tente de novo em alguns minutos." };

// ---- Em aberto do Financeiro (docs/adr/0023): o em aberto nota a nota com o que o cadastro de exemplo nao tem. Quatro
// contratantes com linhas (um de nome comprido e sem pagina, sem orgao no cadastro) e um sem nada em aberto, que fica
// so' pela chave no endereco; valores de nove e dez digitos; os dias uteis desde o primeiro protocolo (a reapresentada
// com o selo Rev., a de protocolo de hoje), o repasse sem baixa, a paga em parte, a medicao sem nota e a nota sem
// protocolo; a' parte, duas notas sem medicao, uma com o par sugerido, e o em aberto de competencia anterior. O
// subtotal, o total e o de cada ano sao somados aqui como o servidor soma, para a tela receber numeros que fecham.
// `vazio`: nada em aberto; `trava`: o total a receber nao liberado; `soAParte`: nada vinculado, so' o que fica a'
// parte; `muitos`: mais de sete contratantes (o filtro vira seletor); `rmAtrasado`: as baixas do RM lidas ha' dias.
// Nenhum prazo do orgao nem data esperada (decisao do dono de 03/12/2026). Tudo inventado.
const AR_ANOS = ["2025", "2026"];
const arParada = (desde, dias, revisao = null) => ({ desde, dias_uteis: dias, hoje: dias === 0, situacao: "andamento", revisao });
const arVazia = () => ({ notas_sem_medicao: [], notas_sem_medicao_centavos: 0, anteriores: [], anteriores_centavos: 0, sem_atualizacao: null, pares: [] });
const arGrupo = (contratante, chave, linhas = [], aParte = {}) => {
  const por_ano = Object.fromEntries(AR_ANOS.map(a => [a, linhas.filter(l => l.competencia.startsWith(a)).reduce((t, l) => t + l.valor_centavos, 0)]));
  const a_parte = { ...arVazia(), ...aParte };
  a_parte.notas_sem_medicao_centavos = a_parte.notas_sem_medicao.reduce((t, n) => t + n.valor_centavos, 0);
  a_parte.anteriores_centavos = a_parte.anteriores.reduce((t, n) => t + n.valor_centavos, 0);
  return { contratante, chave, quantidade: linhas.length, em_aberto_centavos: linhas.reduce((t, l) => t + l.valor_centavos, 0), por_ano, linhas, a_parte };
};
export const aReceberComNotas = ({ vazio = false, trava = false, soAParte = false, muitos = false, rmAtrasado = false } = {}) => reg => {
  const hoje = dataEm(hojeDaProva());
  const baixas_rm = { lidas_em: rmAtrasado ? `${dataEm(hojeDaProva(), -4)}T07:40` : `${hoje}T08:10`, atrasadas: rmAtrasado };
  if (trava) return { anos: AR_ANOS, hoje, baixas_rm, obra: null, total_a_receber_liberado: false };
  let id = 9800;
  const l = (obra, competencia, protocolo, valor, parada, extra = {}) => {
    id += 1;
    return { tipo_aberto: "nota", nota_id: id, numero: String(41000 + id), valor_centavos: valor, nota_valor_centavos: null, paga_em_parte: false,
      sem_atualizacao_desde: null, contrato_id: reg.obra, obra, obra_numero: null, medicao_id: id === 9801 ? reg.medicao : id,
      medicao_numero: 3 + (id % 20), tipo: "execucao", competencia, protocolo_em: protocolo, emitida_em: null,
      processo: protocolo ? { tipo: id % 3 ? "processo" : "oficio", numero: id % 3 ? `2026/0${id - 9400}` : `0${id - 9400}/2026` } : null,
      parada, orgao_pagou_em: null, ...extra };
  };
  const solta = (nota_id, obra, emissao, valor, extra = {}) => ({ nota_id, numero: String(41000 + nota_id - 9800), contrato_id: reg.obra, obra,
    obra_numero: null, emissao, valor_centavos: valor, paga_em_parte: false, ligada_a_medicao_nao_enviada: false, ...extra });
  const semNota = l("Corredor Delta", "2026-09", "2026-10-20", 7_000_000_03, arParada("2026-10-20", 21), { tipo_aberto: "sem_nota", nota_id: null, numero: null });
  const sinfraAParte = { notas_sem_medicao: [solta(9892, "Corredor Delta", "2026-10-18", 7_000_000_03)],
    pares: [{ nota_id: 9892, nota_numero: "41092", contrato_id: reg.obra, obra: "Corredor Delta", obra_numero: null, medicao_id: semNota.medicao_id,
      medicao_numero: semNota.medicao_numero, tipo: "execucao", competencia: semNota.competencia }] };
  const vgAParte = { notas_sem_medicao: [solta(9890, "Escola Eta", "2026-07-01", 1_777_777_77)],
    anteriores: [l("Escola Eta", "2024-11", "2024-12-10", 2_500_000_00, arParada("2024-12-10", 480)),
      l("Escola Eta", "2024-12", "2025-01-14", 1_500_000_00, arParada("2025-01-14", 460), { tipo_aberto: "sem_nota", nota_id: null, numero: null })] };
  const longoAParte = { notas_sem_medicao: [solta(9891, "Requalificação urbana do corredor central", null, 890_000_00,
    { paga_em_parte: true, ligada_a_medicao_nao_enviada: true })] };
  let grupos;
  if (vazio) grupos = [arGrupo("SINFRA", "sinfra")];
  else if (soAParte) grupos = [arGrupo("SINFRA", "sinfra", [], sinfraAParte), arGrupo("Pref. Várzea Grande", "pref-vg", [], vgAParte)];
  else {
    grupos = [
      arGrupo("SINFRA", "sinfra", [
        l("Rodovia Alfa", "2026-05", "2026-06-10", 412_345_678_90, arParada("2026-06-10", 112)),
        // #914: reapresentada duas vezes: a data na linha e os dias sao do primeiro protocolo
        l("Avenida Beta", "2026-07", "2026-08-04", 98_765_432_10, arParada("2026-08-04", 74,
          { primeiro_protocolo_em: "2026-08-04", reapresentacoes: 2, ultimo_envio_em: "2026-10-14" }),
          { paga_em_parte: true, nota_valor_centavos: 120_000_000_00 }),
        l("Rodovia Alfa", "2026-08", "2026-09-15", 205_000_000_00, arParada("2026-09-15", 46), { tipo: "reajuste" }),
        l("Ponte Gama", "2026-09", "2026-10-06", 31_250_000_01, arParada("2026-10-06", 31)),
        semNota,
        l("Avenida Beta", "2026-10", hoje, 64_800_000_00, arParada(hoje, 0)),
      ], sinfraAParte),
      arGrupo("MTPAR", "mtpar", [
        l("Trevo Épsilon", "2025-11", "2025-12-15", 150_000_000_00, arParada("2025-12-15", 230)),
        l("Trevo Épsilon", "2026-08", "2026-09-01", 55_555_555_55, arParada("2026-09-01", 55)),
        l("Viaduto Zeta", "2026-09", "2026-10-02", 12_000_000_00, null, { tipo_aberto: "repasse", orgao_pagou_em: "2026-11-03" }),
      ]),
      arGrupo("Pref. Várzea Grande", "pref-vg", [
        l("Escola Eta", "2026-09", null, 3_333_333_33, arParada("2026-10-14", 25), { emitida_em: "2026-10-14" }),
      ], vgAParte),
      arGrupo("Secretaria Municipal de Infraestrutura e Obras de Exemplo do Norte", null, [
        l("Requalificação urbana do corredor central, trecho do terminal ao distrito industrial, lote 3", "2026-06", "2026-07-08", 23_456_789_01,
          arParada("2026-07-08", 94)),
      ], longoAParte),
    ];
    if (muitos) {
      for (const [nome, chave] of [["SES-MT", "ses-mt"], ["DETRAN-MT", "detran-mt"], ["Pref. Cuiabá", "pref-cuiaba"], ["Pref. Sinop", "pref-sinop"],
        ["Pref. Rondonópolis", "pref-roo"]]) {
        grupos.push(arGrupo(nome, chave, [l("Obra de Exemplo", "2026-09", "2026-10-01", 1_000_000_00 + id, arParada("2026-10-01", 32))]));
      }
    }
  }
  // a ordem do servidor (`a_receber.a_receber`): o grupo sem orgao no cadastro no fim, depois o maior em aberto
  const lista = grupos.sort((a, b) => Number(a.chave === null) - Number(b.chave === null)
    || b.em_aberto_centavos - a.em_aberto_centavos || porNome(a.contratante, b.contratante));
  const soma = k => lista.reduce((t, g) => t + g[k], 0);
  const juntar = k => lista.flatMap(g => g.a_parte[k]);
  const a_parte = { ...arVazia(), notas_sem_medicao: juntar("notas_sem_medicao"), anteriores: juntar("anteriores"), pares: juntar("pares") };
  a_parte.notas_sem_medicao_centavos = lista.reduce((t, g) => t + g.a_parte.notas_sem_medicao_centavos, 0);
  a_parte.anteriores_centavos = lista.reduce((t, g) => t + g.a_parte.anteriores_centavos, 0);
  return { anos: AR_ANOS, hoje, baixas_rm, obra: null, total_a_receber_liberado: true, em_aberto_centavos: soma("em_aberto_centavos"),
    por_ano: Object.fromEntries(AR_ANOS.map(a => [a, lista.reduce((t, g) => t + g.por_ano[a], 0)])), quantidade: soma("quantidade"),
    a_parte, contratantes: lista };
};

// ---- Documentos em tres paginas (#820): o painel sem empresa, sem obra e sem nada a renovar (cada pagina mostra o
// estado vazio dela)
export const DOCUMENTOS_VAZIO = { hoje: "2026-09-23", empresas: [], contratos: [], renovar_agora: [] };

// ---- Busca unica do topo (#819): GET /api/busca com os tres grupos, nomes compridos e o grupo de medicoes cortado
// (8 de 23), e a resposta sem nada. Obras, orgaos e numeros inventados. O perfil sem SIGA nao recebe `processos`: a
// prova da diretoria usa o servidor de verdade (o recorte e' dele), nao esta resposta.
const medicaoAchada = (id, contrato_id, titulo, competencia, obra, contratante) => ({ id, contrato_id, titulo, competencia, obra, contratante });
const OBRA_LONGA = "Rodovia Exemplo, trecho do entroncamento ao distrito, lote 2";
export const BUSCA_CHEIA = {
  obras: { total: 2, itens: [
    { id: 1, nome: OBRA_LONGA, contratante: "SINFRA", orgao_sub: "SUEF II" },
    { id: 2, nome: "Corredor Beta", contratante: "Pref. Cuiabá", orgao_sub: null },
  ] },
  medicoes: { total: 23, itens: [
    medicaoAchada(11, 1, "15ª Medição", "2026-10", OBRA_LONGA, "SINFRA"),
    medicaoAchada(12, 1, "Reajuste da 15ª Medição", "2026-10", OBRA_LONGA, "SINFRA"),
    medicaoAchada(13, 2, "15ª Medição", "2026-09", "Corredor Beta", "Pref. Cuiabá"),
    medicaoAchada(14, 3, "15ª Medição de Projeto", "2026-07", "Trevo Eta", "MTPAR"),
    medicaoAchada(15, 4, "15ª Medição", "2026-05", "Rodovia Capa", "SINFRA"),
    medicaoAchada(16, 5, "15ª Medição", "2026-02", "Ponte Gama", "SES-MT"),
    { ...medicaoAchada(17, 6, "15ª Medição", "2025-12", "Escola Delta", "MTPAR"), estado: "cancelada" },
    { ...medicaoAchada(18, 7, "15ª Medição", "2025-09", "Anel Viário Zeta", "SINFRA"), estado: "prevista" },
  ] },
  processos: { total: 2, itens: [
    { id: 1, numero: "ORGAO-PRO-2026/00015", assunto: `${OBRA_LONGA} · 15ª Medição` },
    { id: 2, numero: null, assunto: "Corredor Beta · Pedido de paralisação" },
  ] },
};
export const BUSCA_VAZIA = { obras: { itens: [], total: 0 }, medicoes: { itens: [], total: 0 }, processos: { itens: [], total: 0 } };

// ---- As abas da pagina do contratante (#818): o recorte da SINFRA que o servidor manda de cada tela
// (`app/contratante.py`), tirado das respostas simuladas das telas de onde ele vem, para a aba ter o volume que o
// cadastro de exemplo nao tem. Obras, notas, processos e valores inventados, como os de la'.

/** As abas dos contratantes da carteira simulada que o cadastro de exemplo nao tem (o servidor responde 404 a' chave
 *  que nenhuma obra tem): vazias, como o servidor manda ao contratante sem nada na aba. A SINFRA e' do cadastro de
 *  exemplo e fica com o servidor de verdade. */
const OUTROS_DA_CARTEIRA = "(mtpar|pref-cuiaba|ses-mt)";
export const ABAS_DA_CARTEIRA = [
  { caminho: new RegExp(`^/api/contratantes/${OUTROS_DA_CARTEIRA}/medicoes$`), corpo: () => ({ hoje: dataEm(hojeDaProva()), mes: competenciaHa(1),
    limites: { dias_atencao: 5, dias_critico: 10, diferenca_critica_por_mil: 5 }, grupos: [], concluidas: [], sem_medicao: [], quantidade: 0 }) },
  { caminho: new RegExp(`^/api/contratantes/${OUTROS_DA_CARTEIRA}/siga$`), corpo: { lido_em: null, limites: { dias_atencao: 5, dias_critico: 10 },
    robo: { estado: "parado", rodada: null, pedidos: [], avisos: [] }, processos: [], quantidade: 0, sem_obra: 0 } },
];

/** Medicoes: as linhas da SINFRA na fila simulada (`filaSimulada`), as concluidas no mes e as obras sem medicao. */
export const medicoesDoContratante = (resposta, reg) => {
  const f = filaSimulada({ ...resposta, sem_medicao: resposta.sem_medicao ?? [] }, reg);
  const daSinfra = l => l.contratante === "SINFRA";
  const grupos = f.grupos.map(g => ({ ...g, linhas: g.linhas.filter(daSinfra) })).filter(g => g.linhas.length > 0);
  const sem_medicao = f.sem_medicao.filter(daSinfra);
  return { hoje: resposta.hoje, mes: resposta.mes, limites: resposta.limites, grupos, concluidas: f.concluidas, sem_medicao,
    quantidade: grupos.reduce((t, g) => t + g.linhas.length, 0) + f.concluidas.length };
};

/** Processos no SIGA: os vivos da SINFRA no SIGA simulado, do mais parado para o menos, com o "nao lido" deles. */
const doMaisParado = (a, b) => (b.dias_sem_movimentacao ?? -1) - (a.dias_sem_movimentacao ?? -1)
  || (a.ultima?.data ?? "9").localeCompare(b.ultima?.data ?? "9") || a.id - b.id;
const PROCESSOS_DA_SINFRA = SIGA_COM_NAO_LIDOS.processos.filter(p => p.contratante === "SINFRA" && !p.encerrado).sort(doMaisParado);
export const SIGA_DO_CONTRATANTE = {
  lido_em: SIGA_COM_NAO_LIDOS.lido_em, limites: SIGA_COM_NAO_LIDOS.limites,
  robo: { ...SIGA_COM_NAO_LIDOS.robo, avisos: SIGA_COM_NAO_LIDOS.robo.avisos.filter(a => PROCESSOS_DA_SINFRA.some(p => p.id === a.processo_id)) },
  processos: PROCESSOS_DA_SINFRA, quantidade: PROCESSOS_DA_SINFRA.length,
  // #845: os vivos do SIGA simulado sem obra ligada, o total da tela SIGA (de nenhum contratante)
  sem_obra: SIGA_COM_NAO_LIDOS.processos.filter(p => p.contrato_id == null && !p.encerrado).length,
};

// ---- Peca "inicio" da reestrutura (19/11/2026, decisao do dono na #805): a matriz obra por competencia (#659) saiu
// da Inicio para a aba "Últimos 12 meses" do Resumo das medicoes (GET /api/resumo-medicoes/matriz). O cadastro de
// exemplo tem poucas obras e quase nenhuma medicao; aqui a matriz ganha o volume da carteira: cinco contratantes
// ficticios (um de nome longo), cinco obras cada (uma de nome longo), e as etapas em rodizio fixo, com meses vazios.
// Nao tem valor: so' a etapa de cada mes. As competencias sao as da resposta do servidor (as 12 ultimas fechadas).
const MATRIZ_CONTRATANTES = ["Autarquia Beta", "MTPAR", "Prefeitura Alfa", "SINFRA",
  "Secretaria de Estado de Infraestrutura e Logística de Exemplo"];
const MATRIZ_RODIZIO = ["recebida", "recebida", "protocolado", "atrasado", null, "nota", "boletim", "em_analise"];
export const matrizEmVolume = resposta => ({
  competencias: resposta.competencias,
  grupos: MATRIZ_CONTRATANTES.map((contratante, g) => ({ contratante, obras: [0, 1, 2, 3, 4].map(o => {
    const id = 9500 + g * 10 + o;
    return { contrato_id: id,
      obra: o === 4 ? `Restauração e Pavimentação da Rodovia de Exemplo, Trecho ${g + 1}` : `Obra ${String.fromCharCode(65 + g)}${o + 1}`,
      celulas: resposta.competencias.map((_, i) => {
        // as obras mais novas comecam no meio da janela; a ultima competencia fica mais atras no ciclo
        if (i < o * 2) return null;
        const etapa = i === 11 ? ["em_analise", "boletim", "nota", null, "protocolado"][o] : MATRIZ_RODIZIO[(i + g + o) % MATRIZ_RODIZIO.length];
        return etapa && { etapa, medicao_id: id * 100 + i };
      }) };
  }) })),
});
export const matrizVazia = resposta => ({ competencias: resposta.competencias, grupos: [] });

// ---- Criterio de encerramento do SIGA (#841): o processo sobrestado (a palavra no lugar dos dias, sem cor), o de
// Medicoes sem medicao com a proposta do servidor ("medição a ligar"), e nos Encerrados o juntado e o encerrado a' mao
// (motivo, quem e quando, com "Reabrir"). Obras, numeros e pessoa inventados.
const PROCESSOS_DO_ENCERRAMENTO = [
  ...PROCESSOS_DO_SIGA,
  { ...processo({ id: 20, nome: "Processo Sobrestado", numero: "ORGAO-PRO-2026/00050", contrato_id: 2, obra: "Obra Própria", ...sinfra,
    categoria: "aditivos", complemento: "de valor", o_que_e: "Aditivo de valor", dias_uteis: 30, dias_sem_movimentacao: 30,
    situacao: "1º Volume - Aguardando Andamento [PROTOC, [Y]] | 2º Volume - Sobrestado [GEFOR, [X]]", setor: "GEFOR" }),
  situacao_tempo: "sobrestado" },
  processo({ id: 21, nome: "9ª Medição - Obra Consórcio - IC 001/2026 (ORGAO-PRO-2026/00051)", numero: "ORGAO-PRO-2026/00051",
    categoria: "medicoes", categoria_sugerida: true, o_que_e: "Medição", dias_uteis: 4,
    medicao_proposta: { id: 3, contrato_id: 1, titulo: "9ª Medição", obra: "Obra Consórcio", estado: "recebida" } }),
  processo({ id: 22, nome: "Processo Juntado", numero: "ORGAO-PRO-2026/00052", contrato_id: 1, obra: "Obra Consórcio", ...sinfra,
    categoria: "aditivos", complemento: "de prazo", o_que_e: "Aditivo de prazo", encerrado: "juntado", dias_uteis: 9,
    situacao: "1º Volume - Juntado [PROTOC, [X]]", setor: "PROTOC" }),
  processo({ id: 23, nome: "Processo Encerrado à Mão", numero: "ORGAO-PRO-2026/00053", contrato_id: 9012, obra: "Ponte Mi", ...sinfra,
    categoria: "indenizatorios", o_que_e: "Indenizatório", encerrado: "manual", dias_uteis: 15,
    encerramento: { motivo: "indenizatório pago", por: "Pessoa de teste", em: "2026-10-27T14:00:00+00:00" } }),
];
export const SIGA_ENCERRAMENTO = painelDoSiga(PROCESSOS_DO_ENCERRAMENTO);

// a medicao da prova com o processo do SIGA arquivado (o pleito): a pendencia do protocolo novo no alto da pagina
export const medicaoComProtocoloNovo = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, siga_protocolo_novo: true } : m));

// ---- A pagina do processo do SIGA (04/12/2026): GET /api/siga/processos/:id de um processo do SIGA simulado, com a
// medicao vinculada (passo, de quem e' a vez e a acao pendente), as movimentacoes novas da ultima leitura e a
// pendencia do protocolo novo. `medicao` muda a medicao; `extra`, o processo. Obras, numeros e pessoas inventados.
const PROCESSOS_DA_PAGINA = [...PROCESSOS_DO_ENCERRAMENTO];
export const processoDoSiga = (id, { medicao = {}, extra = {}, painel = SIGA_ENCERRAMENTO } = {}) => {
  const p = PROCESSOS_DA_PAGINA.find(x => x.id === id);
  const medicoes = p.medicao_id ? [{ id: p.medicao_id, contrato_id: p.contrato_id, titulo: p.medicao_titulo, estado: "protocolada",
    competencia: "2026-09", passo: 5, passo_nome: "Protocolo", com_quem: "orgao", acao: null, outros_processos: [], ...medicao }] : [];
  const movimentacoes = p.movimentacoes.map((m, i) => (i === p.movimentacoes.length - 1 && p.hoje > 0 ? { ...m, nova: true } : m));
  return {
    processo: { ...p, link: p.link || `https://siga.exemplo.com.br/acompanhar?n=PROVA${p.id}`, movimentacoes, medicoes, novas: p.hoje, protocolo_novo_pendente: false, lido_em: painel.lido_em,
      andou_na_ultima_leitura: p.hoje > 0, vinculo: p.medicao_id && !p.protocolo_id ? { por: "Pessoa de teste", em: "2026-10-02T10:00:00-04:00" } : null,
      ...extra },
    lido_em: painel.lido_em, atrasado: painel.atrasado, robo: painel.robo, pode_atualizar: painel.pode_atualizar, limites: painel.limites,
  };
};
// O botão do processo abre a medição que existe no banco da prova.
export const processoParaBoletim = reg => processoDoSiga(1, {
  extra: { contrato_id: reg.obra, medicao_id: reg.medicao, protocolo_id: null },
  medicao: { id: reg.medicao, contrato_id: reg.obra, estado: "planilha_enviada", passo: 2,
    passo_nome: "Análise do órgão", acao: "registrar_boletim" },
});
// as medicoes de uma obra para a janela de vincular: a proposta e outra que ja' tem processo
export const MEDICOES_DA_OBRA_NO_SIGA = [
  { id: 3, titulo: "9ª Medição", competencia: "2026-09", estado: "recebida", processos: [] },
  { id: 4, titulo: "10ª Medição", competencia: "2026-10", estado: "planilha_enviada", processos: [{ id: 8, numero: "ORGAO-PRO-2026/00033" }] },
];

// ---- Licitacoes (#908): a Triagem e as Favoritas com o que o cadastro de exemplo nao tem (o banco da prova nunca
// recebeu leitura do radar). Orgaos, editais, objetos, valores e pastas inventados; o CNPJ das chaves e' o ficticio de
// digito valido. As datas saem do dia da prova, e os dias uteis e a situacao de cada prazo vem escritos, como o
// servidor os manda: a tela so' desenha.
const licDia = dias => dataEm(hojeDaProva(), dias);
// `passado` e' do servidor, pela data (nunca pelo sinal dos dias uteis): aqui, o prazo de antes do dia da prova
const licPrazo = (codigo, rotulo, dias, diasUteis, situacao, extra = {}) => ({
  codigo, rotulo, data: licDia(dias), hora: null, aviso: "", dias_uteis: diasUteis, passado: dias < 0, hoje: dias === 0, situacao, ...extra });
const licFavorita = (etapa, etapaRotulo, prazos, extra = {}) => ({
  desde: licDia(-12), etapa, etapa_rotulo: etapaRotulo, etapa_do_dossie: false, dossie: null, selos: [], prazos,
  proximo_prazo: prazos.find(p => !p.passado) ?? null, mudancas: [],
  mudancas_novas: (extra.mudancas ?? []).filter(m => !m.vista).length, ...extra });
// `chave`: a identidade que o servidor da' a' mudanca; `vista`: alguem ja' a marcou como vista (so' depois do corte)
const licMudanca = (dias, rotulo, texto, vista = false) => ({ chave: `${licDia(dias)}-${rotulo}`, data: licDia(dias), texto, rotulo, vista });
const licRecomendada = (nota, motivo, cidade, km) => ({ nota, pontos: { valor: 3, distancia: 2, acervo: nota - 5 }, motivo, km, cidade });
const licitacao = (n, extra = {}) => comSessaoHoje({
  id: n, chave: `11444777000161-1-${String(n).padStart(6, "0")}/2026`, orgao: "Prefeitura Municipal de Vila Exemplo", sigla_orgao: "",
  grupo_orgao: "Outros órgãos", orgao_de_interesse: false, esfera: "Municipal", municipio: "Vila Exemplo", uf: "MT", cidade: "Vila Exemplo",
  km: 120, edital: `CE ${String(n).padStart(3, "0")}/2026`, modalidade: "Concorrência", objeto: "Pavimentação asfáltica e drenagem de vias urbanas",
  tipo_obra: "Pavimentação", valor_centavos: 1234567890, valor_rotulo: "", situacao: "Divulgada no PNCP", data_publicacao: licDia(-14),
  data_sessao: licDia(16), hora_sessao: "09:00", primeira_vez: licDia(-13), link: `https://exemplo.com.br/editais/${n}`, portal: "Site do órgão",
  fontes: ["PNCP"], recomendada: null, dias_uteis: 12, prazo: "breve", encerrada: false, favorita: null, ...extra });
// `sessao_hoje` e' do servidor, pela data: aqui, a sessao no dia da prova
const comSessaoHoje = l => ({ ...l, sessao_hoje: l.data_sessao === licDia(0) });
const SEOBRAS = { orgao: "Secretaria de Obras de Exemplo", sigla_orgao: "SEOBRAS-EX", grupo_orgao: "SEOBRAS-EX", orgao_de_interesse: true, esfera: "Estadual" };
const DER = { orgao: "Departamento de Estradas de Exemplo", sigla_orgao: "DER-EX", grupo_orgao: "DER-EX", orgao_de_interesse: true, esfera: "Estadual" };

// as favoritas, na ordem do servidor: as em aberto pela sessao mais proxima (sem data, no fim); as encerradas depois.
// De tudo um pouco: a etapa do dossie com os selos dele, tres prazos (um com o aviso de data diferente no dossie),
// quatro mudancas (a tela mostra tres e conta o resto), a sessao de hoje, a sem data e sem link, o valor sigiloso e o
// valor com o rotulo de onde veio; encerradas, uma vencida e uma perdida com o dossie descartado.
const licFavoritas = () => [
  licitacao(3, { objeto: "Construção de unidade escolar com doze salas de aula, quadra coberta e urbanização do entorno, no distrito de Serra Alfa",
    tipo_obra: "Edificação", valor_centavos: 234567890, valor_rotulo: "valor do lote 2", data_sessao: licDia(0), hora_sessao: "14:30", dias_uteis: 0,
    prazo: "critico", favorita: licFavorita("acompanhando", "Acompanhando", [licPrazo("sessao", "Sessão", 0, 0, "critico", { hora: "14:30" })],
      { mudancas: [licMudanca(-1, "Esclarecimento publicado", "publicou resposta a pedido de esclarecimento")] }) }),
  licitacao(12, { ...SEOBRAS, objeto: "Duplicação de rodovia estadual, trecho do entroncamento ao distrito industrial", tipo_obra: "Rodovia",
    valor_centavos: 4875000000, favorita: licFavorita("em_analise", "Em análise", [
        licPrazo("esclarecimento", "Esclarecimento", 3, 3, "critico"), licPrazo("impugnacao", "Impugnação", 8, 6, "breve"),
        licPrazo("sessao", "Sessão", 16, 12, "breve", { hora: "09:00", aviso: `dossiê diz ${dataBR(licDia(17))}, conferir` })],
      { etapa_do_dossie: true, dossie: "2026-CE-012-exemplo-duplicacao", selos: ["Diretoria: interesse"], mudancas: [
        licMudanca(-4, "Sessão adiada", "publicou adiamento"), licMudanca(-6, "Novo anexo", "anexou a planilha orçamentária"),
        licMudanca(-7, "Esclarecimento publicado", "publicou resposta a pedido de esclarecimento", true),
        licMudanca(-10, "Edital retificado", "publicou errata", true)] }) }),
  licitacao(7, { ...DER, objeto: "Restauração de pavimento em rodovia estadual", valor_centavos: null, valor_rotulo: "sigiloso",
    data_sessao: licDia(97), hora_sessao: null, dias_uteis: 65, prazo: null,
    favorita: licFavorita("proposta_enviada", "Proposta enviada", [licPrazo("sessao", "Sessão", 97, 65, null)]) }),
  licitacao(21, { edital: "", modalidade: "Concorrência", link: "", objeto: "Reforma e ampliação do terminal rodoviário", tipo_obra: "Edificação",
    valor_centavos: null, valor_rotulo: "sem valor", data_sessao: null, hora_sessao: null, dias_uteis: null, prazo: null,
    favorita: licFavorita("acompanhando", "Acompanhando", [], { etapa_do_dossie: true, dossie: "2026-CE-021-exemplo-terminal",
      selos: ["Suspensa", "Diretoria: interesse"], mudancas: [licMudanca(-2, "Licitação suspensa", "publicou a suspensão")] }) }),
  licitacao(2, { ...SEOBRAS, objeto: "Construção de ponte de concreto sobre o Rio Modelo", tipo_obra: "Obra de arte especial",
    valor_centavos: 987654321, data_sessao: licDia(-19), dias_uteis: -13, prazo: null, encerrada: true, situacao: "Homologada",
    favorita: licFavorita("vencida", "Vencida", [licPrazo("sessao", "Sessão", -19, -13, null, { hora: "09:00" })],
      { mudancas: [licMudanca(-5, "Resultado publicado", "publicou a homologação")] }) }),
  licitacao(5, { ...DER, objeto: "Implantação e pavimentação de rodovia, lote 3", valor_centavos: 15600000000, data_sessao: licDia(-33),
    dias_uteis: -22, prazo: null, encerrada: true, situacao: "Homologada",
    favorita: licFavorita("perdida", "Perdida", [licPrazo("sessao", "Sessão", -33, -22, null, { hora: "10:00" })],
      { etapa_do_dossie: true, dossie: "2026-CE-005-exemplo-rodovia", selos: ["Diretoria: descartada"] }) }),
];

// as recomendadas, da nota maior para a menor: com e sem valor, com e sem sessao, sem link, sem distancia e sem local,
// e o objeto e o motivo compridos
const licRecomendadas = () => [
  licitacao(31, { ...SEOBRAS, objeto: "Pavimentação de rodovia estadual, com obras de arte correntes", tipo_obra: "Rodovia", valor_centavos: 12340000000,
    data_sessao: licDia(4), dias_uteis: 3, prazo: "critico",
    recomendada: licRecomendada(9, "concorrência · R$ 123,4 mi · Porto Modelo · 85 km · 3 atestados", "Porto Modelo", 85) }),
  licitacao(32, { objeto: "Construção de hospital municipal com cento e vinte leitos, centro cirúrgico, unidade de terapia intensiva e central de material esterilizado",
    tipo_obra: "Edificação", valor_centavos: 8765432100, recomendada: licRecomendada(8,
      "concorrência · R$ 87,7 mi · Vila Exemplo · 120 km · 2 atestados de edificação hospitalar e 1 de instalações especiais", "Vila Exemplo", 120) }),
  licitacao(33, { ...DER, link: "", objeto: "Recuperação de pontes de madeira", tipo_obra: "Obra de arte especial", valor_centavos: null,
    valor_rotulo: "sigiloso", data_sessao: licDia(41), hora_sessao: null, dias_uteis: 28, prazo: null,
    recomendada: licRecomendada(7, "concorrência · valor sigiloso · Serra Alfa · 310 km · 1 atestado", "Serra Alfa", 310) }),
  licitacao(34, { objeto: "Urbanização de praça e ciclovia", tipo_obra: "Urbanização", valor_centavos: 456789000, data_sessao: null, hora_sessao: null,
    dias_uteis: null, prazo: null, recomendada: licRecomendada(7, "concorrência · R$ 4,6 mi · Vila Exemplo · 1 atestado", "Vila Exemplo", null) }),
  licitacao(35, { ...SEOBRAS, objeto: "Drenagem e contenção de encostas", tipo_obra: "", valor_centavos: 2100000000, recomendada:
    licRecomendada(5, "concorrência · R$ 21,0 mi · 1 atestado", "", null) }),
];

const licLeitura = ({ atrasada = false, problemas = 2 } = {}) => ({
  lido_em: `${licDia(atrasada ? -4 : 0)}T13:05:00+00:00`, atrasada, fontes_com_problema: problemas });

// fatia 2 da #906: de que lado estao as decisoes. `decide`: depois do corte, para quem decide (a tela acende os botoes);
// sem ele, as decisoes ainda sao espelho do radar, como no banco da prova. As etapas e os motivos vem do servidor.
const licPoder = decide => ({ decisoes: decide ? "dashboard" : "radar", pode_decidir: decide });
const LIC_ETAPAS = [["acompanhando", "Acompanhando"], ["em_analise", "Em análise"], ["proposta_enviada", "Proposta enviada"],
  ["vencida", "Ganha"], ["perdida", "Perdida"], ["desistida", "Desistida"], ["encerrada", "Encerrada"]]
  .map(([etapa, rotulo]) => ({ etapa, rotulo, final: ["perdida", "desistida", "encerrada"].includes(etapa) }));
const LIC_ETAPAS_FINAIS = ["perdida", "desistida"];
const LIC_MOTIVOS = [["tipo de obra", "Tipo de obra"], ["local", "Local"], ["valor", "Valor"], ["órgão", "Órgão"], ["outro", "Outro"]]
  .map(([motivo, rotulo]) => ({ motivo, rotulo }));

/** GET /api/licitacoes/triagem. `vazia`: a leitura chegou e nada pede decisao; `atrasada`: o radar nao le ha' dias;
 *  `decide`: depois do corte, com os botoes. */
export const licitacoesTriagem = ({ vazia = false, atrasada = false, decide = false } = {}) => () => {
  if (vazia) {
    return { leitura: licLeitura({ problemas: 0 }), ...licPoder(decide), motivos_descarte: LIC_MOTIVOS, favoritas: [], recomendadas: [],
      contagens: { recomendadas: 0, favoritas: 0, novas: 0, novas_desde: null, por_orgao: [] } };
  }
  const favoritas = licFavoritas(), recomendadas = licRecomendadas();
  return { leitura: licLeitura({ atrasada }), ...licPoder(decide), motivos_descarte: LIC_MOTIVOS, recomendadas,
    // as que pedem atencao: prazo em ate' 15 dias uteis ou mudanca recente; a de prazo mais proximo primeiro
    favoritas: favoritas.filter(l => !l.encerrada && l.favorita.etapa !== "proposta_enviada"),
    contagens: { recomendadas: recomendadas.length, favoritas: favoritas.length, novas: 506,
      novas_desde: { desde: licDia(-1), quantas: 12 }, por_orgao: [{ orgao: "DER-EX", novas: 2 }, { orgao: "SEOBRAS-EX", novas: 4 }] } };
};

/** GET /api/licitacoes/favoritas, com os mesmos estados (a lista e o quadro leem daqui). */
export const licitacoesFavoritas = ({ vazia = false, atrasada = false, decide = false } = {}) => () => (vazia
  ? { leitura: licLeitura({ problemas: 0 }), ...licPoder(decide), etapas: LIC_ETAPAS, favoritas: [] }
  : { leitura: licLeitura({ atrasada }), ...licPoder(decide), etapas: LIC_ETAPAS, favoritas: licFavoritas() });

/** GET /api/licitacoes/calendario: o mes da prova em semanas de domingo a sabado, com os prazos das favoritas acima no
 *  dia de cada um, como o servidor monta. `vazio`: o mes sem prazo nenhum. */
export const licitacoesCalendario = ({ vazio = false } = {}) => () => {
  const hoje = dataEm(hojeDaProva()), mes = hoje.slice(0, 7);
  const outroMes = n => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
  const porDia = {};
  // a favorita na etapa final (perdida, desistida) nao tem mais prazo correndo: fica fora do calendario (fatia 3 da #906)
  for (const l of vazio ? [] : licFavoritas().filter(l => !LIC_ETAPAS_FINAIS.includes(l.favorita.etapa))) {
    for (const p of l.favorita.prazos.filter(p => p.data.startsWith(mes))) {
      (porDia[p.data] ??= []).push({ ...p, licitacao: { id: l.id, chave: l.chave, orgao: l.orgao, sigla_orgao: l.sigla_orgao, edital: l.edital,
        modalidade: l.modalidade, objeto: l.objeto, link: l.link, encerrada: l.encerrada } });
    }
  }
  const primeiro = Date.parse(`${mes}-01T00:00:00Z`);
  const semanas = [];
  for (let dia = primeiro - new Date(primeiro).getUTCDay() * DIA; dataEm(dia).slice(0, 7) <= mes;) {
    const semana = [];
    for (let i = 0; i < 7; i += 1, dia += DIA) {
      const data = dataEm(dia);
      semana.push({ data, do_mes: data.startsWith(mes), hoje: data === hoje, prazos: porDia[data] ?? [] });
    }
    semanas.push(semana);
  }
  return { leitura: licLeitura({ problemas: 0 }), ...licPoder(false), mes, anterior: outroMes(-1), proximo: outroMes(1), mes_atual: true,
    prazos: Object.values(porDia).flat().length, semanas };
};

/** GET /api/licitacoes/{id}/analise/comando: o comando, sem gravar nada; `semLink`: sem o link do edital, com o aviso. */
const licComando = semLink => ({ comando: semLink ? "/analisar-edital" : "/analisar-edital https://exemplo.com.br/editais/31",
  aviso: semLink ? "Esta licitação não tem link de edital: baixe o edital e passe o arquivo ao comando" : null });
export const comandoDaAnalise = ({ semLink = false } = {}) => ({ id: 31, ...licComando(semLink), sessao: null });
/** POST /api/licitacoes/{id}/analise: grava e devolve o que valia antes, para o Desfazer. */
export const licitacaoAnalisada = ({ semLink = false } = {}) => ({ id: 31, favoritou: true, etapa_antes: null, favorita_id: 7, ...licComando(semLink) });

// ---- Todas e Grande vulto (fatia 3 da #906): a lista inteira, com busca, filtros e ordem. As linhas sao as mesmas da
// Triagem e das Favoritas, com a decisao em vigor (favorita, descartada ou nenhuma); duas descartadas, para a pagina
// mostrar o motivo e o "Desfazer o descarte". Os filtros vem com as opcoes e as quantidades, como o servidor conta.
// as opcoes saem das linhas da vista; a quantidade, das linhas contadas (as que os outros filtros deixam)
const licOpcoes = (daVista, contadas, valor, fixas) => {
  const conta = {};
  for (const l of contadas) conta[valor(l)] = (conta[valor(l)] ?? 0) + 1;
  const opcoes = fixas ?? [...new Set(daVista.map(valor).filter(Boolean))].sort().map(v => [v, v]);
  return opcoes.map(([v, rotulo]) => ({ valor: v, rotulo, n: conta[v] ?? 0 }));
};
const licFiltros = (daVista, contadas, escolhidos = {}) => [
  ["tipo", "Tipo de obra", l => l.tipo_obra], ["modalidade", "Modalidade", l => l.modalidade], ["orgao", "Órgão", l => l.grupo_orgao],
  ["esfera", "Esfera", l => l.esfera ?? ""],
  ["valor", "Valor", l => l.valor_centavos === null ? "sem-valor" : l.valor_centavos < 1e8 ? "ate-1mi" : l.valor_centavos < 1e9 ? "1-10mi"
    : l.valor_centavos < 5e9 ? "10-50mi" : l.valor_centavos < 1.5e10 ? "50-150mi" : "150mi",
    [["ate-1mi", "Até R$ 1 mi"], ["1-10mi", "De R$ 1 a 10 mi"], ["10-50mi", "De R$ 10 a 50 mi"], ["50-150mi", "De R$ 50 a 150 mi"],
      ["150mi", "R$ 150 mi ou mais"], ["sem-valor", "Sem valor"]]],
  ["km", "Distância", l => l.km === null ? "sem-km" : l.km <= 100 ? "ate-100" : l.km <= 300 ? "100-300" : l.km <= 600 ? "300-600" : "acima-600",
    [["ate-100", "Até 100 km"], ["100-300", "De 100 a 300 km"], ["300-600", "De 300 a 600 km"], ["acima-600", "Acima de 600 km"], ["sem-km", "Sem distância"]]],
  ["situacao", "Situação", l => l.encerrada ? "encerrada" : "em-aberto", [["em-aberto", "Em aberto"], ["encerrada", "Encerrada"]]],
  ["decisao", "Decisão", l => l.favorita ? "favorita" : l.descarte ? "descartada" : "sem-decisao",
    [["favorita", "Favorita"], ["descartada", "Descartada"], ["sem-decisao", "Sem decisão"]]],
  ["portal", "Portal", l => l.portal],
].map(([filtro, rotulo, valor, fixas]) => ({ filtro, rotulo, escolhido: escolhidos[filtro] ?? null,
  // o tipo escolhido conta com os outros filtros (nenhum): todas as linhas da vista
  opcoes: licOpcoes(daVista, filtro === "tipo" ? daVista : contadas, valor, fixas) }));
const LIC_ORDENS = [["padrao", "Padrão"], ["prazo", "Prazo"], ["publicacao", "Publicação"], ["valor", "Valor"]].map(([ordem, rotulo]) => ({ ordem, rotulo }));
const licDescartada = (n, motivo, rotulo, extra = {}) => ({ ...licitacao(n, extra), descarte: { motivo, rotulo, quando: `${licDia(-3)}T14:00:00+00:00` } });
const licTodas = () => [
  ...licRecomendadas(), ...licFavoritas().filter(l => !l.encerrada),
  licDescartada(41, "local", "Local", { objeto: "Construção de creche no distrito de Serra Beta", tipo_obra: "Edificação", km: 640, cidade: "Serra Beta",
    municipio: "Serra Beta", portal: "PNCP" }),
  licDescartada(42, "valor", "Valor", { ...DER, objeto: "Conservação rotineira de rodovias", tipo_obra: "Rodovia", valor_centavos: 45000000 }),
  licitacao(43, { objeto: "Reforma de unidade básica de saúde", tipo_obra: "Edificação", valor_centavos: 89000000, km: 35, cidade: "Porto Modelo",
    municipio: "Porto Modelo", data_publicacao: licDia(-2), portal: "PNCP" }),
  ...licFavoritas().filter(l => l.encerrada),
].map(l => ({ descarte: null, ...l }));
const licGrandeVulto = () => [
  licitacao(51, { ...SEOBRAS, objeto: "Implantação de ferrovia estadual, trecho norte, com pátios e obras de arte especiais", tipo_obra: "Ferrovia",
    valor_centavos: 184000000000, uf: "MT", data_sessao: licDia(30), dias_uteis: 21, prazo: null, km: 410 }),
  licitacao(52, { orgao: "Departamento Nacional de Exemplo", sigla_orgao: "DN-EX", grupo_orgao: "Outros órgãos", esfera: "Federal",
    objeto: "Duplicação de rodovia federal, lotes 1 a 4", tipo_obra: "Rodovia", valor_centavos: 312000000000, uf: "GO", cidade: "Cidade Modelo",
    municipio: "Cidade Modelo", km: 980, data_sessao: licDia(9), dias_uteis: 7, prazo: "breve" }),
].map(l => ({ descarte: null, ...l }));

/** GET /api/licitacoes/todas. `vista`: "novas" ou "grande-vulto"; `vazia`: a vista sem nenhuma licitacao; `filtrado`:
 *  o tipo de obra "Edificação" escolhido; `nada`: um recorte que nao acha nada; `decide`: depois do corte, com os botoes;
 *  `atrasada`: o radar nao le ha' dias. */
export const licitacoesTodas = ({ vista = "novas", vazia = false, filtrado = false, nada = false, decide = false, atrasada = false } = {}) => () => {
  const todas = vazia ? [] : vista === "novas" ? licTodas() : licGrandeVulto();
  const escolhidos = filtrado || nada ? { tipo: nada ? "Ferrovia" : "Edificação" } : {};
  const linhas = nada ? [] : filtrado ? todas.filter(l => l.tipo_obra === "Edificação") : todas;
  return { leitura: licLeitura({ atrasada, problemas: 0 }), ...licPoder(decide), vista, total: todas.length, ordem: "padrao", ordens: LIC_ORDENS,
    filtros: licFiltros(todas, linhas, escolhidos), linhas };
};

// ---- Fontes e Resultados (fatia 4 da #906): a situacao de cada fonte (lida, com problema e aguardando), os alertas do
// dia por regra (um vazio), a conferencia com dois pares e um respondido, e o quadro de resultados. Fontes, regras,
// licitacoes e numeros inventados.
const LIC_FONTES = [
  { fonte: "pncp", nome: "PNCP", estado: "ok", lidos: 412, hora: "09:01", problema: null, aguardando: null, situacao: "feito" },
  { fonte: "diario-ex", nome: "Diário Oficial de Exemplo", estado: "erro", lidos: 0, hora: "09:02",
    problema: "a página não respondeu depois de três tentativas", aguardando: null, situacao: "critico" },
  { fonte: "agregador", nome: "Agregador de editais", estado: null, lidos: null, hora: null, problema: null,
    aguardando: "a próxima janela do robô, às 14h", situacao: "breve" },
  { fonte: "seobras-ex", nome: "Portal da Secretaria de Obras de Exemplo", estado: "ok", lidos: 37, hora: "09:04", problema: null,
    aguardando: null, situacao: "feito" },
];
const licPar = (id, a, b, motivo) => ({ id, par: `p-${a.id}-${b.id}`, motivo, a, b });

/** GET /api/licitacoes/fontes. `vazia`: a leitura chegou sem fonte, alerta nem par; `decide`: depois do corte;
 *  `atrasada`: o radar nao le ha' dias. */
export const licitacoesFontes = ({ vazia = false, decide = false, atrasada = false } = {}) => () => {
  if (vazia) return { leitura: licLeitura({ problemas: 0 }), ...licPoder(decide), fontes: [], alertas: [], pares: [], conferidos: [],
    respostas: [{ resposta: "mesmo", rotulo: "Mesmo registro" }, { resposta: "outro", rotulo: "Registro diferente" }] };
  const [r31, r32, r33] = licRecomendadas();
  const gv = licGrandeVulto();
  return {
    leitura: licLeitura({ problemas: 1, atrasada }), ...licPoder(decide),
    fontes: LIC_FONTES,
    // `chaves`: todas as que a regra pegou (o selo na linha); `linhas`: a sobra, sem favorita, descarte nem recomendada aberta
    alertas: [{ regra: "interesse", nome: "Órgãos de interesse", chaves: [r31.chave, r33.chave], linhas: [] },
      { regra: "grande-vulto", nome: "Grande vulto", chaves: gv.map(l => l.chave), linhas: gv },
      { regra: "hospital", nome: "Hospitais", chaves: [], linhas: [] }],
    respostas: [{ resposta: "mesmo", rotulo: "Mesmo registro" }, { resposta: "outro", rotulo: "Registro diferente" }],
    pares: [licPar(1, r31, licitacao(61, { ...SEOBRAS, edital: "Concorrência 31/2026", objeto: "Pavimentação de rodovia estadual com obras de arte correntes",
      tipo_obra: "Rodovia", valor_centavos: 12340000000, data_sessao: licDia(4), dias_uteis: 3, prazo: "critico", fontes: ["Agregador"] }),
      "mesmo objeto, mesmo valor e mesma data de sessão, números de edital diferentes"),
      licPar(2, r32, licitacao(62, { objeto: "Construção de hospital municipal", valor_centavos: 8700000000 }), "mesmo órgão e objeto parecido")],
    conferidos: [{ ...licPar(3, r33, licitacao(63, { ...DER, objeto: "Recuperação de pontes de madeira, lote 2", valor_centavos: null,
      valor_rotulo: "sigiloso" }), "mesmo órgão e mesmo objeto"), resposta: "outro", resposta_rotulo: "Registro diferente", quem: "Administração de prova",
      quando: `${licDia(0)}T12:30:00+00:00` }],
  };
};

/** GET /api/licitacoes/resultados. `vazio`: o radar ainda nao mandou o quadro; `atrasada`: o radar nao le ha' dias, e o
 *  quadro e' o da ultima leitura que veio (de dias atras). */
export const licitacoesResultados = ({ vazio = false, atrasada = false } = {}) => () => (vazio
  ? { leitura: licLeitura({ problemas: 0 }), lido_em: null, resultados: null }
  : { leitura: licLeitura({ problemas: 0, atrasada }), lido_em: `${licDia(atrasada ? -4 : 0)}T13:05:00+00:00`, resultados: {
    funil: [{ rotulo: "Analisadas", n: 38 }, { rotulo: "Propostas enviadas", n: 14 }, { rotulo: "Vencidas", n: 4 }, { rotulo: "Perdidas", n: 8 }],
    por_tipo: [{ grupo: "Rodovia", participadas: 7, vencidas: 2, taxa: 286 }, { grupo: "Edificação", participadas: 4, vencidas: 1, taxa: 250 },
      { grupo: "Obra de arte especial", participadas: 3, vencidas: 1, taxa: 333 }, { grupo: "Saneamento", participadas: 0, vencidas: 0, taxa: null }],
    por_modalidade: [{ grupo: "Concorrência", participadas: 12, vencidas: 4, taxa: 333 }, { grupo: "Tomada de preços", participadas: 2, vencidas: 0, taxa: 0 }],
    perdas: [{ licitacao: "SEOBRAS-EX · CE 021/2026", motivo: "preço: a quarta colocada", data: licDia(-40) },
      { licitacao: "Prefeitura Municipal de Vila Exemplo · Concorrência 08/2026", motivo: "inabilitada: atestado de capacidade técnica recusado", data: licDia(-25) },
      { licitacao: "DER-EX · CE 005/2026", motivo: "", data: null }],
    descontos: [{ licitacao: "SEOBRAS-EX · CE 021/2026", empresa: 812, vencedor: 1530, vencemos: false },
      { licitacao: "DER-EX · CE 002/2026", empresa: 1105, vencedor: null, vencemos: true },
      { licitacao: "Prefeitura Municipal de Vila Exemplo · Concorrência 08/2026", empresa: 450, vencedor: 690, vencemos: false }],
  } });

// ---- Medicoes na identidade TA, uma fila sem mes (issue #925): a resposta de GET /api/medicoes/lista com os VALORES DO
// PROTOTIPO APROVADO em 01/12/2026 (13 abertas: 7 com a Lotufo, 2 com o faturamento, 4 com o orgao; 14 concluidas no
// mes), para a tela real ser medida contra ele. Os nomes de obra sao ficticios e os valores, inventados.
// passo: 0 = obra sem medicao na competencia em trabalho; 1 a 5 = o passo da vez; 6 = nota enviada.
const PASSOS_DA_LISTA = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota"];
const QUEM_DO_PASSO = { 0: "lotufo", 1: "lotufo", 2: "orgao", 3: "lotufo", 4: "faturamento", 5: "lotufo" };
const ATO_DO_PASSO = { 0: "iniciar_medicao", 1: "enviar_planilha", 3: "gerar_espelho", 5: "enviar_nota" };
// [numero, obra, medicao, contratante, passo, dias uteis parada, pedido, aprovado, dia da nota enviada (DD), meses antes da competencia em trabalho]
const FILA_DO_PROTOTIPO = [
  ["004/2026", "Sede Alfa", null, "SINFRA", 0, null, null, null],
  ["118/2025", "Maternidade Beta", "4ª medição", "Pref. de Várzea Grande", 1, 6, 41238055, null],
  ["248/2024", "Pavimentação Gama 3ª Etapa", "9ª medição", "Pref. de Cuiabá", 1, 2, 18894010, null],
  ["082/2025", "Rodovia Delta", "12ª medição", "SINFRA", 2, 12, 128465040, null],
  ["176/2025", "Estações Épsilon", "17ª medição e reajuste", "SINFRA", 2, 4, 96321000, null],
  ["102/2022", "Hospital Zeta", "21ª medição", "SES-MT", 3, 7, 47800000, 47156030],
  ["508/2025", "Rodovia Eta", "6ª medição", "Rota do Oeste", 4, 3, 74200000, 74200000],
  ["044/2026", "Terminais Teta", "14ª medição", "SINFRA", 5, 1, 65512075, 65512075],
  ["077/2025", "Complexo Capa", "5ª medição", "MTPAR", 2, 48, 49830000, null, null, 2],
  ["014/2023", "Rodovia Lambda", "18ª medição", "SINFRA", 2, 31, 60211580, null, null, 1],
  ["060/2024", "Cobertura Tau", "1ª medição", "MTPAR", 4, 11, 9645000, 9645000, null, 1],
  ["041/2025", "Corredor Ni", "14ª medição", "SINFRA", 3, 9, 87139025, 86800410, null, 1],
  ["176/2025", "Estações Épsilon", "15ª medição", "SINFRA", 5, 3, 91264000, 91264000, null, 2],
];
const CONCLUIDAS_DO_PROTOTIPO = [
  ["012/2024", "Trincheira Iota", "11ª medição", "SINFRA", 6, null, 88431020, 88431020, "27"],
  ["077/2025", "Complexo Capa", "7ª medição", "MTPAR", 6, null, 51670000, 50322045, "26"],
  ["014/2023", "Rodovia Lambda", "19ª medição", "SINFRA", 6, null, 110248090, 110248090, "24"],
  ["572/2025", "Rodovia Eta Lote 2", "3ª medição", "Rota do Oeste", 6, null, 39125000, 39125000, "23"],
  ["019/2024", "Rodovia Mi", "8ª medição e reajuste", "SINFRA", 6, null, 70791535, 70791535, "20"],
  ["041/2025", "Corredor Ni", "15ª medição", "SINFRA", 6, null, 134060000, 133811260, "19"],
  ["128/2022", "Manutenção Viária Região Csi", "5ª medição", "Pref. de Cuiabá", 6, null, 26843080, 26843080, "18"],
  ["161/2022", "Pavimentação Ômicron", "10ª medição", "SINFRA", 6, null, 55987015, 56211075, "17"],
  ["099/2024", "Complexo Pi", "13ª medição", "MTPAR", 6, null, 30194060, 30194060, "13"],
  ["155/2022", "Encosta Rô", "22ª medição", "SINFRA", 6, null, 82630000, 82630000, "12"],
  ["067/2024", "Complexo Sigma", "16ª medição", "MTPAR", 6, null, 61874525, 61103000, "11"],
  ["060/2024", "Cobertura Tau", "2ª medição", "MTPAR", 6, null, 14398040, 14398040, "10"],
  ["130/2025", "Revestimento Úpsilon", "18ª medição", "MTPAR", 6, null, 93412070, 93412070, "06"],
  ["074/2021", "Complexo Viário Parque Fi", "6ª medição", "SINFRA", 6, null, 22761055, 22761055, "04"],
];
const tomNaLista = d => d === null ? null : d >= 20 ? "ruim" : d >= 10 ? "alerta" : "neutro";
// O dia util `n` dias uteis antes de `hoje` (AAAA-MM-DD), sem sabado nem domingo: o `desde` da parada.
const diaUtilAntes = (hoje, n) => {
  const d = new Date(`${hoje}T12:00:00Z`);
  for (let falta = n; falta > 0;) { d.setUTCDate(d.getUTCDate() - 1); if (d.getUTCDay() % 6) falta--; }
  return d.toISOString().slice(0, 10);
};
// O SIGA das linhas do orgao, como no prototipo: a UNJUR sobrestada, a SUPE parada e lida em 28/11 (seis dias antes de
// 04/12), a GCONT movimentada hoje e o Complexo Capa sem processo.
const SIGA_DO_PROTOTIPO = {
  "014/2023|18ª medição": () => ({ setor: "UNJUR", dias_sem_movimentacao: 23, sobrestado: true, lido_em: null, processo_id: 8812 }),
  "082/2025|12ª medição": hoje => ({ setor: "SUPE", dias_sem_movimentacao: 11, sobrestado: false, processo_id: 9120,
    lido_em: `${dataEm(Date.parse(`${hoje}T00:00:00Z`), -6)}T09:00:00-04:00` }),
  "176/2025|17ª medição e reajuste": () => ({ setor: "GCONT", dias_sem_movimentacao: 0, situacao_tempo: "feito", sobrestado: false, lido_em: null, processo_id: 12204 }),
};
const sigaNaLista = (numero, medicao, hoje) => {
  const s = SIGA_DO_PROTOTIPO[`${numero}|${medicao}`];
  return s ? { sem_processo: false, link: null, situacao_tempo: null, ...s(hoje) } : { sem_processo: true };
};
function linhaDaLista([numero, nome, medicao, contratante, passo, dias, pedido, aprovado, dia, antes = 0], i, resposta, base) {
  const ha = pedido !== null && aprovado !== null;
  const noPasso = passo >= 1 && passo <= 5;
  // a obra sem medicao e' uma obra de verdade da resposta, para o "Iniciar medicao" abrir o Iniciar dela
  const contrato = passo === 0 ? resposta.obras[0]?.contrato_id ?? base : base + i;
  return { contrato_id: contrato, obra: `${numero} · ${nome}`, obra_numero: numero, contratante,
    medicao_id: passo === 0 ? null : base + i, medicao_ids: passo === 0 ? [] : [base + i],
    medicao, competencia: mesAntes(resposta.em_trabalho, antes), com_quem: QUEM_DO_PASSO[passo] ?? null,
    passo: { numero: passo, nome: noPasso ? PASSOS_DA_LISTA[passo - 1] : null, posicao: noPasso ? passo : null, total: 5 },
    passos: PASSOS_DA_LISTA.map((n, p) => ({ numero: p + 1, nome: n, situacao: p + 1 < passo ? "feito" : p + 1 === passo ? "atual" : "futuro" })),
    parada: noPasso ? { dias_uteis: dias, desde: dias === null ? null : diaUtilAntes(resposta.hoje, dias), hoje: dias === 0, tom: tomNaLista(dias) } : null,
    // o faturamento parado ha' 7 dias uteis ou mais ganha o "Anexar PDF da nota" (`limites.dias_anexar_nota`)
    acao: passo === 4 ? (dias >= 7 ? "anexar_nota" : null) : ATO_DO_PASSO[passo] ?? null,
    siga: QUEM_DO_PASSO[passo] === "orgao" ? sigaNaLista(numero, medicao, resposta.hoje) : null,
    nota_enviada_em: dia ? `${resposta.hoje.slice(0, 7)}-${dia}` : null,
    pedido_centavos: pedido, aprovado_centavos: aprovado, aprovado_com_pedido_centavos: ha ? aprovado : null, pedido_do_aprovado_centavos: ha ? pedido : null,
    abaixo_do_pedido_centavos: ha ? Math.max(0, pedido - aprovado) : null, acima_do_pedido_centavos: ha ? Math.max(0, aprovado - pedido) : null };
}
/** A fila de Medicoes com os valores do prototipo, agrupada e ordenada como o servidor faz; `vazia`: nada em aberto. */
export const listaDoPrototipo = ({ vazia = false } = {}) => resposta => {
  const abertas = vazia ? [] : FILA_DO_PROTOTIPO.map((l, i) => linhaDaLista(l, i, resposta, 9300));
  const concluidas = vazia ? [] : CONCLUIDAS_DO_PROTOTIPO.map((l, i) => linhaDaLista(l, i, resposta, 9400));
  const dias = l => l.parada?.dias_uteis ?? -1;
  const grupos = ["lotufo", "faturamento", "orgao"].map(com_quem => ({ com_quem,
    linhas: abertas.filter(l => l.com_quem === com_quem).sort((a, b) => dias(b) - dias(a)) }));
  return { ...resposta, grupos: grupos.filter(g => g.linhas.length), concluidas,
    numeros: { abertas: abertas.length, com: Object.fromEntries(grupos.map(g => [g.com_quem, g.linhas.length])), concluidas: concluidas.length } };
};

// #953 (parte B): a medicao com a planilha registrada e ainda nao enviada, numa obra com as cartas montadas pelo
// sistema: o bloco "Cartas" do passo Planilha e carta (a carta da medicao montada, a do reajuste por montar) e os
// arquivos da planilha. Numeros e nomes inventados.
export const medicaoComPlanilhaGerada = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, estado: "planilha_gerada", protocolos: [], congelada: 0 } : m));
export const detalheComPlanilhaGerada = (d, reg) => (d.id !== reg.medicao ? d : {
  ...d, estado: "planilha_gerada", planilha_enviada_em: null, planilha_envio_origem: null, planilha_siga: null,
  planilhas: [{ id: 9301, versao: 1, periodo_inicio: "2025-04-01", periodo_fim: "2025-04-30", valor_pedido_centavos: 41234567,
    acumulado_anterior_centavos: 0, motivo: null, criado_em: "2025-05-02 12:00:00", usuario: "Engenharia", arquivo: null, sha256: null }],
  pacote_planilha: { carta: 180 * 1024, planilha: 1_150_000, pecas: 0, total: 180 * 1024 + 1_150_000, limite: 25 * 1024 * 1024 },
  envio_planilha: { disponivel: true, motivo: null, envios: [], reserva: null, pecas: [], carta_montada: true,
    pecas_do_orgao: [{ tipo: "boletim", rotulo: "Memória de cálculo da medição", exigida: true, no_oficio: true, na_planilha: true },
      { tipo: "croqui", rotulo: "Croqui de localização", exigida: false, no_oficio: true }] },
});
// #954 (parte C): a medicao enviada pelo sistema com a resposta do orgao que trouxe duas planilhas .xlsx: a que o
// leitor leu virou a versao 2 sozinha; a outra ficou com "Usar como versão". Numeros, nomes e e-mails inventados.
export const medicaoComPlanilhaEnviada = (medicoes, reg) => medicoes.map(m => (m.id === reg.medicao
  ? { ...m, estado: "planilha_enviada", protocolos: [], congelada: 0 } : m));
export const detalheComVersaoRecebida = (d, reg) => {
  if (d.id !== reg.medicao) return d;
  const v = (id, versao, extra) => ({ id, versao, periodo_inicio: "2025-04-01", periodo_fim: "2025-04-30",
    valor_pedido_centavos: 41234567, acumulado_anterior_centavos: 0, motivo: null, criado_em: "2025-05-02 12:00:00",
    usuario: "Engenharia", sha256: "a".repeat(64), ...extra });
  return { ...d, estado: "planilha_enviada", planilha_enviada_em: "2025-05-02", planilha_envio_origem: "sistema",
    planilhas: [v(9401, 1, { fato: "enviada", fato_em: "2025-05-02T13:00:00+00:00" }),
      v(9402, 2, { valor_pedido_centavos: 41000001, sha256: null, usuario: null, fato: "recebida",
        fato_em: "2025-05-09T14:00:00Z", motivo: "Recebida na resposta do órgão de 09/05/2025 (Planilha corrigida.xlsx)" })],
    envio_planilha: { ...(d.envio_planilha ?? {}), disponivel: false, motivo: null, reserva: null, pecas: [], pecas_do_orgao: [],
      envios: [{ planilha_id: 9401, versao: 1, numero_oficio: "CT-405-LT-2025", enviado_em: "2025-05-02 13:00:00",
        usuario: "Engenharia", origem: "sistema" }] } };
};
export const detalheComRevisaoPorEnviar = (d, reg) => {
  if (d.id !== reg.medicao) return d;
  const detalhe = detalheComVersaoRecebida(d, reg);
  const [enviada, revisao] = detalhe.planilhas;
  return { ...detalhe, planilhas: [enviada, { ...revisao, fato: "anexada", motivo: "Revisão do período" }] };
};
export const respostaComPlanilhas = reg => [{ id: 9501, medicao_id: reg.medicao, remetente: "fiscal@orgao-a.exemplo.com.br",
  remetente_nome: "Fiscal do contrato", recebida_em: "2025-05-09T14:00:00Z", assunto: "RES: 1ª medição",
  trecho: "Segue a planilha corrigida.", anexos: ["Planilha corrigida.xlsx", "Planilha antiga.xlsx", "parecer.pdf"],
  siga_processo_id: null, planilhas: [
    { id: 9601, nome: "Planilha corrigida.xlsx", tamanho: 1_150_000, versao: 2, valor_lido_centavos: 41000001, motivo: null, recusa: null, baixada: true },
    { id: 9602, nome: "Planilha antiga.xlsx", tamanho: 980_000, versao: null, valor_lido_centavos: null,
      motivo: "nenhum total da medição reconhecido em aba visível", recusa: null, baixada: true }] }];
// a comparacao das duas versoes: os totais lidos (o reajuste da versao recebida, nao lido) e a estrutura que mudou
export const comparacaoDaVersaoRecebida = {
  comparavel: false, estrutura_mudou: true, mensagem: "A estrutura mudou; compare no Excel",
  de: { versao: 1, planilha_id: 9401, medicao: { valor_centavos: 41234567, motivo: null },
    reajuste: { valor_centavos: 2061728, motivo: null } },
  para: { versao: 2, planilha_id: 9402, medicao: { valor_centavos: 41000001, motivo: null },
    reajuste: { valor_centavos: null, motivo: "nenhum total do reajuste reconhecido em aba visível" } },
};
const cartaDaProva = (papel, rotulo, extra = {}) => ({ papel, rotulo, data: new Date().toISOString().slice(0, 10),
  destinatario: ["À Secretaria de Exemplo", "Cidade de Exemplo/MT"], ac: ["A/C: Fiscal de Exemplo", "Engenheiro Fiscal"],
  referencia: "Contrato 001/2025 – Rodovia Obra Própria", assunto: `${rotulo} da 1ª medição`, vocativo: "Prezado Senhor,",
  corpo: "Encaminhamos a 1ª medição do contrato em epígrafe, referente ao período de 01/04/2025 a 30/04/2025.",
  numero_oficio: null, na_carta: null, montada: null, faltam: [], ...extra });
export const cartasDaProva = reg => ({ medicao_id: reg.medicao, cadastrado: true, aviso: null, com_reajuste: true,
  carta_da_versao: false, com_envio: true, pronta: null,
  cartas: [cartaDaProva("medicao", "Carta da medição", { numero_oficio: "CT-404-LT-2025", na_carta: "CT/404/LT/2025",
    montada: { id: 9401, origem: "montada", numero_oficio: "CT-404-LT-2025", na_carta: "CT/404/LT/2025", data: "2025-05-02",
      paginas: 12, montada_em: "2025-05-02T13:00:00Z", assinada: true, assinada_em: "2025-05-02T15:00:00Z", desatualizada: false,
      // #953 (parte C): a conferencia do assinado terminou com uma ancora sem a assinatura
      conferencia: { situacao: "terminou", ok: false,
        avisos: [{ codigo: "ancora_sem_assinatura", mensagem: "Página(s) 7 sem a assinatura na âncora da diretoria." }] } },
    faltam: [{ rotulo: "Croqui de localização", exigido: false }] }),
  cartaDaProva("reajuste", "Carta do reajuste", { numero_oficio: "CT-405-LT-2025", na_carta: "CT/405/LT/2025" })],
  arquivos: [{ tipo: "planilha_pdf", rotulo: "PDF da planilha", ext: "pdf",
    atual: { id: 9501, nome: "planilha-1a-medicao.pdf", tamanho: 2_048_000, usuario: "Engenharia", criado_em: "2025-05-02T12:00:00Z", desatualizado: false } },
  { tipo: "reajuste_xlsx", rotulo: "Planilha de reajuste", ext: "xlsx", atual: null },
  { tipo: "reajuste_pdf", rotulo: "PDF da planilha de reajuste", ext: "pdf", atual: null }] });

// O reajuste completo na aba Prazos e reajuste da obra (cartao de cada data-base no kit, 16/12/2026): o cadastro de
// exemplo so' tem ciclos com o pleito nao enviado. Aqui, a data-base 06/2024 com o pleito enviado e reiterado, sem
// apostilamento, a tabela por competencia, a linha do tempo e o ciclo anterior apostilado; a 01/2025 com o pleito a
// enviar. Valores e numeros de oficio inventados.
const pleitoSimulado = (id, extra) => ({ id, tipo: "reajuste", rotulo: "Pleito de reajuste", origem: "sistema",
  numero_oficio: `CT-${String(id).slice(-3)}-EX-2026`, data_base_mes: "2024-06", ciclo: 2026, dias: null,
  justificativa: null, situacao: "enviado", corpo_carta: null, montado_paginas: null, assinado_arquivo: null,
  nome_documento: null, conferencia: null, pendencias: [], enviado_em: "2026-06-22T10:00:00", envio_justificativa: null,
  anexos: [], exigidos: [], instrumento_chave: null, reemissoes: [], reemissoes_possiveis: [], ...extra });
const compSimulada = (competencia, extra) => ({ competencia, estado: "pedida", previsto_centavos: null,
  previsto_origem: "pleito", medicao_numero: null, medicoes: [], medicoes_pedido: [], medicoes_aprovado: [],
  medicoes_nota: [], pedido_centavos: null, aprovado_centavos: null, apostilada: false, apostilado_centavos: null,
  apostilado_percentual: null, apostilamento_chave: null, medicao_orgao: null, faturado_centavos: null,
  recebida_em: null, recebidas: [], ...extra });
const TERMO_SIMULADO = { id: 9401, chave: "ap-sim-2025", tipo: "apostilamento_reajuste", numero: "001/2025/03/01",
  data: "2025-08-12", dados: { data_base: "2024-06", ciclo: 2025, percentual: "3,80" } };
export const REAJUSTE_COMPLETO = {
  ciclos: [
    { data_base_mes: "2024-06", aplica_a: "itens de serviço", indice: "índice setorial de exemplo", ciclo: 2026,
      aniversario: "2026-06-01", situacao: "apostilamento_pendente", dias: 177, pleito: { id: 9302 }, apostilamento: null,
      aditivos: [{ id: 9501, numero: "001/2025/02/01", tipo: "misto", data_assinatura: "2026-08-18" }], resposta: null },
    { data_base_mes: "2025-01", aplica_a: "itens de material", indice: "índice de materiais de exemplo", ciclo: 2027,
      aniversario: "2027-01-01", situacao: "pleito_pendente", dias: -16, pleito: null, apostilamento: null, aditivos: [] },
  ],
  pleitos: [
    pleitoSimulado(9302, { rotulo: "Reiteração do pleito de reajuste", enviado_em: "2026-10-18T09:00:00",
      reemite_pleito_id: 9301, reemissao: "reiteracao", reemissoes_possiveis: ["reiteracao"],
      anterior: { id: 9301, numero_oficio: "CT-301-EX-2026", situacao: "enviado", enviado_em: "2026-06-22T10:00:00", reemissao: null } }),
    pleitoSimulado(9301, { reemissoes: [{ id: 9302, numero_oficio: "CT-302-EX-2026", situacao: "enviado",
      enviado_em: "2026-10-18T09:00:00", reemissao: "reiteracao" }] }),
    pleitoSimulado(9201, { numero_oficio: "CT-201-EX-2025", ciclo: 2025, enviado_em: "2025-06-20T10:00:00",
      instrumento_chave: "ap-sim-2025" }),
  ],
  competencias: [],
  competencias_por_ciclo: [
    { data_base_mes: "2024-06", ciclo: 2026, competencias: [
      compSimulada("2026-06", { estado: "faturada", previsto_centavos: 393000, medicoes: [5], medicoes_pedido: [5],
        medicoes_aprovado: [5], medicoes_nota: [5], pedido_centavos: 393000, aprovado_centavos: 393000, faturado_centavos: 393000 }),
      compSimulada("2026-07", { estado: "aprovada", previsto_centavos: 417851, medicoes: [6], medicoes_pedido: [6],
        medicoes_aprovado: [6], pedido_centavos: 417851, aprovado_centavos: 417851 }),
      compSimulada("2026-08", { previsto_centavos: 487396, medicoes: [7], medicoes_pedido: [7], pedido_centavos: 487396 }),
      compSimulada("2026-09", { estado: "prevista", previsto_centavos: 817490 }),
      compSimulada("2026-10", { estado: "prevista", previsto_centavos: 963091 }),
    ] },
    { data_base_mes: "2024-06", ciclo: 2025, competencias: [
      compSimulada("2025-06", { estado: "recebida", previsto_centavos: 250000, medicoes: [1], medicoes_pedido: [1],
        medicoes_aprovado: [1], medicoes_nota: [1], pedido_centavos: 250000, aprovado_centavos: 250000,
        apostilada: true, apostilado_centavos: 250000, apostilamento_chave: "ap-sim-2025", faturado_centavos: 250000,
        recebida_em: "2025-10-02", recebidas: [{ numero: 1, recebida_em: "2025-10-02" }] }),
    ] },
  ],
  linhas_do_tempo: [
    { data_base_mes: "2024-06", ciclo: 2026, termo: null, aditivos: [], respostas: [] },
    { data_base_mes: "2024-06", ciclo: 2025, termo: TERMO_SIMULADO, aditivos: [], respostas: [] },
  ],
};
export const cadastroComTermoDeReajuste = resposta => ({ ...resposta,
  instrumentos: [...(resposta.instrumentos ?? []), TERMO_SIMULADO] });

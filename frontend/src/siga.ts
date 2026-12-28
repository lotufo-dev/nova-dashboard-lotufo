// Tela SIGA (issue #329): o que o servidor devolve em GET /api/siga e as contas da tela (ordem, tempo no setor,
// nivel de atraso, textos da linha). Funcoes puras; o SigaPagina so' desenha o que sai daqui.

import type { Situacao } from "./situacao";
import { fmtData, fmtHora } from "./tempo";

export type TipoMovimentacao = "transferencia" | "recebimento" | "juntada" | "marcacao" | "outras";

export type Movimentacao = {
  data: string; evento: string | null; tipo: TipoMovimentacao; cad_lotacao: string; cad_pessoa: string; at_lotacao: string; at_pessoa: string;
  // 04/12/2026: chegou na ultima leitura do processo (a primeira leitura traz tudo e nada e' novo)
  nova?: boolean;
};

// #663: quatro categorias fechadas. "medicoes" e' automatica (processo ligado a medicao ou a protocolo de medicao).
export type Categoria = "medicoes" | "aditivos" | "indenizatorios" | "outros";
export const CATEGORIAS: { categoria: Categoria; rotulo: string }[] = [
  { categoria: "medicoes", rotulo: "Medições" }, { categoria: "aditivos", rotulo: "Aditivos" },
  { categoria: "indenizatorios", rotulo: "Indenizatórios" }, { categoria: "outros", rotulo: "Outros" },
];

// #841: a leitura de "parado" do servidor; "sobrestado" e' o processo suspenso pelo orgao, que nao e' atraso (sem cor,
// fora dos parados e do aviso)
export type LeituraDoTempo = Situacao | "sobrestado";
// #657/#841: por que o processo esta' encerrado; derivado pelo servidor a cada leitura
export type MotivoEncerrado = "recebida" | "arquivado" | "juntado" | "manual";
// #841: a medicao que o nome do processo indica (obra e numero), para a pessoa confirmar ou trocar
export type MedicaoProposta = { id: number; contrato_id: number; titulo: string; obra: string; estado: string; competencia?: string | null };

export function ligadoAMedicao(p: ProcessoSiga, id: number): boolean {
  return p.medicao_ids?.includes(id) ?? p.medicao_id === id;
}

export type ProcessoSiga = {
  medicao_ids?: number[]; medicao_ids_sem_protocolo?: number[];
  id: number; codigo: string | null; link: string | null; numero: string | null; nome: string | null;
  // o_que_e: a segunda parte do nome montado pelo servidor ("7ª Medição", "Aditivo de prazo")
  categoria: Categoria; complemento: string | null; o_que_e: string;
  // a categoria veio do nome que o robo mandou (ninguem escolheu ainda): a tela oferece confirmar
  categoria_sugerida?: boolean;
  // #805: o nome mostrado indica outra categoria que a escolhida por quem cadastrou (so' aviso; nada muda sozinho)
  categoria_a_conferir: Categoria | null;
  contrato_id: number | null; obra: string | null; obra_numero?: string | null; nome_curto?: string | null; medicao_id: number | null; medicao_titulo: string | null;
  // #805: o contratante da obra ("SINFRA", "SUEF II"); processo sem obra nao tem
  contratante: string | null; orgao_sub: string | null;
  // #805/#840: a leitura de "parado" do servidor (`siga.parado`: a regua do tempo parado sobre os dias sem
  // movimentacao); nula no encerrado e sem movimentacao nenhuma
  situacao_tempo: LeituraDoTempo | null;
  protocolo_id: number | null; situacao: string | null; setor: string; caixa_entrada: boolean; com_quem: string;
  // #657: medicao recebida ou processo arquivado; #841: juntado a outro processo ou encerrado a' mao. null = vivo
  encerrado: MotivoEncerrado | null;
  // #841: o encerrado a' mao (motivo, quem, quando); o vinculo com a medicao feito pela tela (quem, quando); a proposta
  encerramento?: { motivo: string; por: string; em: string } | null;
  vinculo?: { por: string | null; em: string } | null;
  medicao_proposta?: MedicaoProposta | null;
  // desde/dias_uteis: a entrada no setor e o tempo nele (so' informacao). #840: dias_sem_movimentacao conta da `ultima`
  // (fora Marcacao e Anotacao), e `hoje` sao as movimentacoes de hoje fora Marcacao e Anotacao
  desde: string | null; dias_uteis: number | null; dias_sem_movimentacao: number | null; hoje: number; ultima: Movimentacao | null;
  // `movimentacoes`: na lista (/api/siga, com e sem ?obra=) vem so' a mais recente, para saber se ha' alguma; o historico
  // inteiro e' o da pagina do processo (/api/siga/processos/:id)
  protocolado_em: string | null; movimentacoes: Movimentacao[];
  // 04/12/2026: a ultima leitura do processo e se ele andou nela (movimentacao nova que nao e' marcacao)
  lido_em?: string | null; andou_na_ultima_leitura?: boolean;
};

// Bloco `robo` (issue #342): rodada em andamento, pedidos em aberto (processo_id null = todos) e os avisos ja' com
// o texto da tela. O aviso com processo_id e' o "nao lido" daquele processo.
export type AvisoRobo = { tipo: string; processo_id: number | null; texto: string };
export type Robo = {
  estado: "lendo" | "na_fila" | "parado";
  rodada: { id: number; tipo: "automatica" | "pedido"; iniciada_em: string; processos: number[] } | null;
  // travado: o Windows recusou o disparo dele ou o robo nao comecou; o clique de novo dispara outra vez
  pedidos: { id: number; processo_id: number | null; usuario: string; pedido_em: string; travado: boolean }[];
  avisos: AvisoRobo[];
  // a ultima rodada terminada: a falha dela, quantos processos chegaram e os que ela nao leu (tambem os lidos ha' pouco,
  // que nao avisam)
  ultima?: { id: number; iniciada_em: string; falha: string | null; lidos?: number; nao_lidos: { processo_id: number | null; motivo: string }[] } | null;
};

// #805: a faixa de numeros (so' os vivos; parados = os criticos) e os limites do tempo parado, do servidor
export type NumerosSiga = { acompanhados: number; parados: number; andaram_hoje: number; nao_lidos: number };
export type LimitesSiga = { dias_atencao: number; dias_critico: number };

export type PainelSiga = {
  lido_em: string | null; atrasado: boolean; processos: ProcessoSiga[]; pode_atualizar: boolean; robo: Robo;
  numeros: NumerosSiga; limites: LimitesSiga;
  // 04/12/2026: a ultima rodada e quantos processos vivos ela movimentou (o cabecalho da tela)
  resumo_leitura?: { lido_em: string | null; andaram: number };
};

/** Ha' pedido que o robo ainda vai atender sozinho? O travado nao conta: a tela nao rele a cada 5 s por ele. */
export function roboAtivo(robo: Robo): boolean {
  return robo.rodada !== null || robo.pedidos.some(p => !p.travado);
}

/** A resposta de antes (memoria.ts) sem o que o robo fazia naquela hora: rodada e pedidos so' valem ditos agora pelo
 *  servidor, senao a volta a' tela anunciaria uma leitura concluida que nao houve. */
export function semRodada(p: PainelSiga): PainelSiga {
  if (p.robo.estado === "parado" && !p.robo.rodada && p.robo.pedidos.length === 0) return p;
  return { ...p, robo: { ...p.robo, estado: "parado", rodada: null, pedidos: [] } };
}

/** O botao de atualizar um processo (`processoId`) ou todos (null) enquanto o pedido nao foi atendido: "lendo" com a
 *  rodada em andamento que o inclui (no "todos", qualquer rodada), "na_fila" com pedido em aberto que o cobre. Pedido
 *  travado nao segura o botao: o clique de novo dispara outra vez (o servidor reaproveita o pedido). */
export function situacaoDoBotao(robo: Robo, processoId: number | null): "lendo" | "na_fila" | null {
  if (robo.rodada && (processoId === null || robo.rodada.processos.includes(processoId))) return "lendo";
  if (robo.pedidos.some(p => !p.travado && (p.processo_id === null || p.processo_id === processoId))) return "na_fila";
  return null;
}

/** O atraso do processo como o quadro de Medicoes o marca, a partir da leitura do SERVIDOR (#840: dias sem
 *  movimentacao): andou hoje = feito; breve e critico ficam; dentro do prazo ("andamento"), nenhuma, porque ali so' o
 *  atraso leva marca. */
export function situacaoDoAtraso(p: { situacao_tempo: LeituraDoTempo | null }): Situacao | undefined {
  return p.situacao_tempo === "andamento" || p.situacao_tempo === "sobrestado" || p.situacao_tempo === null
    ? undefined : p.situacao_tempo;
}

/** A situacao que pinta a linha (#840): a leitura do servidor, menos o sobrestado (#841), que nao leva cor. */
export function situacaoDaLinha(p: { situacao_tempo: LeituraDoTempo | null }): Situacao | null {
  return p.situacao_tempo === "sobrestado" ? null : p.situacao_tempo;
}


/** As secoes da tabela principal (#663): uma por categoria, na ordem fixa; a categoria sem processo nao aparece.
 *  Dentro de cada uma, a ordem em que o servidor mandou, do mais parado ao menos (`siga._mais_parado`, #861): a
 *  tela nao refaz a conta. */
export function porCategoria(processos: ProcessoSiga[]): { categoria: Categoria; rotulo: string; processos: ProcessoSiga[] }[] {
  return CATEGORIAS
    .map(c => ({ ...c, processos: processos.filter(p => p.categoria === c.categoria) }))
    .filter(s => s.processos.length > 0);
}

/** A categoria escolhida na URL (`?categoria=aditivos`); sem ela, ou com valor que nao e' categoria, todas (null). */
export function categoriaDaBusca(busca: Record<string, string>): Categoria | null {
  return CATEGORIAS.find(c => c.categoria === busca.categoria)?.categoria ?? null;
}

/** O "nao lido" do processo (#657): o aviso do robo para ele, sem as palavras que viram a etiqueta ("às 11:02: A
 *  página não abriu"). Sem aviso, null. */
export function naoLidoDe(robo: Robo, processoId: number): string | null {
  const aviso = robo.avisos.find(a => a.tipo === "nao_lido" && a.processo_id === processoId);
  return aviso ? aviso.texto.replace(/^não lido\s*/i, "") : null;
}

export const ROTULO_ENCERRADO: Record<MotivoEncerrado, string> = {
  recebida: "Medição recebida", arquivado: "Arquivado", juntado: "Juntado a outro processo", manual: "Encerrado",
};

/** "Dias sem movimentação" (#840): "andou hoje", "N dias úteis" ou, com a ultima movimentacao num fim de semana ou
 *  feriado depois do ultimo dia util, "menos de 1 dia útil". Sem movimentacao, "—". O numero vem do servidor. */
export function textoSemMovimentacao(p: Pick<ProcessoSiga, "dias_sem_movimentacao" | "hoje"> & { situacao_tempo?: LeituraDoTempo | null }): string {
  if (p.situacao_tempo === "sobrestado") return "Sobrestado";       // #841: no lugar dos dias, sem destaque
  if (p.hoje > 0) return "andou hoje";
  const dias = p.dias_sem_movimentacao;
  if (dias === null) return "—";
  if (dias === 0) return "menos de 1 dia útil";
  return dias === 1 ? "1 dia útil" : `${dias} dias úteis`;
}

/** A data e a hora da movimentacao (#840): "dd/mm hh:mm", com o ano quando nao e' o de hoje ("dd/mm/aaaa hh:mm"). */
export function dataHoraCurta(iso: string, agora: Date): string {
  const [dia, hora] = [fmtData(iso), fmtHora(iso)];
  const ano = fmtData(agora.toISOString()).slice(6);
  return `${dia.slice(6) === ano ? dia.slice(0, 5) : dia} ${hora}`;
}

/** "(2º Volume)" quando o processo ja' esta' num volume depois do primeiro; o ultimo volume e' o da situacao. */
export function volumeDe(situacao: string | null): string {
  const ultimo = (situacao ?? "").split(" | ").pop() ?? "";
  const n = /(\d+)º\s*Volume/i.exec(ultimo);
  return n && Number(n[1]) > 1 ? `(${n[1]}º Volume)` : "";
}

/** O evento sem o texto que o SIGA poe depois de " |". */
export function tituloDoEvento(evento: string | null): string {
  return (evento ?? "").split("|")[0].trim();
}

/** "COFIN/ORGAO" -> "COFIN". */
export function sigla(lotacao: string | null): string {
  return (lotacao ?? "").split("/")[0].trim();
}

const ehTransferencia = (m: Movimentacao) => /transfer/i.test(tituloDoEvento(m.evento));

/** Quem fez / quem tem: na transferencia, quem passou (cadastro); nas demais, a pessoa e o setor atribuidos. */
export function quemDaMovimentacao(m: Movimentacao): string {
  const t = ehTransferencia(m);
  const pessoa = (t ? m.cad_pessoa || m.at_pessoa : m.at_pessoa || m.cad_pessoa).trim();
  const setor = t ? sigla(m.cad_lotacao) || sigla(m.at_lotacao) : sigla(m.at_lotacao) || sigla(m.cad_lotacao);
  return [pessoa, setor].filter(Boolean).join(", ");
}

/** Para onde foi, na transferencia: o setor de destino. */
export function destinoDaMovimentacao(m: Movimentacao): string {
  return ehTransferencia(m) && sigla(m.at_lotacao) ? `→ ${sigla(m.at_lotacao)}` : "";
}

/** Nome montado pelo sistema (#663): "<obra> · <o que e'>". O numero do SIGA nao entra. Sem obra, o complemento
 *  e, na falta dele, o nome que o robo mandou. */
export function nomeDoProcesso(p: ProcessoSiga): string {
  if (p.obra) return `${p.obra} · ${p.o_que_e}`;
  return p.complemento || p.nome || p.numero || p.codigo || "Processo sem nome";
}

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Filtro por obra: obra (o nome da tela ou o nome curto de antes), nome do robo, numero e medicao, sem maiuscula
 *  nem acento. */
export function casaComBusca(p: ProcessoSiga, texto: string): boolean {
  const q = semAcento(texto.trim());
  if (!q) return true;
  return [p.obra, p.nome_curto, p.nome, p.numero, p.medicao_titulo].some(c => c && semAcento(c).includes(q));
}

/* ------------------------------------------------------------ historico do processo (#512) */

export const TIPOS: { tipo: TipoMovimentacao; rotulo: string }[] = [
  { tipo: "transferencia", rotulo: "Transferências" }, { tipo: "recebimento", rotulo: "Recebimentos" },
  { tipo: "juntada", rotulo: "Juntadas" }, { tipo: "marcacao", rotulo: "Marcações" }, { tipo: "outras", rotulo: "Outras" },
];

/** Quantas movimentacoes ha' de cada tipo (os chips do historico). */
export function contagemPorTipo(movs: Movimentacao[]): Record<TipoMovimentacao, number> {
  const c: Record<TipoMovimentacao, number> = { transferencia: 0, recebimento: 0, juntada: 0, marcacao: 0, outras: 0 };
  for (const m of movs) c[m.tipo] += 1;
  return c;
}

/** A mais recente primeiro; por tipo (null = todas) e por texto em setor, pessoa ou documento, sem maiuscula nem acento. */
export function filtrarMovimentacoes(movs: Movimentacao[], tipo: TipoMovimentacao | null, texto: string): Movimentacao[] {
  const q = semAcento(texto.trim());
  return [...movs]
    .sort((a, b) => Date.parse(b.data) - Date.parse(a.data))
    .filter(m => (tipo === null || m.tipo === tipo)
      && (!q || [m.evento, m.cad_lotacao, m.cad_pessoa, m.at_lotacao, m.at_pessoa].some(c => c && semAcento(c).includes(q))));
}

/** O que o SIGA poe depois de " |" no evento (na juntada, o documento). */
export function detalheDoEvento(evento: string | null): string {
  const i = (evento ?? "").indexOf("|");
  return i < 0 ? "" : (evento as string).slice(i + 1).trim();
}

/** "COFIN · Fulano": setor (sigla) e pessoa; so' o que houver. */
export function setorPessoa(lotacao: string | null, pessoa: string | null): string {
  return [sigla(lotacao), (pessoa ?? "").trim()].filter(Boolean).join(" · ");
}

/** A movimentacao que colocou o processo no setor atual (a que a linha destaca): a transferencia ou o recebimento
 *  da data de entrada no setor (#650). */
export function ehEntradaNoSetorAtual(p: ProcessoSiga, m: Movimentacao): boolean {
  return !p.caixa_entrada && (m.tipo === "recebimento" || m.tipo === "transferencia")
    && p.desde !== null && Date.parse(m.data) === Date.parse(p.desde);
}

/** "02/10/2026 a 23/10/2026" (primeira e ultima movimentacao); vazio sem movimentacao. */
export function periodoDe(movs: Movimentacao[], fmt: (iso: string) => string): string {
  if (movs.length === 0) return "";
  const tempos = movs.map(m => Date.parse(m.data));
  const menor = movs[tempos.indexOf(Math.min(...tempos))], maior = movs[tempos.indexOf(Math.max(...tempos))];
  return fmt(menor.data) === fmt(maior.data) ? fmt(menor.data) : `${fmt(menor.data)} a ${fmt(maior.data)}`;
}

/* ------------------------------------------------------------ a lista no kit e a pagina do processo (04/12/2026) */

/** Os tres numeros que filtram a lista (os cartoes do topo), no endereco como `?situacao=`. */
export type SituacaoFiltro = "parados" | "andaram-hoje" | "nao-lidos";
const SITUACOES_FILTRO: readonly SituacaoFiltro[] = ["parados", "andaram-hoje", "nao-lidos"];

/** Os filtros da lista, no endereco como em Medicoes: ?categoria=, ?situacao=, ?contratante=A;B, ?obra=, ?sem-obra=1. */
export type FiltrosSiga = {
  categoria: Categoria | null; situacao: SituacaoFiltro | null; contratantes: string[]; obra: number | null; semObra: boolean;
};

export function filtrosDaBusca(busca: Record<string, string>): FiltrosSiga {
  const obra = /^[1-9]\d{0,14}$/.test(busca.obra ?? "") ? Number(busca.obra) : null;
  return {
    categoria: categoriaDaBusca(busca),
    situacao: SITUACOES_FILTRO.find(s => s === busca.situacao) ?? null,
    contratantes: (busca.contratante ?? "").split(";").map(c => c.trim()).filter(Boolean),
    obra, semObra: obra === null && busca["sem-obra"] === "1",
  };
}

export function buscaDosFiltros(f: FiltrosSiga): Record<string, string> {
  const b: Record<string, string> = {};
  if (f.categoria) b.categoria = f.categoria;
  if (f.situacao) b.situacao = f.situacao;
  if (f.contratantes.length) b.contratante = f.contratantes.join(";");
  if (f.obra !== null) b.obra = String(f.obra);
  if (f.semObra) b["sem-obra"] = "1";
  return b;
}

/** Quantos filtros o painel "Filtrar" tem ligados (o contador do botao). */
export function filtrosDoPainel(f: FiltrosSiga): number {
  return f.contratantes.length + (f.semObra ? 1 : 0) + (f.obra !== null ? 1 : 0);
}

// NFKD tambem transforma "ª" e "º" em "a" e "o": "7a" acha "7ª Medição" e "1o" acha "1º"
const normalizar = (s: string | null | undefined) => (s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** As unidades dos orgaos que aparecem na lista ("suef ii"), da mais comprida para a mais curta. */
export function unidadesDe(processos: ProcessoSiga[]): string[] {
  return [...new Set(processos.map(p => normalizar(p.orgao_sub)).filter(Boolean))].sort((a, b) => b.length - a.length);
}

/** A busca da lista: obra (nome e numero), unidade do orgao, o que e', nome do robo, complemento, numero do processo e
 *  medicao. Cada palavra precisa aparecer, sem maiuscula nem acento. Quando o texto nomeia uma unidade inteira, vale a
 *  unidade exata (decisao do dono, 03/12/2026): "SUEF II" nao traz os da SUEF III. */
export function casaComTexto(p: ProcessoSiga, texto: string, unidades: string[]): boolean {
  let termo = normalizar(texto).trim();
  if (!termo) return true;
  const un = unidades.find(u => ` ${termo} `.includes(` ${u} `));
  if (un) {
    if (normalizar(p.orgao_sub) !== un) return false;
    termo = ` ${termo} `.replace(` ${un} `, " ").trim();
    if (!termo) return true;
  }
  const campos = [p.obra, p.obra_numero, p.orgao_sub, p.o_que_e, p.nome, p.nome_curto, p.complemento, p.numero, p.medicao_titulo,
    p.medicao_proposta?.titulo].map(normalizar).join(" | ");
  return termo.split(/\s+/).every(pedaco => campos.includes(pedaco));
}

/** O processo esta' no numero (cartao) escolhido? Parados: a leitura critica do servidor (a mesma do numero); hoje: andou
 *  hoje; nao lidos: o robo avisou que nao o leu. */
export function naSituacao(p: ProcessoSiga, s: SituacaoFiltro, robo: Robo): boolean {
  if (s === "parados") return p.situacao_tempo === "critico";
  if (s === "andaram-hoje") return p.hoje > 0;
  return naoLidoDe(robo, p.id) !== null;
}

/** O processo passa nos filtros? `ignorar` tira um deles da conta: a contagem de cada chip e de cada numero recorta pelos
 *  outros filtros. */
export function passaNosFiltros(p: ProcessoSiga, f: FiltrosSiga, texto: string, unidades: string[], robo: Robo,
  ignorar?: "categoria" | "situacao"): boolean {
  if (ignorar !== "categoria" && f.categoria && p.categoria !== f.categoria) return false;
  if (f.contratantes.length || f.semObra) {
    const ok = (p.contrato_id !== null && p.contratante !== null && f.contratantes.includes(p.contratante)) || (f.semObra && p.contrato_id === null);
    if (!ok) return false;
  }
  if (f.obra !== null && p.contrato_id !== f.obra) return false;
  if (!casaComTexto(p, texto, unidades)) return false;
  if (ignorar !== "situacao" && f.situacao && (p.encerrado !== null || !naSituacao(p, f.situacao, robo))) return false;
  return true;
}

/** "1 dia útil", "12 dias úteis". */
export function diasUteis(n: number): string {
  return n === 1 ? "1 dia útil" : `${n.toLocaleString("pt-BR")} dias úteis`;
}

/** O aviso do robo no vocabulario das telas aprovadas: "leitura" no lugar de "rodada" e "leitura automática" no lugar
 *  de "robô". O servidor manda o texto de sempre (outras telas e o e-mail o leem). */
export function textoDoAviso(a: AvisoRobo): string {
  const t = a.texto;
  if (a.tipo === "sem_inicio") return "A leitura automática não foi iniciada. O usuário da leitura automática pode estar desconectado do servidor.";
  if (a.tipo === "disparo") return t.replace(/^O Windows não iniciou o robô:\s*/, "A leitura automática não foi iniciada: ");
  if (a.tipo === "falha") return t.replace(/^A rodada das (\d{2}:\d{2}) falhou:\s*/, "Falha na leitura das $1: ");
  if (a.tipo === "nao_terminou") return t.replace(/^A rodada das/, "A leitura das");
  if (a.tipo === "nao_lido") return t.charAt(0).toUpperCase() + t.slice(1);
  return t;
}

/** Por que a leitura pedida para o processo nao chegou, para depois de ":", ou "" quando o servidor nao sabe. */
export function motivoDaLeituraPerdida(robo: Robo, processoId: number): string {
  const deste = robo.ultima?.nao_lidos.find(n => n.processo_id === processoId)?.motivo;
  const aviso = robo.avisos.find(a => a.tipo === "sem_inicio" || a.tipo === "disparo" || a.tipo === "nao_terminou");
  const texto = (aviso ? textoDoAviso(aviso).split(". ")[0] : robo.ultima?.falha ?? deste ?? "").trim().replace(/\.$/, "");
  return texto.replace(/^[A-ZÀ-Ú](?=[a-zà-ú ])/, c => c.toLowerCase());
}

/** O "nao lido" do processo por extenso ("Não lido às 11:00: a página não abriu"), ou null. */
export function naoLidoPorExtenso(robo: Robo, processoId: number): string | null {
  const resto = naoLidoDe(robo, processoId);
  return resto === null ? null : `Não lido ${resto}`.trim();
}

/** O rotulo de cada motivo de encerramento na lista e na pagina. */
export const ROTULO_ENCERRADO_KIT: Record<MotivoEncerrado, string> = {
  recebida: "Medição recebida", arquivado: "Arquivado", juntado: "Juntado a outro processo", manual: "Encerrado manualmente",
};

// o codigo como o servidor aceita (`siga._CODIGO`): 6 a 20 letras e numeros
const CODIGO = /^[A-Za-z0-9]{6,20}$/;

/** O texto e' o numero do processo ("SINFRA-PRO-2026/55120"), e nao o link nem o codigo. */
export function ehNumeroDeProcesso(texto: string): boolean {
  return /^[A-Z]{2,12}-PRO-\d{4}\s*\/\s*\d{3,6}$/i.test(texto.trim());
}

/** O codigo do processo como o servidor aceita (`siga.extrair_codigo`): o `n=` do link ou o codigo solto. O numero do
 *  processo nao e' codigo: o robo le o processo pelo link, e nao ha' caminho para acompanhar so' pelo numero. */
export function codigoDoLink(texto: string): string | null {
  const s = texto.trim();
  const m = /[?&]n=([^&#\s]*)/.exec(s);
  if (m) {
    let v = m[1];
    try { v = decodeURIComponent(v); } catch { /* fica o texto cru, que o CODIGO recusa se tiver % */ }
    return CODIGO.test(v) ? v : null;
  }
  return CODIGO.test(s) ? s : null;
}

/** O processo da lista que ja' tem esse link ou codigo, para avisar antes de gravar; o numero do processo colado
 *  (que nao se grava) acha o processo pelos digitos do numero inteiro. O servidor confere de novo (409). */
export function jaAcompanhado(texto: string, processos: ProcessoSiga[]): ProcessoSiga | null {
  const codigo = codigoDoLink(texto);
  if (codigo) return processos.find(p => p.codigo !== null && p.codigo.toUpperCase() === codigo.toUpperCase()) ?? null;
  if (!ehNumeroDeProcesso(texto)) return null;
  const digitos = (s: string) => s.replace(/\D/g, "");
  const alvo = texto.trim().split(/-PRO-/i)[0].toUpperCase();
  return processos.find(p => p.numero !== null && p.numero.toUpperCase().startsWith(`${alvo}-PRO-`)
    && digitos(p.numero) === digitos(texto)) ?? null;
}

/* ------------------------------------------------------------ pagina do processo */

/** Uma medicao ligada ao processo, como GET /api/siga/processos/:id a manda: o passo da vez, de quem e' a vez e o
 *  proximo ato (as mesmas leituras da fila das Medicoes) e os outros processos vivos dela. */
export type MedicaoDoProcesso = {
  id: number; contrato_id: number; titulo: string; estado: string; competencia: string | null; passo: number;
  passo_nome: string | null; com_quem: "lotufo" | "faturamento" | "orgao" | null; acao: string | null;
  outros_processos: { id: number; numero: string | null }[];
};

export type ProcessoDetalhe = ProcessoSiga & { medicoes: MedicaoDoProcesso[]; novas: number; protocolo_novo_pendente: boolean };

export type DetalheProcesso = {
  processo: ProcessoDetalhe; lido_em: string | null; atrasado: boolean; robo: Robo; pode_atualizar: boolean; limites: LimitesSiga;
};

/** Uma medicao que a janela "Vincular" oferece (GET /api/siga/obras/:id/medicoes). */
export type MedicaoDaObraSiga = { id: number; titulo: string; competencia: string | null; estado: string; processos: { id: number; numero: string | null }[] };

/** O titulo da pagina: obra e o que e'. O processo de Medicoes sem medicao nao afirma uma medicao: a proposta vai
 *  marcada como tal e, sem ela, "Medição a vincular". Sem obra, o complemento ou o nome que o robo mandou. */
export function tituloDoProcesso(p: ProcessoSiga): string {
  if (p.categoria === "medicoes" && p.medicao_id === null && p.protocolo_id === null) {
    // a obra da proposta vale quando o processo ainda nao tem obra (a proposta vem do nome no SIGA)
    const obra = p.obra || p.medicao_proposta?.obra;
    if (obra) return `${obra} · ${p.medicao_proposta ? `${p.medicao_proposta.titulo} (proposta)` : "Medição a vincular"}`;
  }
  if (p.obra) return `${p.obra} · ${p.o_que_e}`;
  return p.complemento || p.nome || p.numero || p.codigo || "Processo sem nome";
}

export type TomSituacao = "bom" | "ruim" | "alerta" | "neutro";

/** O selo da faixa: o encerramento, ou o tempo sem movimentacao na leitura do servidor (com a regua na dica). */
export function seloDoProcesso(p: ProcessoSiga): { texto: string; tom: TomSituacao; regua: boolean } {
  if (p.encerrado) {
    const texto = { recebida: "Encerrado · medição recebida", arquivado: "Encerrado · arquivado",
      juntado: "Encerrado · juntado a outro processo", manual: "Encerrado manualmente" }[p.encerrado];
    return { texto, tom: "neutro", regua: false };
  }
  if (p.movimentacoes.length === 0) return { texto: "Ainda sem movimentações", tom: "neutro", regua: false };
  if (p.situacao_tempo === "sobrestado") return { texto: "Sobrestado", tom: "neutro", regua: false };
  if (p.hoje > 0) return { texto: "Movimentado hoje", tom: "bom", regua: true };
  const dias = p.dias_sem_movimentacao;
  if (dias === null) return { texto: "Ainda sem movimentações", tom: "neutro", regua: false };
  const tom: TomSituacao = p.situacao_tempo === "critico" ? "ruim" : p.situacao_tempo === "breve" ? "alerta" : "neutro";
  return { texto: dias === 0 ? "Sem movimentação há menos de 1 dia útil" : `Sem movimentação há ${diasUteis(dias)}`, tom, regua: true };
}

/** "COFIN · Fulano" de quem fez e, quando a movimentacao leva a outro setor ou pessoa, para onde foi. */
export function rotaDaMovimentacao(m: Movimentacao): { de: string; para: string | null } {
  const de = setorPessoa(m.cad_lotacao, m.cad_pessoa), para = setorPessoa(m.at_lotacao, m.at_pessoa);
  return { de: de || para, para: de && para && para !== de ? para : null };
}

/** A linha do tempo: por tipo (null = todas) e por texto, cada palavra em evento, setor, pessoa ou documento, em
 *  qualquer ordem. A mais recente primeiro. */
export function filtrarLinhaDoTempo(movs: Movimentacao[], tipo: TipoMovimentacao | null, texto: string): Movimentacao[] {
  const palavras = normalizar(texto).trim().split(/\s+/).filter(Boolean);
  return [...movs]
    .sort((a, b) => Date.parse(b.data) - Date.parse(a.data))
    .filter(m => (tipo === null || m.tipo === tipo)
      && palavras.every(w => normalizar([m.evento, m.cad_lotacao, m.cad_pessoa, m.at_lotacao, m.at_pessoa].join(" ")).includes(w)));
}

const DIAS_DA_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** O rotulo do dia na linha do tempo: "Hoje", "Ontem" ou "27/11/2026 · sexta". `dia` e `hoje` sao "AAAA-MM-DD" locais. */
export function rotuloDoDia(dia: string, hoje: string): string {
  const [a, m, d] = dia.split("-").map(Number);
  const [ha, hm, hd] = hoje.split("-").map(Number);
  const dif = Math.round((Date.UTC(ha, hm - 1, hd) - Date.UTC(a, m - 1, d)) / 86_400_000);
  if (dif === 0) return "Hoje";
  if (dif === 1) return "Ontem";
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${a} · ${DIAS_DA_SEMANA[new Date(Date.UTC(a, m - 1, d)).getUTCDay()]}`;
}

/** O que o SIGA disse no fim do processo arquivado ou juntado, para o aviso do protocolo novo: o numero do processo de
 *  destino da juntada ("Juntado ao SINFRA-PRO-2026/04388. ") ou o texto da ultima movimentacao ("No SIGA: ..."). */
export function fimNoSiga(movs: Movimentacao[]): string {
  const ultima = [...movs].sort((a, b) => Date.parse(b.data) - Date.parse(a.data))[0];
  const fim = ultima ? detalheDoEvento(ultima.evento) : "";
  const destino = /[A-Z]+-PRO-\d{4}\/\d{5}/.exec(fim)?.[0];
  if (destino) return `Juntado ao ${destino}. `;
  return fim ? `No SIGA: ${fim.charAt(0).toUpperCase()}${fim.slice(1)}. ` : "";
}

/** A medicao esta' na Analise do orgao, a' espera do boletim. A revisao por enviar mantem o estado e devolve a vez ao passo 1. */
export function aguardaBoletim(m: MedicaoDoProcesso): boolean {
  return m.estado === "planilha_enviada" && m.passo === 2;
}

/** O passo da medicao com o detalhe do estado, no cartao Processo ("Análise do órgão · aguardando o boletim"). */
export function passoDaMedicao(m: MedicaoDoProcesso): string {
  if (m.estado === "recebida") return "Recebida";
  const detalhe = aguardaBoletim(m) ? " · aguardando o boletim" : m.estado === "boletim_recebido" ? " · boletim registrado" : "";
  return `${m.passo_nome ?? "—"}${detalhe}`;
}

/** A previa do nome na janela de categoria e na de acompanhar: "<obra> · <o que e'>". */
export function previaDoNome(categoria: Categoria | "", obra: string | null, medicao: string | null, complemento: string): string | null {
  const singular: Record<Categoria, string> = { medicoes: "", aditivos: "Aditivo", indenizatorios: "Indenizatório", outros: "" };
  if (!categoria) return null;
  const compl = complemento.trim();
  const oque = categoria === "medicoes" ? medicao : categoria === "outros" ? compl || null : `${singular[categoria]}${compl ? ` ${compl}` : ""}`;
  if (obra) return oque ? `${obra} · ${oque.charAt(0).toUpperCase()}${oque.slice(1)}` : obra;
  return categoria === "outros" ? compl || null : null;
}

// A busca da lista do SIGA quando se saiu dela: a pagina do processo volta para a mesma lista, com os filtros
let ultimaBusca: Record<string, string> = {};
export function guardarBuscaDaLista(busca: Record<string, string>) { ultimaBusca = busca; }
/** Os filtros da lista de onde se veio (o trecho "SIGA" da pagina do processo volta com eles). */
export function buscaDaListaSiga(): Record<string, string> { return ultimaBusca; }

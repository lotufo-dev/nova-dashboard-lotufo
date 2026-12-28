// Regras de APRESENTACAO da pagina da medicao (NAVEGACAO.md › Medicao): funcoes puras sobre o que a API ja
// entrega. Nada aqui decide estado, valor ou prazo — isso mora no servidor.

import { contar } from "./formato";
import { PASSOS } from "./Passos";

export type MarcoProtocolo = { id: number; data: string; numero_oficio: string | null; numero_processo: string | null;
  origem: string; protocolo_id?: number | null };
export type Conferencia = { campo: string; espelho: number | string | null; nota: number | string | null; grau: string };
export type NotaDaMedicao = { nota_id: number; numero: string; serie: string | null; emissao: string | null;
  valor_centavos: number; conferencia?: Conferencia[]; justificativa?: string | null; confirmacao?: string };
export type MedicaoBase = {
  id: number; numero: number; tipo: string; competencia: string; estado: string;
  valor_protocolado_centavos: number | null; valor_atestado_centavos: number | null;
  /** O aprovado que vale em toda tela e soma: no reajuste que o espelho descontou, o descontado, com o sinal (`medicoes.SQL_APROVADO`). */
  aprovado_com_sinal_centavos?: number | null;
  atestado_em: string | null; recebida_em: string | null; nota_emitida_em?: string | null;
  encerrada_por_zero?: boolean;
  final?: number; final_em?: string | null; protocolos: MarcoProtocolo[]; notas?: NotaDaMedicao[];
  // B-02 (10/10/2026): da auditoria, texto pronto do servidor; #290: a linha do boletim traz o id do PDF
  // #627: a assinatura com o PDF assinado traz o id dele
  edicoes_valor?: { data: string; texto: string; boletim_id?: number; assinatura_id?: number; carta_descartada_id?: number; remocao_id?: number; detalhe?: string }[];
  siga_registrado_em?: string | null;                  // issue #328: quando o link do SIGA do envio por fora foi gravado
  planilha_siga?: { data: string; numero: string | null } | null;   // issue #283: nº do SIGA da planilha/carta
};
export type EspelhoResumo = { id: number; numero: number; versao: number; situacao: string; criado_em: string;
  criado_por_nome: string | null; medicoes: { id: number; tipo: string; superado?: boolean }[];
  envio: { enviado_em: string; remetente: string } | null;
  /** #798: o envio ao faturamento feito por fora, registrado na versao (o dia informado, sem hora). */
  envio_externo?: { enviado_em: string } | null };
export type ProtocoloResumo = { id: number; etapa_rotulo: string; numero_oficio: string | null; situacao: string;
  criado_em: string; enviado_em?: string | null; enviado_por?: string | null;
  medicoes: { id: number; titulo: string }[]; pendencias: { codigo: string; mensagem: string }[];
  siga?: { registrado_em: string | null } | null };

/** O comeco do que a medicao mede, como no servidor (`medicoes.inicio_do_periodo`): o periodo quebrado comeca antes do mes da
 *  competencia, e vale o que vem primeiro. */
export function inicioDoPeriodo(m: { competencia: string; periodo_inicio?: string | null }): string {
  const mes = `${m.competencia}-01`, dia = m.periodo_inicio?.slice(0, 10);
  return dia && dia < mes ? dia : mes;
}

// Encerramentos por excecao: nem o atestado muda mais neles (espelha a guarda de medicoes.definir_valor).
export const EXCECOES = ["cancelada", "desistida"];
export const FINAIS = ["recebida", "cancelada", "desistida"];
// Ate' cinco centavos por medicao, no valor cheio, e' arredondamento do orgao e conta como igual (GLOSSARY, "Diferença";
// espelha fechamento.TOLERANCIA_DO_PEDIDO_CENTAVOS).
export const TOLERANCIA_DO_PEDIDO_CENTAVOS = 5;
/** O aprovado menos o solicitado de UMA medicao, zero no arredondamento do orgao; sem um dos dois, nao ha' diferenca. */
export function diferencaDoAprovado(m: Pick<MedicaoBase, "valor_protocolado_centavos" | "valor_atestado_centavos">): number | null {
  if (m.valor_protocolado_centavos === null || m.valor_atestado_centavos === null) return null;
  const d = m.valor_atestado_centavos - m.valor_protocolado_centavos;
  return Math.abs(d) <= TOLERANCIA_DO_PEDIDO_CENTAVOS ? 0 : d;
}
// Estados em que a medicao nasceu no espelho (bloco 2): o valor vem da regra da obra, nao se edita a mao.
export const DO_ESPELHO = ["espelho_gerado", "espelho_enviado"];
// Issue #281: da planilha/carta ao boletim o pedido so' muda por revisao da planilha (espelha
// medicoes.ESTADOS_PLANILHA do servidor, que recusa a edicao avulsa).
export const DA_PLANILHA = ["planilha_gerada", "planilha_enviada", "boletim_recebido"];

// Espelha medicoes.TRANSICOES do servidor, MENOS `protocolada` (exclusividade de POST /protocolo) e MENOS
// `nota_emitida` (fecha pela nota, em api_notas). `nf_emitida` e' legado; fica so' o caminho de saida dele.
export const PROXIMOS: Record<string, string[]> = {
  protocolada: ["recebida", "cancelada", "desistida"],
  nf_emitida: ["recebida", "cancelada", "desistida"],
  prevista: ["cancelada", "desistida"],
  // estados do motor de medicao (#281, #284): encerrados a mao
  planilha_gerada: ["cancelada", "desistida"],
  planilha_enviada: ["cancelada", "desistida"],
  boletim_recebido: ["cancelada", "desistida"],
  espelho_gerado: ["cancelada"],
  espelho_enviado: ["cancelada"],
  nota_emitida: ["cancelada"],
};

const ORDEM_TIPO: Record<string, number> = { execucao: 0, projeto: 1, reajuste: 2 };

/** As medicoes da obra em duas listas (NAVEGACAO.md › Obra): as abertas, que pedem acao, e as anteriores
 *  (recebidas, canceladas e desistidas), cada uma da mais nova para a mais antiga; na mesma competencia, a
 *  de execucao antes da de reajuste. */
export function separarMedicoes<M extends { numero: number; tipo: string; estado: string }>(ms: M[]): { emAndamento: M[]; anteriores: M[] } {
  const ordem = (a: M, b: M) => b.numero - a.numero || (ORDEM_TIPO[a.tipo] ?? 9) - (ORDEM_TIPO[b.tipo] ?? 9);
  return { emAndamento: ms.filter(m => !FINAIS.includes(m.estado)).sort(ordem),
           anteriores: ms.filter(m => FINAIS.includes(m.estado)).sort(ordem) };
}

/** A coluna "Notas" das medicoes da obra: os numeros das notas, que identificam a linha ("NF 1843, 1844"). */
export function resumoNotas(m: MedicaoBase): string {
  const ns = [...new Set((m.notas ?? []).map(n => String(Number(n.numero) || n.numero)))];
  return ns.length === 0 ? "—" : `NF ${ns.join(", ")}`;
}

/** "23ª Medição", "Reajuste da 23ª Medição", "3ª Medição de Projeto" (o mesmo nome do servidor). */
export function tituloMedicao(m: { numero: number; tipo: string }): string {
  if (m.tipo === "reajuste") return `Reajuste da ${m.numero}ª Medição`;
  return `${m.numero}ª Medição${m.tipo === "projeto" ? " de Projeto" : ""}`;
}

// Issue #188: a execucao e o reajuste da mesma competencia, lado a lado na pagina da medicao. O servidor diz se o
// orgao junta os dois no mesmo e-mail (SINFRA, Pref. VG) e qual metade espera a outra; aqui so' o texto.
export type Liberacao = { justificativa: string | null; em: string; por: string | null };
export type Espera = { medicao_id: number; titulo: string; tipo: string; texto: string };
export type Metade = { medicao_id: number; tipo: string; titulo: string; estado: string; faltam: number;
  esperadas: unknown[]; completa: boolean; espera: Espera | null; liberacao: Liberacao | null };
export type ParDaMedicao = { junta: boolean; orgao: string | null; metades: Metade[] };

/** Cabeca do bloco: "Execução · 14ª Medição" / "Reajuste da 14ª Medição". */
export function rotuloDoBloco(m: { numero: number; tipo: string }): string {
  return m.tipo === "execucao" ? `Execução · ${tituloMedicao(m)}` : tituloMedicao(m);
}

/** A metade pronta que espera a outra (so' onde o orgao junta), ou null. */
export function metadeQueEspera(par: ParDaMedicao | null): Metade | null {
  return par?.junta ? par.metades.find(x => x.espera) ?? null : null;
}

// O proximo passo vem do servidor (`medicoes.em_andamento`) e, desde a #653, diz o NOME do passo da barra de passos da
// pagina da medicao (Passos.tsx): o rotulo e' esse nome e a secao e' a ancora do passo (#passo-N).
export function passoDe(proximo: string | null | undefined): { rotulo: string; secao: string } | null {
  if (!proximo) return null;
  const n = (PASSOS as readonly string[]).indexOf(proximo) + 1;
  return { rotulo: proximo, secao: n ? `passo-${n}` : "" };
}

/** Antes do protocolo: a medicao tem "O que falta para protocolar". */
export function antesDoProtocolo(estado: string): boolean {
  return ["prevista", "espelho_gerado", "espelho_enviado", "nota_emitida"].includes(estado);
}

const PROTOCOLADAS = ["protocolada", "nf_emitida", "recebida"];

/** A nota ainda vai ao orgao: a medicao nao foi protocolada nem encerrada. */
export function notaAindaVai(estado: string): boolean {
  return ![...PROTOCOLADAS, "cancelada", "desistida"].includes(estado);
}

/** Depois do protocolo o valor e' o protocolado (congelado no protocolo); antes, o valor da medicao. */
export function rotuloDoValor(estado: string): string {
  return PROTOCOLADAS.includes(estado) ? "protocolado" : "valor da medição";
}

/** Notas que divergem do espelho e ainda nao foram justificadas: o campo, o do espelho e o da nota. */
export function notasDivergentes(m: MedicaoBase): { nota: NotaDaMedicao; diferencas: Conferencia[] }[] {
  return (m.notas ?? [])
    .filter(n => !n.justificativa)
    .map(n => ({ nota: n, diferencas: (n.conferencia ?? []).filter(d => d.grau === "divergente") }))
    .filter(x => x.diferencas.length > 0);
}

/** A medicao que mora o espelho da competencia: a de execucao dele (NAVEGACAO.md: um lar so').
 *  Medicao para a qual o espelho ja foi superado nao e' lar: la ele nao aparece (#208). */
export function larDoEspelho(e: { medicoes: { id: number; tipo: string; superado?: boolean }[] }): number | null {
  const vivas = e.medicoes.filter(x => !x.superado);
  return (vivas.find(x => x.tipo === "execucao") ?? vivas[0])?.id ?? null;
}

/** Protocolos que tocam a medicao. Com varias medicoes, o protocolo mora na primeira; nas outras, resumo. */
export function protocolosDa<P extends ProtocoloResumo>(protocolos: P[], medicaoId: number): { daqui: P[]; deOutra: P[] } {
  const dela = protocolos.filter(p => p.medicoes.some(x => x.id === medicaoId));
  return { daqui: dela.filter(p => p.medicoes[0]?.id === medicaoId), deOutra: dela.filter(p => p.medicoes[0]?.id !== medicaoId) };
}

/** `detalhe`: a observacao digitada no registro, na linha de baixo do evento (#1079) */
export type Evento = { data: string; texto: string; href?: string; detalhe?: string; rotulo?: string };

/** Linha do tempo da medicao, do mais antigo ao mais novo, com quem fez quando a API diz. */
export function eventosDaMedicao(m: MedicaoBase, espelhos: EspelhoResumo[], protocolos: ProtocoloResumo[]): Evento[] {
  const out: Evento[] = [];
  for (const e of espelhos.filter(x => x.medicoes.some(y => y.id === m.id))) {
    const versao = e.versao > 1 ? `, versão ${e.versao}` : "";
    out.push({ data: e.criado_em, texto: `Espelho nº ${e.numero}${versao} gerado${e.criado_por_nome ? ` por ${e.criado_por_nome}` : ""}` });
    if (e.envio) out.push({ data: e.envio.enviado_em, texto: `Espelho enviado ao faturamento por ${e.envio.remetente}` });
  }
  if (m.nota_emitida_em) out.push({ data: m.nota_emitida_em, texto: "Nota emitida" });
  const doSistema = new Set<number>();
  for (const p of protocolos.filter(x => x.medicoes.some(y => y.id === m.id))) {
    const nome = `${p.etapa_rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}`;
    out.push({ data: p.criado_em, texto: `Protocolo criado (${nome})` });
    if (p.enviado_em) {
      doSistema.add(p.id);
      out.push({ data: p.enviado_em, texto: `Protocolo enviado (${nome})${p.enviado_por ? ` por ${p.enviado_por}` : ""}` });
    }
    if (p.siga?.registrado_em) out.push({ data: p.siga.registrado_em, texto: "Processo no SIGA registrado" });
  }
  // o registro do protocolo na medicao repete o envio feito pelo sistema; o de fora aparece sozinho
  for (const p of m.protocolos.filter(x => !x.protocolo_id || !doSistema.has(x.protocolo_id))) {
    out.push({ data: p.data, texto: `Protocolada${p.numero_oficio ? ` · ofício ${p.numero_oficio}` : ""}${p.numero_processo ? ` · processo ${p.numero_processo}` : ""}` });
  }
  if (m.siga_registrado_em) out.push({ data: m.siga_registrado_em, texto: "Processo no SIGA registrado" });
  // issue #283: o nº do SIGA da planilha/carta nao e' protocolo da nota (`protocolos` so' traz o da nota)
  if (m.planilha_siga?.numero) out.push({ data: m.planilha_siga.data, texto: `Nº do SIGA da planilha/carta: ${m.planilha_siga.numero}` });
  if (m.atestado_em) out.push({ data: m.atestado_em, texto: "Atestada pelo órgão" });
  if (m.recebida_em) out.push({ data: m.recebida_em, texto: m.encerrada_por_zero ? "Encerrada sem valor" : "Recebida" });
  if (m.final === 1 && m.final_em) out.push({ data: m.final_em, texto: "Marcada como medição final" });
  // #290: o boletim do orgao liga o PDF dele
  for (const e of m.edicoes_valor ?? []) {
    out.push(e.boletim_id ? { data: e.data, texto: e.texto, href: `/api/medicoes/${m.id}/boletins/${e.boletim_id}` }
      : e.assinatura_id ? { data: e.data, texto: e.texto, href: `/api/medicoes/${m.id}/assinados/${e.assinatura_id}` }
      : e.carta_descartada_id ? { data: e.data, texto: e.texto, href: `/api/protocolos/${e.carta_descartada_id}/assinado${e.remocao_id ? `?remocao=${e.remocao_id}` : ""}`, rotulo: "Ver a carta" }
      : { data: e.data, texto: e.texto, ...(e.detalhe ? { detalhe: e.detalhe } : {}) });
  }
  return out.sort((a, b) => a.data.localeCompare(b.data));
}

/** `nivel` diz o selo do item (D2, D10): nota divergente e documento sem validade sao criticos; documento
 *  vencendo e pendencia do protocolo pedem atencao; o passo do ciclo e' neutro. */
export type NivelFalta = "critico" | "atencao" | "neutro";
export type ItemFalta =
  | { tipo: "passo"; nivel: NivelFalta; texto: string; secao: string }
  | { tipo: "nota"; nivel: NivelFalta; texto: string; secao: string }
  | { tipo: "documento"; nivel: NivelFalta; texto: string; entidadeId: number }
  | { tipo: "protocolo"; nivel: NivelFalta; texto: string; secao: string };

export type ItemChecklist = { entidade_id: number; entidade: string | null; tipo: string; chave: string | null;
  situacao: string; dias: number | null; competencia?: string | null; esperada?: string };

/** "O que falta para protocolar", em toda medicao aberta antes do protocolo, so' com o que a API manda: os
 *  passos do ciclo, as notas que divergem ou faltam, os documentos do checklist e as pendencias do
 *  protocolo que nao sao documento nem nota. `protocolo` nulo = ainda nao criado (a tela oferece criar). */
export function itensOQueFalta(m: MedicaoBase, faltamNotas: number | null, checklist: ItemChecklist[] | null,
                               protocolo: ProtocoloResumo | null): ItemFalta[] {
  const itens: ItemFalta[] = [];
  if (m.estado === "espelho_gerado") itens.push({ tipo: "passo", nivel: "neutro", texto: "Enviar o espelho ao faturamento", secao: "passo-3" });
  const semNotas = ["espelho_gerado", "espelho_enviado"].includes(m.estado);
  if (semNotas || (faltamNotas ?? 0) > 0) {
    const n = faltamNotas ?? 0;
    itens.push({ tipo: "passo", nivel: "neutro", secao: "notas",
      texto: n > 0 ? `Anexar as notas (${n === 1 ? "falta 1" : `faltam ${n}`})` : "Anexar as notas" });
  }
  for (const { nota, diferencas } of notasDivergentes(m)) {
    // tributos em sigla (ISS, IRRF); o liquido conferido desde a PR #97 com o nome por extenso
    const d = diferencas.map(x => `${x.campo === "liquido" ? "Líquido" : x.campo.toUpperCase()} ${valorTexto(x.espelho)} no espelho e ${valorTexto(x.nota)} na nota`).join("; ");
    itens.push({ tipo: "nota", nivel: "critico", secao: "notas", texto: `Nota ${Number(nota.numero) || nota.numero} diverge do espelho: ${d}` });
  }
  for (const i of (checklist ?? []).filter(x => x.situacao === "pendente" || x.situacao === "vencendo")) {
    const quem = i.entidade ?? "Empresa";
    // a competencia da regularidade e' a exigida HOJE pelo servidor (nao a da medicao): o texto diz isso
    const o_que = i.chave === "regularidade" ? `regularidade exigida hoje${i.esperada ? ` (${competencia(i.esperada)})` : ""}` : i.tipo;
    // "sem validade hoje": o mesmo texto das pendencias do protocolo e do registro de protocolo feito fora
    const quando = i.situacao === "vencendo" ? (i.dias === null ? "vence em breve" : i.dias <= 0 ? "vence hoje" : `vence em ${contar(i.dias, "dia", "dias")}`) : "sem validade hoje";
    itens.push({ tipo: "documento", nivel: i.situacao === "vencendo" ? "atencao" : "critico", entidadeId: i.entidade_id, texto: `${quem}: ${o_que} · ${quando}` });
  }
  if (protocolo) {
    const jaDitas = new Set(["certidao", "regularidade", ...(itens.some(x => "secao" in x && x.secao === "notas") ? ["sem_nota"] : [])]);
    for (const p of protocolo.pendencias.filter(x => !jaDitas.has(x.codigo))) {
      itens.push({ tipo: "protocolo", nivel: p.codigo === "certidao" ? "critico" : "atencao", secao: "protocolo", texto: p.mensagem });
    }
  }
  return itens;
}

function valorTexto(v: number | string | null): string {
  if (v === null) return "—";
  if (typeof v === "number") return (v / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  return v;
}

function competencia(aaaamm: string): string {
  const m = aaaamm.match(/^(\d{4})-(\d{2})/);
  return m ? `${m[2]}/${m[1]}` : aaaamm;
}

/** O aprovado que a tela mostra e soma. O gravado (`valor_atestado_centavos`) fica para corrigi-lo e para aceitar a diferenca. */
export const aprovadoDe = (m: Pick<MedicaoBase, "valor_atestado_centavos" | "aprovado_com_sinal_centavos">) => m.aprovado_com_sinal_centavos ?? m.valor_atestado_centavos;

/** O reajuste de pedido negativo desconta na nota da medicao (#589): nao recebe boletim (o servidor tambem recusa), porque o
 *  aprovado nao tem sinal e o desconto viraria cobranca. */
export const descontaNaNota = (m: { tipo: string; valor_protocolado_centavos: number | null }) => m.tipo === "reajuste" && (m.valor_protocolado_centavos ?? 0) < 0;
/** O pedido foi positivo e o orgao aprovou negativo: o servidor recusa com a mesma frase. */
export const APROVADO_NEGATIVO = "Reajuste aprovado com valor negativo não vira boletim, porque é descontado na nota da medição. "
  + "Gere o espelho com a medição e o reajuste juntos, digitando o reajuste com o sinal de menos.";

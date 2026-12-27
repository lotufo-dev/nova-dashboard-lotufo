import { contratanteDaObra, nomeDaObra, posicaoDe, type ObraLista } from "./listaObras";
import { andamento } from "./valores";

// As contas puras da lista de Obras no kit (prototipo aprovado prototipos/obras/final-kit, 03/12/2026; decisoes do dono
// da tela, de 1 a 15): o recorte (contratante, situacao, farol, prazo, busca), a ordem (por contratante em grupos, ou o
// ranking por andamento, saldo, em aberto ou fim da execucao), os numeros da faixa e o CSV. Tudo NA COTA da Lotufo, com
// os numeros prontos do servidor (`/api/contratos` e `/api/diretoria`); a tela nao refaz conta de dinheiro.

export type Situacao = "andamento" | "paralisadas" | "encerramento" | "encerradas" | "todas";
export type FiltroFarol = "" | "com" | "critico" | "acao" | "atencao" | "sem";
export type Termina = "" | "90" | "180";
export type Ordem = "contratante" | "vigente" | "medido" | "andamento" | "saldo" | "aberto" | "fim";

export const NOMES_SITUACAO: Record<Situacao, string> = {
  andamento: "Em andamento", paralisadas: "Paralisadas", encerramento: "Em encerramento", encerradas: "Encerradas", todas: "Todas",
};
export const NOMES_FAROL: Record<FiltroFarol, string> = { "": "Todos", com: "Com aviso", critico: "Crítico", acao: "Ação", atencao: "Atenção", sem: "Sem aviso" };
export const NOMES_TERMINA: Record<Termina, string> = { "": "Qualquer prazo", "90": "Até 90 dias (inclui vencidas)", "180": "Até 6 meses (inclui vencidas)" };
export const NOMES_ORDEM: Record<Ordem, string> = {
  contratante: "Por contratante", vigente: "Valor vigente", medido: "Medido", andamento: "Andamento", saldo: "Saldo a executar", aberto: "Em aberto", fim: "Fim da execução",
};

/** O estado do endereco (`/obras?contratante=sinfra&situacao=todas&farol=critico&termina=90&q=ponte&ordem=andamento`). */
export type Recorte = { contratante: string; situacao: Situacao; farol: FiltroFarol; termina: Termina; q: string; ordem: Ordem };
export const RECORTE_PADRAO: Recorte = { contratante: "", situacao: "andamento", farol: "", termina: "", q: "", ordem: "contratante" };

const um = <T extends string>(v: string | undefined, nomes: Record<T, string>, padrao: T): T =>
  v !== undefined && Object.prototype.hasOwnProperty.call(nomes, v) ? v as T : padrao;

/** O recorte que o endereco pede; valor desconhecido volta ao padrao. */
export function recorteDaBusca(busca: Record<string, string>): Recorte {
  return {
    contratante: busca.contratante ?? "",
    situacao: um(busca.situacao, NOMES_SITUACAO, "andamento"),
    farol: um(busca.farol, NOMES_FAROL, ""),
    termina: um(busca.termina, NOMES_TERMINA, ""),
    q: busca.q ?? "",
    ordem: um(busca.ordem, NOMES_ORDEM, "contratante"),
  };
}

/** O que muda no endereco: so' o que difere do padrao fica nele. */
export function buscaDoRecorte(r: Partial<Recorte>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(r) as [keyof Recorte, string][]) out[k] = v === RECORTE_PADRAO[k] ? null : v;
  return out;
}

/** O farol da obra pelo painel da diretoria: os avisos da diretoria e os de operacao do contrato (decisao 7). */
export type FarolObra = "vermelho" | "acao" | "atencao" | "verde";
export type MotivoFarol = { tipo: string; nivel: string; texto: string };
export type FarolDaObra = { farol: FarolObra; motivos: MotivoFarol[] };
export const NIVEL_DO_FAROL: Record<FarolObra, FiltroFarol> = { vermelho: "critico", acao: "acao", atencao: "atencao", verde: "sem" };

export type Estado = "ativa" | "paralisada" | "encerramento" | "encerrada" | "rescindida";

export function estadoDe(o: ObraLista): Estado {
  if (o.estado === "rescindido") return "rescindida";
  if (o.estado === "encerrado") return "encerrada";
  if (o.encerramento_iniciado_em) return "encerramento";
  if (o.estado === "suspenso" || o.paralisada_desde) return "paralisada";
  return "ativa";
}

export function naSituacao(o: ObraLista, s: Situacao): boolean {
  const e = estadoDe(o);
  return s === "todas" ? true : s === "andamento" ? e !== "encerrada" && e !== "rescindida"
    : s === "paralisadas" ? e === "paralisada" : s === "encerramento" ? e === "encerramento" : e === "encerrada";
}

export const paraBusca = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A busca da tabela acha pelo nº, pelo nome, pelo instrumento, pelo contratante, pela unidade e pela empresa. */
export function casaBusca(o: ObraLista, q: string, empresa?: string): boolean {
  if (!q.trim()) return true;
  const texto = paraBusca([nomeDaObra(o), o.obra_numero ?? "", o.numero_instrumento, o.orgao, contratanteDaObra(o), o.orgao_sub ?? "", empresa ?? ""].join(" "));
  return paraBusca(q).trim().split(/\s+/).every(p => texto.includes(p));
}

export function casaFarol(f: FarolDaObra | undefined, filtro: FiltroFarol): boolean {
  if (!filtro) return true;
  const nivel = f ? NIVEL_DO_FAROL[f.farol] : "sem";
  return filtro === "com" ? nivel !== "sem" : nivel === filtro;
}

/** Dias ate' o prazo que conta para "Termina em": a paralisada, pela vigencia; as demais, o que vence primeiro. */
export function diasAteOFim(o: ObraLista): number | null {
  const e = estadoDe(o);
  if (e === "encerrada" || e === "rescindida") return null;
  const ex = o.dias_execucao ?? null, vi = o.dias_vigencia ?? null;
  if (e === "paralisada") return vi;
  return ex === null ? vi : vi === null ? ex : Math.min(ex, vi);
}

export function casaTermina(o: ObraLista, t: Termina): boolean {
  if (!t) return true;
  const d = diasAteOFim(o);
  return d !== null && d <= (t === "90" ? 90 : 182);
}

export const emAbertoDe = (o: ObraLista): number | null => posicaoDe(o).em_aberto_centavos ?? null;

/** A faixa do ranking por andamento (decisao 5): paralisadas e de execucao vencida no alto; depois as com leitura; as
 *  fora do criterio de ritmo (prazo no fim, prorrogacao pedida, sem medicao recente); por ultimo as sem leitura. */
export function faixaDoRanking(o: ObraLista): -1 | 0 | 1 | 2 {
  const e = estadoDe(o);
  if (e === "paralisada" || (e !== "encerrada" && e !== "rescindida" && (o.dias_execucao ?? 0) < 0)) return -1;
  if (andamento(o.andamento?.leitura)) return 0;
  return o.andamento?.leitura?.motivo ? 1 : 2;
}

export const RANKING: Record<-1 | 0 | 1 | 2, (n: number) => string> = {
  [-1]: n => `Paralisadas ou com execução vencida (${n})`,
  0: n => `Com leitura de andamento (${n}): do menor para o maior % do necessário`,
  1: n => `Fora do critério de ritmo (${n}): prazo no fim, prorrogação solicitada ou sem medição recente`,
  2: n => `Sem leitura de andamento (${n}): em encerramento, sem medição ou sem cronograma`,
};

const porNome = (a: ObraLista, b: ObraLista) => nomeDaObra(a).localeCompare(nomeDaObra(b), "pt-BR");

/** A data que a ordem "Fim da execucao" usa: a paralisada entra pela vigencia (decisao 5); so' a encerrada vai para o fim. */
const fimParaOrdem = (o: ObraLista) => (estadoDe(o) === "paralisada" ? o.vigencia_fim_vigente : o.execucao_fim_vigente) ?? "9999";

export function ordenar(obras: ObraLista[], ordem: Ordem): ObraLista[] {
  const l = [...obras];
  if (ordem === "andamento") {
    const pct = (o: ObraLista) => andamento(o.andamento?.leitura)?.pct ?? 0;
    return l.sort((a, b) => {
      const fa = faixaDoRanking(a), fb = faixaDoRanking(b);
      if (fa !== fb) return fa - fb;
      if (fa === 0) return pct(a) - pct(b) || porNome(a, b);
      if (fa === -1) return (diasAteOFim(a) ?? 0) - (diasAteOFim(b) ?? 0) || porNome(a, b);
      return porNome(a, b);
    });
  }
  if (ordem === "vigente") return l.sort((a, b) => posicaoDe(b).vigente_centavos - posicaoDe(a).vigente_centavos || porNome(a, b));
  if (ordem === "medido") return l.sort((a, b) => posicaoDe(b).medido_centavos - posicaoDe(a).medido_centavos || porNome(a, b));
  if (ordem === "saldo") return l.sort((a, b) => posicaoDe(b).saldo_centavos - posicaoDe(a).saldo_centavos || porNome(a, b));
  if (ordem === "aberto") return l.sort((a, b) => (emAbertoDe(b) ?? 0) - (emAbertoDe(a) ?? 0) || porNome(a, b));
  if (ordem === "fim") {
    const fora = (o: ObraLista) => (estadoDe(o) === "encerrada" || estadoDe(o) === "rescindida" ? 1 : 0);
    return l.sort((a, b) => fora(a) - fora(b) || fimParaOrdem(a).localeCompare(fimParaOrdem(b)) || porNome(a, b));
  }
  return l.sort(porNome);
}

/** Os numeros de um conjunto de obras, na cota: vigente, medido, saldo, em aberto (nulo sem liberacao), o medido da
 *  competencia com "N de M obras medidas" (decisao 1) e as obras abaixo do ritmo entre as que tem leitura. */
export type NumerosCarteira = {
  vigente: number; medido: number; saldo: number; emAberto: number | null;
  mes: { competencia: string; valor: number; referencia: string | null; valorReferencia: number | null; medidas: number; esperadas: number } | null;
  comLeitura: number; abaixo: number; semLeitura: number;
};

export function numerosDe(obras: ObraLista[]): NumerosCarteira {
  const n: NumerosCarteira = { vigente: 0, medido: 0, saldo: 0, emAberto: null, mes: null, comLeitura: 0, abaixo: 0, semLeitura: 0 };
  for (const o of obras) {
    const p = posicaoDe(o);
    n.vigente += p.vigente_centavos; n.medido += p.medido_centavos; n.saldo += p.saldo_centavos;
    const ea = emAbertoDe(o);
    if (ea !== null) n.emAberto = (n.emAberto ?? 0) + ea;
    const ativa = naSituacao(o, "andamento");
    // a obra encerrada que mediu na competencia tambem conta, como na Início e no Fechamento
    const mm = o.medido_mes;
    if (mm) {
      n.mes ??= { competencia: mm.competencia, valor: 0, referencia: mm.referencia_competencia, valorReferencia: mm.referencia_competencia ? 0 : null, medidas: 0, esperadas: 0 };
      n.mes.valor += mm.valor_centavos;
      if (n.mes.valorReferencia !== null) n.mes.valorReferencia += mm.referencia_centavos ?? 0;
      if (mm.esperada) { n.mes.esperadas += 1; if (mm.medida) n.mes.medidas += 1; }
    }
    if (!ativa) continue;
    const a = andamento(o.andamento?.leitura);
    if (a) { n.comLeitura += 1; if (a.leitura === "devagar") n.abaixo += 1; } else n.semLeitura += 1;
  }
  return n;
}

/** O valor de carteira abreviado (decisao 2): "R$ 125,0 mi", "R$ 1,51 bi", "R$ 931 mil"; o exato vai na dica. */
export function curto(centavos: number): string {
  const v = centavos / 100, a = Math.abs(v), s = v < 0 ? "−" : "";
  const n = (x: number, d: number) => x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
  if (a >= 1e9) return `${s}R$ ${n(Math.floor(a / 1e7) / 100, 2)} bi`;
  if (a >= 1e6) return `${s}R$ ${n(Math.round(a / 1e5) / 10, 1)} mi`;
  if (a >= 1e3) return `${s}R$ ${n(Math.round(a / 1e3), 0)} mil`;
  return `${s}R$ ${n(a, 0)}`;
}

/** A palavra do andamento na escala aprovada (decisao 6 e dúvida geral 7). */
export const PALAVRA_ANDAMENTO = { devagar: "Abaixo do ritmo", atencao: "Próxima do ritmo", adiantada: "Adiantada" } as const;

// ------------------------------------------------------------------------------------------------------------- CSV

const celula = (v: string | number) => {
  if (typeof v === "number") return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
  // texto que comeca por sinal de formula vira texto na planilha
  const t = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** O CSV da tabela como ela esta' (decisao 13), na cota, em reais com virgula e separado por ponto e virgula. Sem os
 *  `farois` (a leitura falhou), as duas colunas dizem isso: em branco e' a obra sem aviso. */
export function csvDasObras(obras: ObraLista[], farois: ReadonlyMap<number, FarolDaObra> | null): string {
  const cab = ["Contratante", "Nº", "Obra", "Situação", "Fim da execução", "Valor vigente (R$)", "Medido (R$)", "Executado (%)",
    "Saldo a executar (R$)", "Andamento", "Em aberto (R$)", "Farol", "Aviso"];
  const linhas = obras.map(o => {
    const p = posicaoDe(o), a = andamento(o.andamento?.leitura), f = farois?.get(o.id), ea = emAbertoDe(o);
    const pct = p.vigente_centavos > 0 ? Math.floor((p.medido_centavos * 100) / p.vigente_centavos) : "";
    return [contratanteDaObra(o), o.obra_numero ?? "", nomeDaObra(o), NOME_DO_ESTADO[estadoDe(o)], o.execucao_fim_vigente ?? "",
      p.vigente_centavos / 100, p.medido_centavos / 100, pct === "" ? "" : String(pct), p.saldo_centavos / 100,
      a ? `${PALAVRA_ANDAMENTO[a.leitura]} · ${a.pct}%` : "", ea === null ? "" : ea / 100,
      ...(farois ? [f && f.farol !== "verde" ? NOMES_FAROL[NIVEL_DO_FAROL[f.farol]] : "", f?.motivos[0]?.texto ?? ""]
        : ["não carregado", "não carregado"])].map(celula).join(";");
  });
  return `﻿${[cab.join(";"), ...linhas].join("\r\n")}\r\n`;
}

export const NOME_DO_ESTADO: Record<Estado, string> = {
  ativa: "Em andamento", paralisada: "Paralisada", encerramento: "Em encerramento", encerrada: "Encerrada", rescindida: "Rescindida",
};

/** O nome do arquivo diz o recorte: "obras-sinfra-criticas-2026-12-04.csv". */
export function nomeDoCsv(r: Recorte, hoje: string): string {
  const partes = ["obras", r.contratante, r.situacao !== "andamento" ? r.situacao : "", r.farol ? paraBusca(NOMES_FAROL[r.farol]).replace(/\s+/g, "-") : "",
    r.termina ? `ate-${r.termina}-dias` : "", hoje];
  return `${partes.filter(Boolean).join("-")}.csv`;
}

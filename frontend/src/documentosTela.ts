// Regras de apresentacao da tela Documentos no kit (prototipo aprovado de 03/12/2026, docs/adr/0028): funcoes puras
// sobre /api/documentos. A situacao de cada certidao (em dia, vencendo, vencida, faltando, a renovar) e' do servidor;
// aqui so' se filtra, conta, agrupa e escreve. Substitui matriz.ts, das paginas de antes.
import { fmtDataPura } from "./tempo";

// ------------------------------------------------------------------------------------------------------------ tipos

export type CertidaoDoc = { id: number; emissao: string; validade: string; natureza: string | null;
  leitura?: string | null };    // "manual" = dados informados manualmente (A-19; decisao 7 do dono, 03/12/2026)
export type LinhaCertidao = {
  tipo_id: number; chave: string; tipo: string; link_emissao: string | null; exigida: boolean;
  situacao: "ok" | "vencendo" | "vencida" | "faltando" | "nao_se_aplica"; dias: number | null;
  certidao: CertidaoDoc | null;
  // #658: do servidor. `renovar` = vencida, sem registro ou vence ate' o proximo protocolo previsto de uma obra que a
  // exige; `proximo_protocolo` = a data do primeiro protocolo que ela trava.
  renovar?: boolean; proximo_protocolo?: string | null;
};
export type RenovarDoc = {
  entidade_id: number; entidade: string; tipo_id: number; chave: string; tipo: string; link_emissao: string | null;
  situacao: LinhaCertidao["situacao"]; dias: number | null; validade: string | null; certidao_id: number | null;
  proximo_protocolo: string | null;
};
export type RegularidadeDoc = { situacao: "ok" | "atrasada" | "faltando"; competencia: string | null; esperada: string };
export type Garantia = { apolice: string | null; vigencia_fim: string; dias: number; origem: "contrato" | "endosso";
  situacao: "ok" | "vencendo" | "vencida" | "baixada"; baixada?: boolean };
export type ObraDoc = {
  contrato_id: number; obra: string; obra_numero?: string | null; entidade_id?: number; garantia: Garantia | null;
  orgao?: string; tipo_contratante?: string;      // #651: "PRIVADO" vai para o grupo "Privados"
  cobre_execucao?: { cobre: boolean | null; ate: string | null }; art?: string | null; cno?: string | null;
  apolice?: string | null; apolice_arquivo?: boolean; cno_arquivo?: boolean;
};
export type EmpresaDoc = {
  entidade_id: number; entidade: string; cnpj: string; papel: string; certidoes: LinhaCertidao[];
  regularidade_exigida: boolean; regularidade: RegularidadeDoc | null;
  obras?: { contrato_id: number; obra: string; obra_numero?: string | null }[];
  consorciadas?: number[]; consorcios?: number[];
  regularidades_anexadas?: { id: number; competencia: string; anexada_em: string }[];
  primeira_regularidade?: string | null;
  proximo_protocolo?: string | null;
};
/** O numero "Cobrança automática": a ultima cobranca que saiu e se a de hoje nao saiu (cobranca_certidoes.situacao). */
export type CobrancaDoc = { ultima: string | null; certidoes: number; para: string[]; nao_enviada_hoje: boolean;
                             // quando comecou a cobranca que ninguem confirmou (o e-mail pode nao ter saido)
                             nao_confirmada?: string | null };
export type Painel = {
  hoje: string; empresas: EmpresaDoc[]; contratos?: ObraDoc[]; renovar_agora?: RenovarDoc[]; cobranca?: CobrancaDoc | null;
};

export const NOME_CURTO: Record<string, string> = {
  federal: "Federal", estadual: "Estadual", municipal: "Municipal", municipal_vg: "Municipal VG", fgts: "FGTS", trabalhista: "Trabalhista", falencia: "Falência",
};
/** Quem emite cada certidao, em cinza ao lado do nome. */
export const EMISSOR: Record<string, string> = {
  federal: "RFB/PGFN", estadual: "SEFAZ/PGE-MT", municipal: "Cuiabá", municipal_vg: "Várzea Grande", fgts: "CRF", trabalhista: "CNDT", falencia: "TJMT",
};
/** A ordem fixa das certidoes no grupo da empresa. */
export const ORDEM_CERTIDOES = ["federal", "estadual", "municipal", "municipal_vg", "fgts", "trabalhista", "falencia"];

// ----------------------------------------------------------------------------------------------------------- datas

const MS_DIA = 864e5;
const utc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
/** Dias de `de` ate' `ate` (datas puras). */
export const diasEntre = (de: string, ate: string) => Math.round((utc(ate) - utc(de)) / MS_DIA);
export const somarDias = (iso: string, n: number) => new Date(utc(iso) + n * MS_DIA).toISOString().slice(0, 10);
/** "dd/mm" (datas puras). */
export const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const dataBR = fmtDataPura;

// --------------------------------------------------------------------------------------------------------- empresas

export const ORDEM_PAPEL: Record<string, number> = { lotufo: 0, consorcio: 1, consorciada: 2 };
const PAPEL: Record<string, string> = { lotufo: "própria", consorcio: "consórcio" };

/** O papel da empresa na linha dela: "própria", "consórcio" ou "consorciada de <consórcio>". */
export function papelDe(e: EmpresaDoc, empresas: EmpresaDoc[]): string {
  if (e.papel !== "consorciada") return PAPEL[e.papel] ?? e.papel;
  const c = empresas.find(x => x.entidade_id === (e.consorcios ?? [])[0]);
  return c ? `consorciada de ${c.entidade}` : "consorciada";
}

/** As empresas do filtro: todas, ou a escolhida (o consórcio traz as consorciadas), na ordem do servidor. */
export function empresasDoFiltro(empresas: EmpresaDoc[], empresa: EmpresaDoc | null): EmpresaDoc[] {
  if (!empresa) return empresas;
  const ids = new Set([empresa.entidade_id, ...(empresa.papel === "consorcio" ? empresa.consorciadas ?? [] : [])]);
  return empresas.filter(e => ids.has(e.entidade_id));
}

// ------------------------------------------------------------------------------------------------------- certidoes

export type Categoria = "renovar" | "30dias" | "emdia";
export type TomDoc = "bom" | "ruim" | "alerta" | "neutro" | "info";
export type IconeDoc = "erro" | "relogio" | "visto" | "ban" | "alerta";
export type SituacaoLinha = {
  cat: Categoria | null; tom: TomDoc; texto: string; icone: IconeDoc | null; grave: boolean;
  tipoRenovar?: "vencida" | "hoje" | "semRegistro" | "antes";
};

/** A situacao da linha como a tela a diz (selo, tom, numero em que entra). Nao exigida e "não se aplica" nao entram em
 *  numero nenhum. A renovar segue o servidor (`renovar`); a vencida e a sem registro sempre travam. */
export function situacaoLinha(l: LinhaCertidao): SituacaoLinha {
  if (l.situacao === "nao_se_aplica") return { cat: null, tom: "neutro", texto: "Não se aplica", icone: "ban", grave: false };
  if (!l.exigida) return { cat: null, tom: "neutro", texto: "Não exigida", icone: null, grave: false };
  if (l.situacao === "faltando") return { cat: "renovar", tom: "ruim", texto: "Sem registro", icone: "erro", grave: true, tipoRenovar: "semRegistro" };
  if (l.situacao === "vencida") return { cat: "renovar", tom: "ruim", texto: "Vencida", icone: "erro", grave: true, tipoRenovar: "vencida" };
  const n = l.dias ?? 0;
  const renovar = !!l.renovar;
  const base = n === 0 ? { tom: "ruim" as const, texto: "Vence hoje", icone: "erro" as const }
    : n === 1 ? { tom: "alerta" as const, texto: "Vence amanhã", icone: "relogio" as const }
    : n <= 30 ? { tom: "alerta" as const, texto: `Vence em ${n} dias`, icone: "relogio" as const }
    : { tom: "bom" as const, texto: "Em dia", icone: "visto" as const };
  if (renovar || n === 0) return { cat: "renovar", ...base, grave: n === 0, tipoRenovar: n === 0 ? "hoje" : "antes" };
  return { cat: n <= 30 ? "30dias" : "emdia", ...base, grave: false };
}

/** A linha aparece na tela: exigida, "não se aplica" declarada, ou nao exigida com PDF. */
export const visivel = (l: LinhaCertidao) => l.exigida || l.situacao === "nao_se_aplica" || (!l.exigida && !!l.certidao);

export function certidoesOrdenadas(e: EmpresaDoc): LinhaCertidao[] {
  const pos = (c: string) => { const i = ORDEM_CERTIDOES.indexOf(c); return i < 0 ? 99 : i; };
  return [...e.certidoes].sort((a, b) => pos(a.chave) - pos(b.chave));
}

export type NumerosCertidoes = {
  renovar: number; "30dias": number; emdia: number; grave: boolean; linhas: number; exigidas: number;
  vencidas: number; hoje: number; semRegistro: number;
};

export function numeros(empresas: EmpresaDoc[]): NumerosCertidoes {
  const r: NumerosCertidoes = { renovar: 0, "30dias": 0, emdia: 0, grave: false, linhas: 0, exigidas: 0, vencidas: 0, hoje: 0, semRegistro: 0 };
  for (const e of empresas) for (const l of e.certidoes) {
    if (!visivel(l)) continue;
    r.linhas += 1;
    const s = situacaoLinha(l);
    if (!s.cat) continue;
    r[s.cat] += 1;
    if (s.cat === "renovar") {
      if (s.grave) r.grave = true;
      if (s.tipoRenovar === "vencida") r.vencidas += 1;
      else if (s.tipoRenovar === "hoje") r.hoje += 1;
      else if (s.tipoRenovar === "semRegistro") r.semRegistro += 1;
    }
  }
  r.exigidas = r.renovar + r["30dias"] + r.emdia;
  return r;
}

/** "4 vencidas · 1 vence hoje · 2 sem registro · 8 até o protocolo". */
export function quebraRenovar(n: NumerosCertidoes): string {
  const antes = n.renovar - n.vencidas - n.hoje - n.semRegistro;
  const p: string[] = [];
  if (n.vencidas) p.push(`${n.vencidas} ${n.vencidas > 1 ? "vencidas" : "vencida"}`);
  if (n.hoje) p.push(`${n.hoje} ${n.hoje > 1 ? "vencem" : "vence"} hoje`);
  if (n.semRegistro) p.push(`${n.semRegistro} sem registro`);
  if (antes) p.push(`${antes} até o protocolo`);
  return p.join(" · ");
}

export type FiltroSituacao = Categoria | "todas";
export const SITUACOES: readonly FiltroSituacao[] = ["renovar", "30dias", "emdia", "todas"];

/** O numero que filtra a tabela: o da busca (?situacao=), ou "A renovar agora" quando ha' o que renovar e nenhuma empresa
 *  escolhida. `null` = todas. */
export function situacaoEfetiva(busca: string | undefined, temEmpresa: boolean, n: NumerosCertidoes): Categoria | null {
  if (busca && (SITUACOES as readonly string[]).includes(busca)) return busca === "todas" ? null : busca as Categoria;
  return !temEmpresa && n.renovar > 0 ? "renovar" : null;
}

/** #983 (dono, 07/12/2026): a cor do vencimento e' fixa para todas as certidoes, pelo prazo da mais curta (FGTS, 29
 *  dias): amarelo com 7 dias ou menos; vermelho vencida, vence hoje ou sem registro; o resto sem cor. A cor nao segue
 *  o "a renovar" (protocolo): a certidao que trava o protocolo aparece na faixa do alto e no numero A renovar agora. */
export const DIAS_AVISO_VENCIMENTO = 7;

export function vencimentoDaLinha(l: LinhaCertidao, hoje: string): { tom: "ruim" | "alerta" | null; texto: string } {
  if (l.situacao === "nao_se_aplica") return { tom: null, texto: "Não se aplica" };
  if (!l.exigida) return { tom: null, texto: "Não exigida" };
  if (l.situacao === "faltando") return { tom: "ruim", texto: "Sem registro" };
  if (l.situacao === "vencida") {
    const n = l.certidao ? Math.round((utc(hoje) - utc(l.certidao.validade.slice(0, 10))) / MS_DIA) : 0;
    return { tom: "ruim", texto: n > 0 ? `Vencida há ${n} ${n > 1 ? "dias" : "dia"}` : "Vencida" };
  }
  if (l.dias === null) return { tom: null, texto: "—" };
  const n = l.dias;
  if (n <= 0) return { tom: "ruim", texto: "Vence hoje" };
  const texto = n === 1 ? "Vence amanhã" : `Vence em ${n} dias`;
  return { tom: n <= DIAS_AVISO_VENCIMENTO ? "alerta" : null, texto };
}

/** A coluna Situação (#983): o efeito da certidao. */
export function naturezaDe(c: CertidaoDoc | null): string | null {
  if (!c?.natureza) return null;
  return c.natureza === "positiva_efeito_negativa" ? "Positiva com efeito de negativa"
    : c.natureza === "negativa" ? "Negativa" : c.natureza === "positiva" ? "Positiva" : null;
}

export const chaveLinha = (entidadeId: number, chave: string) => `${entidadeId}-${chave}`;

/** O protocolo previsto hoje (ou, se nao houver, amanhã) com certidao a renovar: as empresas e os tipos. */
export function protocoloProximo(empresas: EmpresaDoc[], hoje: string):
  { quando: "hoje" | "amanhã"; lista: { e: EmpresaDoc; tipos: string[]; linhas: LinhaCertidao[] }[] } | null {
  for (const [alvo, quando] of [[hoje, "hoje"], [somarDias(hoje, 1), "amanhã"]] as const) {
    const lista = empresas.map(e => {
      const linhas = certidoesOrdenadas(e).filter(l => visivel(l) && situacaoLinha(l).cat === "renovar" && l.proximo_protocolo === alvo);
      return { e, linhas, tipos: linhas.map(l => NOME_CURTO[l.chave] ?? l.tipo) };
    }).filter(x => x.tipos.length);
    if (lista.length) return { quando, lista };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------------ cobranca

/** O valor e o apoio do numero "Cobrança automática". `null` quando nao ha' o que mostrar (nunca houve cobranca). */
export function textoCobranca(c: CobrancaDoc | null | undefined, hoje: string, aRenovar: number):
  { falha: boolean; valor: string; apoio: string; titulo?: string; leitor?: string } | null {
  if (!c) return null;
  const quando = (iso: string) => `${iso.slice(0, 10) === hoje ? "hoje" : ddmm(iso.slice(0, 10))} às ${iso.slice(11, 16)}`;
  if (c.nao_enviada_hoje) {
    const partes = [c.ultima ? `última em ${quando(c.ultima)}` : "nenhuma enviada antes"];
    if (aRenovar) partes.push(`${aRenovar} a renovar ${aRenovar > 1 ? "não foram cobradas" : "não foi cobrada"} hoje`);
    return { falha: true, valor: "Não enviada hoje", apoio: partes.join(" · ") };
  }
  if (c.nao_confirmada) {
    const dia = c.nao_confirmada.slice(0, 10);
    return { falha: true, valor: dia === hoje ? "Não confirmada hoje" : `Não confirmada em ${ddmm(dia)}`,
             apoio: [`o e-mail das ${c.nao_confirmada.slice(11, 16)} pode não ter saído`, c.ultima ? `última em ${quando(c.ultima)}` : ""].filter(Boolean).join(" · ") };
  }
  if (!c.ultima) return null;
  const v = quando(c.ultima);
  const lista = c.para.length > 1 ? `${c.para.slice(0, -1).join(", ")} e ${c.para[c.para.length - 1]}` : c.para[0] ?? "";
  const para = c.para.length ? `para ${c.para[0].split("@")[0]}@…${c.para.length > 1 ? ` +${c.para.length - 1}` : ""} · ` : "";
  return {
    falha: false, valor: v.charAt(0).toUpperCase() + v.slice(1),
    apoio: `${para}${c.certidoes} ${c.certidoes === 1 ? "certidão" : "certidões"}`,
    titulo: lista ? `Para ${lista}` : undefined, leitor: lista ? ` (${lista})` : undefined,
  };
}

// ---------------------------------------------------------------------------------------------------- regularidade

function mesMais(c: string, n: number): string {
  const t = Number(c.slice(0, 4)) * 12 + (Number(c.slice(5, 7)) - 1) + n;
  return `${String(Math.floor(t / 12)).padStart(4, "0")}-${String((t % 12) + 1).padStart(2, "0")}`;
}
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
export const rotuloMes = (c: string) => `${MESES[Number(c.slice(5, 7)) - 1]}/${c.slice(2, 4)}`;

/** Os seis meses, do mais antigo ao mais novo; o ultimo e' o mes anterior ao de `hoje`. A competencia C e' esperada a
 *  partir do dia 10 do mes seguinte: antes disso, "Aguardando o DP". */
export function competenciasRegularidade(hoje: string): { competencia: string; aguardando: boolean; desde: string }[] {
  const atual = hoje.slice(0, 7);
  return [5, 4, 3, 2, 1, 0].map(i => {
    const competencia = mesMais(atual, -1 - i);
    const desde = `${mesMais(competencia, 1)}-10`;
    return { competencia, aguardando: hoje < desde, desde };
  });
}

export type CelulaRegularidade =
  | { estado: "anexada"; id: number } | { estado: "aguardando"; desde: string } | { estado: "faltando" }
  | { estado: "sem"; motivo: "antes do 1º PDF" | "não cobrada" | null };

const anexadas = (e: EmpresaDoc) => e.regularidades_anexadas ?? [];
function primeiraAnexada(e: EmpresaDoc): string | null {
  if (e.primeira_regularidade !== undefined) return e.primeira_regularidade;
  return anexadas(e).map(x => x.competencia).sort()[0] ?? null;
}

/** As celulas da empresa nos seis meses. So' falta a competencia que o proximo protocolo pede (`esperada`); antes do
 *  primeiro PDF nada e' cobrado. Empresa nao exigida mostra so' o que tem PDF. */
export function celulasRegularidade(e: EmpresaDoc, hoje: string): { competencia: string; celula: CelulaRegularidade }[] {
  const primeira = primeiraAnexada(e);
  return competenciasRegularidade(hoje).map(({ competencia, aguardando, desde }) => {
    const a = anexadas(e).find(x => x.competencia === competencia);
    let celula: CelulaRegularidade;
    if (a) celula = { estado: "anexada", id: a.id };
    else if (!e.regularidade_exigida) celula = { estado: "sem", motivo: null };
    else if (aguardando) celula = { estado: "aguardando", desde };
    else if (primeira !== null && competencia < primeira) celula = { estado: "sem", motivo: "antes do 1º PDF" };
    else if (competencia === e.regularidade?.esperada) celula = { estado: "faltando" };
    else celula = { estado: "sem", motivo: "não cobrada" };
    return { competencia, celula };
  });
}

/** As linhas da aba: as empresas que a regularidade e' exigida ou que tem PDF num dos seis meses. */
export function empresasDaRegularidade(empresas: EmpresaDoc[], hoje: string): EmpresaDoc[] {
  const meses = new Set(competenciasRegularidade(hoje).map(c => c.competencia));
  return empresas.filter(e => e.regularidade_exigida || anexadas(e).some(a => meses.has(a.competencia)));
}

/** O contador da aba: as empresas com a competencia esperada faltando. */
export const regularidadesFaltando = (empresas: EmpresaDoc[], hoje: string) =>
  empresasDaRegularidade(empresas, hoje).filter(e => celulasRegularidade(e, hoje).some(c => c.celula.estado === "faltando")).length;

// ------------------------------------------------------------------------------------------------------- garantias

export type SituacaoGarantia = {
  pendente: boolean; apolice: string | null;
  selo: { tom: TomDoc; texto: string; icone: IconeDoc | null } | null; apoio: string | null; conferir: boolean;
  cobre: { tom: TomDoc; texto: string; ate: string | null } | null;
};

/** A linha de garantia: o selo de "Válida até", o "Cobre a execução" e se ela conta como pendencia (sem apolice, vence
 *  em ate' 30 dias, ultimo registro vencido, ou nao cobre a execucao). O CNO nao conta (decisao 11 do dono). */
export function situacaoGarantia(o: ObraDoc, hoje: string): SituacaoGarantia {
  const g = o.garantia;
  const apolice = (o.apolice ?? g?.apolice ?? null) || null;
  const r: SituacaoGarantia = { pendente: false, apolice, selo: null, apoio: null, conferir: false, cobre: null };
  const baixada = g?.situacao === "baixada" || !!g?.baixada;
  const c = o.cobre_execucao;
  if (!baixada && c && c.cobre !== null) {
    r.cobre = c.cobre ? { tom: "bom", texto: "Sim", ate: null }
      : { tom: c.ate && c.ate < hoje ? "ruim" : "alerta", texto: "Não cobre", ate: c.ate };
    if (!c.cobre) r.pendente = true;
  }
  if (!apolice) { r.pendente = true; return r; }
  if (baixada) { r.selo = { tom: "neutro", texto: "Baixada", icone: null }; return r; }
  if (!g) { r.selo = { tom: "neutro", texto: "Sem vigência no cadastro", icone: null }; return r; }
  if (g.dias < 0) {
    r.selo = { tom: "alerta", texto: "A conferir", icone: "alerta" };
    r.apoio = `último registro válido até ${dataBR(g.vigencia_fim)}; confira se a apólice foi renovada`;
    r.conferir = true; r.pendente = true;
  } else if (g.dias <= 30) {
    r.selo = { tom: "alerta", texto: g.dias === 0 ? "Vence hoje" : g.dias === 1 ? "Vence amanhã" : `Vence em ${g.dias} dias`, icone: "relogio" };
    r.pendente = true;
  }
  return r;
}

export const ORDEM_CONTRATANTES = ["SINFRA", "MTPAR", "Prefeituras", "Privados", "SES"];
export const grupoDaObra = (o: ObraDoc) => (o.tipo_contratante === "PRIVADO" ? "Privados" : o.orgao ?? "Sem órgão");

/** As obras da aba Garantias: todas, ou as que a empresa escolhida contratou; a consorciada ve as do consorcio, com a
 *  nota de quem contratou. */
export function obrasDoFiltro(obras: ObraDoc[], empresa: EmpresaDoc | null, empresas: EmpresaDoc[]): { o: ObraDoc; nota: string | null }[] {
  if (!empresa) return obras.map(o => ({ o, nota: null }));
  if (empresa.papel === "consorciada") {
    const cs = new Set(empresa.consorcios ?? []);
    return obras.filter(o => o.entidade_id !== undefined && cs.has(o.entidade_id)).map(o => {
      const c = empresas.find(e => e.entidade_id === o.entidade_id);
      return { o, nota: c ? `Garantia contratada pelo ${c.entidade}` : null };
    });
  }
  return obras.filter(o => o.entidade_id === empresa.entidade_id).map(o => ({ o, nota: null }));
}

/** O contador da aba Garantias: as obras do filtro com pendencia. */
export function pendenciasDeGarantias(obras: ObraDoc[], empresa: EmpresaDoc | null, empresas: EmpresaDoc[], hoje: string): number {
  return obrasDoFiltro(obras, empresa, empresas).filter(x => situacaoGarantia(x.o, hoje).pendente).length;
}

/** Os grupos por contratante na ordem da tela (SINFRA, MTPAR, Prefeituras, Privados, SES, os outros em ordem
 *  alfabetica); dentro do grupo, as pendentes primeiro e depois pelo nome. */
export function gruposDeGarantias<T extends { o: ObraDoc }>(lista: T[], hoje: string): { nome: string; itens: T[] }[] {
  const m = new Map<string, T[]>();
  for (const x of lista) m.set(grupoDaObra(x.o), [...(m.get(grupoDaObra(x.o)) ?? []), x]);
  const pos = (n: string) => { const i = ORDEM_CONTRATANTES.indexOf(n); return i < 0 ? 99 : i; };
  return [...m].map(([nome, itens]) => ({
    nome, itens: [...itens].sort((a, b) => Number(situacaoGarantia(b.o, hoje).pendente) - Number(situacaoGarantia(a.o, hoje).pendente)
      || a.o.obra.localeCompare(b.o.obra, "pt-BR")),
  })).sort((a, b) => pos(a.nome) - pos(b.nome) || a.nome.localeCompare(b.nome, "pt-BR"));
}

// ------------------------------------------------------------------------------------------------------------- ZIP

export type FaltaZip = { chave: string; motivo: "sem_registro" | "vencida" | "valida_ate" | "emitida_depois"; validade: string | null };
export type ConteudoZip = {
  entidade_id: number; entidade: string; vao: string[]; faltam: FaltaZip[]; total: number;
  falha: null | { motivo: "arquivo"; chave: string } | { motivo: "nenhuma_vigente" | "nenhuma_exigida" };
};

export function textoFalta(f: FaltaZip): string {
  const nome = NOME_CURTO[f.chave] ?? f.chave;
  switch (f.motivo) {
    case "vencida": return `${nome} (vencida em ${ddmm(f.validade ?? "")})`;
    case "valida_ate": return `${nome} (válida somente até ${ddmm(f.validade ?? "")})`;
    case "emitida_depois": return `${nome} (emitida depois da data)`;
    default: return `${nome} (sem registro)`;
  }
}

/** A previa da empresa marcada na janela do ZIP. */
export function previaZip(c: ConteudoZip, data: string): { tom: "bom" | "alerta" | "ruim" | null; texto: string } {
  if (c.falha?.motivo === "arquivo") {
    return { tom: "ruim", texto: `o arquivo da ${NOME_CURTO[c.falha.chave] ?? c.falha.chave} não foi encontrado no servidor` };
  }
  if (!c.total) return { tom: null, texto: "nenhuma certidão exigida" };
  const base = `${c.vao.length} de ${c.total} vigentes em ${ddmm(data)}`;
  if (!c.faltam.length) return { tom: "bom", texto: `${base}: completo` };
  return { tom: c.vao.length ? "alerta" : "ruim", texto: `${base} · ${c.faltam.length > 1 ? "faltam" : "falta"} ${c.faltam.map(textoFalta).join(", ")}` };
}

const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "empresa";

/** O resultado do ZIP baixado: o cabecalho, o tom e um item por empresa (pasta ou "Sem pasta"). */
export function resultadoZip(conteudo: ConteudoZip[], data: string): {
  tom: "bom" | "alerta" | "ruim"; titulo: string; arquivo: string | null; incompletos: number; semPasta: number;
  itens: { tom: "bom" | "alerta" | "ruim"; titulo: string; texto: string }[];
} {
  const pastas = conteudo.filter(c => !c.falha);
  const falhas = conteudo.filter(c => c.falha);
  const incompletos = pastas.filter(c => c.faltam.length).length;
  const arquivo = !pastas.length ? null : pastas.length === 1 ? `${slug(pastas[0].entidade)}_certidoes_${data}.zip` : `certidoes_${data}.zip`;
  const nPastas = pastas.length > 1 ? `${pastas.length} pastas` : "1 pasta";
  const confira = [incompletos ? `${incompletos} ${incompletos > 1 ? "pastas incompletas" : "pasta incompleta"}` : "",
    falhas.length ? `${falhas.length} ${falhas.length > 1 ? "empresas sem pasta" : "empresa sem pasta"}` : ""].filter(Boolean).join(" e ");
  const titulo = !pastas.length ? "Nenhum ZIP gerado."
    : confira ? `ZIP baixado (${arquivo}), com ${nPastas}. Confira antes de enviar ao órgão: ${confira}.`
    : `ZIP baixado (${arquivo}), com ${nPastas} e todas as exigidas.`;
  const itens = [
    ...pastas.map(c => ({
      tom: (c.faltam.length ? "alerta" : "bom") as "alerta" | "bom", titulo: `Pasta ${c.entidade}`,
      texto: `${c.vao.length} de ${c.total}: ${c.vao.map(k => NOME_CURTO[k] ?? k).join(", ")}.${c.faltam.length ? ` Fora do ZIP: ${c.faltam.map(textoFalta).join(", ")}.` : ""}`,
    })),
    ...falhas.map(c => ({
      tom: "ruim" as const, titulo: "Sem pasta:",
      texto: c.falha?.motivo === "arquivo"
        ? `${c.entidade}: o arquivo da ${NOME_CURTO[c.falha.chave] ?? c.falha.chave} não foi encontrado no servidor. Anexe novamente.`
        : c.falha?.motivo === "nenhuma_exigida" ? `${c.entidade}: nenhuma certidão exigida.`
        : `${c.entidade}: nenhuma certidão vigente em ${dataBR(data)}.`,
    })),
  ];
  return { tom: !pastas.length ? "ruim" : incompletos || falhas.length ? "alerta" : "bom", titulo, arquivo, incompletos, semPasta: falhas.length, itens };
}

// -------------------------------------------------------------------------------------------- endereco de antes

// "/documentos/3" e "/documentos/3/regularidade" viraram o filtro ?empresa= (docs/adr/0028). O App marca o endereco que
// redirecionou, e a pagina o diz ao leitor de tela uma vez.
let enderecoAntigo: string | null = null;
export function lembrarEnderecoAntigo(caminho: string) { enderecoAntigo = caminho; }
export function tomarEnderecoAntigo(): string | null { const c = enderecoAntigo; enderecoAntigo = null; return c; }

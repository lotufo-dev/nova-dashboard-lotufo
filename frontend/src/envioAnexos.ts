import { fmtTamanho } from "./formato";
import { type Envio, type ItemCertidao, type ItemEnvio } from "./NotasAEnviar";
import { fmtDataPura, fmtMesExtenso } from "./tempo";

// Issue #925 (protótipo aprovado pelo dono em 01/12/2026, envio-nota.html): a lista única dos anexos do e-mail da nota,
// em Notas fiscais, Certidões e Documentos. Junta o que o servidor diz que vai junto (os itens do envio, lidos em
// /api/notas/a-enviar), a validade de cada certidão (o checklist do contrato) e os arquivos que a prévia do e-mail
// anexa (os documentos do protocolo e os links do OneDrive). Issue #956: com o protocolo aberto, as Certidões são as da
// escolha do envio (`certidoes_oferecidas`): as marcadas vão, a exigida fora dela falta. A regra do que falta e do que
// trava é do servidor; aqui só se agrupa.

/** O envio da página da medição que abre no desenho do kit (EnvioNotaTa): desde a página refeita no kit (03/12/2026), todo
 *  envio da lista, com ou sem carta, um ou dois e-mails. */
export const usaEnvioTa = (envios: Envio[] | null) => !!envios && envios.length > 0;

export type EstadoAnexo = "ok" | "aviso" | "falta" | "vencida";

/** O que a linha oferece: anexar no próprio passo (regularidade, FRC assinada, a certidão pela janela do anexo), ir aonde
 *  se anexa (certidão sem a empresa em Documentos, PDF da nota no passo Notas) ou tirar do e-mail (documento
 *  complementar, link do OneDrive). */
export type AcaoAnexo =
  | { tipo: "regularidade"; entidadeId: number }
  | { tipo: "frc"; medicaoId: number }
  | { tipo: "certidao"; entidadeId: number; chave: string | null }
  | { tipo: "documentos" }
  | { tipo: "notas"; rotulo?: string }
  | { tipo: "extra"; id: number }
  | { tipo: "link"; id: number };

export type LinhaAnexo = {
  chave: string; texto: string; apoio?: string | null; valor?: number | null; estado: EstadoAnexo; acao?: AcaoAnexo;
  /** a certidão da linha (empresa e tipo): o "Emitir" e a janela do anexo abrem com elas */
  certidao?: { entidadeId: number; chave: string | null; entidade: string | null; tipo: string };
  /** issue #997: a certidão que está na escolha do envio (no e-mail, ligada à ficha do .zip); fica fora da lista do que falta */
  naEscolha?: boolean;
};
export type GrupoAnexos = { titulo: "Notas fiscais" | "Certidões" | "Documentos"; linhas: LinhaAnexo[] };
/** `sha256`: o conteudo do arquivo; o envio o devolve e o servidor recusa se mudou */
export type AnexoPrevia = { nome: string; tamanho: number; sha256?: string; origem?: string };
export type LinkPrevia = { id: number; nome: string; url: string };
export type Extra = { id: number; nome: string; tamanho: number };
/** Issue #956 (P19): uma certidão da escolha do envio (protocolo.certidoes_oferecidas). `chave` = "entidade:tipo"; a
 *  exigida sem certidão vem sem `certidao_id` e nunca marcada. */
export type CertidaoOferecida = { chave: string; entidade_id: number; entidade: string; tipo: string; rotulo: string; exigida: boolean;
  situacao: string; certidao_id: number | null; emissao: string | null; validade: string | null; marcada: boolean;
  /** a que o pacote montado levou foi revogada: pede montar de novo. Sem outra no lugar, `certidao_id` vazio e sem caixa;
   *  com outra (o PDF trocado), a linha e' a de hoje e a caixa segue */
  revogada?: boolean };

const tipoDe = (chave: string) => chave.split(":")[0];
const natureza = (n: { natureza: string }) => (n.natureza === "reajuste" ? "reajuste" : "medição");
/** "Nota 2322"; sem o número, o nome do arquivo anexado (como no protótipo aprovado, "Nota" e não "NF") */
export const nomeDaNota = (n: { numero: string | null; arquivo?: string | null }) => (n.numero ? `Nota ${n.numero}` : n.arquivo || "Nota sem número");
const ok = (l: LinhaAnexo) => l.estado === "ok" || l.estado === "aviso";
const extensao = (nome: string) => (/\.([a-z0-9]{2,4})$/i.exec(nome)?.[1] ?? "").toUpperCase();
/** "PDF · 640 KB" (sem extensão conhecida, só o tamanho) */
export const tamanhoDoArquivo = (a: { nome: string; tamanho: number }) => [extensao(a.nome), fmtTamanho(a.tamanho)].filter(Boolean).join(" · ");
/** "novembro de 2026" a partir de "2026-11", "2026-11-01" ou "11/2026" */
function mesDe(c: string | null | undefined): string | null {
  if (!c) return null;
  const iso = /^(\d{4})-(\d{2})/.exec(c) ? c : /^(\d{2})\/(\d{4})$/.test(c) ? `${c.slice(3)}-${c.slice(0, 2)}` : null;
  return iso ? `${fmtMesExtenso(iso)} de ${iso.slice(0, 4)}` : null;
}

function notasFiscais(e: Envio): LinhaAnexo[] {
  const itemNotas = e.itens.find(i => i.chave === "notas");
  const semPdf = itemNotas && itemNotas.estado !== "ok" ? itemNotas.sem_pdf ?? [] : [];
  const semLeitura = itemNotas && itemNotas.estado !== "ok" ? itemNotas.sem_leitura ?? [] : [];
  // a natureza ao lado da NF só quando o envio mistura medição e reajuste: é o que diz qual nota é qual
  const mistura = new Set([...e.notas, ...semPdf, ...semLeitura].map(n => n.natureza === "reajuste")).size > 1;
  const sufixo = (n: { natureza: string }) => (mistura ? ` · ${natureza(n)}` : "");
  const linhas: LinhaAnexo[] = e.notas.map((n, k) => ({
    chave: `nf-${n.numero ?? n.arquivo ?? k}-${n.natureza}`, texto: `${nomeDaNota(n)}${sufixo(n)}`, apoio: n.de_fora ? "de empresa fora do contrato" : n.municipio ?? null,
    valor: n.valor_centavos, estado: n.de_fora ? "aviso" : "ok" }));
  semPdf.forEach((n, k) => linhas.push({
    chave: `sem-pdf-${n.medicao_id}-${n.numero ?? k}`, texto: `${n.numero ? `Nota ${n.numero}` : "Nota fiscal"}${sufixo(n)}`,
    apoio: n.cancelada ? "cancelada: falta a nova" : n.numero ? "falta o PDF" : "falta a nota", valor: n.valor_centavos, estado: "falta",
    // o PDF da cancelada seria recusado, e a nova chega pelo faturamento ou pelo passo Notas
    acao: n.cancelada ? undefined : { tipo: "notas" } }));
  // a de outra empresa do consórcio só vale pelo PDF que o sistema lê: quem já disse que é dela não tem o que informar
  semLeitura.forEach((n, k) => linhas.push({
    chave: `sem-leitura-${n.medicao_id}-${k}`, texto: `${n.arquivo}${sufixo(n)}`,
    apoio: n.outra_empresa ? "de outra empresa, sem leitura: falta o PDF original" : "sem leitura, fora do e-mail", estado: "falta",
    acao: n.outra_empresa ? { tipo: "notas" } : { tipo: "notas", rotulo: "Informar dados" } }));
  if (itemNotas?.estado === "falta" && semPdf.length + semLeitura.length === 0) {
    linhas.push({ chave: "notas", texto: "Nota fiscal", estado: "falta", acao: { tipo: "notas" } });
  }
  for (const i of e.itens) {
    if (tipoDe(i.chave) === "frc") {
      const trava = !!i.bloqueia;
      // issue #1031: a que falta fica sem apoio, e a tela põe o mesmo selo "não anexada" da regularidade
      linhas.push({ chave: i.chave, texto: i.rotulo, apoio: i.estado !== "ok" && trava ? i.detalhe ?? null : null,
        estado: i.estado === "ok" ? "ok" : trava ? "vencida" : "falta",
        acao: i.estado !== "ok" && i.acao === "anexar_frc" && i.medicao_id ? { tipo: "frc", medicaoId: i.medicao_id } : undefined });
    } else if (i.chave === "consorcio") {
      linhas.push({ chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null,
        estado: i.estado === "ok" ? "ok" : "falta" });
    }
  }
  return linhas;
}

/** Issue #956: as certidões da escolha do envio. A marcada vai (a vencida em alerta, com o Anexar da nova); a exigida
 *  fora da escolha falta ("fora do envio"), e a exigida sem certidão nenhuma, "não cadastrada", com o Anexar. */
function certidoesDaEscolha(oferecidas: CertidaoOferecida[]): LinhaAnexo[] {
  const varias = new Set(oferecidas.map(x => x.entidade_id)).size > 1;
  return oferecidas.filter(x => x.marcada || x.exigida).map(x => {
    const texto = `${x.rotulo}${varias ? ` · ${x.entidade}` : ""}`;
    const certidao = { entidadeId: x.entidade_id, chave: x.tipo, entidade: x.entidade, tipo: x.rotulo };
    const anexar: AcaoAnexo = { tipo: "certidao", entidadeId: x.entidade_id, chave: x.tipo };
    const naEscolha = naEscolhaDoEnvio(x);
    if (!x.marcada) {
      const sem = x.certidao_id === null;
      return { chave: `cert-${x.chave}`, texto, apoio: sem ? "não cadastrada" : "fora do envio", estado: "falta",
        acao: sem ? anexar : undefined, certidao, naEscolha };
    }
    const validade = x.validade ? fmtDataPura(x.validade.slice(0, 10)) : null;
    const vencida = x.situacao === "vencida";
    return { chave: `cert-${x.chave}`, texto, certidao, naEscolha,
      apoio: validade ? (vencida ? `venceu em ${validade}` : x.situacao === "vencendo" ? `vence ${validade}` : `vale até ${validade}`) : null,
      estado: vencida ? "vencida" : x.situacao === "vencendo" ? "aviso" : "ok", acao: vencida ? anexar : undefined };
  });
}

function certidoesDe(e: Envio, certidoes: ItemCertidao[] | null, oferecidas?: CertidaoOferecida[] | null): LinhaAnexo[] {
  if (oferecidas && oferecidas.length > 0) return certidoesDaEscolha(oferecidas);
  if (certidoes && certidoes.length > 0) {
    const varias = new Set(certidoes.map(i => i.entidade_id)).size > 1;
    return certidoes.map(i => {
      const nunca = i.situacao === "pendente" && i.nunca_cadastrada === true;
      const vencida = i.situacao === "pendente" && !nunca;
      const validade = i.validade ? fmtDataPura(i.validade.slice(0, 10)) : null;
      const texto = `${i.tipo}${varias && i.entidade ? ` · ${i.entidade}` : ""}`;
      return {
        chave: `cert-${i.entidade_id}-${i.tipo}`, texto,
        apoio: nunca ? "não cadastrada" : vencida ? (validade ? `venceu em ${validade}` : "sem validade hoje")
          : validade ? (i.situacao === "vencendo" ? `vence ${validade}` : `vale até ${validade}`) : null,
        estado: nunca ? "falta" : vencida ? "vencida" : i.situacao === "vencendo" ? "aviso" : "ok",
        acao: nunca || vencida ? { tipo: "certidao", entidadeId: i.entidade_id, chave: i.chave ?? null } : undefined,
        certidao: { entidadeId: i.entidade_id, chave: i.chave ?? null, entidade: i.entidade, tipo: i.tipo },
      };
    });
  }
  // sem o checklist (falha de leitura), o resumo do servidor por empresa
  return e.itens.filter(i => tipoDe(i.chave) === "certidoes").map(i => ({
    chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null, estado: i.estado,
    acao: i.estado === "falta" || i.estado === "vencida"
      ? (i.entidade_id ? { tipo: "certidao", entidadeId: i.entidade_id, chave: null } : { tipo: "documentos" }) : undefined }));
}

function documentosDe(e: Envio, anexos: AnexoPrevia[], links: LinkPrevia[], extras: Extra[]): LinhaAnexo[] {
  const linhas: LinhaAnexo[] = anexos.filter(a => ["pecas", "planilha", "cno", "anexo"].includes(a.origem ?? "")).map((a, k) => {
    const extra = a.origem === "anexo" ? extras.find(x => x.nome === a.nome && x.tamanho === a.tamanho) : undefined;
    return { chave: `anexo-${k}-${a.nome}`, texto: a.nome, apoio: tamanhoDoArquivo(a), estado: "ok",
      acao: extra ? { tipo: "extra", id: extra.id } : undefined };
  });
  links.forEach(x => linhas.push({ chave: `link-${x.id}`, texto: x.nome, apoio: "link do OneDrive", estado: "ok", acao: { tipo: "link", id: x.id } }));
  const regularidade = anexos.find(a => a.origem === "regularidade");
  for (const i of e.itens) {
    const t = tipoDe(i.chave);
    if (t === "regularidade") {
      const mes = i.estado === "ok" ? mesDe(i.detalhe) : mesDe(i.competencia);
      linhas.push({ chave: i.chave, texto: mes ? `${i.rotulo} de ${mes}` : i.rotulo,
        apoio: i.estado === "ok" && regularidade ? tamanhoDoArquivo(regularidade) : i.vai ? `vai a de ${mesDe(i.vai)}` : null, estado: i.estado === "ok" ? "ok" : "falta",
        acao: i.estado !== "ok" && i.entidade_id ? { tipo: "regularidade", entidadeId: i.entidade_id } : undefined });
    } else if (!["notas", "consorcio", "frc", "certidoes"].includes(t)) {
      linhas.push(linhaGenerica(i));
    }
  }
  return linhas;
}

const linhaGenerica = (i: ItemEnvio): LinhaAnexo => ({ chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null,
  estado: i.estado });

/** Os três grupos, na ordem do protótipo; o grupo sem linha fica fora. `oferecidas` (issue #956): a escolha das
 *  certidões do envio aberto; sem ela, o checklist do contrato. */
export function gruposDeAnexos(e: Envio, certidoes: ItemCertidao[] | null, previa: { anexos: AnexoPrevia[]; links?: LinkPrevia[] } | null,
  extras: Extra[] = [], oferecidas: CertidaoOferecida[] | null = null): GrupoAnexos[] {
  const grupos: GrupoAnexos[] = [
    { titulo: "Notas fiscais", linhas: notasFiscais(e) },
    { titulo: "Certidões", linhas: certidoesDe(e, certidoes, oferecidas) },
    { titulo: "Documentos", linhas: documentosDe(e, previa?.anexos ?? [], previa?.links ?? [], extras) },
  ];
  return grupos.filter(g => g.linhas.length > 0);
}

export const contagem = (linhas: LinhaAnexo[]) => ({ prontas: linhas.filter(ok).length, total: linhas.length });

/** Issue #997: a certidão que aparece na escolha do envio, ligada à ficha do .zip. A exigida sem certidão nenhuma fica
 *  fora dela: aparece só no que falta, com o Anexar e o Emitir. */
export const naEscolhaDoEnvio = (x: CertidaoOferecida) => x.certidao_id !== null || !!x.revogada;

/** Issue #997: o que falta e por isso não vai (nota sem PDF, FRC, certidão exigida não cadastrada, regularidade do mês),
 *  separado das fichas do que vai. A certidão da escolha não entra: ela aparece uma vez só, na escolha. */
export const faltasDoEnvio = (linhas: LinhaAnexo[]) => linhas.filter(l => (l.estado === "falta" || l.estado === "vencida") && !l.naEscolha);

/** Uma ficha do e-mail (issue #997, como no Outlook): um arquivo que o e-mail leva, na lista real da prévia do servidor,
 *  ou um link do OneDrive. `acao`: o remover do documento complementar e do link. */
export type FichaAnexo = {
  chave: string; nome: string; detalhe: string; icone: "documento" | "pasta" | "planilha" | "externo" | "arquivo";
  origem?: string; url?: string; acao?: Extract<AcaoAnexo, { id: number }>;
};
const ICONE_EXTENSAO: Record<string, FichaAnexo["icone"]> = { PDF: "documento", ZIP: "pasta", XLS: "planilha", XLSX: "planilha", XLSM: "planilha" };

export function fichasDoEmail(previa: { anexos: AnexoPrevia[]; links?: LinkPrevia[] }, extras: Extra[] = []): FichaAnexo[] {
  const fichas: FichaAnexo[] = previa.anexos.map((a, k) => {
    const extra = a.origem === "anexo" ? extras.find(x => x.nome === a.nome && x.tamanho === a.tamanho) : undefined;
    return { chave: `anexo-${k}-${a.nome}`, nome: a.nome, detalhe: tamanhoDoArquivo(a), icone: ICONE_EXTENSAO[extensao(a.nome)] ?? "arquivo",
      origem: a.origem, acao: extra ? { tipo: "extra", id: extra.id } : undefined };
  });
  for (const x of previa.links ?? []) {
    fichas.push({ chave: `link-${x.id}`, nome: x.nome, detalhe: "link do OneDrive", icone: "externo", url: x.url, acao: { tipo: "link", id: x.id } });
  }
  return fichas;
}

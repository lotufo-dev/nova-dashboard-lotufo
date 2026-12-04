import { fmtTamanho } from "./formato";
import { type Envio, type ItemCertidao, type ItemEnvio } from "./NotasAEnviar";
import { fmtDataPura, fmtMesExtenso } from "./tempo";

// Issue #925 (protótipo aprovado pelo dono em 01/12/2026, envio-nota.html): a lista única dos anexos do e-mail da nota,
// em Notas fiscais, Certidões e Documentos. Junta o que o servidor diz que vai junto (os itens do envio, lidos em
// /api/notas/a-enviar), a validade de cada certidão (o checklist do contrato) e os arquivos que a prévia do e-mail
// anexa (os documentos do protocolo e os links do OneDrive). A regra do que falta e do que trava é do servidor; aqui
// só se agrupa e se diz o que falta numa frase ("Falta a regularidade de novembro").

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
  | { tipo: "notas" }
  | { tipo: "extra"; id: number }
  | { tipo: "link"; id: number };

export type Artigo = "a" | "o" | "as" | "os";
export type LinhaAnexo = {
  chave: string; texto: string; apoio?: string | null; valor?: number | null; estado: EstadoAnexo; acao?: AcaoAnexo;
  /** o que falta, como o botão travado o diz: { artigo: "a", nome: "regularidade de novembro" } */
  falta?: { artigo: Artigo; nome: string };
  /** a certidão da linha (empresa e tipo): o "Emitir" e a janela do anexo abrem com elas */
  certidao?: { entidadeId: number; chave: string | null; entidade: string | null; tipo: string };
};
export type GrupoAnexos = { titulo: "Notas fiscais" | "Certidões" | "Documentos"; linhas: LinhaAnexo[] };
export type AnexoPrevia = { nome: string; tamanho: number; origem?: string };
export type LinkPrevia = { id: number; nome: string; url: string };
export type Extra = { id: number; nome: string; tamanho: number };

const tipoDe = (chave: string) => chave.split(":")[0];
const natureza = (n: { natureza: string }) => (n.natureza === "reajuste" ? "reajuste" : "medição");
/** "Nota 2322"; sem o número, o nome do arquivo anexado (como no protótipo aprovado, "Nota" e não "NF") */
export const nomeDaNota = (n: { numero: string | null; arquivo?: string | null }) => (n.numero ? `Nota ${n.numero}` : n.arquivo || "Nota sem número");
const ok = (l: LinhaAnexo) => l.estado === "ok" || l.estado === "aviso";
const extensao = (nome: string) => (/\.([a-z0-9]{2,4})$/i.exec(nome)?.[1] ?? "").toUpperCase();
/** "PDF · 640 KB" (sem extensão conhecida, só o tamanho) */
export const tamanhoDoArquivo = (a: { nome: string; tamanho: number }) => [extensao(a.nome), fmtTamanho(a.tamanho)].filter(Boolean).join(" · ");
const minuscula = (x: string) => (/^[A-ZÀ-Ý]{2}/.test(x) ? x : x.charAt(0).toLowerCase() + x.slice(1));
/** "novembro de 2026" a partir de "2026-11", "2026-11-01" ou "11/2026" */
function mesDe(c: string | null | undefined): string | null {
  if (!c) return null;
  const iso = /^(\d{4})-(\d{2})/.exec(c) ? c : /^(\d{2})\/(\d{4})$/.test(c) ? `${c.slice(3)}-${c.slice(0, 2)}` : null;
  return iso ? `${fmtMesExtenso(iso)} de ${iso.slice(0, 4)}` : null;
}

function notasFiscais(e: Envio): LinhaAnexo[] {
  const itemNotas = e.itens.find(i => i.chave === "notas");
  const semPdf = itemNotas && itemNotas.estado !== "ok" ? itemNotas.sem_pdf ?? [] : [];
  // a natureza ao lado da NF só quando o envio mistura medição e reajuste: é o que diz qual nota é qual
  const mistura = new Set([...e.notas, ...semPdf].map(n => n.natureza === "reajuste")).size > 1;
  const sufixo = (n: { natureza: string }) => (mistura ? ` · ${natureza(n)}` : "");
  const linhas: LinhaAnexo[] = e.notas.map((n, k) => ({
    chave: `nf-${n.numero ?? n.arquivo ?? k}-${n.natureza}`, texto: `${nomeDaNota(n)}${sufixo(n)}`, apoio: n.municipio ?? null,
    valor: n.valor_centavos, estado: "ok" }));
  semPdf.forEach((n, k) => linhas.push({
    chave: `sem-pdf-${n.medicao_id}-${n.numero ?? k}`, texto: `${n.numero ? `Nota ${n.numero}` : "Nota fiscal"}${sufixo(n)}`,
    apoio: n.numero ? "falta o PDF" : "falta a nota", valor: n.valor_centavos, estado: "falta", acao: { tipo: "notas" },
    falta: n.numero ? { artigo: "o", nome: `PDF da Nota ${n.numero}` } : { artigo: "a", nome: "nota fiscal" } }));
  if (itemNotas && itemNotas.estado !== "ok" && semPdf.length === 0) {
    linhas.push({ chave: "notas", texto: "Nota fiscal", estado: "falta", acao: { tipo: "notas" }, falta: { artigo: "a", nome: "nota fiscal" } });
  }
  for (const i of e.itens) {
    if (tipoDe(i.chave) === "frc") {
      const trava = !!i.bloqueia;
      linhas.push({ chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : trava ? i.detalhe ?? null : "falta a assinada",
        estado: i.estado === "ok" ? "ok" : trava ? "vencida" : "falta",
        acao: i.estado !== "ok" && i.acao === "anexar_frc" && i.medicao_id ? { tipo: "frc", medicaoId: i.medicao_id } : undefined,
        falta: { artigo: "a", nome: minuscula(i.rotulo) } });
    } else if (i.chave === "consorcio") {
      linhas.push({ chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null,
        estado: i.estado === "ok" ? "ok" : "falta", falta: { artigo: "as", nome: "notas das consorciadas" } });
    }
  }
  return linhas;
}

const artigoDaCertidao = (tipo: string): Artigo => (/^(CND|Certid|CRF|Prova)/i.test(tipo) ? "a" : "o");

function certidoesDe(e: Envio, certidoes: ItemCertidao[] | null): LinhaAnexo[] {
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
        falta: { artigo: artigoDaCertidao(i.tipo), nome: texto },
        certidao: { entidadeId: i.entidade_id, chave: i.chave ?? null, entidade: i.entidade, tipo: i.tipo },
      };
    });
  }
  // sem o checklist (falha de leitura), o resumo do servidor por empresa
  return e.itens.filter(i => tipoDe(i.chave) === "certidoes").map(i => ({
    chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null, estado: i.estado,
    acao: i.estado === "falta" || i.estado === "vencida"
      ? (i.entidade_id ? { tipo: "certidao", entidadeId: i.entidade_id, chave: null } : { tipo: "documentos" }) : undefined,
    falta: { artigo: "as", nome: "certidões" } }));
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
        apoio: i.estado === "ok" && regularidade ? tamanhoDoArquivo(regularidade) : null, estado: i.estado === "ok" ? "ok" : "falta",
        acao: i.estado !== "ok" && i.entidade_id ? { tipo: "regularidade", entidadeId: i.entidade_id } : undefined,
        falta: { artigo: "a", nome: mes ? `regularidade de ${mes.replace(/ de \d{4}$/, "")}` : "regularidade" } });
    } else if (!["notas", "consorcio", "frc", "certidoes"].includes(t)) {
      linhas.push(linhaGenerica(i));
    }
  }
  return linhas;
}

const linhaGenerica = (i: ItemEnvio): LinhaAnexo => ({ chave: i.chave, texto: i.rotulo, apoio: i.estado === "ok" ? null : i.detalhe ?? null,
  estado: i.estado, falta: { artigo: "o", nome: minuscula(i.rotulo) } });

/** Os três grupos, na ordem do protótipo; o grupo sem linha fica fora. */
export function gruposDeAnexos(e: Envio, certidoes: ItemCertidao[] | null, previa: { anexos: AnexoPrevia[]; links?: LinkPrevia[] } | null,
  extras: Extra[] = []): GrupoAnexos[] {
  const grupos: GrupoAnexos[] = [
    { titulo: "Notas fiscais", linhas: notasFiscais(e) },
    { titulo: "Certidões", linhas: certidoesDe(e, certidoes) },
    { titulo: "Documentos", linhas: documentosDe(e, previa?.anexos ?? [], previa?.links ?? [], extras) },
  ];
  return grupos.filter(g => g.linhas.length > 0);
}

export const contagem = (linhas: LinhaAnexo[]) => ({ prontas: linhas.filter(ok).length, total: linhas.length });

const PRONOME: Record<Artigo, string> = { a: "ela", o: "ele", as: "elas", os: "eles" };

/** O botão travado e a saída: "Falta a regularidade de novembro" e "Enviar sem ela, com justificativa"; com mais de um
 *  documento, "Faltam 3 documentos" e "Enviar sem eles, com justificativa". O que falta sem linha na lista (a outra
 *  metade fora do e-mail, a nota divergente) conta pelas pendências do servidor. */
export function fraseDaFalta(grupos: GrupoAnexos[], pendencias: number): { botao: string; saida: string } {
  const faltas = grupos.flatMap(g => g.linhas).filter(l => l.estado === "falta" && l.falta);
  // o servidor conta mais do que a lista mostra (a outra metade fora do e-mail, a nota divergente): a frase nao diz menos
  if (pendencias > Math.max(faltas.length, 1)) return { botao: `Faltam ${pendencias} itens`, saida: "Enviar sem eles, com justificativa" };
  if (faltas.length === 1) {
    const f = faltas[0].falta!;
    return { botao: `Falta ${f.artigo} ${f.nome}`, saida: `Enviar sem ${PRONOME[f.artigo]}, com justificativa` };
  }
  if (faltas.length > 1) return { botao: `Faltam ${faltas.length} documentos`, saida: "Enviar sem eles, com justificativa" };
  return { botao: pendencias === 1 ? "1 pendência no envio" : `${pendencias} pendências no envio`, saida: "Enviar com justificativa" };
}

import { valorEditavel } from "./MedicaoAtos";
import { EXCECOES, PROXIMOS } from "./medicao";
import type { Medicao } from "./Medicoes";
import type { ItemMenu } from "./pecasKit";

// Os itens do "Mais ações" da pagina da medicao refeita no kit (prototipo aprovado em 03/12/2026, janelas.js, itensMenu),
// no padrao do kit (ItemMenu de pecasKit.tsx). Cada id abre uma janela de MedicaoJanelas.tsx (ou a do boletim e a do
// aceite da diferenca, que moram em Boletim.tsx).

/** O que a pagina ja' calcula e o Mais acoes precisa. */
export type CtxMaisAcoes = {
  /** A medicao da pagina (no par, a metade aberta). `baixa_em` chega do servidor na prevista que recebeu baixa. */
  m: Medicao & { baixa_em?: string | null };
  /** As medicoes da pagina: no par, a medicao e o reajuste; fora dele, so' `m`. */
  grupo: Medicao[];
  /** Administracao ou engenharia (a diretoria so' consulta: o menu some). */
  podeEditar: boolean;
  admin: boolean;
  /** As metades que aceitam o recebimento a' mao agora (a pagina ja' filtra pelo Pagamento e pelo estado). */
  recebiveis: Medicao[];
  /** O boletim mora aqui (obra sem o passo Analise do orgao, ou com ele fechado): "primeiro" ou "novo"; senao null. */
  boletim: "primeiro" | "novo" | null;
  /** Sem o passo Analise do orgao, o aceite da diferenca do boletim mora aqui. */
  aceitarDiferenca: boolean;
  /** Ha' envio retido desta medicao (a liberacao). */
  envioRetido: boolean;
  /** O e-mail do envio retido saiu: em vez de liberar, conclui-se o registro. */
  envioJaSaiu?: boolean;
  /** #1073: a obra nao tem o passo "Planilha e carta" (MT-PAR): o reajuste que chegou depois entra por aqui. */
  semPassoPlanilha?: boolean;
};

/** Os itens do "Mais ações" (so' as excecoes que valem no estado e no perfil), no padrao do kit, na ordem do prototipo
 *  (janelas.js, itensMenu): correcoes de valor, boletim, recebimento, medicao final e baixa; depois do separador, a
 *  desistencia e "Cancelar a medição" em vermelho, no fim. Os ids que `abrir` recebe: "atestado", "protocolado",
 *  "boletim", "diferenca", "receber-<id da metade>", "liberar", "reajuste", "ancoras", "final", "desfinal", "desistida", "cancelada". */
export function itensMaisAcoes(ctx: CtxMaisAcoes, abrir: (id: string) => void): ItemMenu[] {
  const { m, grupo, podeEditar, admin } = ctx;
  if (!podeEditar) return [];
  const item = (id: string, rotulo: string, extra: Partial<ItemMenu> = {}): ItemMenu => ({ rotulo, aoEscolher: () => abrir(id), ...extra });
  const itens: ItemMenu[] = [];
  const metades = grupo.length ? grupo : [m];
  if (metades.some(x => x.valor_atestado_centavos !== null && valorEditavel(x, "atestado", true))) itens.push(item("atestado", "Corrigir o valor aprovado"));
  if (metades.some(x => valorEditavel(x, "protocolado", true))) itens.push(item("protocolado", "Corrigir o valor solicitado"));
  if (ctx.boletim) itens.push(item("boletim", ctx.boletim === "novo" ? "Registrar boletim novo" : "Registrar boletim"));
  if (ctx.aceitarDiferenca) itens.push(item("diferenca", "Aceitar a diferença"));
  // o recebimento a' mao e' so' da administracao (docs/adr/0006)
  if (admin) {
    for (const x of ctx.recebiveis) {
      itens.push(item(`receber-${x.id}`, `Registrar recebimento${metades.length > 1 ? (x.tipo === "reajuste" ? " do reajuste" : " da medição") : ""}`));
    }
  }
  if (ctx.envioRetido) itens.push(item("liberar", ctx.envioJaSaiu ? "Concluir o registro do envio" : "Liberar o envio retido"));
  // #1073: a execucao (ou o projeto) que ja' andou sem o reajuste, na obra sem o passo Planilha e carta; o servidor
  // recusa o projeto com execucao de mesmo nº e o reajuste que ja' andou
  if (ctx.semPassoPlanilha && m.tipo !== "reajuste" && !metades.some(x => x.tipo === "reajuste")
      && !["prevista", "planilha_gerada", ...EXCECOES].includes(m.estado)) itens.push(item("reajuste", "Registrar reajuste"));
  // #1023: a ferramenta das ancoras do DocuSign em todo passo (o PDF a assinar nao e' so' o do boletim: complementares da
  // nota, relatorios, pacote do protocolo). Nao grava nada na medicao; o link do passo Analise do orgao segue como atalho.
  itens.push(item("ancoras", "Preparar PDF para assinatura (DocuSign)"));
  if (m.final === 1) itens.push(item("desfinal", "Desmarcar a medição final"));
  else if (!EXCECOES.includes(m.estado)) itens.push(item("final", "Marcar como medição final"));
  // a baixa nao mora aqui: so' na prevista antiga, pelo cartao dela no passo Planilha e carta (prototipo, decisao do dono)
  // com a nota ja' enviada ao orgao nao ha' desistencia (prototipo); cancelar segue onde o servidor aceita
  const proximos = PROXIMOS[m.estado] ?? [];
  const notaEnviada = m.protocolos.length > 0;
  const fim: ItemMenu[] = [
    ...(proximos.includes("desistida") && !notaEnviada ? [item("desistida", "Registrar desistência")] : []),
    ...(proximos.includes("cancelada") ? [item("cancelada", "Cancelar a medição", { perigo: true })] : []),
  ];
  if (fim.length && itens.length) fim[0] = { ...fim[0], separadorAntes: true };
  return [...itens, ...fim];
}

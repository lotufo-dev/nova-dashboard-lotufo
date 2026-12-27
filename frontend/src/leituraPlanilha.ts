import { useEffect, useRef, useState } from "react";
import { apiForm } from "./api";
import { brl, digitosParaBrl } from "./formato";
import { centavosDoTexto } from "./PlanilhaCarta";

// O valor lido da planilha anexada, para a Nova medicao e para a revisao (`leitor_planilha`): a mesma leitura, a mesma nota
// embaixo do campo e a mesma regra de quando o campo acompanha o arquivo.

/** Um valor lido da planilha (#952, `leitor_planilha`): o valor com a celula de origem e a que confirmou, ou o motivo
 *  de ficar vazio. */
export type Lido = { valor_centavos: number | null; arquivo: string | null; origem: string | null; confirmou: string | null; motivo: string | null; avisos: string[] };
export type Leitura = { chave: string; medicao: Lido; reajuste: Lido };
export const EXT_LIDA = /\.(xlsx|xlsm)$/i;
export const TETO_PLANILHA_XLSX = 40 * 1024 * 1024;   // `api_medicoes.TETO_PLANILHA_XLSX` (#1019): a .xlsx da obra grande, lida pelo leitor

/** De qual medicao e' a planilha: o nosso nº e, onde o do orgao e' outro, ele e a competencia, que separam a planilha desta da
 *  de outra medicao (`leitor_planilha.Desta`). Na revisao, a medicao que ja' existe (`medicaoId`); na Nova medicao, o digitado. */
type DeQual = { numero: string; medicaoId?: number; numeroOrgao?: string; competencia?: string };

/** A leitura das planilhas anexadas (a da medicao e, #953 Q9, a de reajuste em arquivo separado), em segundo plano (o
 *  registro nunca espera por ela). A chave sao os arquivos e os numeros: trocar um deles le de novo. `medicaoValor` (o
 *  digitado) so' confere o reajuste de um arquivo so' de reajuste. */
export function useLeitura(contratoId: number, arquivos: File[], { numero, medicaoId, numeroOrgao, competencia }: DeQual, medicaoValor: string): { leitura: Leitura | null; lendo: boolean } {
  const [leitura, setLeitura] = useState<Leitura | null>(null);
  const [lendo, setLendo] = useState(false);
  const noOrgao: [string, string][] = !numeroOrgao || numeroOrgao === numero ? []
    : [["numero_orgao", numeroOrgao], ...(competencia ? [["competencia", competencia] as [string, string]] : [])];
  // #1019: a .xlsx acima do teto ja' e' recusada no campo; ler daria um segundo aviso, contraditorio
  const lidas = arquivos.filter(f => EXT_LIDA.test(f.name) && f.size <= TETO_PLANILHA_XLSX);
  const chave = lidas.length && /^\d{1,3}$/.test(numero) && Number(numero) >= 1
    ? [...lidas.map(f => `${f.name}|${f.size}|${f.lastModified}`), numero, medicaoId, ...noOrgao].join("/") : "";
  const valor = useRef(medicaoValor);
  useEffect(() => { valor.current = medicaoValor; });
  // uma leitura por vez: a de antes nao para no servidor, e corrigir o nº cinco vezes deixava a certa atras de cinco
  const emCurso = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    setLeitura(null);
    if (!chave) { setLendo(false); return; }
    let vivo = true;
    setLendo(true);
    const t = setTimeout(async () => {
      await emCurso.current;
      if (!vivo) return;
      const fd = new FormData();
      fd.append("numero", numero);
      if (medicaoId) fd.append("medicao_id", String(medicaoId));
      for (const [campo, dela] of noOrgao) fd.append(campo, dela);
      if (valor.current) fd.append("medicao_valor", valor.current);
      for (const f of lidas) fd.append("planilha", f);
      emCurso.current = apiForm<Omit<Leitura, "chave">>(`/api/contratos/${contratoId}/planilhas/leitura`, fd)
        .then(r => { if (vivo) setLeitura({ ...r, chave }); })
        .catch(() => {                                         // sem a leitura, a pessoa digita
          if (!vivo) return;
          const falha: Lido = { valor_centavos: null, arquivo: null, origem: null, confirmou: null, motivo: "a leitura falhou no servidor", avisos: [] };
          setLeitura({ chave, medicao: falha, reajuste: falha });
        })
        .finally(() => { if (vivo) setLendo(false); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, chave]);    // eslint-disable-line react-hooks/exhaustive-deps
  return { leitura: leitura && leitura.chave === chave ? leitura : null, lendo };
}

/** O que a tela diz embaixo do campo: de onde veio o valor que esta' no campo, a planilha que diz outro, ou por que
 *  a planilha nao foi lida. */
export function notaDoLido(l: Lido | undefined, noCampo: number | null): { tipo: "ajuda" | "aviso"; texto: string } | null {
  if (!l) return null;
  if (l.valor_centavos === null) return { tipo: "aviso", texto: `Planilha não lida: ${l.motivo ?? "sem motivo informado"}.` };
  const de = `${l.origem}, conferido com ${l.confirmou}`;
  const avisos = l.avisos.length ? ` ${l.avisos.map(a => `${a.charAt(0).toUpperCase()}${a.slice(1)}.`).join(" ")}` : "";
  if (noCampo === l.valor_centavos) return { tipo: "ajuda", texto: `Lido de ${de} (${l.arquivo}).${avisos}` };
  return { tipo: "aviso", texto: `A planilha diz ${brl(l.valor_centavos)}, lido de ${de}.${avisos}` };
}

/** O campo que acompanha um arquivo (o valor da planilha, a data do e-mail): vale o lido dele ate' a pessoa digitar por
 *  cima. `posto` e' o que o arquivo de antes pos no campo: trocado ou tirado o arquivo, isso sai na hora, e o digitado fica. */
export const acompanhaOArquivo = (noCampo: string, posto: string) => noCampo === "" || noCampo === posto;

export const LENDO_AINDA = "A planilha ainda está sendo lida: espere o valor ou digite.";

/** O "Valor solicitado" da revisao (a versao seguinte): abre com o da versao vigente e acompanha a planilha nova, ate' a
 *  pessoa digitar por cima. Enquanto a planilha e' lida o campo fica vazio, para o valor antigo nao ir calado com ela; a
 *  que nao se le (ou o PDF) deixa o da versao vigente, com o motivo embaixo. No reajuste com planilha propria vale o total do
 *  reajuste, nunca o da medicao que a planilha tambem traz; `principal` e' o pedido da medicao dele, que confere o arquivo so'
 *  de reajuste (a mesma escolha de `respostas_orgao._ler_planilhas`). */
export function useValorDaRevisao({ contratoId, medicaoId, numero, tipo, principal, vigente, planilha }: {
  contratoId: number; medicaoId: number; numero: number; tipo: string; principal?: number | null; vigente: number; planilha: File | null;
}): { valor: string; setValor: (v: string) => void; mudou: boolean; lendo: boolean; nota: { tipo: "ajuda" | "aviso"; texto: string } | null } {
  const antes = digitosParaBrl(String(vigente));
  const [valor, setValor] = useState(antes);
  const { leitura } = useLeitura(contratoId, planilha ? [planilha] : [], { numero: String(numero), medicaoId },
    tipo === "reajuste" && principal ? digitosParaBrl(String(principal)) : "");
  const daMedicao = tipo === "reajuste" ? leitura?.reajuste : leitura?.medicao;
  const lendo = !!planilha && EXT_LIDA.test(planilha.name) && planilha.size <= TETO_PLANILHA_XLSX && !leitura;
  const posto = useRef(antes);
  const lido = daMedicao?.valor_centavos ?? null;
  const doArquivo = lendo ? "" : lido !== null && lido > 0 ? digitosParaBrl(String(lido)) : antes;
  useEffect(() => {
    if (!acompanhaOArquivo(valor, posto.current)) return;
    posto.current = doArquivo;
    setValor(doArquivo);
  }, [doArquivo]);    // eslint-disable-line react-hooks/exhaustive-deps
  return { valor, setValor, mudou: valor !== antes, lendo, nota: lendo ? { tipo: "ajuda", texto: "Lendo a planilha…" } : notaDoLido(daMedicao, centavosDoTexto(valor)) };
}

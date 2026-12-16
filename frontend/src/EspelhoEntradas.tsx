import { useId } from "react";
import CampoValor from "./CampoValor";
import { brl } from "./formato";
import { Campo, Grade } from "./medicaoKit";
import type { Entrada } from "./Espelho";

// Issue #1084: os campos de valor do "Gerar espelho" separados por natureza, cada grupo com titulo ("Medição de
// projeto", "Reajuste"). Com mais de um ponto de faturamento (os terminais da Terminais BRT), uma tabela: uma linha
// por ponto, uma coluna por natureza e o total embaixo. A medicao que e' so' reajuste mostra so' o grupo Reajuste.

const ORDEM = ["medicao", "projeto", "reajuste"] as const;
export const TITULO_GRUPO: Record<string, string> = {
  medicao: "Medição de execução", projeto: "Medição de projeto", reajuste: "Reajuste" };

export type Grupo = { natureza: string; titulo: string; entradas: Entrada[] };
export type Layout =
  | { tipo: "grupos"; grupos: Grupo[] }
  | { tipo: "pontos"; grupos: Grupo[]; pontos: string[]; celula: (natureza: string, ponto: string) => Entrada };

/** O ponto de faturamento no fim do rotulo: "Valor do projeto (Terminal do CPA)" -> "Terminal do CPA". */
export const pontoDoRotulo = (rotulo: string) => rotulo.match(/\(([^()]+)\)\s*$/)?.[1].trim() ?? null;

/** Como os campos se arrumam: por natureza e, quando toda natureza tem os mesmos pontos (dois ou mais, um campo por
 *  ponto), em tabela. O parentese que nao e' ponto ("cheio do consórcio", "total") nao se repete entre as naturezas
 *  com os mesmos nomes, e o campo cai na arrumacao por grupos. */
export function arrumarEntradas(entradas: Entrada[], tipoMedicao?: string, valores: Record<string, string> = {}): Layout {
  // natureza que nao esta' em ORDEM (o backend hoje so' aceita as tres) ganha grupo proprio no fim: nenhum campo some
  const naturezas = [...ORDEM, ...new Set(entradas.map(e => e.natureza).filter(n => !(ORDEM as readonly string[]).includes(n)))];
  let grupos: Grupo[] = naturezas.map(n => ({ natureza: n, titulo: TITULO_GRUPO[n] ?? n, entradas: entradas.filter(e => e.natureza === n) }))
    .filter(g => g.entradas.length > 0);
  // a pagina da medicao que e' so' reajuste nao pede o valor das medicoes (ele e' da medicao principal). O grupo que ja'
  // tem valor (o "Gerar novamente" parte da versao vigente) continua a vista: valor escondido nao vai ao servidor calado.
  const vazio = (g: Grupo) => g.entradas.every(e => !(valores[e.chave] ?? "").trim());
  if (tipoMedicao === "reajuste" && grupos.some(g => g.natureza === "reajuste"))
    grupos = grupos.filter(g => g.natureza === "reajuste" || !vazio(g));
  const pontosDe = (g: Grupo) => g.entradas.map(e => pontoDoRotulo(e.rotulo));
  const primeiro = grupos[0] ? pontosDe(grupos[0]) : [];
  const mesmos = (p: (string | null)[]) => p.length === primeiro.length && new Set(p).size === p.length
    && p.every(x => x !== null && primeiro.includes(x));
  const temPontos = primeiro.length >= 2 && grupos.every(g => mesmos(pontosDe(g)));
  // a tabela so' vale com mais de uma natureza; com uma so', o titulo do grupo e os rotulos ja' dizem tudo
  if (!temPontos || grupos.length < 2 && tipoMedicao !== "reajuste") return { tipo: "grupos", grupos };
  const pontos = primeiro as string[];
  return { tipo: "pontos", grupos, pontos,
    celula: (n, p) => grupos.find(g => g.natureza === n)!.entradas.find(e => pontoDoRotulo(e.rotulo) === p)! };
}

/** "1.234,56" ou "-10,01" (o texto do CampoValor) em centavos; vazio e' zero. */
export const centavosDoTexto = (t: string) => {
  const d = t.replace(/\D/g, "");
  return d ? (t.trim().startsWith("-") ? -1 : 1) * Number(d) : 0;
};

export default function EspelhoEntradas({ entradas, tipoMedicao, valores, aoMudar }: {
  entradas: Entrada[]; tipoMedicao?: string; valores: Record<string, string>; aoMudar: (chave: string, valor: string) => void;
}) {
  const layout = arrumarEntradas(entradas, tipoMedicao, valores);
  const idBase = useId();
  const campo = (en: Entrada, rotulado: boolean) => (
    // issue #589: o reajuste negativo entra com o sinal (abate na nota da medicao)
    <CampoValor id={`esp-${en.chave}`} name={en.chave} className="k-campo__entrada k-num" placeholder="R$ 0,00…"
      comSinal={en.natureza === "reajuste"} value={valores[en.chave] ?? ""} aria-label={rotulado ? undefined : en.rotulo}
      onChange={v => aoMudar(en.chave, v)} />
  );
  if (layout.tipo === "grupos") return (
    <>
      {layout.grupos.map(g => (
        <section key={g.natureza} className="k-form__secao" aria-labelledby={`${idBase}-${g.natureza}`}>
          <h4 className="k-form__secao-titulo" id={`${idBase}-${g.natureza}`}>{g.titulo}</h4>
          <Grade n={g.entradas.length === 1 ? 2 : 4}>
            {g.entradas.map(en => <Campo key={en.chave} rotulo={en.rotulo} id={`esp-${en.chave}`}>{campo(en, true)}</Campo>)}
          </Grade>
        </section>
      ))}
    </>
  );
  const total = (g: Grupo) => g.entradas.reduce((t, e) => t + centavosDoTexto(valores[e.chave] ?? ""), 0);
  return (
    <section className="k-form__secao" aria-labelledby={`${idBase}-tabela`}>
      <h4 className="k-form__secao-titulo" id={`${idBase}-tabela`}>{layout.grupos.map(g => g.titulo).join(" e ")}</h4>
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta espelho-entradas">
          <thead className="k-tabela__cabeca">
            <tr>
              <th scope="col">Local</th>
              {layout.grupos.map(g => <th key={g.natureza} scope="col" className="k-tabela__num">{g.titulo}</th>)}
            </tr>
          </thead>
          <tbody>
            {layout.pontos.map(p => (
              <tr key={p} className="k-tabela__linha">
                <th scope="row">{p}</th>
                {layout.grupos.map(g => <td key={g.natureza}>{campo(layout.celula(g.natureza, p), false)}</td>)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="k-tabela__linha espelho-entradas__total">
              <th scope="row">Total</th>
              {layout.grupos.map(g => <td key={g.natureza} className="k-tabela__num k-num" aria-label={`Total ${g.titulo}`}>{brl(total(g))}</td>)}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

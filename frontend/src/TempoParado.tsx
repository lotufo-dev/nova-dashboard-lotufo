import { datasDaRevisao, fraseDoTempo, seloDaRevisao, textoDoTempo, type Parada, type Revisao } from "./parada";
import Selo from "./Selo";
import { fmtDiaNoAno } from "./tempo";
import "./barraDePassos.css";

// TempoParado (#805, familia de valor "tempo parado" de docs/identidade-visual.md): ha' quantos dias uteis a medicao
// esta' na situacao atual, no selo da situacao que o SERVIDOR leu (os limites do SIGA; no Pagamento, nunca critico,
// docs/adr/0022). Aqui nao ha' conta nem limite: so' o desenho (o tipo e o texto estao em parada.ts).

/** O selo do tempo parado. Nenhuma tela fala de prazo do orgao nem de data esperada (decisao do dono de 03/12/2026).
 *  Na medicao reapresentada (#914, desenho escolhido pelo dono em 26/11/2026), o selo "Rev. N" ao lado do dos dias e,
 *  abaixo, as duas datas numa linha: o primeiro protocolo (de onde os dias contam) e o ultimo envio; a de
 *  protocolo unico nao ganha nada. Sem a data do evento, "—". `frase`: o
 *  tempo dito em frase ("há 4 dias úteis", "desde hoje"), para o cartao de medicao do Resumo das medicoes, que nao tem
 *  a coluna "Parada há" por cima; ali, sem a data do evento, nada aparece. `comPrimeiro={false}`: a revisao sem o
 *  "1º protocolo", onde a linha ja' tem a coluna da data do protocolo. */
export default function TempoParado({ parada, frase = false, comPrimeiro = true }: { parada: Parada; frase?: boolean; comPrimeiro?: boolean }) {
  if (parada.dias_uteis === null) return frase ? null : <span className="tempo-parado tempo-parado--sem">—</span>;
  return (
    <span className="tempo-parado">
      <span className="tempo-parado__selos">
        <Selo situacao={parada.situacao ?? undefined}>{frase ? fraseDoTempo(parada) : textoDoTempo(parada)}</Selo>
        {parada.revisao && <>{" "}<SeloRevisao revisao={parada.revisao} /></>}
      </span>
      {parada.revisao && <DatasDaRevisao partes={datasDaRevisao(parada.revisao, d => fmtDiaNoAno(d), comPrimeiro)} className="tempo-parado__revisao" />}
    </span>
  );
}

/** As datas da revisao (#914) numa linha, cada parte inteira (`.revisao-datas__parte`): quebra so' no " · ". */
export function DatasDaRevisao({ partes, className }: { partes: string[]; className?: string }) {
  return (
    <span className={className}>
      {partes.map((p, i) => <span key={p}>{i > 0 && " · "}<span className="revisao-datas__parte">{p}</span></span>)}
    </span>
  );
}

/** O selo da revisao (#914): informacao, nao situacao, entao neutro, sem cor nem glifo. Na tela, "Rev. 1"; para o
 *  leitor de tela, por extenso ("revisão 1, reapresentada uma vez"). */
export function SeloRevisao({ revisao }: { revisao: Revisao }) {
  const { curto, extenso } = seloDaRevisao(revisao);
  return <Selo className="selo--revisao"><span aria-hidden="true">{curto}</span><span className="sr-only">{extenso}</span></Selo>;
}

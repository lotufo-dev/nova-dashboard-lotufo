import { Fragment, useCallback, useState } from "react";
import { FrcConsorcio, type SituacaoFrc } from "./Frc";
import type { Medicao } from "./Medicoes";
import { Notas, type ContagemNotas } from "./Notas";
import { Selo } from "./pecasKit";
import { CabecaBloco, EsperaLeitura, FeitoEm } from "./medicaoKit";

// O passo 4 da pagina da medicao (Notas), no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js pNotas e
// pNotasConsorcio): o corpo que a pagina poe no painel do passo aberto, no lugar do bloco antigo (Notas + FRC por metade).
// "Notas fiscais" com o selo "n de N" somado nas metades; uma tabela por metade (a execucao e o reajuste da mesma
// competencia, issue #188), cada uma com a sua area de soltar, porque a nota anexada vai para a medicao do bloco; em
// consorcio, a "Fatura do consórcio" da metade. A diretoria so' le: "Responsável: faturamento" e as tabelas.

/** Espelho sem nota ha' tantos dias uteis no passo: a area de soltar chama a atencao (pedidos comuns de 03/12/2026). */
export const DIAS_PARA_CHAMAR_ATENCAO = 7;

export type MetadeNotas = {
  medicao: Medicao;
  /** o titulo do bloco no par ("Execução · 27ª Medição"); sem ele, a tabela vai sem titulo */
  rotulo?: string;
  podeEditar: boolean;      // anexar, registrar a nota digitada, justificar e declarar completas
  podeDesfazer: boolean;    // so' o admin desfaz o vinculo (issue #71)
  podeEditarFrc: boolean;   // gerar a FRC
};

export type PropsPassoNotas = {
  metades: MetadeNotas[];
  /** muda quando a FRC muda as notas: as tabelas releem */
  versaoNotas: number;
  /** muda quando as notas mudam: a FRC rele */
  versaoFrc: number;
  aoMudarNotas: () => void;
  aoMudarFrc: () => void;
  /** passo feito: o "Feito em …" no alto e a area de soltar so' quando ainda falta nota */
  feito?: boolean;
  feitoEm?: string | null;
  atual?: string | null;
  aoIrAtual?: () => void;
  /** dias uteis da medicao no passo (/api/medicoes/andamento, `parada.dias_uteis`) */
  diasParado?: number | null;
};

export function PassoNotas({ metades, versaoNotas, versaoFrc, aoMudarNotas, aoMudarFrc, feito = false, feitoEm, atual, aoIrAtual,
  diasParado }: PropsPassoNotas) {
  const [contagens, setContagens] = useState<Record<number, ContagemNotas>>({});
  const [consorcios, setConsorcios] = useState<Record<number, string>>({});
  const contar = useCallback((id: number, c: ContagemNotas) => setContagens(atual => (
    atual[id]?.feitas === c.feitas && atual[id]?.total === c.total ? atual : { ...atual, [id]: c })), []);
  const lerFrc = useCallback((id: number, s: SituacaoFrc) => setConsorcios(atual => {
    const nome = s.disponivel || s.consorcio ? s.consorcio ?? "consórcio" : "";
    return (atual[id] ?? "") === nome ? atual : { ...atual, [id]: nome };
  }), []);

  const ids = metades.map(x => x.medicao.id);
  const feitas = ids.reduce((t, id) => t + (contagens[id]?.feitas ?? 0), 0);
  const total = ids.reduce((t, id) => t + (contagens[id]?.total ?? 0), 0);
  const leitura = metades.every(x => !x.podeEditar && !x.podeDesfazer && !x.podeEditarFrc);
  const consorcio = ids.some(id => !!consorcios[id]);
  const forte = !feito && (diasParado ?? 0) >= DIAS_PARA_CHAMAR_ATENCAO;

  return (
    <div className="k-pilha k-pilha--6" id="notas">
      {feito && feitoEm && <FeitoEm data={feitoEm} atual={atual} aoIrAtual={aoIrAtual} />}
      {!feito && leitura && <EsperaLeitura texto="Responsável: faturamento" />}
      <CabecaBloco h="h3" titulo="Notas fiscais" sub={consorcio ? "Valores integrais do consórcio" : undefined}
        lado={total > 0 ? <Selo pequeno tom={feitas === total ? "bom" : "alerta"}>{`${feitas} de ${total}`}</Selo> : undefined} />
      {metades.map(x => (
        <Fragment key={`${x.medicao.id}-${versaoNotas}`}>
          <Notas medicao={x.medicao} rotulo={x.rotulo} podeEditar={x.podeEditar} podeDesfazer={x.podeDesfazer} aoMudar={aoMudarNotas}
            comFrc={!!consorcios[x.medicao.id]} forte={forte} feito={feito} aoContar={c => contar(x.medicao.id, c)} />
          <FrcConsorcio medicaoId={x.medicao.id} podeEditar={x.podeEditarFrc} versao={versaoFrc} aoMudar={aoMudarFrc}
            aoLer={s => lerFrc(x.medicao.id, s)} semSoltar />
        </Fragment>
      ))}
    </div>
  );
}

export default PassoNotas;

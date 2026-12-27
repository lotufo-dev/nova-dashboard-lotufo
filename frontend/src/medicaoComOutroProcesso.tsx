import { IconeKit } from "./iconesKit";
import type { MedicaoDaObraSiga } from "./siga";
import { fmtMesAno } from "./tempo";

// A medicao que ja' tem outro processo do SIGA: a marca na lista e a confirmacao, as mesmas nas duas janelas que ligam um
// processo a' medicao (Acompanhar processo e Corrigir categoria). Ligar dois e' permitido, mas o sistema passa a olhar o
// mais novo: sem o aviso, um engano na lista tirava dos avisos o processo que estava parado.

/** Os outros processos da medicao, para o texto ("SEC-PRO-2026/00109, nº 12"); null quando nao ha'. */
export function outrosProcessos(m: MedicaoDaObraSiga | null): string | null {
  return m?.processos.length ? m.processos.map(x => x.numero ?? `nº ${x.id}`).join(", ") : null;
}

/** As que ja' tem processo vao para o fim da lista. */
export function semProcessoAntes(lista: MedicaoDaObraSiga[]): MedicaoDaObraSiga[] {
  return [...lista.filter(m => !m.processos.length), ...lista.filter(m => m.processos.length)];
}

/** "9ª Medição · nov/2026 (proposta) · já vinculada ao SEC-PRO-2026/00109" */
export function rotuloDaMedicao(m: MedicaoDaObraSiga, marca = ""): string {
  const outros = outrosProcessos(m);
  return `${m.titulo}${m.competencia ? ` · ${fmtMesAno(m.competencia)}` : ""}${marca}${outros ? ` · já vinculada ao ${outros}` : ""}`;
}

export function ConfirmarOutroProcesso({ id, m, ato, confirma, aoMudar, desligado, erro }: {
  id: string; m: MedicaoDaObraSiga; ato: string; confirma: boolean; aoMudar: (v: boolean) => void; desligado?: boolean; erro?: string;
}) {
  return (
    <div className="k-form__largo k-pilha k-pilha--2">
      <div className="k-aviso k-aviso--alerta k-aviso--linha"><IconeKit nome="alerta" className="k-aviso__icone" />
        <p className="k-aviso__texto">A <b>{m.titulo}</b> já está vinculada ao processo <b>{outrosProcessos(m)}</b>. {ato}, ela fica vinculada aos dois processos.</p></div>
      <fieldset className="k-form__conjunto" data-estado={erro ? "erro" : undefined}>
        <legend className="k-so-leitor">Confirmação</legend>
        <div className="k-form__opcoes k-form__opcoes--coluna">
          <label className="k-marcar"><input className="k-marcar__caixa" type="checkbox" checked={confirma} disabled={desligado}
            aria-invalid={erro ? true : undefined} aria-describedby={erro ? `${id}-m` : undefined} onChange={ev => aoMudar(ev.target.checked)} />
            <span className="k-marcar__texto">Conferido: este processo também pertence à {m.titulo}</span></label>
        </div>
        {erro && <p className="k-campo__mensagem" id={`${id}-m`}><IconeKit nome="info" className="k-icone--14" />{erro}</p>}
      </fieldset>
    </div>
  );
}

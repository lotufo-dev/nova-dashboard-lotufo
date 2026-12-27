import { useEffect, useState } from "react";
import { IconeSeta } from "./icones";
import Selo from "./Selo";

// Checklist de pecas e anexos (F-67), o mesmo no protocolo e no oficio: tres colunas, peca, situacao em Selo
// e acao alinhada a' direita, com o nome do arquivo sob a peca. A situacao
// vem de quem chama: "falta" e' Atencao porque o servidor trata peca exigida sem anexo como pendencia que
// se envia com justificativa (nunca como bloqueio), e so' a certidao e' Critico (D10, Pendencias.tsx).
// Remover age no primeiro clique (#1046, filha da #1004): quem chama mostra a mensagem flutuante com o Desfazer de
// 15 s, que o servidor honra (`desfazer.remocao`). Substitui o "Confirmar a remocao" da issue #28.

export type ArquivoChecklist = { id: number; nome: string; tamanho: number };
export type ItemChecklist = {
  chave: string; rotulo: string;
  situacao: "anexada" | "falta" | "opcional" | "no_oficio";      // no_oficio: vai dentro da carta de ofício assinada (#462)
  arquivos: ArquivoChecklist[];
  aceita?: string;                                // extensoes do seletor de arquivo
  semAnexar?: boolean;                            // grupo que so' lista arquivos (tipo que a familia nao pede)
  semRemover?: boolean;                           // arquivo que o sistema gera e que vai sempre (a curva S do prazo)
};

function SeloSituacao({ situacao }: { situacao: ItemChecklist["situacao"] }) {
  return situacao === "anexada" ? <Selo situacao="feito">Anexada</Selo>
    : situacao === "falta" ? <Selo situacao="breve">Falta</Selo>
    : situacao === "no_oficio" ? <Selo>Na carta de ofício assinada</Selo>
    : <Selo>Opcional</Selo>;
}

export default function Checklist({ itens, legenda, editavel, ocupado, aoAnexar, aoRemover }: {
  itens: ItemChecklist[]; legenda: string; editavel: boolean; ocupado: boolean;
  aoAnexar: (chave: string, input: HTMLInputElement) => void; aoRemover: (arquivoId: number, nome: string) => void;
}) {
  return (
    <table className="checklist-pecas">
      <caption className="sr-only">{legenda}</caption>
      <thead>
        <tr>
          <th scope="col">Peça</th>
          <th scope="col">Situação</th>
          <th scope="col" className="checklist-pecas__acao">Ação</th>
        </tr>
      </thead>
      <tbody>
        {itens.map(it => (
          <tr key={it.chave}>
            <th scope="row">
              <span className="checklist-pecas__nome">{it.rotulo}</span>
              {it.arquivos.map(a => (
                <span key={a.id} className="checklist-pecas__arquivo" title={a.nome}>
                  {a.nome}
                </span>
              ))}
            </th>
            <td><SeloSituacao situacao={it.situacao} /></td>
            <td className="checklist-pecas__acao">
              {editavel && (
                <div className="checklist-pecas__botoes">
                  {!it.semAnexar && (
                    <label className="btn btn--pequeno espelho__anexar">
                      Anexar
                      <input type="file" className="espelho__arquivo" aria-label={`Anexar ${it.rotulo}`}
                        name={`anexo-${it.chave}`} accept={it.aceita ?? ".xlsx,application/pdf"}
                        // `disabled` tiraria o foco de quem escolheu o arquivo pelo teclado
                        aria-disabled={ocupado || undefined} onClick={ev => { if (ocupado) ev.preventDefault(); }}
                        onChange={ev => { if (!ocupado) aoAnexar(it.chave, ev.currentTarget); }} />
                    </label>
                  )}
                  {!it.semRemover && it.arquivos.map(a => (
                    <button key={a.id} type="button" className="btn btn--pequeno" disabled={ocupado} aria-label={`Remover ${a.nome}`}
                      // o segundo clique de um clique duplo cairia no arquivo que subiu para o lugar do removido
                      onClick={ev => { if (ev.detail < 2) aoRemover(a.id, a.nome); }}>
                      Remover
                    </button>
                  ))}
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Texto da carta (protocolo e oficio): aberto enquanto o pacote nao foi montado; montado, fica recolhido
 *  (F-67) e o botao de baixar/montar fica FORA daqui, sempre a' vista. O rotulo visivel e' o proprio
 *  resumo, que da o nome acessivel ao campo. */
export function CartaRecolhivel({ id, linhas, valor, desabilitado, aoMudar, montada }: {
  id: string; linhas: number; valor: string; desabilitado: boolean; aoMudar: (v: string) => void;
  montada: boolean;
}) {
  const [aberta, setAberta] = useState(!montada);
  const titulos = /^# /m.test(valor);
  // o pacote acabou de ser montado: a carta recolhe, e reabrir e' escolha de quem vai editar
  useEffect(() => { if (montada) setAberta(false); }, [montada]);
  return (
    <details className="carta-rec" open={aberta} onToggle={ev => setAberta(ev.currentTarget.open)}>
      <summary>
        <IconeSeta className="icone icone--p seta" />
        <span className="campo__rotulo" id={`${id}-titulo`}>Texto da carta</span>
      </summary>
      <div className="campo">
        <textarea id={id} name={id} autoComplete="off" rows={linhas} value={valor} disabled={desabilitado}
          aria-labelledby={`${id}-titulo`} aria-describedby={titulos ? `${id}-ajuda` : undefined} onChange={e => aoMudar(e.target.value)} />
        {/* #1082: o "# " no começo da linha é a marca do título de seção (carta.py); sem a ajuda, parecia texto cru */}
        {titulos && <p className="campo__nota" id={`${id}-ajuda`}>A linha que começa com # sai na carta como título de seção, em negrito e sem o #.</p>}
      </div>
    </details>
  );
}

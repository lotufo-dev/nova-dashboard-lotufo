import { useEffect, useState } from "react";
import { api } from "./api";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Janela } from "./pecasKit";
import { cliqueSimples, hrefDe, type Ir, type Rota } from "./rota";
import { quandoFoi } from "./Sino";

// A JANELA DO PRIMEIRO ACESSO DO DIA (issue #957, P18, decisao do dono de 05/12/2026): no primeiro acesso de cada dia,
// o que entrou em "Acoes pendentes" desde o acesso anterior (orgao respondeu, nota emitida, protocolo recebido, medicao
// aprovada), cada item com o link para a medicao. Quem decide se mostra e' o servidor (POST /api/inicio/janela-do-dia,
// `janela_do_dia.py`), que tambem conta o acesso: a tela pede uma vez ao montar a moldura e so' abre se ele mandar.
// A diretoria nao tem a janela (a moldura nao a desenha, e o servidor recusa).

export type TipoNovidade = "resposta" | "nota_emitida" | "protocolo" | "aprovada";
export type Novidade = {
  tipo: TipoNovidade; titulo: string; medicao_id: number; contrato_id: number; medicao: string; obra: string;
  quando: string;
};
type Resposta = { mostrar: boolean; desde: string | null; itens: Novidade[] };

/** Onde cada novidade se resolve na pagina da medicao. */
const SECAO: Record<TipoNovidade, string | undefined> = {
  resposta: "respostas", nota_emitida: "passo-5", aprovada: "passo-4", protocolo: undefined,
};
const ICONE: Record<TipoNovidade, NomeIconeKit> = {
  resposta: "balao", nota_emitida: "nota", protocolo: "documento", aprovada: "feito",
};

/** Um pedido por carga da pagina: o servidor conta o acesso a cada pedido, e a montagem dupla (StrictMode, remontagem da
 *  moldura) nao pode gastar o "primeiro acesso do dia" num pedido cujo resultado ninguem ve. */
let pedido: Promise<Resposta> | null = null;
export function esquecerPedidoDoDia() { pedido = null; }

export default function JanelaDoDia({ ir }: { ir: Ir }) {
  const [dados, setDados] = useState<Resposta | null>(null);
  const [aberta, setAberta] = useState(false);

  useEffect(() => {
    let vivo = true;
    // sem leitura, nada se mostra: a janela e' um resumo, o sino e as filas continuam com tudo
    pedido ??= api<Resposta>("/api/inicio/janela-do-dia", { method: "POST" });
    pedido
      .then(r => { if (vivo && r.mostrar && r.itens.length) { setDados(r); setAberta(true); } })
      .catch(() => {});
    return () => { vivo = false; };
  }, []);

  if (!dados || !aberta) return null;
  const fechar = () => setAberta(false);
  return (
    <Janela titulo="Desde o seu último acesso" aoFechar={fechar} largura="media" focoInicial="janela"
      texto={dados.desde ? `Último acesso ${quandoFoi(dados.desde)}` : undefined}
      pe={<button type="button" className="k-botao k-botao--primario" onClick={fechar}>Entendi</button>}>
      <ul className="k-lista" aria-label="O que entrou em Ações pendentes">
        {dados.itens.map(n => {
          const para: Rota = { tela: "medicao", obra: n.contrato_id, id: n.medicao_id };
          const secao = SECAO[n.tipo];
          return (
            <li key={`${n.tipo}-${n.medicao_id}`} className="k-lista__item">
              <span className="k-lista__icone"><IconeKit nome={ICONE[n.tipo]} /></span>
              <span className="k-lista__textos">
                <a className="k-lista__titulo" href={hrefDe(para, undefined, secao)}
                  onClick={ev => { if (cliqueSimples(ev)) { ev.preventDefault(); fechar(); ir(para, secao ? { secao } : undefined); } }}>
                  {n.titulo}
                </a>
                <span className="k-lista__apoio">{n.obra} · {n.medicao} · {quandoFoi(n.quando)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </Janela>
  );
}

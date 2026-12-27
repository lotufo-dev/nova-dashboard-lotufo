import { useEffect, useState } from "react";
import { api, EVENTO_SESSAO_VOLTOU } from "./api";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Janela } from "./pecasKit";
import { cliqueSimples, hrefDe, type Ir, type Rota } from "./rota";
import { quandoFoi } from "./Sino";
import { esquecerUso, telaEmUso } from "./usoDaTela";
import { semContar } from "./velocidade";

// A JANELA DO PRIMEIRO ACESSO DO DIA (issue #957, P18, decisao do dono de 05/12/2026): no primeiro acesso de cada dia,
// o que entrou em "Acoes pendentes" desde o acesso anterior (orgao respondeu, nota emitida, protocolo recebido, medicao
// aprovada), cada item com o link para a medicao. Quem decide se mostra e' o servidor (POST /api/inicio/janela-do-dia,
// `janela_do_dia.py`), que tambem conta o acesso: a tela pede uma vez ao montar a moldura e so' abre se ele mandar.
// O pedido sai com a moldura, sem esperar os dados da tela como o sino: o que chega depois entraria por cima de quem ja' le. Se a pessoa ja'
// mexeu na tela quando a resposta chega (rede lenta), a janela espera a proxima tela que ela abrir.
// A diretoria nao tem a janela (a moldura nao a desenha, e o servidor recusa).

export type TipoNovidade = "resposta" | "nota_emitida" | "protocolo" | "aprovada";
export type Novidade = {
  tipo: TipoNovidade; titulo: string; medicao_id: number; contrato_id: number; medicao: string; obra: string;
  quando: string;
};
type Resposta = { mostrar: boolean; desde: string | null; itens: Novidade[] };

/** Onde cada novidade se resolve na pagina da medicao. */
const SECAO: Record<TipoNovidade, string | undefined> = {
  resposta: "respostas", nota_emitida: "passo-5", aprovada: "passo-3", protocolo: undefined,
};
const ICONE: Record<TipoNovidade, NomeIconeKit> = {
  resposta: "balao", nota_emitida: "nota", protocolo: "documento", aprovada: "feito",
};

/** Um pedido por pessoa e por dia: o servidor conta o acesso a cada pedido, e a montagem dupla (StrictMode, remontagem
 *  da moldura) nao pode gastar o "primeiro acesso do dia" num pedido cujo resultado ninguem ve. A troca de conta e a
 *  aba que fica aberta de um dia para o outro pedem de novo (a chave muda). */
const pedidos = new Map<string, Promise<Resposta>>();
export function esquecerPedidoDoDia() { pedidos.clear(); }
const dois = (n: number) => String(n).padStart(2, "0");
function chave(usuarioId: number, agora = new Date()): string {
  return `${usuarioId}:${agora.getFullYear()}-${dois(agora.getMonth() + 1)}-${dois(agora.getDate())}`;
}

export default function JanelaDoDia({ rota, ir, usuarioId }: { rota: Rota; ir: Ir; usuarioId: number }) {
  const [dados, setDados] = useState<Resposta | null>(null);
  const [guardada, setGuardada] = useState(false);

  useEffect(() => {
    let vivo = true;
    const receber = (r: Resposta) => { if (vivo && r.mostrar && r.itens.length) { setDados(r); setGuardada(telaEmUso()); } };
    const pedir = () => {
      const k = chave(usuarioId);
      if (pedidos.has(k)) return;
      esquecerUso();      // o que a pessoa fez ate' aqui foi para chegar (a senha, o link) ou e' de ontem, na aba que ficou aberta
      // sem leitura, nada se mostra: a janela e' um resumo, o sino e as filas continuam com tudo
      const p = semContar(() => api<Resposta>("/api/inicio/janela-do-dia", { method: "POST" }));
      pedidos.set(k, p);
      p.then(receber)
        .catch(() => { pedidos.delete(k); });     // sem resposta (sessao expirada, rede): a proxima volta pede de novo
    };
    const aoVoltar = () => { if (document.visibilityState !== "hidden") pedir(); };
    // a primeira montagem desta pessoa hoje, ou o pedido que ja' saiu (montagem dupla): o resultado e' o mesmo
    const ja = pedidos.get(chave(usuarioId));
    if (ja) ja.then(receber).catch(() => {});
    else pedir();
    document.addEventListener("visibilitychange", aoVoltar);
    window.addEventListener("focus", aoVoltar);
    window.addEventListener(EVENTO_SESSAO_VOLTOU, aoVoltar);
    return () => {
      vivo = false;
      document.removeEventListener("visibilitychange", aoVoltar);
      window.removeEventListener("focus", aoVoltar);
      window.removeEventListener(EVENTO_SESSAO_VOLTOU, aoVoltar);
    };
  }, [usuarioId]);

  // a tela mudou: a janela guardada abre com a nova
  useEffect(() => setGuardada(false), [rota]);

  if (!dados || guardada) return null;
  const fechar = () => setDados(null);
  return (
    <Janela titulo="Desde o seu último acesso" aoFechar={fechar} largura="media" focoInicial="janela"
      focoAoFechar={() => document.getElementById("conteudo")}
      texto={dados.desde ? `Último acesso ${quandoFoi(dados.desde)}` : undefined}
      pe={<button type="button" className="k-botao k-botao--primario" onClick={fechar}>Entendi</button>}>
      <ul className="k-lista" aria-label="O que entrou em Ações pendentes">
        {dados.itens.map(n => {
          const para: Rota = { tela: "medicao", obra: n.contrato_id, id: n.medicao_id };
          const secao = SECAO[n.tipo];
          return (
            <li key={`${n.titulo}-${n.medicao_id}`} className="k-lista__item">
              <span className="k-lista__icone"><IconeKit nome={ICONE[n.tipo]} /></span>
              <span className="k-lista__textos">
                <a className="k-lista__titulo" href={hrefDe(para, undefined, secao)}
                  aria-label={`${n.titulo}: ${n.obra}, ${n.medicao}`}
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

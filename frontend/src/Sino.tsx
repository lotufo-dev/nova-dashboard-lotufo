import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, EVENTO_SESSAO_VOLTOU } from "./api";
import { EVENTO_CONTA_MICROSOFT } from "./contaMicrosoft";
import { IconeKit } from "./iconesKit";
import { TentarNovamente } from "./pecasKit";
import { apareceuNaTela, EVENTO_LEITURA_FEITA, EVENTO_RESPOSTAS_LIDAS, EVENTO_RESPOSTAS_NA_TELA } from "./respostasOrgao";
import { cliqueSimples, hrefDe, type AbaAdmin, type Ir, type Rota } from "./rota";
import { diaHora, diaLocal } from "./tempo";
import { useUmaPorVez } from "./umaPorVez";
import { depoisDaTela, semContar } from "./velocidade";

// O SINO do topo (moldura do kit, decisoes do dono de 03/12/2026, docs/identidade-ta.md, secao "Moldura"): o que falhou
// ou chegou e pede olhar, cada item com o link para onde se resolve. O servidor junta os itens com o recorte do perfil e
// na ordem da gravidade (GET /api/sino): rotinas paradas (so' administracao), envio da nota retido, e-mails nao enviados e
// conta Microsoft, respostas do orgao; no mesmo nivel, o mais novo primeiro; sem os titulos "Falhas" e "Respostas".
// A bolinha do botao mostra o numero de itens ("9+" acima de 9): vermelha se houver falha, azul se so' houver respostas;
// sem item, ou sem leitura, nao ha' bolinha (nao se afirma o que nao se sabe). Enquanto houver item que a pessoa ainda
// nao viu no painel, o pulso laranja em volta da bolinha (#957, P17). A diretoria nao tem sino (a moldura nao o
// desenha). A resposta do orgao tem o X de dispensar, que a marca como vista, como abri-la.

type Destino =
  | { tipo: "medicao"; contrato_id: number; medicao_id: number; passo?: "envio" | "analise" | "notas" | "planilha" | "espelhos" }
  | { tipo: "prazos"; contrato_id: number }
  | { tipo: "conta" }
  // a aba e o cartao da Administracao onde o item se resolve (`sino.py`: Monitoramento, ancora do cartao do servico)
  | { tipo: "admin"; aba?: string; secao?: string };

export type ItemSino = {
  id: string; tipo: "falha" | "resposta"; nivel: number; titulo: string; objeto: string; quando: string; destino: Destino;
  /** so' na resposta do orgao: a medicao e a ultima resposta mostrada, para marcar como vista */
  medicao_id?: number; ate?: number;
  /** as que a pessoa ainda nao viu: o aviso sai sozinho quando todas passaram pela tela */
  ids?: number[];
  /** a linha da medicao: o que alguem escreveu, ou o aviso de que o e-mail ao orgao ou o do espelho voltou */
  grupo?: "resposta" | "faturamento" | "empresa" | "terceiro" | "devolucao" | "devolucao_espelho";
};
/** Cada linha tem o seu visto: dispensar o e-mail devolvido nao da' a resposta da mesma medicao como vista. */
const chaveDaLinha = (i: ItemSino) => `${i.grupo ?? "resposta"}:${i.medicao_id}`;

/** Le de novo a cada 5 minutos (a leitura das respostas do orgao tambem roda a cada 5; o sino rele depois de cada uma). */
const INTERVALO_MS = 5 * 60_000;

/** #957 (P17): os itens que a pessoa ja' viu ao abrir o painel, guardados no navegador. Enquanto houver item fora desta
 *  lista, o sino pulsa (o pulso laranja do TailAdmin, unica excecao ao laranja so' no logo; docs/adr/0019). */
const CHAVE_VISTOS = "sino-itens-vistos";
function lerVistos(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(CHAVE_VISTOS) ?? "[]") as string[]); } catch { return new Set(); }
}
function gravarVistos(ids: string[]) {
  try { localStorage.setItem(CHAVE_VISTOS, JSON.stringify(ids)); } catch { /* sem armazenamento: o pulso volta na proxima leitura */ }
}

/** Abre o sino de fora dele (Minha conta, "Ver envios com falha"): a lista abre e e' lida de novo. */
export const EVENTO_ABRIR_SINO = "sino-abrir";

const ABAS: readonly AbaAdmin[] = ["conferencia", "usuarios", "auditoria", "cadastro", "envios"];

const PASSO: Record<string, string> = { planilha: "passo-1", analise: "respostas", espelhos: "passo-3", notas: "passo-4", envio: "passo-5" };

export function rotaDoDestino(d: Destino): { para: Rota; secao?: string } {
  switch (d.tipo) {
    case "medicao": return { para: { tela: "medicao", obra: d.contrato_id, id: d.medicao_id }, secao: d.passo ? PASSO[d.passo] : undefined };
    case "prazos": return { para: { tela: "obra", id: d.contrato_id, aba: "prazos" } };
    case "conta": return { para: { tela: "conta" } };
    case "admin": {
      const aba = d.aba && d.aba !== "monitoramento" && (ABAS as readonly string[]).includes(d.aba) ? d.aba as AbaAdmin : undefined;
      return { para: aba ? { tela: "admin", aba } : { tela: "admin" }, secao: d.secao || undefined };
    }
  }
}

/** "há 40 min", "hoje às 07:00", "ontem às 16:40", "28/11 às 09:10" (o mesmo jeito do prototipo aprovado), em Cuiaba. */
export function quandoFoi(iso: string, agora = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const min = Math.floor((agora.getTime() - d.getTime()) / 60_000);
  if (min >= 0 && min < 60) return min <= 1 ? "agora" : `há ${min} min`;
  return diaHora(iso, diaLocal(agora.toISOString()) ?? undefined);
}

export default function Sino({ ir }: { ir: Ir }) {
  const [itens, setItens] = useState<ItemSino[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [lendo, setLendo] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [abaixo, setAbaixo] = useState(0);
  const [vistos, setVistos] = useState<Set<string>>(lerVistos);
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const lista = useRef<HTMLUListElement>(null);
  const fechar = useRef<HTMLButtonElement>(null);
  // as respostas dispensadas nesta sessao (linha -> ultima resposta vista): a leitura que chega depois nao as traz de volta
  const vistas = useRef(new Map<string, number>());
  const umaPorVez = useUmaPorVez();
  // a ultima resposta que o sino ja' conhece; null ate' a primeira leitura (a pagina aberta acabou de ler as dela)
  const conhecida = useRef<number | null>(null);

  // Duas leituras podem estar no ar (a do intervalo e a do fim da leitura das respostas): so' a ultima pedida vale, e
  // nenhuma grava depois de a peca sair da tela.
  const pedido = useRef(0);
  const vivo = useRef(true);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);

  const ler = useCallback(() => {
    const meu = ++pedido.current;
    const vale = () => vivo.current && meu === pedido.current;
    setLendo(true);
    semContar(() => api<{ itens: ItemSino[] }>("/api/sino"))
      .then(r => {
        if (!vale()) return;
        setFalhou(false);
        // a resposta que o servidor (a cada 10 minutos) ou um colega leu: a pagina aberta ainda nao a tem
        const ultima = Math.max(0, ...(r?.itens ?? []).map(i => (i.tipo === "resposta" ? i.ate ?? 0 : 0)));
        if (conhecida.current !== null && ultima > conhecida.current) window.dispatchEvent(new Event(EVENTO_RESPOSTAS_LIDAS));
        conhecida.current = Math.max(ultima, conhecida.current ?? 0);
        setItens((r?.itens ?? []).filter(i => !(i.tipo === "resposta" && i.medicao_id !== undefined
          && (i.ate ?? 0) <= (vistas.current.get(chaveDaLinha(i)) ?? -1))));
      })
      .catch(() => { if (vale()) setFalhou(true); })
      .finally(() => { if (vale()) setLendo(false); });
  }, []);

  useEffect(() => {
    const desistir = depoisDaTela(ler);
    const id = window.setInterval(ler, INTERVALO_MS);
    window.addEventListener(EVENTO_LEITURA_FEITA, ler);
    // o 401 da leitura abre a janela "Sessao expirada" (api.ts); quando a sessao volta, o sino le de novo na hora
    window.addEventListener(EVENTO_SESSAO_VOLTOU, ler);
    // a conta Microsoft mudou em Minha conta (recusada, reconectada): os itens dela e dos envios que nao sairam mudam
    window.addEventListener(EVENTO_CONTA_MICROSOFT, ler);
    const abrir = () => { ler(); setAberto(true); };
    window.addEventListener(EVENTO_ABRIR_SINO, abrir);
    return () => {
      desistir();
      window.clearInterval(id);
      window.removeEventListener(EVENTO_LEITURA_FEITA, ler);
      window.removeEventListener(EVENTO_SESSAO_VOLTOU, ler);
      window.removeEventListener(EVENTO_CONTA_MICROSOFT, ler);
      window.removeEventListener(EVENTO_ABRIR_SINO, abrir);
    };
  }, [ler]);

  // Esc e clique fora fecham; o Esc devolve o foco ao sino
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!caixa.current?.contains(ev.target as Node)) setAberto(false); };
    const tecla = (ev: KeyboardEvent) => { if (ev.key === "Escape") { setAberto(false); botao.current?.focus(); } };
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", fora); document.removeEventListener("keydown", tecla); };
  }, [aberto]);

  // Quando a lista rola, o pe' diz quantos itens ainda estao abaixo (sem "Ver todas"). Ao abrir, a lista termina no fim
  // de um item inteiro: nenhum item aparece cortado atras do pe'.
  const contarAbaixo = useCallback(() => {
    const l = lista.current;
    if (!l) return;
    const fundo = l.getBoundingClientRect().bottom;
    setAbaixo([...l.querySelectorAll(".k-sino__linha")].filter(n => n.getBoundingClientRect().bottom > fundo + 1).length);
  }, []);
  useLayoutEffect(() => {
    const l = lista.current;
    if (!aberto || !l) return;
    l.style.maxHeight = "";
    l.scrollTop = 0;
    if (l.scrollHeight > l.clientHeight + 1) {
      const cabe = l.clientHeight, topo = l.getBoundingClientRect().top;
      let corte = 0;
      l.querySelectorAll(".k-sino__linha").forEach(n => { const fim = n.getBoundingClientRect().bottom - topo; if (fim <= cabe + 1) corte = Math.max(corte, fim); });
      if (corte > 0) l.style.maxHeight = `${Math.ceil(corte)}px`;
    }
    contarAbaixo();
  }, [aberto, itens, contarAbaixo]);

  function marcarVista(i: ItemSino) {
    if (i.tipo !== "resposta" || i.medicao_id === undefined) return;
    vistas.current.set(chaveDaLinha(i), i.ate ?? 0);
    setItens(atual => (atual ?? []).filter(x => x.id !== i.id));
    // falhou: a resposta volta na proxima leitura
    api(`/api/correio/respostas/vistas/${i.medicao_id}`, { method: "POST", body: JSON.stringify({ ate: i.ate, grupo: i.grupo }) }).catch(() => {});
  }

  // o clique no aviso so' leva ate' ele: visto, so' quando cada mensagem dele aparece na pagina (ou no X)
  useEffect(() => {
    const ver = () => { for (const i of itens ?? []) if (i.tipo === "resposta" && (i.ids ?? [i.ate]).every(apareceuNaTela)) marcarVista(i); };
    ver();
    window.addEventListener(EVENTO_RESPOSTAS_NA_TELA, ver);
    return () => window.removeEventListener(EVENTO_RESPOSTAS_NA_TELA, ver);
  }, [itens]);

  function dispensar(i: ItemSino, pos: number) {
    marcarVista(i);
    // o foco vai para o item que ficou no lugar (ou para o X do painel, se a lista esvaziou)
    window.setTimeout(() => {
      const novos = lista.current?.querySelectorAll<HTMLElement>(".k-sino__item");
      (novos && novos.length ? novos[Math.min(pos, novos.length - 1)] : fechar.current)?.focus();
    }, 0);
  }

  const lista_ = falhou ? [] : itens ?? [];
  const n = lista_.length;
  const pulsa = lista_.some(i => !vistos.has(i.id));
  // aberto o painel, o que ele mostra fica visto (o pulso para ate' chegar item novo)
  useEffect(() => {
    if (!aberto || itens === null || falhou) return;
    const ids = itens.map(i => i.id);
    if (ids.every(id => vistos.has(id)) && ids.length === vistos.size) return;
    gravarVistos(ids);
    setVistos(new Set(ids));
  }, [aberto, itens, falhou, vistos]);
  const temFalha = lista_.some(i => i.tipo === "falha");
  // antes da primeira leitura, so' o nome: "Sem notificações" afirmaria o que ainda nao se sabe
  const rotulo = falhou ? "Notificações, não foi possível ler" : itens === null ? "Notificações"
    : n ? `Notificações, ${n} ${n === 1 ? "item" : "itens"}` : "Sem notificações";

  return (
    <div className="k-sino" ref={caixa}>
      <button ref={botao} type="button" className="k-botao k-botao--contorno k-botao--icone k-topo__botao k-topo__botao--sino"
        aria-haspopup="dialog" aria-expanded={aberto} aria-controls="painel-sino" aria-label={rotulo}
        // quem abre antes da primeira leitura nao espera a tela terminar
        onClick={() => { if (!aberto && itens === null && !falhou) ler(); setAberto(a => !a); }}>
        <IconeKit nome="sino" />
        {pulsa && <span className="k-sino__pulso" aria-hidden="true" data-testid="sino-pulso" />}
        <span className={`k-sino__numero ${temFalha ? "k-sino__numero--ruim" : "k-sino__numero--info"}`} aria-hidden="true" hidden={n === 0}>
          {n > 9 ? "9+" : n}
        </span>
      </button>
      <section className={`k-sino__painel${abaixo ? " moldura-sino--rola" : ""}`} id="painel-sino" role="dialog" aria-labelledby="titulo-sino" hidden={!aberto}>
        <div className="k-sino__cabeca">
          <h2 className="k-sino__titulo-painel" id="titulo-sino">Notificações</h2>
          <button ref={fechar} type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-sino__fechar"
            aria-label="Fechar as notificações" onClick={() => { setAberto(false); botao.current?.focus(); }}>
            <IconeKit nome="x" />
          </button>
        </div>
        <ul className="k-sino__lista" ref={lista} onScroll={contarAbaixo}>
          {falhou && (
            <li className="moldura-sino__estado">
              <div className="k-falha" role="alert">
                <IconeKit nome="octo" className="k-falha__icone" />
                <p className="k-falha__texto">Não foi possível carregar as notificações agora.</p>
                <TentarNovamente aoTentar={ler} tentando={lendo} className="k-botao k-botao--contorno k-botao--pequeno k-falha__acao" />
              </div>
            </li>
          )}
          {!falhou && itens !== null && n === 0 && (
            <li className="moldura-sino__estado"><div className="k-vazio"><p className="k-vazio__texto">Nenhuma notificação agora.</p></div></li>
          )}
          {lista_.map((i, pos) => {
            const { para, secao } = rotaDoDestino(i.destino);
            const resposta = i.tipo === "resposta";
            return (
              <li key={i.id} className={`k-sino__linha${resposta ? " k-sino__linha--dispensavel" : ""}`}>
                <a className="k-sino__item" href={hrefDe(para, undefined, secao)}
                  onClick={ev => {
                    if (!cliqueSimples(ev)) return;
                    ev.preventDefault(); setAberto(false); ir(para, secao ? { secao } : undefined);
                    // a pagina dela pode ja' estar aberta, lida antes de a resposta chegar
                    if (resposta && !apareceuNaTela(i.ate)) window.dispatchEvent(new Event(EVENTO_RESPOSTAS_LIDAS));
                  }}>
                  <span className={`k-sino__icone ${resposta ? "k-sino__icone--info" : "k-sino__icone--ruim"}`}><IconeKit nome={resposta ? "balao" : "octo"} /></span>
                  <span className="k-sino__texto">
                    <span className="k-sino__titulo">{i.titulo}</span>
                    <span className="k-sino__objeto">{i.objeto}</span>
                    <span className="k-sino__quando">{quandoFoi(i.quando)}</span>
                  </span>
                </a>
                {resposta && (
                  <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-sino__dispensar"
                    aria-label={`Dispensar: ${i.titulo}, ${i.objeto}`} onClick={() => umaPorVez(() => dispensar(i, pos))}>
                    <IconeKit nome="x" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {abaixo > 0 && (
          <button type="button" className="moldura-sino__mais"
            onClick={() => { const l = lista.current; l?.scrollBy?.({ top: l.clientHeight - 40, behavior: "smooth" }); }}>
            <span>Mais {abaixo} abaixo</span><IconeKit nome="baixo" className="k-icone--16" />
          </button>
        )}
      </section>
    </div>
  );
}

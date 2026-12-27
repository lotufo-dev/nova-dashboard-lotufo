import { useEffect, useRef, useState, type ReactNode } from "react";
import { comPontoFinal } from "./api";
import { IconeKit } from "./iconesKit";
import type { DaPagina } from "./Licitacoes";
import {
  linkExterno, nomeDaLicitacao, useDecisoes, useLicitacoes,
  type DiaDoCalendario, type LinhaLicitacao, type PrazoNoCalendario, type RespostaCalendario, type RespostaFavoritas,
} from "./licitacoesDados";
import {
  desfazerPor, Forte, JanelaDaAnalise, JanelaDeRemover, MenuSolto, Moeda, MudancaDaLinha, NomeDaLicitacao, CelulaDaLicitacao, Prazo, Recado,
  SeloDosDias, SelosDoDossie, SeloSuspensa, Traco, Valor, dataHora,
} from "./LicitacoesPecas";
import { useNaVista } from "./naVista";
import { Carregando, Falha, MaisAcoes, Segmentos, Selo, Vazio, type ItemMenu } from "./pecasKit";
import { mesDaBusca, type Busca, type VistaFavoritas } from "./rota";
import { fmtDiaNoAno, fmtMesExtenso } from "./tempo";

// FAVORITAS (prototipo aprovado de 03/12/2026, docs/adr/0030): as favoritas em aberto em tres formas de ver (Lista,
// Quadro, Calendario, cada uma no proprio endereco). A etapa muda pelo menu da linha e grava na hora, com Desfazer na
// faixa; as etapas finais (Perdida, Desistida, Encerrada) levam a favorita para Encerradas, que ficam recolhidas embaixo
// da lista. A favorita com dossie tem a etapa do dossie e a tela nao a muda.

const MUDANCAS_A_VISTA = 3;
type Decidir = ReturnType<typeof useDecisoes>;

/** As tres formas de ver, nos segmentos: trocar e' navegar (o endereco guarda a vista). */
function Vistas({ atual, pagina }: { atual: VistaFavoritas; pagina: DaPagina }) {
  return (
    <Segmentos rotulo="Vista" atual={atual} aoEscolher={v => pagina.ir(v === "lista" ? { tela: "licitacoes-favoritas" } : { tela: "licitacoes-favoritas", vista: v })}
      opcoes={[
        { chave: "lista", rotulo: <><IconeKit nome="menu" />Lista</> },
        { chave: "quadro", rotulo: <><IconeKit nome="grade" />Quadro</> },
        { chave: "calendario", rotulo: <><IconeKit nome="calendario" />Calendário</> },
      ]} />
  );
}

/** O menu da etapa ("Proposta enviada ▾"): grava na hora; as finais vem sob "Vão para Encerradas". */
function MenuEtapa({ l, dados, decisoes, aoMudar }: {
  l: LinhaLicitacao; dados: RespostaFavoritas; decisoes: Decidir; aoMudar: (etapa: string, rotulo: string) => void;
}) {
  const f = l.favorita!;
  const item = (e: { etapa: string; rotulo: string }) => ({ rotulo: e.rotulo, marcado: e.etapa === f.etapa, aoEscolher: () => { if (e.etapa !== f.etapa) aoMudar(e.etapa, e.rotulo); } });
  return (
    <MenuSolto nome={`Etapa: ${f.etapa_rotulo}. Mudar a etapa de ${nomeDaLicitacao(l)}`} classe="k-botao k-botao--contorno k-botao--pequeno" titulo="Etapa"
      gatilho={<><span className="lc-etapa-rotulo">{f.etapa_rotulo}</span><IconeKit nome="baixo" className="k-botao__seta" /></>}
      desligado={decisoes.ocupada} emCurso={decisoes.emCursoDe(l.id, "etapa")} gerundio="Salvando…"
      itens={[...dados.etapas.filter(e => !e.final).map(item), { subtitulo: "Vão para Encerradas" }, ...dados.etapas.filter(e => e.final).map(item)]} />
  );
}

/** A etapa: o menu para quem decide (sem dossie); senao o selo e, no dossie, de onde ela vem. */
function Etapa({ l, dados, decisoes, aoMudar, encerrada }: {
  l: LinhaLicitacao; dados: RespostaFavoritas; decisoes: Decidir | null; aoMudar: (l: LinhaLicitacao, etapa: string, rotulo: string) => void; encerrada?: boolean;
}) {
  const f = l.favorita!;
  return (
    <div>
      {decisoes && !f.etapa_do_dossie && !encerrada
        ? <MenuEtapa l={l} dados={dados} decisoes={decisoes} aoMudar={(e, r) => aoMudar(l, e, r)} />
        : <><Selo pequeno>{f.etapa_rotulo}</Selo>{f.etapa_do_dossie && <span className="k-tabela__sub">do dossiê</span>}</>}
      <SelosDoDossie selos={f.selos} suspensa={l.suspensa} />
    </div>
  );
}

function Mudancas({ l, cortado }: { l: LinhaLicitacao; cortado: boolean }) {
  const f = l.favorita!;
  if (f.mudancas.length === 0) return <Traco />;
  const resto = f.mudancas.length - MUDANCAS_A_VISTA;
  return (
    <div className="k-pilha k-pilha--1">
      {f.mudancas.slice(0, MUDANCAS_A_VISTA).map(m => <MudancaDaLinha key={m.chave} m={m} nova={!m.vista && cortado} />)}
      {resto > 0 && <span className="k-texto k-texto--pequeno k-texto-fraco">e mais {resto.toLocaleString("pt-BR")}</span>}
    </div>
  );
}

/** As acoes da favorita no ⋯: Analisar o edital (so' em Acompanhando) e Remover dos favoritos. */
function itensDaFavorita(l: LinhaLicitacao, encerrada: boolean, analisar: () => void, remover: () => void): ItemMenu[] {
  const itens: ItemMenu[] = [];
  if (!encerrada && l.favorita?.etapa === "acompanhando") itens.push({ rotulo: "Analisar o edital", aoEscolher: analisar });
  itens.push({ rotulo: "Remover dos favoritos…", perigo: true, aoEscolher: remover, separadorAntes: itens.length > 0 });
  return itens;
}

function useFavoritas(pagina: DaPagina) {
  const r = useLicitacoes<RespostaFavoritas>("/api/licitacoes/favoritas");
  const decisoes = useDecisoes(r.tentar);
  const { aoLer } = pagina;
  useEffect(() => { if (r.dados) aoLer(r.dados.leitura, r.dados.decisoes); }, [r.dados, aoLer]);
  return { ...r, decisoes };
}

/** A recusa da favorita que a releitura tirou de onde se clicou: no alto da pagina, trazida para a vista. */
function RecusaNoAlto({ nome, children }: { nome: string; children: ReactNode }) {
  const caixa = useRef<HTMLDivElement>(null);
  useNaVista(children, () => caixa.current);
  return <div ref={caixa} className="lc-recusa-alto"><Falha titulo={`${nome}:`}>{children}</Falha></div>;
}

/** A lista e o quadro: os mesmos dados (GET /api/licitacoes/favoritas). */
function ListaOuQuadro({ pagina, vista, busca }: { pagina: DaPagina; vista: "lista" | "quadro"; busca: Busca }) {
  const { dados, erro, lendo, tentar, decisoes } = useFavoritas(pagina);
  const [encerradas, setEncerradas] = useState(busca.encerradas === "1");
  const [analise, setAnalise] = useState<LinhaLicitacao | null>(null);
  const [remover, setRemover] = useState<LinhaLicitacao | null>(null);
  const { avisar } = pagina;
  if (!dados) {
    return erro
      ? <Falha variante="corpo" titulo="Não foi possível ler as favoritas." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>
      : <section className="k-cartao"><Carregando rotulo="Carregando as favoritas…" /></section>;
  }
  const pode = dados.pode_decidir ? decisoes : null;
  const cortado = dados.decisoes === "dashboard";
  const abertas = dados.favoritas.filter(l => !l.encerrada);
  const fechadas = dados.favoritas.filter(l => l.encerrada);
  // a recusa fica na linha; a favorita que outra janela encerrou sai dali e leva a dela para o alto, tambem com a tabela
  // das encerradas aberta, que fica embaixo de tudo. So' a favorita em aberto troca de etapa
  const recusaNoAlto = decisoes.falha && !remover && !abertas.some(l => l.id === decisoes.falha?.id) ? decisoes.falha : null;

  // `atual`: a etapa que esta pagina mostrava. Se outra janela ja' gravou outra, o servidor recusa e a pagina le de novo
  const mudarEtapa = (l: LinhaLicitacao, etapa: string, rotulo: string) => {
    const antes = l.favorita!;
    const final = dados.etapas.find(e => e.etapa === etapa)?.final;
    void decisoes.decidir<{ mudou: boolean }>(l, "etapa", { etapa, atual: antes.etapa }).then(r => {
      if (r === null) return;
      // a outra janela ja' tinha gravado esta mesma etapa: o Desfazer daqui apagaria a troca dela
      if (r.mudou === false) { avisar({ texto: <><Forte l={l} /> já estava em {rotulo}.</> }); return; }
      avisar({
        texto: etapa === "encerrada" ? <><Forte l={l} /> foi encerrada e passou para a lista de encerradas.</>
          : <><Forte l={l} /> passou para {rotulo}{final ? " e foi para a lista de encerradas" : ""}.</>,
        desfazer: desfazerPor(`/api/licitacoes/${l.id}/etapa`, { etapa: antes.etapa, atual: etapa }, tentar, avisar, <>Desfeito: <Forte l={l} /> voltou para {antes.etapa_rotulo}.</>),
      });
    });
  };
  const confirmarRemover = () => {
    if (!remover) return;
    const l = remover;
    void decisoes.decidir(l, "favorita/remover").then(r => {
      if (r === null) return;
      setRemover(null);
      avisar({ texto: <><Forte l={l} /> deixou de ser favorita.{l.recomendada && !l.encerrada ? " Ela voltou para a Triagem." : ""}</> });
    });
  };
  const mais = (l: LinhaLicitacao, enc: boolean) => pode && (
    <MaisAcoes soIcone rotulo={`Mais ações de ${nomeDaLicitacao(l)}`}
      itens={itensDaFavorita(l, enc, () => setAnalise(l), () => { decisoes.limparFalha(); setRemover(l); })} />
  );

  const cabeca = (
    <div className="k-pilha k-pilha--linha k-pilha--separada">
      <div className="k-pilha k-pilha--linha k-pilha--2"><h2 className="k-titulo-cartao">Favoritas em aberto</h2><span className="k-contador">{abertas.length}</span></div>
      <Vistas atual={vista} pagina={pagina} />
    </div>
  );
  const linha = (l: LinhaLicitacao, enc: boolean) => {
    const f = l.favorita!;
    return (
      <tr key={l.chave} className="k-tabela__linha" data-linha={l.chave}>
        <th scope="row" className="k-tabela__principal"><CelulaDaLicitacao l={l} /></th>
        <td data-rotulo="Etapa"><Etapa l={l} dados={dados} decisoes={pode} aoMudar={mudarEtapa} encerrada={enc} /></td>
        <td data-rotulo="Prazos">{f.prazos.length === 0 ? <Traco /> : (
          <div className="k-pilha k-pilha--2">{f.prazos.map((p, i) => <Prazo key={`${i}-${p.codigo}-${p.data}`} p={p} link={l.link} corre={!enc} />)}</div>
        )}</td>
        <td className="k-tabela__num" data-rotulo="Valor"><Valor l={l} /></td>
        <td data-rotulo="Mudanças"><Mudancas l={l} cortado={cortado && !enc} /></td>
        {pode && <td className="k-tabela__acao">{mais(l, enc)}{!enc && decisoes.falha?.id === l.id && !remover && <Recado>{decisoes.falha.texto}</Recado>}</td>}
      </tr>
    );
  };
  const tabela = (linhas: LinhaLicitacao[], enc: boolean, rotulo: string) => (
    <div className="k-cartao__rolagem">
      <table className="k-tabela k-tabela--blocos" aria-label={rotulo}>
        <thead className="k-tabela__cabeca"><tr>
          <th scope="col">Licitação</th><th scope="col">Etapa</th><th scope="col">Prazos</th><th scope="col" className="k-tabela__num">Valor</th>
          <th scope="col">Mudanças</th>{pode && <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ações</span></th>}
        </tr></thead>
        <tbody>{linhas.map(l => linha(l, enc))}</tbody>
      </table>
    </div>
  );
  const botaoEncerradas = fechadas.length > 0 && (
    <div className="k-cartao__pe">
      <div className="k-pilha k-pilha--linha k-pilha--1">
        <button type="button" className="k-botao k-botao--texto k-botao--pequeno" aria-expanded={encerradas} onClick={() => setEncerradas(!encerradas)}>
          <IconeKit nome="baixo" className="k-botao__seta" />Encerradas ({fechadas.length})
        </button>
        <span className="k-texto k-texto-fraco">· perdidas, desistidas e encerradas</span>
      </div>
    </div>
  );

  let corpo;
  if (vista === "quadro") {
    const colunas = dados.etapas.filter(e => !e.final);
    corpo = abertas.length === 0 ? (
      <section className="k-cartao"><Vazio acoes={fechadas.length > 0 ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno"
        onClick={() => pagina.ir({ tela: "licitacoes-favoritas" }, { busca: { encerradas: "1" } })}>Encerradas ({fechadas.length})</button> : undefined}>Nenhuma favorita em aberto.</Vazio></section>
    ) : (
      <section className="k-pilha k-pilha--3" aria-label="Quadro por etapa">
        <div className="k-quadro lc-quadro">
          {colunas.map(e => {
            const ls = abertas.filter(l => l.favorita?.etapa === e.etapa);
            return (
              <section key={e.etapa} className="k-quadro__coluna" aria-labelledby={`lc-qc-${e.etapa}`}>
                <div className="k-quadro__cabeca"><h3 className="k-quadro__titulo" id={`lc-qc-${e.etapa}`}>{e.rotulo}</h3><span className="k-contador">{ls.length}</span></div>
                {ls.length === 0 ? <p className="k-quadro__vazio">—</p> : (
                  <ul className="k-quadro__cartoes">
                    {ls.map(l => {
                      const f = l.favorita!;
                      const p = f.proximo_prazo;
                      return (
                        <li key={l.chave} className="k-cartao">
                          <div className="k-pilha k-pilha--3">
                            <div className="k-pilha k-pilha--linha k-pilha--separada k-pilha--2 lc-cartao-cabeca">
                              {pode && !f.etapa_do_dossie ? <MenuEtapa l={l} dados={dados} decisoes={decisoes} aoMudar={(et, r) => mudarEtapa(l, et, r)} />
                                : <span><Selo pequeno>{f.etapa_rotulo}</Selo>{f.etapa_do_dossie && <span className="k-tabela__sub">do dossiê</span>}</span>}
                              {mais(l, false)}
                            </div>
                            <div className="k-pilha k-pilha--1"><NomeDaLicitacao l={l} fora />{l.suspensa && <span><SeloSuspensa /></span>}<p className="k-texto k-texto--pequeno">{l.objeto}</p></div>
                            <SelosDoDossie selos={f.selos} suspensa={l.suspensa} />
                            {cortado && f.mudancas_novas > 0 && (
                              <p className="k-texto k-texto--pequeno k-texto--forte"><span className="lc-ponto" aria-hidden="true" />{f.mudancas_novas} {f.mudancas_novas > 1 ? "mudanças novas" : "mudança nova"}</p>
                            )}
                            <div className="k-pilha k-pilha--linha k-pilha--separada">
                              <span className="k-texto k-texto--forte">{l.valor_centavos !== null ? <Moeda centavos={l.valor_centavos} /> : l.valor_rotulo || "—"}</span>
                              {p ? <span className="k-pilha k-pilha--linha k-pilha--2"><span className="k-texto k-texto--pequeno k-texto-fraco">{p.rotulo} {dataHora(p.data, p.hora)}</span>
                                <SeloDosDias dias={p.dias_uteis} hoje={p.hoje} situacao={p.situacao} passado={p.passado} /></span>
                                : <span className="k-texto k-texto--pequeno k-texto-fraco">sem prazo</span>}
                            </div>
                            {decisoes.falha?.id === l.id && !remover && <Recado>{decisoes.falha.texto}</Recado>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
        {fechadas.length > 0 && (
          <p className="k-texto"><button type="button" className="k-link lc-link-botao"
            onClick={() => pagina.ir({ tela: "licitacoes-favoritas" }, { busca: { encerradas: "1" } })}>Encerradas ({fechadas.length})</button></p>
        )}
      </section>
    );
  } else {
    corpo = (
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Lista das favoritas">
        {abertas.length === 0
          ? <Vazio acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => pagina.ir({ tela: "licitacoes" })}>Ver a Triagem</button>}>
              {fechadas.length === 0 ? "Nenhuma favorita." : "Nenhuma favorita em aberto."}</Vazio>
          : tabela(abertas, false, "Favoritas em aberto")}
        {botaoEncerradas}
        {encerradas && fechadas.length > 0 && tabela(fechadas, true, "Favoritas encerradas")}
      </section>
    );
  }
  return (
    <>
      {erro && <Falha titulo="Não foi possível atualizar as favoritas." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>}
      {recusaNoAlto && <RecusaNoAlto nome={recusaNoAlto.nome}>{comPontoFinal(recusaNoAlto.texto)}</RecusaNoAlto>}
      {cabeca}
      {corpo}
      {analise && (
        <JanelaDaAnalise l={analise} aoFechar={() => setAnalise(null)} aoGravar={tentar}
          aoDesfazer={async () => { await tentar(); setAnalise(null); avisar({ texto: <>Desfeito: a análise de <Forte l={analise} /> não ficou registrada.</> }); }} />
      )}
      {remover && (
        <JanelaDeRemover l={remover} gravando={decisoes.emCursoDe(remover.id, "favorita/remover")}
          recusa={decisoes.falha?.id === remover.id ? decisoes.falha.texto : null} aoConfirmar={confirmarRemover}
          aoFechar={() => { decisoes.limparFalha(); setRemover(null); }} />
      )}
    </>
  );
}

const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Um prazo no dia: o nome com a hora, o selo dos dias e a licitacao, com o link do edital. */
function Evento({ p }: { p: PrazoNoCalendario }) {
  const href = linkExterno(p.licitacao.link);
  const nome = nomeDaLicitacao(p.licitacao);
  return (
    <li className="k-calendario__evento">
      <span className="k-calendario__hora">{p.rotulo}{p.hora ? ` ${p.hora}` : ""}</span>
      {!p.licitacao.encerrada && <SeloDosDias dias={p.dias_uteis} hoje={p.hoje} situacao={p.situacao} passado={p.passado} />}
      {p.licitacao.suspensa && <SeloSuspensa />}
      <span className="k-texto k-texto--pequeno">
        {href ? <a className="k-link" href={href} target="_blank" rel="noopener noreferrer" title={p.licitacao.objeto}>{nome} ↗</a> : nome}
      </span>
    </li>
  );
}

function Dia({ d, coluna }: { d: DiaDoCalendario; coluna: number }) {
  const n = Number(d.data.slice(8));
  return (
    <li className={`k-calendario__dia${d.do_mes ? "" : " k-calendario__dia--fora"}`} aria-current={d.hoje ? "date" : undefined}>
      <span className="k-calendario__numero" aria-label={d.hoje ? "hoje" : undefined}>{n}</span>
      <span className="k-calendario__data">{d.hoje ? "hoje, " : ""}{DIAS[coluna]}, {fmtDiaNoAno(d.data) ?? d.data}</span>
      {d.do_mes && d.prazos.length > 0 && <ul className="k-calendario__eventos">{d.prazos.map((p, i) => <Evento key={`${i}-${p.licitacao.chave}-${p.codigo}`} p={p} />)}</ul>}
    </li>
  );
}

/** O calendario dos prazos das favoritas em aberto (GET /api/licitacoes/calendario?mes=), um mes por vez. */
function Calendario({ pagina, busca }: { pagina: DaPagina; busca: Busca }) {
  const mes = mesDaBusca(busca);
  const { dados, erro, lendo, tentar } = useLicitacoes<RespostaCalendario>(`/api/licitacoes/calendario${mes ? `?mes=${mes}` : ""}`);
  const { aoLer } = pagina;
  useEffect(() => { if (dados) aoLer(dados.leitura, dados.decisoes); }, [dados, aoLer]);
  const cabeca = (
    <div className="k-pilha k-pilha--linha k-pilha--separada">
      <h2 className="k-titulo-cartao">Favoritas em aberto</h2>
      <Vistas atual="calendario" pagina={pagina} />
    </div>
  );
  if (!dados) {
    return <>{cabeca}{erro
      ? <Falha variante="corpo" titulo="Não foi possível ler o calendário." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>
      : <section className="k-cartao"><Carregando rotulo="Carregando o calendário…" /></section>}</>;
  }
  const ir = (m?: string) => pagina.ir({ tela: "licitacoes-favoritas", vista: "calendario" }, { busca: m ? { mes: m } : {} });
  const titulo = `${fmtMesExtenso(dados.mes)} de ${dados.mes.slice(0, 4)}`;
  const nome = titulo.charAt(0).toUpperCase() + titulo.slice(1);
  return (
    <>
      {cabeca}
      <section className="k-cartao" aria-label="Calendário dos prazos">
        <div className="k-cartao__cabeca">
          <div className="k-periodo k-periodo--titulo" role="group" aria-label="Mês">
            <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-periodo__passo" aria-label="Mês anterior" onClick={() => ir(dados.anterior)}>
              <IconeKit nome="esquerda" /></button>
            <h2 className="k-titulo-cartao k-periodo__valor" aria-live="polite">{nome}</h2>
            <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-periodo__passo" aria-label="Próximo mês" onClick={() => ir(dados.proximo)}>
              <IconeKit nome="direita" /></button>
          </div>
          {!dados.mes_atual && <div className="k-cartao__acoes"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => ir()}>Mês atual</button></div>}
        </div>
        {dados.prazos === 0 ? <Vazio>Nenhum prazo das favoritas em {titulo}.</Vazio> : (
          <div className="k-calendario">
            <div className="k-periodo__semana" aria-hidden="true">{["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map(x => <span key={x}>{x}</span>)}</div>
            <ol className="k-calendario__dias">{dados.semanas.flatMap(s => s.map((d, i) => <Dia key={d.data} d={d} coluna={i} />))}</ol>
          </div>
        )}
      </section>
    </>
  );
}

export default function LicitacoesFavoritas({ pagina, vista, busca }: { pagina: DaPagina; vista: VistaFavoritas; busca: Busca }) {
  return vista === "calendario" ? <Calendario pagina={pagina} busca={busca} /> : <ListaOuQuadro pagina={pagina} vista={vista} busca={busca} />;
}

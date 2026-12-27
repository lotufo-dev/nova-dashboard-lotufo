import { useCallback, useEffect, useState, type ReactNode } from "react";
import { comPontoFinal } from "./api";
import { IconeKit } from "./iconesKit";
import type { DaPagina } from "./Licitacoes";
import {
  nomeDaLicitacao, useDecisoes, useLicitacoes,
  type LinhaLicitacao, type ParConferido, type ParParaConferir, type RespostaDeConferencia, type RespostaFontes, type RespostaTriagem,
} from "./licitacoesDados";
import {
  BotaoDecisao, CelulaDaLicitacao, Estrela, desfazerPor, Forte, JanelaDaAnalise, Local, MenuDescartar, NomeDaLicitacao, Prazo, Recado, Sessao,
  SelosDoDossie, Traco, Valor, dataHora,
} from "./LicitacoesPecas";
import { CabecaCartao, Carregando, Falha, Selo, Vazio } from "./pecasKit";
import { fmtDiaNoAno } from "./tempo";

// TRIAGEM (prototipo aprovado de 03/12/2026, docs/adr/0030): o que pede decisao agora. Os tres numeros do alto (portas),
// as favoritas que requerem atencao (prazo em ate' 15 dias uteis ou mudanca nao vista) e as recomendadas a decidir;
// embaixo, os alertas do dia (o que as regras do radar pegaram e nao esta' nas listas de cima) e as possiveis
// duplicidades (a conferencia, que antes morava na pagina das Fontes). Tudo vem pronto de GET /api/licitacoes/triagem e
// /fontes: a ordem, os dias uteis, a situacao de cada prazo. Decidiu, a pagina le de novo e a linha sai pelo que o
// servidor diz; a faixa do alto diz o que se fez, com o Desfazer.

const pontoNovo = <span className="lc-ponto" aria-hidden="true" />;

/** A mudanca da favorita: as que ninguem viu, em negrito com o ponto azul; sem nenhuma, a mais recente em cinza. */
function Mudancas({ l, cortado }: { l: LinhaLicitacao; cortado: boolean }) {
  const f = l.favorita;
  if (!f) return <Traco />;
  const novas = cortado ? f.mudancas.filter(m => !m.vista) : [];
  if (novas.length > 0) {
    return (
      <div className="k-pilha k-pilha--1">
        {novas.map(m => <span key={m.chave} className="k-texto k-texto--forte">{pontoNovo}{m.rotulo} <span className="k-texto-fraco k-num">{fmtDiaNoAno(m.data) ?? m.data}</span>
          <span className="k-so-leitor"> (não vista)</span></span>)}
      </div>
    );
  }
  const m = f.mudancas[0];
  return m ? <p className="k-texto k-texto-fraco">{m.rotulo} <span className="k-num">{fmtDiaNoAno(m.data) ?? m.data}</span></p> : <Traco />;
}

/** Os selos da linha: as regras do radar que a pegaram (decisao 3 do dono) e a possivel duplicidade, que leva ao bloco. */
function selosDe(l: LinhaLicitacao, regras: Map<string, string[]>, emPar: Set<string>): ReactNode[] {
  const selos: ReactNode[] = (regras.get(l.chave) ?? []).map(r => <Selo key={r} pequeno>{r}</Selo>);
  if (emPar.has(l.chave)) {
    selos.push(
      <a key="par" className="k-selo k-selo--alerta k-selo--pequeno k-selo--glifo k-selo--botao" href="#lc-duplicidades">
        <IconeKit nome="selo-alerta" />Possível duplicidade
      </a>);
  }
  return selos;
}

/** O par como a tabela o mostra: o nome, o objeto e, embaixo, o valor e a sessao. */
function Registro({ l }: { l: LinhaLicitacao }) {
  return (
    <>
      <NomeDaLicitacao l={l} />
      <p className="k-texto lc-objeto">{l.objeto}</p>
      <span className="k-tabela__sub">
        <span className="k-pilha k-pilha--linha k-pilha--2"><Valor l={l} />{l.data_sessao && <span className="k-num">Sessão {dataHora(l.data_sessao, l.hora_sessao)}</span>}</span>
      </span>
    </>
  );
}

const ROTULO_RESPOSTA: Record<RespostaDeConferencia, string> = { mesmo: "Mesmo registro", outro: "Registro diferente" };

export default function LicitacoesTriagem({ pagina }: { pagina: DaPagina }) {
  const t = useLicitacoes<RespostaTriagem>("/api/licitacoes/triagem");
  const f = useLicitacoes<RespostaFontes>("/api/licitacoes/fontes");
  const { tentar: tentarT } = t;
  const { tentar: tentarF } = f;
  const recarregar = useCallback(async () => { await Promise.all([tentarT(), tentarF()]); }, [tentarT, tentarF]);
  const decisoes = useDecisoes(recarregar);
  const [analise, setAnalise] = useState<LinhaLicitacao | null>(null);
  const [respondidas, setRespondidas] = useState(false);
  const { aoLer, avisar } = pagina;
  useEffect(() => { if (t.dados) aoLer(t.dados.leitura, t.dados.decisoes); }, [t.dados, aoLer]);

  if (!t.dados) {
    return t.erro
      ? <Falha variante="corpo" titulo="Não foi possível ler a Triagem." aoTentar={() => void recarregar()} tentando={t.lendo || f.lendo}>{comPontoFinal(t.erro)}</Falha>
      : <section className="k-cartao"><Carregando rotulo="Carregando as licitações…" /></section>;
  }
  const d = t.dados;
  const fontes = f.dados;
  const pode = d.pode_decidir;
  const cortado = d.decisoes === "dashboard";
  const regras = new Map<string, string[]>();
  for (const a of fontes?.alertas ?? []) for (const k of a.chaves) regras.set(k, [...(regras.get(k) ?? []), a.nome]);
  const emPar = new Set((fontes?.pares ?? []).flatMap(p => [p.a.chave, p.b.chave]));

  const favoritar = (l: LinhaLicitacao) => void decisoes.decidir(l, "favorita").then(r => {
    if (r === null) return;
    const sobe = l.favorita === null && (l.dias_uteis ?? 99) <= 15 && !l.encerrada;
    avisar({
      texto: <><Forte l={l} /> agora é favorita.{sobe && " Como o prazo está perto, ela foi para Favoritas que requerem atenção."}</>,
      desfazer: desfazerPor(`/api/licitacoes/${l.id}/favorita/remover`, { desfazer: true }, recarregar, avisar, <>Desfeito: <Forte l={l} /> voltou a ficar sem decisão.</>),
    });
  });
  const descartar = async (l: LinhaLicitacao, motivo: string, texto?: string): Promise<boolean> => {
    const rotulo = motivo === "outro" ? (texto ? `Outro: ${texto}` : "Outro") : d.motivos_descarte.find(m => m.motivo === motivo)?.rotulo ?? motivo;
    if (await decisoes.decidir(l, "descarte", texto ? { motivo, texto } : { motivo }) === null) return false;
    avisar({
      texto: <><Forte l={l} /> descartada ({rotulo}).</>,
      extra: <a className="k-link" href="/licitacoes/todas?decisao=descartada" onClick={ev => { ev.preventDefault(); pagina.ir({ tela: "licitacoes-todas" }, { busca: { decisao: "descartada" } }); }}>Ver as descartadas em Todas</a>,
      desfazer: desfazerPor(`/api/licitacoes/${l.id}/descarte/desfazer`, {}, recarregar, avisar, <>Desfeito: <Forte l={l} /> voltou a ficar sem decisão.</>),
    });
    return true;
  };
  const marcarVista = (l: LinhaLicitacao) => {
    const chaves = (l.favorita?.mudancas ?? []).filter(m => !m.vista).map(m => m.chave);
    void decisoes.decidir(l, "mudancas-vistas", { chaves }).then(r => {
      if (r === null) return;
      const p = l.favorita?.proximo_prazo;
      const fica = p && p.situacao ? ` Continua aqui pelo prazo: ${p.rotulo.toLowerCase()} ${p.hoje ? "hoje" : `em ${dataHora(p.data, p.hora)}`}.` : "";
      avisar({ texto: <>{chaves.length > 1 ? "Mudanças" : "Mudança"} de <Forte l={l} /> {chaves.length > 1 ? "marcadas como vistas" : "marcada como vista"}.{fica}</> });
    });
  };
  const responder = (p: ParParaConferir, resposta: RespostaDeConferencia) => {
    const par = { id: p.id, orgao: p.a.orgao, sigla_orgao: p.a.sigla_orgao, edital: p.a.edital, modalidade: p.a.modalidade };
    void decisoes.decidir(par, "conferencia", { resposta }, "pares").then(r => {
      if (r === null) return;
      avisar({
        texto: <>Par respondido: {resposta === "mesmo" ? "mesmo registro" : "registro diferente"}.</>,
        desfazer: desfazerPor(`/api/licitacoes/pares/${p.id}/conferencia/desfazer`, {}, recarregar, avisar, "Desfeito: o par voltou para Possíveis duplicidades."),
      });
    });
  };
  const refazer = (p: ParConferido) => {
    const par = { id: p.id, orgao: p.a.orgao, sigla_orgao: p.a.sigla_orgao, edital: p.a.edital, modalidade: p.a.modalidade };
    void decisoes.decidir(par, "conferencia/desfazer", {}, "pares").then(r => { if (r !== null) avisar({ texto: "O par voltou para Possíveis duplicidades." }); });
  };

  /** Favoritar, Descartar ▾ e Analisar o edital, com a recusa do servidor embaixo. */
  const decide = (l: LinhaLicitacao) => {
    const nome = nomeDaLicitacao(l);
    return (
      <div className="k-pilha k-pilha--2">
        <span className="k-tabela__acoes">
          <BotaoDecisao classe="k-botao k-botao--cheio k-botao--pequeno" emCurso={decisoes.emCursoDe(l.id, "favorita")} ocupada={decisoes.ocupada}
            gerundio="Favoritando…" icone="estrela" rotulo="Favoritar" nome={nome} aoClicar={() => favoritar(l)} />
          <MenuDescartar l={l} motivos={d.motivos_descarte} ocupada={decisoes.ocupada} emCurso={decisoes.emCursoDe(l.id, "descarte")}
            aoDescartar={(m, texto) => descartar(l, m, texto)} />
        </span>
        <span className="k-tabela__acoes">
          <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" disabled={decisoes.ocupada}
            aria-label={`Analisar o edital: ${nome}`} onClick={() => setAnalise(l)}>Analisar o edital</button>
        </span>
        {decisoes.falha?.id === l.id && <Recado>{decisoes.falha.texto}</Recado>}
      </div>
    );
  };

  const c = d.contagens;
  const desde = c.novas_desde ? fmtDiaNoAno(c.novas_desde.desde) : null;
  const atencao = d.favoritas;
  const recs = d.recomendadas;
  const comDecisao = pode && atencao.some(l => (l.favorita?.mudancas_novas ?? 0) > 0 || decisoes.falha?.id === l.id);
  const alertas = (fontes?.alertas ?? []).filter(a => a.linhas.length > 0);
  const nAlertas = alertas.reduce((n, a) => n + a.linhas.length, 0);
  const pares = fontes?.pares ?? [];
  const conferidos = fontes?.conferidos ?? [];
  const falhaAlto = decisoes.falha && ![...atencao, ...recs, ...alertas.flatMap(a => a.linhas)].some(l => l.id === decisoes.falha?.id)
    && !pares.some(p => p.id === decisoes.falha?.id) ? decisoes.falha : null;

  const porta = (icone: ReactNode, n: number, rotulo: string, dica: string, aoClicar: () => void) => (
    <button type="button" className="k-cartao k-numero k-numero--horizontal k-numero--porta" aria-label={`${n.toLocaleString("pt-BR")} ${rotulo}. ${dica}`} onClick={aoClicar}>
      <span className="k-numero__icone k-numero__icone--neutro">{icone}</span>
      <span className="k-numero__textos"><span className="k-numero__rotulo">{rotulo}</span><span className="k-numero__valor">{n.toLocaleString("pt-BR")}</span></span>
    </button>
  );
  const rolarAte = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <>
      {(t.erro || f.erro) && (
        <Falha titulo="Não foi possível atualizar as licitações." aoTentar={() => void recarregar()} tentando={t.lendo || f.lendo}>{comPontoFinal(t.erro || f.erro)}</Falha>
      )}
      {falhaAlto && <Falha titulo={`${falhaAlto.nome}:`}>{comPontoFinal(falhaAlto.texto)}</Falha>}
      <section className="k-numeros k-numeros--soltos k-numeros--3" aria-label="Números da Triagem">
        <div className="k-numeros__grade">
          {porta(<IconeKit nome="folha" />, c.recomendadas, "Recomendadas a decidir", "Rolar até as recomendadas", () => rolarAte("lc-recomendadas"))}
          {porta(<Estrela />,
            c.favoritas, "Favoritas em aberto", "Abrir a aba Favoritas", () => pagina.ir({ tela: "licitacoes-favoritas" }))}
          {porta(<IconeKit nome="pasta" />, c.novas_desde ? c.novas_desde.quantas : c.novas, desde ? `Novas desde ${desde}` : "Novas",
            desde ? `Abrir Todas só com as novas desde ${desde}` : "Abrir Todas",
            () => pagina.ir({ tela: "licitacoes-todas" }, { busca: c.novas_desde ? { desde: c.novas_desde.desde } : {} }))}
        </div>
      </section>

      {atencao.length === 0 && recs.length === 0 ? (
        <section className="k-cartao">
          <Vazio acoes={c.novas_desde && c.novas_desde.quantas > 0
            ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => pagina.ir({ tela: "licitacoes-todas" }, { busca: { desde: c.novas_desde!.desde } })}>Ver as novas em Todas</button>
            : undefined}>
            <strong className="k-texto k-texto--forte">Nenhuma decisão pendente.</strong>
          </Vazio>
        </section>
      ) : (
        <>
          <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="lc-t-atencao">
            <CabecaCartao id="lc-t-atencao" titulo="Favoritas que requerem atenção" contagem={atencao.length}
              apoio="Prazo em até 15 dias úteis ou mudança ainda não vista, do prazo mais próximo para o mais distante. Marcar como vista não remove a linha enquanto o prazo estiver próximo." />
            {atencao.length === 0 ? <Vazio>Nenhuma favorita requer atenção.</Vazio> : (
              <div className="k-cartao__rolagem">
                <table className="k-tabela k-tabela--blocos">
                  <thead className="k-tabela__cabeca"><tr>
                    <th scope="col">Licitação</th><th scope="col">Etapa</th><th scope="col">Próximo prazo</th><th scope="col">Mudança</th>
                    {comDecisao && <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Decisão</span></th>}
                  </tr></thead>
                  <tbody>
                    {atencao.map(l => {
                      const fav = l.favorita;
                      if (!fav) return null;
                      const p = fav.proximo_prazo;
                      return (
                        <tr key={l.chave} className="k-tabela__linha" data-linha={`atencao-${l.chave}`}>
                          <th scope="row" className="k-tabela__principal"><CelulaDaLicitacao l={l} selos={selosDe(l, regras, emPar)} /></th>
                          <td data-rotulo="Etapa"><div><Selo pequeno>{fav.etapa_rotulo}</Selo>{fav.etapa_do_dossie && <span className="k-tabela__sub">do dossiê</span>}<SelosDoDossie selos={fav.selos} /></div></td>
                          <td data-rotulo="Próximo prazo">{p ? <Prazo p={p} link={l.link} /> : <Traco />}</td>
                          <td data-rotulo="Mudança"><Mudancas l={l} cortado={cortado} /></td>
                          {comDecisao && (
                            <td className="k-tabela__acao">
                              {pode && fav.mudancas_novas > 0 && (
                                <BotaoDecisao classe="k-botao k-botao--contorno k-botao--pequeno" emCurso={decisoes.emCursoDe(l.id, "mudancas-vistas")}
                                  ocupada={decisoes.ocupada} gerundio="Marcando…" rotulo={fav.mudancas_novas > 1 ? "Marcar como vistas" : "Marcar como vista"}
                                  nome={nomeDaLicitacao(l)} aoClicar={() => marcarVista(l)} />
                              )}
                              {decisoes.falha?.id === l.id && <Recado>{decisoes.falha.texto}</Recado>}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="k-cartao k-cartao--sem-recuo" id="lc-recomendadas" aria-labelledby="lc-t-recs">
            <CabecaCartao id="lc-t-recs" titulo="Recomendadas a decidir" contagem={recs.length}
              apoio="O que o radar recomenda e ainda não tem decisão. Da nota maior para a menor." />
            {recs.length === 0 ? <Vazio>Nenhuma recomendada a decidir.</Vazio> : (
              <div className="k-cartao__rolagem">
                <table className="k-tabela k-tabela--blocos">
                  <thead className="k-tabela__cabeca"><tr>
                    <th scope="col" className="k-tabela__num">Nota</th><th scope="col">Licitação</th><th scope="col">Tipo de obra</th>
                    <th scope="col">Local</th><th scope="col" className="k-tabela__num">Valor</th><th scope="col">Sessão</th>
                    {pode && <th scope="col" className="k-tabela__acao">Decisão</th>}
                  </tr></thead>
                  <tbody>
                    {recs.map(l => (
                      <tr key={l.chave} className="k-tabela__linha" data-linha={`rec-${l.chave}`} data-estado={decisoes.ocupada && (decisoes.emCursoDe(l.id, "favorita") || decisoes.emCursoDe(l.id, "descarte")) ? "saindo" : undefined}>
                        <td className="k-tabela__num k-tabela__forte" data-rotulo="Nota">{l.recomendada?.nota.toLocaleString("pt-BR")}</td>
                        <th scope="row" className="k-tabela__principal"><CelulaDaLicitacao l={l} selos={selosDe(l, regras, emPar)} motivo={l.recomendada?.motivo} /></th>
                        <td data-rotulo="Tipo de obra">{l.tipo_obra || <Traco />}</td>
                        <td data-rotulo="Local"><Local l={l} /></td>
                        <td className="k-tabela__num" data-rotulo="Valor"><Valor l={l} origem /></td>
                        <td data-rotulo="Sessão"><Sessao l={l} /></td>
                        {pode && <td className="k-tabela__acao">{decide(l)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {nAlertas > 0 && (
        <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="lc-t-alertas">
          <CabecaCartao id="lc-t-alertas" titulo="Alertas do dia" contagem={nAlertas}
            apoio="Licitações que as regras do radar identificaram na leitura de hoje e que não estão nas listas acima." />
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos">
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Licitação</th><th scope="col">Local</th><th scope="col" className="k-tabela__num">Valor</th><th scope="col">Sessão</th>
                {pode && <th scope="col" className="k-tabela__acao">Decisão</th>}
              </tr></thead>
              {alertas.map(a => (
                <tbody key={a.regra}>
                  <tr className="k-tabela__grupo">
                    <th scope="rowgroup" colSpan={pode ? 5 : 4}><span className="k-tabela__grupo-nome">{a.nome}</span> <span className="k-contador">{a.linhas.length}</span></th>
                  </tr>
                  {a.linhas.map(l => (
                    <tr key={l.chave} className="k-tabela__linha">
                      <th scope="row" className="k-tabela__principal"><CelulaDaLicitacao l={l} /></th>
                      <td data-rotulo="Local"><Local l={l} /></td>
                      <td className="k-tabela__num" data-rotulo="Valor"><Valor l={l} /></td>
                      <td data-rotulo="Sessão"><Sessao l={l} /></td>
                      {pode && <td className="k-tabela__acao">{l.encerrada ? <Traco /> : decide(l)}</td>}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </section>
      )}

      {(pares.length > 0 || conferidos.length > 0) && (
        <section className="k-cartao k-cartao--sem-recuo" id="lc-duplicidades" aria-labelledby="lc-t-pares">
          <CabecaCartao id="lc-t-pares" titulo="Possíveis duplicidades" contagem={pares.length}
            apoio="Registros que o radar identificou como semelhantes, sem confirmar que se trata da mesma licitação." />
          {pares.length === 0 ? <Vazio>Nenhum par a responder.</Vazio> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Semelhanças</th><th scope="col">Um registro</th><th scope="col">Outro registro</th>
                  {pode && <th scope="col" className="k-tabela__acao">Decisão</th>}
                </tr></thead>
                <tbody>
                  {pares.map(p => {
                    const nome = `${nomeDaLicitacao(p.a)} e ${nomeDaLicitacao(p.b)}`;
                    return (
                      <tr key={p.id} className="k-tabela__linha" data-linha={`par-${p.id}`}>
                        <td className="k-tabela__principal" data-rotulo="Semelhanças">{p.motivo || <Traco />}</td>
                        <td data-rotulo="Um registro"><Registro l={p.a} /></td>
                        <td data-rotulo="Outro registro"><Registro l={p.b} /></td>
                        {pode && (
                          <td className="k-tabela__acao">
                            <div className="k-pilha k-pilha--2">
                              <span className="k-tabela__acoes">
                                {(["mesmo", "outro"] as const).map(r => (
                                  <BotaoDecisao key={r} classe="k-botao k-botao--contorno k-botao--pequeno" emCurso={false}
                                    ocupada={decisoes.ocupada} gerundio="Respondendo…" rotulo={ROTULO_RESPOSTA[r]} nome={nome} aoClicar={() => responder(p, r)} />
                                ))}
                              </span>
                              {decisoes.falha?.id === p.id && <Recado>{decisoes.falha.texto}</Recado>}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {conferidos.length > 0 && (
            <div className="k-cartao__pe">
              <div className="k-pilha k-pilha--linha k-pilha--1">
                <button type="button" className="k-botao k-botao--texto k-botao--pequeno" aria-expanded={respondidas} onClick={() => setRespondidas(!respondidas)}>
                  <IconeKit nome="baixo" className="k-botao__seta" />Respondidas ({conferidos.length})
                </button>
                <span className="k-texto k-texto-fraco">· o radar unifica ou separa os registros na próxima leitura</span>
              </div>
            </div>
          )}
          {respondidas && conferidos.length > 0 && (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Resposta</th><th scope="col">Um registro</th><th scope="col">Outro registro</th>
                  {pode && <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Refazer</span></th>}
                </tr></thead>
                <tbody>
                  {conferidos.map(p => (
                    <tr key={p.id} className="k-tabela__linha" data-linha={`conferido-${p.id}`}>
                      <td data-rotulo="Resposta"><Selo pequeno>{p.resposta_rotulo}</Selo>
                        <span className="k-tabela__sub">{p.quem ? `por ${p.quem} ` : ""}em {fmtDiaNoAno(p.quando.slice(0, 10)) ?? p.quando.slice(0, 10)}</span></td>
                      <td data-rotulo="Um registro"><Registro l={p.a} /></td>
                      <td data-rotulo="Outro registro"><Registro l={p.b} /></td>
                      {pode && (
                        <td className="k-tabela__acao">
                          <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" disabled={decisoes.ocupada}
                            aria-label={`Refazer: ${nomeDaLicitacao(p.a)} e ${nomeDaLicitacao(p.b)}`} onClick={() => refazer(p)}>
                            <IconeKit nome="repetir" />Refazer</button>
                          {decisoes.falha?.id === p.id && <Recado>{decisoes.falha.texto}</Recado>}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {analise && (
        <JanelaDaAnalise l={analise} duplicidade={emPar.has(analise.chave)} aoFechar={() => setAnalise(null)}
          aoGravar={recarregar}
          aoDesfazer={async () => {
            await recarregar();
            setAnalise(null);
            avisar({ texto: <>Desfeito: a análise de <Forte l={analise} /> não ficou registrada.</> });
          }} />
      )}
    </>
  );
}

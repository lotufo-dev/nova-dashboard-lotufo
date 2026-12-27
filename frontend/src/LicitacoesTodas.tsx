import { useEffect, useState } from "react";
import { comPontoFinal } from "./api";
import { IconeKit } from "./iconesKit";
import type { DaPagina } from "./Licitacoes";
import {
  FILTROS_DE_TODAS, nomeDaLicitacao, pedidoDeTodas, SEPARADOR, temFiltro, useDecisoes, useLicitacoes,
  type LinhaDeTodas, type OrdemDeTodas, type RespostaTodas,
} from "./licitacoesDados";
import { BotaoDecisao, CelulaDaLicitacao, desfazerPor, Estrela, Forte, JanelaDaAnalise, Local, Recado, Sessao, Traco, Valor } from "./LicitacoesPecas";
import { Carregando, Chip, Chips, Falha, Ficha, Fichas, Filtros, MaisAcoes, Procura, Selo, Seletor, Vazio } from "./pecasKit";
import { CabecaOrdenavel, useDeslize, type OrdemColuna, type Sentido } from "./ordenacao";
import { trocarBusca, type Busca, type VistaTodas } from "./rota";
import { fmtDataPura, fmtDiaNoAno } from "./tempo";

// TODAS (prototipo aprovado de 03/12/2026, docs/adr/0030): a lista inteira da leitura, para consultar. O recorte e' chip
// (Mato Grosso, a lista principal do radar, ou Grande vulto, de qualquer estado: decisao 9 do dono); a busca, o Filtrar
// (varios valores por filtro, separados por "|" no endereco), as datas da sessao e a ordem vao na busca do endereco, e o
// servidor filtra, conta e ordena (GET /api/licitacoes/todas). 50 linhas por pagina.

const POR_PAGINA = 50;
const SENTIDO: Record<OrdemDeTodas, Sentido> = { padrao: "descending", prazo: "ascending", publicacao: "descending", valor: "descending" };
const BUSCA_ESPERA = 300;

/** O campo de busca: o texto vai para o endereco quando a pessoa para de digitar; o endereco que muda por fora (Limpar,
 *  Voltar) volta para o campo. */
function Busca({ valor }: { valor: string }) {
  const [texto, setTexto] = useState(valor);
  const [doEndereco, setDoEndereco] = useState(valor);
  if (valor !== doEndereco) { setDoEndereco(valor); setTexto(valor); }
  useEffect(() => {
    if (texto === valor) return;
    const t = window.setTimeout(() => trocarBusca({ q: texto.trim() ? texto.slice(0, 200) : null }), BUSCA_ESPERA);
    return () => window.clearTimeout(t);
  }, [texto, valor]);
  return <span className="lc-procura"><Procura rotulo="Buscar" espera="Buscar órgão, edital, objeto ou município…" valor={texto} aoMudar={setTexto} /></span>;
}

const valores = (busca: Busca, f: string) => (busca[f] ?? "").split(SEPARADOR).filter(Boolean);
const dataLonga = (d: string) => fmtDataPura(d);

export default function LicitacoesTodas({ pagina, vista, busca }: { pagina: DaPagina; vista: VistaTodas; busca: Busca }) {
  const { dados, erro, lendo, velhos, tentar } = useLicitacoes<RespostaTodas>(pedidoDeTodas(vista, busca));
  const decisoes = useDecisoes(tentar);
  const [pag, setPag] = useState(1);
  const [analise, setAnalise] = useState<LinhaDeTodas | null>(null);
  const { aoLer, avisar } = pagina;
  useEffect(() => { if (dados) aoLer(dados.leitura, dados.decisoes); }, [dados, aoLer]);
  const chaveDaBusca = JSON.stringify([vista, ...FILTROS_DE_TODAS.map(f => busca[f] ?? ""), busca.ordem ?? ""]);
  useEffect(() => { setPag(1); }, [chaveDaBusca]);
  const deslize = useDeslize(dados?.ordem ?? null);

  const recorte = (v: VistaTodas) => pagina.ir(v === "novas" ? { tela: "licitacoes-todas" } : { tela: "licitacoes-todas", vista: v },
    { busca: busca.q ? { q: busca.q } : {} });
  const limpar = () => {
    const tudo: Record<string, null> = { ordem: null };
    for (const f of FILTROS_DE_TODAS) if (f !== "q") tudo[f] = null;
    trocarBusca(tudo);
  };
  const titulo = vista === "grande-vulto" ? "Grande vulto" : "Todas as licitações";

  if (!dados || dados.vista !== vista) {
    return erro
      ? <Falha variante="corpo" titulo="Não foi possível ler as licitações." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>
      : <section className="k-cartao"><Carregando rotulo="Carregando as licitações…" /></section>;
  }

  const pode = dados.pode_decidir;
  const n = dados.linhas.length;
  const filtrou = temFiltro(busca);
  // o filtro mudou e a resposta dele nao chegou: a lista na tela e' a de antes, e a conta nao fala por ela
  const conta = velhos ? (lendo ? "Lendo…" : "") : filtrou ? `${n.toLocaleString("pt-BR")} de ${dados.total.toLocaleString("pt-BR")} licitações` : `${dados.total.toLocaleString("pt-BR")} licitações`;
  const grupos = dados.filtros.filter(f => f.opcoes.length > 0).map(f => ({
    titulo: f.rotulo,
    opcoes: f.opcoes.map(o => ({ valor: o.valor, texto: o.rotulo, contagem: o.n })),
    marcados: valores(busca, f.filtro),
    aoMudar: (m: string[]) => trocarBusca({ [f.filtro]: m.length ? m.join(SEPARADOR) : null }),
  }));
  const datas = (
    <fieldset className="k-filtros__grupo">
      <legend className="k-filtros__titulo">Sessão</legend>
      <div className="k-form__grade k-form__grade--2">
        <div className="k-campo"><label className="k-campo__rotulo" htmlFor="lc-sessao-de">de</label>
          <input className="k-campo__entrada" id="lc-sessao-de" type="date" value={busca.sessao_de ?? ""} onChange={ev => trocarBusca({ sessao_de: ev.target.value || null })} /></div>
        <div className="k-campo"><label className="k-campo__rotulo" htmlFor="lc-sessao-ate">até</label>
          <input className="k-campo__entrada" id="lc-sessao-ate" type="date" value={busca.sessao_ate ?? ""} onChange={ev => trocarBusca({ sessao_ate: ev.target.value || null })} /></div>
      </div>
    </fieldset>
  );
  const fichas = [
    ...(busca.desde ? [<Ficha key="desde" rotulo="Só as novas desde" valor={fmtDiaNoAno(busca.desde) ?? busca.desde} aoRemover={() => trocarBusca({ desde: null })} />] : []),
    ...dados.filtros.flatMap(f => valores(busca, f.filtro).map(v => (
      <Ficha key={`${f.filtro}-${v}`} rotulo={`${f.filtro === "tipo" ? "Tipo" : f.rotulo}:`} valor={f.opcoes.find(o => o.valor === v)?.rotulo ?? v}
        aoRemover={() => trocarBusca({ [f.filtro]: valores(busca, f.filtro).filter(x => x !== v).join(SEPARADOR) || null })} />
    ))),
    ...(busca.sessao_de ? [<Ficha key="de" rotulo="Sessão de" valor={dataLonga(busca.sessao_de)} aoRemover={() => trocarBusca({ sessao_de: null })} />] : []),
    ...(busca.sessao_ate ? [<Ficha key="ate" rotulo="Sessão até" valor={dataLonga(busca.sessao_ate)} aoRemover={() => trocarBusca({ sessao_ate: null })} />] : []),
  ];

  const favoritar = (l: LinhaDeTodas) => void decisoes.decidir(l, "favorita").then(r => {
    if (r === null) return;
    avisar({ texto: <><Forte l={l} /> agora é favorita.</>,
      desfazer: desfazerPor(`/api/licitacoes/${l.id}/favorita/remover`, { desfazer: true }, tentar, avisar, <>Desfeito: <Forte l={l} /> voltou a ficar sem decisão.</>) });
  });
  const desfazerDescarte = (l: LinhaDeTodas) => void decisoes.decidir(l, "descarte/desfazer").then(r => {
    if (r !== null) avisar({ texto: <>Descarte de <Forte l={l} /> desfeito.{l.recomendada && !l.encerrada ? " Ela voltou para a Triagem." : ""}</> });
  });

  const decisao = (l: LinhaDeTodas) => {
    const nome = nomeDaLicitacao(l);
    if (l.favorita) {
      return <div><Selo tom="bom" pequeno glifo={false} className="lc-selo-favorita"><Estrela />Favorita</Selo><span className="k-tabela__sub">{l.favorita.etapa_rotulo}</span></div>;
    }
    if (l.descarte) {
      return (
        <div>
          <Selo pequeno>Descartada</Selo>
          <span className="k-tabela__sub">{l.descarte.rotulo} · <span className="k-num">{fmtDiaNoAno(l.descarte.quando.slice(0, 10)) ?? ""}</span></span>
          {pode && (
            <span className="k-tabela__acoes">
              <BotaoDecisao classe="k-botao k-botao--texto-marca k-botao--pequeno" emCurso={decisoes.emCursoDe(l.id, "descarte/desfazer")} ocupada={decisoes.ocupada}
                gerundio="Desfazendo…" rotulo="Desfazer o descarte" nome={nome} aoClicar={() => desfazerDescarte(l)} />
            </span>
          )}
        </div>
      );
    }
    if (l.encerrada) return <Traco />;
    if (!pode) return <span className="k-texto-fraco">Sem decisão</span>;
    return (
      <span className="k-tabela__acoes">
        <BotaoDecisao classe="k-botao k-botao--contorno k-botao--pequeno" emCurso={decisoes.emCursoDe(l.id, "favorita")} ocupada={decisoes.ocupada}
          gerundio="Favoritando…" icone="estrela" rotulo="Favoritar" nome={nome} aoClicar={() => favoritar(l)} />
        <MaisAcoes soIcone rotulo={`Mais ações de ${nome}`} itens={[{ rotulo: "Analisar o edital", aoEscolher: () => setAnalise(l) }]} />
      </span>
    );
  };

  const paginas = Math.max(1, Math.ceil(n / POR_PAGINA));
  const atual = Math.min(pag, paginas);
  const fatia = dados.linhas.slice((atual - 1) * POR_PAGINA, atual * POR_PAGINA);
  const numeros = (() => {
    if (paginas <= 7) return Array.from({ length: paginas }, (_, i) => i + 1);
    const s = [...new Set([1, 2, paginas - 1, paginas, atual - 1, atual, atual + 1])].filter(x => x >= 1 && x <= paginas).sort((a, b) => a - b);
    const r: (number | "…")[] = [];
    s.forEach((x, i) => { if (i && x - s[i - 1] > 1) r.push("…"); r.push(x); });
    return r;
  })();

  // #1010: o cabecalho pede as ordens do servidor (as mesmas do Ordenar), cada uma no sentido dela; de novo, a padrao
  const ordemAtual: OrdemColuna = { coluna: dados.ordem, sentido: SENTIDO[dados.ordem] };
  const cabeca = (o: OrdemDeTodas, rotulo: string, numero: boolean) => (
    <CabecaOrdenavel coluna={o} rotulo={rotulo} numero={numero} inicial={SENTIDO[o]} ordem={ordemAtual}
      aoOrdenar={x => trocarBusca({ ordem: x && x.coluna !== dados.ordem && x.coluna !== "padrao" ? x.coluna : null })} />
  );

  let corpo;
  if (n === 0 && velhos && lendo) corpo = <Carregando rotulo="Lendo as licitações…" />;
  else if (n === 0) {
    corpo = dados.total === 0
      ? <Vazio>{vista === "grande-vulto" ? "Nenhuma licitação de grande vulto nesta leitura." : "Nenhuma licitação nesta leitura."}</Vazio>
      : <Vazio tipo="filtro" aoLimparFiltros={() => { limpar(); trocarBusca({ q: null }); }}>Nenhuma licitação com esses filtros.</Vazio>;
  } else {
    corpo = (
      <>
        <div className="k-cartao__rolagem">
          <table ref={deslize} className="k-tabela k-tabela--blocos" data-estado={velhos ? "relendo" : undefined} aria-busy={(velhos && lendo) || undefined}>
            <thead className="k-tabela__cabeca"><tr>
              {cabeca("padrao", "Nota", true)}<th scope="col">Licitação</th><th scope="col">Tipo de obra</th><th scope="col">Local</th>
              {cabeca("valor", "Valor", true)}{cabeca("prazo", "Sessão", false)}<th scope="col" className="k-tabela__acao">Decisão</th>
            </tr></thead>
            <tbody>
              {fatia.map(l => (
                <tr key={l.chave} className="k-tabela__linha" data-deslize={l.chave}>
                  <td className="k-tabela__num k-tabela__forte" data-rotulo="Nota">{l.recomendada ? l.recomendada.nota.toLocaleString("pt-BR") : <Traco />}</td>
                  <th scope="row" className="k-tabela__principal">
                    <CelulaDaLicitacao l={l} selos={[
                      busca.desde && (l.primeira_vez ?? "") > busca.desde ? <Selo key="nova" tom="bom" pequeno glifo={false}>Nova</Selo> : null,
                      l.encerrada ? <Selo key="enc" pequeno>Encerrada</Selo> : null]} />
                  </th>
                  <td data-rotulo="Tipo de obra">{l.tipo_obra || <Traco />}</td>
                  <td data-rotulo="Local"><Local l={{ ...l, recomendada: null }} /></td>
                  <td className="k-tabela__num" data-rotulo="Valor"><Valor l={l} /></td>
                  <td data-rotulo="Sessão"><Sessao l={l} /></td>
                  <td className="k-tabela__acao" data-rotulo="Decisão">{decisao(l)}{decisoes.falha?.id === l.id && <Recado>{decisoes.falha.texto}</Recado>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {paginas > 1 && (
          <div className="k-cartao__pe">
            <nav className="k-paginacao" aria-label="Páginas da lista">
              <p className="k-paginacao__resumo">Mostrando {(atual - 1) * POR_PAGINA + 1}–{Math.min(atual * POR_PAGINA, n)} de {n.toLocaleString("pt-BR")}</p>
              <ul className="k-paginacao__lista">
                <li className="k-paginacao__item"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-disabled={atual === 1 || undefined}
                  onClick={() => { if (atual > 1) setPag(atual - 1); }}><IconeKit nome="esquerda" />Anterior</button></li>
                {numeros.map((p, i) => p === "…"
                  ? <li key={`r${i}`} className="k-paginacao__item k-paginacao__item--numero"><span className="k-paginacao__reticencias">…</span></li>
                  : <li key={p} className="k-paginacao__item k-paginacao__item--numero"><button type="button" className="k-paginacao__botao"
                      aria-current={p === atual ? "page" : undefined} onClick={() => setPag(p)}>{p}</button></li>)}
                <li className="k-paginacao__item"><span className="k-paginacao__de">Página {atual} de {paginas}</span></li>
                <li className="k-paginacao__item"><button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-disabled={atual === paginas || undefined}
                  onClick={() => { if (atual < paginas) setPag(atual + 1); }}>Próxima<IconeKit nome="direita" /></button></li>
              </ul>
            </nav>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {erro && <Falha titulo="Não foi possível atualizar as licitações." aoTentar={() => void tentar()} tentando={lendo}>{comPontoFinal(erro)}</Falha>}
      {decisoes.falha && !dados.linhas.some(l => l.id === decisoes.falha?.id) && <Falha titulo={`${decisoes.falha.nome}:`}>{comPontoFinal(decisoes.falha.texto)}</Falha>}
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="lc-t-todas">
        <header className="k-cartao__cabeca">
          <div className="k-cartao__titulos">
            <div className="k-cartao__titulo-linha">
              <h2 className="k-titulo-cartao" id="lc-t-todas">{titulo}</h2>
              <span className="k-texto k-texto-fraco" role="status">{conta}</span>
            </div>
          </div>
          <div className="k-cartao__acoes k-cartao__acoes--esticar">
            <Chips rotulo="Recorte">
              <Chip rotulo="Mato Grosso" ligado={vista === "novas"} aoAlternar={() => recorte("novas")} />
              <Chip rotulo="Grande vulto" ligado={vista === "grande-vulto"} aoAlternar={() => recorte("grande-vulto")} />
            </Chips>
            <Busca valor={busca.q ?? ""} />
            <Filtros grupos={grupos} aoLimpar={limpar} extra={datas} />
            <Seletor rotulo="Ordenar" prefixo="Ordenar:" icone="filtro" valor={dados.ordem}
              aoMudar={v => trocarBusca({ ordem: v === "padrao" ? null : String(v) })}
              opcoes={dados.ordens.map(o => ({ valor: o.ordem, texto: o.rotulo }))} />
          </div>
          {fichas.length > 0 && <div className="k-cartao__linha"><Fichas aoLimpar={limpar}>{fichas}</Fichas></div>}
        </header>
        {corpo}
      </section>
      {analise && (
        <JanelaDaAnalise l={analise} aoFechar={() => setAnalise(null)} aoGravar={tentar}
          aoDesfazer={async () => { await tentar(); setAnalise(null); avisar({ texto: <>Desfeito: a análise de <Forte l={analise} /> não ficou registrada.</> }); }} />
      )}
    </>
  );
}

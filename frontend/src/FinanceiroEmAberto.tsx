import { useState, type ReactNode } from "react";
import { brl } from "./formato";
import {
  aParteDoRecorte, chaveDoRecorte, gruposDoRecorte, mesAno, numeroDoRecorte, nomeDaMedicao, obraEmPartes, opcoesDeContratante, textoDoProcesso,
  type APartes, type GrupoEmAberto, type LinhaEmAberto, type NotaSolta, type ParSugerido, type RespostaEmAberto,
} from "./financeiroDados";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { seloDaRevisao, textoDoTempo } from "./parada";
import { AnuncioCarga, Aviso, cliqueNaLinha, DicaIcone, Esqueleto, NumeroQueConta, Seletor, Selo, Vazio } from "./pecasKit";
import { buscaDaOrdem, CabecaOrdenavel, ordemDaBusca, ordenarPor, useDeslize, type Chave, type OrdemColuna } from "./ordenacao";
import { trocarBusca, type Busca, type Ir, type Rota } from "./rota";
import { fmtDataPura, fmtDiaNoAno } from "./tempo";

// A aba Em aberto do Financeiro (docs/adr/0023), do prototipo aprovado (prototipos/financeiro/final-kit): o filtro por
// contratante (chips ate' 7, seletor acima disso) ou o resumo do filtro por obra, o numero Em aberto com a parte de cada
// ano, as notas em aberto por contratante e o que fica a' parte, fora do total. Tudo vem pronto de GET /api/a-receber
// (`app/a_receber.py`); a tela so' escolhe o grupo do contratante escolhido e desenha.

const MAX_CHIPS = 7;
// a opcao Todos do seletor (o seletor do kit le o valor vazio como "nada escolhido")
const TODOS = "\u0000todos";

function NomeDaObra({ o }: { o: { obra: string; obra_numero?: string | null } }) {
  const p = obraEmPartes(o);
  return p.numero ? <><span className="k-tabela__numero">{p.numero} ·</span> {p.nome}</> : <>{p.nome}</>;
}

const paraMedicao = (l: { contrato_id: number; medicao_id: number }): Rota => ({ tela: "medicao", obra: l.contrato_id, id: l.medicao_id });

/** A obra dentro de uma frase, como no prototipo: "041/2025 Travessia urbana de Jaciara" (o numero antes do nome). */
const obraNoTexto = (o: { obra: string; obra_numero?: string | null }) => {
  const p = obraEmPartes(o);
  return p.numero ? `${p.numero} ${p.nome}` : p.nome;
};

export type PropsEmAberto = {
  r: RespostaEmAberto; busca: Busca; ir: Ir; perfil: string; mudar: (b: Busca) => void;
  csv: ReactNode; erroCsv: ReactNode;
};

export default function FinanceiroEmAberto({ r, busca, ir, perfil, mudar, csv, erroCsv }: PropsEmAberto) {
  if (!r.total_a_receber_liberado) {
    return <Aviso tom="alerta" papel="status">O Em aberto ainda não está liberado no cadastro: a aba fica sem valor.</Aviso>;
  }
  const todos = r.contratantes ?? [];
  const ct = chaveDoRecorte(todos, busca.contratante);
  const obra = r.obra;
  const grupos = gruposDoRecorte(todos, ct);
  const nomeCt = ct ? (todos.find(g => g.chave === ct)?.contratante ?? ct) : null;
  const totalNotas = todos.reduce((a, g) => a + g.quantidade, 0);
  const notasDoRecorte = grupos.reduce((a, g) => a + g.quantidade, 0);
  const cheio = (a: APartes | null | undefined): a is APartes =>
    !!a && (a.notas_sem_medicao.length > 0 || a.anteriores.length > 0 || !!a.sem_atualizacao);
  const aParte = aParteDoRecorte(r, ct);
  const trocar = (chave: string | null) => mudar({ ...(chave ? { contratante: chave } : {}), ...(busca.ordem ? { ordem: busca.ordem } : {}) });
  // o vazio: o do filtro (obra ou contratante sem nota), ou o de nada em aberto (com ou sem o que fica a' parte)
  const vazio = notasDoRecorte > 0 ? null
    : obra || (ct && totalNotas > 0)
      ? (
        <Vazio acoes={<button type="button" className="k-link" onClick={() => trocar(null)}>Ver todos os contratantes</button>}>
          Nenhuma nota em aberto {obra ? `da obra ${obra.obra}` : `de ${nomeCt}`}.
        </Vazio>
      )
      : (
        <Vazio>{cheio(r.a_parte) ? "Nenhuma nota em aberto vinculada a medição. Há notas à parte, fora do total, logo abaixo."
          : "Nenhuma nota em aberto: todos os valores cobrados foram recebidos."}</Vazio>
      );

  return (
    <>
      {(totalNotas > 0 || obra) && (obra
        ? (
          <p className="k-filtros__resumo">
            <span className="k-filtros__contagem">Obra <strong>{obra.obra}</strong> · {notasDoRecorte} {notasDoRecorte === 1 ? "nota" : "notas"}</span>
            <span aria-hidden="true">·</span>
            <button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" onClick={() => trocar(null)}>Remover o filtro de obra</button>
          </p>
        )
        : <FiltroContratante grupos={todos} atual={ct} total={totalNotas} trocar={trocar} />)}

      {notasDoRecorte > 0 && <NumeroEmAberto {...numeroDoRecorte(r, ct)} vindo={busca.vindo ?? null} />}

      {erroCsv}
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="fin-t-notas">
        <header className="k-cartao__cabeca">
          <div className="k-cartao__titulos">
            <h2 className="k-titulo-cartao" id="fin-t-notas">Notas em aberto</h2>
            {notasDoRecorte > 0 && <p className="k-apoio">Cada linha abre a medição no passo Pagamento.</p>}
          </div>
          {notasDoRecorte > 0 && <div className="k-cartao__acoes">{csv}</div>}
        </header>
        {vazio ?? <TabelaNotas grupos={grupos.filter(g => g.linhas.length > 0)} ir={ir} perfil={perfil} hoje={r.hoje} busca={busca} />}
      </section>

      {cheio(aParte) && (
        <APartesDoRecorte a={aParte} grupos={grupos} perfil={perfil} ir={ir} anoInicial={r.anos[0]} />
      )}
    </>
  );
}

function FiltroContratante({ grupos, atual, total, trocar }: {
  grupos: GrupoEmAberto[]; atual: string | null; total: number; trocar: (c: string | null) => void;
}) {
  const ops = opcoesDeContratante(grupos, atual);
  if (ops.length > MAX_CHIPS) {
    const t = (nome: string, n: number) => `${nome} · ${n}`;
    const escolhido = atual ? ops.find(o => o.chave === atual) : null;
    return (
      <div>
        <Seletor rotulo="Contratante" prefixo="Contratante:" valor={escolhido ? escolhido.chave : TODOS}
          opcoes={[{ valor: TODOS, texto: t("Todos", total) }, ...ops.map(o => ({ valor: o.chave, texto: t(o.nome, o.quantidade) }))]}
          aoMudar={v => trocar(v === TODOS ? null : String(v))} />
      </div>
    );
  }
  const semChave = grupos.filter(g => g.chave === null && g.quantidade > 0);
  const nSem = semChave.reduce((a, g) => a + g.quantidade, 0);
  const chip = (chave: string | null, nome: string, n: number) => (
    <button key={chave ?? ""} type="button" className={`k-chip${n ? "" : " k-chip--zero"}`} aria-pressed={(atual ?? null) === chave}
      onClick={() => trocar(chave)}>
      {nome} <span className="k-contador">{n}</span>
    </button>
  );
  return (
    <div className="k-pilha k-pilha--2">
      <div className="k-chips k-chips--quebra fin-fileira" role="group" aria-label="Contratante">
        {chip(null, "Todos", total)}
        {ops.map(o => chip(o.chave, o.nome, o.quantidade))}
      </div>
      {nSem > 0 && !atual && (
        <p className="k-apoio k-apoio--pequeno">
          {nSem} {nSem > 1 ? "notas" : "nota"} de {semChave.map(g => g.contratante).join(", ")}, sem órgão no cadastro:{" "}
          {nSem > 1 ? "constam" : "consta"} somente em Todos, no último grupo da lista.
        </p>
      )}
    </div>
  );
}

function NumeroEmAberto({ total, porAno, vindo }: { total: number; porAno: Record<string, number>; vindo: string | null }) {
  const anos = Object.keys(porAno).filter(a => porAno[a]).sort().reverse();
  return (
    <section className="k-cartao k-cartao--sem-recuo k-numeros" aria-label="Números">
      <div className="k-numeros__grade">
        <div className="k-numero">
          <span className="k-numero__rotulo">
            Em aberto{" "}
            <DicaIcone sobre="Em aberto" posicao="baixo" alinhar="inicio" texto="Cobrado e não recebido, pelo valor bruto da nota, no mês de competência." />
          </span>
          <span className="k-numero__valor"><span className="k-moeda"><NumeroQueConta valor={total} formatar={brl} chave="em-aberto-total" /></span></span>
          {anos.length > 1 && (
            <span className="k-numero__apoio">
              <span>
                {anos.map((a, i) => (
                  <span key={a}>
                    {i > 0 && " · "}
                    {vindo === a ? <b className="fin-vindo">{a}: {brl(porAno[a])}</b> : `${a}: ${brl(porAno[a])}`}
                  </span>
                ))}
              </span>
            </span>
          )}
          {vindo && porAno[vindo] && anos.length > 1 && (
            <span className="k-numero__apoio">O Fechamento de {vindo} mostra somente a parte de {vindo}; aqui constam todos os anos em aberto.</span>
          )}
        </div>
      </div>
    </section>
  );
}

// #1010: as colunas que ordenam as notas dentro de cada contratante (os grupos e o subtotal ficam como estao)
const CHAVES_NOTAS: Record<string, Chave<LinhaEmAberto>> = {
  medicao: l => obraEmPartes(l).nome,
  protocolo: l => l.protocolo_em ?? l.emitida_em,
  parada: l => l.parada?.dias_uteis,
  valor: l => l.valor_centavos,
};

function TabelaNotas({ grupos, ir, perfil, hoje, busca }: { grupos: GrupoEmAberto[]; ir: Ir; perfil: string; hoje: string; busca: Busca }) {
  // todos os grupos nascem abertos (03/12/2026: sem o atraso, cerca de 16 linhas); fechar e' da pessoa
  const [fechados, setFechados] = useState<Record<string, boolean>>({});
  const ordem = ordemDaBusca(busca.ordem, Object.keys(CHAVES_NOTAS));
  const deslize = useDeslize(buscaDaOrdem(ordem));
  const ordenar = (o: OrdemColuna | null) => trocarBusca({ ordem: buscaDaOrdem(o) });
  return (
    <div className="k-cartao__rolagem">
      <table ref={deslize} className="k-tabela k-tabela--coluna-presa fin-tabela-aberto">
        <thead className="k-tabela__cabeca">
          <tr>
            <CabecaOrdenavel coluna="medicao" rotulo="Medição" inicial="ascending" ordem={ordem} aoOrdenar={ordenar} />
            <th scope="col">Nota</th>
            <CabecaOrdenavel coluna="protocolo" rotulo="Protocolo" inicial="ascending" ordem={ordem} aoOrdenar={ordenar} />
            <CabecaOrdenavel coluna="parada" rotulo="Sem movimentação" ordem={ordem} aoOrdenar={ordenar}
              extra={<>{" "}<DicaIcone sobre="Sem movimentação" posicao="baixo" texto="Dias úteis desde o primeiro protocolo da nota." /></>} />
            <CabecaOrdenavel coluna="valor" rotulo="Em aberto" numero ordem={ordem} aoOrdenar={ordenar} />
            <th scope="col" className="k-tabela__acao fin-ir"><span className="k-so-leitor">Abrir</span></th>
          </tr>
        </thead>
        {grupos.map(g => {
          const chave = g.chave ?? `sem:${g.contratante}`;
          const aberto = !fechados[chave];
          return [
            <tbody key={`${chave}-cab`}>
              <tr className="k-tabela__grupo k-tabela__grupo--abre" onClick={cliqueNaLinha}>
                <th scope="rowgroup" colSpan={4}>
                  <button className="k-tabela__grupo-botao" type="button" aria-expanded={aberto}
                    onClick={() => setFechados(f => ({ ...f, [chave]: aberto }))}>
                    <IconeKit nome="direita" className="k-icone--16 k-tabela__seta" />
                    <span className="k-tabela__grupo-nome">{g.contratante}</span>
                    <span className="k-tabela__grupo-nota">{g.linhas.length} em aberto{g.chave === null ? " · sem órgão no cadastro" : ""}</span>
                  </button>
                </th>
                <td className="k-tabela__num"><span className="k-so-leitor">Subtotal: </span>{brl(g.em_aberto_centavos)}</td>
                <td className="fin-ir" />
              </tr>
            </tbody>,
            <tbody key={`${chave}-linhas`} hidden={!aberto}>
              {ordenarPor(g.linhas, ordem, CHAVES_NOTAS).map(l => <LinhaNota key={`${l.medicao_id}-${l.nota_id ?? "s"}`} l={l} ir={ir} perfil={perfil} hoje={hoje} />)}
            </tbody>,
          ];
        })}
      </table>
    </div>
  );
}

function TempoSemMovimento({ l, hoje }: { l: LinhaEmAberto; hoje: string }) {
  if (l.tipo_aberto === "repasse") {
    return (
      <span className="k-pilha k-pilha--2 fin-repasse">
        <Selo tom="bom" pequeno>Paga pelo órgão{l.orgao_pagou_em ? ` em ${fmtDiaNoAno(l.orgao_pagou_em, hoje)}` : ""}</Selo>
        <span className="k-tabela__sub">o consórcio ainda não repassou a parte da Lotufo</span>
      </span>
    );
  }
  const p = l.parada;
  if (!p || p.dias_uteis === null) return <span className="k-vazio-valor">—</span>;
  const rev = p.revisao && p.revisao.reapresentacoes > 0 ? p.revisao : null;
  return (
    <span className={`k-parada${p.hoje ? " k-parada--bom" : ""}`}>
      <span className="k-parada__dias">
        {textoDoTempo(p)}
        {rev && <Selo tom="neutro" pequeno><span aria-hidden="true">{seloDaRevisao(rev).curto}</span><span className="k-so-leitor">{seloDaRevisao(rev).extenso}</span></Selo>}
      </span>
      {rev && <span className="k-parada__apoio">último envio {fmtDiaNoAno(rev.ultimo_envio_em, hoje)}</span>}
    </span>
  );
}

function LinhaNota({ l, ir, perfil, hoje }: { l: LinhaEmAberto; ir: Ir; perfil: string; hoje: string }) {
  const proc = textoDoProcesso(l.processo);
  return (
    <tr className="k-tabela__linha k-tabela__linha--clicavel fin-linha" onClick={cliqueNaLinha} data-deslize={`${l.medicao_id}-${l.nota_id ?? "s"}`}>
      <th scope="row" className="k-tabela__principal">
        <Link className="k-tabela__titulo k-tabela__alvo" para={paraMedicao(l)} secao="passo-6" ir={ir}><NomeDaObra o={l} /></Link>
        <span className="k-tabela__sub">{nomeDaMedicao({ numero: l.medicao_numero, tipo: l.tipo })} · competência {mesAno(l.competencia)}</span>
      </th>
      <td data-rotulo="Nota">
        <span className="k-pilha k-pilha--linha k-pilha--2">
          {l.tipo_aberto === "sem_nota"
            ? (
              <>
                <Selo tom="neutro" pequeno>Sem nota vinculada</Selo>
                {perfil !== "diretoria" && (
                  <Link className="k-botao k-botao--contorno k-botao--pequeno k-tabela__acima" para={paraMedicao(l)} secao="passo-4" ir={ir}>
                    Anexar PDF da nota
                  </Link>
                )}
              </>
            )
            : (
              <>
                <span className="k-num">{l.numero}</span>
                {l.tipo_aberto === "repasse" ? <Selo tom="info" pequeno>Aguardando repasse</Selo>
                  : l.paga_em_parte ? <Selo tom="info" pequeno>Paga em parte</Selo> : null}
              </>
            )}
        </span>
      </td>
      <td data-rotulo="Protocolo" className="k-tabela__curta">
        {l.protocolo_em
          ? <span className="k-num">{fmtDataPura(l.protocolo_em)}</span>
          : l.emitida_em ? <span className="k-num">Emitida {fmtDataPura(l.emitida_em)}</span> : <span className="k-vazio-valor">—</span>}
        {proc && <span className="k-tabela__sub">{proc}</span>}
        {!l.protocolo_em && l.emitida_em && (
          <><span className="k-tabela__sub">sem passo Envio da nota</span><span className="k-tabela__sub">contagem a partir da emissão</span></>
        )}
      </td>
      <td data-rotulo="Sem movimentação" className="k-tabela__curta"><TempoSemMovimento l={l} hoje={hoje} /></td>
      <td data-rotulo="Em aberto" className="k-tabela__num">
        {brl(l.valor_centavos)}
        {l.paga_em_parte && l.nota_valor_centavos ? <span className="k-tabela__sub">da nota de<br />{brl(l.nota_valor_centavos)}</span> : null}
      </td>
      <td className="k-tabela__acao fin-ir" aria-hidden="true"><IconeKit nome="direita" className="k-icone--16 fin-ir__seta" /></td>
    </tr>
  );
}

function APartesDoRecorte({ a, grupos, perfil, ir, anoInicial }: { a: APartes; grupos: GrupoEmAberto[]; perfil: string; ir: Ir; anoInicial: string }) {
  const diretoria = perfil === "diretoria";
  const sm = a.notas_sem_medicao;
  const temSemNota = grupos.some(g => g.linhas.some(l => l.tipo_aberto === "sem_nota"));
  const avisa = temSemNota && sm.some(x => !x.ligada_a_medicao_nao_enviada);
  const pares = a.pares;
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="fin-t-parte">
      <header className="k-cartao__cabeca">
        <div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="fin-t-parte">À parte, fora do total</h2></div>
      </header>
      {sm.length > 0 && (
        <>
          <div className="k-cartao__corpo k-pilha k-pilha--3 fin-parte__corpo">
            <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Notas sem medição vinculada <span className="k-texto-fraco">({sm.length})</span></h3>
            {avisa && (
              <Aviso tom="alerta" papel="status" acoes={pares.length === 1 && !diretoria ? (
                <Link className="k-link" para={paraMedicao(pares[0])} secao="passo-4" ir={ir}>
                  Abrir a {nomeDaMedicao({ numero: pares[0].medicao_numero, tipo: pares[0].tipo })} no passo Notas
                </Link>
              ) : undefined}>
                {pares.length
                  ? pares.map(p => `A nota ${p.nota_numero} pode ser a cobrança da ${nomeDaMedicao({ numero: p.medicao_numero, tipo: p.tipo })} de ${obraNoTexto(p)}, que está sem nota vinculada; o valor já conta no total pela medição, e a nota fica fora dele.`).join(" ")
                  : "Pode ser a mesma cobrança de uma medição sem nota vinculada: anexe o PDF da nota na medição para conferir."}
              </Aviso>
            )}
          </div>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--coluna-presa fin-tabela-aberto">
              <thead className="k-tabela__cabeca">
                <tr>
                  <th scope="col">Obra</th><th scope="col">Nota</th><th scope="col">Emissão</th>
                  <th scope="col" className="k-tabela__num">Em aberto</th>
                  {!diretoria && <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>}
                </tr>
              </thead>
              <tbody>{sm.map(x => <LinhaSolta key={x.nota_id} x={x} par={pares.find(p => p.nota_id === x.nota_id)} perfil={perfil} ir={ir} />)}</tbody>
              <tfoot className="k-tabela__pe">
                <tr>
                  <th scope="row" colSpan={3}><span className="k-tabela__preso">Subtotal</span></th>
                  <td className="k-tabela__num">{brl(a.notas_sem_medicao_centavos)}</td>
                  {!diretoria && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
      {a.anteriores.length > 0 && (
        <>
          <div className="k-cartao__corpo fin-parte__linhas">
            <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Competências anteriores a {anoInicial} <span className="k-texto-fraco">({a.anteriores.length})</span></h3>
          </div>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--coluna-presa fin-tabela-aberto">
              <thead className="k-tabela__cabeca">
                <tr>
                  <th scope="col">Medição</th><th scope="col">Nota</th><th scope="col">Protocolo</th>
                  <th scope="col" className="k-tabela__num">Em aberto</th>
                  <th scope="col" className="k-tabela__acao fin-ir"><span className="k-so-leitor">Abrir</span></th>
                </tr>
              </thead>
              <tbody>
                {a.anteriores.map(l => (
                  <tr key={`${l.medicao_id}-${l.nota_id ?? "s"}`} className="k-tabela__linha k-tabela__linha--clicavel fin-linha" onClick={cliqueNaLinha}>
                    <th scope="row" className="k-tabela__principal">
                      <Link className="k-tabela__titulo k-tabela__alvo" para={paraMedicao(l)} secao="passo-6" ir={ir}><NomeDaObra o={l} /></Link>
                      <span className="k-tabela__sub">{nomeDaMedicao({ numero: l.medicao_numero, tipo: l.tipo })} · competência {mesAno(l.competencia)}</span>
                    </th>
                    <td data-rotulo="Nota">{l.numero ? <span className="k-num">{l.numero}</span> : <Selo tom="neutro" pequeno>Sem nota vinculada</Selo>}</td>
                    <td data-rotulo="Protocolo" className="k-tabela__curta">
                      {l.protocolo_em ? <span className="k-num">{fmtDataPura(l.protocolo_em)}</span> : <span className="k-vazio-valor">—</span>}
                    </td>
                    <td data-rotulo="Em aberto" className="k-tabela__num">{brl(l.valor_centavos)}</td>
                    <td className="k-tabela__acao fin-ir" aria-hidden="true"><IconeKit nome="direita" className="k-icone--16 fin-ir__seta" /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="k-tabela__pe">
                <tr><th scope="row" colSpan={3}><span className="k-tabela__preso">Subtotal</span></th><td className="k-tabela__num">{brl(a.anteriores_centavos)}</td><td className="fin-ir" /></tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
      {a.sem_atualizacao && (
        <div className="k-cartao__corpo fin-parte__linhas">
          <dl className="k-pares k-pares--linha">
            <div className="k-pares__par">
              <dt className="k-pares__rotulo">Sem atualização do RM desde {fmtDataPura(a.sem_atualizacao.desde)}</dt>
              <dd className="k-pares__valor k-num">{brl(a.sem_atualizacao.valor_centavos)}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}

/** "Vincular à medição" leva aonde o vinculo acontece, para a administracao e a engenharia (as duas anexam o PDF da nota
 *  no passo Notas, `MedicaoPagina`): com o par sugerido, a medicao dele no passo Notas; sem par, as medicoes da obra. */
function destinoDoVinculo(x: NotaSolta, par: ParSugerido | undefined): { para: Rota; secao?: string } {
  return par ? { para: paraMedicao(par), secao: "passo-4" } : { para: { tela: "obra", id: x.contrato_id, aba: "medicoes" } };
}

function LinhaSolta({ x, par, perfil, ir }: { x: NotaSolta; par: ParSugerido | undefined; perfil: string; ir: Ir }) {
  const destino = destinoDoVinculo(x, par);
  return (
    <tr className="k-tabela__linha">
      <th scope="row" className="k-tabela__principal"><span className="k-tabela__titulo"><NomeDaObra o={x} /></span></th>
      <td data-rotulo="Nota">
        <span className="k-pilha k-pilha--linha k-pilha--2">
          <span className="k-num">{x.numero}</span>
          {x.ligada_a_medicao_nao_enviada && (
            <>
              <Selo tom="neutro" pequeno>Vinculada a medição não enviada</Selo>
              <DicaIcone sobre="Vinculada a medição não enviada" posicao="baixo"
                texto="A nota já está vinculada a uma medição que ainda não foi enviada ao órgão. Ela passa para as Notas em aberto quando a medição for enviada." />
            </>
          )}
          {x.paga_em_parte && <Selo tom="info" pequeno>Paga em parte</Selo>}
        </span>
      </td>
      <td data-rotulo="Emissão">{x.emissao ? <span className="k-num">{fmtDataPura(x.emissao)}</span> : <span className="k-vazio-valor">—</span>}</td>
      <td data-rotulo="Em aberto" className="k-tabela__num">{brl(x.valor_centavos)}</td>
      {perfil !== "diretoria" && (
        <td className="k-tabela__acao">
          <span className="k-tabela__acoes">
            <Link className="k-botao k-botao--contorno k-botao--pequeno" para={destino.para} secao={destino.secao} ir={ir}>
              Vincular à medição</Link>
          </span>
        </td>
      )}
    </tr>
  );
}

/** O Em aberto enquanto a leitura nao chega, como no prototipo: a fileira dos chips, o numero e quatro linhas. */
export function CarregandoEmAberto() {
  const linha = (i: number) => (
    <tr key={i} className="k-tabela__linha">
      <td><Esqueleto forma="longo" /><Esqueleto forma="medio" /></td><td><Esqueleto forma="medio" /></td>
      <td><Esqueleto forma="longo" /></td><td><Esqueleto forma="longo" /></td><td className="k-tabela__num"><Esqueleto forma="longo" /></td>
    </tr>
  );
  return (
    <>
      <AnuncioCarga rotulo="Carregando o Em aberto" />
      <div className="k-pilha k-pilha--linha k-pilha--2" aria-hidden="true"><Esqueleto forma="botao" /><Esqueleto forma="botao" /><Esqueleto forma="botao" /></div>
      <section className="k-cartao k-cartao--sem-recuo k-numeros" data-estado="carregando" aria-busy="true" aria-label="Números">
        <div className="k-numeros__grade">
          <div className="k-numero"><span className="k-numero__rotulo">Em aberto</span><span className="k-numero__valor"><span className="k-moeda">R$ 0,00</span></span></div>
        </div>
      </section>
      <section className="k-cartao k-cartao--sem-recuo" aria-busy="true">
        <header className="k-cartao__cabeca"><Esqueleto forma="titulo" /></header>
        <div className="k-cartao__rolagem"><table className="k-tabela k-tabela--coluna-presa fin-tabela-aberto"><tbody>{[0, 1, 2, 3].map(linha)}</tbody></table></div>
      </section>
    </>
  );
}

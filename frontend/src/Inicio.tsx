import { secaoDoAto } from "./filaMedicoes";
import { useState, type ReactNode } from "react";
import { destinoDoAviso, type Aviso } from "./Alertas";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { ROTULO_DO_ATO, compCurta, ondeIniciar, ultimaMedicao, type LinhaDaLista, type ListaMedicoes } from "./listaMedicoes";
import type { Usuario } from "./Login";
import { useLeitura } from "./MedicoesLista";
import { BotaoAto, desde, Espera, NomeDaObra, PassosBarra, SemData, SigaBloco, Parada as ParadaMed } from "./MedicoesPecas";
import { textoDoTempo } from "./parada";
import { AnuncioCarga, CabecaCartao, CartaoNumero, Carregando, Dica, EsqueletoLinhas, Falha, NumeroQueConta, Numeros, Segmentos, Selo, Seletor, Vazio } from "./pecasKit";
import { useRelendo } from "./memoria";
import { pode } from "./permissoes";
import { trocarBusca, useRota, type Ir, type Rota } from "./rota";
import { fmtDataPura, fmtMesExtenso, hojeLocal } from "./tempo";
import { variacao } from "./valores";
import "./inicio.css";

// INICIO no kit (prototipo aprovado de 03/12/2026, docs/adr/0031): a lista de trabalho do dia. Tres numeros da
// competencia em trabalho no alto; "Acoes pendentes" (as medicoes com a Lotufo, as planilhas e cartas do mes e o que
// ha' a conferir), "Aguardando terceiros" (o orgao e o faturamento) e os Vencimentos. Cada bloco le a rota da tela de
// origem, para o numero ser o mesmo nas duas (`.claude/rules/paineis.md`): os numeros de GET /api/inicio/painel, as
// medicoes de GET /api/medicoes/lista (a Fila de Medicoes), os avisos de GET /api/inicio (a regra de quem age,
// `avisos.quem_age`) e os processos sem medicao de GET /api/siga/a-conferir. O ato de cada linha leva a' pagina onde
// ele se faz, ja' no passo.
// Issue #947: os vencimentos vem junto com os avisos (`?vencimentos=1`), da mesma leitura da fila no servidor; antes
// vinham no painel, e a fila era lida duas vezes por abertura. Os numeros pintam sem esperar a fila.

type Referencia = { competencia: string; valor_centavos: number } | null;
type Tom = "critico" | "breve" | "neutro";
type GrupoVencimento = "reajuste" | "prazo" | "certidao" | "garantia";
export type VencimentoDoPainel = {
  tipo: string; grupo: GrupoVencimento; providencia: string; detalhe: string | null; contrato_id: number | null;
  obra: string | null; contratante: string | null; entidade_id: number | null; empresa: string | null;
  data: string; dias: number; situacao: Tom; destino: Aviso["destino"]; data_base_mes: string | null;
  /** a prorrogacao ja' foi pedida: a providencia diz em que pe' esta', e nao ha' outra a solicitar. */
  pedido_em_curso?: boolean;
};
export type PainelInicio = {
  hoje: string;
  competencia: string;
  /** `parcial`: falta a medicao de obra que devia medir no mes; vem sem a referencia. */
  medido: { valor_centavos: number; anterior: Referencia; parcial?: boolean };
  /** `sem_envio_centavos`: o que o Fechamento soma a mais, das obras sem o passo "Envio da nota". */
  protocolado: { valor_centavos: number; anterior: (NonNullable<Referencia> & { ate: string }) | null; sem_envio_centavos?: number };
  obras: { protocoladas: number; ativas: number; percentual_por_mil: number | null };
};
export type VencimentosDaInicio = {
  itens: VencimentoDoPainel[]; total: number; na_tela: number;
  grupos: { id: GrupoVencimento; rotulo: string; quantidade: number }[];
  limites: { critico_ate_dias: number; breve_ate_dias: number };
};
/** `medicao` e `processos` so' vem no aviso do protocolo novo: o nome da medicao e os processos encerrados dela. */
type AvisoDaInicio = Aviso & { quem_age?: "lotufo" | "orgao"; data?: string | null; medicao?: string; processos?: number[] };
export type AvisosDaInicio = { avisos: AvisoDaInicio[]; vencimentos: VencimentosDaInicio };
type ProcessoAConferir = {
  id: number; numero: string; nome: string | null; contrato_id: number | null; obra: string | null; o_que_e: string | null;
  medicao_proposta: { id: number; titulo: string } | null; dias_sem_movimentacao: number | null;
};

const NA_TELA = 8;            // linhas de cada tabela antes de "Ver todas"
const NA_SUBLISTA = 3;        // itens de cada sublista de Aguardando terceiros antes de "Ver todas"
const PROXIMOS_DIAS = 30;     // a aba "Próximos 30 dias"; depois, "31 a 90 dias"
const ATE_DIAS = 90;
// os avisos do SIGA fora de "A conferir" e dos "Pedidos sem resposta": o processo parado vem pelas medicoes e pelos outros
// processos, e o monitor sem leitura nao e' de obra nenhuma. O protocolo novo (processo arquivado ou juntado) e' ato da
// Lotufo sem outro lugar na pagina: entra em "A conferir"
const SO_DO_SIGA = new Set(["siga_parado", "siga_sem_leitura"]);
// os avisos de ato da Lotufo que ja' tem lugar proprio nesta pagina (a planilha e os tipos dos Vencimentos,
// `inicio.PROVIDENCIA`)
const COM_LUGAR = new Set(["planilha_nao_enviada", "reajuste_pleito", "execucao_vencendo", "vigencia_vencendo", "endosso_garantia",
  "garantia_vencendo", "garantia_aquem_execucao", "documentos_empresa"]);
// o ato de cada vencimento, pelo grupo (o servidor manda a providencia; o botao diz o ato da pagina de destino)
const ATO_DO_VENCIMENTO: Record<GrupoVencimento, string> = {
  prazo: "Solicitar prorrogação", reajuste: "Enviar pleito", certidao: "Anexar", garantia: "Anexar apólice",
};

/** O mes da referencia por extenso; com o ano quando ele muda ("dezembro de 2025"). */
function mesDaReferencia(referencia: string, atual: string): string {
  const mes = fmtMesExtenso(referencia);
  return referencia.slice(0, 4) === atual.slice(0, 4) ? mes : `${mes} de ${referencia.slice(0, 4)}`;
}

/** A variacao do numero: o selo (subiu, caiu, estavel) e a referencia ao lado ("sobre outubro até 02/11"). Sem referencia (os
 *  primeiros dias do mes, ou os numeros a caminho), a linha fica em branco na mesma altura. */
function Variacao({ atual, referencia, competencia, ate }: { atual: number; referencia: Referencia; competencia: string; ate?: string }) {
  const v = referencia ? variacao(atual, referencia.valor_centavos) : null;
  if (!referencia || !v) return <span className="k-selo k-selo--pequeno" style={{ visibility: "hidden" }}>—</span>;
  const mes = mesDaReferencia(referencia.competencia, competencia);
  const sobre = `sobre ${mes}${ate ? ` até ${fmtDataPura(ate).slice(0, 5)}` : ""}`;
  const tom = v.direcao === "estavel" ? "neutro" : v.direcao === "subiu" ? "bom" : "ruim";
  return (
    <span className="k-numero__linha">
      <span className="k-variacao k-variacao--pequena">
        <Dica texto={`${mes}${ate ? ` até ${fmtDataPura(ate).slice(0, 5)}` : ""}: ${brl(referencia.valor_centavos)}`}>
          <span className={`k-selo k-selo--pequeno k-selo--${tom}${tom === "neutro" ? "" : " k-selo--glifo"} k-variacao__selo`} tabIndex={0}>
            {v.direcao === "estavel" ? "estável" : <><IconeKit nome={v.direcao === "subiu" ? "sobe" : "desce"} />
              <span className="k-so-leitor">{v.direcao} </span>{v.percentual}</>}
          </span>
        </Dica>
        <span className="k-variacao__ref">{sobre}</span>
      </span>
    </span>
  );
}

/** "Ver todas (n)" e "Ver menos" de uma lista que mostra so' as primeiras. */
function VerTodas({ total, na, aberto, aoAlternar }: { total: number; na: number; aberto: boolean; aoAlternar: () => void }) {
  if (total <= na) return null;
  return <button type="button" className="k-link" aria-expanded={aberto} onClick={aoAlternar}>{aberto ? "Ver menos" : `Ver todas (${total})`}</button>;
}

function useAberto() {
  const [abertos, setAbertos] = useState<Record<string, boolean>>({});
  return { aberto: (k: string) => !!abertos[k], alternar: (k: string) => setAbertos(a => ({ ...a, [k]: !a[k] })) };
}

function faltaPlanilha(l: LinhaDaLista): boolean {
  return l.medicao_id === null || l.acao === "enviar_planilha" || l.acao === "corrigir_reenviar";
}

/** O que falta nas obras registradas que nao mandam planilha, pelo numero do passo da vez (o da Fila de Medições). */
function oQueFalta(passo: number, obras: number): string {
  if (passo === 2) return `${obras === 1 ? "espera" : "esperam"} o boletim`;
  return passo === 3 ? "com espelho por gerar" : passo === 4 ? "com nota por emitir" : passo === 5 ? "com nota por enviar" : "à espera do pagamento";
}

function destinoDaLinha(l: LinhaDaLista): Rota {
  return l.medicao_id === null ? { tela: "obra", id: l.contrato_id, aba: "medicoes" } : { tela: "medicao", obra: l.contrato_id, id: l.medicao_id };
}

/** O ato da linha da Lotufo: o botao para a pagina onde ele se faz (a diretoria le "Próximo: <ato>"). */
function Ato({ l, opera, ir }: { l: LinhaDaLista; opera: boolean; ir: Ir }) {
  if (l.acao === null) return <Espera relogio>Responsável: Lotufo</Espera>;
  const inicio = l.medicao_id === null ? ondeIniciar(l.contrato_id, l.competencia, l.prevista) : null;
  const rotulo = inicio?.ato ?? ROTULO_DO_ATO[l.acao];
  if (!opera) return <Espera>Próximo: {rotulo}</Espera>;
  const nome = `${rotulo}: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`;
  return inicio
    ? <BotaoAto para={inicio.para} busca={inicio.busca} ir={ir} rotulo={nome}>{rotulo}</BotaoAto>
    : <BotaoAto para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id! }} secao={secaoDoAto(l.acao, l.passo.numero)} ir={ir} rotulo={nome}>{rotulo}</BotaoAto>;
}

function SemMovimentacao({ l, hoje }: { l: LinhaDaLista; hoje: string }) {
  if (l.medicao_id === null) return <span className="k-vazio-valor" aria-label="sem valor">—</span>;
  if (!l.parada || l.parada.dias_uteis === null) return <SemData />;
  return <ParadaMed parada={l.parada} apoio={desde(l.parada.desde, hoje)} />;
}

/** O cartao de uma tabela da Inicio, com o "Ver todas" no pe'. */
function CartaoTabela({ id, titulo, contagem, critico, acoes, linha, colunas, linhas, chave, abertos, vazio, children }: {
  id: string; titulo: string; contagem?: number; critico?: boolean; acoes?: ReactNode; linha?: ReactNode; colunas: string[];
  linhas: number; chave: string; abertos: ReturnType<typeof useAberto>; vazio: string; children: ReactNode;
}) {
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-labelledby={id}>
      <CabecaCartao id={id} titulo={titulo} contagem={contagem} tomContagem={critico ? "ruim" : undefined} acoes={acoes} linha={linha} />
      {linhas === 0 ? <Vazio>{vazio}</Vazio> : (
        <>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos" aria-labelledby={id}>
              <thead className="k-tabela__cabeca"><tr>
                {colunas.map(c => <th key={c} scope="col">{c}</th>)}
                <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>
              </tr></thead>
              <tbody>{children}</tbody>
            </table>
          </div>
          {linhas > NA_TELA && (
            <div className="k-cartao__pe"><VerTodas total={linhas} na={NA_TELA} aberto={abertos.aberto(chave)} aoAlternar={() => abertos.alternar(chave)} /></div>
          )}
        </>
      )}
    </section>
  );
}

/** O cartao de tabela enquanto a lista nao chega (#1007): o titulo e o cabecalho de verdade e quatro linhas em esqueleto,
 *  na altura das linhas finais, para a pagina nao pular quando a lista chega. */
function CartaoTabelaCarregando({ titulo, colunas }: { titulo: string; colunas: string[] }) {
  return (
    <section className="k-cartao k-cartao--sem-recuo k-esqueleto-espera" aria-busy="true">
      <CabecaCartao titulo={titulo} />
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos">
          <thead className="k-tabela__cabeca"><tr>
            {colunas.map(c => <th key={c} scope="col">{c}</th>)}
            <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>
          </tr></thead>
          <EsqueletoLinhas linhas={4} colunas={colunas.length} acao />
        </table>
      </div>
    </section>
  );
}

// a base dos dois valores do alto; as Medicoes ficam no valor integral (docs/adr/0024)
const BASE_DOS_VALORES = "Valores na participação da Lotufo";

/** O apoio do terceiro numero: a barra das obras protocoladas e a base da conta. */
function ApoioDasObras({ protocoladas, ativas }: { protocoladas: number; ativas: number }) {
  const pct = ativas > 0 ? Math.round((protocoladas / ativas) * 100) : 0;
  return (
    <>
      <span className="k-progresso k-progresso--sem-rotulo" role="progressbar" aria-label="Obras protocoladas" aria-valuenow={protocoladas}
        aria-valuemin={0} aria-valuemax={ativas}>
        <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ width: `${pct}%` }} /></span>
      </span>
      <span className="k-numero__apoio">de {ativas.toLocaleString("pt-BR")} ativas · conta as já recebidas</span>
    </>
  );
}

/** Os tres numeros do mes em esqueleto, ja' nas medidas finais: o rotulo com o mes (o painel abre na competencia em trabalho, o
 *  mes anterior ao de hoje) e o lugar da linha de apoio, para a pagina nao descer quando os numeros chegam. */
function NumerosCarregando() {
  const mes = fmtMesExtenso(hojeLocal(), 1);
  const variacao = <Variacao atual={0} referencia={null} competencia="" />;
  return (
    <Numeros rotulo="Números do mês" base={BASE_DOS_VALORES}>
      <CartaoNumero solto={false} carregando rotulo={`Medido de ${mes}`} valor="" apoio={variacao} />
      <CartaoNumero solto={false} carregando rotulo={`Protocolado de ${mes}`} valor="" apoio={variacao} />
      <CartaoNumero solto={false} carregando rotulo={`Obras com a medição de ${mes} protocolada`} valor="" apoio={<ApoioDasObras protocoladas={0} ativas={10} />} />
    </Numeros>
  );
}

/* ------------------------------------------------------------------------------------------------ os blocos */

function NumerosDoMes({ p, ir }: { p: PainelInicio; ir: Ir }) {
  const mes = fmtMesExtenso(p.competencia);
  const o = p.obras;
  return (
    <Numeros rotulo={`Números de ${mes}`} base={BASE_DOS_VALORES}>
      <CartaoNumero solto={false} rotulo={`Medido de ${mes}`} valor={<NumeroQueConta valor={p.medido.valor_centavos} formatar={brl} chave="inicio-medido" />} para={{ tela: "financeiro", aba: "fechamento" }} busca={{ mes: p.competencia }} ir={ir}
        apoio={p.medido.parcial ? "parcial · falta obra a medir"
          : <Variacao atual={p.medido.valor_centavos} referencia={p.medido.anterior} competencia={p.competencia} />} />
      <CartaoNumero solto={false} rotulo={`Protocolado de ${mes}`} valor={<NumeroQueConta valor={p.protocolado.valor_centavos} formatar={brl} chave="inicio-protocolado" />} para={{ tela: "financeiro", aba: "fechamento" }} busca={{ mes: p.competencia }} ir={ir}
        apoio={<span className="k-pilha k-pilha--1">
          {(p.protocolado.anterior || !p.protocolado.sem_envio_centavos)
            && <Variacao atual={p.protocolado.valor_centavos} referencia={p.protocolado.anterior} competencia={p.competencia} ate={p.protocolado.anterior?.ate} />}
          {p.protocolado.sem_envio_centavos ? <span className="k-numero__apoio">no Financeiro, mais {brl(p.protocolado.sem_envio_centavos)} de obra sem envio da nota</span> : null}
        </span>} />
      <CartaoNumero solto={false} rotulo={`Obras com a medição de ${mes} protocolada`} para={{ tela: "medicoes", aba: "mes" }} busca={{ competencia: p.competencia }} ir={ir}
        valor={<>{o.protocoladas.toLocaleString("pt-BR")} <span className="k-numero__unidade">de {o.ativas.toLocaleString("pt-BR")} obras</span></>}
        apoio={<ApoioDasObras protocoladas={o.protocoladas} ativas={o.ativas} />} />
    </Numeros>
  );
}

function Medicoes({ linhas, hoje, opera, ir, abertos }: { linhas: LinhaDaLista[]; hoje: string; opera: boolean; ir: Ir; abertos: ReturnType<typeof useAberto> }) {
  const vis = abertos.aberto("medicoes") ? linhas : linhas.slice(0, NA_TELA);
  return (
    <CartaoTabela id="in-medicoes" titulo="Medições" contagem={linhas.length} critico={linhas.some(l => l.parada?.tom === "ruim")}
      acoes={<Link className="k-link" para={{ tela: "medicoes" }} ir={ir}>Ver a fila inteira</Link>}
      colunas={["Medição", "Passo", "Sem movimentação"]} linhas={linhas.length} chave="medicoes" abertos={abertos} vazio="Nenhuma medição a encaminhar.">
      {vis.map(l => (
        <tr key={`${l.contrato_id}-${l.medicao_id}`} className="k-tabela__linha">
          <th scope="row" className="k-tabela__principal">
            <NomeDaObra l={l} para={destinoDaLinha(l)} ir={ir} />
            <span className="k-tabela__sub">{[l.medicao, `competência ${compCurta(l.competencia)}`, l.contratante].filter(Boolean).join(" · ")}</span>
          </th>
          <td data-rotulo="Passo"><PassosBarra nome={l.passo.nome ?? "—"} passo={l.passo.posicao !== null ? l.passo.posicao - 1 : -1} total={l.passo.total || 5} /></td>
          <td data-rotulo="Sem movimentação"><SemMovimentacao l={l} hoje={hoje} /></td>
          <td className="k-tabela__acao"><Ato l={l} opera={opera} ir={ir} /></td>
        </tr>
      ))}
    </CartaoTabela>
  );
}

/** Planilhas e cartas da competencia em trabalho: as obras ativas que ainda nao enviaram (a nao iniciada e a medicao
 *  no passo da planilha). O "X de Y obras enviaram" vem do servidor, o mesmo da faixa do Mes: a obra registrada sem o
 *  passo da planilha, que nao esta' entre as linhas que faltam e tambem nao enviou, vem em `esperam`, pelo passo da vez. */
function Planilhas({ lista, opera, ir, abertos }: { lista: ListaMedicoes; opera: boolean; ir: Ir; abertos: ReturnType<typeof useAberto> }) {
  const mes = fmtMesExtenso(lista.em_trabalho);
  const doMes = lista.grupos.flatMap(g => g.linhas).filter(l => l.competencia === lista.em_trabalho);
  const faltam = doMes.filter(faltaPlanilha)
    .sort((a, b) => Number(a.medicao_id === null) - Number(b.medicao_id === null) || (b.parada?.dias_uteis ?? -1) - (a.parada?.dias_uteis ?? -1)
      || a.obra.localeCompare(b.obra, "pt-BR"));
  const { obras: total, obras_enviaram: enviaram, esperam = [] } = lista.planilhas ?? { obras: 0, obras_enviaram: 0 };
  const vis = abertos.aberto("planilhas") ? faltam : faltam.slice(0, NA_TELA);
  const pct = total > 0 ? Math.round((enviaram / total) * 100) : 0;
  const conta = lista.planilhas && (
    <div className="k-pilha k-pilha--2 in-planilhas-conta">
      <span className="k-texto k-texto-fraco"><strong className="k-num">{enviaram} de {total}</strong> obras enviaram{esperam.map(e => ` · ${e.obras} ${oQueFalta(e.passo, e.obras)}`).join("")}</span>
      <span className="k-progresso k-progresso--sem-rotulo" role="progressbar" aria-label="Planilhas enviadas" aria-valuenow={enviaram} aria-valuemin={0} aria-valuemax={total}>
        <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ width: `${pct}%` }} /></span>
      </span>
    </div>
  );
  return (
    <CartaoTabela id="in-planilhas" titulo={`Planilhas e cartas de ${mes}`} linha={conta} colunas={["Obra", "Situação", "Sem movimentação"]}
      linhas={faltam.length} chave="planilhas" abertos={abertos} vazio="Nenhuma obra por enviar.">
      {vis.map(l => {
        const nao = l.medicao_id === null;
        return (
          <tr key={`${l.contrato_id}-${l.medicao_id}`} className="k-tabela__linha">
            <th scope="row" className="k-tabela__principal">
              <NomeDaObra l={l} para={destinoDaLinha(l)} ir={ir} />
              <span className="k-tabela__sub">{[l.contratante, l.medicao ?? (l.prevista?.a_mao && ultimaMedicao(null, l.prevista))].filter(Boolean).join(" · ")}</span>
            </th>
            <td data-rotulo="Situação"><Selo pequeno tom={nao ? "neutro" : "alerta"}>{nao ? "Não iniciada" : l.acao === "corrigir_reenviar" ? "Não entregue" : "Registrada, não enviada"}</Selo></td>
            <td data-rotulo="Sem movimentação"><SemMovimentacao l={l} hoje={lista.hoje} /></td>
            <td className="k-tabela__acao"><Ato l={l} opera={opera} ir={ir} /></td>
          </tr>
        );
      })}
    </CartaoTabela>
  );
}

type ItemConferir = { chave: string; tipo: string; titulo: ReactNode; obra?: string | null; ato?: ReactNode };

function AConferir({ itens, abertos }: { itens: ItemConferir[]; abertos: ReturnType<typeof useAberto> }) {
  if (itens.length === 0) return null;
  const vis = abertos.aberto("conferir") ? itens : itens.slice(0, NA_TELA);
  return (
    <section className="k-cartao" aria-labelledby="in-conferir">
      <CabecaCartao id="in-conferir" titulo="A conferir" contagem={itens.length} />
      <ul className="k-lista">
        {vis.map(c => (
          <li key={c.chave} className="k-lista__item">
            <span className="k-lista__textos">
              <span className="k-lista__apoio"><Selo pequeno>{c.tipo}</Selo></span>
              <span className="k-lista__titulo">{c.titulo}</span>
              {c.obra && <span className="k-lista__apoio">{c.obra}</span>}
            </span>
            {c.ato && <span className="k-lista__acao">{c.ato}</span>}
          </li>
        ))}
      </ul>
      <VerTodas total={itens.length} na={NA_TELA} aberto={abertos.aberto("conferir")} aoAlternar={() => abertos.alternar("conferir")} />
    </section>
  );
}

type ItemEspera = { chave: string; titulo: ReactNode; apoio?: ReactNode; extra?: ReactNode; ato?: ReactNode };

function Sublista({ chave, titulo, itens, abertos }: { chave: string; titulo: string; itens: ItemEspera[]; abertos: ReturnType<typeof useAberto> }) {
  if (itens.length === 0) return null;
  const vis = abertos.aberto(chave) ? itens : itens.slice(0, NA_SUBLISTA);
  return (
    <div className="k-pilha k-pilha--2">
      <h4 className="k-rotulo k-rotulo--versalete">{titulo} <span className="k-contador">{itens.length}</span></h4>
      <ul className="k-lista">
        {vis.map(x => (
          <li key={x.chave} className="k-lista__item">
            <span className="k-lista__textos">
              <span className="k-lista__titulo">{x.titulo}</span>
              {x.extra}
              {x.apoio && <span className="k-lista__apoio">{x.apoio}</span>}
            </span>
            {x.ato && <span className="k-lista__acao">{x.ato}</span>}
          </li>
        ))}
      </ul>
      <div><VerTodas total={itens.length} na={NA_SUBLISTA} aberto={abertos.aberto(chave)} aoAlternar={() => abertos.alternar(chave)} /></div>
    </div>
  );
}

/* --------------------------------------------------------------------------------------------- vencimentos */

type Fatia = "proximos" | "vencidos" | "depois";
const FATIAS: Fatia[] = ["proximos", "vencidos", "depois"];
const naFatia = (v: VencimentoDoPainel, f: Fatia) =>
  f === "vencidos" ? v.dias < 0 : f === "proximos" ? v.dias >= 0 && v.dias <= PROXIMOS_DIAS : v.dias > PROXIMOS_DIAS && v.dias <= ATE_DIAS;

function prazoDe(dias: number): { texto: string; tom: "ruim" | "alerta" | "neutro" } {
  if (dias < 0) return { texto: `há ${-dias} ${dias === -1 ? "dia" : "dias"}`, tom: "ruim" };
  if (dias === 0) return { texto: "Hoje", tom: "ruim" };
  return { texto: `em ${dias} ${dias === 1 ? "dia" : "dias"}`, tom: dias <= 15 ? "ruim" : dias <= 45 ? "alerta" : "neutro" };
}

function Vencimentos({ v, opera, ir }: { v: VencimentosDaInicio; opera: boolean; ir: Ir }) {
  const { busca } = useRota();
  const [todos, setTodos] = useState(false);
  const fatia: Fatia = FATIAS.includes(busca.aba as Fatia) ? busca.aba as Fatia : "proximos";
  const assunto = v.grupos.some(g => g.id === busca.assunto) ? busca.assunto : "";
  const contratantes = [...new Set(v.itens.map(i => i.contratante).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const contratante = contratantes.includes(busca.contratante ?? "") ? busca.contratante : "";
  const passa = (i: VencimentoDoPainel) => (!assunto || i.grupo === assunto) && (!contratante || i.contratante === contratante);
  const conta = (f: Fatia) => v.itens.filter(i => naFatia(i, f) && passa(i)).length;
  const linhas = v.itens.filter(i => naFatia(i, fatia) && passa(i))
    .sort((a, b) => (fatia === "vencidos" ? a.dias - b.dias : a.dias - b.dias));
  // o corte so' esconde certidao, garantia e reajuste: o prazo da obra fica a' vista (decisao 09 do dono)
  const aVista = linhas.filter((i, n) => n < v.na_tela * 2 || i.grupo === "prazo");
  const vis = todos ? linhas : aVista;
  const filtros = (
    <div className="k-pilha k-pilha--linha k-pilha--2 in-filtros">
      <Seletor rotulo="Assunto" prefixo="Assunto:" valor={assunto} espera="Todos" aoMudar={x => trocarBusca({ assunto: String(x) || null })}
        opcoes={[{ valor: "", texto: "Todos" }, ...v.grupos.map(g => ({ valor: g.id, texto: g.rotulo, contagem: g.quantidade }))]} />
      {contratantes.length > 1 && (
        <Seletor rotulo="Contratante" prefixo="Contratante:" valor={contratante ?? ""} espera="Todos" aoMudar={x => trocarBusca({ contratante: String(x) || null })}
          opcoes={[{ valor: "", texto: "Todos" }, ...contratantes.map(c => ({ valor: c, texto: c }))]} />
      )}
    </div>
  );
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="in-vencimentos" id="vencimentos">
      <CabecaCartao id="in-vencimentos" titulo="Vencimentos" acoes={filtros} linha={
        <Segmentos rotulo="Vencimentos" quebra atual={fatia} aoEscolher={f => { setTodos(false); trocarBusca({ aba: f === "proximos" ? null : f }); }}
          opcoes={[
            { chave: "proximos", rotulo: `Próximos ${PROXIMOS_DIAS} dias`, contagem: conta("proximos") },
            { chave: "vencidos", rotulo: "Vencidos", contagem: conta("vencidos") },
            { chave: "depois", rotulo: `${PROXIMOS_DIAS + 1} a ${ATE_DIAS} dias`, contagem: conta("depois") },
          ]} />
      } />
      {linhas.length === 0 ? <Vazio>{fatia === "vencidos" ? "Nenhum vencido." : "Nenhum vencimento no período."}</Vazio> : (
        <>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos" aria-labelledby="in-vencimentos">
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Vencimento</th><th scope="col">Obra ou empresa</th><th scope="col">Data</th><th scope="col">Prazo</th>
                <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>
              </tr></thead>
              <tbody>
                {vis.map((i, n) => {
                  const d = destinoDoAviso({ ...i, nivel: "atencao", publico: [], valor_centavos: null, mensagem: "" } as unknown as Aviso);
                  const prazo = prazoDe(i.dias);
                  const titulo = i.detalhe ?? i.providencia;
                  return (
                    <tr key={`${i.tipo}-${i.data}-${i.contrato_id ?? i.entidade_id}-${n}`} className="k-tabela__linha">
                      <th scope="row" className="k-tabela__principal">
                        <span className="k-tabela__titulo">{titulo}</span>
                        {i.detalhe && <span className="k-tabela__sub">{i.providencia}</span>}
                      </th>
                      <td data-rotulo="Obra ou empresa">
                        <span className="k-texto">{i.obra ?? i.empresa ?? "—"}</span>
                        {i.contratante && <span className="k-tabela__sub">{i.contratante}</span>}
                      </td>
                      <td data-rotulo="Data" className="k-num">{fmtDataPura(i.data)}</td>
                      <td data-rotulo="Prazo"><Selo pequeno tom={prazo.tom}>{prazo.texto}</Selo></td>
                      <td className="k-tabela__acao">
                        {d && (opera && !i.pedido_em_curso
                          ? <BotaoAto para={d.para} secao={d.secao} busca={d.busca} ir={ir} cheio={false} rotulo={`${ATO_DO_VENCIMENTO[i.grupo]}: ${titulo}, ${i.obra ?? i.empresa ?? ""}`}>{ATO_DO_VENCIMENTO[i.grupo]}</BotaoAto>
                          : <Link className="k-link" para={d.para} secao={d.secao} busca={d.busca} ir={ir}>Abrir</Link>)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {linhas.length > aVista.length && (
            <div className="k-cartao__pe"><VerTodas total={linhas.length} na={aVista.length} aberto={todos} aoAlternar={() => setTodos(!todos)} /></div>
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------------------------------- a pagina */

/** Uma linha por processo: a medicao e o reajuste enviados num protocolo so' geram dois avisos do mesmo processo parado. */
function umPorProcesso(avisos: AvisoDaInicio[]): AvisoDaInicio[] {
  const vistos = new Set<number>();
  return avisos.filter(a => {
    const processo = processoDoAviso(a);
    if (processo === null) return true;
    if (vistos.has(processo)) return false;
    vistos.add(processo);
    return true;
  });
}

function processoDoAviso(a: AvisoDaInicio): number | null {
  return a.destino?.tela === "siga" ? a.destino.processo ?? null : null;
}

/** As medicoes que pedem o protocolo novo do mesmo processo numa linha so' ("7ª Medição e Reajuste da 7ª Medição: …"): um
 *  protocolo novo resolve todas. */
function juntarProtocoloNovo(avisos: AvisoDaInicio[]): AvisoDaInicio[] {
  const saida: AvisoDaInicio[] = [];
  const doProcesso = new Map<string, AvisoDaInicio>();
  for (const a of avisos) {
    const chave = a.tipo === "siga_protocolo_novo" && a.medicao && a.processos?.length ? a.processos.join(",") : null;
    const linha = chave === null ? undefined : doProcesso.get(chave);
    if (linha) {
      const nomes = linha.medicao ?? "";
      linha.medicao = `${nomes} e ${a.medicao}`;
      linha.mensagem = linha.medicao + linha.mensagem.slice(nomes.length);
      continue;
    }
    const nova = { ...a };
    if (chave !== null) doProcesso.set(chave, nova);
    saida.push(nova);
  }
  return saida;
}

export default function Inicio({ ir, usuario }: { ir: Ir; usuario: Usuario }) {
  const opera = usuario.perfil !== "diretoria";
  const verSiga = pode(usuario, "ver_siga");
  const [bloco, vigiar] = useRelendo();
  const painel = useLeitura<PainelInicio>("/api/inicio/painel", vigiar);
  const lista = useLeitura<ListaMedicoes>("/api/medicoes/lista", vigiar);
  const avisos = useLeitura<AvisosDaInicio>("/api/inicio?vencimentos=1", vigiar);
  const processos = useLeitura<ProcessoAConferir[]>(verSiga && opera ? "/api/siga/a-conferir" : null, vigiar);
  const abertos = useAberto();

  const titulo = <h1 className="k-so-leitor">Início</h1>;
  const p = painel.dados, l = lista.dados;

  const todas = l ? l.grupos.flatMap(g => g.linhas) : [];
  const comLotufo = todas.filter(x => x.com_quem === "lotufo" && x.medicao_id !== null && x.acao !== "enviar_planilha"
    && !(x.acao === "corrigir_reenviar" && x.competencia === l?.em_trabalho));
  const comOrgao = todas.filter(x => x.com_quem === "orgao");
  const comFaturamento = todas.filter(x => x.com_quem === "faturamento" && x.acao === "anexar_nota");
  const lidos = avisos.dados?.avisos ?? [];

  // A conferir: os processos de Medicoes sem medicao ligada e os avisos de ato da Lotufo sem lugar proprio na pagina
  const conferir: ItemConferir[] = [
    ...(processos.dados ?? []).map(x => ({
      chave: `siga-${x.id}`, tipo: "SIGA",
      titulo: <>Processo <Link className="k-link" para={{ tela: "siga-processo", id: x.id }} ir={ir}>{x.numero}</Link>
        {x.medicao_proposta ? <> · medição proposta: {x.medicao_proposta.titulo}{x.obra && ` de ${x.obra}`}</> : " · categoria Medições, sem medição vinculada"}</>,
      ato: opera ? <Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "siga-processo", id: x.id }} ir={ir}>
        {x.medicao_proposta ? "Vincular à medição" : "Abrir o processo"}</Link> : undefined,
    })),
    ...juntarProtocoloNovo(lidos.filter(a => (a.quem_age ?? "lotufo") === "lotufo" && !COM_LUGAR.has(a.tipo) && !SO_DO_SIGA.has(a.tipo))).map((a, n) => {
      const d = destinoDoAviso(a);
      return {
        chave: `aviso-${a.tipo}-${a.contrato_id}-${n}`, tipo: a.obra ? "Obra" : "Aviso", obra: a.obra,
        titulo: d ? <Link className="k-link" para={d.para} secao={d.secao} busca={d.busca} ir={ir}>{a.mensagem}</Link> : a.mensagem,
      };
    }),
  ];

  // Aguardando o orgao: as medicoes em analise (o SIGA quando o perfil o ve), os pedidos sem resposta e os outros
  // processos parados no SIGA
  const emAnalise: ItemEspera[] = comOrgao
    .sort((a, b) => (b.parada?.dias_uteis ?? -1) - (a.parada?.dias_uteis ?? -1))
    .map(x => ({
      chave: `med-${x.contrato_id}-${x.medicao_id}`,
      titulo: <Link className="k-link" para={destinoDaLinha(x)} ir={ir}>{[x.medicao, x.obra].filter(Boolean).join(" · ")}</Link>,
      apoio: <>competência {compCurta(x.competencia)}{x.parada && x.parada.dias_uteis !== null && <> · enviada {x.parada.hoje ? "hoje" : `há ${textoDoTempo(x.parada)}`}</>}</>,
      extra: verSiga && x.siga && !x.siga.sem_processo ? <SigaBloco siga={x.siga} hoje={l?.hoje ?? ""} ir={ir} /> : undefined,
      ato: x.acao === "registrar_boletim" && x.medicao_id !== null
        ? (opera ? <BotaoAto para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} secao="passo-2" ir={ir} cheio={false}>Registrar boletim</BotaoAto>
          : <Espera>Próximo: Registrar boletim</Espera>)
        : undefined,
    }));
  const doOrgao = lidos.filter(a => a.quem_age === "orgao");
  const itemDeAviso = (a: AvisoDaInicio, n: number): ItemEspera => {
    const d = destinoDoAviso(a);
    return {
      chave: `${a.tipo}-${a.contrato_id}-${n}`,
      titulo: d ? <Link className="k-link" para={d.para} secao={d.secao} busca={d.busca} ir={ir}>{a.mensagem}</Link> : a.mensagem,
      apoio: a.obra ?? undefined,
    };
  };
  const pedidos = doOrgao.filter(a => !SO_DO_SIGA.has(a.tipo)).map(itemDeAviso);
  // pela medicao, e nao pela obra: a medicao em analise ja' mostra o processo dela na propria linha; o da outra medicao da
  // mesma obra (a que espera o pagamento) fica aqui. Cada processo aparece uma vez na pagina
  const comLinha = new Set(comOrgao.flatMap(x => x.medicao_ids));
  const naLinha = new Set(comOrgao.flatMap(x => x.siga && !x.siga.sem_processo ? [x.siga.processo_id] : []));
  const outrosSiga = verSiga ? umPorProcesso(doOrgao.filter(a => a.tipo === "siga_parado" && !comLinha.has(a.medicao_id ?? 0)
    && !naLinha.has(processoDoAviso(a) ?? 0))).map(itemDeAviso) : [];
  const fat: ItemEspera[] = comFaturamento.map(x => ({
    chave: `fat-${x.contrato_id}-${x.medicao_id}`,
    titulo: <Link className="k-link" para={destinoDaLinha(x)} ir={ir}>{[x.medicao, x.obra].filter(Boolean).join(" · ")}</Link>,
    apoio: <>competência {compCurta(x.competencia)}{x.parada && x.parada.dias_uteis !== null && <> · espelho enviado há {textoDoTempo(x.parada)}</>}</>,
    ato: x.medicao_id !== null
      ? (opera ? <BotaoAto para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} secao="passo-4" ir={ir} cheio={false}>Anexar PDF da nota</BotaoAto>
        : <Espera>Próximo: Anexar PDF da nota</Espera>)
      : undefined,
  }));
  const totalOrgao = emAnalise.length + pedidos.length + outrosSiga.length;
  const nAcoes = comLotufo.length + conferir.length + (l ? l.grupos.flatMap(g => g.linhas).filter(x => x.competencia === l.em_trabalho && faltaPlanilha(x)).length : 0);

  return (
    <div className="ta-inicio in-pagina k-pilha k-pilha--6" ref={bloco}>
      {titulo}
      {!p && !painel.erro && <AnuncioCarga rotulo="Carregando o início…" />}
      {painel.erro && !p
        ? <Falha titulo="Não foi possível ler os números." aoTentar={painel.tentar}>{painel.erro}</Falha>
        : p ? <NumerosDoMes p={p} ir={ir} /> : <NumerosCarregando />}
      <div className="k-grade k-grade--7-5">
        <section className="k-grade__principal k-pilha k-pilha--6" aria-labelledby="in-nossa">
          <h2 className="k-titulo-cartao" id="in-nossa">Ações pendentes {l && <span className="k-contador">{nAcoes}</span>}</h2>
          {lista.erro && !l ? <Falha titulo="Não foi possível ler as medições." aoTentar={lista.tentar}>{lista.erro}</Falha>
            : !l ? <>
                <AnuncioCarga rotulo="Carregando as medições…" />
                <CartaoTabelaCarregando titulo="Medições" colunas={["Medição", "Passo", "Sem movimentação"]} />
                <CartaoTabelaCarregando titulo="Planilhas e cartas" colunas={["Obra", "Situação", "Sem movimentação"]} />
              </>
            : <>
                <Medicoes linhas={comLotufo} hoje={l.hoje} opera={opera} ir={ir} abertos={abertos} />
                <Planilhas lista={l} opera={opera} ir={ir} abertos={abertos} />
              </>}
          {avisos.erro && <Falha titulo="Não foi possível ler os avisos." aoTentar={avisos.tentar}>{avisos.erro}</Falha>}
          {processos.erro && !processos.dados && <Falha titulo="Não foi possível ler os processos do SIGA." aoTentar={processos.tentar}>{processos.erro}</Falha>}
          <AConferir itens={conferir} abertos={abertos} />
        </section>
        <section className="k-grade__lado k-pilha k-pilha--6" aria-labelledby="in-esperando">
          <h2 className="k-titulo-cartao" id="in-esperando">Aguardando terceiros {l && <span className="k-contador">{totalOrgao + fat.length}</span>}</h2>
          {!l && !lista.erro && <section className="k-cartao" aria-busy="true"><Carregando rotulo="Carregando o que aguarda terceiros…" linhas={4} /></section>}
          {l && (avisos.dados || avisos.erro) && totalOrgao + fat.length === 0 && <section className="k-cartao"><Vazio>Nenhum item aguardando o órgão ou o faturamento.</Vazio></section>}
          {totalOrgao > 0 && (
            <section className="k-cartao" aria-labelledby="in-orgao">
              <CabecaCartao id="in-orgao" titulo="Do órgão" contagem={totalOrgao} />
              <div className="k-pilha k-pilha--6">
                <Sublista chave="analise" titulo="Em análise no órgão" itens={emAnalise} abertos={abertos} />
                <Sublista chave="pedidos" titulo="Pedidos sem resposta" itens={pedidos} abertos={abertos} />
                <Sublista chave="outros" titulo="Outros processos sem movimentação" itens={outrosSiga} abertos={abertos} />
              </div>
            </section>
          )}
          {fat.length > 0 && (
            <section className="k-cartao" aria-labelledby="in-faturamento">
              <CabecaCartao id="in-faturamento" titulo="Do faturamento" contagem={fat.length}
                apoio={`Espelhos enviados há ${l?.limites.dias_anexar_nota ?? 7} dias úteis ou mais, sem nota.`} />
              <Sublista chave="faturamento" titulo="Espelhos sem nota" itens={fat} abertos={abertos} />
            </section>
          )}
        </section>
      </div>
      {/* `?.vencimentos`: nos segundos do deploy em que a tela nova fala com o servidor antigo, a resposta vem sem eles */}
      {avisos.dados?.vencimentos ? <Vencimentos v={avisos.dados.vencimentos} opera={opera} ir={ir} />
        : avisos.erro ? <Falha titulo="Não foi possível ler os vencimentos." aoTentar={avisos.tentar}>{avisos.erro}</Falha>
        : !avisos.dados && <section className="k-cartao" aria-busy="true"><CabecaCartao titulo="Vencimentos" /><Carregando rotulo="Carregando os vencimentos…" linhas={4} /></section>}
    </div>
  );
}

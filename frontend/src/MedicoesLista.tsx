import { secaoDoAto } from "./filaMedicoes";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, mensagemDeErro } from "./api";
import { useAoDesfazerDeFora } from "./desfazerRegistro";
import { lembrar, useRelendo, type Vigiar } from "./memoria";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import {
  casaBusca, compAbrev, compCurta, competenciasDe, compSoma, contagemPorContratante, contratantesDe, filtrar,
  ETAPAS_MES, filtrosDaBusca, GRUPO_DE_QUEM, ondeIniciar, paraBusca, ROTULO_DA_ETAPA, ROTULO_DO_ATO, ultimaMedicao, type LinhaDaLista, type LinhaDoMes,
  type ListaMedicoes, type Mes,
} from "./listaMedicoes";
import type { Usuario } from "./Login";
import Medicoes12Meses from "./Medicoes12Meses";
import MedicoesMes from "./MedicoesMes";
import {
  Aprovado, BotaoAto, ChipsContratante, desde, Espera, NomeDaObra, Parada, PassosBarra, Procura, SemData, SigaBloco,
  TextoComDica, TextoDaObra, Valor,
} from "./MedicoesPecas";
import { AnuncioCarga, Abas, Aviso, CabecaPagina, Esqueleto, Falha, Janela, Vazio } from "./pecasKit";
import { Procura as ProcuraKit, Seletor } from "./pecasKitCampos";
import { trocarBusca, type AbaMedicoes, type Busca, type Ir, type Rota } from "./rota";
import { diaLocal, fmtDiaNoAno, mesAtualLocal } from "./tempo";
import "./medicoesLista.css";

// Medicoes no kit (issue #925, docs/adr/0024): tres vistas, cada uma no proprio endereco. A Fila ("/medicoes") e' toda
// medicao em aberto, de qualquer competencia, agrupada pelo responsavel, a mais tempo sem movimentacao primeiro; o Mes
// ("/medicoes/mes") e' cada obra ativa na competencia, etapa por etapa, no valor integral; os 12 meses
// ("/medicoes/12-meses") e' a situacao de cada obra nas ultimas 12 competencias. O servidor manda tudo pronto
// (`fila_medicoes.lista`, `medicoes_mes.mes`, `medicoes_mes.doze_meses`); a tela so' filtra e desenha. Os filtros
// (?contratante=, ?busca=, ?competencia=, ?etapa=) ficam no endereco.

export const DICA_PASSO = "Passo indica o que falta fazer. No Mês e nos 12 meses aparece a etapa, que indica o que já aconteceu: Planilha e carta = A enviar ou, com revisão por enviar, Em análise; Análise do órgão = Em análise; Espelhos e Notas = Boletim ou, com a nota emitida por validar, Nota; Envio da nota = Nota.";
export const DICA_CRITERIO = "Sem movimentação: dias úteis desde o último evento da medição (quando o responsável é o órgão, desde o envio da planilha). Cinza abaixo de 10, âmbar de 10 a 19, vermelho a partir de 20. O \"sem movimentação há… no SIGA\" da coluna do órgão é outra contagem: dias úteis sem movimentação do processo no SIGA, com o critério do SIGA (vermelho a partir de 10).";

const APOIO: Record<AbaMedicoes, string> = {
  fila: "Toda medição em aberto, de qualquer competência. Primeiro, a que está há mais tempo sem movimentação.",
  mes: "Cada obra ativa na competência, etapa por etapa.",
  "12-meses": "A situação da medição de cada obra nas últimas 12 competências.",
};

/** A leitura de uma resposta do servidor: os dados, a falha e o "Tentar novamente". `manter` deixa os dados de antes na
 *  tela enquanto a nova leitura nao chega (a troca de competencia do Mes). Com `vigiar` (`useRelendo`), e' a leitura de uma
 *  tela de LISTA: abre com a ultima resposta desta aba (memoria.ts), se houver, e confere por tras. */
export function useLeitura<T>(url: string | null, vigiar?: Vigiar) {
  const [dados, setDados] = useState<T | null>(() => (vigiar ? lembrar<T>(url) : null) ?? null);
  const [erro, setErro] = useState("");
  const [lendo, setLendo] = useState(false);
  const [vez, setVez] = useState(0);
  const naTela = useRef(dados === null ? null : url);      // o endereco da resposta que a tela mostra
  useEffect(() => {
    if (url === null) return;
    let vivo = true;
    const antes = vigiar ? lembrar<T>(url) : undefined;
    if (antes) { setDados(antes); naTela.current = url; }
    // a resposta deste endereco ja' esta' na tela: a de antes (memoria.ts) ou, na releitura, a de antes do Desfazer
    const relendo = naTela.current === url;
    if (!relendo) setLendo(true);
    setErro("");      // a falha de outro endereco (a competencia anterior do Mes) nao fica na tela
    const ler = () => api<T>(url)
      .then(d => { if (vivo) { naTela.current = url; setDados(d); setErro(""); } })
      // a conferencia que falhou: o numero de antes sai, para a falha aparecer (o de outro endereco, a tela trata)
      .catch(e => { if (vivo) { if (naTela.current === url) { naTela.current = null; setDados(null); } setErro(mensagemDeErro(e)); } })
      .finally(() => { if (vivo) setLendo(false); });
    let encerrar = () => {};
    if (relendo && vigiar) encerrar = vigiar(ler); else void ler();
    return () => { vivo = false; encerrar(); };
  }, [url, vez, vigiar]);
  // a leitura que falhou recomeca do zero: os dados de outra competencia nao voltam enquanto a nova nao chega
  const tentar = useCallback(() => { naTela.current = null; setErro(""); setDados(null); setVez(v => v + 1); }, []);
  // o registro do envio desfeito pela mensagem do canto volta a medicao de passo: a lista na tela le de novo
  useAoDesfazerDeFora(medicaoId => { if (medicaoId !== null) setVez(v => v + 1); });
  return { dados, erro, lendo, tentar };
}

const COLUNAS = 6;

/** A acao da linha da Fila. Lotufo: o botao do ato (a diretoria le "Próximo: <ato>"). Faturamento: "Anexar PDF da
 *  nota" a partir de 7 dias uteis sem movimentacao, senao "Responsável: faturamento". Orgao: o SIGA. */
function AtoDaFila({ l, opera, hoje, ir }: { l: LinhaDaLista; opera: boolean; hoje: string; ir: Ir }) {
  if (l.com_quem === null) return null;
  if (l.com_quem === "orgao") return <SigaBloco siga={l.siga} hoje={hoje} ir={ir} />;
  if (l.com_quem === "faturamento") {
    if (l.acao === "anexar_nota" && opera && l.medicao_id !== null) {
      return (
        <BotaoAto para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} secao="passo-4" ir={ir} cheio={false}
          rotulo={`Anexar PDF da nota: ${l.medicao ?? "medição"} de ${l.obra}`}>
          <IconeKit nome="clipe" />Anexar PDF da nota
        </BotaoAto>
      );
    }
    return <Espera relogio>Responsável: faturamento</Espera>;
  }
  if (l.acao === null) return <Espera relogio>Responsável: Lotufo</Espera>;
  const inicio = l.medicao_id === null ? ondeIniciar(l.contrato_id, l.competencia, l.prevista) : null;
  const rotulo = inicio?.ato ?? ROTULO_DO_ATO[l.acao];
  if (!opera) return <Espera>Próximo: {rotulo}</Espera>;
  const nome = `${rotulo}: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`;
  // #1029: o espelho ja' feito por fora destrava a medicao no mesmo passo (a outra saida do "Gerar espelho")
  if (l.medicao_id !== null && l.acao === "gerar_espelho") {
    const para: Rota = { tela: "medicao", obra: l.contrato_id, id: l.medicao_id };
    return (
      <span className="k-pilha k-pilha--1">
        <BotaoAto para={para} secao={secaoDoAto(l.acao, l.passo.numero)} ir={ir} rotulo={nome}>{rotulo}</BotaoAto>
        <Link className="k-link k-texto--pequeno" para={para} secao={secaoDoAto(l.acao, l.passo.numero)} ir={ir}
          aria-label={`Espelho já feito por fora? Registrar: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`}>Já feito por fora?</Link>
      </span>
    );
  }
  return inicio
    ? <BotaoAto para={inicio.para} busca={inicio.busca} ir={ir} rotulo={nome}>{rotulo}</BotaoAto>
    : <BotaoAto para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id! }} secao={secaoDoAto(l.acao, l.passo.numero)} ir={ir} rotulo={nome}>{rotulo}</BotaoAto>;
}

/** O orgao respondeu e ninguem classificou: fica na linha, com o sino dispensado ou nao, e leva ate' a resposta. */
function Respondeu({ l, hoje, ir }: { l: LinhaDaLista; hoje: string; ir: Ir }) {
  if (!l.orgao_respondeu_em || l.medicao_id === null) return null;
  return (
    <span className="k-tabela__sub"><Link className="k-link" para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} secao="respostas" ir={ir}
      aria-label={`Ver a resposta do órgão: ${l.medicao ?? "medição"} de ${l.obra}`}>Órgão respondeu em {fmtDiaNoAno(diaLocal(l.orgao_respondeu_em), hoje)}</Link></span>
  );
}

function LinhaFila({ l, opera, hoje, ir }: { l: LinhaDaLista; opera: boolean; hoje: string; ir: Ir }) {
  const naoIniciada = l.medicao_id === null;
  const destino: Rota = naoIniciada ? { tela: "obra", id: l.contrato_id, aba: "medicoes" } : { tela: "medicao", obra: l.contrato_id, id: l.medicao_id! };
  // na nao iniciada, "sem medições" ou "última em" no lugar do nome da medicao, como no prototipo
  const apoio = [naoIniciada ? ultimaMedicao(l.ultima_competencia, l.prevista) : l.medicao, `competência ${compCurta(l.competencia)}`,
    l.contratante].filter(Boolean).join(" · ");
  const passo = l.passo.posicao !== null ? l.passo.posicao - 1 : -1;
  return (
    <tr className="k-tabela__linha">
      <th scope="row" className="k-tabela__principal">
        <NomeDaObra l={l} para={destino} ir={ir} />
        <span className="k-tabela__sub">{apoio}</span>
        <Respondeu l={l} hoje={hoje} ir={ir} />
      </th>
      <td data-rotulo="Passo"><PassosBarra nome={naoIniciada ? "Não iniciada" : l.passo.nome ?? "—"} passo={naoIniciada ? -1 : passo} total={l.passo.total || 5} /></td>
      <td data-rotulo="Sem movimentação">
        {naoIniciada ? <span className="k-vazio-valor" aria-label="sem valor">—</span>
          : !l.parada || l.parada.dias_uteis === null ? <SemData />
          : <Parada parada={l.parada} apoio={desde(l.parada.desde, hoje)} />}
      </td>
      <td className="k-tabela__num" data-rotulo="Solicitado"><Valor centavos={l.pedido_centavos} /></td>
      <td className="k-tabela__num" data-rotulo="Aprovado"><Aprovado l={l} /></td>
      <td className="k-tabela__acao"><AtoDaFila l={l} opera={opera} hoje={hoje} ir={ir} /></td>
    </tr>
  );
}

function LinhaConcluida({ l, hoje, ir }: { l: LinhaDaLista; hoje: string; ir: Ir }) {
  const dia = fmtDiaNoAno(l.nota_enviada_em, hoje);
  return (
    <tr className="k-tabela__linha k-tabela__linha--concluida">
      <th scope="row" className="k-tabela__principal">
        <NomeDaObra l={l} para={l.medicao_id !== null ? { tela: "medicao", obra: l.contrato_id, id: l.medicao_id } : { tela: "obra", id: l.contrato_id, aba: "medicoes" }} ir={ir} />
        <span className="k-tabela__sub">{[l.medicao, `competência ${compCurta(l.competencia)}`, l.contratante].filter(Boolean).join(" · ")}</span>
        <Respondeu l={l} hoje={hoje} ir={ir} />
      </th>
      <td data-rotulo="Passo"><PassosBarra nome={`Nota enviada${dia ? ` ${dia}` : ""}`} passo={5} total={l.passo.total || 5} tudoFeito /></td>
      <td data-rotulo="Sem movimentação" />
      <td className="k-tabela__num" data-rotulo="Solicitado"><Valor centavos={l.pedido_centavos} /></td>
      <td className="k-tabela__num" data-rotulo="Aprovado"><Aprovado l={l} /></td>
      <td className="k-tabela__acao" />
    </tr>
  );
}

function CabecaDaTabela() {
  return (
    <thead className="k-tabela__cabeca">
      <tr>
        <th scope="col">Medição</th>
        <th scope="col"><TextoComDica texto={DICA_PASSO} posicao="baixo" alinhar="inicio">Passo</TextoComDica></th>
        <th scope="col"><TextoComDica texto={DICA_CRITERIO} posicao="baixo" alinhar="inicio">Sem movimentação</TextoComDica></th>
        <th scope="col" className="k-tabela__num">Solicitado</th>
        <th scope="col" className="k-tabela__num">Aprovado</th>
        <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>
      </tr>
    </thead>
  );
}

function Fila({ usuario, busca, ir, aoContar }: { usuario: Usuario; busca: Busca; ir: Ir; aoContar: (n: number | null) => void }) {
  const [bloco, vigiar] = useRelendo();
  const { dados, erro, tentar, lendo } = useLeitura<ListaMedicoes>("/api/medicoes/lista", vigiar);
  const [verConcluidas, setVerConcluidas] = useState(false);
  const opera = usuario.perfil !== "diretoria";
  const f = filtrosDaBusca(busca);
  useEffect(() => { aoContar(dados ? dados.numeros.abertas : null); }, [dados, aoContar]);

  const abertas = dados ? dados.grupos.flatMap(g => g.linhas) : [];
  const semContratante = filtrar(abertas, f, true);
  const chips = (
    <ChipsContratante contratantes={dados ? contratantesDe(dados) : []} contagem={contagemPorContratante(semContratante)}
      atual={f.contratante} aoEscolher={c => trocarBusca({ contratante: c })} semContagem={!dados} />
  );
  const cabeca = (
    <header className="k-cartao__cabeca">
      <div className="k-cartao__titulos">{chips}</div>
      <div className="k-cartao__acoes k-cartao__acoes--esticar med-controles">
        <Procura valor={f.busca} aoMudar={v => trocarBusca({ busca: v })} />
        <div className="med-seletor-comp">
          <Seletor rotulo="Competência" espera="Competência" multiplo icone="calendario"
            opcoes={(dados ? competenciasDe(dados, f.competencias) : []).map(([c, n]) => ({ valor: c, texto: compCurta(c), contagem: n }))}
            valor={f.competencias}
            aoMudar={v => trocarBusca({ competencia: paraBusca([...(v as string[])].sort((a, b) => b.localeCompare(a))) })} />
        </div>
      </div>
    </header>
  );
  const cartao = (corpo: React.ReactNode) => <section className="k-cartao k-cartao--sem-recuo" aria-label="Fila de medições" ref={bloco}>{cabeca}{corpo}</section>;

  if (!dados && erro) {
    return cartao(
      <div className="k-cartao__corpo med-miolo">
        <Falha titulo="Não foi possível ler as medições." aoTentar={tentar} tentando={lendo}>{erro} Nada foi alterado.</Falha>
      </div>,
    );
  }
  if (!dados) {
    return cartao(
      <>
        <AnuncioCarga rotulo="Carregando as medições" />
        <div className="k-cartao__rolagem">
          <table className="k-tabela k-tabela--blocos med-fila" aria-busy="true">
            <CabecaDaTabela />
            <tbody>
              {Array.from({ length: 5 }, (_, i) => (
                <tr key={i} className="k-tabela__linha">
                  <th scope="row" className="k-tabela__principal"><Esqueleto forma="longo" /><Esqueleto forma="rotulo" /></th>
                  <td><Esqueleto /></td><td><Esqueleto forma="medio" /></td><td><Esqueleto /></td><td><Esqueleto /></td><td className="k-tabela__acao" />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>,
    );
  }

  const grupos = dados.grupos.map(g => ({ ...g, linhas: filtrar(g.linhas, f) })).filter(g => g.linhas.length > 0);
  const concluidas = filtrar(dados.concluidas, f);
  const comFiltro = !!(f.contratante || f.busca || f.competencias.length);
  const partes = [f.contratante, ...f.competencias.map(compCurta), f.busca && `“${f.busca}”`].filter(Boolean) as string[];
  const limpar = () => trocarBusca({ contratante: null, busca: null, competencia: null });
  return cartao(
    <div className="k-cartao__rolagem">
      <table aria-label="Medições em aberto" className="k-tabela k-tabela--blocos med-fila">
        <CabecaDaTabela />
        {grupos.map(g => (
          <tbody key={g.com_quem}>
            <tr className="k-tabela__grupo">
              <th colSpan={COLUNAS} scope="rowgroup">
                <span className="k-tabela__grupo-nome">{GRUPO_DE_QUEM[g.com_quem].rotulo}</span>
                <span className="k-contador">{g.linhas.length}</span>
                {GRUPO_DE_QUEM[g.com_quem].nota && <span className="k-tabela__grupo-nota">· {GRUPO_DE_QUEM[g.com_quem].nota}</span>}
              </th>
            </tr>
            {g.linhas.map(l => <LinhaFila key={l.medicao_id ?? `obra-${l.contrato_id}`} l={l} opera={opera} hoje={dados.hoje} ir={ir} />)}
          </tbody>
        ))}
        {grupos.length === 0 && (
          <tbody>
            <tr className="k-tabela__vazia">
              <td colSpan={COLUNAS}>
                {abertas.length > 0 && comFiltro
                  ? <Vazio tipo="filtro" aoLimparFiltros={limpar}>Nenhuma medição com esses filtros: {partes.join(" · ")}.</Vazio>
                  : <Vazio>Nenhuma medição em aberto.</Vazio>}
              </td>
            </tr>
          </tbody>
        )}
        {concluidas.length > 0 && (
          <tbody>
            <tr className="k-tabela__grupo k-tabela__grupo--abre">
              <th colSpan={COLUNAS} scope="rowgroup">
                <button type="button" className="k-tabela__grupo-botao" aria-expanded={verConcluidas} onClick={() => setVerConcluidas(v => !v)}>
                  <IconeKit nome="direita" className="k-icone--16 k-tabela__seta" />
                  <span className="k-tabela__grupo-nome">Concluídas no mês</span>
                  <span className="k-contador">{concluidas.length}</span>
                  <span className="k-tabela__grupo-nota">· com a nota enviada ao órgão</span>
                </button>
              </th>
            </tr>
          </tbody>
        )}
        {concluidas.length > 0 && (
          <tbody hidden={!verConcluidas}>
            {verConcluidas && concluidas.map(l => <LinhaConcluida key={l.medicao_id ?? `c-${l.contrato_id}`} l={l} hoje={dados.hoje} ir={ir} />)}
          </tbody>
        )}
      </table>
    </div>,
  );
}

// --------------------------------------------------------------------------------------------- janela Nova medicao

/** A linha menos adiantada da obra na competencia (a que a janela descreve). */
function situacaoDa(linhas: LinhaDoMes[]): LinhaDoMes | null {
  return [...linhas].sort((a, b) => ETAPAS_MES.indexOf(a.etapa) - ETAPAS_MES.indexOf(b.etapa))[0] ?? null;
}

/** "Escolha a obra": as obras ativas da competencia atual, com a situacao de cada uma nela. A obra que ja' tem medicao na
 *  competencia ganha o aviso "já tem a Nª", com o link para ela; "Continuar" leva a' Nova medicao da obra. */
function JanelaNovaMedicao({ aoFechar, ir }: { aoFechar: () => void; ir: Ir }) {
  const { dados, erro, tentar, lendo } = useLeitura<Mes>("/api/medicoes/mes");
  const [q, setQ] = useState("");
  const [selecao, setEscolhida] = useState<number | null>(null);
  const linhas = dados ? dados.grupos.flatMap(g => g.linhas).filter(l => l.ativa) : [];      // so' as obras ativas
  const porObra = new Map<number, LinhaDoMes[]>();
  for (const l of linhas) porObra.set(l.contrato_id, [...(porObra.get(l.contrato_id) ?? []), l]);
  const obras = [...porObra.values()].map(ls => ls[0]).filter(l => casaBusca(l, q))
    .sort((a, b) => a.obra.localeCompare(b.obra, "pt-BR"));
  const escolhida = obras.find(o => o.contrato_id === selecao)?.contrato_id ?? null;
  const buscar = (busca: string) => {
    setQ(busca);
    if (!obras.some(o => o.contrato_id === selecao && casaBusca(o, busca))) setEscolhida(null);
  };
  const fora = q.trim() && dados ? dados.encerramento.filter(o => casaBusca(o, q)) : [];
  const comp = dados?.competencia ?? "";
  const texto = (l: LinhaDoMes | null) => {
    if (!l) return "";
    if (l.nao_iniciada) return l.prevista?.a_mao ? `${compAbrev(comp)}: ${l.prevista.medicao} prevista` : `${compAbrev(comp)} não iniciada`;
    return `${compAbrev(comp)}: ${l.medicao} · ${ROTULO_DA_ETAPA[l.etapa]}${l.passo ? ` (${l.passo.nome})` : ""}`;
  };
  const sit = escolhida !== null ? situacaoDa(porObra.get(escolhida) ?? []) : null;
  // a obra "não iniciada" abre na competencia que a lista mostra, como o "Iniciar medição" da Fila; a que ja' mediu, na
  // seguinte (a que a pagina sugere)
  const continuar = () => {
    if (escolhida === null) return;
    aoFechar();
    if (!sit?.nao_iniciada || !comp) { ir({ tela: "nova-medicao", obra: escolhida }); return; }
    const { para, busca } = ondeIniciar(escolhida, comp, sit.prevista);
    ir(para, busca && { busca });
  };
  return (
    <Janela titulo="Nova medição" texto="Escolha a obra. Na página seguinte, o nº e o período vêm da medição anterior."
      largura="media" className="med-janela" aoFechar={aoFechar}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Cancelar</button>
        <button type="button" className="k-botao k-botao--cheio" disabled={escolhida === null} onClick={continuar}>Continuar</button>
      </>}>
      <div className="k-campo">
        <label className="k-campo__rotulo" htmlFor="med-janela-busca">Obra</label>
        {/* a busca e' o primeiro controle da janela: a Janela poe o foco nela ao abrir */}
        <ProcuraKit id="med-janela-busca" rotulo="Obra" espera="Nome ou nº da obra…" largo valor={q} aoMudar={buscar} />
        {erro && !dados && <Falha variante="compacta" aoTentar={tentar} tentando={lendo}>Não foi possível ler as obras: {erro}</Falha>}
        {!dados && !erro && <p className="k-apoio" role="status">Carregando as obras…</p>}
        {dados && (
          <ul className="k-lista-solta k-lista-solta--largo med-janela__obras" role="listbox" aria-label="Obras ativas">
            {obras.length === 0 && <li className="k-lista-solta__vazio">Nenhuma obra ativa com esse nome.</li>}
            {obras.map(o => (
              <li key={o.contrato_id} className="k-lista-solta__item" role="option" aria-selected={escolhida === o.contrato_id} tabIndex={0}
                onClick={() => setEscolhida(o.contrato_id)}
                onKeyDown={ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setEscolhida(o.contrato_id); } }}>
                <span className="k-lista-solta__texto">
                  <span><TextoDaObra obra={o.obra} numero={o.obra_numero} /></span>
                  <span className="k-lista-solta__apoio">{texto(situacaoDa(porObra.get(o.contrato_id) ?? []))}</span>
                </span>
                <span className="k-lista-solta__apoio">{o.contratante}</span>
                <IconeKit nome="visto" className="k-lista-solta__visto" />
              </li>
            ))}
          </ul>
        )}
        {fora.length > 0 && (
          <p className="k-campo__ajuda">Fora da lista, por estar com o contrato em encerramento: {fora.map(o => o.obra).join(", ")}.</p>
        )}
      </div>
      {sit && !sit.nao_iniciada && sit.medicao_id !== null && (
        <Aviso tom="alerta" papel="status"
          acoes={<Link className="k-link k-link--icone" para={{ tela: "medicao", obra: sit.contrato_id, id: sit.medicao_id }} ir={ir}>
            Abrir a {sit.medicao}<IconeKit nome="flecha-direita" className="k-icone--16" /></Link>}>
          <strong>{sit.obra} já tem a {sit.medicao} de {compCurta(comp)}</strong>, em {ROTULO_DA_ETAPA[sit.etapa]}
          {sit.passo ? ` (${sit.passo.nome})` : ""}. Uma medição nova seria a seguinte a ela. Para alterar esta, abra a medição.
        </Aviso>
      )}
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------------------ pagina

export default function MedicoesLista({ usuario, aba = "fila", busca = {}, ir }: { usuario: Usuario; aba?: AbaMedicoes; busca?: Busca; ir: Ir }) {
  const [nFila, setNFila] = useState<number | null>(null);
  const [janela, setJanela] = useState(false);
  const opera = usuario.perfil !== "diretoria";
  const emTrabalho = compSoma(mesAtualLocal(), -1);
  const compDoMes = aba === "mes" && /^\d{4}-\d{2}$/.test(busca.competencia ?? busca.mes ?? "") ? (busca.competencia ?? busca.mes)! : emTrabalho;
  const aoContar = useCallback((n: number | null) => setNFila(n), []);
  return (
    <div className="k-pilha k-pilha--6 med-pagina">
      <div className="med-abertura">
        <CabecaPagina titulo="Medições" apoio={APOIO[aba]}
          acoes={opera && (
            <button type="button" className="k-botao k-botao--contorno" onClick={() => setJanela(true)}>
              <IconeKit nome="somar" />Nova medição
            </button>
          )}
          abas={<Abas rotulo="Vistas de Medições" atual={aba} ir={ir} abas={[
            { chave: "fila", rotulo: "Fila", contagem: aba === "fila" && nFila !== null ? nFila : undefined, para: { tela: "medicoes" } },
            { chave: "mes", rotulo: "Mês", detalhe: compAbrev(compDoMes), para: { tela: "medicoes", aba: "mes" } },
            { chave: "12-meses", rotulo: "12 meses", para: { tela: "medicoes", aba: "12-meses" } },
          ]} />} />
      </div>
      <div className="k-pilha med-corpo-aba">
        {aba === "fila" && <Fila usuario={usuario} busca={busca} ir={ir} aoContar={aoContar} />}
        {aba === "mes" && <MedicoesMes usuario={usuario} busca={busca} ir={ir} />}
        {aba === "12-meses" && <Medicoes12Meses busca={busca} ir={ir} />}
      </div>
      {janela && opera && <JanelaNovaMedicao aoFechar={() => setJanela(false)} ir={ir} />}
    </div>
  );
}

import { secaoDoAto } from "./filaMedicoes";
import { useEffect, useState, type ReactNode } from "react";
import { Baixar, FalhaAoBaixar, useBaixar, type ControleDeBaixar } from "./arquivosKit";
import { focarQuandoSair } from "./foco";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import {
  casaBusca, COLUNAS_MES, compCurta, compLonga, COMPETENCIA, compSoma, compTitulo, contagemPorContratante, ETAPA_NA_BUSCA,
  etapaDaBusca, ETAPAS_MES, ondeIniciar, ROTULO_DA_ETAPA, ROTULO_DO_ATO, ultimaMedicao, type ColunaMes, type EtapaMes, type LinhaDoMes, type Mes,
} from "./listaMedicoes";
import type { Usuario } from "./Login";
import { useLeitura } from "./MedicoesLista";
import {
  Aprovado, BotaoAto, ChipsContratante, desde, Espera, Parada, Procura, SemData, SigaBloco, TextoComDica, TextoDaObra, Valor,
} from "./MedicoesPecas";
import { AnuncioCarga, Dica, Esqueleto, Falha, Vazio } from "./pecasKit";
import { useConferindo, useRelendo } from "./memoria";
import { trocarBusca, type Busca, type Ir } from "./rota";
import { fmtDataHora, fmtDiaNoAno, mesAtualLocal } from "./tempo";

// A vista Mes de Medicoes (#925, docs/adr/0024): cada obra ativa na competencia, etapa por etapa, no valor integral
// (como no boletim). GET /api/medicoes/mes?competencia= traz as linhas por contratante, as datas de cada etapa, a faixa
// (somas por etapa, por contratante) e as obras em encerramento que ficam fora. A tela filtra pelo contratante, pela
// busca e pela etapa da faixa (?etapa=), e o CSV leva o mesmo recorte.

const MARCA: Record<EtapaMes, string> = {
  sem_valor: "a-enviar",
  a_enviar: "a-enviar", em_analise: "em-analise", boletim: "boletim", nota: "nota", protocolado: "protocolado", recebido: "recebido",
};
const EVENTO: Record<ColunaMes, string> = {
  em_analise: "data do envio da planilha", boletim: "data do boletim recebido", nota: "data da emissão da nota",
  protocolado: "data do protocolo da nota no órgão", recebido: "data da baixa lida do RM",
};
const JUNTA: Record<EtapaMes, string> = {
  sem_valor: "Aprovada com R$ 0,00 e encerrada sem cobrança.",
  a_enviar: "Obra ativa sem medição na competência, ou planilha registrada e ainda não enviada. Na Fila: Não iniciada ou Planilha e carta.",
  em_analise: "Planilha enviada, sem boletim. Na Fila: Análise do órgão ou, com revisão por enviar, Planilha e carta.",
  boletim: "Boletim recebido, nota ainda não emitida. Na Fila: Espelhos ou Notas.",
  nota: "Nota emitida e ainda não protocolada. Na Fila: Envio da nota ou, com nota por validar, Notas. Fora da Fila: aguardando pagamento, na obra sem o Envio da nota.",
  protocolado: "Nota protocolada no órgão, sem baixa no RM. Não está mais na Fila (Concluídas no mês).",
  recebido: "Baixa lida do RM.",
};
const DICA_TOTAL = "Soma de Em análise a Recebido, o que já foi enviado ao órgão: o valor aprovado de cada medição ou, enquanto não há boletim, o solicitado. A enviar não entra. Por isso difere da soma dos subtotais de Solicitado e de Aprovado da tabela.";
const DICA_LINHAS = "Uma linha por medição. A obra com projeto e execução, ou com reajuste em outra etapa, tem duas. Os números do contratante contam linhas.";
const COLUNAS = 9;

function Feito({ data, hoje }: { data: string | null; hoje: string }) {
  const d = fmtDiaNoAno(data, hoje);
  return (
    <span className="med-feito">
      <IconeKit nome="visto" className="k-icone--16" />
      {d ? <span className="k-num">{d}</span> : <span className="med-feito__sem-data">sem data</span>}
    </span>
  );
}

/** A celula da etapa da vez: o selo de A enviar ou Nao iniciada, o "desde" do protocolo ou os dias sem movimentacao. */
function CelulaDaVez({ l, coluna, hoje }: { l: LinhaDoMes; coluna: ColunaMes; hoje: string }) {
  if (coluna === "em_analise" && l.nao_iniciada) return <span className="k-selo k-selo--neutro k-selo--pequeno">Não iniciada</span>;
  const parada = l.parada && l.parada.dias_uteis !== null ? l.parada : null;
  if (coluna === "em_analise" && l.etapa === "a_enviar") {
    return (
      <span className="med-vez__pilha">
        <span className="k-selo k-selo--neutro k-selo--pequeno">A enviar</span>
        {parada && <Parada parada={parada} />}
      </span>
    );
  }
  if (coluna === "protocolado") {
    const d = fmtDiaNoAno(l.protocolo?.desde, hoje);
    return (
      <span className="med-vez__linha">
        {d && <span className="k-selo k-selo--info k-selo--pequeno">desde {d}</span>}
        {l.protocolo?.revisao ? <span className="k-selo k-selo--neutro k-selo--pequeno">Rev. {l.protocolo.revisao}</span> : null}
      </span>
    );
  }
  const passo = l.passo?.nome ?? "";
  if (!parada) return <SemData apoio={passo} />;
  let apoio: ReactNode = [passo, desde(parada.desde, hoje)].filter(Boolean).join(" · ");
  if (coluna === "boletim" && l.boletim_em) {
    const quem = l.com_quem === "faturamento" ? ", sob responsabilidade do faturamento " : ", ";
    apoio = <TextoComDica texto={`Boletim recebido em ${fmtDiaNoAno(l.boletim_em, hoje)}. Passo atual: ${passo}${quem}${desde(parada.desde, hoje)}.`} alinhar="inicio">{apoio}</TextoComDica>;
  }
  return <Parada parada={parada} apoio={apoio} />;
}

/** A acao da linha do Mes: a recebida nao tem; a protocolada espera o pagamento (dias corridos desde o protocolo); as
 *  outras, como na Fila. */
function AtoDoMes({ l, opera, competencia, hoje, ir, trocando }: { l: LinhaDoMes; opera: boolean; competencia: string; hoje: string; ir: Ir; trocando: boolean }) {
  if (l.etapa === "recebido" || l.etapa === "sem_valor") return null;
  if (l.etapa === "protocolado" && l.acao !== "atender_pedido") {      // #957: o pedido do orgao no Pagamento pede ato
    const n = l.protocolo?.em_aberto_dias;
    const texto = n === null || n === undefined ? "" : n <= 0 ? "em aberto desde hoje" : `em aberto há ${n} ${n === 1 ? "dia" : "dias"}`;
    return <div className="med-siga"><Espera>Aguardando pagamento</Espera>{texto && <span className="k-parada__apoio">{texto}</span>}</div>;
  }
  // a obra sem o passo "Envio da nota" espera o pagamento na etapa Nota; os dias uteis ja' estao na celula da vez
  if (l.com_quem === "orgao" && l.passo?.numero === 6) return <Espera>Aguardando pagamento</Espera>;
  if (l.com_quem === "orgao") return <SigaBloco siga={l.siga} hoje={hoje} ir={ir} quebra />;
  if (l.com_quem === "faturamento") {
    if (l.acao === "anexar_nota" && opera && l.medicao_id !== null) {
      return (
        <BotaoAto para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} secao="passo-4" ir={ir} cheio={false} desligado={trocando}
          rotulo={`Anexar PDF da nota: ${l.medicao} de ${l.obra}`}><IconeKit nome="clipe" />Anexar PDF da nota</BotaoAto>
      );
    }
    return <Espera relogio>Responsável: faturamento</Espera>;
  }
  if (l.com_quem !== "lotufo") return null;
  if (!l.acao) return <Espera>Responsável: Lotufo</Espera>;
  const inicio = l.medicao_id === null ? ondeIniciar(l.contrato_id, competencia, l.prevista) : null;
  const rotulo = inicio?.ato ?? ROTULO_DO_ATO[l.acao];
  if (!opera) return <Espera>Próximo: {rotulo}</Espera>;
  const nome = `${rotulo}: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`;
  return inicio
    ? <BotaoAto para={inicio.para} busca={inicio.busca} ir={ir} rotulo={nome} desligado={trocando}>{rotulo}</BotaoAto>
    : <BotaoAto para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id! }} secao={l.passo ? secaoDoAto(l.acao, l.passo.numero) : undefined} ir={ir} rotulo={nome} desligado={trocando}>{rotulo}</BotaoAto>;
}

function LinhaMes({ l, primeira, opera, competencia, hoje, ir, trocando }: {
  l: LinhaDoMes; primeira: boolean; opera: boolean; competencia: string; hoje: string; ir: Ir; trocando: boolean;
}) {
  const vez = l.etapa === "a_enviar" ? "em_analise" : l.etapa;
  const iv = COLUNAS_MES.indexOf(vez as ColunaMes);
  return (
    <tr className={`k-tabela__linha${primeira ? "" : " k-tabela__linha--sub"}`}>
      <th scope="row" className="k-tabela__principal">
        {primeira && <Link className="k-tabela__titulo" para={{ tela: "obra", id: l.contrato_id, aba: "medicoes" }} ir={ir}><TextoDaObra obra={l.obra} numero={l.obra_numero} /></Link>}
        <span className="k-tabela__sub">
          {l.medicao && l.medicao_id !== null
            ? <Link className="k-link k-link--fraco" para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} ir={ir}>{l.medicao}</Link>
            : l.nao_iniciada ? ultimaMedicao(l.ultima_competencia, l.prevista) : ""}
        </span>
        {l.etapa === "sem_valor" && <span className="k-tabela__sub">{ROTULO_DA_ETAPA.sem_valor}</span>}
      </th>
      {COLUNAS_MES.map((c, i) => {
        const e = l.etapas[c];
        const feito = e && (e.situacao === "feito" || e.situacao === "sem_registro" || (l.etapa === "recebido" && e.situacao === "atual"));
        let conteudo: ReactNode = null;
        if (l.etapa === "sem_valor") conteudo = e?.situacao === "feito" ? <Feito data={e.data} hoje={hoje} /> : null;
        else if (l.etapa === "recebido") conteudo = e ? <Feito data={e.data} hoje={hoje} /> : null;
        else if (i < iv) conteudo = feito ? <Feito data={e!.data} hoje={hoje} /> : <span className="k-so-leitor">etapa que a obra não tem</span>;
        else if (i === iv) conteudo = <CelulaDaVez l={l} coluna={c} hoje={hoje} />;
        return <td key={c} data-rotulo={ROTULO_DA_ETAPA[c]} className={i === iv && l.etapa !== "recebido" ? "med-vez" : undefined}>{conteudo}</td>;
      })}
      <td className="k-tabela__num" data-rotulo="Solicitado"><Valor centavos={l.pedido_centavos} /></td>
      <td className="k-tabela__num" data-rotulo="Aprovado"><Aprovado l={l} /></td>
      <td className="k-tabela__acao"><AtoDoMes l={l} opera={opera} competencia={competencia} hoje={hoje} ir={ir} trocando={trocando} /></td>
    </tr>
  );
}

export default function MedicoesMes({ usuario, busca, ir }: { usuario: Usuario; busca: Busca; ir: Ir }) {
  const pedida = [busca.competencia, busca.mes].find(c => COMPETENCIA.test(c ?? "")) ?? "";
  const [bloco, vigiar] = useRelendo();
  const { dados: lidos, erro, tentar, lendo } = useLeitura<Mes>(`/api/medicoes/mes${pedida ? `?competencia=${pedida}` : ""}`, vigiar);
  const baixador = useBaixar();
  const [csvPedido, setCsvPedido] = useState("");
  const opera = usuario.perfil !== "diretoria";
  const contratante = busca.contratante || null;
  const etapa = etapaDaBusca(busca.etapa);
  const texto = busca.busca ?? "";
  // a competencia do titulo: a pedida, ja' na troca; sem pedido no endereco, a em trabalho (nunca a da ultima leitura, que
  // na volta para a atual ainda e' a de outro mes)
  const [atual, setAtual] = useState(pedida);
  useEffect(() => { setAtual(pedida); }, [pedida]);
  const emTrabalho = lidos?.em_trabalho ?? compSoma(mesAtualLocal(), -1);
  const comp = atual || emTrabalho;
  // a leitura do mes pedido falhou e a que ficou e' de outro: nada dela vai para a tela (faixa, contratantes, contagem)
  const dados = erro && lidos?.competencia !== comp ? null : lidos;
  const trocando = !!dados && lendo && dados.competencia !== comp;
  const primeira = lidos?.primeira ?? "2025-01";
  const ir_ = (c: string) => trocarBusca({ competencia: c === emTrabalho ? null : c, mes: null, etapa: null });

  const todas = dados ? dados.grupos.flatMap(g => g.linhas) : [];
  const contratantes = dados ? dados.grupos.map(g => g.contratante).sort((a, b) => a.localeCompare(b, "pt-BR")) : [];
  const paraChip = todas.filter(l => casaBusca(l, texto) && (!etapa || l.etapa === etapa));
  const doContratante = contratante ? todas.filter(l => l.contratante === contratante) : todas;
  const faixa = dados ? (contratante ? dados.faixas.por_contratante[contratante] : dados.faixas.todos) : null;

  const periodo = (
    <div className="k-periodo k-periodo--titulo" role="group" aria-label="Competência">
      <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-periodo__passo"
        aria-label={`Competência anterior: ${compLonga(compSoma(comp, -1))}`} disabled={comp <= primeira} onClick={() => ir_(compSoma(comp, -1))}>
        <IconeKit nome="esquerda" />
      </button>
      <h2 className="k-periodo__valor" aria-live="polite">{compTitulo(comp)}</h2>
      <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-periodo__passo"
        aria-label="Próxima competência" disabled={comp >= emTrabalho} onClick={() => ir_(compSoma(comp, 1))}>
        <IconeKit nome="direita" />
      </button>
    </div>
  );
  const rmLido = dados?.rm_lido_em ? `Baixas lidas do RM em ${fmtDataHora(dados.rm_lido_em)}` : "";

  let faixaHtml: ReactNode = null;
  if (!dados && !erro) {
    faixaHtml = (
      <div className="k-faixa-etapas med-etapas" data-estado="carregando" aria-busy="true">
        <div className="k-faixa-etapas__grade">
          {ETAPAS_MES.filter(e => e !== "sem_valor").map(e => (
            <div key={e} className="k-faixa-etapas__etapa">
              <span className="k-faixa-etapas__nome"><span className={`k-faixa-etapas__marca k-faixa-etapas__marca--${MARCA[e]}`} />{ROTULO_DA_ETAPA[e]}</span>
              <span className="k-faixa-etapas__valor">&nbsp;</span><span className="k-faixa-etapas__quantidade">&nbsp;</span>
            </div>
          ))}
          <div className="k-faixa-etapas__total"><span className="k-faixa-etapas__nome">Total da competência</span><span className="k-faixa-etapas__valor">&nbsp;</span><span className="k-faixa-etapas__quantidade">&nbsp;</span></div>
        </div>
      </div>
    );
  } else if (faixa) {
    faixaHtml = (
      <div className="k-faixa-etapas med-etapas" role="group" aria-label="Etapas da competência; escolha uma para filtrar a tabela"
        data-estado={trocando ? "relendo" : undefined} aria-busy={trocando || undefined}>
        <div className="k-faixa-etapas__grade">
          {faixa.etapas.map(x => (
            <EtapaDaFaixa key={x.etapa} x={x} ligado={etapa === x.etapa} trocando={trocando}
              dica={`${ROTULO_DA_ETAPA[x.etapa]}: ${JUNTA[x.etapa]}${x.etapa === "recebido" && rmLido ? ` ${rmLido}.` : ""}`} />
          ))}
          <div className="k-faixa-etapas__total">
            <span className="k-faixa-etapas__nome"><TextoComDica texto={DICA_TOTAL} posicao="baixo" alinhar="fim">Total da competência</TextoComDica></span>
            <span className="k-faixa-etapas__valor">{faixa.obras_enviaram ? brl(faixa.total_centavos) : "—"}</span>
            <span className="k-faixa-etapas__quantidade">{faixa.obras_enviaram} de {faixa.obras} obras já enviaram</span>
          </div>
        </div>
      </div>
    );
  }

  const cartaoComp = (
    <section className="k-cartao k-cartao--sem-recuo med-comp" aria-label="Competência" ref={bloco}>
      <header className="k-cartao__cabeca">
        <div className="k-cartao__titulos">
          <div className="k-cartao__titulo-linha med-comp__linha">
            {periodo}
            {trocando && <span role="status" aria-label={`Carregando ${compLonga(comp)}`}><IconeKit nome="repetir" className="k-girador k-girador--marca" /></span>}
            {comp === emTrabalho
              ? <span className="k-selo k-selo--info k-selo--pequeno">Competência atual</span>
              : <button type="button" className="k-link" onClick={ev => {
                focarQuandoSair(ev.currentTarget, ev.currentTarget.parentElement?.querySelector("h2"));       // fica no titulo da competencia
                ir_(emTrabalho);
              }}>Voltar para a competência atual</button>}
            <span className="k-apoio">valor integral, como no boletim</span>
          </div>
        </div>
        <div className="k-cartao__acoes">
          <Link className="k-link k-link--icone" para={{ tela: "financeiro", aba: "fechamento" }} ir={ir}>Mês a mês no Financeiro<IconeKit nome="flecha-direita" className="k-icone--16" /></Link>
        </div>
        <div className="k-cartao__linha">
          <ChipsContratante contratantes={contratantes} contagem={contagemPorContratante(paraChip)} atual={contratante}
            aoEscolher={c => trocarBusca({ contratante: c })} desligado={trocando} semContagem={!dados} />
        </div>
      </header>
      {faixaHtml}
    </section>
  );

  // tabela
  const csv = new URLSearchParams({ competencia: comp });
  if (contratante) csv.set("contratante", contratante);
  if (etapa) csv.set("etapa", etapa);
  if (texto) csv.set("busca", texto);
  const urlCsv = `/api/medicoes/mes.csv?${csv.toString()}`;
  const exportar: ControleDeBaixar = { ...baixador, baixar: (pedir, op) => { setCsvPedido(urlCsv); return baixador.baixar(pedir, op); } };
  const titulo = etapa
    ? (
      <span className="k-chip k-chip--ficha">
        <span className="k-chip__rotulo">Etapa: </span><span className="k-chip__valor">{ROTULO_DA_ETAPA[etapa]}</span>
        <button type="button" className="k-chip__tirar" aria-label="Remover o filtro de etapa" onClick={() => trocarBusca({ etapa: null })}>
          <IconeKit nome="x" className="k-icone--16" />
        </button>
      </span>
    ) : (
      <>
        <h2 className="k-titulo-cartao">Obras da competência</h2>
        {dados && todas.length > 0 && (() => {
          const n = new Set(doContratante.map(l => l.contrato_id)).size;
          return <TextoComDica texto={DICA_LINHAS} posicao="baixo" alinhar="inicio" className="k-apoio k-apoio--pequeno med-gatilho-texto">
            {n} {n === 1 ? "obra ativa" : "obras ativas"} · {doContratante.length} {doContratante.length === 1 ? "linha" : "linhas"}
          </TextoComDica>;
        })()}
      </>
    );
  const cabT = (
    <header className="k-cartao__cabeca">
      <div className="k-cartao__titulos"><div className="k-cartao__titulo-linha">{titulo}</div></div>
      <div className="k-cartao__acoes k-cartao__acoes--esticar med-controles">
        <Procura valor={texto} aoMudar={v => trocarBusca({ busca: v })} />
        <ExportarCsv href={dados && !trocando ? urlCsv : null} nome={`medicoes-${comp}.csv`} controle={exportar} />
      </div>
    </header>
  );
  const cabeca = (
    <thead className="k-tabela__cabeca">
      <tr>
        <th scope="col">Obra</th>
        {COLUNAS_MES.map(c => (
          <th key={c} scope="col">
            <TextoComDica texto={`${ROTULO_DA_ETAPA[c]}: ${EVENTO[c]}. ${JUNTA[c]}`} posicao="baixo" className="med-gatilho-texto med-etapa-cab">
              <span className={`k-faixa-etapas__marca k-faixa-etapas__marca--${MARCA[c]}`} />{ROTULO_DA_ETAPA[c]}
            </TextoComDica>
          </th>
        ))}
        <th scope="col" className="k-tabela__num">Solicitado</th>
        <th scope="col" className="k-tabela__num">Aprovado</th>
        <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Responsável / ação</span></th>
      </tr>
    </thead>
  );

  let corpo: ReactNode;
  if (!dados && erro) {
    corpo = (
      <div className="k-cartao__corpo med-miolo">
        <Falha titulo={`Não foi possível ler ${compLonga(comp)}.`} aoTentar={tentar} tentando={lendo}>
          {erro} Nenhum número de outro mês é mostrado no lugar.
        </Falha>
      </div>
    );
  } else if (!dados) {
    corpo = (
      <>
        <AnuncioCarga rotulo="Carregando as medições" />
        <div className="k-cartao__rolagem">
          <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa med-mes" aria-busy="true">
            {cabeca}
            <tbody>
              {Array.from({ length: 5 }, (_, i) => (
                <tr key={i} className="k-tabela__linha">
                  <th scope="row" className="k-tabela__principal"><Esqueleto /><Esqueleto forma="rotulo" /></th>
                  {COLUNAS_MES.map(c => <td key={c}><Esqueleto forma="medio" /></td>)}
                  <td><Esqueleto /></td><td><Esqueleto /></td><td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  } else if (todas.length === 0) {
    corpo = (
      <div className="k-cartao__corpo">
        <Vazio acoes={comp !== emTrabalho && <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => ir_(emTrabalho)}>Voltar para a competência atual</button>}>
          Nenhuma obra ativa em {compLonga(dados.competencia)}.
        </Vazio>
      </div>
    );
  } else {
    const subtotal = !etapa && !texto;
    const grupos = dados.grupos
      .filter(g => !contratante || g.contratante === contratante)
      .map(g => ({ ...g, vistas: g.linhas.filter(l => casaBusca(l, texto) && (!etapa || l.etapa === etapa)) }))
      .filter(g => g.vistas.length > 0);
    const limpar = () => trocarBusca({ contratante: null, busca: null, etapa: null });
    let vazio: ReactNode = null;
    if (grupos.length === 0) {
      if (etapa && !texto) {
        vazio = (
          <Vazio tipo="filtro" acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => trocarBusca({ etapa: null })}>Ver todas as etapas</button>}>
            Nenhuma obra em {ROTULO_DA_ETAPA[etapa]} em {compLonga(dados.competencia)}{contratante ? ` (${contratante})` : ""}.
          </Vazio>
        );
      } else {
        const partes = [contratante, compCurta(dados.competencia), etapa && ROTULO_DA_ETAPA[etapa], texto && `“${texto}”`].filter(Boolean);
        vazio = <Vazio tipo="filtro" aoLimparFiltros={limpar}>Nenhuma medição com esses filtros: {partes.join(" · ")}.</Vazio>;
      }
    }
    const nota = (n: number) => `, sobre ${n === 1 ? "a única medição" : "as medições"} com boletim. As sem boletim entram só no Solicitado.`;
    corpo = (
      <>
        <div className="k-cartao__rolagem">
          <table aria-label="Obras da competência" className="k-tabela k-tabela--compacta k-tabela--coluna-presa med-mes" data-estado={trocando ? "relendo" : undefined} aria-busy={trocando || undefined}>
            {cabeca}
            {grupos.map(g => {
              const nVis = new Set(g.vistas.map(l => l.contrato_id)).size;
              const conta = subtotal ? `${g.obras} ${g.obras === 1 ? "obra" : "obras"}` : `${nVis} de ${g.obras} ${g.obras === 1 ? "obra" : "obras"}`;
              const vistas = new Set<number>();
              return (
                <tbody key={g.contratante}>
                  <tr className="k-tabela__grupo">
                    <th scope="rowgroup" colSpan={6}>
                      <span className="med-grupo-obra">
                        <span className="k-tabela__grupo-nome">{g.contratante} · {conta}</span>
                        {subtotal && <span className="k-tabela__grupo-nota">Subtotal</span>}
                      </span>
                    </th>
                    {subtotal ? (
                      <>
                        <td className="k-tabela__num k-tabela__forte"><Valor centavos={g.pedido_centavos} /></td>
                        <td className="k-tabela__num k-tabela__forte">
                          <Aprovado l={{ aprovado_centavos: g.aprovado_com_pedido_centavos, abaixo_do_pedido_centavos: g.abaixo_do_pedido_centavos,
                            pedido_do_aprovado_centavos: g.pedido_do_aprovado_centavos }} nota={nota(g.linhas.filter(l => l.aprovado_centavos !== null).length)} />
                        </td>
                      </>
                    ) : <><td /><td /></>}
                    <td />
                  </tr>
                  {g.vistas.map(l => {
                    const primeira = !vistas.has(l.contrato_id);
                    vistas.add(l.contrato_id);
                    return <LinhaMes key={l.medicao_id ?? `obra-${l.contrato_id}`} l={l} primeira={primeira} opera={opera}
                      competencia={dados.competencia} hoje={dados.hoje} ir={ir} trocando={trocando} />;
                  })}
                </tbody>
              );
            })}
            {vazio && <tbody><tr className="k-tabela__vazia"><td colSpan={COLUNAS}>{vazio}</td></tr></tbody>}
          </table>
        </div>
        {(() => {
          const fora = dados.encerramento.filter(o => !contratante || o.contratante === contratante);
          if (!fora.length) return null;
          return (
            <footer className="k-cartao__pe med-nota">
              <IconeKit nome="alerta" className="k-icone--16" />
              <p className="k-apoio k-apoio--pequeno">
                <strong>{fora.length} {fora.length === 1 ? "obra com contrato em encerramento não entra" : "obras com contrato em encerramento não entram"} em {compLonga(dados.competencia)}</strong>
                : {fora.map(o => o.obra).join(", ")}. Não têm medição nesta competência e não contam em A enviar; a medição ainda em andamento está na Fila.
              </p>
            </footer>
          );
        })()}
      </>
    );
  }
  return (
    <>
      {cartaoComp}
      {/* a falha e' do recorte pedido: trocado o mes ou o filtro, sai da tela, e a que ainda chegar vai na mensagem, com o
          nome do arquivo */}
      {csvPedido === urlCsv && <FalhaAoBaixar controle={baixador} />}
      <section className="k-cartao k-cartao--sem-recuo" aria-busy={trocando || !dados} aria-label="Tabela da competência" ref={bloco}>
        {cabT}
        {corpo}
      </section>
    </>
  );
}

/** Exportar CSV: desligado sem a competencia na tela (`href` nulo) e enquanto a resposta de antes e' conferida (memoria.ts): o
 *  arquivo sai do servidor, e a tela ainda mostraria outro valor. */
function ExportarCsv({ href, nome, controle }: { href: string | null; nome: string; controle: ControleDeBaixar }) {
  const conferindo = useConferindo();
  return href && !conferindo
    ? <Baixar cara="botao" controle={controle} href={href} nome={nome}>Exportar CSV</Baixar>
    : <button type="button" className="k-botao k-botao--contorno" disabled><IconeKit nome="baixar" />Exportar CSV</button>;
}

/** Uma etapa da faixa, o botao que liga o filtro ?etapa= (desligado quando nao ha' linha), com a dica do que ela junta. */
function EtapaDaFaixa({ x, ligado, trocando, dica }: { x: Mes["faixas"]["todos"]["etapas"][number]; ligado: boolean; trocando: boolean; dica: string }) {
  const n = x.linhas;
  return (
    <Dica texto={dica} className="med-faixa__dica">
      <button type="button" className="k-faixa-etapas__etapa" aria-pressed={ligado} disabled={!n} tabIndex={trocando ? -1 : undefined}
        onClick={() => trocarBusca({ etapa: ligado ? null : ETAPA_NA_BUSCA[x.etapa] })}>
        <span className="k-faixa-etapas__nome"><span className={`k-faixa-etapas__marca k-faixa-etapas__marca--${MARCA[x.etapa]}`} />{ROTULO_DA_ETAPA[x.etapa]}</span>
        {!n ? <><span className="k-faixa-etapas__valor">—</span><span className="k-faixa-etapas__quantidade">nenhuma</span></>
          : x.etapa === "a_enviar"
            ? <><span className="k-faixa-etapas__valor">{x.obras} {x.obras === 1 ? "obra" : "obras"}</span><span className="k-faixa-etapas__quantidade">sem planilha enviada</span></>
            : <><span className="k-faixa-etapas__valor">{brl(x.valor_centavos ?? 0)}</span><span className="k-faixa-etapas__quantidade">{n} {n === 1 ? "medição" : "medições"}</span></>}
      </button>
    </Dica>
  );
}

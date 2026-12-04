import { contar } from "./formato";
import { IconeSeta } from "./icones";
import { Link } from "./Link";
import { ir } from "./rota";
import { naoLidoDe, nomeDoProcesso, ROTULO_ENCERRADO, situacaoDaLinha, tempoNoSetor, textoSemMovimentacao, tituloDoEvento, volumeDe,
  dataHoraCurta, type Categoria, type LimitesSiga, type ProcessoSiga, type Robo } from "./siga";
import Selo from "./Selo";
import { fmtData } from "./tempo";
import "./siga.css";
import NomeObra from "./NomeObra";

// O painel de uma categoria na identidade de antes (#805, #840), que a aba "Processos no SIGA" do contratante ainda usa
// (ContratanteAbas). A tela SIGA foi refeita no kit (04/12/2026, SigaPagina); este pedaco fica ate' a aba ser refeita.
// Clicar na linha abre a pagina do processo.

const traco = <span className="sg__traco">—</span>;

// Os dias sem movimentacao sao a situacao da linha (#840): o selo da situacao que o SERVIDOR leu (a regua do tempo
// parado). O tempo no setor fica em texto comum, sem selo, sem cor e sem icone.
// #841: o processo sobrestado (suspenso pelo orgao) diz "Sobrestado" no lugar dos dias, em tinta, sem selo de atraso.
function SemMovimentacao({ p }: { p: ProcessoSiga }) {
  const texto = textoSemMovimentacao(p);
  if (p.situacao_tempo === "sobrestado") return <span className="sg__sobrestado">{texto}</span>;
  const situacao = situacaoDaLinha(p);
  if (!situacao) return <span className="sg__traco">{texto}</span>;
  return <Selo situacao={situacao} className="sg__dias">{texto}</Selo>;
}

// As nove colunas (#840), as mesmas em todo painel: o olho desce pela mesma coluna de uma categoria para a outra.
const COLUNAS = (
  <colgroup>
    <col className="sg__c-proc" /><col className="sg__c-contr" /><col className="sg__c-onde" /><col className="sg__c-quem" />
    <col className="sg__c-setor" /><col className="sg__c-parado" /><col className="sg__c-ultima" /><col className="sg__c-tipo" />
    <col className="sg__c-seta" />
  </colgroup>
);

function Linha({ p, agora, robo, podeEditar = false }: { p: ProcessoSiga; agora: Date; robo: Robo; podeEditar?: boolean }) {
  const volume = volumeDe(p.situacao);
  const ultima = p.ultima;
  const lendo = robo.rodada?.processos.includes(p.id) ?? false;
  // encerrado (#657): sem "nao lido" e sem cor de atraso; no lugar de "Com quem", "No setor ha'" e "Dias sem
  // movimentação", a situacao
  const naoLido = p.encerrado ? null : naoLidoDe(robo, p.id);
  const abrir = () => ir({ tela: "siga-processo", id: p.id });
  const situacao = situacaoDaLinha(p);
  return (
    <tr className={`sg__linha${situacao ? ` sg__linha--${situacao}` : ""}`} tabIndex={0} aria-label={nomeDoProcesso(p)}
      // o link da obra ou da medicao (e o botao "Reabrir", #841) dentro da linha agem sozinhos, sem abrir o historico
      onClick={ev => { if (!(ev.target as HTMLElement).closest("a, button, .aviso--falha")) abrir(); }}
      onKeyDown={ev => { if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); abrir(); } }}>
      {/* sem obra nao ha' contratante: o nome que o robo mandou, que e' comprido, ocupa as duas colunas */}
      <td className="sg__proc" colSpan={p.contratante ? undefined : 2}>
        <span className="sg__nome">
          {p.obra && p.contrato_id !== null ? (
            <>
              <Link className="sg__link" para={{ tela: "obra", id: p.contrato_id, aba: "ficha" }}><NomeObra obra={p.obra} numero={p.obra_numero} /></Link>
              {" · "}
              {p.medicao_id !== null
                ? <Link className="sg__link" para={{ tela: "medicao", obra: p.contrato_id, id: p.medicao_id }} secao="passo-5">{p.o_que_e}</Link>
                : p.o_que_e}
            </>
          ) : nomeDoProcesso(p)}
        </span>
        {p.protocolado_em && <span className="sg__fraco">protocolado em <span className="num">{fmtData(p.protocolado_em)}</span></span>}
        {lendo && <span className="sg__fraco sg__lendo">lendo...</span>}
        {naoLido !== null && (
          <span className="sg__etiqueta"><Selo situacao="breve">Não lido</Selo>{naoLido && <span className="sg__fraco">{naoLido}</span>}</span>
        )}
        {p.categoria_a_conferir && <span className="sg__fraco sg__conferir">categoria a conferir</span>}
        {/* #841: processo de Medicoes sem medicao, com a medicao que o nome indica: quem edita liga no historico */}
        {podeEditar && !p.encerrado && p.medicao_proposta && <span className="sg__fraco sg__conferir">medição a ligar</span>}
      </td>
      {p.contratante && (
        <td data-rotulo="Contratante">{p.contratante}{p.orgao_sub && <span className="sg__fraco">{p.orgao_sub}</span>}</td>
      )}
      <td data-rotulo="Setor">
        <span className="sg__nome">{p.setor || "—"}</span>
        {p.caixa_entrada && <span className="sg__fraco">caixa de entrada</span>}
        {volume && <span className="sg__fraco">{volume}</span>}
      </td>
      {p.encerrado ? (
        <td colSpan={3} data-rotulo="Situação">
          <span className="sg__nome">{ROTULO_ENCERRADO[p.encerrado]}</span>
          {/* #841: o encerrado a' mao diz o motivo e quem encerrou; quem edita reabre aqui */}
          {p.encerramento && <span className="sg__fraco">{p.encerramento.motivo} · {p.encerramento.por}, <span className="num">{fmtData(p.encerramento.em)}</span></span>}
        </td>
      ) : (
        <>
          <td data-rotulo="Com quem">{p.com_quem || traco}</td>
          <td data-rotulo="No setor há">{p.desde === null ? traco : tempoNoSetor(p, agora)}</td>
          <td data-rotulo="Dias sem movimentação"><SemMovimentacao p={p} /></td>
        </>
      )}
      <td data-rotulo="Última movimentação">{ultima ? <span className="num">{dataHoraCurta(ultima.data, agora)}</span> : traco}</td>
      <td data-rotulo="Tipo de movimentação">{ultima ? tituloDoEvento(ultima.evento) || traco : traco}</td>
      <td className="sg__seta" aria-hidden="true"><IconeSeta className="icone" /></td>
    </tr>
  );
}

/** O painel de uma categoria (#805): o cabecalho de grupo forte, com quantos processos ela tem e quantos estao sem
 *  movimentacao alem do limite critico (#840), e as linhas do mais parado ao menos (a ordem do servidor, #861). */
export function PainelDaCategoria({ secao, limites, agora, robo, podeEditar = false }: {
  secao: { categoria: Categoria; rotulo: string; processos: ProcessoSiga[] }; limites: LimitesSiga; agora: Date; robo: Robo;
  podeEditar?: boolean;
}) {
  const id = `sg-grupo-${secao.categoria}`;
  const parados = secao.processos.filter(p => p.situacao_tempo === "critico").length;
  return (
    <section className="sg-grupo" aria-labelledby={id}>
      <div className="sg-grupo__cabeca">
        <h2 id={id} className="sg-grupo__nome">{secao.rotulo}</h2>
        <span className="sg-grupo__n">
          <span className="num">{contar(secao.processos.length, "processo", "processos")}</span>
          {parados > 0 && (
            <Selo situacao="critico">
              {/* a faixa e' estreita: "10+ dias úteis" para quem ve, por extenso para quem ouve */}
              <span aria-hidden="true">{parados.toLocaleString("pt-BR")} sem movimentação há {limites.dias_critico}+ dias úteis</span>
              <span className="sr-only">{parados.toLocaleString("pt-BR")} sem movimentação há {limites.dias_critico} dias úteis ou mais</span>
            </Selo>
          )}
        </span>
      </div>
      <table className="sg__tabela" role="grid" aria-labelledby={id}>
        <caption className="sr-only">Do processo mais parado ao menos. Escolha um para abrir o processo.</caption>
        {COLUNAS}
        <thead>
          <tr>
            <th scope="col">Processo</th><th scope="col">Contratante</th><th scope="col">Setor</th><th scope="col">Com quem</th>
            <th scope="col">No setor há</th><th scope="col">Dias sem movimentação</th><th scope="col">Última movimentação</th>
            <th scope="col">Tipo de movimentação</th><th scope="col"><span className="sr-only">Abrir</span></th>
          </tr>
        </thead>
        <tbody>
          {secao.processos.map(p => <Linha key={p.id} p={p} agora={agora} robo={robo} podeEditar={podeEditar} />)}
        </tbody>
      </table>
    </section>
  );
}

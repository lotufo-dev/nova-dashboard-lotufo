import BarraDePassos from "./BarraDePassos";
import Contador from "./Contador";
import Diferenca from "./Diferenca";
import { brl, contar } from "./formato";
import { contratanteDe, ROTULO_COM_QUEM, ROTULO_DA_ACAO, type ComparadosDaLinha, type Comparados,
         type FilaMedicoes, type GrupoFila, type Limites, type LinhaFila, type SemMedicao } from "./filaMedicoes";
import { Link } from "./Link";
import MarcaEtapa from "./MarcaEtapa";
import { diaMes } from "./Passos";
import { Glifo } from "./Selo";
import TempoParado from "./TempoParado";
import { fmtMesExtenso } from "./tempo";
import NomeObra from "./NomeObra";

// As pecas da fila de trabalho de Medicoes (#805, etapa 3a): um painel por quem tem de agir (a Lotufo, o faturamento, o
// orgao), cada um da medicao mais parada para a menos, com a barra de passos, o tempo parado, o pedido, o aprovado com a
// diferenca e o botao do proximo passo, que so' LEVA a' pagina da medicao; as concluidas no mes e as obras sem medicao.
// Quem as usa hoje e' a aba Medicoes da pagina do contratante (ContratanteAbas.tsx) e o quadro do mes (as obras sem
// medicao); a tela Medicoes passou a ser a lista na identidade TA (MedicoesLista.tsx, issue #923).

const traco = <span className="medicoes__traco">—</span>;

/** O aprovado com a diferenca contra o pedido embaixo. `acima` so' na linha da medicao (ou da obra); onde soma, nao. */
export function Aprovado({ v, limite, comAcima = false }: { v: Comparados | ComparadosDaLinha; limite: number; comAcima?: boolean }) {
  if (v.aprovado_centavos === null) return traco;
  return (
    <span className="fila__cel">
      <span>{brl(v.aprovado_centavos)}</span>
      <Diferenca abaixo={v.abaixo_do_pedido_centavos} acima={comAcima && "acima_do_pedido_centavos" in v ? v.acima_do_pedido_centavos : undefined}
        base={v.pedido_do_aprovado_centavos} nomeBase="pedido" limitePorMil={limite} />
    </span>
  );
}

function LinhaDaFila({ l, limite, opera }: { l: LinhaFila; limite: number; opera: boolean }) {
  const medicao = { tela: "medicao" as const, obra: l.contrato_id, id: l.medicao_id };
  const quem = contratanteDe(l);
  return (
    <tr>
      <th scope="row" className="fila__obra">
        <Link className="medicoes__obra" para={{ tela: "obra", id: l.contrato_id, aba: "medicoes" }}><NomeObra obra={l.obra} numero={l.obra_numero} /></Link>
        <span className="fila__medicao">
          <Link para={medicao}>{l.titulo}</Link>
          {quem && <> · {quem}</>}
        </span>
      </th>
      <td data-rotulo="Passo"><BarraDePassos passos={l.passos} /></td>
      <td data-rotulo="Parada há"><TempoParado parada={l.parada} /></td>
      <td className="col-num dinheiro" data-rotulo="Pedido">{l.pedido_centavos === null ? traco : brl(l.pedido_centavos)}</td>
      <td className="col-num dinheiro" data-rotulo="Aprovado"><Aprovado v={l} limite={limite} comAcima /></td>
      <td className="quadro__acao">
        {/* o botao so' leva a' pagina da medicao, no passo da vez; quem so' consulta ve "Abrir" em todas */}
        <Link className={`btn btn--pequeno${opera && l.acao ? " btn--primario" : ""}`} para={medicao} secao={`passo-${l.passo.numero}`}
          aria-label={`${opera && l.acao ? ROTULO_DA_ACAO[l.acao] : "Abrir"}: ${l.titulo} de ${l.obra}`}>
          {opera && l.acao ? ROTULO_DA_ACAO[l.acao] : "Abrir"}
        </Link>
      </td>
    </tr>
  );
}

/** Um painel por quem tem de agir, com o cabecalho de grupo forte e as linhas na ordem do servidor. */
export function GruposDaFila({ grupos, limites, opera }: { grupos: GrupoFila[]; limites: Limites; opera: boolean }) {
  return (
    <>
      {grupos.map(g => {
        const id = `fila-${g.com_quem}`;
        return (
          <section key={g.com_quem} className="fila-grupo" aria-labelledby={id}>
            <div className="fila-grupo__cabeca">
              <h2 id={id} className="fila-grupo__nome">{ROTULO_COM_QUEM[g.com_quem]}</h2>
              <span className="fila-grupo__n num">{contar(g.linhas.length, "medição", "medições")}</span>
            </div>
            <div className="tabela-wrap">
              <table className="tabela fila__tabela" aria-labelledby={id}>
                <colgroup>
                  <col /><col className="fila__c-passo" /><col className="fila__c-parada" /><col className="fila__c-valor" />
                  <col className="fila__c-aprovado" /><col className="fila__c-acao" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Obra</th><th scope="col">Passo</th><th scope="col">Parada há</th>
                    <th scope="col" className="col-num">Pedido</th>
                    <th scope="col" className="col-num"><MarcaEtapa etapa="boletim">Aprovado</MarcaEtapa></th>
                    <th scope="col"><span className="sr-only">Próximo passo</span></th>
                  </tr>
                </thead>
                <tbody>
                  {g.linhas.map(l => <LinhaDaFila key={l.medicao_id} l={l} limite={limites.diferenca_critica_por_mil} opera={opera} />)}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

/** As obras ativas sem medicao na competencia, com o "Iniciar" para quem pode iniciar. */
export function SemMedicaoNoMes({ obras, mes, podeIniciar, aoIniciar }: {
  obras: SemMedicao[]; mes: string; podeIniciar: boolean; aoIniciar: (contratoId: number) => void;
}) {
  return (
    <section className="cartao medicoes__painel fila-bloco" aria-labelledby="sem-medicao-titulo">
      <div className="medicoes__painel-cab">
        <h2 id="sem-medicao-titulo">Sem medição em {fmtMesExtenso(mes)}</h2>
        {obras.length > 0 && <Contador rotulo={contar(obras.length, "obra", "obras")}>{obras.length.toLocaleString("pt-BR")}</Contador>}
      </div>
      {obras.length === 0 ? <p className="medicoes__vazio">—</p> : (
        <ul className="fila-lista">
          {obras.map(o => (
            <li key={o.contrato_id} className="fila-lista__item">
              <Link className="medicoes__obra" para={{ tela: "obra", id: o.contrato_id, aba: "medicoes" }}><NomeObra obra={o.obra} numero={o.obra_numero} /></Link>
              {podeIniciar && <button type="button" className="btn btn--pequeno" aria-label={`Iniciar a medição de ${o.obra}`} onClick={() => aoIniciar(o.contrato_id)}>Iniciar</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Concluidas({ d }: { d: Pick<FilaMedicoes, "concluidas"> }) {
  return (
    <section className="cartao medicoes__painel fila-bloco" aria-labelledby="concluidas-titulo">
      <div className="medicoes__painel-cab">
        <h2 id="concluidas-titulo">Concluídas no mês</h2>
        {d.concluidas.length > 0 && <Contador rotulo={contar(d.concluidas.length, "medição", "medições")}>{d.concluidas.length.toLocaleString("pt-BR")}</Contador>}
      </div>
      {d.concluidas.length === 0 ? <p className="medicoes__vazio">—</p> : (
        <ul className="fila-lista">
          {d.concluidas.map(c => {
            const dia = diaMes(c.recebida_em);
            return (
              <li key={c.medicao_id} className="fila-lista__item">
                <span className="fila-lista__feita">
                  <Glifo situacao="feito" />
                  <Link className="medicoes__obra" para={{ tela: "medicao", obra: c.contrato_id, id: c.medicao_id }}><NomeObra obra={c.obra} numero={c.obra_numero} /> · {c.titulo}</Link>
                </span>
                <span className="fila-lista__apoio">{dia ? <>recebida em <span className="num">{dia}</span></> : "recebida"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

import { brl } from "./formato";
import type { Usuario } from "./Login";
import { Bloco, Nota, Traco } from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { datasDaRevisao } from "./parada";
import { Aviso, CartaoNumero, Selo } from "./pecasKit";
import type { Rota } from "./rota";
import { fmtDataPura, hojeLocal } from "./tempo";

// Pagamento, o passo 6 da pagina da medicao no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js, pPagamento):
// so' leitura. Em cima, tres numeros: o que esta' em aberto (o mesmo valor do Financeiro, docs/adr/0023, e embaixo dele o que
// entra na conta, ja' sem os impostos; na obra em consorcio, a participacao da Lotufo, com o valor integral), quando a nota foi enviada e ha' quantos dias ela esta' em aberto (dias corridos desde o envio, sem
// prazo do orgao e sem sinal de atraso). Embaixo, as notas e os titulos do RM (so' as da Lotufo: a da consorciada e'
// recebida por ela) e o quanto ja' foi recebido. A baixa e' do RM; o recebimento a mao e' de "Mais ações" (administracao).
// #743: na obra sem o passo "Envio da nota", a nota emitida ja' esta' aqui, sem protocolo.

type ProtocoloLido = {
  numero_orgao: string | null; situacao: string; medicoes: { id: number }[];
  enviado_em?: string | null; enviado_por?: string | null;
};

/** Dias corridos entre duas datas "AAAA-MM-DD" (sem fuso: recorte de string, como fmtDataPura). */
export function diasEntre(de: string, ate: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(de);
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(ate);
  if (!a || !b) return null;
  const ms = Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3]);
  return Math.max(0, Math.round(ms / 86400000));
}

type NotaDaMedicao = NonNullable<Medicao["notas"]>[number];

/** A nota e' da coligada da Lotufo; a de outra coligada (a fatura do consorcio, ou a NFS-e de outra consorciada) fica
 *  fora da tabela do RM da Lotufo (gate Sol, rodada 4: a tela nao adivinha qual documento e'). */
export const daLotufo = (n: NotaDaMedicao) => n.da_lotufo !== false;

/** O que falta receber de uma nota, contra os TITULOS do RM (liquidos, sem as retencoes), nunca contra o bruto;
 *  null quando a nota ainda nao tem titulo (devido zero: nao ha' o que comparar). */
export function faltaDaNota(n: NotaDaMedicao): number | null {
  const devido = n.devido_centavos ?? 0;
  if (devido <= 0) return null;
  return n.falta_centavos ?? Math.max(0, devido - n.recebido_centavos);
}

/** O resumo do pagamento (#514): o servidor calcula, num lugar so', a cota da Lotufo da medicao e da irma valida do
 *  par (`pagamento_cota`, sincronizacao_rm.pagamento_cota); a tela so' exibe, sem somar nem escolher notas. Valores
 *  null ("—") quando o servidor diz que ainda nao fecham (sem espelho, nota faltando, nota sem titulo). */
export function aReceber(grupo: Medicao[]):
    { falta: number | null; recebido: number | null; total: number | null; parcial: boolean; completo: boolean } {
  const b = grupo[0]?.pagamento_cota ?? null;
  if (!b || !b.completo) return { falta: null, recebido: null, total: null, parcial: !!b?.parcial, completo: false };
  return { falta: b.falta_centavos, recebido: b.recebido_centavos, total: b.total_centavos, parcial: b.parcial, completo: true };
}

const dia = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const dias = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia" : "dias"}`;
/** o valor na coluna que ja' diz "(R$)": sem o simbolo */
const valor = (c: number) => (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numeroDa = (n: { numero: string }) => String(Number(n.numero) || n.numero);
const natureza = (m: Medicao) => (m.tipo === "reajuste" ? "reajuste" : "medição");

type Externo = Medicao & { envio_origem?: string | null; envio_externo_em?: string | null; envio_externo_obs?: string | null };

export default function PassoPagamento({ grupo, medicaoId, protocolos, percentualBp, total }: {
  grupo: Medicao[];
  /** a medicao da pagina: no par enviado em datas diferentes, o envio e a espera sao os da nota DELA (#1080) */
  medicaoId?: number;
  /** o orgao junta medicao e reajuste (o processo, que saiu deste passo, era um so') */
  junta?: boolean;
  usuario?: Usuario;
  /** os protocolos da obra: quem enviou pelo sistema */
  protocolos: ProtocoloLido[];
  aqui?: Rota;
  /** a cota da Lotufo no contrato, em pontos-base (10000 = obra so' da Lotufo; null = cabecalho ainda nao lido) */
  percentualBp: number | null;
  /** o valor cheio da pagina (o mesmo do cabecalho) */
  total: number | null;
  /** sem uso desde a pagina no kit: o recebimento a mao e' de "Mais ações" */
  aoReceber?: (m: Medicao) => void;
  soLeitura?: boolean;
}) {
  const receber = aReceber(grupo);
  const consorcio = percentualBp !== null && percentualBp !== 10000;
  const recebida = grupo.length > 0 && grupo.every(x => x.estado === "recebida");
  // o par so' esta' recebido quando a ultima metade entra: a data e' a maior (gate Sol, rodada 5)
  const recebidaEm = grupo.map(x => x.recebida_em).filter((d): d is string => !!d).sort().at(-1) ?? null;
  // #914: a espera conta do PRIMEIRO protocolo da nota, como em todas as telas; a reapresentada diz a revisao embaixo
  // #1080: no par, a metade da pagina com a nota ja' enviada conta do envio dela (o reajuste enviado depois da
  // execucao nao herda a data da execucao); sem envio proprio, o do par, como antes
  const daPagina = grupo.filter(x => x.id === medicaoId && x.protocolos.length > 0);
  const doEnvio = daPagina.length > 0 ? daPagina : grupo;
  const protocolosDoGrupo = doEnvio.flatMap(x => x.protocolos.map(p => ({ p, m: x as Externo })));
  const enviada = protocolosDoGrupo.map(({ p }) => p.data).sort().at(0) ?? null;
  const revisao = doEnvio.map(x => x.revisao).find(r => !!r && r.primeiro_protocolo_em === enviada) ?? null;
  // #743: na obra sem o passo "Envio da nota" nao ha' protocolo; a espera conta da emissao da nota (a mais recente)
  const emitida = !enviada && grupo.some(x => x.recebe_sem_protocolo)
    ? grupo.map(x => x.nota_emitida_em).filter((d): d is string => !!d).sort().at(-1) ?? null : null;
  const inicio = enviada ?? emitida;
  const emAberto = inicio && !recebida ? diasEntre(inicio, hojeLocal()) : null;

  // o envio mais novo: pelo sistema (o protocolo enviado, com quem mandou) ou o registro externo
  const ultimo = [...protocolosDoGrupo].sort((a, b) => (a.p.data < b.p.data ? -1 : 1)).at(-1) ?? null;
  const doSistema = ultimo?.p.protocolo_id
    ? protocolos.find(p => p.situacao === "enviado" && p.medicoes.some(y => doEnvio.some(x => x.id === y.id))) ?? null : null;
  const apoioEnvio = !ultimo ? undefined
    : ultimo.p.protocolo_id ? `pelo sistema${doSistema?.enviado_por ? ` · por ${doSistema.enviado_por}` : ""}`
    : ultimo.m.envio_externo_obs ? `registrada fora do sistema · ${ultimo.m.envio_externo_obs}`
    : ultimo.p.numero_oficio ? `registrada fora do sistema · ofício ${ultimo.p.numero_oficio}` : "registrada fora do sistema";

  // a tabela do RM da Lotufo: a nota de outra coligada (a consorciada, a fatura do consorcio) e' recebida por ela
  const todas = grupo.flatMap(x => (x.notas ?? []).map(n => ({ n, m: x })));
  const notas = todas.filter(({ n }) => daLotufo(n));
  const deOutra = todas.length - notas.length;
  // #755: o que o RM deixou de devolver aparece na tabela, dito como excluido; os totais sao os do servidor, sem ele
  const excluidas = grupo.flatMap(x => (x.notas_excluidas_rm ?? []).map(n => ({ n, m: x })));
  const nfsDocs = todas.length === 0 ? grupo.flatMap(x => (x.documentos ?? []).filter(d => d.tipo_doc === "nfs" && d.numero_nf)) : [];
  const pct = receber.total && receber.recebido !== null ? Math.min(100, Math.floor((receber.recebido * 100) / receber.total)) : 0;
  const divergente = (grupo[0]?.pagamento_cota?.falta_divergente_centavos ?? 0) > 0;

  // pago em parte: so' o fato (o que falta, de quais notas, ha' quantos dias em aberto), sem sinal de atraso
  const abertas = notas.filter(({ n }) => !n.fora_da_conta && (faltaDaNota(n) ?? 0) > 0);
  const parcial = !recebida && receber.parcial && (receber.falta ?? 0) > 0;
  const lista = abertas.map(({ n }) => `Nota ${numeroDa(n)}${n.recebido_centavos > 0 ? " em parte" : ""} (${brl(faltaDaNota(n))})`);
  const frase = lista.length <= 1 ? lista.join("") : `${lista.slice(0, -1).join(", ")} e ${lista.at(-1)}`;

  const aberto = grupo[0]?.em_aberto ?? null;
  // o liquido so' acompanha o que esta' em aberto (a recebida a mao tem titulo aberto no RM e nada a receber) e se diz
  // quando e' outro numero (a paga em parte ja' conta pelo que falta nos titulos)
  const liquido = aberto && aberto.valor_centavos > 0 && receber.falta !== aberto.valor_centavos ? receber.falta : null;
  const parteDaLotufo = `na participação da Lotufo (${((percentualBp ?? 0) / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%) · valor integral ${brl(total)}`;
  const apoioAberto = [
    !aberto ? null : aberto.repasse_centavos > 0 ? "o consórcio ainda não repassou a parte da Lotufo"
      : aberto.valor_centavos === 0 && aberto.sem_atualizacao_centavos === 0 ? "sem valores a receber"
      : aberto.valor_centavos > 0 && consorcio ? parteDaLotufo : null,
    liquido ? `a entrar na conta, sem os impostos retidos: ${brl(liquido)}` : null,
    aberto?.sem_nota_centavos ? "pelo valor da medição, sem nota vinculada" : null,
    aberto?.sem_atualizacao_centavos ? `${brl(aberto.sem_atualizacao_centavos)} sem atualização do RM desde ${dia(aberto.sem_atualizacao_desde)}, fora do em aberto` : null,
  ].filter((x): x is string => !!x);

  return (
    <>
      {parcial && (
        <Aviso tom="info" linha papel="status">
          <strong>Aguardando pagamento.</strong> Falta receber {brl(receber.falta)}{frase ? `: ${frase}` : ""}
          {emAberto !== null && inicio ? `, em aberto há ${dias(emAberto)} desde ${enviada ? "o envio" : "a emissão"} da nota (${dia(inicio)})` : ""}. A baixa é registrada pelo RM.
        </Aviso>
      )}
      <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--3" aria-label="Números do pagamento">
        <div className="k-numeros__grade">
          <CartaoNumero solto={false} rotulo="Em aberto" valor={<span className="k-moeda">{brl(aberto?.valor_centavos ?? null)}</span>}
            apoio={apoioAberto.length > 0 || divergente ? (
              <span className="k-pilha k-pilha--1">
                {apoioAberto.map(x => <span key={x}>{x}</span>)}
                {divergente && <span><Selo tom="ruim" pequeno>Nota divergente do espelho</Selo></span>}
              </span>) : undefined} />
          {enviada ? (
            <CartaoNumero solto={false} rotulo="Nota enviada em"
              valor={revisao ? <>{dia(revisao.ultimo_envio_em)} <Selo tom="info" pequeno>{`Rev. ${revisao.reapresentacoes}`}</Selo></> : dia(enviada)}
              apoio={revisao ? datasDaRevisao(revisao, d => dia(d)).join(" · ") : apoioEnvio} />
          ) : (
            <CartaoNumero solto={false} rotulo="Nota emitida em" valor={dia(emitida)} apoio={emitida ? "sem envio ao órgão nesta obra" : undefined} />
          )}
          {recebida ? (
            <CartaoNumero solto={false} rotulo="Recebida em" valor={dia(recebidaEm)}
              apoio={recebidaEm && inicio ? `${dias(diasEntre(inicio, recebidaEm) ?? 0)} depois ${enviada ? "do envio" : "da emissão"} da nota` : undefined} />
          ) : (
            <CartaoNumero solto={false} rotulo="Em aberto há" valor={emAberto === null ? <Traco /> : dias(emAberto)}
              apoio={!inicio ? undefined : revisao ? `desde o 1º protocolo da nota, em ${dia(enviada)}`
                : enviada ? `desde o envio da nota, em ${dia(enviada)}` : `desde a emissão da nota, em ${dia(emitida)}`} />
          )}
        </div>
      </section>

      <Bloco titulo="Notas e títulos do RM"
        lado={recebida ? <Selo tom="bom" pequeno>Recebida</Selo> : !parcial && inicio ? <Selo tom="info" pequeno>Aguardando pagamento</Selo> : undefined}>
        <div className="k-cartao k-cartao--sem-recuo">
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--compacta k-tabela--blocos medicao-tabela--justa">
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Nota · emissão</th><th scope="col" className="k-tabela__num">Valor da nota (R$)</th>
                <th scope="col" className="k-tabela__num">Líquido (títulos)</th><th scope="col" className="k-tabela__num">Recebido</th>
                <th scope="col" className="k-tabela__num">A entrar na conta</th><th scope="col">Situação</th>
              </tr></thead>
              <tbody>
                {notas.length === 0 && nfsDocs.length === 0 && excluidas.length === 0 && (
                  <tr className="k-tabela__linha"><td colSpan={6}><Traco /></td></tr>
                )}
                {nfsDocs.map(d => (
                  <tr key={`d${d.id}`} className="k-tabela__linha">
                    <th scope="row"><span className="k-tabela__titulo">Nota {d.numero_nf}</span>{d.municipio && <span className="k-tabela__sub">{d.municipio}</span>}</th>
                    <td className="k-tabela__num" data-rotulo="Valor da nota"><Traco /></td><td className="k-tabela__num" data-rotulo="Líquido (títulos)"><Traco /></td>
                    <td className="k-tabela__num" data-rotulo="Recebido"><Traco /></td><td className="k-tabela__num" data-rotulo="A entrar na conta"><Traco /></td>
                    <td data-rotulo="Situação"><Traco /></td>
                  </tr>
                ))}
                {notas.map(({ n, m }) => {
                  const sub = [natureza(m), consorcio ? "Lotufo" : null, n.emissao ? dia(n.emissao) : null].filter(Boolean).join(" · ");
                  // #756: a fatura do consorcio que a nota da propria empresa tirou da conta: o bruto dela nao e' o
                  // cobrado e nao entra em numero nenhum
                  if (n.fora_da_conta) return (
                    <tr key={n.nota_id} className="k-tabela__linha">
                      <th scope="row"><span className="k-tabela__titulo">Nota {numeroDa(n)}</span><span className="k-tabela__sub">{sub}</span></th>
                      <td className="k-tabela__num" data-rotulo="Valor da nota"><Traco /></td><td className="k-tabela__num" data-rotulo="Líquido (títulos)"><Traco /></td>
                      <td className="k-tabela__num" data-rotulo="Recebido"><Traco /></td><td className="k-tabela__num" data-rotulo="A entrar na conta"><Traco /></td>
                      <td className="medicao-celula-selos" data-rotulo="Situação"><Selo pequeno>fatura do consórcio, fora da conta</Selo></td>
                    </tr>
                  );
                  const falta = faltaDaNota(n);
                  return (
                    <tr key={n.nota_id} className="k-tabela__linha">
                      <th scope="row"><span className="k-tabela__titulo">Nota {numeroDa(n)}</span><span className="k-tabela__sub">{sub}</span></th>
                      <td className="k-tabela__num" data-rotulo="Valor da nota">{valor(n.valor_centavos)}</td>
                      <td className="k-tabela__num" data-rotulo="Líquido (títulos)">{n.devido_centavos ? valor(n.devido_centavos) : <Traco />}</td>
                      <td className="k-tabela__num" data-rotulo="Recebido">{valor(n.recebido_centavos)}</td>
                      <td className="k-tabela__num" data-rotulo="A entrar na conta">{falta === null ? <Traco /> : valor(falta)}</td>
                      <td className="medicao-celula-selos" data-rotulo="Situação">
                        {falta === null ? <Selo pequeno>sem título no RM</Selo>
                          : falta === 0 ? <Selo tom="bom" pequeno>{`paga${n.recebido_em ? ` em ${dia(n.recebido_em)}` : ""}`}</Selo>
                          : n.recebido_centavos > 0 ? <Selo tom="alerta" pequeno>paga em parte</Selo>
                          : <Selo pequeno>em aberto</Selo>}
                        {/* #755: o titulo que o RM deixou de devolver; selo neutro (nao e' situacao da nota), fora dos totais */}
                        {(n.titulos_excluidos_rm ?? []).map((t, i) => (
                          <Selo key={i} pequeno>{`título de ${brl(t.valor_original_centavos)} excluído no RM`}</Selo>
                        ))}
                      </td>
                    </tr>
                  );
                })}
                {excluidas.map(({ n, m }) => (
                  <tr key={`x${n.nota_id}`} className="k-tabela__linha k-tabela__linha--cancelada">
                    <th scope="row"><span className="k-tabela__titulo">Nota {numeroDa(n)}</span>
                      <span className="k-tabela__sub">{[natureza(m), n.emissao ? dia(n.emissao) : null].filter(Boolean).join(" · ")}</span></th>
                    <td className="k-tabela__num" data-rotulo="Valor da nota">{valor(n.valor_centavos)}</td>
                    <td className="k-tabela__num" data-rotulo="Líquido (títulos)"><Traco /></td><td className="k-tabela__num" data-rotulo="Recebido"><Traco /></td>
                    <td className="k-tabela__num" data-rotulo="A entrar na conta"><Traco /></td>
                    <td data-rotulo="Situação"><Selo pequeno>excluída no RM</Selo></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {excluidas.length > 0 && (
          <Nota>{excluidas.length === 1 ? `A Nota ${numeroDa(excluidas[0].n)} foi excluída no RM e fica fora das somas.`
            : `As Notas ${excluidas.map(x => numeroDa(x.n)).join(", ")} foram excluídas no RM e ficam fora das somas.`}</Nota>
        )}
        {(consorcio || deOutra > 0) && notas.length > 0 && <Nota>No RM da Lotufo consta somente a nota da participação da Lotufo.</Nota>}
      </Bloco>

      {receber.total !== null && receber.total > 0 && (receber.recebido ?? 0) > 0 && (
        <div className={`k-progresso${pct >= 100 ? " k-progresso--bom" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={pct} aria-label="Recebido">
          <span className="k-progresso__cabeca"><span>Recebido <strong>{pct}%</strong></span>
            <span className="k-num">{brl(receber.recebido)} de {brl(receber.total)}</span></span>
          <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${pct}%` } as React.CSSProperties} /></span>
        </div>
      )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { api, mensagemDeErro } from "./api";
import { brl } from "./formato";
import CampoCompetencia from "./CampoCompetencia";
import CampoReajuste, { type ValorReajuste } from "./CampoReajuste";
import { IconeBaixar, IconeCadeado, IconeMais } from "./icones";
import { EXCECOES, notasDivergentes, passoDe, resumoNotas, separarMedicoes, tituloMedicao } from "./medicao";
import { type Busca } from "./rota";
import { Link } from "./Link";
// competencia vem "AAAA-MM" (formato do CHECK da tabela); na tela le-se "MM/AAAA"
import { fmtCompetencia as competenciaBR, fmtDataPura as dataBR } from "./tempo";
import Rolagem from "./Rolagem";
import Selo from "./Selo";
import Falha from "./Falha";
import type { Revisao } from "./parada";

// As medicoes da obra (NAVEGACAO.md › Obra › aba Medicoes): "Em andamento", com o proximo passo e o link para
// a secao dele na pagina da medicao, e "Anteriores" (recebidas, canceladas e desistidas), as 6 mais recentes
// e "ver todas", com a coluna Notas. Os atos (protocolar, notas, receber, cancelar) moram na pagina da medicao.

type Protocolo = {
  id: number; data: string; numero_oficio: string | null;
  numero_processo: string | null; origem: string; protocolo_id?: number | null;
};
// Nota vinculada a medicao: do RM (fase 5) ou lida do PDF (bloco 3), com o recebido derivado das
// baixas e a situacao da confirmacao PDF x RM.
type Nota = {
  nota_id: number; coligada: number; numero: string; serie: string | null; emissao: string | null;
  valor_centavos: number; recebido_centavos: number; recebido_em: string | null;
  // #514: os titulos do RM (liquidos) da nota, o que falta deles e se a nota e' da coligada da Lotufo
  devido_centavos?: number; falta_centavos?: number; da_lotufo?: boolean;
  da_cota?: boolean;          // #556: a nota atende a uma saida da Lotufo do espelho (so' essas compoem a cota)
  fora_da_conta?: boolean;    // #756: a fatura do consorcio que a nota da propria empresa tirou da conta da medicao
  origem: string; regra: string | null;
  origem_nota?: string; confirmacao?: string; documento_id?: number | null; valor_pdf_centavos?: number | null;
  conferencia?: { campo: string; espelho: number | string | null; nota: number | string | null; grau: string }[];
  justificativa?: string | null; leitura?: string | null;
  validada_em?: string | null;   // #996: a nota que passou pelo "Validar" do passo Notas
  situacao?: string;          // ativa | cancelada (RM)
  // #755: os titulos desta nota que o RM deixou de devolver (excluidos no RM); ja' estao fora de devido/recebido/falta
  titulos_excluidos_rm?: { valor_original_centavos: number; valor_baixado_centavos: number; excluida_rm_em: string }[];
};
// #755: nota que estava ligada a' medicao e o RM deixou de devolver; aparece dita como excluida, fora de todo total
export type NotaExcluidaRm = { nota_id: number; coligada: number; numero: string; serie: string | null;
  emissao: string | null; valor_centavos: number; excluida_rm_em: string };
type Frescor = { configurado: boolean; ultima_sincronizacao: string | null; ultimo_erro: string | null };
// Documento de faturamento do consorcio (NF/NFS-e/FATURA do SharePoint, migracao 017) e, do bloco 2, os
// documentos LOCAIS (espelho gerado, evidencia do orgao), que baixam pela API.
type Documento = {
  id: number; tipo_doc: string; nome: string; numero_nf: string | null;
  consorciada: string | null; municipio: string | null; weblink: string | null; fonte: string;
  arquivo?: string | null; tamanho?: number | null; espelho_id?: number | null;
};

export type Medicao = {
  id: number; numero: number; tipo: string; competencia: string; estado: string;
  numero_orgao?: number | null;       // o nº da medicao no orgao, quando e' outro
  valor_protocolado_centavos: number | null; valor_protocolado_origem: string | null;
  valor_atestado_centavos: number | null; valor_atestado_origem: string | null;
  aprovado_com_sinal_centavos?: number | null;       // o que vale como aprovado em toda tela (`aprovadoDe`, medicao.ts)
  atestado_em: string | null; nf_emitida_em: string | null; recebida_em: string | null;
  nota_emitida_em?: string | null;
  data_base_mes?: string | null;      // a da medicao de reajuste (#276)
  espelho_em?: string | null; espelho_origem?: string | null;
  congelada: number; protocolos: Protocolo[]; notas?: Nota[];
  /** o pedido foi (ou vai) pela planilha/carta e nao se corrige a' mao em estado nenhum (`medicoes.pedido_da_planilha`) */
  pedido_da_planilha?: boolean;
  notas_excluidas_rm?: NotaExcluidaRm[];
  notas_faltam?: number;      // #514: notas da Lotufo esperadas (saidas do espelho) ainda sem nota casada
  notas_a_validar?: number;   // #996: notas que esperam o "Validar" do passo Notas (o envio da nota trava)
  notas_a_validar_mensagens?: string[];   // #996 (segunda revisao): o que o servidor diz delas (protocolo.notas_a_validar)
  // #514: o resumo do passo Pagamento, pronto do servidor (a cota da Lotufo nesta medicao + a irma valida do par);
  // null sem espelho vigente. Os valores vem null enquanto `completo` for falso.
  pagamento_cota?: { notas_faltam: number; completo: boolean; total_centavos: number | null;
    recebido_centavos: number | null; falta_centavos: number | null; parcial: boolean;
    /** issue #562: o que falta receber das notas da cota que divergem do espelho (null enquanto o resumo nao fecha) */
    falta_divergente_centavos?: number | null } | null;
  /** o Em aberto da medicao (e da metade do par), das mesmas linhas do Financeiro (docs/adr/0023): o valor bruto da nota
   *  que falta entrar; null antes da cobranca */
  em_aberto?: { valor_centavos: number; repasse_centavos: number; sem_nota_centavos: number; sem_atualizacao_centavos: number;
    sem_atualizacao_desde: string | null } | null;
  documentos?: Documento[];
  final?: number; final_em?: string | null;       // bloco 7: medicao final poe o contrato em encerramento
  // #284: boletins do orgao, do 1o ao vigente (#290: tambem na lista da obra, que a pagina da medicao le)
  boletins?: { id: number; tem_arquivo: boolean; valor_centavos?: number; atestado_em?: string | null;
    meio?: string | null; numero_orgao?: string | null; sha256?: string | null }[];
  /** #753: "mtpar" na obra cujo boletim é o do modelo da MT-PAR (leitor e passo próprios); nas outras, nulo */
  boletim_modelo?: string | null;
  /** #753: a medição seguiu sem o boletim e ainda não foi recebida (o passo do boletim não trava) */
  boletim_pendente?: boolean;
  /** #841: o processo do SIGA da medição (ainda não recebida) foi arquivado ou juntado: falta o link do protocolo novo */
  siga_protocolo_novo?: boolean;
  /** ninguem le a conversa com o orgao, ou a do espelho com o faturamento: a conta de quem enviou o ultimo e-mail parou,
   *  e a resposta nao entra */
  respostas_sem_leitura?: { nome: string; motivo: "desativada" | "desconectada" | "recusada"; de: "orgao" | "faturamento" }[] | null;
  /** o ultimo e-mail da nota voltou como nao entregue, sem sinal de que ela chegou; `para`: os enderecos que
   *  voltaram, quando o aviso diz; `parcial`: algum endereco do orgao pode ter recebido */
  /** numa resposta, o orgao mandou outro link do SIGA, diferente do processo da medicao: a pessoa troca ou mantem */
  siga_outro_link?: { link: string; em: string; resposta_id: number } | null;
  /** o orgao respondeu por e-mail e ninguem classificou: o instante da resposta mais nova */
  orgao_respondeu_em?: string | null;
  /** outra pessoa de fora, que nao e' do orgao (a consorciada em copia), escreveu na conversa e ninguem classificou */
  terceiro_escreveu?: { quem: string; em: string } | null;
  /** o mesmo para a planilha/carta mandada a mais de um endereço, que não volta sozinha a "planilha gerada" */
  planilha_devolvida?: { envio_id: number; para: string | null; parcial: boolean } | null;
  nota_devolvida?: { envio_id: number; para: string | null; parcial: boolean } | null;
  // #359: o aprovado mudou depois do espelho vigente (na nota emitida, o espelho nao se gera mais), ou o espelho
  // antigo nao se confere
  espelho_desatualizado?: "aprovado_mudou" | "nota_emitida" | "nao_conferido" | null;
  // #508: pagina da obra em medicao -- data do envio da planilha/carta, dias uteis com o orgao e se a obra tem os
  // passos "Planilha e carta" e "Análise do órgão" (a MT-PAR nao tem)
  planilha_enviada_em?: string | null;
  planilha_ultimo_envio_em?: string | null;     // o dia do envio mais recente (a revisao enviada recomeca a conta)
  dias_uteis_no_orgao?: number | null;
  com_envio_planilha?: boolean;
  /** #925: o periodo da medicao (o da planilha/carta vigente manda quando ela existe) e o nº do SIGA dela */
  periodo_inicio?: string | null; periodo_fim?: string | null;
  planilha_siga?: { data: string; numero: string | null } | null;
  /** #660: os passos (1 a 6) que a medição tem, decididos no servidor (família do órgão e cadastro da obra) */
  passos?: number[];
  encerrada_por_zero?: boolean;
  /** #743: nota emitida na obra sem o passo "Envio da nota": recebida sem protocolo (pela baixa ou pelo admin) */
  recebe_sem_protocolo?: boolean;
  /** #914: em que revisao a cobranca esta' na medicao reapresentada (nula na de protocolo unico), a mesma do tempo parado */
  revisao?: Revisao | null;
  // #288: a diferenca do boletim VIGENTE aceita com justificativa (tira o aviso "aprovado abaixo do pedido")
  diferenca_aceita?: { atesto_id: number; justificativa: string; usuario: string | null; criado_em: string;
    diferenca_centavos: number } | null;
  // #286: a capa do SMO do boletim vigente divergente do cadastro (prazos, valores, acumulado), uma frase por item
  capa_divergencias?: string[];
  /** a capa do boletim vigente e' de outro contrato: a frase do servidor ("A capa deste boletim é do contrato…") */
  capa_outra_obra?: string | null;
  /** a prevista que nao vai acontecer: a administracao deu baixa (sai da Fila e da Inicio), com o motivo e quem */
  baixa_em?: string | null; baixa_motivo?: string | null; baixa_por_nome?: string | null;
  /** #1029: o espelho feito fora do sistema registrado no passo Espelhos (o dia, a justificativa, o PDF se houver) */
  espelho_fora?: EspelhoFora | null;
};

export type EspelhoFora = { feito_em: string; justificativa: string; nome: string | null; tamanho: number | null;
  criado_em: string; usuario: string | null };

// dinheiro mora em formato.ts (F-86: sinal de menos U+2212); continua exportado daqui para quem ja importa
export { brl };

export const ROTULO_ESTADO: Record<string, string> = {
  prevista: "Prevista", planilha_gerada: "Planilha/carta gerada", planilha_enviada: "Planilha/carta enviada",
  boletim_recebido: "Boletim recebido", espelho_gerado: "Espelho gerado", espelho_enviado: "Espelho enviado",
  nota_emitida: "Nota emitida", protocolada: "Protocolada", nf_emitida: "Lançada no RM",
  recebida: "Recebida", cancelada: "Cancelada", desistida: "Desistida",
};

/** O estado de uma medicao nas situacoes da fundacao: recebida e' "feito", cancelada e desistida ficam neutras e
 *  riscadas, e o resto esta' em andamento. Glifo e palavra, nunca so' cor. Um desenho so' para a lista da obra, o
 *  resumo ao lado da medicao e a reconciliacao da Administracao. */
export function SeloDoEstado({ estado, sufixo }: { estado: string; sufixo?: React.ReactNode }) {
  const excecao = EXCECOES.includes(estado);
  return (
    <Selo situacao={excecao ? undefined : estado === "recebida" ? "feito" : "andamento"} className={excecao ? "selo--riscado" : undefined}
      sufixo={sufixo}>
      {ROTULO_ESTADO[estado] ?? estado}
    </Selo>
  );
}

/** O estado com o que o acompanha: o cadeado da congelada e o selo da medicao final. */
export function Estado({ m }: { m: Medicao }) {
  return (
    <span className="estado-medicao">
        {m.encerrada_por_zero ? <Selo>Encerrada sem valor</Selo>
          : <SeloDoEstado estado={m.estado} sufixo={m.congelada === 1 ? <IconeCadeado className="icone icone--p" titulo="Congelada" /> : undefined} />}
      {m.final === 1 && <Selo situacao="breve">final</Selo>}
    </span>
  );
}

type LinhaAndamento = { id: number; proximo_passo: string; desde: string };
/** #748: o custo lancado no RM da competencia (`/api/contratos/{id}/custo`); #804: a obra sem cadastro de custo
 *  responde `sem_cadastro`, vazia, e fica sem a coluna. */
type CustoObra = { sem_cadastro?: boolean; linhas: { competencia: string; custo_centavos: number }[] };

/** O custo lançado no RM de cada competência vai na linha da primeira medição de execução dela (a de menor número),
 *  uma vez só: a coluna fica fora de qualquer total. Competência sem custo lançado (zero) não ganha número. */
function custoPorMedicao(itens: Medicao[], custo: CustoObra | null): Map<number, number> {
  const out = new Map<number, number>();
  if (!custo) return out;
  const porComp = new Map(custo.linhas.filter(l => l.custo_centavos !== 0).map(l => [l.competencia, l.custo_centavos]));
  const primeira = new Map<string, Medicao>();
  for (const m of itens) {
    if (m.tipo !== "execucao" || !porComp.has(m.competencia)) continue;
    const ja = primeira.get(m.competencia);
    if (!ja || m.numero < ja.numero) primeira.set(m.competencia, m);
  }
  for (const [comp, m] of primeira) out.set(m.id, porComp.get(comp) as number);
  return out;
}

// Quantas anteriores aparecem antes do "ver todas": as recentes respondem quase tudo; o resto e' historico.
const RECENTES = 6;

export default function Medicoes({ contratoId, busca, versao = 0, aoLer }: {
  contratoId: number; busca: Busca; versao?: number;
  // issue #825: a lista lida vai tambem para o atalho da pagina da obra (IniciarProxima), que nao a pede de novo
  aoLer?: (lista: Medicao[]) => void;
}) {
  const [itens, setItens] = useState<Medicao[]>([]);
  const [andamento, setAndamento] = useState<Map<number, LinhaAndamento>>(new Map());
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  // Situacao do RM (spec §6): so' a falha da ultima sincronizacao aparece, como selo. `null` = a leitura falhou
  // ou ainda nao chegou.
  const [frescor, setFrescor] = useState<Frescor | null>(null);
  // Geracao da leitura: resposta de outra obra (ou de antes de um recarregamento) nao escreve no estado.
  const geracao = useRef(0);
  // a obra cujas medicoes ja' estao na tela: so' ao trocar de obra a tela volta a "Carregando"; uma releitura
  // pedida por outro cartao (versao) troca a tabela no lugar, sem encolher a pagina sob o cartao que agiu
  const obraLida = useRef<number | null>(null);
  // #748: a coluna "Custo lançado no RM" so' existe na obra com cadastro de custo (#804: as outras respondem `sem_cadastro`)
  const [custo, setCusto] = useState<CustoObra | null>(null);
  // a funcao mais recente da pagina, sem entrar nas dependencias da leitura (uma funcao nova a cada desenho a repetiria)
  const aoLerAtual = useRef(aoLer);
  useEffect(() => { aoLerAtual.current = aoLer; });

  useEffect(() => {
    geracao.current += 1;
    const g = geracao.current;
    setErro("");
    if (obraLida.current !== contratoId) { setCarregando(true); obraLida.current = contratoId; }
    Promise.all([
      api<Medicao[]>(`/api/contratos/${contratoId}/medicoes`),
      api<LinhaAndamento[]>(`/api/medicoes/andamento?contrato_id=${contratoId}`).catch(() => []),
    ]).then(([lista, abertas]) => {
      if (g !== geracao.current) return;
      setItens(lista); setAndamento(new Map(abertas.map(a => [a.id, a])));
      aoLerAtual.current?.(lista);
    }).catch(e => { if (g === geracao.current) setErro(mensagemDeErro(e)); })
      .finally(() => { if (g === geracao.current) setCarregando(false); });
    api<Frescor>("/api/rm/status").then(f => { if (g === geracao.current) setFrescor(f); }).catch(() => {});
    api<CustoObra>(`/api/contratos/${contratoId}/custo`)
      .then(c => { if (g === geracao.current) setCusto(c && !c.sem_cadastro && Array.isArray(c.linhas) ? c : null); })
      .catch(() => { if (g === geracao.current) setCusto(null); });
    return () => { geracao.current += 1; };
  }, [contratoId, versao]);

  const { emAndamento, anteriores } = separarMedicoes(itens);
  const todas = busca.anteriores === "todas";
  const visiveis = todas ? anteriores : anteriores.slice(0, RECENTES);
  const rmFalhou = !!(frescor?.configurado && frescor.ultimo_erro);
  const custos = custoPorMedicao(itens, custo);
  const comCusto = custo !== null;
  const celulaCusto = (m: Medicao) => comCusto
    && <td data-rotulo="Custo lançado no RM" className="col-num dinheiro num">{custos.has(m.id) ? brl(custos.get(m.id) as number) : "—"}</td>;

  if (erro) return <Falha>{erro}</Falha>;
  if (carregando) return <section className="cartao"><div className="vazio"><p>Carregando medições…</p></div></section>;

  // as duas tabelas dividem as mesmas colunas (o dinheiro cai na mesma coluna em "Em andamento" e em "Anteriores")
  const colunas = (
    <colgroup>
      <col className="c-om-medicao" /><col className="c-om-estado" /><col className="c-om-valor" /><col className="c-om-valor" />
      {comCusto && <col className="c-om-valor" />}<col className="c-om-resto" />
    </colgroup>
  );
  const cabecalho = (ultima: string) => (
    <thead>
      <tr>
        <th scope="col">Medição</th><th scope="col">Estado</th>
        <th scope="col" className="col-num">Pedido</th><th scope="col" className="col-num">Aprovado</th>
        {comCusto && <th scope="col" className="col-num">Custo lançado no RM</th>}
        <th scope="col">{ultima}</th>
      </tr>
    </thead>
  );
  const classeTabela = `tabela obra-medicoes${comCusto ? " obra-medicoes--com-custo" : ""}`;

  return (
    <>
      <section className="cartao" aria-labelledby="titulo-em-andamento" id="em-andamento">
        <div className="cartao__cabeca">
          <h2 className="cartao__titulo" id="titulo-em-andamento">Em andamento</h2>
          {rmFalhou && <Selo situacao="breve">Sincronização com o RM falhou</Selo>}
        </div>
        {emAndamento.length === 0 ? (
          <div className="vazio vazio--curto"><p>Nenhuma medição aberta.</p></div>
        ) : (
          <Rolagem rotulo="Medições em andamento da obra">
            <table className={classeTabela}>
              <caption className="sr-only">Medições em andamento da obra</caption>
              {colunas}
              {cabecalho("Próximo passo")}
              <tbody>
                {emAndamento.map(m => {
                  const linha = andamento.get(m.id);
                  const passo = passoDe(linha?.proximo_passo);
                  const destino = { tela: "medicao" as const, obra: contratoId, id: m.id };
                  return (
                    <tr key={m.id} className="linha">
                      {/* a medicao abre na secao do proximo passo (NAVEGACAO.md: quem chega cai onde age) */}
                      <td data-rotulo="Medição">
                        <Link className="link forte" para={destino} secao={passo?.secao || undefined}>{tituloMedicao(m)}</Link>
                        <div className="obra-medicoes__sub num">{competenciaBR(m.competencia)}</div>
                      </td>
                      <td data-rotulo="Estado">
                        <Estado m={m} />
                        {notasDivergentes(m).length > 0
                          && <Link className="link-selo" para={destino} secao="notas"><Selo situacao="critico">nota diverge</Selo></Link>}
                      </td>
                      <td data-rotulo="Pedido" className="col-num dinheiro num">{brl(m.valor_protocolado_centavos)}</td>
                      <td data-rotulo="Aprovado" className="col-num dinheiro num">{brl(m.valor_atestado_centavos)}</td>
                      {celulaCusto(m)}
                      <td data-rotulo="Próximo passo">{passo ? passo.rotulo : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Rolagem>
        )}
      </section>

      <section className="cartao" aria-labelledby="titulo-anteriores">
        <div className="cartao__cabeca">
          <h2 className="cartao__titulo" id="titulo-anteriores">Anteriores</h2>
          {/* sem medicao nenhuma nao ha' o que exportar (F-95) */}
          {itens.length > 0 && (
            <div className="cartao__acoes">
              <a className="btn btn--pequeno" href={`/api/contratos/${contratoId}/medicoes.csv`}>
                <IconeBaixar className="icone icone--p" /> Exportar CSV
              </a>
            </div>
          )}
        </div>
        {/* sem anterior, uma linha curta no lugar da tabela (o painel so' com o titulo parecia quebrado) */}
        {anteriores.length === 0 && <div className="vazio vazio--curto"><p>Nenhuma medição anterior.</p></div>}
        {anteriores.length > 0 && (
          <Rolagem rotulo="Medições anteriores da obra" alta>
            <table className={classeTabela}>
              <caption className="sr-only">Medições anteriores da obra</caption>
              {colunas}
              {cabecalho("Notas e recebimento")}
              <tbody>
                {visiveis.map(m => (
                  <tr key={m.id} className="linha">
                    <td data-rotulo="Medição">
                      <Link className="link forte" para={{ tela: "medicao", obra: contratoId, id: m.id }}>{tituloMedicao(m)}</Link>
                      <div className="obra-medicoes__sub num">{competenciaBR(m.competencia)}</div>
                    </td>
                    <td data-rotulo="Estado"><Estado m={m} /></td>
                    <td data-rotulo="Pedido" className="col-num dinheiro num">{brl(m.valor_protocolado_centavos)}</td>
                    <td data-rotulo="Aprovado" className="col-num dinheiro num">{brl(m.valor_atestado_centavos)}</td>
                    {celulaCusto(m)}
                    <td data-rotulo="Notas e recebimento">
                      {resumoNotas(m)}
                      {m.recebida_em && <div className="obra-medicoes__sub num">{m.encerrada_por_zero ? "encerrada" : "recebida"} em {dataBR(m.recebida_em)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        )}
        {anteriores.length > RECENTES && (
          <div className="cartao__rodape">
            {/* "ver todas" fica na URL: F5, Voltar e o link copiado mantem a lista aberta */}
            <Link className="btn btn--pequeno" para={{ tela: "obra", id: contratoId, aba: "medicoes" }}
              busca={todas ? undefined : { anteriores: "todas" }}>
              {todas ? `Ver só as ${RECENTES} mais recentes` : `Ver todas as ${anteriores.length}`}
            </Link>
          </div>
        )}
      </section>
    </>
  );
}

/** Nova medicao a mao, na obra do fluxo antigo (sem espelho pelo sistema): numero, tipo e competencia. A medicao
 *  nasce `prevista` e a pagina dela recebe as notas e o protocolo. */
export function NovaMedicaoManual({ contratoId, aoCriar, inicial }: {
  contratoId: number; aoCriar: (id: number) => void;
  // o que a janela "Iniciar processo" (#151) mandou pela URL, ja' validado (medicaoDaBusca)
  inicial?: { numero: string; competencia: string; tipo: "projeto" | "" };
}) {
  const [novo, setNovo] = useState({ numero: inicial?.numero ?? "", tipo: inicial?.tipo || "execucao", competencia: inicial?.competencia ?? "" });
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [feito, setFeito] = useState<{ id: number; numero: number; tipo: string } | null>(null);
  // issue #276: na de reajuste, o pedido sugerido e a data-base (com duas no contrato)
  const [reaj, setReaj] = useState<ValorReajuste>({ valor: "", dataBase: "" });

  async function criar(ev: React.FormEvent) {
    ev.preventDefault();
    setErro(""); setFeito(null); setSalvando(true);
    const doReajuste = novo.tipo === "reajuste"
      ? { ...(reaj.valor ? { valor: reaj.valor } : {}), ...(reaj.dataBase ? { data_base_mes: reaj.dataBase } : {}) } : {};
    try {
      const r = await api<{ id: number }>(`/api/contratos/${contratoId}/medicoes`, {
        method: "POST",
        body: JSON.stringify({ numero: Number(novo.numero), tipo: novo.tipo, competencia: novo.competencia, ...doReajuste }),
      });
      setFeito({ id: r.id, numero: Number(novo.numero), tipo: novo.tipo });
      setNovo({ numero: "", tipo: "execucao", competencia: "" });
      setReaj({ valor: "", dataBase: "" });
      aoCriar(r.id);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setSalvando(false); }
  }

  return (
    <form className="cartao__corpo pilha" onSubmit={criar} aria-label="Nova medição">
      <div className="form-inline">
        <div className="campo">
          <label className="campo__rotulo" htmlFor="nova-numero">Nº</label>
          <input id="nova-numero" name="numero" autoComplete="off" spellCheck={false} className="entrada--curta entrada--num num" required
            inputMode="numeric" pattern="[0-9]{1,3}" title="Número da medição (1 a 999)"
            value={novo.numero} onChange={e => setNovo({ ...novo, numero: e.target.value })} />
        </div>
        <div className="campo">
          <label className="campo__rotulo" htmlFor="nova-tipo">Tipo</label>
          <select id="nova-tipo" className="entrada--media" value={novo.tipo} onChange={e => setNovo({ ...novo, tipo: e.target.value })}>
            <option value="execucao">Execução</option>
            <option value="projeto">Projeto</option>
            <option value="reajuste">Reajuste</option>
          </select>
        </div>
        <div className="campo">
          <label className="campo__rotulo" htmlFor="nova-competencia">Competência</label>
          {/* digita-se MM/AAAA; o componente entrega "AAAA-MM", o formato que o CHECK da tabela exige */}
          <CampoCompetencia id="nova-competencia" className="entrada--media"
            value={novo.competencia} onChange={v => setNovo({ ...novo, competencia: v })} />
        </div>
        <button type="submit" className="btn btn--primario" disabled={salvando}>
          <IconeMais className="icone icone--p" />{salvando ? "Criando…" : "Nova medição"}
        </button>
      </div>
      {novo.tipo === "reajuste" && (
        <CampoReajuste contratoId={contratoId} competencia={novo.competencia} prefixo="nova" valor={reaj} aoMudar={setReaj} />
      )}
      {erro && <Falha>{erro}</Falha>}
      <p className={feito ? "notas__ok" : "sr-only"} role="status">
        {feito && <>Medição criada:{" "}
          <Link para={{ tela: "medicao", obra: contratoId, id: feito.id }}>{tituloMedicao(feito)}</Link>.</>}
      </p>
    </form>
  );
}

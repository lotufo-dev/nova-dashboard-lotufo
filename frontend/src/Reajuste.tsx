import { useCallback, useEffect, useRef, useState } from "react";
import { api, mensagemDeErro } from "./api";
import { BaixarCartaEnviada, CartaoPleito, NovoPleito, cadeiaDoPleito, type Pleito, type Reemissao } from "./FluxoOficio";
import { focarPorId } from "./foco";
import { JanelaEnvioExterno } from "./JanelaEnvioExterno";
import { cicloDoApostilamento, reajustePorDataBase, termosCorrigidos, type BaseDoTermo, type CicloApi,
  type InstrumentoCadastro } from "./obra";
import { Link } from "./Link";
import { fmtCompetencia as mesAno, fmtDataPura, hojeLocal } from "./tempo";
import { brl, fmtPercentualDoCadastro } from "./formato";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { useTentativa } from "./leituraDaObra";
import { Botao } from "./medicaoKit";
import { useMensagem, useReleitura } from "./mensagemFlutuante";
import { mesmoTexto, tomDaRecusa, usePedidoConferido } from "./pedidoConferido";
import { useRascunho } from "./rascunho";
import { partesDoEnvio, pleitoEmLinha } from "./Prazos";
import { Aviso, CabecaCartao, Campo, Carregando, Falha, Selo, Trava, Vazio, type TomSelo } from "./pecasKit";

// O Reajuste da aba Prazos e reajuste da obra (bloco 7; spec §7.2), no kit (prototipo final-kit da Obra, 03/12/2026):
// um cartao por data-base, com ancora (`#db-2023-01`): o ciclo corrente (situacao, apostilamento, resposta do orgao), os
// pleitos do ciclo, a tabela por competencia e a linha do tempo do ciclo (issue #275), e os ciclos passados recolhidos.
// Com mais de uma data-base, um indice no topo leva a cada uma. O calendario mora em `app/reajuste.py`; a tela so'
// desenha. O oficio em elaboracao (CartaoPleito, NovoPleito) tambem esta' no kit desde a #1082.

// o mes, a parte do contrato a que a base se aplica (D7: "itens SICRO", "itens SINAPI") e o indice que a corrige
function rotuloDataBase(mes: string, c: CicloApi) {
  return `${mesAno(mes)}${c.aplica_a ? ` (${c.aplica_a})` : ""}${c.indice ? ` · ${c.indice}` : ""}`;
}

// `pleito`: o enviado mais recente do ciclo (o servidor diz quem ele e'); e' nele que se reitera ou reemite.
// `aditivos`: os da linha do tempo do ciclo (issue #275, `reajuste.aditivos_do_ciclo`)
// `resposta`: a resposta do orgao que vale para o pleito vigente (issue #586; o indeferimento fecha o ciclo)
type Ciclo = CicloApi & { situacao: "futuro" | "pleito_pendente" | "apostilamento_pendente" | "reemitir" | "apostilado"
    | "indeferido";
  pleito?: { id: number } | null; aditivos?: AditivoDoCiclo[]; resposta?: RespostaOrgao | null };

/** Issue #586: a resposta formal do orgao a um pleito de reajuste (`reajuste.registrar_resposta`). A correcao e' resposta
 *  nova que aponta a corrigida; nada se apaga. */
type RespostaOrgao = { id: number; pleito_id: number; resultado: "indeferido" | "deferido_parcial" | "sem_efeito"; data: string;
  documento: string; texto: string; corrige_resposta_id: number | null; criado_em: string };
const RESULTADO_RESPOSTA: Record<RespostaOrgao["resultado"], string> = {
  indeferido: "Indeferido", deferido_parcial: "Deferido parcialmente", sem_efeito: "Registro sem efeito" };

// issue #277: o que o botao faz no pleito vigente do ciclo (o servidor diz quais cabem, em `reemissoes_possiveis`)
const ACAO_REEMISSAO: Record<Reemissao, { botao: string; titulo: string }> = {
  reiteracao: { botao: "Reiterar", titulo: "Reiteração do pleito" },
  cronograma: { botao: "Reemitir cronograma", titulo: "Reemissão do cronograma do pleito" },
};

/** Competencia com previsao vigente de apostilamento (issue #271; `reajuste.competencias_apostiladas`): aqui so'
 *  para nomear o termo de uma competencia quando o cadastro nao o lista. */
type CompetenciaApostilada = { instrumento_chave: string; instrumento_numero: string | null; instrumento_data: string };

// Issue #275 (spec 2026-10-20 §2.2): uma linha de `reajuste.competencias_da_aba`. O estado e o valor de cada fonte
// vem do servidor; a tela so' desenha, com a origem de cada celula no titulo (e para o leitor de tela). Issue #648: a
// linha nao acusa diferenca (o apostilado e' previsao e o vinculo nota-medicao ainda nao e' confiavel).
type EstadoCompetencia = "prevista" | "pedida" | "aprovada" | "apostilada" | "faturada" | "recebida";
type Competencia = { competencia: string; estado: EstadoCompetencia; previsto_centavos: number | null;
  previsto_origem: "pleito" | "manual" | null; medicao_numero: number | null; medicoes: number[];
  /** As medicoes que entraram em cada soma (rodada 1 da PR #438): o complemento so' pedido nao e' origem do aprovado. */
  medicoes_pedido?: number[]; medicoes_aprovado?: number[]; medicoes_nota?: number[];
  pedido_centavos: number | null; aprovado_centavos: number | null; apostilada: boolean;
  apostilado_centavos: number | null; apostilado_percentual: string | number | null; apostilamento_chave: string | null;
  medicao_orgao: string | number | null; faturado_centavos: number | null; recebida_em: string | null;
  recebidas?: { numero: number; recebida_em: string }[];
  /** Issue #274: a justificativa do pedido fora da previsao que ainda vale (pedido e previsto sao os dela). */
  justificativa?: Justificativa | null };
type Justificativa = { texto: string; usuario: string | null; criado_em: string; pedido_centavos: number;
  previsto_centavos: number };
/** Data-base e ciclo; os dois nulos no grupo da medicao cuja data-base nao se decide (duas bases, nada gravado). */
type GrupoDoCiclo = { data_base_mes: string | null; ciclo: number | null; competencias: Competencia[] };
type NomeDoTermo = { numero: string | null; data: string };

const ORIGEM_PREVISTO: Record<string, string> = { pleito: "planilha do pleito", manual: "digitada" };

/** As medicoes de reajuste: "3ª medição de reajuste", "4ª e 7ª medições de reajuste". */
function dasMedicoes(ns: number[]): string {
  const o = ns.map(n => `${n}ª`);
  return o.length > 1 ? `${o.slice(0, -1).join(", ")} e ${o[o.length - 1]} medições de reajuste`
    : `${o[0] ?? ""} medição de reajuste`.trim();
}

function somaDe(linhas: Competencia[], f: (x: Competencia) => number | null): number | null {
  const v = linhas.map(f).filter((n): n is number => n !== null);
  return v.length > 0 ? v.reduce((a, b) => a + b, 0) : null;
}

/** Celula de valor com a origem: no titulo (mouse) e, para o leitor de tela, em texto escondido logo depois do valor
 *  (o `title` nao abre no celular, no teclado nem no leitor de tela). */
function Celula({ origem, className = "k-tabela__num", children }: { origem?: string; className?: string;
    children: React.ReactNode }) {
  return (
    <td className={className} title={origem}>
      {children}{origem && <span className="k-so-leitor">{`, ${origem}`}</span>}
    </td>
  );
}

/** O valor da celula, sem o "R$" (o titulo "Competências · valores em R$" diz a moeda uma vez, como no prototipo, e a
 *  tabela de oito colunas cabe no cartao a 1440 px), ou o "—" do kit. */
const semMoeda = (centavos: number) => brl(centavos).replace(/R\$\s/, "");
const valor = (centavos: number | null) => (centavos === null ? <span className="k-vazio-valor">—</span> : semMoeda(centavos));

/** O estado da competencia e, quando ha', a justificativa ja' registrada (issue #274). Selo neutro: a linha nao acusa
 *  diferenca (issue #648). */
function SituacaoDaCompetencia({ x }: { x: Competencia }) {
  return (
    <span className="k-pilha k-pilha--linha k-pilha--1">
      <Selo pequeno>{x.estado}</Selo>
      {x.justificativa && (
        <span className="k-selo k-selo--neutro k-selo--pequeno"
          title={`${x.justificativa.texto}${x.justificativa.usuario ? ` (${x.justificativa.usuario})` : ""}`}>
          justificado
        </span>
      )}
    </span>
  );
}

/** Issue #586: o formulario da resposta do orgao ao pleito vigente do ciclo. `registradas`: as que o ciclo ja' tem, para
 *  reconhecer a que acabou de entrar. `naTela`: o formulario ainda esta' aberto. */
function FormResposta({ contratoId, pleito, registradas, anulavel, aoGravar, aoCancelar }: { contratoId: number; pleito: Pleito;
    registradas: RespostaOrgao[]; anulavel: boolean; aoGravar: (naTela: boolean) => void; aoCancelar: () => void }) {
  // sem escolha previa: o indeferimento fecha o ciclo e tem de ser escolhido
  const [resultado, setResultado] = useState<RespostaOrgao["resultado"] | "">("");
  const [data, setData] = useState("");
  const [documento, setDocumento] = useState("");
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  useRascunho(!!(resultado || data || documento.trim() || texto.trim()));
  const avisar = useMensagem();
  const conferir = usePedidoConferido();
  const id = `resposta-${pleito.id}`;
  async function gravar(e: React.FormEvent) {
    e.preventDefault();
    if (gravando || !resultado) return;
    const leva = JSON.stringify({ resultado, data, documento, texto }), oficio = pleito.numero_oficio ?? undefined;
    setGravando(true); setErro("");
    try {
      await conferir<unknown>(() => api(`/api/pleitos/${pleito.id}/respostas`, { method: "POST", body: leva }), async () => {
        const { linhas_do_tempo } = await api<{ linhas_do_tempo?: LinhaDoTempoApi[] }>(`/api/contratos/${contratoId}/reajuste`);
        return linhas_do_tempo?.flatMap(t => t.respostas ?? []).find(r => r.pleito_id === pleito.id && r.resultado === resultado
          && r.data === data && mesmoTexto(documento, r.documento) && mesmoTexto(texto, r.texto) && !registradas.some(x => x.id === r.id));
      }, {
        leva, formulario: true, dizer: setErro,
        feito: (_r, naTela) => {
          avisar(resultado === "sem_efeito" ? { titulo: "Resposta do órgão anulada.", texto: oficio }
            : { titulo: "Resposta do órgão registrada.", texto: `${oficio ? `${oficio}: ` : ""}${RESULTADO_RESPOSTA[resultado].toLowerCase()} em ${fmtDataPura(data)}.` });
          aoGravar(naTela);
        },
        recado: () => ({ naoDeu: "Não foi possível registrar a resposta do órgão", se: "se a resposta do órgão foi registrada",
          onde: `Pleito ${pleito.numero_oficio ?? "sem número"}` }),
      });
    } catch (er) { setErro(mensagemDeErro(er)); } finally { setGravando(false); }
  }
  return (
    <form className="k-form" onSubmit={gravar} aria-label={`Resposta do órgão ao pleito ${pleito.numero_oficio ?? "sem número"}`}>
      <Trava fechada={gravando}>
        <div className="k-form__grade k-form__grade--2">
          <Campo rotulo="Resposta" variante="lista">
            <select id={`${id}-resultado`} value={resultado} required
              onChange={e => setResultado(e.target.value as RespostaOrgao["resultado"])}>
              <option value="">Escolha</option>
              <option value="indeferido">{RESULTADO_RESPOSTA.indeferido}</option>
              <option value="deferido_parcial">{RESULTADO_RESPOSTA.deferido_parcial}</option>
              {anulavel && <option value="sem_efeito">{RESULTADO_RESPOSTA.sem_efeito}</option>}
            </select>
          </Campo>
          <Campo rotulo="Data" variante="data">
            <input id={`${id}-data`} type="date" value={data} onChange={e => setData(e.target.value)} required />
          </Campo>
          <Campo rotulo="Documento" className="k-form__largo">
            <input id={`${id}-documento`} type="text" maxLength={300} value={documento}
              onChange={e => setDocumento(e.target.value)} required />
          </Campo>
          <Campo rotulo="Texto" variante="area" className="k-form__largo">
            <textarea id={`${id}-texto`} rows={2} maxLength={2000} value={texto} onChange={e => setTexto(e.target.value)} required />
          </Campo>
        </div>
      </Trava>
      {erro && <Aviso tom={tomDaRecusa(erro)} linha papel="alert">{erro}</Aviso>}
      <div className="k-botao-lista">
        <Botao pequeno onClick={aoCancelar} disabled={gravando}>Cancelar</Botao>
        <Botao type="submit" tom="cheio" pequeno ocupado={gravando} gerundio="Registrando…">Registrar resposta</Botao>
      </div>
    </form>
  );
}

/** O total apostilado do ciclo. A competencia apostilada so' por percentual (MT-PAR) nao tem valor em reais (spec
 *  2026-10-20 §2.2: o sistema nao calcula indice nem valor), entao fica fora da soma e o total se diz parcial
 *  (gate Sol, rodada 2 da PR #438: a soma so' dos valores fixos parecia o total do ciclo). */
function TotalApostilado({ linhas }: { linhas: Competencia[] }) {
  const soma = valor(somaDe(linhas, x => x.apostilado_centavos));
  const n = linhas.filter(x => x.apostilada && x.apostilado_centavos === null && x.apostilado_percentual !== null).length;
  if (n === 0) return <td className="k-tabela__num">{soma}</td>;
  return (
    <Celula origem={n === 1 ? "Parcial: 1 competência apostilada por percentual, sem valor em reais, fica fora da soma"
      : `Parcial: ${n} competências apostiladas por percentual, sem valor em reais, ficam fora da soma`}>
      {soma}<span className="k-texto-fraco"> (parcial)</span>
    </Celula>
  );
}

/** A tabela de um ciclo: competencia × previsto × pedido × aprovado × previsto no apostilamento × nota × recebido, com
 *  o estado. Vai de borda a borda do cartao (`k-cartao__rolagem`), com a competencia presa ao rolar. */
function TabelaCompetencias({ rotulo, linhas, termos }: { rotulo: string; linhas: Competencia[];
    termos: Map<string, NomeDoTermo> }) {
  const origem = (texto: string | null) => (texto ? `Origem: ${texto}` : undefined);
  // cada soma cita so' as medicoes que entraram nela; o recebido e' da medicao principal, dona do `recebida_em`
  const daMedicao = (prefixo: string, v: unknown, ns: number[] | undefined) =>
    v !== null && ns && ns.length > 0 ? origem(`${prefixo}${dasMedicoes(ns)}`) : undefined;
  const citada = (x: Competencia) => (x.medicao_orgao !== null && x.medicao_orgao !== "" ? `${x.medicao_orgao}ª` : null);
  const doTermo = (x: Competencia) => {
    if (!x.apostilada || (x.apostilado_centavos === null && x.apostilado_percentual === null)) return undefined;
    const t = x.apostilamento_chave ? termos.get(x.apostilamento_chave) : undefined;
    const med = citada(x) ? ` (${citada(x)} medição)` : "";
    return origem(`apostilamento${t ? ` ${t.numero ?? "s/n"}, de ${fmtDataPura(t.data)}` : ""}${med}`);
  };
  return (
    <div className="k-cartao__rolagem">
      <table className="k-tabela k-tabela--compacta k-tabela--coluna-presa ob-reaj">
        <caption className="k-so-leitor">{rotulo}</caption>
        <thead className="k-tabela__cabeca">
          <tr>
            <th scope="col">Competência</th>
            <th scope="col" className="k-tabela__num">Previsto</th>
            <th scope="col" className="k-tabela__num">Pedido</th>
            <th scope="col" className="k-tabela__num">Aprovado</th>
            <th scope="col" className="k-tabela__num">Previsto no apostilamento</th>
            <th scope="col" className="k-tabela__num">Nota</th>
            <th scope="col">Recebido</th>
            <th scope="col">Situação</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map(x => (
            <tr key={x.competencia} className="k-tabela__linha">
              <th scope="row" className="k-num">{mesAno(x.competencia)}</th>
              <Celula origem={x.previsto_centavos !== null && x.previsto_origem
                ? origem(ORIGEM_PREVISTO[x.previsto_origem] ?? x.previsto_origem) : undefined}>
                {valor(x.previsto_centavos)}
              </Celula>
              <Celula origem={daMedicao("", x.pedido_centavos, x.medicoes_pedido)}>{valor(x.pedido_centavos)}</Celula>
              <Celula origem={daMedicao("boletim da ", x.aprovado_centavos, x.medicoes_aprovado)}>
                {valor(x.aprovado_centavos)}
              </Celula>
              <Celula origem={doTermo(x)}>
                {x.apostilado_centavos !== null ? semMoeda(x.apostilado_centavos)
                  : (x.apostilada ? fmtPercentualDoCadastro(x.apostilado_percentual) : null) ?? <span className="k-vazio-valor">—</span>}
                {/* o nº da medicao que o termo cita, a' vista */}
                {x.apostilada && citada(x) && <span className="k-texto-fraco"> ({citada(x)} med.)</span>}
              </Celula>
              <Celula origem={daMedicao("notas fiscais da ", x.faturado_centavos, x.medicoes_nota)}>
                {valor(x.faturado_centavos)}
              </Celula>
              <Celula className="k-num k-tabela__curta"
                origem={daMedicao("baixa no RM da ", x.recebida_em, (x.recebidas ?? []).map(r => r.numero))}>
                {x.recebida_em ? fmtDataPura(x.recebida_em.slice(0, 10)) : <span className="k-vazio-valor">—</span>}
              </Celula>
              <td><SituacaoDaCompetencia x={x} /></td>
            </tr>
          ))}
        </tbody>
        <tfoot className="k-tabela__pe">
          <tr>
            <th scope="row">Total</th>
            <td className="k-tabela__num">{valor(somaDe(linhas, x => x.previsto_centavos))}</td>
            <td className="k-tabela__num">{valor(somaDe(linhas, x => x.pedido_centavos))}</td>
            <td className="k-tabela__num">{valor(somaDe(linhas, x => x.aprovado_centavos))}</td>
            <TotalApostilado linhas={linhas} />
            <td className="k-tabela__num">{valor(somaDe(linhas, x => x.faturado_centavos))}</td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** O titulo da tabela do ciclo, com a moeda dita uma vez (as celulas vem sem o "R$"). */
function TituloCompetencias() {
  return (
    <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Competências <span className="k-texto k-texto--pequeno k-texto-fraco">· valores em R$</span></h3>
  );
}

/** O nome da tabela de um grupo (para o leitor de tela): a data-base e o ciclo, ou o grupo sem data-base. */
function rotuloDoGrupo(g: GrupoDoCiclo): string {
  return g.data_base_mes === null ? "Reajuste por competência sem data-base definida"
    : `Reajuste por competência da data-base ${mesAno(g.data_base_mes)}, ciclo de ${g.ciclo}`;
}

/** O rotulo a' vista de um grupo fora das datas-base do cadastro (rodada 1 da PR #438). */
function rotuloVisivelDoGrupo(g: GrupoDoCiclo): string {
  return g.data_base_mes === null ? "Data-base não definida" : `Data-base ${mesAno(g.data_base_mes)}, ciclo de ${g.ciclo}`;
}

// Issue #275: um aditivo assinado no ciclo depois do primeiro pleito enviado (`reajuste.aditivos_do_ciclo`)
type AditivoDoCiclo = { id: number; numero: string | null; tipo: string; data_assinatura: string };
const TIPO_ADITIVO: Record<string, string> = { prazo: "de prazo", valor: "de valor", misto: "de prazo e valor" };

/** A linha do tempo do ciclo (spec 2026-10-20 §2.2): o envio de cada pleito, reiteracao e reemissao, os aditivos que
 *  pedem reemissao e o termo, em ordem de data. Na mesma data, o aditivo vem antes do pleito (a reemissao do mesmo
 *  dia responde a ele; o primeiro pleito nunca empata, `aditivos_do_ciclo` so' traz os assinados depois) e o termo
 *  por ultimo. */
function eventosDoCiclo(pleitos: Pleito[], aditivos: AditivoDoCiclo[], termos: InstrumentoCadastro[],
    respostas: RespostaOrgao[] = []) {
  const corrigidas = new Set(respostas.map(r => r.corrige_resposta_id).filter(id => id !== null));
  const ev = [
    ...aditivos.map(a => ({ chave: `aditivo-${a.id}`, data: a.data_assinatura.slice(0, 10), ordem: 0, instante: a.data_assinatura,
      icone: "documento" as NomeIconeKit,
      texto: ["Aditivo", TIPO_ADITIVO[a.tipo], a.numero ?? "sem número", "assinado"].filter(Boolean).join(" ") })),
    ...pleitos.filter(p => p.situacao === "enviado" && p.enviado_em).map(p => ({ chave: `pleito-${p.id}`,
      data: p.enviado_em!.slice(0, 10), ordem: 1, instante: p.enviado_em!, icone: "correio" as NomeIconeKit,
      // "Pleito ... enviado"; reiteracao e reemissao (femininas) "enviada"
      texto: `${p.rotulo}${p.numero_oficio ? ` ${p.numero_oficio}` : ""} ${p.reemissao || p.reemite_pleito_id ? "enviada" : "enviado"}` })),
    // issue #586: a resposta do orgao; a corrigida por outra fica, marcada
    ...respostas.map(r => ({ chave: `resposta-${r.id}`, data: r.data, ordem: 2, instante: r.criado_em, icone: "balao" as NomeIconeKit,
      texto: `${RESULTADO_RESPOSTA[r.resultado]} · ${r.documento}${corrigidas.has(r.id) ? " (corrigida)" : ""}` })),
    ...termos.map(i => ({ chave: `termo-${i.tipo}-${i.id}`, data: i.data.slice(0, 10), ordem: 3, instante: i.data, icone: "feito" as NomeIconeKit,
      texto: `${nomeDoTermo(i)} ${i.numero ?? "s/n"}` })),
  ];
  return ev.sort((a, b) => a.data.localeCompare(b.data) || a.ordem - b.ordem
    // issue #445: dois envios no mesmo dia, pelo horario (a API manda do mais novo para o mais antigo)
    || a.instante.localeCompare(b.instante));
}

type EventoDoCiclo = { chave: string; data: string; texto: string; icone: NomeIconeKit };

/** O titulo e a lista (.k-linha-tempo--compacta do kit); quem chama poe na secao (o ciclo corrente no cartao, os
 *  anteriores em "Ciclos anteriores"). */
function LinhaDoTempoDoCiclo({ ciclo, eventos }: { ciclo: number; eventos: EventoDoCiclo[] }) {
  return (
    <div className="k-pilha k-pilha--3">
      <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Linha do tempo do ciclo</h3>
      <ol className="k-linha-tempo k-linha-tempo--compacta" aria-label={`Linha do tempo do ciclo de ${ciclo}`}>
        {eventos.map(e => (
          <li key={e.chave} className="k-linha-tempo__item">
            <span className="k-linha-tempo__marca"><span className="k-linha-tempo__bola"><IconeKit nome={e.icone} /></span><span className="k-linha-tempo__fio" /></span>
            <div className="k-linha-tempo__texto">
              <div className="k-linha-tempo__linha">
                <p className="k-linha-tempo__evento">{e.texto}</p>
                <time className="k-linha-tempo__quando" dateTime={e.data}>{fmtDataPura(e.data)}</time>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// Rodada 1 da PR #438: termo e aditivos de cada ciclo com pleito enviado (`reajuste.linhas_do_tempo`)
type LinhaDoTempoApi = { data_base_mes: string; ciclo: number; termo: InstrumentoCadastro | null;
  aditivos: AditivoDoCiclo[]; respostas?: RespostaOrgao[] };

// Pleito nao enviado e' a vez da engenharia: alerta (ambar), o mesmo tom do aviso. Vermelho fica para o critico.
const SITUACAO: Record<Ciclo["situacao"], { rotulo: string; tom: TomSelo }> = {
  futuro: { rotulo: "ainda não abriu", tom: "neutro" },
  pleito_pendente: { rotulo: "pleito não enviado", tom: "alerta" },
  apostilamento_pendente: { rotulo: "apostilamento pendente", tom: "alerta" },
  // issue #273: aditivo de prazo ou valor assinado depois do ultimo pleito enviado; a vez e' da engenharia
  reemitir: { rotulo: "cronograma de reajuste a reemitir", tom: "alerta" },
  apostilado: { rotulo: "apostilado", tom: "bom" },
  // issue #586: o orgao indeferiu o pleito vigente; o ciclo fecha sem termo
  indeferido: { rotulo: "indeferido", tom: "neutro" },
};
const situacaoDo = (c: Ciclo) => SITUACAO[c.situacao] ?? { rotulo: c.situacao, tom: "neutro" as TomSelo };

/** O desfecho de um oficio enviado (F-71): o selo diz o que aconteceu; a data do envio vai para o apoio. */
type DesfechoPleito = { tom: TomSelo; texto: string; partes: string[] };

/** Um oficio enviado (ou do cadastro) como linha da lista "Pleitos do ciclo": titulo, apoio (envio e a cadeia, issue
 *  #277) e o selo do desfecho. O que ainda se trabalha segue no CartaoPleito, com o formulario. */
function LinhaPleito({ p, desfecho, contexto }: { p: Pleito; desfecho: DesfechoPleito; contexto?: string }) {
  const apoio = [...desfecho.partes, ...cadeiaDoPleito(p)];
  return (
    <li className="k-lista__item" id={`oficio-${p.id}`}>
      <span className="k-lista__textos">
        <span className="k-lista__titulo" id={`pleito-${p.id}`}>
          {p.rotulo}{contexto ? ` (${contexto})` : ""}{p.numero_oficio ? ` · ${p.numero_oficio}` : ""}
        </span>
        {apoio.map((t, i) => <span key={i} className="k-lista__apoio">{t}</span>)}
        {p.situacao === "enviado" && p.envio_justificativa && (
          <span className="k-texto k-texto--pequeno">Enviado com ressalva: {p.envio_justificativa}</span>
        )}
      </span>
      <span className="k-lista__acao"><Selo tom={desfecho.tom} pequeno className="ob-selo--quebra">{desfecho.texto}</Selo><BaixarCartaEnviada p={p} /></span>
    </li>
  );
}

// espaco nao separavel: "3 dias" nao quebra no meio do selo
function dias(n: number): string {
  return `${n}\u00a0${n === 1 ? "dia" : "dias"}`;
}

/** A linha do ciclo: o ano e o aniversario (quanto falta ou quanto passou nao se escreve; o atraso esta' no selo). */
function linhaDoCiclo(c: Ciclo): string {
  return `Ciclo de ${c.ciclo} · aniversário em ${fmtDataPura(c.aniversario)}`;
}

/** O apostilamento: numero, data e o percentual concedido (o cadastro guarda "3,80"; issue #275: era NaN%). */
function textoApostilamento(i: InstrumentoCadastro): string {
  return [`${i.numero ?? "s/n"}, de ${fmtDataPura(i.data)}`, fmtPercentualDoCadastro(i.dados.percentual)]
    .filter(Boolean).join(" · ");
}

/** O termo que fecha o ciclo: apostilamento ou, na SES, termo aditivo de valor de reajuste (issue #390). */
function nomeDoTermo(i: InstrumentoCadastro): string {
  return i.tipo.startsWith("aditivo") ? "Termo aditivo" : "Apostilamento";
}

/** O desfecho de um pleito enviado (F-71): com o ciclo corrente, o selo diz se o apostilamento veio (Em dia) ou
 *  se falta (Atencao, com os dias que o servidor conta); embaixo, so' a data do envio. Sem o ciclo (ciclo
 *  anterior, data-base que saiu do cadastro), o dado nao diz o desfecho: selo neutro. */
function desfechoDoPleito(p: Pleito, apostilamentos: InstrumentoCadastro[], c?: Ciclo): DesfechoPleito {
  const envio = partesDoEnvio(p);
  const neutro: DesfechoPleito = { tom: "neutro", texto: p.situacao, partes: envio };
  // o cadastro ligou o pleito ao termo que o atendeu (issue #271): vale em qualquer ciclo, corrente ou passado
  // (na SES, o termo aditivo de valor de reajuste, issue #390: `apostilamentos` traz tambem os aditivos)
  const termo = p.situacao === "enviado" && p.instrumento_chave
    ? apostilamentos.find(i => i.chave === p.instrumento_chave) : undefined;
  if (termo) return { tom: "bom", texto: `atendido pelo ${nomeDoTermo(termo).toLowerCase()} ${termo.numero ?? "s/n"}`, partes: envio };
  // so' o pleito vigente do ciclo (o enviado mais recente) leva o desfecho; os anteriores (reiterados ou
  // reemitidos) ficam com o envio e a cadeia, sem repetir a espera do ciclo (issue #277)
  if (!c || p.situacao !== "enviado" || (c.pleito && c.pleito.id !== p.id)) return neutro;
  if (c.situacao === "indeferido" && c.resposta) {
    return { tom: "neutro", texto: `indeferido em ${fmtDataPura(c.resposta.data)}`, partes: envio };
  }
  if (c.situacao === "apostilamento_pendente" || c.situacao === "reemitir") {
    return { tom: "alerta", partes: envio,
      texto: c.dias !== null && c.dias >= 0 ? `sem apostilamento há ${dias(c.dias)}` : "sem apostilamento ainda" };
  }
  // atendido so' pelo termo ligado ao pleito (acima): sem a ligacao, o ciclo apostilado nao diz que foi este
  // pleito que o termo atendeu (gate Sol, PR #317)
  return neutro;
}

// pleito que ainda se trabalha: feito no sistema, nem enviado nem descartado (o mesmo corte do CartaoPleito)
const emAberto = (p: Pleito) => p.origem === "sistema" && p.situacao !== "enviado" && p.situacao !== "descartado";

type DadosReajuste = { ciclos: Ciclo[]; pleitos: Pleito[]; competencias?: CompetenciaApostilada[];
  bases_dos_termos?: BaseDoTermo[]; aditivos_de_reajuste?: InstrumentoCadastro[];
  competencias_por_ciclo?: GrupoDoCiclo[]; linhas_do_tempo?: LinhaDoTempoApi[] };
type LeituraDoReajuste = { dados: DadosReajuste | null; apostilamentos: InstrumentoCadastro[]; erro: string;
  carregar: () => Promise<void>; tentar: () => void };

/** As duas leituras do Reajuste, o calendario e os termos do cadastro, pedidas juntas. Quem as pede e' a aba, ao abrir
 *  (ObraPrazos.tsx): saem com a dos prazos, e nao uma depois da outra, a cada ida e volta ao servidor. */
export function useReajuste(contratoId: number): LeituraDoReajuste {
  const [dados, setDados] = useState<DadosReajuste | null>(null);
  const [apostilamentos, setApostilamentos] = useState<InstrumentoCadastro[]>([]);
  const [erro, setErro] = useState("");
  const naTela = useRef<number | null>(null), semNada = useRef(false);     // a obra cujo reajuste ja' foi lido; a leitura falhou sem ele
  const { falhou, deuCerto } = useReleitura("Não foi possível atualizar o reajuste");
  const { vez, tentar } = useTentativa();
  const carregar = useCallback(async function carregar() {
    const calendario = api<DadosReajuste>(`/api/contratos/${contratoId}/reajuste`);
    const cadastro = api<{ instrumentos: InstrumentoCadastro[] }>(`/api/contratos/${contratoId}/cadastro`);
    cadastro.catch(() => {});      // com as duas falhas, vale o motivo da primeira; a segunda nao fica solta
    try {
      const lido = await calendario, termos = (await cadastro).instrumentos;
      setApostilamentos(termos.filter(i => i.tipo === "apostilamento_reajuste"));
      setDados(lido);
      naTela.current = contratoId;
      deuCerto();
    } catch (e) {
      if (naTela.current === contratoId) falhou(e, () => void carregar()); else { semNada.current = true; setErro(mensagemDeErro(e)); }
    }
  }, [contratoId, falhou, deuCerto]);
  useEffect(() => { void carregar(); }, [carregar]);
  useEffect(() => { if (semNada.current) { semNada.current = false; setErro(""); void carregar(); } }, [vez]);
  return { dados, apostilamentos, erro, carregar, tentar };
}

export default function Reajuste({ contratoId, podeEditar, leitura }: { contratoId: number; podeEditar: boolean; leitura: LeituraDoReajuste }) {
  const { dados, apostilamentos, erro, carregar, tentar } = leitura;
  const [novo, setNovo] = useState<string | null>(null);            // data-base do pleito sendo criado
  // reiteracao ou reemissao sendo criada: a data-base, o pleito anterior e o que se faz com ele
  const [reemitir, setReemitir] = useState<{ dataBase: string; anterior: Pleito; reemissao: Reemissao } | null>(null);
  const [respondendo, setRespondendo] = useState<string | null>(null);   // data-base com o formulario da resposta (#586)
  const [fora, setFora] = useState<Pleito | null>(null);            // o oficio com a janela do envio externo aberta
  // para onde o foco vai quando o formulario fecha: o botao que o abriu (cancelar) ou o pleito criado
  const [foco, setFoco] = useState<string | null>(null);

  const avisar = useMensagem();
  // o pleito criado so' existe depois que a lista recarrega: tenta de novo a cada leitura
  useEffect(() => { if (foco && focarPorId(foco)) setFoco(null); }, [foco, dados]);

  if (erro) return <section className="k-cartao"><Falha variante="corpo" titulo="Não foi possível ler o reajuste" aoTentar={tentar}>{erro}</Falha></section>;
  if (!dados) return <section className="k-cartao"><Carregando rotulo="Carregando o reajuste…" linhas={4} /></section>;
  const grupos = dados.competencias_por_ciclo ?? [];
  if (dados.ciclos.length === 0 && dados.pleitos.length === 0 && apostilamentos.length === 0 && grupos.length === 0) {
    return (
      <section className="k-cartao" aria-labelledby="ob-t-reaj">
        <CabecaCartao id="ob-t-reaj" titulo="Reajuste" />
        <Vazio>Nenhuma data-base.</Vazio>
      </section>
    );
  }
  const { dataBases, semDataBase, outrosPleitos } = reajustePorDataBase(dados.ciclos, dados.pleitos, apostilamentos,
    dados.bases_dos_termos);
  // o corrigido por outro nao vale e sai da aba (segue em Contrato > Instrumentos), seja qual for a data-base da
  // correcao (PR #317)
  const corrigidos = termosCorrigidos(apostilamentos);
  const vale = (i: InstrumentoCadastro) => !i.chave || !corrigidos.has(i.chave);
  const semBase = semDataBase.filter(vale);
  const aqui = { tela: "obra" as const, id: contratoId, aba: "reajuste" as const };
  // o pleito ligado ao termo aditivo de reajuste (issue #390) diz o termo em qualquer ciclo; a API ja' manda so' os
  // aditivos que valem como termo (o mesmo criterio do ciclo)
  const termos = [...apostilamentos, ...(dados.aditivos_de_reajuste ?? [])];
  // o nome do termo de cada competencia apostilada (issue #275): o cadastro, e a lista das apostiladas para o termo
  // que o cadastro ja' nao traz
  const nomesDosTermos = new Map<string, NomeDoTermo>([
    ...(dados.competencias ?? []).map(x => [x.instrumento_chave, { numero: x.instrumento_numero, data: x.instrumento_data }] as const),
    ...apostilamentos.filter(i => i.chave).map(i => [i.chave!, { numero: i.numero, data: i.data }] as const)]);
  // a tabela de um grupo (data-base e ciclo) de `competencias_por_ciclo`
  const tabela = (g: GrupoDoCiclo) => (
    <TabelaCompetencias key={`${g.data_base_mes}-${g.ciclo}`} rotulo={rotuloDoGrupo(g)} linhas={g.competencias}
      termos={nomesDosTermos} />
  );
  // grupo sem data-base (medicao de base incerta) ou de data-base que o cadastro nao tem mais: cartao proprio no fim
  const conhecidas = new Set(dataBases.map(db => db.data_base_mes));
  const gruposFora = grupos.filter(g => g.data_base_mes === null || !conhecidas.has(g.data_base_mes));
  // o oficio enviado (ou do cadastro) e' uma linha da lista do cartao (F-74); o que ainda se trabalha segue no
  // CartaoPleito, que traz o formulario (no kit desde a #1082)
  const linhasDe = (ps: Pleito[], ciclo?: Ciclo) => ps.filter(pleitoEmLinha).map(p => (
    <LinhaPleito key={p.id} p={p} desfecho={desfechoDoPleito(p, termos, ciclo)} contexto={p.ciclo ? `ciclo de ${p.ciclo}` : undefined} />
  ));
  const emTrabalho = (ps: Pleito[]) => ps.filter(p => !pleitoEmLinha(p)).map(p => (
    <div key={p.id} className="k-pilha k-pilha--2">
      <CartaoPleito p={p} podeEditar={podeEditar} aoMudar={carregar} contexto={p.ciclo ? `ciclo de ${p.ciclo}` : undefined} />
      {/* como nos Pedidos e cartas: a carta que saiu por fora, e a que o sistema nao sabe se saiu e a pessoa achou nos Enviados */}
      {podeEditar && p.situacao !== "descartado" && !p.reserva?.ja_saiu && (
        <div className="k-botao-lista">
          <Botao pequeno onClick={() => setFora(p)}>Registrar envio externo</Botao>
        </div>
      )}
    </div>
  ));
  const listaDePleitos = (ps: Pleito[], ciclo?: Ciclo) => {
    const linhas = linhasDe(ps, ciclo);
    return <>{emTrabalho(ps)}{linhas.length > 0 && <ul className="k-lista">{linhas}</ul>}</>;
  };
  // um formulario aberto dentro do cartao da data-base (resposta, reiteracao, novo pleito): titulo e o corpo
  const secaoForm = (id: string, titulo: string, corpo: React.ReactNode) => (
    <section className="k-cartao k-cartao--dividido" aria-labelledby={id}>
      <div className="k-cartao__cabeca"><div className="k-cartao__titulos"><h3 className="k-titulo-bloco" id={id}>{titulo}</h3></div></div>
      <div className="k-cartao__corpo">{corpo}</div>
    </section>
  );
  const listaDeTermos = (lista: InstrumentoCadastro[]) => (
    <ul className="k-lista">
      {lista.map(i => (
        <li key={`${i.tipo}-${i.id}`} className="k-lista__item"><span className="k-lista__textos"><span className="k-lista__titulo k-num">{textoApostilamento(i)}</span></span></li>
      ))}
    </ul>
  );
  const botao = "k-botao k-botao--contorno k-botao--pequeno";

  return (
    <div className="k-pilha k-pilha--6">
      {/* com mais de uma data-base, o indice leva a cada uma sem rolar a aba inteira */}
      {dataBases.length > 1 ? (
        <nav className="k-botao-lista ob-indice-db" aria-label="Data-bases">
          {dataBases.map(db => {
            const s = situacaoDo(db.atual);
            return (
              <span key={db.data_base_mes} className="k-pilha k-pilha--linha k-pilha--2">
                <Link className={botao} para={aqui} secao={`db-${db.data_base_mes}`}>{rotuloDataBase(db.data_base_mes, db.atual)}</Link>
                <Selo tom={s.tom} pequeno>{s.rotulo}</Selo>
              </span>
            );
          })}
        </nav>
      ) : null}

      {dataBases.map(db => {
        const c = db.atual;
        const s = situacaoDo(c);
        const titulo = `titulo-db-${db.data_base_mes}`;
        // termos que valem, separados pelo ciclo deles (PR #317): os do ciclo corrente ficam no cartao, mesmo sem
        // pleito ligado
        const validos = db.apostilamentos.filter(vale);
        const doCiclo = [...(c.apostilamento ? [c.apostilamento] : []),
          // o aditivo (issue #390) vem de outra tabela: o id so' identifica junto com o tipo
          ...validos.filter(i => !(i.id === c.apostilamento?.id && i.tipo === c.apostilamento.tipo)
            && cicloDoApostilamento(i) === c.ciclo)];
        const outrosAp = validos.filter(i => !doCiclo.some(d => d.id === i.id && d.tipo === i.tipo));
        // issue #275: a tabela por competencia do ciclo corrente fica no cartao; a dos ciclos passados, recolhida com
        // eles; a de ciclo posterior (previsao lancada antes da janela abrir), logo abaixo da corrente
        const daBase = grupos.filter(g => g.data_base_mes === db.data_base_mes);
        const doCicloAtual = daBase.find(g => g.ciclo === c.ciclo);
        const gruposAnteriores = daBase.filter(g => g.ciclo !== null && g.ciclo < c.ciclo);
        const gruposSeguintes = daBase.filter(g => g.ciclo !== null && g.ciclo > c.ciclo);
        // issue #586: as respostas do orgao do ciclo corrente vem da linha do tempo dele
        const respostasDoCiclo = (dados.linhas_do_tempo ?? [])
          .find(t => t.data_base_mes === db.data_base_mes && t.ciclo === c.ciclo)?.respostas ?? [];
        const eventos = eventosDoCiclo(db.pleitosDoCiclo, c.aditivos ?? [], c.apostilamento ? [c.apostilamento] : [],
          respostasDoCiclo);
        // cada ciclo anterior com a tabela e a linha do tempo dele (rodada 1 da PR #438): o termo e os aditivos vem
        // de `linhas_do_tempo`, os pleitos sao os da aba
        const tempos = (dados.linhas_do_tempo ?? []).filter(t => t.data_base_mes === db.data_base_mes && t.ciclo < c.ciclo);
        const ciclosAnteriores = [...new Set([...gruposAnteriores.map(g => g.ciclo as number), ...tempos.map(t => t.ciclo)])]
          .sort((a, b) => b - a)
          .map(y => {
            const t = tempos.find(x => x.ciclo === y);
            return { ciclo: y, grupo: gruposAnteriores.find(g => g.ciclo === y),
              eventos: eventosDoCiclo(db.pleitosAnteriores.filter(p => p.ciclo === y), t?.aditivos ?? [],
                t?.termo ? [t.termo] : [], t?.respostas ?? []) };
          })
          .filter(x => x.grupo || x.eventos.length > 0);
        const anteriores = db.pleitosAnteriores.length + outrosAp.length + ciclosAnteriores.length;
        const aberto = db.pleitosDoCiclo.find(emAberto);
        // o pleito vigente do ciclo e o que o servidor deixa fazer com ele (reiterar, reemitir o cronograma)
        const vigente = c.pleito ? dados.pleitos.find(p => p.id === c.pleito!.id) : undefined;
        const possiveis = vigente?.reemissoes_possiveis ?? [];
        const reemitindo = reemitir?.dataBase === db.data_base_mes ? reemitir : null;
        const formAberto = novo === db.data_base_mes || reemitindo !== null || respondendo === db.data_base_mes;
        // issue #586: a resposta do orgao se registra no pleito vigente, enquanto o ciclo nao tem termo
        const podeResponder = podeEditar && !aberto && vigente !== undefined
          && (c.situacao === "apostilamento_pendente" || c.situacao === "reemitir" || c.situacao === "indeferido");
        const acoes = podeEditar ? (
          <>
            {/* com um pleito em aberto no ciclo, o caminho e' continuar nele, nao abrir outro oficio */}
            {aberto && (
              <Link className={botao} para={aqui} secao={`oficio-${aberto.id}`}>
                Continuar o pleito{aberto.numero_oficio ? ` ${aberto.numero_oficio}` : ""}
              </Link>
            )}
            {!aberto && c.situacao === "pleito_pendente" && !formAberto && (
              <button type="button" className={botao} id={`enviar-pleito-${db.data_base_mes}`} onClick={() => setNovo(db.data_base_mes)}>
                Enviar pleito
              </button>
            )}
            {/* depois do envio, o oficio novo nasce ligado ao vigente: reiteracao (MT-PAR e Prefeitura) ou
                reemissao do cronograma (apos aditivo); issue #277 */}
            {!aberto && vigente && c.situacao !== "futuro" && !formAberto && possiveis.map(r => (
              <button key={r} type="button" className={botao} id={`reemitir-${r}-${db.data_base_mes}`}
                onClick={() => setReemitir({ dataBase: db.data_base_mes, anterior: vigente, reemissao: r })}>
                {ACAO_REEMISSAO[r].botao}
              </button>
            ))}
            {podeResponder && !formAberto && (
              <button type="button" className={botao} id={`responder-${db.data_base_mes}`} onClick={() => setRespondendo(db.data_base_mes)}>
                Registrar resposta do órgão
              </button>
            )}
          </>
        ) : null;
        const temPleitos = db.pleitosDoCiclo.length > 0;
        // a tabela vai de borda a borda; sem ela, a linha do tempo e os ciclos anteriores ficam no mesmo corpo do ciclo
        const comTabela = !!doCicloAtual || gruposSeguintes.length > 0;
        const rodape = eventos.length > 0 || anteriores > 0 ? (
          <>
            {eventos.length > 0 && <LinhaDoTempoDoCiclo ciclo={c.ciclo} eventos={eventos} />}
            {anteriores > 0 && (
                <details className="ob-recolhe">
                  <summary>Ciclos anteriores</summary>
                  <div className="k-pilha k-pilha--4">
                    {outrosAp.length > 0 && (
                      <section aria-label={`Apostilamentos anteriores da data-base ${mesAno(db.data_base_mes)}`}>
                        {listaDeTermos(outrosAp)}
                      </section>
                    )}
                    {ciclosAnteriores.map(x => (
                      <div className="k-pilha k-pilha--3" key={x.ciclo}>
                        <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Ciclo de {x.ciclo}</h3>
                        {x.grupo && tabela(x.grupo)}
                        {x.eventos.length > 0 && <LinhaDoTempoDoCiclo ciclo={x.ciclo} eventos={x.eventos} />}
                      </div>
                    ))}
                    {db.pleitosAnteriores.length > 0 && listaDePleitos(db.pleitosAnteriores)}
                  </div>
                </details>
            )}
          </>
        ) : null;
        return (
          // o cartao e' a data-base: o ciclo, os pleitos dele, a tabela e a linha do tempo; o aviso de reajuste cai na
          // ancora dele
          <section className="k-cartao k-cartao--sem-recuo" id={`db-${db.data_base_mes}`} key={db.data_base_mes} aria-labelledby={titulo}>
            <header className="k-cartao__cabeca">
              <div className="k-cartao__titulos">
                <div className="k-cartao__titulo-linha">
                  <h2 className="k-titulo-cartao" id={titulo}>Data-base {rotuloDataBase(db.data_base_mes, c)}</h2>
                  <Selo tom={s.tom} pequeno>{s.rotulo}</Selo>
                </div>
              </div>
              {acoes && <div className="k-cartao__acoes">{acoes}</div>}
            </header>
            <div className="k-cartao__corpo k-pilha k-pilha--4">
              <div className="k-pilha k-pilha--1">
                <p className="k-texto k-num">{linhaDoCiclo(c)}</p>
                {doCiclo.map(i => (
                  <p key={`${i.tipo}-${i.id}`} className="k-texto"><span className="k-texto--forte">{nomeDoTermo(i)}</span>{" "}<span className="k-num">{textoApostilamento(i)}</span></p>
                ))}
                {c.resposta && (
                  <p className="k-texto"><span className="k-texto--forte">{RESULTADO_RESPOSTA[c.resposta.resultado]} em</span>{" "}
                    <span className="k-num">{fmtDataPura(c.resposta.data)}</span> · {c.resposta.documento}</p>
                )}
              </div>
              {respondendo === db.data_base_mes && vigente && secaoForm(`titulo-resposta-${db.data_base_mes}`,
                `Resposta do órgão ao pleito ${vigente.numero_oficio ?? "sem número"}`,
                <FormResposta contratoId={contratoId} pleito={vigente} registradas={respostasDoCiclo} anulavel={!!c.resposta}
                  aoGravar={aberto => { if (aberto) { setRespondendo(null); setFoco(`db-${db.data_base_mes}`); } void carregar(); }}
                  aoCancelar={() => { setRespondendo(null); setFoco(`responder-${db.data_base_mes}`); }} />)}
              {reemitindo && (
                <section className="k-cartao" aria-labelledby={`titulo-reemitir-${db.data_base_mes}`}>
                  <CabecaCartao nivel={3} id={`titulo-reemitir-${db.data_base_mes}`}
                    titulo={`${ACAO_REEMISSAO[reemitindo.reemissao].titulo} ${reemitindo.anterior.numero_oficio ?? "sem número"}`} />
                  <NovoPleito contratoId={contratoId} tipo="reajuste" dataBase={db.data_base_mes}
                    reemite={{ id: reemitindo.anterior.id, reemissao: reemitindo.reemissao }}
                    aoCriar={(p, aberto) => { if (aberto) { setReemitir(null); setFoco(`oficio-${p.id}`); } void carregar(); }}
                    aoCancelar={() => { setReemitir(null); setFoco(`reemitir-${reemitindo.reemissao}-${db.data_base_mes}`); }} />
                </section>
              )}
              {novo === db.data_base_mes && (
                <section className="k-cartao" aria-labelledby={`titulo-novo-${db.data_base_mes}`}>
                  <CabecaCartao nivel={3} id={`titulo-novo-${db.data_base_mes}`} titulo={`Novo pleito da data-base ${mesAno(db.data_base_mes)}`} />
                  <NovoPleito contratoId={contratoId} tipo="reajuste" dataBase={db.data_base_mes}
                    aoCriar={(p, aberto) => { if (aberto) { setNovo(null); setFoco(`oficio-${p.id}`); } void carregar(); }}
                    aoCancelar={() => { setNovo(null); setFoco(`enviar-pleito-${db.data_base_mes}`); }} />
                </section>
              )}
              {temPleitos && (
                <div className="k-pilha k-pilha--2">
                  <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Pleitos do ciclo</h3>
                  {listaDePleitos(db.pleitosDoCiclo, c)}
                </div>
              )}
              {doCicloAtual && <TituloCompetencias />}
              {!comTabela && rodape}
            </div>
            {doCicloAtual && tabela(doCicloAtual)}
            {gruposSeguintes.map(g => (
              <div key={`${g.data_base_mes}-${g.ciclo}`}>
                <div className="k-cartao__corpo"><h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Ciclo de {g.ciclo}</h3></div>
                {tabela(g)}
              </div>
            ))}
            {comTabela && rodape && <div className="k-cartao__corpo k-pilha k-pilha--4">{rodape}</div>}
          </section>
        );
      })}


      {semBase.length > 0 && (
        <section className="k-cartao" aria-labelledby="titulo-apostilamentos-sem-base">
          <CabecaCartao id="titulo-apostilamentos-sem-base" titulo="Apostilamentos sem data-base no cadastro" />
          {listaDeTermos(semBase)}
        </section>
      )}

      {outrosPleitos.length > 0 && (
        <section className="k-cartao" aria-labelledby="titulo-outros-pleitos">
          <CabecaCartao id="titulo-outros-pleitos" titulo="Pleitos de data-base que o cadastro não tem mais" />
          <div className="k-pilha k-pilha--3">{listaDePleitos(outrosPleitos)}</div>
        </section>
      )}

      {/* issue #275: nada some em silencio; medicao de data-base incerta entra uma vez so', aqui, com a data-base e o
          ciclo de cada tabela a' vista (rodada 1 da PR #438) */}
      {gruposFora.length > 0 && (
        <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="titulo-competencias-fora">
          <CabecaCartao id="titulo-competencias-fora" titulo="Reajuste sem data-base definida ou fora do cadastro" />
          {gruposFora.map(g => (
            <div key={`${g.data_base_mes}-${g.ciclo}`}>
              <div className="k-cartao__corpo"><h3 className="k-titulo-bloco k-titulo-bloco--pequeno">{rotuloVisivelDoGrupo(g)}</h3></div>
              {tabela(g)}
            </div>
          ))}
        </section>
      )}
      {fora && <JanelaEnvioExterno p={fora} hoje={hojeLocal()} aoFechar={() => setFora(null)}
        aoGravar={(feito, aberta) => { if (aberta) setFora(null); avisar(feito); void carregar(); }} />}
    </div>
  );
}

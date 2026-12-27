import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Baixar } from "./arquivosKit";
import { brl } from "./formato";
import { FrcConsorcio, type SituacaoFrc } from "./Frc";
import { useApareceJunto } from "./leituraJunta";
import type { AoMudar } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";
import { Notas, type ContagemNotas } from "./Notas";
import { Carregando, Selo } from "./pecasKit";
import { diaMes } from "./Passos";
import { Arquivo, Bloco, CabecaBloco, EsperaLeitura, FeitoEm } from "./medicaoKit";
import { doFaturamento, EVENTO_RESPOSTAS_LIDAS, type NotaDaResposta, type RespostaOrgao } from "./respostasOrgao";
import { fmtDataPura, fmtHora } from "./tempo";
import { AvisoDoServidorDeEmail, CorpoResposta } from "./CorpoResposta";

// O passo 4 da pagina da medicao (Notas), no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js pNotas e
// pNotasConsorcio): o corpo que a pagina poe no painel do passo aberto, no lugar do bloco antigo (Notas + FRC por metade).
// "Notas fiscais" com o selo "n de N" somado nas metades; uma tabela por metade (a execucao e o reajuste da mesma
// competencia, issue #188) e, abaixo das duas, UMA area de envio (issue #1072, pedido do dono de 16/12/2026): o
// servidor le cada PDF e o vincula a' metade a que pertence (`notas.destino_no_par`); em consorcio, a "Fatura do
// consórcio" da metade. A diretoria so' le: "Responsável: faturamento" (ou Lotufo, quando a vez e' dela) e
// as tabelas.

/** Espelho sem nota ha' tantos dias uteis no passo: a area de soltar chama a atencao (pedidos comuns de 03/12/2026). */
export const DIAS_PARA_CHAMAR_ATENCAO = 7;

export type MetadeNotas = {
  medicao: Medicao;
  /** o titulo do bloco no par ("Execução · 27ª Medição"); sem ele, a tabela vai sem titulo */
  rotulo?: string;
  podeEditar: boolean;      // anexar, registrar a nota digitada, justificar e declarar completas
  podeDesfazer: boolean;    // so' o admin desfaz o vinculo (issue #71)
  podeEditarFrc: boolean;   // gerar a FRC
};

export type PropsPassoNotas = {
  metades: MetadeNotas[];
  /** muda quando a FRC muda as notas: as tabelas releem */
  versaoNotas: number;
  /** muda quando as notas mudam: a FRC rele */
  versaoFrc: number;
  aoMudarNotas: AoMudar;
  aoMudarFrc: AoMudar;
  /** a recusa do servidor: a pagina se rele, porque outra pessoa pode ter agido antes */
  aoRecusar?: (e: unknown) => void;
  /** passo feito: o "Feito em …" no alto e a area de soltar so' quando ainda falta nota */
  feito?: boolean;
  feitoEm?: string | null;
  atual?: string | null;
  aoIrAtual?: () => void;
  /** dias uteis da medicao no passo (/api/medicoes/andamento, `parada.dias_uteis`) */
  diasParado?: number | null;
  /** a vez e' da Lotufo (`com_quem` da mesma leitura): a nota chegou e espera o "Validar", ou o orgao fez um pedido */
  comALotufo?: boolean;
};

/** #996: a nota que um PDF da resposta virou (numero, emissao, valor) ou o motivo de nao ter virado. */
function detalheDaNota(n: NotaDaResposta): string {
  if (n.nota_id !== null) {
    return [`Nota nº ${n.numero ?? "—"}`, n.emissao ? fmtDataPura(n.emissao) : null,
      n.valor_centavos !== null ? brl(n.valor_centavos) : null].filter(Boolean).join(" · ");
  }
  return n.motivo ?? "não lida";
}

/** #996: a resposta do faturamento ao e-mail do espelho, com a nota que ela trouxe; a conferencia com o espelho fica na
 *  tabela das notas, logo abaixo. Relida quando a leitura das respostas registra resposta nova. `aoLer`: a primeira leitura
 *  voltou (ou falhou), e ja' se sabe se o bloco existe. */
export function RespostasDoFaturamento({ medicaoId, aoChegar, aoLer }: { medicaoId: number; aoChegar?: () => void; aoLer?: () => void }) {
  const [respostas, setRespostas] = useState<RespostaOrgao[]>([]);
  const chegou = useRef(aoChegar), leu = useRef(aoLer);
  useEffect(() => { chegou.current = aoChegar; leu.current = aoLer; }, [aoChegar, aoLer]);
  useEffect(() => {
    let vivo = true;
    let primeira = true;
    const ler = () => api<RespostaOrgao[]>(`/api/medicoes/${medicaoId}/respostas-orgao`)
      .then(r => {
        if (!vivo) return;
        setRespostas(Array.isArray(r) ? r.filter(doFaturamento) : []);
        if (!primeira) chegou.current?.();
        primeira = false;
      }).catch(() => {}).finally(() => { if (vivo) leu.current?.(); });
    ler();
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, ler);
    return () => { vivo = false; window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, ler); };
  }, [medicaoId]);
  if (respostas.length === 0) return null;
  return (
    <Bloco titulo="Resposta do faturamento">
      <ol className="k-pilha k-pilha--3" aria-label="Resposta do faturamento">
        {respostas.map(r => (
          <li key={r.id}>
            <article className="k-cartao k-mensagem">
              <div className="k-mensagem__cabeca">
                <span className="k-mensagem__remetente">{r.remetente_nome || r.remetente}
                  <span className="k-mensagem__endereco">{r.aviso_automatico ? "E-mail do espelho" : "resposta ao espelho"}</span></span>
                <time className="k-mensagem__data" dateTime={r.recebida_em}>{diaMes(r.recebida_em)} {fmtHora(r.recebida_em)}</time>
              </div>
              {r.trecho && <CorpoResposta texto={r.trecho} />}
              {r.aviso_automatico && <AvisoDoServidorDeEmail aviso={r.aviso_automatico} />}
              {r.anexos.length > 0 && (
                <ul className="k-mensagem__anexos">
                  {r.anexos.map(a => {
                    const n = (r.notas ?? []).find(x => x.nome === a);
                    return (
                      <li key={a}>
                        <Arquivo tipo={a.toLowerCase().endsWith(".xlsx") ? "xls" : "pdf"} nome={a} detalhe={n ? detalheDaNota(n) : undefined}
                          acoes={n?.documento_id ? <Baixar href={`/api/medicoes/${n.medicao_id}/documentos/${n.documento_id}`} nome={a}>Baixar</Baixar> : undefined} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          </li>
        ))}
      </ol>
    </Bloco>
  );
}

export function PassoNotas({ metades, versaoNotas, versaoFrc, aoMudarNotas, aoMudarFrc, aoRecusar, feito = false, feitoEm, atual, aoIrAtual,
  diasParado, comALotufo = false }: PropsPassoNotas) {
  const [contagens, setContagens] = useState<Record<number, ContagemNotas>>({});
  const [consorcios, setConsorcios] = useState<Record<number, string>>({});
  const contar = useCallback((id: number, c: ContagemNotas) => setContagens(atual => (
    atual[id]?.feitas === c.feitas && atual[id]?.total === c.total && atual[id]?.deNovo === c.deNovo ? atual : { ...atual, [id]: c })), []);
  // a FRC ainda espera nota de consorciada: o passo fecha so' com as notas da Lotufo, e a area de soltar tem de continuar
  const [faltaNaFrc, setFaltaNaFrc] = useState<Record<number, boolean>>({});
  const lerFrc = useCallback((id: number, s: SituacaoFrc) => {
    setConsorcios(atual => {
      const nome = s.disponivel || s.consorcio ? s.consorcio ?? "consórcio" : "";     // "": lida, e nao e' consorcio
      return atual[id] === nome ? atual : { ...atual, [id]: nome };
    });
    const falta = s.disponivel && (s.itens ?? []).some(i => i.situacao === "falta");
    setFaltaNaFrc(atual => ((atual[id] ?? false) === falta ? atual : { ...atual, [id]: falta }));
  }, []);

  const ids = metades.map(x => x.medicao.id);
  const feitas = ids.reduce((t, id) => t + (contagens[id]?.feitas ?? 0), 0);
  const total = ids.reduce((t, id) => t + (contagens[id]?.total ?? 0), 0);
  // issue #1072: a area de envio do par mora no ultimo bloco que a pessoa edita (fica abaixo das duas tabelas); as
  // outras metades releem quando ela anexa
  const [recarga, setRecarga] = useState(0);
  const dona = [...metades].reverse().find(x => x.podeEditar)?.medicao.id;
  const par = metades.length > 1;
  // a resposta do faturamento fica acima das notas, e as tabelas e a fatura acima da area de envio: tudo aparece junto
  const [respostasLidas, setRespostasLidas] = useState(false);
  const junto = useApareceJunto(respostasLidas && ids.every(id => !!contagens[id] && consorcios[id] !== undefined));
  const comBalao = dona !== undefined && (!feito || feitas < total || ids.some(id => !!faltaNaFrc[id] || !!contagens[id]?.deNovo));
  const nomes = Object.fromEntries(metades.map(x => [x.medicao.id, x.rotulo ?? ""]));
  const aoMudarMetade = () => { if (par) setRecarga(v => v + 1); aoMudarNotas(); };
  const leitura = metades.every(x => !x.podeEditar && !x.podeDesfazer && !x.podeEditarFrc);
  const consorcio = ids.some(id => !!consorcios[id]);
  const forte = !feito && (diasParado ?? 0) >= DIAS_PARA_CHAMAR_ATENCAO;
  // #1014: depois do "Validar" de uma metade, a mensagem diz a nota da outra que ainda espera, no lugar do Envio da nota
  const faltaValidarAlem = (id: number) => {
    const outra = metades.find(x => x.medicao.id !== id && (x.medicao.notas_a_validar ?? 0) > 0)?.medicao;
    return outra ? `Falta validar a nota ${outra.tipo === "reajuste" ? "do reajuste" : outra.tipo === "projeto" ? "do projeto" : "da medição"}.` : undefined;
  };

  // montado desde ja', escondido: as tres leituras do passo saem juntas, e nao uma depois da outra
  const corpo = (
    <div className="k-pilha k-pilha--6" hidden={!junto}>
      {feito && feitoEm && <FeitoEm data={feitoEm} atual={atual} aoIrAtual={aoIrAtual} />}
      {!feito && leitura && <EsperaLeitura texto={comALotufo ? "Responsável: Lotufo" : "Responsável: faturamento"} />}
      {metades[0] && <RespostasDoFaturamento medicaoId={metades[0].medicao.id} aoChegar={() => aoMudarNotas({ gravou: false })} aoLer={() => setRespostasLidas(true)} />}
      <CabecaBloco h="h3" titulo="Notas fiscais" sub={consorcio ? "Valores integrais do consórcio" : undefined}
        lado={total > 0 ? <Selo pequeno tom={feitas === total ? "bom" : "alerta"}>{`${feitas} de ${total}`}</Selo> : undefined} />
      {metades.map(x => (
        <Fragment key={x.medicao.id}>
          {/* uma FRC mudou: a tabela das notas nasce de novo, e as faturas do par releem (o numero sugerido anda). Remontada, a
              fatura perderia o que mostra */}
          <Notas key={versaoNotas} medicao={x.medicao} rotulo={x.rotulo} podeEditar={x.podeEditar} podeDesfazer={x.podeDesfazer}
            aoMudar={aoMudarMetade} aoRecusar={aoRecusar} comFrc={par ? consorcio : !!consorcios[x.medicao.id]} forte={forte} feito={feito}
            faltaNaFrc={!!faltaNaFrc[x.medicao.id]} aoContar={c => contar(x.medicao.id, c)}
            faltaValidar={faltaValidarAlem(x.medicao.id)}
            {...(par ? { soltar: comBalao && x.medicao.id === dona, comBalao, recarga, nomes,
              textoSoltar: "Arraste os PDFs das notas da medição e do reajuste" } : {})} />
          <FrcConsorcio medicaoId={x.medicao.id} podeEditar={x.podeEditarFrc} versao={versaoFrc + versaoNotas} aoMudar={aoMudarFrc}
            aoLer={s => lerFrc(x.medicao.id, s)} semSoltar />
        </Fragment>
      ))}
    </div>
  );
  // a ancora (#notas) fica fora do bloco escondido: nele, o link direto rolava ate' aqui sem levar o foco do teclado
  return <div id="notas">{!junto && <div className="medicao-espera"><Carregando rotulo="Carregando as notas…" /></div>}{corpo}</div>;
}

export default PassoNotas;

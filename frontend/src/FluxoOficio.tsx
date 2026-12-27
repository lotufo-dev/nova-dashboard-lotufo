import { useRascunho } from "./rascunho";
import { useEffect, useRef, useState } from "react";
import { CaixaJustificativa } from "./CaixaAviso";
import Checklist, { type ItemChecklist } from "./Checklist";
import ComporEmail, { type Mensagem } from "./ComporEmail";
import ErroCampo from "./ErroCampo";
import { api, mensagemDeErro, semResposta } from "./api";
import { AnexarNaHora, Baixar, FalhaAoBaixar, FichaDoEnvio, useBaixar, useEnvioDeArquivo, type EnvioDeArquivo } from "./arquivosKit";
import { emailEnviado, emailSaiu, envioNaoConfirmado, mandarEmail, useDuvidaDoEmail, type SituacaoDoEmail } from "./emailAoOrgao";
import { brl, contar, fmtTamanho as mb } from "./formato";
import { fmtCompetencia, fmtDataPura } from "./tempo";
import Pendencias from "./Pendencias";
import PleitoPrevisao from "./PleitoPrevisao";
import AvisoEnvioRetido, { retidoDaRecusa, type EnvioReservadoLido } from "./AvisoEnvioRetido";
import { envioReservado, podeTerFicadoRetido, type Reserva } from "./LiberarEnvio";
import { desfazerRegistro, RecusaDoDesfazer, type TentarDesfazer } from "./desfazerRegistro";
import { Botao } from "./medicaoKit";
import { desfazerAte, prazoDoDesfazer, useMensagem, useRetirarMensagem, type Recado } from "./mensagemFlutuante";
import { useNaVista } from "./naVista";
import { Aviso, CabecaCartao, Campo, Janela, Selo, Trava } from "./pecasKit";
import { mesmoArquivo, mesmoOficio, mesmoTexto, usePedidoConferido, type Entrou, type FimDoPedido } from "./pedidoConferido";

// Fluxo do oficio (bloco 7): pleito de reajuste, pedido de prorrogacao e comunicacao de conclusao. Mesmo caminho
// do protocolo (bloco 5), com um documento so': numero do oficio -> anexos -> carta -> assinado -> previa -> envio.
// As regras (anexos exigidos, "chuva" sem paralisacao, conferencia do assinado) moram em `app/pleitos.py`.
// Issue #1082 (item 5): o cartao e o formulario do oficio novo no kit (k-cartao, Campo, k-botao; o Descartar pede o
// motivo numa Janela). As pecas antigas que ele usa por dentro e que outras telas antigas tambem usam (anexos em
// Checklist, texto da carta, previsao do reajuste e previa do e-mail em ComporEmail) ficam em
// ilhas `.ta-legado` pequenas, ate' cada uma ganhar a sua versao no kit (docs/backlog.md).

export type TipoPleito = "reajuste" | "prazo" | "conclusao";
type Pendencia = { codigo: string; mensagem: string };
type Conferencia = { ok: boolean; avisos: { codigo: string; mensagem: string }[]; paginas_montado: number;
  certificado: number };
export type Pleito = {
  id: number; tipo: TipoPleito; rotulo: string; origem: "sistema" | "cadastro"; numero_oficio: string | null;
  data_base_mes: string | null; ciclo: number | null; dias: number | null; justificativa: string | null;
  situacao: string; corpo_carta: string | null; corpo_padrao?: string | null; erro_carta?: string;
  montado_paginas: number | null; assinado_arquivo: string | null; nome_documento: string | null;
  /** o conteudo da carta montada e da assinada: dizem se a de agora e' a que se acabou de mandar */
  montado_sha256?: string | null; assinado_sha256?: string | null; envio_reservado_em?: string | null;
  conferencia: Conferencia | null; pendencias: Pendencia[]; enviado_em: string | null; envio_justificativa: string | null;
  /** `gerado`: a curva S que o servidor gera no pedido de prazo (issue #293); vai sempre e nao se remove. */
  anexos: { id: number; tipo: string; nome: string; tamanho: number; sha256?: string; gerado?: boolean }[];
  exigidos: { tipo: string; rotulo: string }[];
  /** carimbo UTC do banco: a data do envio externo antes dele (no dia local) pede a justificativa (issue #1082) */
  criado_em?: string | null;
  /** como saiu, quando o envio foi registrado por fora do sistema */
  envio_externo_meio?: string | null;
  /** o envio ao orgao reservado e nao concluido (preso, ou que saiu sem o registro final) */
  reserva?: EnvioReservadoLido | null;
  /** Reajuste: a chave do apostilamento que atendeu o pleito (o cadastro preenche, issue #271). */
  instrumento_chave?: string | null;
  // issue #277: a cadeia do pleito de reajuste (original -> reiteracoes/reemissoes) e o que o servidor deixa fazer
  reemite_pleito_id?: number | null; reemissao?: Reemissao | null; anterior?: EloPleito | null;
  reemissoes?: EloPleito[]; reemissoes_possiveis?: Reemissao[];
};
export type Reemissao = "reiteracao" | "cronograma";
type EloPleito = { id: number; numero_oficio: string | null; situacao: string; enviado_em: string | null;
  reemissao: Reemissao | null };

/** A cadeia do pleito numa linha: o que ele reitera/reemite e quem o reiterou/reemitiu depois. */
export function cadeiaDoPleito(p: Pleito): string[] {
  const elo = (e: EloPleito) => `${e.numero_oficio ?? "ofício sem número"}${e.situacao === "enviado"
    ? (e.enviado_em ? `, enviado em ${fmtDataPura(e.enviado_em.slice(0, 10))}` : ", enviado") : ` (${e.situacao})`}`;
  const out: string[] = [];
  if (p.anterior) out.push(`${p.reemissao === "reiteracao" ? "Reitera" : "Reemite"} o ${elo(p.anterior)}`);
  for (const r of p.reemissoes ?? []) out.push(`${r.reemissao === "reiteracao" ? "Reiterado" : "Reemitido"} pelo ${elo(r)}`);
  return out;
}
type Previa = { para: string[]; copia: string[]; assunto: string; corpo: string;
  anexos: { nome: string; tamanho: number }[]; total: number; limite: number; pendencias: Pendencia[] };

const MIN_JUSTIFICATIVA = 10;        // o servidor recusa menos que isso (pleitos.MIN_JUSTIFICATIVA)

/** O que o cartao faz, um ato por vez. Cada um tem o proprio lugar na tela: e' nele que o botao gira e que a recusa
 *  aparece. */
type Ato = "anexos" | "montar" | "curva" | "previa" | "enviar" | "descartar";
/** A recusa de cada ato, e o que nao se sabe quando a resposta se perde (a previa que nao abriu nao interessa a quem ja' saiu). */
const RECADO: Partial<Record<Ato, (oficio: string) => Recado>> = {
  anexos: o => ({ naoDeu: `Não foi possível remover o anexo do ${o}`, se: `se o anexo do ${o} foi removido` }),
  montar: o => ({ naoDeu: `Não foi possível montar a carta do ${o}`, se: `se a carta do ${o} foi montada` }),
  curva: o => ({ naoDeu: `Não foi possível atualizar a curva S do ${o}`, se: `se a curva S do ${o} foi atualizada` }),
  enviar: o => e => envioNaoConfirmado(e, `o ${o}`),
  descartar: o => ({ naoDeu: `Não foi possível descartar o ${o}`, se: `se o ${o} foi descartado` }),
};

function mensagem(e: unknown): string {
  return mensagemDeErro(e);
}

/** O arquivo escolhido, com o campo ja' limpo: escolher o mesmo arquivo outra vez tem de valer. */
function escolhido(input: HTMLInputElement): File | undefined {
  const f = input.files?.[0];
  input.value = "";
  return f;
}

// Os anexos do oficio como checklist (F-67). Tudo o que o servidor lista em `exigidos` e' exigido, entao sem
// arquivo e' "Falta" (Atencao: se envia com justificativa, como no protocolo); a situacao basta, sem nota "Exigida". Anexo de um tipo que nao esta'
// entre os exigidos aparece em "Outros anexos", so' para remover. A curva S que o servidor gera no prazo (#293) tem
// linha propria e nao se remove (o servidor recusa).
function itensDoPleito(p: Pleito): ItemChecklist[] {
  const arquivosDe = (tipo: string) => p.anexos.filter(a => a.tipo === tipo).map(a => ({ id: a.id, nome: a.nome, tamanho: a.tamanho }));
  const itens: ItemChecklist[] = p.exigidos.map((x): ItemChecklist => {
    const arquivos = arquivosDe(x.tipo);
    return { chave: x.tipo, rotulo: x.rotulo, arquivos, situacao: arquivos.length > 0 ? "anexada" : "falta",
      aceita: ".xlsx,application/pdf" };
  });
  const conhecidos = new Set(p.exigidos.map(x => x.tipo));
  const so = (lista: Pleito["anexos"]) => lista.map(a => ({ id: a.id, nome: a.nome, tamanho: a.tamanho }));
  const curva = p.anexos.filter(a => a.gerado);
  if (curva.length > 0) itens.push({ chave: "curva_s", rotulo: "Curva S", situacao: "anexada", arquivos: so(curva),
    semAnexar: true, semRemover: true });
  const outros = so(p.anexos.filter(a => !a.gerado && !conhecidos.has(a.tipo)));
  if (outros.length > 0) itens.push({ chave: "outros", rotulo: "Outros anexos", situacao: "anexada", arquivos: outros, semAnexar: true });
  return itens;
}

/** Issue #292: os dias que o servidor sugere para a carta de prazo (`prazos.sugestao_dias`): saldo a executar no
 *  ritmo das ultimas competencias fechadas. `dias` nulo: nao sugere, e `motivo` diz por que. */
export type SugestaoDias = {
  saldo_centavos: number; medido_periodo_centavos: number; ritmo_centavos: number | null; meses: number;
  de: string; ate: string; execucao_fim: string | null; novo_fim: string | null; dias: number | null;
  motivo: string | null;
};

/** Passo 1: numero do oficio e os campos do tipo. */
export function NovoPleito({ contratoId, tipo, dataBase, reemite, sugestao, aoCriar, aoCancelar }: {
  // `naTela`: o formulario ainda esta' aberto quando se sabe que o oficio entrou
  contratoId: number; tipo: TipoPleito; dataBase?: string; aoCriar: (p: Pleito, naTela: boolean) => void; aoCancelar: () => void;
  // reiteracao ou reemissao do cronograma: o oficio novo nasce ligado ao pleito `id` (issue #277)
  reemite?: { id: number; reemissao: Reemissao };
  // pedido de prazo: a sugestao preenche o campo de dias, e a pessoa confirma ou muda (issue #292)
  sugestao?: SugestaoDias | null;
}) {
  const [oficio, setOficio] = useState("");
  const [dias, setDias] = useState(tipo === "prazo" && sugestao?.dias ? String(sugestao.dias) : "");
  const [justificativa, setJustificativa] = useState("");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const avisar = useMensagem();
  const conferir = usePedidoConferido();

  /** O oficio que este formulario pediu, na lista da obra: o servidor completa o numero digitado. */
  const entrou = async () => {
    const { pleitos } = await api<{ pleitos: Pleito[] }>(`/api/contratos/${contratoId}/${tipo === "reajuste" ? "reajuste" : "prazos"}`);
    return pleitos.find(p => p.tipo === tipo && p.origem === "sistema" && !["enviado", "descartado"].includes(p.situacao)
      && mesmoOficio(oficio, p.numero_oficio) && (p.data_base_mes ?? null) === (dataBase ?? null)
      && (p.reemite_pleito_id ?? null) === (reemite?.id ?? null) && (!reemite || p.reemissao === reemite.reemissao)
      && (tipo !== "prazo" || (p.dias === Number(dias) && p.justificativa === justificativa.trim())));
  };

  async function criar(ev: React.FormEvent) {
    ev.preventDefault();
    if (ocupado) return;
    const prazo = tipo === "prazo", nome = `o ofício ${oficio.trim()}`;
    const rota = reemite ? `/api/pleitos/${reemite.id}/reemitir` : `/api/contratos/${contratoId}/pleitos`;
    const corpo = JSON.stringify(reemite ? { reemissao: reemite.reemissao, numero_oficio: oficio } : { tipo, numero_oficio: oficio,
      data_base_mes: dataBase ?? null, dias: prazo ? Number(dias) || null : null, justificativa: prazo ? justificativa : null });
    setOcupado(true); setErro("");
    try {
      await conferir(() => api<Pleito>(rota, { method: "POST", body: corpo }), entrou, {
        leva: corpo, formulario: true, dizer: setErro,
        feito: (novo, naTela) => { avisar({ titulo: "Ofício criado.", texto: novo.numero_oficio ?? undefined }); aoCriar(novo, naTela); },
        recado: () => ({ naoDeu: `Não foi possível criar ${nome}`, se: `se ${nome} foi criado` }),
      });
    } catch (e) { setErro(mensagem(e)); } finally { setOcupado(false); }
  }

  return (
    <form className="k-pilha k-pilha--4" onSubmit={criar} aria-label="Novo ofício">
      {dataBase && <p className="k-texto">Data-base <span className="k-num">{fmtCompetencia(dataBase)}</span></p>}
      <Trava fechada={ocupado}>
        {/* o formulario so' aparece depois do clique que o pediu: o foco vem para o primeiro campo */}
        <Campo rotulo="Nº do ofício (CT)" id={`oficio-${tipo}`} ajuda="Ex.: 301. O sistema completa a sigla e o ano.">
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input name="numero_oficio" autoComplete="off" spellCheck={false} required maxLength={40} autoFocus
            value={oficio} onChange={e => setOficio(e.target.value)} />
        </Campo>
        {tipo === "prazo" && (
          <>
            {/* max: o teto do pedido na API (api_pleitos.CriarIn.dias, 3.650 dias) */}
            <Campo rotulo="Dias de prorrogação" id="prazo-dias"
              ajuda={sugestao ? (sugestao.dias !== null
                ? `Sugestão: ${sugestao.dias} ${sugestao.dias === 1 ? "dia" : "dias"} (saldo ${brl(sugestao.saldo_centavos)}, `
                  + `ritmo ${brl(sugestao.ritmo_centavos)}/mês de ${fmtCompetencia(sugestao.de)} a ${fmtCompetencia(sugestao.ate)})`
                : `Sem sugestão de dias. ${sugestao.motivo ?? ""}`) : undefined}>
              <input name="dias" autoComplete="off" spellCheck={false} type="number" inputMode="numeric" min={1} max={3650} required
                value={dias} onChange={e => setDias(e.target.value)} />
            </Campo>
            <Campo rotulo="Justificativa" id="prazo-just" variante="area" ajuda="Vai na seção “2. DO PEDIDO” da carta.">
              <textarea name="justificativa" autoComplete="off" rows={5} required value={justificativa}
                onChange={e => setJustificativa(e.target.value)} />
            </Campo>
          </>
        )}
      </Trava>
      {erro && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
      <div className="k-botao-lista">
        <Botao type="submit" tom="cheio" ocupado={ocupado} gerundio="Criando…">Criar ofício</Botao>
        <Botao onClick={aoCancelar} disabled={ocupado}>Cancelar</Botao>
      </div>
    </form>
  );
}

/** Passos 2 a 6: anexos, carta, assinado, previa e envio. Pleito do cadastro (enviado antes do sistema) so' aparece. */
export function CartaoPleito({ p, podeEditar, aoMudar, desfecho, contexto }: {
  // `desfecho`: o que aconteceu depois do envio (na aba Prazos, o instrumento que atendeu o pedido);
  // `contexto`: o que o rotulo do servidor nao diz e a tela precisa (no Reajuste, o ciclo do pleito);
  // `aoMudar`: le a lista de novo; quando devolve a promessa da leitura, o cartao so' destrava com ela
  p: Pleito; podeEditar: boolean; aoMudar: () => unknown; desfecho?: string; contexto?: string;
}) {
  const [corpo, setCorpo] = useState(p.corpo_carta || p.corpo_padrao || "");
  const [ato, setAto] = useState<Ato | null>(null);               // em curso: so' o botao dele gira; os outros esperam
  // `reserva`: o envio do oficio que ficou retido (409): a recusa vem com o aviso que o resolve
  const [recusada, setRecusada] = useState<{ ato: Ato | "assinado"; motivo: string; reserva: Reserva | null } | null>(null);
  // enviado ou descartado: ate' a releitura tirar este cartao da lista, nada mais se faz nele
  const [acabou, setAcabou] = useState(false);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [tentou, setTentou] = useState(false);   // clicou em Enviar: so' ai' o campo mostra o que falta
  const [descartando, setDescartando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const avisar = useMensagem();
  useEffect(() => { setCorpo(p.corpo_carta || p.corpo_padrao || ""); }, [p.id, p.corpo_carta, p.corpo_padrao]);
  const editavel = podeEditar && p.origem === "sistema" && !["enviado", "descartado"].includes(p.situacao);
  useRascunho(editavel && corpo.trim() !== (p.corpo_carta || p.corpo_padrao || "").trim());   // carta editada e ainda nao montada

  // um envio por botao: a ficha do assinado nao fala pela da peca
  const peca = useEnvioDeArquivo();
  const [tipoDaPeca, setTipoDaPeca] = useState("");               // de que peca e' o arquivo da ficha, para tentar de novo
  const assinado = useEnvioDeArquivo();
  const carta = useBaixar();
  const conferir = usePedidoConferido(), duvida = useDuvidaDoEmail(), retirar = useRetirarMensagem();
  const [semVolta, setSemVolta] = useState<{ frase: string; tentar: TentarDesfazer | null } | null>(null);
  const [voltando, setVoltando] = useState(false);                // o anexo removido que volta pelo Desfazer da mensagem
  const ocupado = ato !== null || voltando || acabou || peca.enviando || assinado.enviando;
  /** O estado do botao de um ato: gira se e' ele que age, espera desligado se e' outro. */
  const botaoDe = (qual: Ato) => ({ ocupado: ato === qual, disabled: ocupado && ato !== qual });
  const doServidor = () => api<Pleito>(`/api/pleitos/${p.id}`);
  const nome = `ofício${p.numero_oficio ? ` ${p.numero_oficio}` : ""}`;
  const naPagina = useRef(false);
  useEffect(() => { naPagina.current = true; return () => { naPagina.current = false; }; }, []);
  // o cartao ja' diz que o oficio foi enviado (pelo sistema, ou registrado por fora ao lado dele): nao ha' mais o que perguntar
  useEffect(() => { if (p.situacao === "enviado") duvida.resolvida(); }, [p.situacao, duvida]);

  /** A recusa, junto do ato. O erro que pode ter deixado o envio retido le o oficio de novo, e o aviso dele aparece no cartao. */
  const recusar = (qual: Ato | "assinado", e: unknown, motivo = mensagem(e)) => {
    setRecusada({ ato: qual, motivo, reserva: envioReservado(e) ? e.corpo : null });
    if (podeTerFicadoRetido(e)) void aoMudar();
    // o e-mail sem resposta tambem pode ter ficado retido; ainda sem servidor, a pagina fica como esta'
    else if (qual === "enviar" && semResposta(e)) void doServidor().then(aoMudar, () => {});
  };
  /** Um ato do cartao, na `rota` dele. `leva`: o corpo do pedido, em JSON. */
  async function agir<T>(qual: Ato, rota: string, entrou: Entrou<T>, fim: Pick<FimDoPedido<T>, "leva" | "feito" | "formulario" | "desistiu">,
    pedir = () => api<T>(`/api/pleitos/${p.id}/${rota}`, { method: "POST", body: fim.leva })) {
    const recado = RECADO[qual];
    setAto(qual); setRecusada(null); setSemVolta(null);
    try {
      await conferir(pedir, entrou, { ...fim, ato: rota, recado: recado && (() => recado(nome)),
        dizer: motivo => setRecusada(r => (r?.ato !== qual ? r : motivo ? { ...r, motivo } : null)) });
    } catch (e) {
      recusar(qual, e);
    } finally { setAto(null); }
  }
  /** Para `entrou`: o oficio que o servidor tem agora, se nele o ato ja' esta' feito. */
  const seJa = (feito: (x: Pleito) => boolean): Entrou<Pleito> => () => doServidor().then(x => (feito(x) ? x : null));
  // resolvido o envio retido: concluido o registro, a previa nao tem mais o que mandar; so' liberado, ela fica com o e-mail escrito
  const envioResolvido = (concluido?: string) => {
    duvida.resolvida(); setRecusada(null);
    if (concluido) { setPrevia(null); setDescartando(false); }
    void aoMudar();
  };
  const avisoRetido = (envio: EnvioReservadoLido, recusa409?: Reserva) => podeEditar && (
    <AvisoEnvioRetido envio={envio} recusa={recusa409} obra={p.rotulo} titulo={p.numero_oficio ?? "ofício sem número"} aoResolver={envioResolvido} />
  );
  // o envio retido aparece junto da recusa que o trouxe: a do 409 e, no envio que falhou no meio, a que a releitura achou.
  // Sem ela, no alto do cartao
  const retidoNaRecusa = !!recusada && (!!recusada.reserva || (recusada.ato === "enviar" && !!p.reserva));
  // a recusa fica junto do ato recusado: no alto do cartao, ficava fora da vista de quem clicou embaixo. A do e-mail que ja'
  // saiu e' a frase do proprio aviso, com o botao de concluir
  const recusa = (qual: Ato | "assinado") => recusada?.ato === qual && (
    <>
      {recusada.motivo && !(recusada.reserva ?? (qual === "enviar" ? p.reserva : null))?.ja_saiu && <Aviso tom="ruim" linha papel="alert">{recusada.motivo}</Aviso>}
      {recusada.reserva ? avisoRetido(retidoDaRecusa("pleitos", p.id, recusada.reserva), recusada.reserva)
        : qual === "enviar" && p.reserva && avisoRetido(p.reserva)}
    </>
  );
  const respostaDoEnvio = useRef<HTMLDivElement>(null);
  useNaVista(recusada && `${recusada.motivo}${retidoNaRecusa ? " (retido)" : ""}`, () => respostaDoEnvio.current);
  // a recusa sai com o lugar dela: o aviso do envio retido volta ao alto do cartao
  const fecharDescarte = () => { setDescartando(false); setRecusada(null); };
  /** O arquivo sobe assim que se escolhe: o nome, a porcentagem e o motivo da recusa ficam na ficha de `envio`. */
  async function anexar(qual: "anexos" | "assinado", envio: EnvioDeArquivo, f: File, titulo: string, entrou: Entrou<Pleito>, extras: Record<string, string> = {}) {
    if (ocupado) return;
    const fd = new FormData();
    fd.append("arquivo", f);
    for (const [k, v] of Object.entries(extras)) fd.append(k, v);
    setRecusada(null);
    try {
      await envio.enviar<Pleito>(`/api/pleitos/${p.id}/${qual}`, fd, entrou, { feito: () => { avisar({ titulo, texto: f.name }); void aoMudar(); } });
    } catch (e) { if (envioReservado(e)) recusar(qual, e, ""); }       // o motivo ja' esta' na ficha
  }
  const anexarPeca = (tipo: string, f: File) => {
    setTipoDaPeca(tipo);
    void anexar("anexos", peca, f, "Documento anexado.", async () => {
      const x = await doServidor();
      for (const a of x.anexos) if (a.tipo === tipo && !p.anexos.some(y => y.id === a.id) && await mesmoArquivo(f, a)) return x;
      return null;
    }, { tipo });
  };
  const anexarAssinado = (f: File) => void anexar("assinado", assinado, f, "PDF assinado anexado.", async () => {
    const x = await doServidor();
    return await mesmoArquivo(f, { sha256: x.assinado_sha256 ?? null }) ? x : null;
  });
  const montar = () => agir<Pleito>("montar", "montar", seJa(x => x.situacao === "montado" && x.montado_sha256 !== p.montado_sha256 && mesmoTexto(corpo, x.corpo_carta)), {
    leva: JSON.stringify({ corpo }), formulario: true,
    feito: () => { avisar({ titulo: "Carta montada.", texto: p.numero_oficio ?? undefined }); return aoMudar(); },
  });
  const atualizarCurva = () => agir<Pleito>("curva", "curva-s", seJa(x => !x.pendencias.some(q => q.codigo === "curva_s")), {
    feito: () => { setPrevia(null); avisar({ titulo: "Curva S atualizada.", texto: p.numero_oficio ?? undefined }); return aoMudar(); },
  });
  // #1046: remove no primeiro clique; o Desfazer (15 s) devolve o anexo, e a recusa aparece no cartao
  const removerAnexo = (id: number, arquivo: string) => {
    const rota = `anexos/${id}`, prazo = prazoDoDesfazer();
    return agir<Pleito>("anexos", `${rota}/remover`, seJa(x => !x.anexos.some(a => a.id === id)), {
      feito: () => { avisar({ titulo: "Anexo removido.", texto: arquivo, ...desfazerAte(prazo, () => void devolverAnexo(id, arquivo, prazo)) }); return aoMudar(); },
    });
  };
  const devolverAnexo = async (id: number, arquivo: string, ate: number) => {
    let relido: unknown;
    setRecusada(null); setSemVolta(null); setVoltando(true);
    await desfazerRegistro({
      oQue: "a remoção do anexo", ate, onde: `${arquivo}, no ${nome}`, medicaoId: null, mostrar: avisar, retirar, feito: { titulo: "Anexo de volta.", texto: arquivo },
      pedir: () => api(`/api/pleitos/${p.id}/anexos/${id}/desfazer-remocao`, { method: "POST" }).catch(e => {
        if (envioReservado(e) && naPagina.current) void aoMudar();       // o aviso do envio retido aparece no cartao
        throw e;
      }),
      jaDesfeito: async () => (await doServidor()).anexos.some(a => a.id === id),
      aoFalhar: (frase, tentar) => { setSemVolta({ frase, tentar: tentar ?? null }); return naPagina.current; },
      aoDesfazer: () => { setSemVolta(null); relido = aoMudar(); return naPagina.current; },
    });
    await relido;                                                 // o cartao so' destrava com a lista ja' relida
    setVoltando(false);
  };
  async function abrirPrevia() {
    setAto("previa"); setRecusada(null); setSemVolta(null);
    try {
      setPrevia(await api<Previa>(`/api/pleitos/${p.id}/previa`, { method: "POST" }));
      setJustificativa(""); setTentou(false);
    } catch (e) { recusar("previa", e); } finally { setAto(null); }
  }
  // o e-mail nao se desfaz: a resposta que se perde espera o servidor dizer se ele saiu
  const enviar = (m: Mensagem) => {
    const leva = JSON.stringify({ ...m, justificativa: justificativa || null });
    const ler = async (): Promise<SituacaoDoEmail> => {
      const x = await doServidor();
      if (x.situacao === "enviado") return x.envio_externo_meio ? "retido" : "saiu";       // registrado por fora: nao saiu agora
      return x.reserva?.ja_saiu ? "retido" : x.envio_reservado_em ? "saindo" : "nao";
    };
    return agir<object>("enviar", "enviar", () => emailSaiu(ler), {
      leva, desistiu: duvida.sinal(), feito: () => { setPrevia(null); setAcabou(true); avisar(emailEnviado("Ofício enviado ao órgão.", m.para)); return aoMudar(); },
    }, () => mandarEmail(() => api<object>(`/api/pleitos/${p.id}/enviar`, { method: "POST", body: leva }), ler));
  };
  const descartar = () => agir<Pleito>("descartar", "descartar", seJa(x => x.situacao === "descartado"), {
    leva: JSON.stringify({ motivo: motivo.trim() }), formulario: true,
    feito: () => { setDescartando(false); setAcabou(true); avisar({ titulo: "Ofício descartado.", texto: p.numero_oficio ?? undefined }); return aoMudar(); },
  });
  // issue #447: a curva S fora dos dados de agora trava o envio e a justificativa nao a libera (so' "Atualizar curva S")
  const curvaBloqueia = previa?.pendencias.find(x => x.codigo === "curva_s");
  const precisaJustificativa = (previa?.pendencias.filter(x => x.codigo !== "curva_s").length ?? 0) > 0;
  const faltaJustificativa = precisaJustificativa && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const erroJustificativa = tentou && faltaJustificativa
    ? `Escreva a justificativa, com pelo menos ${MIN_JUSTIFICATIVA} caracteres.` : undefined;
  // o clique em Enviar chega aqui antes do envio: a justificativa que falta aparece junto do campo, com o foco nele
  function validarAntes(): boolean {
    setTentou(true);
    if (curvaBloqueia) { setRecusada({ ato: "enviar", motivo: curvaBloqueia.mensagem, reserva: null }); return false; }
    if (faltaJustificativa) document.getElementById(`pl-just-${p.id}`)?.focus();
    return !faltaJustificativa;
  }
  const itens = itensDoPleito(p);

  const situacao = p.situacao === "enviado" ? `enviado ${p.enviado_em ? fmtDataPura(p.enviado_em.slice(0, 10)) : ""}`.trim() : p.situacao;
  return (
    <section className="k-cartao" aria-labelledby={`pleito-${p.id}`} id={`oficio-${p.id}`}>
      <CabecaCartao nivel={3} id={`pleito-${p.id}`}
        titulo={<>{p.rotulo}{contexto ? ` (${contexto})` : ""}{p.numero_oficio ? ` · ${p.numero_oficio}` : ""}</>}
        acoes={<span className="k-botao-lista">
          <Selo tom={p.situacao === "enviado" ? "bom" : "neutro"} pequeno>{situacao}</Selo>
          {p.origem === "cadastro" && <Selo pequeno>Antes do sistema</Selo>}
        </span>} />
      <div className="k-pilha k-pilha--4">
        {desfecho && <p className="k-texto k-texto--pequeno k-texto-fraco">{desfecho}</p>}
        {cadeiaDoPleito(p).map((t, i) => <p key={i} className="k-texto k-texto--pequeno k-texto-fraco">{t}</p>)}
        {p.origem === "sistema" && p.situacao !== "enviado" && (<>
          {p.erro_carta && <Aviso tom="ruim" linha papel="alert">{p.erro_carta}</Aviso>}
          {p.reserva && !retidoNaRecusa && avisoRetido(p.reserva)}

          {itens.length > 0 && (
            <div className="k-pilha k-pilha--2">
              <h4 className="k-form__legenda">Anexos</h4>
              <div className="ta-legado">
                <Checklist itens={itens} legenda={`Anexos de ${p.rotulo}`} editavel={editavel} ocupado={ocupado}
                  aoAnexar={(tipo, input) => { const f = escolhido(input); if (f) anexarPeca(tipo, f); }}
                  aoRemover={(id, nome) => void removerAnexo(id, nome)} />
              </div>
              <FichaDoEnvio envio={peca} aoTentar={f => anexarPeca(tipoDaPeca, f)} />
              {recusa("anexos")}
              {semVolta && <RecusaDoDesfazer frase={semVolta.frase} tentar={semVolta.tentar} />}
            </div>
          )}

          {/* issue #272: a previsao por competencia se confere antes de montar a carta */}
          {/* a reiteracao nao traz cronograma (#277): a previsao e' a do pleito reiterado */}
          {editavel && p.tipo === "reajuste" && p.reemissao !== "reiteracao" && (
            <div className="ta-legado"><PleitoPrevisao pleitoId={p.id} dataBase={p.data_base_mes} ciclo={p.ciclo} aoGravar={aoMudar} /></div>
          )}

          <div className="k-pilha k-pilha--2">
            {/* montada a carta, o texto recolhe; montar e baixar ficam fora dele, sempre a' vista */}
            <TextoDaCarta id={`carta-pleito-${p.id}`} valor={corpo} desabilitado={!editavel || ato === "montar"} aoMudar={setCorpo} montada={!!p.nome_documento} />
            {editavel && (
              <div className="k-botao-lista">
                {/* primario so' enquanto a carta nao foi montada: depois dela o passo e' assinar e enviar */}
                <Botao tom={p.nome_documento ? "contorno" : "cheio"} {...botaoDe("montar")} gerundio="Montando…" onClick={() => void montar()}>Montar carta</Botao>
                {p.nome_documento && (
                  <Baixar cara="botao" controle={carta} href={`/api/pleitos/${p.id}/documento`} nome={p.nome_documento}>
                    Baixar{p.montado_paginas ? ` (${contar(p.montado_paginas, "página", "páginas")})` : ""}
                  </Baixar>
                )}
              </div>
            )}
            <FalhaAoBaixar controle={carta} />
            {recusa("montar")}
          </div>

          {p.nome_documento && editavel && (
            <div className="k-campo">
              <span className="k-campo__rotulo">PDF assinado no DocuSign</span>
              <AnexarNaHora envio={assinado} rotulo="Anexar o PDF assinado" desligado={ocupado} aoEscolher={anexarAssinado}>
                {p.assinado_arquivo ? "Trocar o assinado" : "Anexar o assinado"}
              </AnexarNaHora>
              <FichaDoEnvio calada envio={assinado} aoTentar={anexarAssinado} />
              {recusa("assinado")}
            </div>
          )}
          {/* so' a divergencia do assinado aparece; conferido, o selo da situacao basta */}
          {p.conferencia && !p.conferencia.ok && (
            <Aviso tom="alerta" titulo="O assinado não confere com a carta montada">{p.conferencia.avisos.map(a => a.mensagem).join(" · ")}</Aviso>
          )}

          {p.pendencias.length > 0 && (
            <div className="k-pilha k-pilha--2">
              <h4 className="k-form__legenda">O que falta</h4>
              <ListaPendencias itens={p.pendencias} />
              {/* issue #447: a curva S fora dos dados de agora se troca sem montar de novo (a carta assinada fica) */}
              {editavel && p.pendencias.some(x => x.codigo === "curva_s") && (
                <div className="k-botao-lista">
                  <Botao pequeno {...botaoDe("curva")} gerundio="Atualizando…" onClick={() => void atualizarCurva()}>Atualizar curva S</Botao>
                </div>
              )}
              {recusa("curva")}
            </div>
          )}

          {editavel && (
            <div className="k-botao-lista">
              {p.nome_documento && !previa && (
                <Botao tom="cheio" {...botaoDe("previa")} gerundio="Abrindo a prévia…" onClick={() => void abrirPrevia()}>Prévia do e-mail</Botao>
              )}
              <Botao tom="texto" pequeno disabled={ocupado} onClick={() => { setMotivo(""); setRecusada(null); setDescartando(true); }}>Descartar</Botao>
            </div>
          )}
          {recusa("previa")}

          {previa && (
            <div aria-label="Prévia do e-mail" className="ta-legado">
              <ComporEmail key={p.id} ocupado={ato === "enviar"} bloqueado={ocupado} anexos={previa.anexos}
                validarAntes={validarAntes}
                inicial={{ para: previa.para, copia: previa.copia, cco: [], assunto: previa.assunto, corpo: previa.corpo }}
                antes={<>{previa.pendencias.length > 0 && (
                  <>
                  <div className="campo ol-pendencias">
                    {/* issue #447: o motivo vem antes do pedido de justificativa */}
                    <Pendencias itens={previa.pendencias} />
                  </div>
                    {precisaJustificativa && <CaixaJustificativa>
                    <label className="campo__rotulo" htmlFor={`pl-just-${p.id}`}>
                      Justificativa (obrigatória para enviar com pendência)
                    </label>
                    <textarea id={`pl-just-${p.id}`} name="justificativa" autoComplete="off" rows={2} maxLength={2000} value={justificativa}
                      aria-invalid={erroJustificativa ? true : undefined} aria-describedby={erroJustificativa ? `pl-just-${p.id}-erro` : undefined}
                      onChange={e => setJustificativa(e.target.value)} />
                    {/* F-69: a condicao do Enviar aparece no erro do campo, quando o Enviar e' clicado sem ela */}
                    <ErroCampo id={`pl-just-${p.id}-erro`} erro={erroJustificativa} />
                    </CaixaJustificativa>}
                  </>
                )}{recusada?.ato === "enviar" && (
                  // a margem de rolagem: vem para a vista com o Enviar, que esta' logo depois
                  <div ref={respostaDoEnvio} className="k-pilha k-pilha--3" style={{ padding: "var(--k-espaco-3) var(--k-espaco-3) 0", scrollMarginBottom: 96 }}>{recusa("enviar")}</div>
                )}</>}
                aoEnviar={m => void enviar(m)} aoDescartar={() => { setPrevia(null); setRecusada(null); }} />
              {previa.total > previa.limite && (
                <p className="notas__diverge">Anexos passam do limite: {mb(previa.total)} de {mb(previa.limite)} permitidos.</p>
              )}
            </div>
          )}
        </>)}
        {p.situacao === "enviado" && p.envio_justificativa && (
          <Aviso tom="alerta" linha>Enviado com ressalva: {p.envio_justificativa}</Aviso>
        )}
      </div>
      {descartando && (
        <Janela titulo="Descartar este ofício" largura="media" formulario perigo presa={ocupado} aoFechar={fecharDescarte}
          texto={`${p.rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}: o ofício sai da lista de trabalho e o motivo fica no histórico.`}
          pe={<>
            <Botao onClick={fecharDescarte} disabled={ocupado}>Cancelar</Botao>
            <Botao tom="perigo" ocupado={ato === "descartar"} gerundio="Descartando…" disabled={!motivo.trim()} onClick={() => void descartar()}>Descartar o ofício</Botao>
          </>}>
          <Campo rotulo="Motivo" id={`descartar-pleito-${p.id}`} variante="area" obrigatorio>
            <textarea rows={3} maxLength={500} value={motivo} disabled={ocupado} onChange={ev => setMotivo(ev.target.value)} />
          </Campo>
          {recusa("descartar")}
        </Janela>
      )}
    </section>
  );
}

/** O texto da carta no kit (issue #1082): recolhe depois de montada, e reabrir e' escolha de quem vai editar. O "# " no
 *  comeco da linha e' a marca do titulo de secao (carta.py); a ajuda diz isso. */
function TextoDaCarta({ id, valor, desabilitado, aoMudar, montada }: {
  id: string; valor: string; desabilitado: boolean; aoMudar: (v: string) => void; montada: boolean;
}) {
  const [aberta, setAberta] = useState(!montada);
  useEffect(() => { if (montada) setAberta(false); }, [montada]);
  const titulos = /^# /m.test(valor);
  return (
    <details className="ob-recolhe" open={aberta} onToggle={ev => setAberta(ev.currentTarget.open)}>
      <summary id={`${id}-titulo`}>Texto da carta</summary>
      <div className="k-campo k-campo--area">
        <textarea id={id} name={id} className="k-campo__entrada" autoComplete="off" rows={12} value={valor} disabled={desabilitado}
          aria-labelledby={`${id}-titulo`} aria-describedby={titulos ? `${id}-ajuda` : undefined} onChange={e => aoMudar(e.target.value)} />
        {titulos && <p className="k-campo__ajuda" id={`${id}-ajuda`}>A linha que começa com # sai na carta como título de seção, em negrito e sem o #.</p>}
      </div>
    </details>
  );
}

/** "O que falta" do oficio no kit: o nivel vai no selo (forma e palavra), nunca so' na cor (F-46). Certidao e' critico. */
function ListaPendencias({ itens }: { itens: Pendencia[] }) {
  return (
    <ul className="k-lista k-lista--compacta k-lista--sem-fio">
      {itens.map((q, i) => (
        <li key={i} className="k-lista__item">
          <span className="k-lista__textos"><span className="k-lista__titulo">{q.mensagem}</span></span>
          <span className="k-lista__acao">{q.codigo === "certidao" ? <Selo tom="ruim" pequeno>Crítico</Selo> : <Selo tom="alerta" pequeno>Atenção</Selo>}</span>
        </li>
      ))}
    </ul>
  );
}

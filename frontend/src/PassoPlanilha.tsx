import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PODE_SAIR } from "./AndamentoEnvio";
import { api, ApiErro, baixarArquivo, mensagemDeErro, SEM_CONEXAO, semResposta } from "./api";
import { Baixar, BarraDoEnvio, FalhaAoBaixar, FichaDoEnvio, useBaixar, useEnvioDeArquivo } from "./arquivosKit";
import { useAgirLocal } from "./Boletim";
import CampoValor from "./CampoValor";
import { CartasDaMedicao, useCartas, usaCartas, type EstadoCartas } from "./CartasDaMedicao";
import { emailEnviado, envioNaoConfirmado, mandarEmail, motivoDoEnvio, useDuvidaDoEmail, type DuvidaDoEmail, type SituacaoDoEmail } from "./emailAoOrgao";
import { LENDO_AINDA, useValorDaRevisao } from "./leituraPlanilha";
import EmailEnvio, { descartarEmail, useRemetente, type Mensagem } from "./EmailEnvio";
import { brl, fmtQuantidade, fmtTamanho } from "./formato";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import AvisoEnvioRetido, { encerraORetido } from "./AvisoEnvioRetido";
import { envioReservado, podeTerFicadoRetido, type Liberacao, type Reserva } from "./LiberarEnvio";
import type { Agir } from "./MedicaoAtos";
import { Link } from "./Link";
import { esquecerRascunho, parteDoRascunho, rascunhoGuardado, useGuardado, useRascunho } from "./rascunho";
import { ir } from "./rota";
import { JanelaDarBaixa, JanelaLiberarEnvio } from "./MedicaoJanelas";
import {
  Arquivo, Bloco, Botao, BotaoLink, CaixaForm, Campo, CampoRotulo, EsperaLeitura, FeitoEm, Grade, LadoRodape,
  LinhaLista, Lista, NaoFeito, Nota, Pares, Recolhe, Recusa, Rodape, Soltar, Tirar, Traco, type Par,
} from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { desfazerAte, prazoDoDesfazer, useMensagem, useRetirarMensagem } from "./mensagemFlutuante";
import { recusaEm, useNaVista } from "./naVista";
import { AvisoNumeroUsado, useNumeroDaCarta } from "./numeroDaCarta";
import { Aviso, Carregando, Falha, Janela, Selo, Trava } from "./pecasKit";
import { desfazerRegistro, RecusaDoDesfazer, type TentarDesfazer } from "./desfazerRegistro";
import { mesmoArquivo, mesmoOficio, usePedidoConferido } from "./pedidoConferido";
import {
  avisoDoEmail, centavosDoTexto, dataDoEnvio, fatoDaVersao, registrarRevisao, revisaoPendente, rotuloVersao, SAIDA_DO_EMAIL, versaoMaisNova, type AnexoFora,
  type DetalhePlanilha, type EnvioPlanilha, type Versao,
} from "./PlanilhaCarta";
import { anoImpossivel, DATA_MINIMA, fmtData, fmtDataPura, fmtMesExtenso, hojeLocal, mesAtualLocal } from "./tempo";
import { coladoRecusado } from "./valorColado";

// Passo 1 da pagina da medicao, "Planilha e carta", no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js:
// pPlanilha0 e prevista; janelas.js: enviar-sistema e dar-baixa). A planilha registrada e nao enviada e' o passo da vez:
// os pares da versao, o formulario "Registrar envio externo" aberto (data, meio, oficio, processo ou link do SIGA e o
// .eml), "Enviar ao órgão" (a janela de tela cheia do envio pelo sistema: oficio, e-mail montado pela previa do servidor,
// anexos com o medidor e as pendencias, confirmadas numa janela antes de sair) e "Registrar revisão". Embaixo, o conteudo do envio e os
// documentos que o orgao exige. A revisao registrada e nao enviada volta a ser a vez ("… · Versão 2"). Feito, o passo mostra
// os envios. A prevista mostra so' "Iniciar esta medição" (e "Dar baixa" na antiga, para a administracao). As chamadas e as
// regras sao as do CartaoPlanilha (identidade antiga): `medicao_planilhas` e `planilha_envio` no servidor; a tela so'
// mostra o que ele devolve. O registro do envio externo tem "Desfazer" de 15 s na mensagem flutuante.

const ESTADOS_COM_ACAO = ["planilha_gerada", "planilha_enviada"];
const MIN_MOTIVO = 10;               // motivo da revisao (prototipo: "10 caracteres ou mais")
const MEIOS = ["SIGA", "E-mail", "Portal", "Balcão do órgão", "Outro"];

/** O envio com o que o servidor manda a mais no externo (planilha_envio.envios). */
type EnvioDet = EnvioPlanilha & { meio?: string | null; numero_protocolo?: string | null; link_siga?: string | null };
type PecaDet = { id: number; tipo: string; nome: string; tamanho: number; sha256?: string; criado_em?: string | null };
type Previa = { numero_oficio: string; oficio_da_carta?: boolean; versao: number; para: string[]; copia: string[]; assunto: string; corpo: string;
  anexos: { nome: string; tamanho: number; sha256: string }[]; total: number; limite: number;
  pendencias: { codigo: string; mensagem: string }[];
  /** #954: o e-mail anterior da medicao, a que este responde na mesma conversa */
  resposta?: { assunto: string; enviado_em: string } | null };

const tamanho = (t: string) => [...t.trim()].length;
const periodo = (v: { periodo_inicio: string; periodo_fim: string }) => `${fmtDataPura(v.periodo_inicio)} a ${fmtDataPura(v.periodo_fim)}`;
/** "novembro de 2026" */
const competenciaExtenso = (c: string) => (/^\d{4}-\d{2}/.test(c) ? `${fmtMesExtenso(c)} de ${c.slice(0, 4)}` : c);
/** "8ª medição", "8ª medição de projeto", "reajuste da 8ª medição" (dentro de frase) e o artigo dele. */
function nome(m: { numero: number; tipo: string }): string {
  if (m.tipo === "reajuste") return `reajuste da ${m.numero}ª medição`;
  return `${m.numero}ª medição${m.tipo === "projeto" ? " de projeto" : ""}`;
}
const artigo = (m: { tipo: string }) => (m.tipo === "reajuste" ? "o" : "a");
const maiuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const invalido = (erro: string | undefined, id: string) => (erro ? { "aria-invalid": true as const, "aria-describedby": `${id}-erro` } : {});

/** O que o passo recebe da pagina. */
export type PropsPassoPlanilha = {
  /** a medicao da pagina */
  m: Medicao;
  /** le o detalhe dela: na abertura, a mesma leitura da pagina (leituraJunta.ts) */
  lerDetalhe?: (medicaoId: number) => Promise<DetalhePlanilha>;
  contratoId: number;
  /** o titulo da pagina ("7ª medição e reajuste") e a obra ("034/2025 · Restauração da MT-246"), no texto das janelas */
  titulo: string; obra: string;
  /** engenharia e administracao (a diretoria so' le) */
  podeEditar: boolean;
  /** a administracao: "Dar baixa" na prevista antiga */
  admin: boolean;
  /** "Ir ao passo atual (…)" no passo feito, quando a medicao segue aberta */
  atual?: string | null; aoIrAtual?: () => void;
  /** depois de cada gravacao: a pagina le de novo */
  aoMudar: () => void;
  /** a recusa do servidor: a pagina se rele, porque outra pessoa pode ter agido antes */
  aoRecusar?: (e: unknown) => void;
  /** ha' revisao registrada e nao enviada (o espelho espera por ela); null quando a leitura falhou */
  aoRevisaoPendente?: (pendente: boolean | null) => void;
  /** o envio da planilha/carta esta' saindo pelo sistema (ou preso) */
  aoEnvioReservado?: (reservado: boolean) => void;
  /** a recusa do Desfazer quando o passo ja' saiu da tela (a pagina foi para a Analise): a pagina mostra onde estiver */
  aoFalharDesfazer?: (frase: string, tentar?: TentarDesfazer) => boolean;
  /** quantos registros desta medicao foram desfeitos de fora do passo: ele le de novo, sem perder o que se digita */
  desfeitos?: number;
};
const detalheDaMedicao = (id: number) => api<DetalhePlanilha>(`/api/medicoes/${id}`);

export function PassoPlanilha(props: PropsPassoPlanilha) {
  const { m } = props;
  if (m.estado === "prevista") return <Prevista {...props} />;
  return <Registrada {...props} />;
}

// --------------------------------------------------------------------------------------------------------- prevista

/** A medicao prevista no cronograma: so' "Iniciar esta medição" (a Nova medicao abre com o nº, a competencia e o
 *  periodo dela). Na antiga (competencia anterior ao mes corrente), a administracao da' baixa. Com baixa, so' os pares. */
function Prevista({ m, contratoId, titulo, obra, podeEditar, admin, aoMudar }: PropsPassoPlanilha) {
  const { agir, erro, ocupado, limpar } = useAgirLocal(aoMudar);
  const [baixa, setBaixa] = useState(false);
  const comp = competenciaExtenso(m.competencia);
  const pares: Par[] = [["Nº da medição", `${m.numero}ª`], ["Competência", comp]];
  if (m.periodo_inicio && m.periodo_fim) pares.push(["Período", periodo({ periodo_inicio: m.periodo_inicio, periodo_fim: m.periodo_fim })]);

  if (m.baixa_em) {
    return (
      <>
        <Pares itens={pares} />
        <Nota>Medição com baixa: não aparece na Fila de Medições nem na Início. O motivo fica na dica do selo da faixa.</Nota>
      </>
    );
  }
  const antiga = /^\d{4}-\d{2}/.test(m.competencia) && m.competencia.slice(0, 7) < mesAtualLocal();
  const quem = `${maiuscula(artigo(m))} ${nome(m)}`;
  const busca: Record<string, string> = { numero: String(m.numero), competencia: m.competencia.slice(0, 7) };
  if (m.tipo === "projeto") busca.tipo = "projeto";
  const pe = podeEditar ? (
    <>
      {antiga && admin && <Botao onClick={() => { limpar(); setBaixa(true); }}>Dar baixa</Botao>}
      <Link className="k-botao k-botao--cheio" para={{ tela: "nova-medicao", obra: contratoId }} busca={busca}>Iniciar esta medição</Link>
    </>
  ) : undefined;
  return (
    <>
      <CaixaForm titulo={`${maiuscula(nome(m))} prevista no cronograma`} pe={pe}
        lado={antiga ? <Selo tom="alerta">Competência anterior</Selo> : <Selo tom="info">Prevista</Selo>}>
        <Pares itens={pares} />
        {antiga ? (
          <>
            <p className="k-texto">{quem}, prevista no cronograma para <strong>{comp}</strong>, ainda não foi registrada, e essa competência já passou.</p>
            <p className="k-texto k-texto-fraco">Iniciada agora, ela é registrada na Nova medição. Se não houver o que medir nessa competência, a administração dá baixa: a medição deixa a Fila de Medições e a Início.</p>
          </>
        ) : (
          <>
            <p className="k-texto">{quem} está prevista no cronograma para <strong>{comp}</strong>.</p>
            <p className="k-texto k-texto-fraco">A planilha, a carta e o envio externo são registrados juntos na Nova medição, que abre com o nº, a competência e o período desta medição.</p>
          </>
        )}
      </CaixaForm>
      {baixa && <JanelaDarBaixa m={m} titulo={titulo} obra={obra} salvando={ocupado} agir={agir} erro={erro} aoFechar={() => setBaixa(false)} />}
    </>
  );
}

// ------------------------------------------------------------------------------------------------------- registrada

/** Onde se guarda o e-mail escrito na janela que se fecha: um por medicao, tambem quando uma revisao entra antes do envio. */
const chaveDoEmail = (medicaoId: number, complemento = false) => `planilha:${medicaoId}${complemento ? ":complemento" : ""}`;

type Painel = null | "revisao" | "voltar" | "sistema" | "liberar" | "complemento" | "reajuste";

function Registrada({ m, contratoId, titulo, obra, podeEditar, atual, aoIrAtual, aoMudar, aoRevisaoPendente, aoEnvioReservado, aoFalharDesfazer, aoRecusar, desfeitos = 0,
  lerDetalhe = detalheDaMedicao }: PropsPassoPlanilha) {
  const mostrar = useMensagem(), retirar = useRetirarMensagem();
  const [d, setD] = useState<DetalhePlanilha | null>(null);
  const [erroLeitura, setErroLeitura] = useState("");
  const [tentativa, setTentativa] = useState(0);
  const [tentando, setTentando] = useState(false);
  const [painel, setPainel] = useState<Painel>(null);
  const [recusa, setRecusa] = useState("");                 // a recusa do Desfazer (no alto do passo)
  const [tentar, setTentar] = useState<TentarDesfazer | null>(null);       // sem resposta do servidor: tentar de novo
  const [reserva, setReserva] = useState<Reserva | null>(null);
  // #953 (parte B): as cartas que o sistema escreve; lidas de novo com a medicao
  const [cartas, setCartas, relerCartas, leituraCartas] = useCartas(m.id, `${m.estado}-${tentativa}-${desfeitos}`);

  // o mais novo de cada aviso da pagina, sem refazer a leitura quando a pagina troca a funcao
  const avisos = useRef({ aoMudar, aoRevisaoPendente, aoEnvioReservado, aoFalharDesfazer });
  useEffect(() => { avisos.current = { aoMudar, aoRevisaoPendente, aoEnvioReservado, aoFalharDesfazer }; });
  const montado = useRef(true);
  useEffect(() => { montado.current = true; return () => { montado.current = false; }; }, []);

  function avisar(x: DetalhePlanilha) {
    avisos.current.aoRevisaoPendente?.(revisaoPendente(x));
    avisos.current.aoEnvioReservado?.(!!x.envio_planilha?.reserva);
    // saiu, daqui ou por um colega: o e-mail escrito nao tem mais para onde ir
    if (x.estado !== "planilha_gerada" && !revisaoPendente(x)) esquecerRascunho(chaveDoEmail(x.id));
  }
  /** `comJanela`: a releitura com a janela de envio (ou o formulario recusado) aberta. A falha dela nao avisa a pagina, que
   *  trocaria o passo, com o que a pessoa escreveu, pela falha. */
  async function carregar(comJanela = false) {
    try {
      const x = await lerDetalhe(m.id);
      if (!montado.current) return;
      setD(x); setErroLeitura("");
      avisar(x);       // toda releitura certa avisa a pagina, para ela sair de uma falha anterior
    } catch {
      if (montado.current && !comJanela) avisos.current.aoRevisaoPendente?.(null);
    }
  }
  useEffect(() => {
    let vivo = true;
    lerDetalhe(m.id)
      .then(x => { if (vivo) { setD(x); setErroLeitura(""); avisar(x); } })
      .catch(e => { if (vivo) { setErroLeitura(mensagemDeErro(e)); avisos.current.aoRevisaoPendente?.(null); } })
      .finally(() => { if (vivo) setTentando(false); });
    return () => { vivo = false; };
  }, [lerDetalhe, m.id, m.estado, tentativa, desfeitos]);

  /** A recusa do registro do envio ou da revisao, que o formulario ja' mostra: le o passo de novo. Se a releitura tira o
   *  formulario da tela (o colega ja' enviou esta versao), a frase fica no alto do passo. Sem resposta, quem descobre se o registro
   *  entrou e' o formulario, que pergunta ate' o servidor voltar. */
  const [recusaDoForm, setRecusaDoForm] = useState("");
  function recusado(e: unknown) {
    if (semResposta(e)) return;
    setRecusaDoForm(mensagemDeErro(e));
    void carregar(true);            // a releitura que falha nao leva o que se digitou no formulario
    aoRecusar?.(e);
  }

  /** Depois de um ato aceito: le o passo de novo e avisa a pagina. A promessa e' a da leitura do passo. */
  function depois(): Promise<void> {
    setRecusaDoForm("");
    relerCartas();
    avisos.current.aoMudar();
    return carregar();
  }

  // a janela de liberar o envio preso
  const duvida = useDuvidaDoEmail();
  const liberacao = useAgirLocal(() => { duvida.resolvida(); setReserva(null); return depois(); });

  /** O envio retido resolvido de dentro da janela de envio: concluido ou encerrado, ela nao tem mais o que enviar e fecha; so'
   *  liberado, ela fica com o e-mail escrito. */
  function resolvidoNaJanela(concluido?: string) {
    duvida.resolvida(); setReserva(null);
    if (!concluido) { void carregar(true); return; }
    esquecerRascunho(chaveDoEmail(m.id, painel === "complemento"));
    setPainel(null); setRecusa("");
    void depois();
  }

  /** So' liberado, o e-mail pode sair de novo, com o que se escreveu; concluido, ja' foi. */
  const agirLiberar: Agir = (fn, ...resto) => liberacao.agir(async fim => {
    const r = await fn(fim);
    if ((r as Liberacao | null)?.concluido) esquecerRascunho(chaveDoEmail(m.id, d?.envio_planilha.reserva?.tabela === "medicao_complemento_envios"));
    return r;
  }, ...resto);

  // `envioId`: o evento do envio que o registro devolveu; o servidor desfaz esse, e nao um que outra pessoa registrou. `devolver`: traz
  // de volta o e-mail escrito que o registro esqueceu
  const desfazer = (versao: number, ate: number, envioId: number | undefined, devolver: () => void) => desfazerRegistro({
    oQue: "o registro do envio", ate, onde: `${obra}, ${titulo}`, medicaoId: m.id, mostrar, retirar, feito: { titulo: "Registro do envio desfeito." },
    pedir: () => api(`/api/medicoes/${m.id}/planilhas/envio-externo/desfazer`, { method: "POST",
      ...(envioId ? { body: JSON.stringify({ envio_auditoria_id: envioId }) } : {}) }),
    jaDesfeito: async () => !(await api<DetalhePlanilha>(`/api/medicoes/${m.id}`)).envio_planilha.envios.some(e => e.versao === versao),
    aoFalhar: (...falha) => {
      if (!montado.current) return avisos.current.aoFalharDesfazer?.(...falha) ?? false;
      setRecusa(falha[0]); setTentar(falha[1] ?? null);
      return true;
    },
    aoDesfazer: () => {
      devolver();
      if (montado.current) setRecusa("");
      const naTela = montado.current || (avisos.current.aoFalharDesfazer?.("") ?? false);
      void depois();
      return naTela;
    },
  });

  if (!d && erroLeitura) {
    return <Falha aoTentar={() => { setTentando(true); setTentativa(t => t + 1); }} tentando={tentando}>Não foi possível abrir a planilha e carta: {erroLeitura}</Falha>;
  }
  if (!d) return <Carregando rotulo="Carregando a planilha e carta…" />;

  const s = d.envio_planilha;
  const envios = s.envios as EnvioDet[];
  const versoes = [...d.planilhas].sort((a, b) => a.versao - b.versao);
  const vigente = versoes.at(-1);
  // medicao que nao nasceu da planilha/carta (historico, espelho direto): so' a data do envio, se houver
  if (!vigente) {
    if (d.planilha_enviada_em) return <FeitoEm data={fmtDataPura(d.planilha_enviada_em)} atual={atual} aoIrAtual={aoIrAtual} />;
    // #955 (P32): o passo que a medicao passou sem ele (espelho direto): "não feito pelo sistema", aberto para anexo
    if ((d.passos_nao_feitos ?? []).includes(1) || (d.anexos_fora ?? []).length > 0) {
      return <PlanilhaNaoFeita d={d} podeEditar={podeEditar && !!d.pode_anexar_fora} atual={atual} aoIrAtual={aoIrAtual} aoMudar={depois} />;
    }
    return <Traco />;
  }
  const pendente = revisaoPendente(d);
  const vez = d.estado === "planilha_gerada" || pendente;       // a 1a versao ou a revisao ainda por enviar
  const editavel = podeEditar && ESTADOS_COM_ACAO.includes(d.estado);
  // na vez (a 1a versao ou a revisao por enviar), o registro por fora, a carta e os documentos nao esperam o envio pelo
  // sistema estar disponivel: e' a carta por montar que o segura, e o orgao pelo portal so' tem o registro por fora
  const podeEnviar = editavel && s.disponivel;
  const formAberto = editavel && vez;       // o do envio externo, ou o da revisao no lugar dele
  // o nº e' o da carta desta versao: a da revisao por enviar nao leva o da que ja' foi
  const ultimoOficio = envios.filter(e => e.numero_oficio && e.versao === (vigente.volta_a ?? vigente.versao)).at(-1)?.numero_oficio ?? null;

  const conteudo = <ConteudoDoEnvio d={d} vigente={vigente} oficio={ultimoOficio} />;
  // sem a leitura das cartas (e sem uma de antes para mostrar), nao se sabe o nº nem se estao assinadas
  const semCartas = leituraCartas.falhou && cartas === null;
  const falhaDasCartas = <Falha aoTentar={relerCartas} tentando={leituraCartas.tentando}>Não foi possível ler as cartas da medição.</Falha>;
  const blocoCartas = (editar: boolean) => (semCartas ? <Bloco titulo="Cartas">{falhaDasCartas}</Bloco> : usaCartas(cartas) && (
    <CartasDaMedicao e={cartas} editavel={editar}
      aoMudar={(x?: EstadoCartas) => { if (x) setCartas(x); depois(); }} />
  ));
  const tabelaVersoes = versoes.length > 1 && <Versoes d={d} versoes={versoes} />;
  const topo = (
    <>
      {recusa && <RecusaDoDesfazer frase={recusa} tentar={tentar} />}
      {!recusa && recusaDoForm && !formAberto && <Recusa>{recusaDoForm}</Recusa>}
    </>
  );

  // ------------------------------------------------------------------ feito (a vez ja' passou)
  if (!vez) {
    const ultimo = envios.at(-1);
    const data = ultimo ? dataDoEnvio(ultimo) : d.planilha_enviada_em ? fmtDataPura(d.planilha_enviada_em) : "—";
    return (
      <>
        {topo}
        <FeitoEm data={data} atual={atual} aoIrAtual={aoIrAtual} />
        {/* tambem depois do boletim: a versao que ficou retida segura o espelho ate' alguem a resolver */}
        {s.reserva && podeEditar && (
          <Aviso tom="alerta" acoes={<Botao pequeno onClick={() => { liberacao.limpar(); setPainel("liberar"); }}>{s.reserva.ja_saiu ? "Concluir registro" : "Liberar o envio"}</Botao>}>
            {s.reserva.ja_saiu ?? `Envio iniciado e não concluído${s.reserva.reservado_por ? ` por ${s.reserva.reservado_por}` : ""}.`}
          </Aviso>
        )}
        <Bloco titulo="Envios">
          {envios.length === 0 ? <p className="k-texto"><Traco /></p> : <TabelaEnvios envios={envios} />}
          {podeEditar && d.estado === "planilha_enviada" && (
            <Nota>Para corrigir o nº do SIGA, use Análise do órgão › Localização do processo. Nova revisão é registrada em “Registrar solicitação de revisão”, na Análise.</Nota>
          )}
          {/* #966: o reajuste que ficou de fora deste envio ganha planilha/carta e envio proprios, na pagina dele */}
          {podeEditar && m.tipo !== "reajuste" && painel !== "reajuste" && (
            <div><BotaoLink onClick={() => setPainel("reajuste")}>Registrar reajuste atrasado</BotaoLink></div>
          )}
        </Bloco>
        {painel === "reajuste" && (
          <FormReajusteAtrasado m={m} contratoId={contratoId} aoFechar={() => setPainel(null)}
            aoRegistrar={(id, aberto) => {
              mostrar({ titulo: `Reajuste da ${m.numero}ª medição registrado.` });
              if (aberto) ir({ tela: "medicao", obra: contratoId, id }, { forcar: true }); else void depois();
            }} />
        )}
        {tabelaVersoes}
        {conteudo}
        {/* #954: o documento anexado depois do envio sai como complemento, em resposta na mesma conversa */}
        <DocumentosDoOrgao d={d} editavel={editavel && d.estado === "planilha_enviada" && !s.pacote} aoMudar={depois}
          aoComplemento={editavel && s.complemento?.disponivel ? () => setPainel("complemento") : undefined} />
        {painel === "complemento" && (
          <JanelaEnvioSistema m={m} d={d} vigente={vigente} titulo={titulo} obra={obra} complemento aoFechar={() => setPainel(null)}
            recusado={reserva} aoReserva={setReserva} aoReler={() => void carregar(true)} aoResolver={resolvidoNaJanela} duvida={duvida}
            aoEnviado={(_, para, r, aberta) => {
              if (aberta) setPainel(null);
              setRecusa("");
              mostrar(emailEnviado("Complemento enviado ao órgão.", para, r, ondeSaiu(r.na_conversa)));
              depois();
            }} />
        )}
        {s.reserva && painel === "liberar" && (
          <JanelaLiberarEnvio titulo={titulo} obra={obra} salvando={liberacao.ocupado} agir={agirLiberar} erro={liberacao.erro} aoFechar={() => setPainel(null)}
            envios={[{ tabela: s.reserva.tabela ?? "medicao_planilha_envios", id: s.reserva.id, reserva, quem: s.reserva.reservado_por, jaSaiu: s.reserva.ja_saiu, saida: s.reserva.saida }]} />
        )}
      </>
    );
  }

  // ------------------------------------------------------------------ a vez, so' leitura (diretoria)
  const devolucao = s.falha_entrega && (
    <>
      <Aviso tom="alerta">A protocolar. O e-mail para {s.falha_entrega} voltou sem entrega.{podeEditar && (s.falha_endereco !== false
        ? " Corrija o destinatário." : s.endereco_existe
          ? " O endereço existe: a caixa pode estar cheia ou ter recusado a mensagem. Reenvie ou confira com o órgão."
          : " O aviso não diz se o endereço está certo: confira com o órgão antes de reenviar.")}</Aviso>
      <TabelaEnvios envios={envios} />
    </>
  );
  if (!podeEditar) {
    return (
      <>
        {devolucao ?? <EsperaLeitura texto="Aguardando o registro do envio pela engenharia" />}
        <Pares itens={[["Versão", rotuloVersao(vigente.versao)], ["Período", periodo(vigente)], ["Enviada em", <Traco key="t" />]]} />
        {blocoCartas(false)}
        {conteudo}
        {tabelaVersoes}
      </>
    );
  }

  // ------------------------------------------------------------------ a vez
  const registradaEm = `${fmtData(vigente.criado_em)}${vigente.usuario ? ` por ${vigente.usuario}` : ""}`;
  return (
    <>
      {topo}
      {devolucao}
      {d.leitura_planilha?.aviso && <Aviso tom="alerta">{d.leitura_planilha.aviso}</Aviso>}
      {s.reserva && (
        <Aviso tom="alerta" acoes={<Botao pequeno onClick={() => { liberacao.limpar(); setPainel("liberar"); }}>{s.reserva.ja_saiu ? "Concluir registro" : "Liberar o envio"}</Botao>}>
          {s.reserva.ja_saiu ?? `Envio iniciado e não concluído${s.reserva.reservado_por ? ` por ${s.reserva.reservado_por}` : ""}.`}
        </Aviso>
      )}
      {painel === "revisao" ? (
        <>
          <Pares itens={[["Versão vigente", rotuloVersao(vigente.versao)], ["Período", periodo(vigente)], ["Solicitado", brl(vigente.valor_pedido_centavos)]]} />
          <FormRevisao d={d} vigente={vigente} aoFechar={() => setPainel(null)} aoRecusar={recusado}
            aoRegistrar={(versao, aberto) => {
              if (aberto) setPainel(null);
              setRecusa("");
              mostrar({ titulo: `Revisão registrada: ${versao} da ${d.numero}ª medição.`,
                texto: `Falta ${s.carta_montada ? "montar a carta e " : ""}registrar o envio da ${versao} ao órgão.` });
              void depois();
            }} />
        </>
      ) : (
        <>
          <Pares itens={[["Versão", rotuloVersao(vigente.versao)], ["Período", periodo(vigente)], ["Solicitado", brl(vigente.valor_pedido_centavos)],
            ["Registrada em", registradaEm]]} />
          {editavel && (
            <FormEnvioExterno d={d} vigente={vigente} podeEnviar={podeEnviar} pacote={!!s.pacote} pendencias={s.pendencias_pacote ?? []}
              podeRevisar={!s.reserva} pendente={pendente} aoVoltar={() => setPainel("voltar")} motivo={!s.disponivel ? s.motivo : null}
              // com o envio retido, a revisao espera: primeiro se sabe se a versao de agora saiu
              aoRevisar={() => setPainel("revisao")}
              aoSistema={() => { if (semCartas) relerCartas(); setPainel("sistema"); }}
              aoReserva={r => setReserva(r)} aoRecusar={recusado}
              aoRegistrar={(prazo, { envio_auditoria_id: envioId, desfaz, versao_por_enviar: porEnviar, repetida }) => {
                setRecusa(""); duvida.resolvida();
                const devolver = esquecerRascunho(chaveDoEmail(d.id));
                mostrar({ titulo: porEnviar || repetida ? `Envio da ${rotuloVersao(vigente.versao)} registrado.` : "Envio registrado.",
                  texto: porEnviar ? `A ${rotuloVersao(porEnviar)} entrou enquanto esta página estava aberta e ainda precisa ser enviada.`
                    : repetida ? "Ela volta a ser a versão da medição." : undefined,
                  ...(desfaz === false ? {} : desfazerAte(prazo, () => void desfazer(vigente.versao, prazo, envioId, devolver))) });
                return depois();
              }} />
          )}
        </>
      )}
      {blocoCartas(editavel)}
      {conteudo}
      <DocumentosDoOrgao d={d} editavel={editavel} aoMudar={depois} />
      {tabelaVersoes}

      {painel === "voltar" && pendente && (
        <JanelaVoltarAEnviada d={d} vigente={vigente} titulo={titulo} obra={obra} aoFechar={() => setPainel(null)} aoRecusar={recusado}
          aoVoltou={aberta => { if (aberta) setPainel(null); setRecusa(""); void depois(); }} />
      )}
      {painel === "sistema" && (
        <JanelaEnvioSistema m={m} d={d} vigente={vigente} titulo={titulo} obra={obra} aoFechar={() => setPainel(null)}
          cartas={usaCartas(cartas) && cartas.cadastrado ? cartas : null} semCartas={semCartas ? falhaDasCartas : null}
          assinada={vigente.sha256 !== null || !!cartas?.pronta?.assinada}
          recusado={reserva} aoReserva={setReserva} aoReler={() => void carregar(true)} aoResolver={resolvidoNaJanela} duvida={duvida}
          aoEnviado={(oficio, para, r, aberta) => {
            if (aberta) setPainel(null);
            setRecusa("");
            mostrar(emailEnviado("Planilha enviada ao órgão.", para, r, `Ofício ${oficio}. ${ondeSaiu(r.na_conversa)}`.trim()));
            depois();
          }} />
      )}
      {painel === "liberar" && s.reserva && (
        <JanelaLiberarEnvio titulo={titulo} obra={obra} salvando={liberacao.ocupado} agir={agirLiberar} erro={liberacao.erro} aoFechar={() => setPainel(null)}
          envios={[{ tabela: s.reserva.tabela ?? "medicao_planilha_envios", id: s.reserva.id, reserva, quem: s.reserva.reservado_por, jaSaiu: s.reserva.ja_saiu, saida: s.reserva.saida }]} />
      )}
    </>
  );
}

// -------------------------------------------------------------------------------------------- registrar envio externo

/** O registro do envio externo, como o servidor o devolve. `desfaz`: falso no que encerrou o envio retido, que nao tem o Desfazer;
 *  `versao_por_enviar`: a revisao que entrou enquanto a pessoa registrava o envio da versao que via. */
type RegistroDeFora = { envio_auditoria_id?: number; desfaz?: boolean; versao_por_enviar?: number | null;
  /** a versao que entrou, igual a' que se registrou, quando um colega a tinha descartado: a que foi ao orgao volta a valer */
  repetida?: { versao: number } | null };

/** "Registrar envio externo": data (hoje; sem data futura), meio, oficio, processo ou link do SIGA e o .eml. No pe',
 *  "Registrar revisão" (link, sem revisao pendente), o registro (cheio) e "Enviar ao órgão" (contorno, a janela). */
function FormEnvioExterno({ d, vigente, podeEnviar, pacote, pendencias, podeRevisar, pendente, motivo, aoRevisar, aoVoltar, aoSistema, aoReserva, aoRegistrar, aoRecusar }: {
  d: DetalhePlanilha; vigente: Versao; podeEnviar: boolean; podeRevisar: boolean; motivo: string | null;
  /** a vigente e' uma revisao por enviar: ela se corrige (outra versao no lugar) ou se descarta */
  pendente: boolean; aoVoltar: () => void;
  /** #954: o orgao recebe pelo portal: "Baixar pacote" no lugar de "Enviar ao órgão", e o meio comeca em "Portal" */
  pacote: boolean; pendencias: { mensagem: string }[];
  aoRevisar: () => void; aoSistema: () => void; aoReserva: (r: Reserva) => void;
  /** ate' quando se desfaz e o que o servidor devolveu (`RegistroDeFora`); a promessa e' a da leitura que tira o formulario da tela */
  aoRegistrar: (prazo: number, r: RegistroDeFora) => Promise<unknown>;
  /** recusado, o passo se le de novo: a revisao que outra pessoa registrou no meio muda a versao e a saida do envio retido */
  aoRecusar: (e: unknown) => void;
}) {
  const id = useId();
  const [data, setData] = useState(hojeLocal());
  const [meio, setMeio] = useState(pacote ? "Portal" : MEIOS[0]);
  const [oficio, setOficio] = useState("");
  const [processo, setProcesso] = useState("");
  const [eml, setEml] = useState<File | null>(null);
  const [tentou, setTentou] = useState(false);
  // sem o .eml nao ha' arquivo: o botao so' diz "Registrando…"
  const envio = useEnvioDeArquivo({ antes: "Registrando…", depois: eml ? undefined : "Registrando…", oQue: "o envio externo da planilha" });
  // registrado: ate' o passo se ler de novo e tirar o formulario da tela, o segundo clique registraria outra vez
  const [registrado, setRegistrado] = useState(false);
  // um colega descartou esta versao com a pagina aberta: so' se registra depois de a pessoa ler quem, quando e por que
  const [descartada, setDescartada] = useState(false);
  const ocupado = envio.enviando || registrado;
  useRascunho(!registrado && !!(oficio.trim() || processo.trim() || eml));
  const rev = vigente.versao > 1 ? ` · ${rotuloVersao(vigente.versao)}` : "";
  const faltaData = !data ? "Informe a data do envio." : data > hojeLocal() ? "Não aceita data futura." : anoImpossivel(data);
  const erroData = tentou ? faltaData : undefined;
  // o envio desta versao que o sistema nao sabe se saiu: o registro o encerra. O de uma versao anterior se encerra no aviso
  const reservado = d.envio_planilha.reserva;
  const retido = reservado && !reservado.ja_saiu && reservado.saida !== "encerrar" ? reservado : null;
  // antes do periodo medido: provavel engano de data, mas avisa e segue, como na Nova medicao
  const antesDoPeriodo = !faltaData && data < vigente.periodo_inicio
    ? `Antes do início do período, ${fmtDataPura(vigente.periodo_inicio)}. Não impede o registro.` : undefined;

  // a recusa do pacote (nº do ofício que nao se le, medicao que mudou) aparece aqui, e o "Tentar novamente" leva o nº que
  // esta' no campo agora
  const zip = useBaixar();
  const oficioAgora = useRef("");
  useEffect(() => { oficioAgora.current = oficio.trim(); }, [oficio]);
  function baixarPacote() {
    void zip.baixar(p => {
      const q = oficioAgora.current ? `?${new URLSearchParams({ numero_oficio: oficioAgora.current })}` : "";
      return baixarArquivo(`/api/medicoes/${d.id}/envio-planilha/pacote${q}`, "pacote.zip", p);
    }, { nome: "pacote.zip" });
  }

  function registrar() {
    if (registrado) return;
    setTentou(true);
    if (faltaData) { document.getElementById(`${id}-data`)?.focus(); return; }
    const fd = new FormData(), prazo = prazoDoDesfazer();
    fd.append("enviado_em", data);
    fd.append("meio", meio);
    fd.append("versao", String(vigente.versao));        // o envio e' da versao que esta' na tela
    if (oficio.trim()) fd.append("numero_oficio", oficio.trim());
    if (processo.trim()) fd.append("numero_protocolo", processo.trim());
    if (eml) fd.append("eml", eml);
    if (descartada) fd.append("descartada_vista", "true");
    // a resposta que se perdeu, refeita pela leitura: o evento do envio nao vem nela, e o registro que encerrou o envio retido nao se desfaz
    const entrou = async () => {
      const x = await api<DetalhePlanilha>(`/api/medicoes/${d.id}`), ultima = Math.max(...x.planilhas.map(v => v.versao));
      const e = (x.envio_planilha.envios as EnvioDet[]).find(y => y.origem === "externo"
        && y.versao === vigente.versao && y.enviado_em === data && y.meio === meio && (y.link_siga ?? y.numero_protocolo ?? "") === processo.trim()
        && (!oficio.trim() || mesmoOficio(oficio, y.numero_oficio)));          // sem o nº digitado, o servidor poe o da carta assinada
      return e && { desfaz: !retido && !descartada, versao_por_enviar: ultima > vigente.versao && revisaoPendente(x) ? ultima : null,
        repetida: x.planilhas.find(v => v.versao === ultima && v.volta_a === vigente.versao) };
    };
    envio.enviar<RegistroDeFora>(`/api/medicoes/${d.id}/planilhas/envio-externo`, fd, entrou, { formulario: true, feito: async r => {
      setRegistrado(true);
      await aoRegistrar(r.envio_auditoria_id ? prazoDoDesfazer() : prazo, r);
      setRegistrado(false);
    } }).catch((e: unknown) => {                                       // o motivo esta' em envio.erro
      // relido, o passo sairia da tela com o que se digitou: a versao ja' nao seria a da medicao
      if (e instanceof ApiErro && e.corpo?.codigo === "VERSAO_DESCARTADA") { setDescartada(true); return; }
      if (envioReservado(e)) aoReserva(e.corpo);
      aoRecusar(e);
    });
  }

  return (
    <CaixaForm titulo={`Registrar envio externo${rev}`} sub="Envio feito pelo SIGA, por e-mail ou no balcão: registre aqui"
      aoEnviar={registrar}
      pe={(
        <>
          <LadoRodape>{podeRevisar && <span className="k-botao-lista">
            <BotaoLink onClick={aoRevisar}>{pendente ? "Corrigir a revisão" : "Registrar revisão"}</BotaoLink>
            {pendente && <BotaoLink onClick={aoVoltar}>Voltar à versão enviada</BotaoLink>}
          </span>}</LadoRodape>
          <Botao tom="cheio" igual icone="lapis" type="submit" ocupado={ocupado} gerundio={envio.texto}>{descartada ? "Registrar assim mesmo" : `Registrar envio externo${rev}`}</Botao>
          {podeEnviar && <Botao igual icone="correio" disabled={ocupado} onClick={aoSistema}>{!d.envio_planilha.falha_entrega ? "Enviar ao órgão" : d.envio_planilha.falha_endereco === false ? "Reenviar" : "Corrigir e reenviar"}</Botao>}
          {pacote && <Botao igual icone="baixar" disabled={ocupado} ocupado={zip.baixando} gerundio={zip.texto} onClick={baixarPacote}>Baixar pacote</Botao>}
        </>
      )}>
      {retido && <Aviso tom="alerta">{encerraORetido(retido)}</Aviso>}
      <Grade n={4}>
        <Campo rotulo="Data do envio" id={`${id}-data`} obrigatorio erro={erroData} aviso={antesDoPeriodo} ajuda={data === hojeLocal() ? "Hoje; não aceita data futura" : "Não aceita data futura"}>
          <input id={`${id}-data`} name="enviado_em" type="date" className="k-campo__entrada" autoComplete="off" min={DATA_MINIMA} max={hojeLocal()}
            value={data} disabled={ocupado} {...invalido(erroData, `${id}-data`)} onChange={ev => setData(ev.target.value)} />
        </Campo>
        <Campo rotulo="Meio" id={`${id}-meio`} obrigatorio tipo="lista">
          <select id={`${id}-meio`} name="meio" className="k-campo__entrada" value={meio} disabled={ocupado} onChange={ev => setMeio(ev.target.value)}>
            {MEIOS.map(x => <option key={x}>{x}</option>)}
          </select>
        </Campo>
        <Campo rotulo="Nº do ofício" id={`${id}-oficio`}>
          <input id={`${id}-oficio`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40}
            placeholder="Ex.: 301/2026…" value={oficio} disabled={ocupado} onChange={ev => setOficio(ev.target.value)} />
        </Campo>
        <Campo rotulo="Processo ou link do SIGA" id={`${id}-processo`}>
          <input id={`${id}-processo`} name="numero_protocolo" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={300}
            placeholder="nº ou link…" value={processo} disabled={ocupado} onChange={ev => setProcesso(ev.target.value)} />
        </Campo>
        <CampoRotulo rotulo="E-mail enviado (.eml, opcional)" largo>
          {eml
            ? <Arquivo tipo="eml" nome={eml.name} detalhe={fmtTamanho(eml.size)} acoes={<Tirar rotulo={`Tirar ${eml.name}`} desligado={ocupado} aoTirar={() => setEml(null)} />} />
            : <Soltar linha texto="Arraste o .eml do envio" aceitar=".eml,message/rfc822" desligado={ocupado} aoEscolher={a => setEml(a[0] ?? null)} />}
        </CampoRotulo>
      </Grade>
      {pacote && pendencias.length > 0 && (
        <Aviso tom="alerta" titulo="Falta no pacote">{pendencias.map(x => x.mensagem).join(" · ")}</Aviso>
      )}
      {motivo && <Nota>{motivo}</Nota>}
      <FalhaAoBaixar controle={zip} />
      <BarraDoEnvio envio={envio} />
      {envio.erro && <Recusa>{envio.erro}</Recusa>}
    </CaixaForm>
  );
}

/** "Voltar à versão enviada": a revisao registrada por engano sai da vez, com motivo. Nada se apaga: entra uma versao igual a'
 *  que o orgao tem, que nao vai a ele de novo, e a medicao segue para o boletim. */
function JanelaVoltarAEnviada({ d, vigente, titulo, obra, aoFechar, aoVoltou, aoRecusar }: {
  d: DetalhePlanilha; vigente: Versao; titulo: string; obra: string; aoFechar: () => void; aoVoltou: (aberta: boolean) => void; aoRecusar: (e: unknown) => void;
}) {
  const id = useId();
  const conferir = usePedidoConferido(), { agir, erro, ocupado } = useAgirLocal(undefined, aoRecusar);
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  const falta = tamanho(motivo) < MIN_MOTIVO ? `Escreva o motivo, com ${MIN_MOTIVO} caracteres ou mais.` : undefined;
  const qual = rotuloVersao(vigente.versao).toLowerCase();
  async function voltar() {
    setTentou(true);
    if (falta) { document.getElementById(`${id}-motivo`)?.focus(); return; }
    const leva = JSON.stringify({ versao: vigente.versao, motivo: motivo.trim() });
    const entrou = async () => (await api<DetalhePlanilha>(`/api/medicoes/${d.id}`)).planilhas.find(v => v.versao > vigente.versao && !!v.volta_a) ?? null;
    await agir(fim => conferir<unknown>(() => api(`/api/medicoes/${d.id}/planilhas/voltar`, { method: "POST", body: leva }), entrou, { leva, formulario: true,
      recado: () => ({ naoDeu: "A revisão não foi descartada", se: "se a revisão foi descartada", onde: `${obra}, ${titulo}` }), ...fim }),
    `Revisão descartada: a ${qual} não vai ao órgão.`, { depois: aoVoltou });
  }
  return (
    <Janela titulo="Voltar à versão enviada" largura="media" formulario presa={ocupado} aoFechar={aoFechar} texto={`${obra} · ${titulo}`}
      pe={<>
        <Botao disabled={ocupado} onClick={aoFechar}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={`${id}-form`} ocupado={ocupado}>Descartar a revisão</Botao>
      </>}>
      <form id={`${id}-form`} className="k-pilha k-pilha--4" noValidate aria-label="Voltar à versão enviada" onSubmit={ev => { ev.preventDefault(); void voltar(); }}>
        <p className="k-texto">A {qual} não foi ao órgão e deixa de valer. Ela continua na tabela Versões, com o motivo.</p>
        <Campo rotulo="Motivo" id={`${id}-motivo`} obrigatorio tipo="area" erro={tentou ? falta : undefined} ajuda={`${MIN_MOTIVO} caracteres ou mais`}>
          <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" rows={3} maxLength={900} autoFocus value={motivo}
            {...invalido(tentou ? falta : undefined, `${id}-motivo`)} onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------- registrar revisao

/** O que o servidor confere enquanto a pessoa muda o periodo da revisao: os avisos de periodo (os mesmos da 1a versao,
 *  GET /api/contratos/{id}/planilhas/avisos). Aviso nao impede: sem a leitura, nada aparece. */
function useAvisosDoPeriodo(d: DetalhePlanilha, inicio: string): string[] {
  // a leitura guarda de qual inicio ela e': trocado o periodo, o aviso antigo sai antes da leitura nova chegar
  const [lido, setLido] = useState<{ inicio: string; avisos: string[] }>({ inicio: "", avisos: [] });
  // o reajuste com planilha propria cobre o periodo da medicao que ele acompanha: os avisos sao os da serie dela
  const tipo = d.tipo === "reajuste" ? d.tipo_da_principal : d.tipo;
  const valido = !!tipo && /^\d{4}-\d{2}-\d{2}$/.test(inicio) && /^\d{4}-\d{2}$/.test(d.competencia);
  useEffect(() => {
    if (!valido) return;
    let vivo = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ tipo, numero: String(d.numero), competencia: d.competencia, periodo_inicio: inicio });
      api<{ avisos?: string[] }>(`/api/contratos/${d.contrato_id}/planilhas/avisos?${q}`)
        .then(r => { if (vivo) setLido({ inicio, avisos: r?.avisos ?? [] }); })
        .catch(() => { if (vivo) setLido({ inicio, avisos: [] }); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [d.contrato_id, tipo, d.numero, d.competencia, inicio, valido]);
  return valido && lido.inicio === inicio ? lido.avisos : [];
}

/** "Registrar revisão" (a versão seguinte): motivo (10 caracteres ou mais), periodo, valor solicitado, oficio assinado e a
 *  planilha. A mesma chamada do Revisao da identidade antiga: POST /api/medicoes/{id}/planilhas (Form).
 *  #954 (parte D): na obra com o texto da carta cadastrado (`carta_montada`), sem o oficio assinado: a carta da revisao
 *  e' montada no bloco "Cartas", como a da abertura. */
function FormRevisao({ d, vigente, aoFechar, aoRegistrar, aoRecusar }: {
  d: DetalhePlanilha; vigente: Versao; aoFechar: () => void; aoRecusar: (e: unknown) => void;
  aoRegistrar: (versao: string, aberto: boolean) => void;
}) {
  const id = useId();
  const [motivo, setMotivo] = useState("");
  const [inicio, setInicio] = useState(vigente.periodo_inicio);
  const [fim, setFim] = useState(vigente.periodo_fim);
  const [oficio, setOficio] = useState<File | null>(null);
  const [planilha, setPlanilha] = useState<File | null>(null);
  const { valor, setValor, mudou, lendo, nota } = useValorDaRevisao({ contratoId: d.contrato_id, medicaoId: d.id, numero: d.numero, tipo: d.tipo,
    principal: d.pedido_da_principal_centavos, vigente: vigente.valor_pedido_centavos, planilha });
  const [tentou, setTentou] = useState(false);
  const envio = useEnvioDeArquivo({ antes: "Registrando…" });
  const avisos = useAvisosDoPeriodo(d, inicio);
  useRascunho(!!(motivo.trim() || oficio || planilha || mudou || inicio !== vigente.periodo_inicio || fim !== vigente.periodo_fim));
  // a mais nova que a pessoa sabe que existe: a que entrou com o formulario aberto so' conta depois de ela ler o aviso
  const [vista, setVista] = useState(vigente.versao);
  const proxima = rotuloVersao(vista + 1);
  const montada = !!d.envio_planilha.carta_montada;
  const falta = {
    motivo: tamanho(motivo) < MIN_MOTIVO ? `Escreva o motivo da revisão, com ${MIN_MOTIVO} caracteres ou mais.` : undefined,
    inicio: !inicio ? "Informe o início do período." : undefined,
    fim: !fim ? "Informe o fim do período." : undefined,
    valor: !valor ? (lendo ? LENDO_AINDA : "Informe o valor solicitado.") : undefined,
    oficio: !oficio && !montada ? "Anexe a carta de ofício assinada." : undefined,
    planilha: !planilha ? "Anexe a planilha." : undefined,
  };
  const erro = (k: keyof typeof falta) => (tentou ? falta[k] : undefined);
  // a revisao vai com os documentos que ja' estao no pacote; no orgao pelo portal nao ha' e-mail
  const avisoEmail = avisoDoEmail((oficio?.size ?? 0) + (planilha?.size ?? 0) + (planilha ? d.pacote_planilha?.pecas ?? 0 : 0),
    d.envio_planilha.pacote ? null : d.pacote_planilha?.limite);

  function registrar() {
    setTentou(true);
    const primeiro = (Object.keys(falta) as (keyof typeof falta)[]).find(k => falta[k]);
    if (primeiro || !planilha) {
      if (primeiro !== "oficio" && primeiro !== "planilha") document.getElementById(`${id}-${primeiro}`)?.focus();
      return;
    }
    if (coladoRecusado(`${id}-valor`)) return;
    registrarRevisao(envio, d.id, vista, { motivo, inicio, fim, valor, oficio: montada ? null : oficio, planilha }, {
      feito: ({ versao: nova }, aberto) => aoRegistrar(rotuloVersao(nova), aberto),
    }).catch((e: unknown) => {       // o motivo esta' em envio.erro
      const nova = versaoMaisNova(e);
      if (nova) setVista(nova); else aoRecusar(e);
    });
  }

  const arquivo = (f: File | null, tirar: () => void, soltar: ReactNode) => f
    ? <Arquivo tipo={/\.xlsx?$/i.test(f.name) ? "xls" : "pdf"} nome={f.name} detalhe={fmtTamanho(f.size)}
        acoes={<Tirar rotulo={`Tirar ${f.name}`} desligado={envio.enviando} aoTirar={tirar} />} />
    : soltar;

  return (
    <CaixaForm titulo="Registrar revisão" id="form-revisao" rotulo={`Registrar revisão ${proxima}`}
      sub={`A nova versão passa a ser a ${proxima}, e o envio dela é registrado em seguida, neste mesmo passo`}
      aoEnviar={registrar}
      pe={(
        <>
          <Botao disabled={envio.enviando} onClick={aoFechar}>Cancelar</Botao>
          <Botao tom="cheio" type="submit" ocupado={envio.enviando} gerundio={envio.texto}>{vista > vigente.versao ? `Registrar como ${proxima}` : "Registrar revisão"}</Botao>
        </>
      )}>
      <Trava fechada={envio.enviando}><Grade n={2}>
        <Campo rotulo="Motivo" id={`${id}-motivo`} obrigatorio largo tipo="area" erro={erro("motivo")} ajuda="10 caracteres ou mais; aparece na tabela Versões">
          <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" maxLength={1000} autoFocus value={motivo}
            placeholder="Alterações solicitadas pelo órgão…" {...invalido(erro("motivo"), `${id}-motivo`)} onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
        <Campo rotulo="Período de" id={`${id}-inicio`} obrigatorio erro={erro("inicio")}>
          <input id={`${id}-inicio`} name="periodo_inicio" type="date" className="k-campo__entrada" autoComplete="off" value={inicio}
            {...invalido(erro("inicio"), `${id}-inicio`)} onChange={ev => setInicio(ev.target.value)} />
        </Campo>
        <Campo rotulo="até" id={`${id}-fim`} obrigatorio erro={erro("fim")}>
          <input id={`${id}-fim`} name="periodo_fim" type="date" className="k-campo__entrada" autoComplete="off" value={fim}
            {...invalido(erro("fim"), `${id}-fim`)} onChange={ev => setFim(ev.target.value)} />
        </Campo>
        <Campo rotulo="Valor solicitado" id={`${id}-valor`} obrigatorio erro={erro("valor")} ajuda={nota?.tipo === "ajuda" ? nota.texto : undefined}>
          <CampoValor id={`${id}-valor`} name="valor" className="k-campo__entrada k-num" required value={valor} onChange={setValor} />
        </Campo>
        {!montada && (
          <CampoRotulo rotulo="Carta de Ofício assinada (PDF)" obrigatorio largo erro={erro("oficio")}>
            {arquivo(oficio, () => setOficio(null),
              <Soltar linha texto="Arraste a carta" aceitar="application/pdf,.pdf" erro={!!erro("oficio")} desligado={envio.enviando} aoEscolher={a => setOficio(a[0] ?? null)} />)}
          </CampoRotulo>
        )}
        <CampoRotulo rotulo="Planilha (xlsx ou PDF)" obrigatorio largo erro={erro("planilha")}>
          {arquivo(planilha, () => setPlanilha(null),
            <Soltar linha texto="Arraste a planilha" aceitar=".xlsx,.pdf,application/pdf" erro={!!erro("planilha")} desligado={envio.enviando} aoEscolher={a => setPlanilha(a[0] ?? null)} />)}
        </CampoRotulo>
      </Grade></Trava>
      {nota?.tipo === "aviso" && <div role="status"><Aviso tom="alerta" linha>{nota.texto}</Aviso></div>}
      {avisos.length > 0 && <div className="k-pilha k-pilha--2" role="status">{avisos.map(a => <Aviso key={a} tom="alerta" linha>{a}</Aviso>)}</div>}
      {avisoEmail && <Aviso tom="alerta" papel="status">{avisoEmail} Não impede o registro.</Aviso>}
      <BarraDoEnvio envio={envio} />
      {envio.erro && <Recusa>{envio.erro}</Recusa>}
    </CaixaForm>
  );
}

/** #966 (decisao do dono de 16/12/2026: carta e envio pelo sistema): o reajuste de uma medicao cuja planilha/carta ja'
 *  saiu sem ele. Valor (com sinal), data-base (so' quando a obra tem duas) e a planilha de reajuste (.xlsx). O servidor
 *  cria (ou usa a prevista de) a medicao de reajuste com a versao 1 da planilha/carta; a carta do reajuste e o envio
 *  ficam no passo "Planilha e carta" da pagina dela, para onde a tela segue. */
function FormReajusteAtrasado({ m, contratoId, aoFechar, aoRegistrar }: {
  m: Medicao; contratoId: number; aoFechar: () => void; aoRegistrar: (medicaoId: number, aberto: boolean) => void;
}) {
  const id = useId();
  const [valor, setValor] = useState("");
  const [base, setBase] = useState("");
  const [planilha, setPlanilha] = useState<File | null>(null);
  const [tentou, setTentou] = useState(false);
  const envio = useEnvioDeArquivo({ antes: "Registrando…" });
  useRascunho(!!(valor || planilha));
  const falta = {
    valor: !valor ? "Informe o valor do reajuste." : undefined,
    planilha: !planilha ? "Anexe a planilha de reajuste." : undefined,
  };
  const erro = (k: keyof typeof falta) => (tentou ? falta[k] : undefined);

  function registrar() {
    setTentou(true);
    if (falta.valor) { document.getElementById(`${id}-valor`)?.focus(); return; }
    if (coladoRecusado(`${id}-valor`) || !planilha) return;
    const fd = new FormData();
    fd.append("valor", valor);
    if (base) fd.append("data_base_mes", base);
    fd.append("planilha", planilha);
    // a medicao de reajuste pode ser a de outro registro: a versao 1 dela diz de quem e'
    const entrou = async () => {
      const x = (await api<Medicao[]>(`/api/contratos/${contratoId}/medicoes`)).find(y => y.tipo === "reajuste" && y.numero === m.numero
        && y.competencia === m.competencia && (!base || y.data_base_mes === base));
      const v = x && (await api<DetalhePlanilha>(`/api/medicoes/${x.id}`)).planilhas.find(y => y.versao === 1);
      return v && v.valor_pedido_centavos === centavosDoTexto(valor) && await mesmoArquivo(planilha, { sha256: v.sha256_planilha ?? null }) ? { medicao_id: x.id } : null;
    };
    void envio.enviar<{ medicao_id: number }>(`/api/medicoes/${m.id}/reajuste-atrasado`, fd, entrou,
      { formulario: true, feito: (r, aberto) => aoRegistrar(r.medicao_id, aberto) });       // o motivo da recusa esta' em envio.erro
  }

  return (
    <CaixaForm titulo="Registrar reajuste atrasado" id="form-reajuste-atrasado" rotulo="Registrar reajuste atrasado"
      sub={`O reajuste da ${m.numero}ª medição sai com planilha, carta e e-mail próprios, na página dele`}
      aoEnviar={registrar}
      pe={(
        <>
          <Botao disabled={envio.enviando} onClick={aoFechar}>Cancelar</Botao>
          <Botao tom="cheio" type="submit" ocupado={envio.enviando} gerundio={envio.texto}>Registrar reajuste</Botao>
        </>
      )}>
      <Trava fechada={envio.enviando}><Grade n={2}>
        <Campo rotulo="Valor do reajuste" id={`${id}-valor`} obrigatorio erro={erro("valor")}>
          <CampoValor id={`${id}-valor`} name="valor" className="k-campo__entrada k-num" required autoFocus value={valor} onChange={setValor} />
        </Campo>
        <Campo rotulo="Data-base" id={`${id}-base`} ajuda="Só quando a obra tem mais de uma data-base">
          <input id={`${id}-base`} name="data_base_mes" type="month" className="k-campo__entrada" autoComplete="off" value={base}
            onChange={ev => setBase(ev.target.value)} />
        </Campo>
        <CampoRotulo rotulo="Planilha de reajuste (xlsx)" obrigatorio largo erro={erro("planilha")}>
          {planilha
            ? <Arquivo tipo="xls" nome={planilha.name} detalhe={fmtTamanho(planilha.size)}
                acoes={<Tirar rotulo={`Tirar ${planilha.name}`} desligado={envio.enviando} aoTirar={() => setPlanilha(null)} />} />
            : <Soltar linha texto="Arraste a planilha de reajuste" aceitar=".xlsx" erro={!!erro("planilha")} desligado={envio.enviando}
                aoEscolher={a => setPlanilha(a[0] ?? null)} />}
        </CampoRotulo>
      </Grade></Trava>
      <BarraDoEnvio envio={envio} />
      {envio.erro && <Recusa>{envio.erro}</Recusa>}
    </CaixaForm>
  );
}

// ------------------------------------------------------------------------------------------------ conteudo e documentos

const baixar = (href: string, nome: string, rotulo = `Baixar ${nome}`) => <Baixar icone href={href} nome={nome} aria-label={rotulo}>Baixar</Baixar>;

/** "Conteúdo do envio ao órgão": a carta assinada e a planilha da versao vigente, com Baixar. */
function ConteudoDoEnvio({ d, vigente, oficio }: { d: DetalhePlanilha; vigente: Versao; oficio: string | null }) {
  const pacote = d.pacote_planilha ?? null;
  const carta = `Carta${oficio ? ` ${oficio}` : ""} assinada`;
  const planilha = `Planilha da ${d.numero}ª medição · ${rotuloVersao(vigente.versao).toLowerCase()}`;
  return (
    <Bloco titulo="Conteúdo do envio ao órgão">
      <div className="k-pilha k-pilha--2">
        {vigente.sha256 !== null && (
          <Arquivo tipo="pdf" nome={carta} detalhe={pacote?.carta != null ? `PDF · ${fmtTamanho(pacote.carta)}` : "PDF"}
            acoes={baixar(`/api/medicoes/${d.id}/planilhas/${vigente.id}/oficio`, carta)} />
        )}
        <Arquivo tipo="xls" nome={planilha} detalhe={pacote?.planilha != null ? fmtTamanho(pacote.planilha) : undefined}
          acoes={baixar(`/api/medicoes/${d.id}/planilhas/${vigente.id}/planilha`, planilha)} />
        {d.carta_reajuste && (
          <Arquivo tipo="pdf" nome={`Carta do reajuste · ${d.carta_reajuste.nome}`} detalhe={`PDF · ${fmtTamanho(d.carta_reajuste.tamanho)}`}
            acoes={baixar(`/api/medicoes/${d.id}/planilha-arquivos/${d.carta_reajuste.id}`, d.carta_reajuste.nome, "Baixar a carta do reajuste")} />
        )}
      </div>
    </Bloco>
  );
}

/** "Documentos que o órgão exige": o selo "N de M" (as exigidas prontas; a opcional nao conta), os anexados (com o X
 *  enquanto se edita), o que vai no oficio assinado e os que faltam, com Anexar. Mesmas chamadas do Checklist antigo. */
function DocumentosDoOrgao({ d, editavel, aoMudar, aoComplemento }: {
  d: DetalhePlanilha; editavel: boolean; aoMudar: () => unknown;
  /** #954: ha' documento novo depois do envio: "Enviar complemento" abre a janela */
  aoComplemento?: () => void;
}) {
  const mostrar = useMensagem();
  const entrada = useRef<HTMLInputElement>(null);
  const tipoAlvo = useRef("");
  const tipoDaFicha = useRef("");            // o documento do arquivo da ficha: "Tentar novamente" o manda para o mesmo
  const envio = useEnvioDeArquivo();
  useNaVista(!!envio.aVista || envio.erro, () => entrada.current?.nextElementSibling);       // a ficha, logo depois do campo de arquivo
  const conferir = usePedidoConferido(), { agir, erro: recusa, ocupado, limpar } = useAgirLocal();
  const s = d.envio_planilha;
  const pecas = s.pecas as PecaDet[];
  const lerPecas = async () => (await api<DetalhePlanilha>(`/api/medicoes/${d.id}`)).envio_planilha.pecas as PecaDet[];
  const itens = s.pecas_do_orgao.map(p => {
    const arquivos = pecas.filter(x => x.tipo === p.tipo);
    // a peca que vai no oficio assinado nao se anexa (o servidor recusa); a anexada antes da marca nao vai no e-mail,
    // mas ainda se remove. #953 (Q10): onde o sistema monta a carta, ela se anexa em PDF e entra no PDF montado; a que
    // e' a propria planilha impressa (`na_planilha`) vem no PDF da planilha
    const fixa = p.no_oficio && (!s.carta_montada || p.na_planilha);
    const situacao = fixa ? "no_oficio" : arquivos.length > 0 ? "anexada" : p.exigida ? "falta" : "opcional";
    return { ...p, arquivos, situacao };
  });
  if (itens.length === 0 || (!editavel && !itens.some(i => i.arquivos.length > 0 || i.situacao === "no_oficio"))) return null;
  const pedidas = itens.filter(i => i.exigida);
  const prontas = pedidas.filter(i => i.situacao === "anexada" || i.situacao === "no_oficio");

  function anexar(arquivo: File | undefined, tipo: string) {
    if (!arquivo || !tipo) return;
    tipoDaFicha.current = tipo;
    const fd = new FormData();
    fd.append("tipo", tipo);
    fd.append("arquivo", arquivo);
    limpar();
    void envio.enviar<unknown>(`/api/medicoes/${d.id}/envio-planilha/pecas`, fd, async () => {
      for (const x of await lerPecas()) if (x.tipo === tipo && !pecas.some(y => y.id === x.id) && await mesmoArquivo(arquivo, x)) return x;
      return null;
    }, { feito: () => { mostrar({ titulo: "Documento anexado." }); return aoMudar(); } });       // o motivo da recusa esta' na ficha
  }
  const remover = (a: PecaDet) => agir(fim => conferir<unknown>(() => api(`/api/medicoes/${d.id}/envio-planilha/pecas/${a.id}/remover`, { method: "POST", body: "{}" }),
    async () => !(await lerPecas()).some(x => x.id === a.id),
    { ato: String(a.id), recado: () => ({ naoDeu: "Não foi possível remover o documento", se: "se o documento foi removido", onde: a.nome }), ...fim }),
  "Documento removido.", { depois: aoMudar });
  const parado = ocupado || envio.enviando;
  const botaoAnexar = (tipo: string, rotulo: string) => editavel && (
    <Botao pequeno aria-disabled={parado} aria-label={`Anexar ${rotulo}`} onClick={() => { tipoAlvo.current = tipo; entrada.current?.click(); }}>Anexar</Botao>
  );

  return (
    <Bloco titulo="Documentos que o órgão exige"
      lado={pedidas.length > 0 ? <Selo tom={prontas.length === pedidas.length ? "bom" : "alerta"}>{`${prontas.length} de ${pedidas.length}`}</Selo> : undefined}>
      <Lista>
        {itens.map(i => {
          let icone: NomeIconeKit = "feito", apoio: ReactNode, acao: ReactNode = null;
          if (i.situacao === "no_oficio") apoio = i.na_planilha && s.carta_montada ? "incluída no PDF da planilha" : "incluída no ofício";
          else if (i.situacao === "anexada") {
            apoio = i.arquivos.map(a => `${a.nome} · ${fmtTamanho(a.tamanho)}${a.criado_em ? ` · anexado em ${fmtData(a.criado_em)}` : ""}`).join("; ");
          } else if (i.situacao === "falta") { icone = "erro"; apoio = <Selo tom="alerta" pequeno>faltando</Selo>; acao = botaoAnexar(i.tipo, i.rotulo); }
          else { icone = "arquivo"; apoio = "opcional"; acao = botaoAnexar(i.tipo, i.rotulo); }
          // o anexado antes da marca "no ofício" ainda se remove
          const tirar = editavel && i.arquivos.length > 0 && i.arquivos.map(a => (
            <Tirar key={a.id} rotulo={`Remover ${a.nome}`} desligado={parado} aoTirar={() => void remover(a)} />
          ));
          return <LinhaLista key={i.tipo} icone={icone} titulo={i.rotulo} apoio={apoio} acao={acao || tirar || undefined} />;
        })}
      </Lista>
      {editavel && <input ref={entrada} type="file" hidden accept=".xlsx,application/pdf" onChange={ev => { anexar(ev.target.files?.[0], tipoAlvo.current); ev.target.value = ""; }} />}
      {editavel && <FichaDoEnvio envio={envio} aoTentar={f => anexar(f, tipoDaFicha.current)} />}
      {aoComplemento && (
        <div className="k-botao-lista">
          <Botao icone="correio" aria-disabled={parado} onClick={aoComplemento}>Enviar complemento</Botao>
          <span className="k-texto k-texto--apoio">{(s.complemento?.documentos ?? []).join(", ")}</span>
        </div>
      )}
      {recusa && <Recusa>{recusa}</Recusa>}
    </Bloco>
  );
}

// --------------------------------------------------------------------------------------------------- envios e versoes

/** A tabela "Envios" do passo feito (Versao, Enviada em, Meio, Oficio, Processo/SIGA, .eml e o selo), da mais nova para a
 *  mais antiga; vira um bloco por linha na tela estreita. */
function TabelaEnvios({ envios }: { envios: EnvioDet[] }) {
  const linhas = [...envios].reverse();
  return (
    <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
      <table className="k-tabela k-tabela--compacta k-tabela--blocos" aria-label="Envios da planilha e carta">
        <thead className="k-tabela__cabeca"><tr>
          <th scope="col">Versão</th><th scope="col">Enviada em</th><th scope="col">Meio</th><th scope="col">Ofício</th>
          <th scope="col">Processo/SIGA</th><th scope="col">.eml</th><th scope="col"><span className="k-so-leitor">Situação</span></th>
        </tr></thead>
        <tbody>
          {linhas.map(e => {
            const sistema = e.origem !== "externo";
            const processo = e.link_siga
              ? <a className="k-link" href={e.link_siga} target="_blank" rel="noreferrer">{e.numero_protocolo || "Abrir no SIGA"}</a>
              : e.numero_protocolo || <Traco />;
            return (
              <tr key={`${e.origem}-${e.versao}-${e.envio_id ?? e.enviado_em}`} className="k-tabela__linha">
                <th scope="row"><span className="k-tabela__titulo">{rotuloVersao(e.versao)}</span></th>
                <td data-rotulo="Enviada em">{dataDoEnvio(e)}</td>
                <td data-rotulo="Meio">{sistema ? "E-mail pelo sistema" : e.meio || <Traco />}</td>
                <td data-rotulo="Ofício">{e.numero_oficio || <Traco />}</td>
                <td data-rotulo="Processo/SIGA">{processo}</td>
                <td data-rotulo=".eml"><Traco /></td>
                <td><Selo>{e.nao_entregue ? "Não entregue" : sistema ? "Pelo sistema" : "Fora do sistema"}</Selo></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div></div>
  );
}

/** A tabela "Versões" (da mais nova para a 1a), cada uma com o fato que o sistema sabe dela (#954, P31), e a
 *  comparacao entre duas versoes quaisquer (P35). */
function Versoes({ d, versoes }: { d: DetalhePlanilha; versoes: Versao[] }) {
  return (
    <Bloco titulo="Versões">
      <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta" aria-label="Versões da planilha e carta">
          <thead className="k-tabela__cabeca"><tr>
            <th scope="col">Versão</th><th scope="col">Origem</th><th scope="col">Período</th>
            <th scope="col" className="k-tabela__num">Total</th><th scope="col">Motivo</th><th scope="col">Ofício e planilha</th>
          </tr></thead>
          <tbody>
            {[...versoes].reverse().map(v => (
              <tr key={v.id} className="k-tabela__linha">
                <th scope="row"><span className="k-tabela__titulo">{rotuloVersao(v.versao)}</span></th>
                <td>{fatoDaVersao(v) ?? <Traco />}</td>
                <td>{periodo(v)}</td>
                <td className="k-tabela__num">{brl(v.valor_pedido_centavos)}</td>
                <td>{v.motivo || <Traco />}</td>
                <td>
                  {/* sem a carta: a obra sem o passo da planilha (#953) e a versao recebida do orgao (#954) */}
                  {v.sha256 !== null && <><Baixar href={`/api/medicoes/${d.id}/planilhas/${v.id}/oficio`} nome={`Ofício da ${rotuloVersao(v.versao).toLowerCase()}`}>Ofício</Baixar>{" · "}</>}
                  <Baixar href={`/api/medicoes/${d.id}/planilhas/${v.id}/planilha`} nome={`Planilha da ${rotuloVersao(v.versao).toLowerCase()}`}>Planilha</Baixar>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></div>
      <Comparar medicaoId={d.id} versoes={versoes} />
    </Bloco>
  );
}

type ItemMudou = { codigo: string; discriminacao: string; unidade: string | null; situacao: "alterado" | "incluido" | "retirado";
  quantidade_de: string | null; quantidade_para: string | null; valor_de_centavos: number | null; valor_para_centavos: number | null;
  diferenca_centavos: number };
/** Um total lido pelo leitor da abertura; `valor_centavos` null = nao lido, com o motivo. */
type TotalLido = { valor_centavos: number | null; motivo: string | null };
type PonteVersao = { versao: number; planilha_id: number; total_centavos?: number; medicao?: TotalLido; reajuste?: TotalLido };
/** Resposta de `GET /api/medicoes/{id}/planilhas/comparacao` (#610 e #954); a tela so' mostra, nao calcula. */
type Comparacao =
  | { comparavel: true; estrutura_mudou?: boolean; de: PonteVersao; para: PonteVersao; diferenca_centavos: number; itens: ItemMudou[] }
  | { comparavel: false; estrutura_mudou?: boolean; mensagem: string; de: PonteVersao; para: PonteVersao };
const ROTULO_SITUACAO: Record<string, string> = { incluido: "Incluído", retirado: "Retirado" };
const valorComSinal = (c: number) => (c < 0 ? <span className="k-num k-num--negativo">{brl(c)}</span> : brl(c));

/** O total lido, ou "Não lido" com o motivo no title (o leitor diz por que ficou vazio). */
function Lido({ t }: { t?: TotalLido }) {
  if (t?.valor_centavos != null) return <>{brl(t.valor_centavos)}</>;
  return <span title={t?.motivo ?? undefined}>Não lido</span>;
}

/** "Comparar versões", recolhido: duas versoes quaisquer (a penultima e a ultima de partida); os totais de medicao e
 *  de reajuste do leitor sempre; item a item so' no modelo conhecido; "a estrutura mudou" quando as abas mudam de
 *  tamanho. */
function Comparar({ medicaoId, versoes }: { medicaoId: number; versoes: Versao[] }) {
  const id = useId();
  const numeros = versoes.map(v => v.versao);
  const ultima = numeros[numeros.length - 1];
  const [de, setDe] = useState(numeros[numeros.length - 2]);
  const [para, setPara] = useState(ultima);
  // com uma versao nova, a comparacao volta a' penultima e a' ultima
  const [ultimaVista, setUltimaVista] = useState(ultima);
  if (ultimaVista !== ultima) { setUltimaVista(ultima); setDe(numeros[numeros.length - 2]); setPara(ultima); }
  const chave = `${de}-${para}`;
  const [lida, setLida] = useState<{ chave: string; c: Comparacao | null; erro?: string } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [tentando, setTentando] = useState(false);
  useEffect(() => {
    if (de === para) return;
    let vivo = true;
    api<Comparacao>(`/api/medicoes/${medicaoId}/planilhas/comparacao?de=${de}&para=${para}`)
      .then(x => { if (vivo) setLida({ chave, c: x && typeof x.comparavel === "boolean" ? x : null }); })
      .catch(e => { if (vivo) setLida({ chave, c: null, erro: mensagemDeErro(e) }); })
      .finally(() => { if (vivo) setTentando(false); });
    return () => { vivo = false; };
  }, [medicaoId, de, para, chave, tentativa]);
  const atual = lida?.chave === chave ? lida : null;
  const c = atual?.c;
  const escolha = (rotulo: string, valor: number, mudar: (n: number) => void, sufixo: string) => (
    <Campo rotulo={rotulo} id={`${id}-${sufixo}`} tipo="lista">
      <select id={`${id}-${sufixo}`} className="k-campo__entrada" value={valor} onChange={ev => mudar(Number(ev.target.value))}>
        {numeros.map(n => <option key={n} value={n}>{rotuloVersao(n)}</option>)}
      </select>
    </Campo>
  );
  const rde = rotuloVersao(de), rpara = rotuloVersao(para);
  const diferenca = (a?: TotalLido, b?: TotalLido) => (a?.valor_centavos != null && b?.valor_centavos != null
    ? valorComSinal(b.valor_centavos - a.valor_centavos) : <Traco />);
  return (
    <Recolhe titulo="Comparar versões">
      <Grade n={2}>
        {escolha("De", de, setDe, "de")}
        {escolha("Para", para, setPara, "para")}
      </Grade>
      {de === para && <Nota>Escolha duas versões diferentes</Nota>}
      {de !== para && !atual && <Carregando rotulo="Comparando as versões…" />}
      {de !== para && atual?.erro && (
        <Falha aoTentar={() => { setTentando(true); setTentativa(t => t + 1); }} tentando={tentando}>Não foi possível comparar as versões: {atual.erro}</Falha>
      )}
      {de !== para && c && (
        <>
          <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--compacta" aria-label={`Totais da ${rde.toLowerCase()} e da ${rpara.toLowerCase()}`}>
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Total</th><th scope="col" className="k-tabela__num">{rde}</th>
                <th scope="col" className="k-tabela__num">{rpara}</th><th scope="col" className="k-tabela__num">Diferença</th>
              </tr></thead>
              <tbody>
                <tr className="k-tabela__linha"><th scope="row">Medição</th>
                  <td className="k-tabela__num"><Lido t={c.de.medicao} /></td><td className="k-tabela__num"><Lido t={c.para.medicao} /></td>
                  <td className="k-tabela__num">{diferenca(c.de.medicao, c.para.medicao)}</td></tr>
                <tr className="k-tabela__linha"><th scope="row">Reajuste</th>
                  <td className="k-tabela__num"><Lido t={c.de.reajuste} /></td><td className="k-tabela__num"><Lido t={c.para.reajuste} /></td>
                  <td className="k-tabela__num">{diferenca(c.de.reajuste, c.para.reajuste)}</td></tr>
              </tbody>
            </table>
          </div></div>
          {!c.comparavel && (
            <Aviso tom="alerta" acoes={<>
              <Baixar href={`/api/medicoes/${medicaoId}/planilhas/${c.de.planilha_id}/planilha`} nome={`Planilha da ${rde.toLowerCase()}`}>Planilha da {rde.toLowerCase()}</Baixar>
              <Baixar href={`/api/medicoes/${medicaoId}/planilhas/${c.para.planilha_id}/planilha`} nome={`Planilha da ${rpara.toLowerCase()}`}>Planilha da {rpara.toLowerCase()}</Baixar>
            </>}>{c.mensagem}</Aviso>
          )}
          {c.comparavel && c.itens.length === 0 && <Nota>A planilha da {rpara.toLowerCase()} tem os mesmos itens e valores da {rde.toLowerCase()}</Nota>}
          {c.comparavel && c.itens.length > 0 && (
            <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta" aria-label={`Alterações da ${rde.toLowerCase()} para a ${rpara.toLowerCase()}`}>
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Item</th><th scope="col">Unidade</th><th scope="col" className="k-tabela__num">Quantidade de → para</th>
                  <th scope="col" className="k-tabela__num">Valor de → para</th><th scope="col" className="k-tabela__num">Diferença</th>
                </tr></thead>
                <tbody>
                  {c.itens.map((i, n) => (
                    <tr key={`${i.codigo}-${n}`} className="k-tabela__linha">
                      <td>{i.codigo} {i.discriminacao}{ROTULO_SITUACAO[i.situacao] && <> <Selo pequeno>{ROTULO_SITUACAO[i.situacao]}</Selo></>}</td>
                      <td>{i.unidade || <Traco />}</td>
                      <td className="k-tabela__num">{fmtQuantidade(i.quantidade_de)} → {fmtQuantidade(i.quantidade_para)}</td>
                      <td className="k-tabela__num">{brl(i.valor_de_centavos)} → {brl(i.valor_para_centavos)}</td>
                      <td className="k-tabela__num">{valorComSinal(i.diferenca_centavos)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="k-tabela__pe">
                  <tr><th scope="row" colSpan={4}>Soma dos itens da {rde.toLowerCase()}</th><td className="k-tabela__num">{brl(c.de.total_centavos ?? null)}</td></tr>
                  <tr><th scope="row" colSpan={4}>Soma dos itens da {rpara.toLowerCase()}</th><td className="k-tabela__num">{brl(c.para.total_centavos ?? null)}</td></tr>
                  <tr><th scope="row" colSpan={4}>Diferença</th><td className="k-tabela__num">{valorComSinal(c.diferenca_centavos)}</td></tr>
                </tfoot>
              </table>
            </div></div>
          )}
        </>
      )}
    </Recolhe>
  );
}

// --------------------------------------------------------------------------------------------- envio pelo sistema

/** #954: a revisao e o complemento respondem na conversa do envio anterior; fora dela, a pessoa sabe. O primeiro envio (e o
 *  confirmado depois de a conexao cair) nao diz nada. */
const ondeSaiu = (naConversa: boolean | null | undefined) => (naConversa == null ? ""
  : naConversa ? "Na mesma conversa do envio anterior." : "Saiu como e-mail novo, fora da conversa do envio anterior.");

const iconeDoAnexo = (n: string): NomeIconeKit => (/\.(zip|xlsx?)$/i.test(n) ? "planilha" : /\.pdf$/i.test(n) ? "documento" : "arquivo");

/** "Enviar a planilha ao órgão" (tela cheia): o nº do oficio (a carta e o assunto sao montados com ele, pela previa do
 *  servidor: POST /api/medicoes/{id}/envio-planilha/previa), o e-mail editavel, os anexos com o medidor e as pendencias.
 *  Com pendencia, o envio abre a janela de confirmacao com a lista, sem motivo escrito (#993, P28; docs/adr/0002): o
 *  "Confirmar e enviar" manda a lista confirmada junto. O envio (POST /api/medicoes/{id}/envio-planilha) confere os anexos da previa; se mudaram, a
 *  previa abre de novo. O envio retido aparece junto da recusa e se resolve daqui (`aoResolver`), ou no passo. Fechada com o
 *  e-mail saindo, o fim vai na mensagem; a conexao que cai no meio nao diz que ele nao saiu: quem diz e' o servidor (`situacao`). */
function JanelaEnvioSistema({ m, d, vigente, titulo, obra, cartas, semCartas, assinada, complemento, recusado, aoFechar, aoEnviado, aoReserva, aoReler, aoResolver, duvida }: {
  m: Medicao; d: DetalhePlanilha; vigente: Versao; titulo: string; obra: string; aoFechar: () => void;
  /** #953: com as cartas montadas no passo, o nº e' o da carta: a janela nao o pede e monta o e-mail ao abrir */
  cartas?: EstadoCartas | null;
  /** a leitura das cartas falhou: a falha entra no lugar do nº, que so' se pede sabendo que nao ha' carta com ele */
  semCartas?: ReactNode;
  /** a carta que vem pronta esta' assinada, pelo que o servidor diz */
  assinada?: boolean;
  /** #954: o complemento (os documentos novos, em resposta na conversa): sem nº do oficio nem justificativa */
  complemento?: boolean;
  /** o detalhe do 409 (`aoReserva`), que diz a partir de que horas o envio retido se libera */
  recusado: Reserva | null;
  /** `aoReler`: depois do erro que pode ter deixado o envio retido, o passo se le de novo: o e-mail que saiu sem o registro
   *  final, ou que nao se sabe se saiu, aparece com o aviso do envio retido, e quem o resolve ali encerra a `duvida` daqui. */
  aoEnviado: (oficio: string, para: string[], r: { na_conversa?: boolean | null }, aberta: boolean) => void; aoReserva: (r: Reserva) => void; aoReler: () => void;
  aoResolver: (concluido?: string) => void;
  duvida: DuvidaDoEmail;
}) {
  const id = useId();
  const conferir = usePedidoConferido();
  const remetente = useRemetente();
  // fechar a janela guarda o e-mail: aberta de novo, o nº do oficio e o que se escreveu estao la'
  const rascunho = chaveDoEmail(d.id, complemento);
  const [guardado, guardarOficio] = useGuardado(parteDoRascunho(rascunho, "oficio"));
  // enquanto a pessoa nao mexe no campo, ele mostra o nº lido da carta pronta
  const [mexeuNoOficio, setMexeuNoOficio] = useState(!!guardado);
  const [naCarta, setNaCarta] = useState("");
  const oficio = mexeuNoOficio ? guardado : naCarta;
  const setOficio = (texto: string) => { setMexeuNoOficio(true); guardarOficio(texto); };
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [oficioDaPrevia, setOficioDaPrevia] = useState("");
  const [montando, setMontando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [tentouOficio, setTentouOficio] = useState(false);
  /** #993 (P28): o e-mail com pendencia espera o "Confirmar e enviar" da janela com a lista */
  const [confirmar, setConfirmar] = useState<Mensagem | null>(null);
  const [recusa, setRecusa] = useState("");
  // por que o e-mail nao se montou: fica a' vista, com o Tentar novamente, ate' ele se montar
  const [naoMontou, setNaoMontou] = useState("");
  // o envio retido desta janela: o do complemento ou o da versao vigente (o da versao anterior se resolve no passo, e esta
  // ainda tem de sair)
  const reservado = d.envio_planilha.reserva;
  const retido = reservado && (reservado.tabela === "medicao_complemento_envios" ? !!complemento : !complemento && reservado.saida !== "encerrar")
    ? { ...reservado, tabela: reservado.tabela ?? "medicao_planilha_envios" as const } : null;
  const miolo = useRef<HTMLDivElement>(null), avisoDoRetido = useRef<HTMLDivElement>(null);
  useNaVista(recusa && `${recusa}${retido ? " (retido)" : ""}`, () => avisoDoRetido.current ?? recusaEm(miolo.current));
  const enviarDoEmail = useRef<(() => void) | null>(null);

  const ver = vigente.versao > 1 ? ` · ${rotuloVersao(vigente.versao)}` : "";
  const daCarta = !!cartas || !!complemento;
  const base = `/api/medicoes/${d.id}/envio-planilha${complemento ? "/complemento" : ""}`;
  const pedirPrevia = (numero: string) => api<Previa>(`${base}/previa`, { method: "POST",
    body: JSON.stringify(complemento ? {} : { numero_oficio: numero }) });
  const faltaOficio = !daCarta && !oficio.trim() ? "Informe o nº do ofício." : undefined;
  const erroOficio = tentouOficio ? faltaOficio : undefined;
  const comPendencia = (previa?.pendencias.length ?? 0) > 0;
  const oficioMudou = !daCarta && !!previa && oficio.trim() !== oficioDaPrevia;

  useEffect(() => {
    if (daCarta || semCartas) return;
    let vivo = true;
    // sem o nº lido, o campo fica vazio para a pessoa digitar
    api<{ na_carta?: string | null }>(`/api/medicoes/${d.id}/envio-planilha/numero`)
      .then(x => {
        if (!vivo) return;
        setNaCarta(x?.na_carta ?? "");
        // o e-mail escrito e guardado volta com o nº da carta, que a pessoa nao precisou digitar
        if (x?.na_carta && !guardado && rascunhoGuardado(rascunho) !== undefined) void montar(x.na_carta);
      }).catch(() => {});
    return () => { vivo = false; };
  }, [daCarta, !semCartas, d.id]);      // eslint-disable-line react-hooks/exhaustive-deps
  const conferido = useNumeroDaCarta(!daCarta && /\d/.test(oficio) ? `/api/medicoes/${d.id}/cartas/numero?numero=${encodeURIComponent(oficio.trim())}` : null);

  // com as cartas do passo, o e-mail se monta ao abrir (nao ha' numero a digitar); tambem se as cartas chegam depois
  // de a janela abrir (rede lenta), quando o campo do numero some, e com o numero guardado do e-mail que se fechou
  useEffect(() => { if (daCarta || oficio) void montar(); }, [daCarta]);      // eslint-disable-line react-hooks/exhaustive-deps

  async function montar(lido?: string) {
    setTentouOficio(true);
    if (faltaOficio && !lido) { document.getElementById(`${id}-oficio`)?.focus(); return; }
    setMontando(true); setRecusa("");
    try {
      const numero = lido ?? oficio.trim();
      const pv = await pedirPrevia(numero);
      setPrevia(pv); setOficioDaPrevia(numero); setNaoMontou("");
    } catch (e) { setNaoMontou(mensagemDeErro(e)); } finally { setMontando(false); }
  }

  // com pendencia, o e-mail espera a confirmacao da lista; sem ela, sai direto
  function enviar(msg: Mensagem) {
    if (!previa || acima) return;
    setRecusa("");
    if (comPendencia) { setConfirmar(msg); return; }
    void enviarJa(msg);
  }

  /** O e-mail desta versao, no servidor. O do complemento saiu quando os documentos dele, ainda anexados, nao faltam mais; o que outra
   *  pessoa removeu no meio nao diz se tinha ido. */
  async function situacao(): Promise<SituacaoDoEmail> {
    const { envio_planilha: s } = await api<DetalhePlanilha>(`/api/medicoes/${d.id}`), faltam = s.complemento?.documentos ?? [];
    const docs = complemento ? previa?.anexos ?? [] : [];
    if (docs.some(a => !s.pecas.some(p => p.nome === a.nome))) throw new ApiErro(0, SEM_CONEXAO);
    const saiu = complemento ? !docs.some(a => faltam.includes(a.nome)) : s.envios.some(e => e.origem === "sistema" && e.versao === vigente.versao && !e.nao_entregue);
    return saiu ? "saiu" : s.reserva?.ja_saiu ? "retido" : s.reserva ? "saindo" : "nao";
  }

  async function enviarJa(msg: Mensagem) {
    if (!previa) return;
    setEnviando(true); setRecusa("");
    const anexos_previa = previa.anexos.map(a => ({ nome: a.nome, tamanho: a.tamanho, sha256: a.sha256 }));
    const comum = { para: msg.para, copia: msg.copia, cco: msg.cco, assunto: msg.assunto, corpo: msg.corpo, anexos_previa,
      sugeridos: { para: previa.para, copia: previa.copia } };
    const leva = JSON.stringify(complemento ? comum : {
      ...comum, numero_oficio: previa.numero_oficio,
      // #953 (parte C) e #993: as pendencias confirmadas; a conferencia da carta que terminou depois muda a lista e o
      // envio recusa
      pendencias_previa: previa.pendencias.map(p => p.mensagem) });
    try {
      await conferir<{ na_conversa?: boolean | null }>(() => mandarEmail(() => api(base, { method: "POST", body: leva }), situacao), duvida.saiu(situacao, aoReler), {
        leva, lugar: miolo.current, desistiu: duvida.sinal(), dizer: setRecusa,
        feito: (r, aberta) => { esquecerRascunho(rascunho); setEnviando(false); setConfirmar(null); aoEnviado(previa.numero_oficio, msg.para, r, aberta); },
        recado: () => e => envioNaoConfirmado(e, complemento ? "o complemento" : "a planilha", `${obra}, ${titulo}`),
      });
    } catch (e) {
      setRecusa(motivoDoEnvio(e));
      setEnviando(false);
      setConfirmar(null);
      if (envioReservado(e)) aoReserva(e.corpo);
      if (podeTerFicadoRetido(e)) aoReler();
      // os anexos mudaram desde a previa: ela abre de novo, com o que vai agora
      if (e instanceof ApiErro && e.status === 422 && e.corpo?.codigo === "ANEXOS_MUDARAM") {
        aoReler();
        try {
          // #953 (parte C): a lista de agora toma o lugar; o envio espera o novo clique (e a nova confirmacao)
          setPrevia(await pedirPrevia(previa.numero_oficio));
        } catch (x) { setPrevia(null); setNaoMontou(mensagemDeErro(x)); }
      }
    }
  }

  // sem o e-mail montado e sem nº a digitar, o Enviar fica desligado; com o nº por digitar, ele leva ao campo
  const semEmail = !previa && (daCarta || !!semCartas || !!naoMontou);
  function clicarEnviar() {
    if (!previa) {
      setTentouOficio(true);
      setRecusa(faltaOficio ? "" : "Monte o e-mail com o nº do ofício antes de enviar.");
      if (faltaOficio) document.getElementById(`${id}-oficio`)?.focus();
      return;
    }
    if (oficioMudou) { setRecusa("O nº do ofício mudou: monte o e-mail de novo."); return; }
    enviarDoEmail.current?.();
  }

  const pct = previa && previa.limite > 0 ? Math.min(100, Math.round((previa.total / previa.limite) * 100)) : 0;
  const acima = !!previa && previa.total > previa.limite;
  const texto = `${obra} · ${titulo}${ver} · competência ${competenciaExtenso(d.competencia)} · enviado pela sua conta${remetente ? ` (${remetente})` : ""}`;

  return (
    <Janela titulo={complemento ? "Enviar complemento ao órgão" : "Enviar a planilha ao órgão"} texto={texto} largura="tela-cheia" formulario aoFechar={aoFechar}
      pe={(
        <>
          {semEmail && !montando && <LadoRodape><p className="k-texto k-texto--pequeno">Falta montar o e-mail.</p></LadoRodape>}
          {enviando && !confirmar && <LadoRodape><p className="k-texto k-texto--pequeno">{PODE_SAIR}</p></LadoRodape>}
          <Botao disabled={enviando} onClick={() => { if (descartarEmail(rascunho)) aoFechar(); }}>Descartar</Botao>
          {acima && <LadoRodape><p className="k-texto k-texto--pequeno">Os anexos passam do limite do e-mail.</p></LadoRodape>}
          <Botao tom="cheio" icone="correio" manda={previa} ocupado={enviando} disabled={acima || semEmail} onClick={clicarEnviar}>{enviando ? "Enviando…" : complemento ? "Enviar complemento" : `Enviar ${artigo(m)} ${nome(m)} ao órgão`}</Botao>
        </>
      )}>
      <div className="k-grade k-grade--principal">
        <div className="k-grade__principal k-pilha" ref={miolo}>
          {semCartas}
          {!daCarta && !semCartas && <form className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao" noValidate data-guardado aria-label="Montar o e-mail"
            onSubmit={ev => { ev.preventDefault(); void montar(); }}>
            <Campo rotulo="Nº do ofício" id={`${id}-oficio`} obrigatorio erro={erroOficio}
              ajuda={oficioMudou ? "Monte o e-mail de novo com este número." : naCarta && oficio === naCarta ? "Lido da carta assinada." : conferido?.na_carta}>
              <input id={`${id}-oficio`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40}
                autoFocus placeholder="Ex.: 301/2026…" value={oficio} {...invalido(erroOficio, `${id}-oficio`)} onChange={ev => setOficio(ev.target.value)} />
            </Campo>
            {(!previa || oficioMudou) && <Botao type="submit" ocupado={montando}>Montar o e-mail</Botao>}
          </form>}
          {/* montado o e-mail, os dois avisos estao nas pendencias dele */}
          {!daCarta && (!previa || oficioMudou) && naCarta && conferido && !mesmoOficio(naCarta, conferido.numero_oficio) && (
            <Aviso tom="alerta" papel="status">{`A carta assinada traz o nº ${naCarta}.`}</Aviso>
          )}
          {!daCarta && (!previa || oficioMudou) && <AvisoNumeroUsado numero={conferido} />}
          {daCarta && previa && (
            <Pares itens={[
              ...(complemento ? [] : [["Nº do ofício", previa.numero_oficio] as Par]),
              ...(previa.resposta ? [["Em resposta a", `${previa.resposta.assunto} · ${fmtData(previa.resposta.enviado_em)}`] as Par] : []),
            ]} />
          )}
          {!daCarta && previa?.resposta && <Pares itens={[["Em resposta a", `${previa.resposta.assunto} · ${fmtData(previa.resposta.enviado_em)}`]]} />}
          {naoMontou && <Falha titulo="Não foi possível montar o e-mail." aoTentar={() => void montar()} tentando={montando}>{naoMontou}</Falha>}
          {montando && !previa && !naoMontou && <Carregando rotulo="Montando o e-mail…" linhas={4} />}
          {previa && (
            <EmailEnvio chave={rascunho} ocupado={enviando}
              inicial={{ para: previa.para, copia: previa.copia, cco: [], assunto: previa.assunto, corpo: previa.corpo }}
              aoEnviar={msg => void enviar(msg)}
              pe={(enviar, descartar) => { enviarDoEmail.current = enviar; return <div className="k-botao-lista">{descartar}</div>; }} />
          )}
          {recusa && <Recusa>{recusa}</Recusa>}
          {retido && (
            <div ref={avisoDoRetido}>
              <AvisoEnvioRetido envio={retido} recusa={recusado ?? undefined} titulo={titulo} obra={obra}
                aoResolver={concluido => { setRecusa(""); aoResolver(concluido); }} />
            </div>
          )}
        </div>
        <div className="k-grade__lado k-pilha">
          {previa ? (
            <>
              <div className="k-pilha k-pilha--2">
                <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Anexos</h3>
                <ul className="k-lista k-lista--compacta" aria-label="Anexos">
                  {previa.anexos.map(a => <LinhaLista key={a.sha256 + a.nome} icone={iconeDoAnexo(a.nome)} titulo={a.nome} apoio={fmtTamanho(a.tamanho)} />)}
                </ul>
              </div>
              <div className={`k-progresso${acima ? " k-progresso--ruim" : ""}`} role="progressbar" aria-label="Tamanho dos anexos" aria-valuemin={0}
                aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${fmtTamanho(previa.total)} de ${fmtTamanho(previa.limite)}`}>
                <span className="k-progresso__cabeca"><span>Tamanho dos anexos</span><span>{fmtTamanho(previa.total)} de {fmtTamanho(previa.limite)}</span></span>
                <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${pct}%` } as React.CSSProperties} /></span>
              </div>
              {acima && <Aviso tom="ruim" titulo={`Anexos passam do limite: ${fmtTamanho(previa.total)} de ${fmtTamanho(previa.limite)} permitidos.`}>
                {complemento ? "Tire um documento no passo Planilha e carta, ou troque por uma versão mais leve." : SAIDA_DO_EMAIL}</Aviso>}
              {comPendencia && <ListaPendencias pendencias={previa.pendencias} />}
            </>
          ) : (
            complemento ? (
              <Lista>
                {(d.envio_planilha.complemento?.documentos ?? []).map(n => <LinhaLista key={n} icone={iconeDoAnexo(n)} titulo={n} />)}
              </Lista>
            ) : <Lista>
              {cartas ? cartas.cartas.map(c => <LinhaLista key={c.papel} icone="documento" titulo={c.rotulo} apoio={c.montada?.na_carta ?? undefined} />)
                : <LinhaLista icone="documento" titulo={`${assinada ? "Carta assinada" : "Carta da medição"}${ver}`} apoio={d.pacote_planilha?.carta != null ? fmtTamanho(d.pacote_planilha.carta) : undefined} />}
              <LinhaLista icone="planilha" titulo={`Planilha da ${d.numero}ª medição${ver}`} apoio={d.pacote_planilha?.planilha != null ? fmtTamanho(d.pacote_planilha.planilha) : undefined} />
            </Lista>
          )}
        </div>
      </div>
      {confirmar && previa && (
        <Janela titulo={complemento ? "Enviar o complemento com pendências?" : `Enviar ${artigo(m)} ${nome(m)} com pendências?`} simbolo="enviar" texto={`${obra} · ${titulo}${ver} · pela sua conta${remetente ? ` (${remetente})` : ""}`}
          aoFechar={() => setConfirmar(null)}
          pe={<>
            {!enviando && <Botao tom="contorno" onClick={() => setConfirmar(null)}>Voltar para o e-mail</Botao>}
            <Botao tom="cheio" icone="correio" manda={confirmar} ocupado={enviando} onClick={() => void enviarJa(confirmar)}>{enviando ? "Enviando…" : "Confirmar e enviar"}</Botao>
          </>}>
          <div className="medicao-quebra">
            <Pares dois={false} itens={[
              ["Para", confirmar.para.join(", ")],
              ...(confirmar.copia.length > 0 ? [["Com cópia para", confirmar.copia.join(", ")] as Par] : []),
              ...(confirmar.cco.length > 0 ? [["Cópia oculta", confirmar.cco.join(", ")] as Par] : []),
              ["Anexos", `${previa.anexos.length} ${previa.anexos.length === 1 ? "arquivo" : "arquivos"} · ${fmtTamanho(previa.total)}`],
            ]} />
          </div>
          <ListaPendencias pendencias={previa.pendencias} />
          <p className="k-texto">{enviando ? PODE_SAIR : "O histórico grava o que faltou. Depois de enviado, o e-mail não pode ser cancelado."}</p>
          {recusa && <Recusa>{recusa}</Recusa>}
        </Janela>
      )}
    </Janela>
  );
}

/** As pendencias da previa (o que falta, a carta sem assinatura detectada, o tamanho), no lado do e-mail e na janela de
 *  confirmacao. Nenhuma pede motivo (#993). */
function ListaPendencias({ pendencias }: { pendencias: { codigo: string; mensagem: string }[] }) {
  return (
    <div className="k-aviso k-aviso--alerta" role="group" aria-label="Pendências">
      <IconeKit nome="alerta" className="k-aviso__icone" />
      <p className="k-aviso__titulo">Pendências</p>
      <div className="k-aviso__texto">
        <ul className="k-lista k-lista--compacta k-lista--sem-fio">
          {pendencias.map(p => <li key={p.codigo + p.mensagem} className="k-lista__item"><span className="k-lista__textos"><span className="k-lista__titulo">{p.mensagem}</span></span></li>)}
        </ul>
      </div>
    </div>
  );
}

const ROTULO_ANEXO_FORA: Record<AnexoFora["tipo"], string> = { carta: "Carta", planilha: "Planilha" };

/** #955 (P32): o passo "Planilha e carta" que a medicao passou sem ele ser feito pelo sistema. Quem quiser anexa a
 *  carta ou a planilha depois, sem obrigacao: o anexo e' so' documento (nao vira versao, nao mexe no valor). */
function PlanilhaNaoFeita({ d, podeEditar, atual, aoIrAtual, aoMudar }: {
  d: DetalhePlanilha; podeEditar: boolean; atual?: string | null; aoIrAtual?: () => void; aoMudar: () => unknown;
}) {
  const mostrar = useMensagem();
  const entrada = useRef<HTMLInputElement>(null);
  const tipoAlvo = useRef<AnexoFora["tipo"]>("carta");
  const tipoDaFicha = useRef<AnexoFora["tipo"]>("carta");       // "Tentar novamente" manda o arquivo como o mesmo tipo
  const envio = useEnvioDeArquivo();
  const anexos = d.anexos_fora ?? [];
  function anexar(arquivo: File | undefined, tipo: AnexoFora["tipo"]) {
    if (!arquivo) return;
    tipoDaFicha.current = tipo;
    const fd = new FormData();
    fd.append("tipo", tipo); fd.append("arquivo", arquivo);
    // o servidor reconhece o arquivo que ja' tem
    void envio.enviar<unknown>(`/api/medicoes/${d.id}/anexos-fora`, fd, undefined, { reenvia: r => r, feito: () => {
      mostrar({ titulo: `${ROTULO_ANEXO_FORA[tipo]} anexada.` });
      return aoMudar();
    } });       // o motivo da recusa esta' na ficha
  }
  const botao = (tipo: AnexoFora["tipo"]) => (
    <Botao pequeno aria-disabled={envio.enviando || undefined} onClick={() => { tipoAlvo.current = tipo; entrada.current?.click(); }}>Anexar {ROTULO_ANEXO_FORA[tipo].toLowerCase()}</Botao>
  );
  return (
    <>
      <NaoFeito atual={atual} aoIrAtual={aoIrAtual} />
      <Bloco titulo="Anexos">
        {anexos.length > 0 ? (
          <Lista>
            {anexos.map(a => (
              <LinhaLista key={a.id} icone={a.nome.toLowerCase().endsWith(".xlsx") ? "planilha" : "arquivo"}
                titulo={<Baixar href={`/api/medicoes/${d.id}/anexos-fora/${a.id}`} nome={a.nome}>{a.nome}</Baixar>}
                apoio={`${ROTULO_ANEXO_FORA[a.tipo]} · ${fmtTamanho(a.tamanho)} · ${fmtData(a.criado_em)}${a.usuario ? ` por ${a.usuario}` : ""}`} />
            ))}
          </Lista>
        ) : <Traco />}
        {podeEditar && <Rodape>{botao("carta")}{botao("planilha")}</Rodape>}
        {podeEditar && <FichaDoEnvio envio={envio} aoTentar={f => anexar(f, tipoDaFicha.current)} />}
      </Bloco>
      {podeEditar && <input ref={entrada} type="file" hidden name="anexo_fora" accept="application/pdf,.pdf,.xlsx"
        aria-label="Escolher o arquivo do anexo" onChange={ev => { anexar(ev.currentTarget.files?.[0], tipoAlvo.current); ev.currentTarget.value = ""; }} />}
    </>
  );
}

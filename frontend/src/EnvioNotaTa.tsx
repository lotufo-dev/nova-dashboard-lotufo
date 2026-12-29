import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { api, ApiErro, SEM_CONEXAO, semResposta } from "./api";
import { AnexarNaHora, Baixar, FalhaAoBaixar, FichaDoEnvio, FilaDoEnvio, useBaixar, useEnvioDeArquivo, useFilaDeEnvio,
         useSemPiscar, type EnvioDeArquivo } from "./arquivosKit";
import { PODE_SAIR, ProgressoEnvio, situacaoDaNota, useAndamento } from "./AndamentoEnvio";
import EmailEnvio, { EmailLido, useRemetente, type Mensagem } from "./EmailEnvio";
import { seloDaConferencia, type Conferencia } from "./CartasDaMedicao";
import { emailEnviado, envioNaoConfirmado, mandarEmail, motivoDoEnvio, useDuvidaDoEmail } from "./emailAoOrgao";
import { BotaoEmitir } from "./emitirCertidao";
import { contagem, faltasDoEnvio, fichasDoEmail, gruposDeAnexos, naEscolhaDoEnvio, nomeDaNota, type AcaoAnexo, type AnexoPrevia,
         type CertidaoOferecida, type Extra, type FichaAnexo, type GrupoAnexos, type LinhaAnexo, type LinkPrevia,
         tamanhoDoArquivo } from "./envioAnexos";
import { brl } from "./formato";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import JanelaAnexo, { FilaPorSalvar, type AnexarRef } from "./JanelaAnexo";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { desfazerAte, prazoDoDesfazer, useDesfazer, useMensagem, useRelerAberta, type AtoRecusado, type Mensagem as Flutuante } from "./mensagemFlutuante";
import LiberarEnvio, { envioReservado, podeTerFicadoRetido, type Reserva } from "./LiberarEnvio";
import { Link } from "./Link";
import { fraseSaiuDe, type EmpresaDoc, type SaiuDe } from "./matriz";
import type { Metade } from "./medicao";
import { Botao, BotaoLink, CabecaBloco, CaixaForm, Campo, EsperaLeitura, LinhaLista, Lista, MensagemCampo, Nota, Pares, Recusa, Rodape,
         Soltar, Tirar, type Par } from "./medicaoKit";
import { useNaVista } from "./naVista";
import { AvisoNumeroUsado, useNumeroDaCarta } from "./numeroDaCarta";
import { iniciarEnvio, mensagem, naturezaDoEnvio, pedeOficio, resumoDe, rotuloDaNota, type Envio, type ItemCertidao, type ListaEnvios } from "./NotasAEnviar";
import { Aviso, Carregando, Dica, Falha, Janela, Selo, Trava, type TomSelo } from "./pecasKit";
import { mudouDeAno } from "./numeroOficio";
import { mesmoArquivo, mesmoOficio, usePedidoConferido, type Entrou, type FimDoPedido } from "./pedidoConferido";
import { esquecerRascunho, parteDoRascunho, rascunhoDaNota, useGuardado, useRascunho } from "./rascunho";
import RegistrarFora from "./RegistrarFora";
import { fmtDataPura, hojeLocal } from "./tempo";

// Envio da nota, o passo 5 da pagina da medicao no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js: pEnvio,
// emailMontado e anexosEmail; janelas.js: confirmar-envio). O passo abre o e-mail ao orgao ja' montado: o envio comeca
// sozinho na primeira visita de quem edita (POST /api/notas/envio/iniciar com `manter`, que devolve o protocolo que ja'
// existe); onde o orgao pede carta (MTPAR, SES, prefeituras) o no do oficio vem antes, e a carta se monta, se assina e
// volta assinada antes do Enviar. Issue #997 (decisao do dono de 09/12/2026): os anexos ficam dentro do e-mail, uma
// ficha por arquivo, como no Outlook; ao lado, no lugar do Resumo, so' o que falta. Dois e-mails (a
// medicao e o reajuste em oficios separados) abrem um de cada vez, pelo seletor. Issue #956 (P19, docs/adr/0002, emenda
// de 07/12/2026): a escolha das certidoes do envio, aberta pela ficha do .zip (vem marcada a exigida que existe;
// desmarcar nao pede motivo). Nenhum envio pede motivo pelo que falta nem pela certidao vencida: "Enviar a nota" abre a confirmacao,
// que lista o que vai, o que falta e, em alerta, o que vai vencido; o servidor grava a lista. So' o reajuste sem
// apostilamento (#278) pede o texto; a nota que espera o "Validar" trava o envio (#996). Diretoria: o e-mail e os anexos em leitura.

type Det = {
  envio: Envio | null; situacao_protocolo: string;
  previa: { para: string[]; copia: string[]; assunto: string; corpo: string; anexos: AnexoPrevia[]; links?: LinkPrevia[] };
  bloqueio: string | null; pendencias: (string | { mensagem: string })[];
  /** issue #278: reajuste sem apostilamento; o campo da justificativa diz o motivo */
  exige_justificativa?: boolean;
  extras: Extra[];
  /** o envio com carta (MTPAR, SES, prefeituras): o oficio e as paginas montadas. Issue #956 (parte B): `cartas`, uma
   *  por NF na MTPAR com mais de uma nota (numeros em sequencia, `oficio` os junta); `conferencia`, a do assinado, que
   *  o servidor roda em segundo plano (null antes de anexar) */
  carta?: { oficio: string | null; paginas: string[]; data?: string | null; cartas?: { numero_oficio: string; na_carta: string; nf: string | null }[];
    conferencia?: Conferencia | null } | null;
  /** issue #278: o termo de apostilamento mudou depois da montagem; `remontar_liberado` = e' o unico motivo do bloqueio */
  remontar?: boolean; remontar_liberado?: boolean;
  /** issue #956: as pendencias da certidao que vai vencida (a janela as mostra em alerta), a escolha das certidoes que
   *  a previa mostra (vai no envio, que recusa se ela mudou) e a lista da escolha */
  vencidas?: string[]; certidoes?: string[]; certidoes_oferecidas?: CertidaoOferecida[];
  /** segunda revisao da PR #984: o codigo de cada pendencia (a janela separa o que falta do que avisa) e as certidoes
   *  renovadas depois da montagem do pacote (montar de novo as leva); `anexadas`: no pacote montado antes da migracao
   *  115, a exigida anexada depois da montagem (nao vai no pacote; montar de novo a leva) */
  pendencias_itens?: Pendencia[]; renovadas?: string[]; anexadas?: string[];
};
type Pendencia = { codigo: string; mensagem: string };
/** O que a montagem responde do nº: ele muda de ano com a data da carta. */
type Montada = { numero_oficio?: string | null; numero_mudou?: boolean };

// A janela de confirmacao separa as pendencias pelo codigo do servidor (protocolo.pendencias): a vencida em alerta, os
// avisos da carta assinada (o que a conferencia apontou, a que ainda roda e a que nao terminou: nada disso trava), o que
// so' pede atencao e, no resto, o que falta.
const ATENCAO = ["carta_ac", "oficio_repetido", "limite", "tamanho", "ja_protocolada", "frc_sem_carimbo", "nota_reimpressa", "fiscal_sem_email", "nota_de_fora"];
const DA_CARTA = ["conferencia", "carta_conferindo", "carta_sem_conferencia"];
const RELER_MS = 3000;
// releituras seguidas que falham antes de parar (~6 min, o prazo da conferencia no servidor)
const FALHAS_MAX = 120;
function gruposDaConfirmacao(itens: Pendencia[]): { titulo: string; tom: "alerta" | "ruim"; itens: string[] }[] {
  const de = (f: (p: Pendencia) => boolean) => itens.filter(f).map(p => p.mensagem);
  return [
    { titulo: "Falta", tom: "alerta" as const,
      itens: de(p => p.codigo !== "certidao_vencida" && !DA_CARTA.includes(p.codigo) && !ATENCAO.includes(p.codigo)) },
    { titulo: "Vai vencida", tom: "ruim" as const, itens: de(p => p.codigo === "certidao_vencida") },
    { titulo: "Carta assinada", tom: "alerta" as const, itens: de(p => DA_CARTA.includes(p.codigo)) },
    { titulo: "Atenção", tom: "alerta" as const, itens: de(p => ATENCAO.includes(p.codigo)) },
  ].filter(g => g.itens.length > 0);
}

// a mesma conferencia do EnviarNota (issue #100): os anexos (nome, tamanho e conteudo) sem depender da ordem
function assinaturaAnexos(anexos: AnexoPrevia[]): string {
  return JSON.stringify(anexos.map(a => JSON.stringify([a.nome, a.tamanho, a.sha256])).sort());
}

const ESPERE_A_CARTA = "Espere a carta que está subindo.";
/** O e-mail sendo atualizado por outra acao, para o `useSemPiscar`. */
const ATUALIZANDO = {};

const mesmasCertidoes = (a: string[] = [], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** O e-mail do servidor que esta' no editor: `texto` e `anexos` dizem se o que ele manda agora e' outro. */
type EmailNaTela = { texto: string; anexos: string; inicial: Mensagem };
/** Sem edicao, o texto novo do servidor toma o lugar. Editado, so' com outros anexos (a saudacao que muda ao meio-dia nao mexe no que
 *  se escreve), e o que a pessoa escreveu fica (`EmailEnvio`). */
function emailNaTela(det: Det, antes: EmailNaTela | null, mexido: boolean): EmailNaTela {
  const { para, copia, assunto, corpo, links } = det.previa;
  const texto = JSON.stringify([para, copia, assunto, corpo]);
  const anexos = JSON.stringify([det.situacao_protocolo, (det.extras ?? []).map(x => x.id), (links ?? []).map(x => x.id), assinaturaAnexos(det.previa.anexos)]);
  if (antes && antes.anexos === anexos && (mexido || antes.texto === texto)) return antes;
  return { texto, anexos, inicial: antes?.texto === texto ? antes.inicial : { para, copia, cco: [], assunto, corpo } };
}
/** A recusa de cada acao, e o que nao se sabe quando a resposta se perde. As outras ou nao foram um clique (a abertura do envio), ou
 *  sao de arquivo, e o `useEnvioDeArquivo` ja' avisa; o e-mail tem a frase dele. */
const ATOS: Record<string, AtoRecusado> = {
  certidoes: { naoDeu: "As certidões não foram salvas", se: "se as certidões foram salvas" },
  remover: { naoDeu: "Não foi possível remover o anexo", se: "se o anexo foi removido" },
  removerLink: { naoDeu: "Não foi possível remover o link", se: "se o link foi removido" },
  link: { naoDeu: "Não foi possível adicionar o link", se: "se o link entrou no e-mail" },
  juntar: { naoDeu: "Não foi possível juntar a nota", se: "se a nota entrou no e-mail" },
  oficio: { naoDeu: "Não foi possível montar o e-mail", se: "se o e-mail foi montado" },
  numero: { naoDeu: "Não foi possível trocar o nº do ofício", se: "se o nº do ofício foi trocado" },
  montar: { naoDeu: "Não foi possível montar a carta", se: "se a carta foi montada" },
  conferir: { naoDeu: "Não foi possível conferir a carta assinada", se: "se a conferência da carta recomeçou" },
};

const JUSTIFICATIVA_CURTA = `Escreva a justificativa, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`;
const AJUDA_JUSTIFICATIVA = `${MIN_JUSTIFICATIVA} caracteres ou mais`;

/** "Nota 2322" / "Notas 2322, 2323 e 2324" (as sem numero pelo nome do arquivo) */
export function notasDoEnvio(e: Envio): string {
  const com = e.notas.filter(n => n.numero).map(n => n.numero as string);
  const sem = e.notas.filter(n => !n.numero).map(nomeDaNota);
  const numeros = com.length === 0 ? "" : com.length === 1 ? `Nota ${com[0]}` : `Notas ${com.slice(0, -1).join(", ")} e ${com.at(-1)}`;
  return [numeros, ...sem].filter(Boolean).join(", ");
}
const resumoDoEnvio = (e: Envio) => [e.descricao, notasDoEnvio(e), brl(e.valor_centavos)].filter(Boolean).join(" · ");

/** O selo do envio no seletor dos dois e-mails: pronto, o que falta, a certidao vencida (vai com alerta), a trava ou a
 *  espera. */
function seloDoEnvio(e: Envio): [TomSelo, string] {
  if (e.situacao === "bloqueado") return ["ruim", "Bloqueado"];
  if (e.situacao === "esperando") return ["info", "Aguardando"];
  if (e.itens.some(i => i.estado === "vencida")) return ["ruim", "Certidão vencida"];
  const faltam = e.itens.filter(i => i.estado === "falta").length;
  return faltam > 0 ? ["alerta", `Falta ${faltam}`] : ["bom", "Pronto"];
}

const ICONE_LINHA: Record<LinhaAnexo["estado"], NomeIconeKit> = { ok: "visto", aviso: "relogio", falta: "erro", vencida: "erro" };
const tomDe = (linhas: LinhaAnexo[]): TomSelo => {
  const c = contagem(linhas);
  return linhas.some(l => l.estado === "vencida") ? "ruim" : c.prontas === c.total ? "bom" : "alerta";
};

/** A validade de cada certidao exigida (o checklist do contrato), lida de novo quando uma certidao e' salva aqui. */
function useCertidoes(contratoId: number, natureza: string, versao: number): ItemCertidao[] | null {
  const [itens, setItens] = useState<ItemCertidao[] | null>(null);
  useEffect(() => {
    let vivo = true;
    if (!contratoId) return;
    api<{ itens: ItemCertidao[] }>(`/api/contratos/${contratoId}/checklist-protocolo?natureza=${natureza}`)
      .then(r => { if (vivo) setItens(r.itens.filter(i => i.situacao !== "nao_se_aplica" && i.chave !== "regularidade")); })
      .catch(() => { if (vivo) setItens(null); });
    return () => { vivo = false; };
  }, [contratoId, natureza, versao]);
  return itens;
}

/** As empresas do painel de Documentos (CNPJ, o site do emissor de cada certidao): a janela do anexo e o Emitir. So'
 *  para quem edita e com certidao na lista. */
function useEmpresas(ativo: boolean, versao: number): EmpresaDoc[] | null {
  const [empresas, setEmpresas] = useState<EmpresaDoc[] | null>(null);
  useEffect(() => {
    let vivo = true;
    if (!ativo) return;
    api<{ empresas: EmpresaDoc[] }>("/api/documentos").then(p => { if (vivo) setEmpresas(p.empresas ?? []); }).catch(() => {});
    return () => { vivo = false; };
  }, [ativo, versao]);
  return empresas;
}

// Issue #562: o nome do campo conferido, o mesmo de notas.NOME_CAMPO no servidor
const CAMPO_NOTA: Record<string, string> = {
  valor: "Valor", iss: "ISS", inss: "INSS", irrf: "IRRF", ibs: "IBS", cbs: "CBS", liquido: "Líquido", municipio: "Município",
  tomador: "Tomador",
};
const valorConferido = (v: number | string | null) => (typeof v === "number" ? brl(v) : v ?? "—");

/** #562: a nota que diverge do espelho, campo a campo (espelho x nota), e a nota maior que a medicao. A diferenca so'
 *  de arredondamento (1 centavo num tributo, e o liquido que ele compensa) avisa numa linha por nota. */
export function ConferenciaNotas({ envios }: { envios: Envio[] }) {
  const graves = envios.flatMap(e => (e.divergencias ?? []).filter(d => d.grau === "divergente"));
  const leves = envios.flatMap(e => (e.divergencias ?? []).filter(d => d.grau === "arredondamento"));
  const acima = envios.flatMap(e => e.acima_da_medicao ?? []);
  if (graves.length === 0 && leves.length === 0 && acima.length === 0) return null;
  const numeros = [...new Set(graves.map(d => String(d.numero)))];
  // #1015: o tributo arredondado e o liquido que ele compensa sao a mesma diferenca: um aviso por nota, nao um por campo
  const porNota = new Map<number, typeof leves>();
  for (const d of leves) {
    const ja = porNota.get(d.nota_id) ?? [];
    if (!ja.some(x => x.campo === d.campo)) porNota.set(d.nota_id, [...ja, d]);   // nota em duas medicoes do envio
  }
  const levesPorNota = [...porNota.values()];
  return (
    <>
      {graves.length > 0 && (
        <div className="k-aviso k-aviso--alerta" role="status" aria-label="Conferência das notas com o espelho">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__titulo">{numeros.length === 1 ? `Nota ${numeros[0]} diverge` : `Notas ${numeros.join(", ")} divergem`} do espelho</p>
          <div className="k-aviso__texto">
            <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta">
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Nota</th><th scope="col">Campo</th><th scope="col" className="k-tabela__num">Espelho</th><th scope="col" className="k-tabela__num">Nota</th>
                </tr></thead>
                <tbody>
                  {graves.map(d => (
                    <tr key={`${d.nota_id}-${d.campo}`} className="k-tabela__linha">
                      <td>Nota {d.numero}</td><td>{CAMPO_NOTA[d.campo] ?? d.campo}</td>
                      <td className="k-tabela__num">{valorConferido(d.espelho)}</td><td className="k-tabela__num">{valorConferido(d.nota)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div></div>
          </div>
        </div>
      )}
      {acima.map(x => (
        <Aviso key={`acima-${x.nota_id}`} tom="ruim" linha papel="status">
          Nota {x.numero} de {brl(x.alocado_centavos)} é maior que a medição ({brl(x.medicao_centavos)}).
        </Aviso>
      ))}
      {levesPorNota.map(ds => (
        <Aviso key={`leve-${ds[0].nota_id}`} tom="alerta" linha papel="status">
          Nota {ds[0].numero}: diferença de arredondamento em {ds.map(d =>
            `${CAMPO_NOTA[d.campo] ?? d.campo} (${valorConferido(d.espelho)} no espelho, ${valorConferido(d.nota)} na nota)`).join(" e ")}.
        </Aviso>
      ))}
    </>
  );
}

type Props = {
  /** os envios da lista de Notas a enviar que contem a medicao (useEnvios); null enquanto le */
  envios?: Envio[] | null;
  /** compatibilidade: um envio so' (o desenho anterior) */
  envio?: Envio;
  /** a falha da leitura dos envios */
  erro?: string;
  /** a medicao da pagina: o envio dela abre primeiro e o registro externo comeca com ele marcado */
  medicaoId?: number;
  /** os outros envios das mesmas obras (Juntar neste e-mail) */
  outras: Envio[];
  podeEditar: boolean; versaoDocs: number; recarregarEnvios: () => Promise<void>;
  aoAnexarItem: () => void;
  /** depois de enviar ou registrar: a pagina le tudo de novo e mostra o aviso; a promessa, quando ha', e' a da leitura */
  aoMudar: (aviso?: string | Flutuante) => unknown;
  pronta: Metade | null; aoSemAOutra: () => void; aoIrNotas: () => void;
  /** a obra acompanha o processo no SIGA: o registro externo pede "Processo ou link do SIGA" */
  comSiga?: boolean;
  /** a pagina poe o e-mail no corpo do passo e os anexos no lugar do Resumo (null sem envio aberto) */
  children: (email: ReactNode, anexos: ReactNode) => ReactNode;
};

export default function EnvioNotaTa({ envios: lista, envio, erro = "", medicaoId, children, ...resto }: Props) {
  const lidos = useMemo(() => (lista !== undefined ? lista : envio ? [envio] : null), [lista, envio]);
  // a releitura que falha nao desmonta o passo: ele segue com a ultima lista que se leu desta medicao e a falha fica no
  // alto. Desmonta-lo levaria o e-mail que a pessoa escrevia e o motivo do arquivo que ela acabou de mandar
  const [ultima, setUltima] = useState<{ medicaoId?: number; envios: Envio[]; sumiu: boolean } | null>(null);
  if (!erro && lidos && ultima?.envios !== lidos) {
    setUltima({ medicaoId, envios: lidos, sumiu: lidos.length === 0 && ultima?.medicaoId === medicaoId && !!ultima?.envios.length });
  }
  const envios = !erro ? lidos : ultima?.medicaoId === medicaoId ? ultima?.envios ?? null : null;
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [lendo, setLendo] = useState(false);
  const reler = () => { setLendo(true); void resto.recarregarEnvios().finally(() => setLendo(false)); };
  // a nota que saiu (por aqui, por outra aba, com a conexao caida) some da lista antes de a pagina saber: ela se le de novo, e so' se
  // a medicao seguir aqui sem envio nenhum e' que falta algo no cadastro
  const [relendo, setRelendo] = useState(false);
  const pagina = useRef(resto.aoMudar);
  useEffect(() => { pagina.current = resto.aoMudar; });
  const aoMudar = useCallback(async (aviso?: string | Flutuante) => {
    setRelendo(true);
    try { await (aviso === undefined ? pagina.current() : pagina.current(aviso)); } finally { setRelendo(false); }
  }, []);
  const [pedida, setPedida] = useState<object | null>(null);        // o sumico cuja releitura ja' se pediu, ou veio dela
  const porReler = !!ultima?.sumiu && pedida !== ultima;
  useEffect(() => {
    if (!porReler) return;
    setPedida(ultima);
    if (!relendo) void aoMudar();
  }, [porReler, relendo, ultima, aoMudar]);

  if (erro && !envios?.length) {
    return <>{children(<Falha titulo="Não foi possível ler o envio da nota." aoTentar={reler} tentando={lendo}>{erro}</Falha>, null)}</>;
  }
  if (envios === null || (envios.length === 0 && (relendo || porReler))) return <>{children(<Carregando rotulo="Lendo o envio da nota…" />, null)}</>;
  if (envios.length === 0) {
    return <>{children(<Nota>Esta medição não aparece em Notas a enviar: confira se a obra tem o órgão no cadastro.</Nota>, null)}</>;
  }
  const dela = envios.find(e => medicaoId !== undefined && e.medicao_ids.includes(medicaoId));
  const atual = envios.find(e => e.chave === escolhido) ?? dela ?? envios[0];
  const seletor = envios.length > 1 && (
    <div className="k-segmentos k-segmentos--quebra" role="group" aria-label="E-mails desta medição">
      {envios.map(e => {
        const [tom, texto] = seloDoEnvio(e);
        return (
          <button key={e.chave} type="button" className="k-segmentos__opcao" aria-pressed={e.chave === atual.chave}
            onClick={() => setEscolhido(e.chave)}>
            {naturezaDoEnvio(e) === "reajuste" ? "Reajuste" : "Medição"}{notasDoEnvio(e) ? ` · ${notasDoEnvio(e)}` : ""} <Selo tom={tom} pequeno>{texto}</Selo>
          </button>
        );
      })}
    </div>
  );
  return (
    <UmEnvio key={atual.chave} envio={atual} todos={envios} medicaoId={medicaoId ?? atual.medicao_ids[0]} seletor={seletor} erroDaLista={erro} {...resto} aoMudar={aoMudar}>
      {children}
    </UmEnvio>
  );
}

function UmEnvio({ envio, todos, medicaoId, seletor, erroDaLista, outras, podeEditar, versaoDocs, recarregarEnvios, aoAnexarItem, aoMudar, pronta,
  aoSemAOutra, aoIrNotas, comSiga = false, children }: Omit<Props, "envios" | "envio" | "erro" | "medicaoId"> & {
  envio: Envio; todos: Envio[]; medicaoId: number; seletor: ReactNode; erroDaLista: string;
}) {
  const pid = envio.protocolo_id;
  // o que se escreveu e' das medicoes que o e-mail leva, e nao do protocolo nem da pagina: juntar outra nota troca o protocolo, e o
  // mesmo e-mail se abre na pagina de cada uma delas
  const rascunho = rascunhoDaNota(envio.medicao_ids.includes(medicaoId) ? [medicaoId, ...envio.medicao_ids] : envio.medicao_ids);
  const base = useId();
  const [det, setDet] = useState<Det | null>(null);
  const [erroDet, setErroDet] = useState("");
  const [aviso, setAviso] = useState("");
  // de onde saiu a folha do DP anexada na linha: la' ela volta a faltar. Fica ate' o proximo anexo
  const [saiuDe, setSaiuDe] = useState<SaiuDe | null>(null);
  const mostrar = useMensagem();
  // uma acao por vez, cada uma com o andamento no proprio botao: "Enviar a nota" so' gira quando e' ela que esta' saindo
  const [fazendo, setFazendo] = useState<string | null>(null);
  const ocupado = fazendo !== null;
  const botaoDe = (acao: string, travado = false) => ({ ocupado: fazendo === acao, disabled: fazendo !== acao && (ocupado || travado) });
  // a recusa aparece junto de onde a pessoa agiu, e nao no alto do passo, que pode estar fora da vista
  const [recusa, setRecusa] = useState<{ de: string; motivo: string; descartar?: () => void } | null>(null);
  // o que muda o e-mail com andamento proprio (o arquivo que sobe, a escolha das certidoes, o Desfazer): nao trava as
  // outras acoes; so' o que sairia sem ele (Enviar, Registrar envio externo, Montar a carta e Juntar) espera
  const [mudancas, setMudancas] = useState(0);
  async function mudar(f: () => Promise<unknown>) {
    setRecusa(null); setReserva(null);
    setMudancas(n => n + 1);
    try { await f(); } finally { setMudancas(n => n - 1); }
  }
  // #1090: a data impressa na carta (envio que ja' aconteceu). Sem escolha, a informada na ultima montagem: montar de
  // novo (certidao renovada) nao a perde; sem ela, hoje
  const [dataEscolhida, setDataCarta] = useState<string | null>(null);
  const dataCarta = dataEscolhida ?? det?.carta?.data ?? hojeLocal();
  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [justificativa, setJustificativa] = useGuardado(parteDoRascunho(rascunho, "justificativa"));
  // a escolha que a pessoa ja' marcou e o servidor ainda nao confirmou, e a proxima a gravar
  const [escolhaNaTela, setEscolhaNaTela] = useState<string[] | null>(null);
  const porGravar = useRef<string[] | null>(null);
  const gravandoEscolha = useRef(false);
  // so' a gravacao que demora se anuncia
  const escolhaDemora = useSemPiscar(escolhaNaTela) !== null;
  const [tentou, setTentou] = useState(false);
  const [emailMexido, setEmailMexido] = useState(false);
  const [noEditor, setNoEditor] = useState<EmailNaTela | null>(null);
  const deAgora = det ? emailNaTela(det, noEditor, emailMexido) : null;
  if (deAgora !== noEditor) setNoEditor(deAgora);
  // a janela de confirmacao: o e-mail que ela mostra e o do servidor, com os anexos, de que ele veio
  const [confirmar, setConfirmar] = useState<(Mensagem & { visto: EmailNaTela | null }) | null>(null);
  const [erroJanela, setErroJanela] = useState("");
  // a janela se fecha com o e-mail saindo ("Pode sair desta página"): o andamento e a recusa seguem no passo
  const janelaAberta = useRef(false), noCorpoDaJanela = useRef<HTMLDivElement>(null);
  useEffect(() => { janelaAberta.current = confirmar !== null; });
  const [fora, setFora] = useState(false);
  const guardaDoOficio = parteDoRascunho(rascunho, "oficio");
  const [oficio, setOficio] = useGuardado(guardaDoOficio);
  // o nº so' serve para comecar o envio: comecado (daqui ou por um colega, com outro nº), vale o da carta
  useEffect(() => { if (pid !== null) esquecerRascunho(guardaDoOficio); }, [pid, guardaDoOficio]);
  const [tentouOficio, setTentouOficio] = useState(false);
  // o nº do ofício em troca, com o envio já começado (null: a linha mostra o de agora)
  const [trocaDoNumero, setTrocaDoNumero] = useState<string | null>(null);
  // o nº de agora, com que o campo abre
  const oficioAtual = det?.carta?.cartas?.[0]?.na_carta ?? det?.carta?.oficio ?? "";
  useRascunho(trocaDoNumero !== null && trocaDoNumero.trim() !== oficioAtual);
  const numeroDigitado = (pid === null ? oficio : trocaDoNumero ?? "").trim();
  const numeroConferido = useNumeroDaCarta(numeroDigitado && /\d/.test(numeroDigitado) ? `/api/notas/envio/numero?${new URLSearchParams({
    contrato_id: String(envio.contrato_id), numero: numeroDigitado, ...(pid === null ? {} : { protocolo_id: String(pid) }) })}` : null);
  const [versaoCert, setVersaoCert] = useState(0);
  const [naFila, setNaFila] = useState(0);
  const [alvoCert, setAlvoCert] = useState<{ entidadeId: number; chave: string | null } | null>(null);
  // issue #997: a escolha das certidoes, aberta pela ficha do .zip (null: o padrao, aberta quando pede atencao)
  const [verCert, setVerCert] = useState<boolean | null>(null);
  const paraAssinar = useBaixar();
  // o endereco da carta muda a cada leitura do envio: quem abre o link em outra aba recebia, montada de novo, a velha que o
  // navegador guarda pelo endereco (a rota nao diz que ele muda); o clique ja' pergunta ao servidor (`baixarArquivo`)
  const [lidoEm, setLidoEm] = useState(0);
  const pacote = `/api/protocolos/${pid}/pacote?v=${lidoEm}`;
  const cartaAssinada = useEnvioDeArquivo();
  const remetente = useRemetente(podeEditar);
  const certidoes = useCertidoes(envio.contrato_id, naturezaDoEnvio(envio), versaoDocs + versaoCert);
  const anexar = useRef<AnexarRef>(null);
  const anexosLidos = useRef<string | null>(null);

  // o envio comeca sozinho na primeira visita de quem edita, uma vez por composicao. `manter`: o servidor devolve o
  // protocolo que ja' existe para estas medicoes, sem recompor o que outra aba juntou depois da leitura da lista. Onde o
  // orgao pede carta, o envio so' comeca com o no do oficio (o formulario abaixo)
  const iniciados = useRef(new Set<string>());
  const [falhouAbrir, setFalhouAbrir] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const comOficio = pedeOficio(envio.familia);
  const abre = podeEditar && pid === null && ["pronto", "pendente", "a_pedido"].includes(envio.situacao);
  useEffect(() => {
    const vez = `${envio.chave}#${tentativa}`;
    if (!abre || comOficio || iniciados.current.has(vez)) return;
    iniciados.current.add(vez);
    setFazendo("abrir"); setFalhouAbrir(false);
    iniciarEnvio(envio.contrato_id, envio.medicao_ids, undefined, true).then(() => recarregarEnvios())
      .catch(x => { setRecusa({ de: "abrir", motivo: mensagem(x) }); setFalhouAbrir(true); }).finally(() => setFazendo(null));
  }, [abre, comOficio, tentativa, envio.chave, envio.contrato_id, envio.medicao_ids, recarregarEnvios]);

  // devolve o que leu, ou null na falha (a releitura da conferencia segue tentando). So' a leitura mais nova vale: a
  // atrasada nao desfaz o que a acao acabou de mudar
  const leitura = useRef(0);
  // `calada`: depois do Desfazer que ja' disse a queda, a falha da releitura nao abre um segundo aviso no alto do passo
  const carregar = useCallback(async (calada = false): Promise<Det | null> => {
    const minha = ++leitura.current;
    if (pid === null) { setDet(null); return null; }
    try {
      const novo = await api<Det>(`/api/notas/envio/${pid}`);
      if (minha !== leitura.current) return novo;
      const assinatura = assinaturaAnexos(novo.previa.anexos);
      if (anexosLidos.current !== null && anexosLidos.current !== assinatura) setAviso("Os anexos foram alterados: confira o e-mail antes de enviar.");
      anexosLidos.current = assinatura;
      setDet(novo); setErroDet(""); setLidoEm(v => Math.max(v + 1, Date.now()));
      return novo;
    } catch (x) { if (minha === leitura.current && !calada) setErroDet(mensagem(x)); return null; }
  }, [pid]);
  useEffect(() => { void carregar(); }, [carregar, versaoDocs]);
  const relerAberto = useRelerAberta(`envio-da-nota-${pid}`, carregar);
  // issue #956 (parte B): a conferencia do assinado roda no servidor; enquanto roda, a tela le de novo a cada RELER_MS.
  // A leitura que falha (servidor reiniciando) mostra a falha e segue tentando, ate' FALHAS_MAX seguidas
  const conferindo = det?.carta?.conferencia?.situacao === "conferindo";
  const [releitura, setReleitura] = useState(0);
  const falhas = useRef(0);
  useEffect(() => {
    if (!conferindo || falhas.current >= FALHAS_MAX) return;
    let vivo = true;
    const espera = setTimeout(() => {
      void carregar().then(leu => {
        falhas.current = leu ? 0 : falhas.current + 1;
        if (vivo) setReleitura(k => k + 1);
      });
    }, RELER_MS);
    return () => { vivo = false; clearTimeout(espera); };
  }, [conferindo, det, releitura, carregar]);

  // o que se clicou segue no servidor para quem sai do passo: a recusa vai para a mensagem flutuante, com a obra e a medicao
  const conferir = usePedidoConferido(), duvida = useDuvidaDoEmail();
  const onde = `${envio.obra}, ${envio.descricao}`;
  function recusar(de: string, x: unknown, frase = "", descartar?: () => void) {
    // refazer o envio jogaria fora a carta que alguem ja' montou ou assinou: a pessoa le' de quem e' e escolhe
    const carta = x instanceof ApiErro && x.corpo?.codigo === "CARTA_PRONTA";
    setRecusa({ de, motivo: `${frase} ${mensagem(x)}`.trim(), ...(carta && { descartar }) });
    setReserva(envioReservado(x) ? x.corpo : null);
  }
  /** O que toda acao diz da resposta que se perde: a quem ja' saiu e no lugar da recusa dela. */
  const semSaber = (acao: string): Pick<FimDoPedido<unknown>, "ato" | "dizer" | "recado"> => ({ ato: acao,
    dizer: motivo => setRecusa(r => (r?.de !== acao ? r : motivo ? { de: acao, motivo } : null)),
    recado: () => ({ ...ATOS[acao.startsWith("remover:link-") ? "removerLink" : acao.split(":")[0]], onde }) });
  /** Para `entrou`: o envio que o servidor tem agora, se nele a acao ja' esta' feita. */
  const seJa = (feito: (x: Det) => boolean): Entrou<Det> => () => api<Det>(`/api/notas/envio/${pid}`).then(x => (feito(x) ? x : null));
  // o bloqueio e o resumo vem da lista de envios e do envio aberto: o ato que muda um dos dois rele' os dois
  const reler = async (calada = false) => { await recarregarEnvios(); return relerAberto(calada); };
  async function agir<T>(acao: string, pedir: () => Promise<T>, entrou: Entrou<T>, fim: Pick<FimDoPedido<T>, "leva" | "feito" | "formulario">, descartar?: () => void) {
    setFazendo(acao); setRecusa(null); setReserva(null);
    try { await conferir(pedir, entrou, { ...fim, ...semSaber(acao) }); } catch (x) {
      recusar(acao, x, "", descartar);
      if (acao === "montar" || acao.startsWith("remover:carta-")) void relerAberto(true);        // o nº pode ter sido trocado noutra página
    } finally { setFazendo(null); }
  }
  // so' le: a recusa de uma acao fica ate' ela ser repetida
  async function lerDeNovo() {
    setFazendo("ler");
    try { if (erroDaLista) await recarregarEnvios(); await carregar(); } finally { setFazendo(null); }
  }
  async function abrirDeNovo() {
    setFazendo("reabrir"); setRecusa(null);
    try { await recarregarEnvios(); setTentativa(t => t + 1); } finally { setFazendo(null); }
  }
  const depoisDeAnexar = async () => { await reler(); aoAnexarItem(); };
  const limparRecusa = () => { setRecusa(null); setReserva(null); };
  const documentos = useDocumentos(pid, { aoComecar: limparRecusa, reler: relerAberto, extras: det?.extras ?? [],
    // o servidor troca o envio ao juntar: o documento solto agora ficaria no de antes
    espera: fazendo?.startsWith("juntar") ? "Espere a outra nota entrar neste e-mail e solte de novo" : "",
    aoRecusar: x => { if (envioReservado(x)) recusar("documento", x); } });
  const mudando = mudancas > 0 || documentos.fila.andando;

  const grupos: GrupoAnexos[] = gruposDeAnexos(envio, certidoes, det?.previa ?? null, det?.extras ?? [], det?.certidoes_oferecidas ?? null);
  const linhas = grupos.flatMap(g => g.linhas);
  const comCertidao = linhas.some(l => l.certidao || l.acao?.tipo === "certidao");
  const empresas = useEmpresas(podeEditar && comCertidao, versaoCert);
  const pendencias = (det?.pendencias ?? []).map(p => (typeof p === "string" ? p : p.mensagem));
  const vencidas = det?.vencidas ?? [];
  // sem o codigo (servidor de antes), a vencida pela lista dela e o resto como falta
  const itensPendencia: Pendencia[] = det?.pendencias_itens
    ?? pendencias.map(p => ({ codigo: vencidas.includes(p) ? "certidao_vencida" : "falta", mensagem: p }));
  const exige = !!det?.exige_justificativa;
  const bloqueado = !!det?.bloqueio || envio.situacao === "bloqueado";
  const esperando = envio.situacao === "esperando";
  // issue #1018: o envio que um pedido vivo esta' fazendo (outra aba, ou esta antes de recarregar) nao e' retido: mostra o
  // andamento ate' acabar e le os envios de novo
  // o fim vale para a reserva em que foi visto: outro envio (outra reserva) volta a mostrar o andamento
  const [acabouNa, setAcabouNa] = useState<string | null>(null);
  const enviando = fazendo === "enviar";
  useNaVista(enviando || erroJanela, () => noCorpoDaJanela.current?.parentElement?.lastElementChild);
  const saindo = enviando && !confirmar;
  // o botao clicado ja' responde: o Enviar so' muda de cara no que demora
  const atualizando = (ocupado || mudando) && !enviando;
  const atualizandoAVista = useSemPiscar(atualizando ? ATUALIZANDO : null) !== null;
  // o texto ou os anexos mudaram com a confirmacao aberta (o Desfazer, um colega noutra tela): sai so' o que a pessoa leu nela
  if (confirmar && noEditor && confirmar.visto !== noEditor && !enviando) {
    setConfirmar(null);
    setRecusa({ de: "enviar", motivo: "O e-mail mudou: confira o texto e os anexos e envie novamente." });
  }
  const andando = !!envio.envio_reservado_em && !!envio.envio_andamento && !enviando && acabouNa !== envio.envio_reservado_em;
  const andamento = useAndamento(pid, andando || enviando, l => {
    if (!andando) return;
    setAcabouNa(envio.envio_reservado_em ?? null);
    if (l.enviado) void aoMudar({ titulo: "Nota enviada ao órgão.", texto: resumoDoEnvio(envio), marco: true });
    else void reler();
  });
  const preso = !!envio.envio_reservado_em && !andando && !reserva;
  // o envio retido se resolve no aviso da pagina, fora deste passo: quem conferiu os Enviados ja' sabe se o e-mail saiu. A pergunta
  // daqui para, e a frase que mandava conferir sai
  const retido = !!envio.envio_reservado_em && !envio.envio_andamento;
  useEffect(() => (retido ? () => { duvida.resolvida(); setErroJanela(""); setRecusa(r => (r?.de === "enviar" ? null : r)); } : undefined), [retido, duvida]);
  const comCarta = !!det?.carta;
  const assinado = det?.situacao_protocolo === "assinado";
  const montado = det?.situacao_protocolo === "montado" || assinado;
  const mostraJust = exige && !bloqueado;
  const idJust = `${base}-justificativa`;
  const erroJust = tentou && justificativa.trim().length < MIN_JUSTIFICATIVA ? JUSTIFICATIVA_CURTA : undefined;
  const anexosVistos = (det?.previa.anexos ?? []).map(a => ({ nome: a.nome, tamanho: a.tamanho, sha256: a.sha256 }));
  const vencida = linhas.find(l => l.estado === "vencida" && l.certidao);

  // "Enviar a nota": a justificativa (so' a do reajuste sem apostilamento) antes; depois a janela de
  // confirmacao, que e' quem envia
  function pedirEnvio(m: Mensagem) {
    if (pid === null) return;
    if (exige) {
      setTentou(true);
      if (justificativa.trim().length < MIN_JUSTIFICATIVA) { document.getElementById(idJust)?.focus(); return; }
    }
    setErroJanela(""); setRecusa(null);
    setConfirmar({ ...m, visto: noEditor });
  }

  async function enviarConfirmado() {
    if (pid === null || !confirmar) return;
    const m = confirmar, ler = () => situacaoDaNota(pid);
    const leva = JSON.stringify({ para: m.para, copia: m.copia, cco: m.cco, assunto: m.assunto, corpo: m.corpo,
      ...(exige ? { justificativa: justificativa.trim() } : {}),
      confirmadas: pendencias.length > 0 ? pendencias : null, certidoes: det?.certidoes ?? null, anexos: anexosVistos,
      links: (det?.previa.links ?? []).map(l => l.id),
      sugeridos: det ? { para: det.previa.para, copia: det.previa.copia } : null });
    setFazendo("enviar"); setErroJanela(""); setRecusa(null); setReserva(null); setAviso("");
    try {
      // a conexao que cai nao para o envio no servidor: quem diz se o e-mail saiu e' ele
      await conferir<object>(() => mandarEmail(() => api<object>(`/api/notas/envio/${pid}/enviar`, { method: "POST", body: leva }), ler), duvida.saiu(ler, reler), {
        ...semSaber("enviar"), leva, desistiu: duvida.sinal(), recado: () => e => envioNaoConfirmado(e, "a nota", onde),
        // #1006: o fim do envio e' um marco (o visto com o anel): o que saiu, para quem e quando
        feito: r => { esquecerRascunho(rascunho); setFazendo(null); setConfirmar(null); void aoMudar(emailEnviado("Nota enviada ao órgão.", m.para, r)); },
        dizer: motivo => { setErroJanela(j => j && motivo); semSaber("enviar").dizer?.(motivo); },
      });
    } catch (x) { setFazendo(null); await naoSaiu(x); }
  }
  async function naoSaiu(x: unknown) {
    // o que falta mudou desde a leitura: a lista de agora toma o lugar e o envio espera o novo clique, com o texto
    // escrito e o e-mail como estao (a vencida da lista de agora, pela leitura de novo)
    if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "CONFIRMAR_PENDENCIAS") {
      const agora: string[] = x.corpo.pendencias ?? [];
      setConfirmar(null);
      setDet(d => d && { ...d, pendencias: agora, vencidas: (d.vencidas ?? []).filter(v => agora.includes(v)),
        pendencias_itens: x.corpo.itens ?? undefined });
      void reler();
      if (agora.length > 0) setRecusa({ de: "enviar", motivo: "O que falta mudou: confira a lista e envie novamente." });
      return;
    }
    if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "ANEXOS_MUDARAM") {
      setConfirmar(null); recusar("enviar", x); await carregar(); return;
    }
    if (envioReservado(x)) { setConfirmar(null); recusar("enviar", x); return; }
    if (janelaAberta.current) setErroJanela(motivoDoEnvio(x)); else setRecusa({ de: "enviar", motivo: motivoDoEnvio(x) });
    // o e-mail pode ter saido sem o registro final, ou nao se sabe se saiu: a lista relida traz o aviso do envio retido
    if (podeTerFicadoRetido(x)) void reler();
  }

  // issue #956: a escolha das certidoes. A caixa muda no clique e a gravacao vai atras: uma de cada vez e sempre a escolha
  // inteira, para tres cliques seguidos nem se perderem nem chegarem fora de ordem. Recusada, as caixas voltam ao que esta'
  // salvo, com o motivo junto delas. Gravada, o ZIP e o e-mail se montam de novo (sem o aviso de anexos alterados: foi a
  // pessoa quem mudou)
  const oferecidas = det?.certidoes_oferecidas ?? [];
  const escolhidas = escolhaNaTela ?? det?.certidoes ?? [];
  async function gravarEscolha(chaves: string[]) {
    setEscolhaNaTela(chaves); setRecusa(null); setReserva(null);
    porGravar.current = chaves;
    if (gravandoEscolha.current || pid === null) return;      // a volta que ja' corre leva esta
    gravandoEscolha.current = true;
    await mudar(async () => {
      let gravou = false;
      while (porGravar.current) {
        const vez = porGravar.current, leva = JSON.stringify({ certidoes: vez });
        let esperava: string[] | null = null;
        porGravar.current = null;
        try {
          await conferir<unknown>(() => api(`/api/notas/envio/${pid}/certidoes`, { method: "POST", body: leva })
            .catch(x => { esperava = porGravar.current; porGravar.current = null; throw x; }),
          seJa(x => mesmasCertidoes(x.certidoes, vez)), { ...semSaber("certidoes"), leva,
            feito: () => (gravandoEscolha.current ? undefined : reler()) });
          gravou = true;
          porGravar.current ??= esperava;                      // a resposta se perdeu, mas esta valeu: a que esperava vai em seguida
          setDet(d => d && { ...d, certidoes: vez });          // a releitura pode falhar: a caixa ja' diz o que esta' salvo
        } catch (x) {
          if (porGravar.current) continue;                     // outro clique no meio: a proxima gravacao leva as duas
          setEscolhaNaTela(null);
          if (!semResposta(x)) void reler(true);               // a de antes, sem resposta, pode ter valido
          recusar("certidoes", x, semResposta(x) && mensagem(x) !== SEM_CONEXAO ? "" : "As certidões não foram salvas.");
        }
        if (gravou && !porGravar.current) { gravou = false; anexosLidos.current = null; await reler(); }
      }
      gravandoEscolha.current = false;
      setEscolhaNaTela(null);
    });
  }
  function marcarCertidao(chave: string, sim: boolean) {
    const nova = sim ? [...new Set([...escolhidas, chave])].sort() : escolhidas.filter(k => k !== chave);
    void gravarEscolha(nova);
  }

  /** Para `entrou`: o envio ja' comecado destas medicoes, com o oficio digitado. */
  const comecou = (ids: number[], numero?: string): Entrou<number> => async () => {
    const { envios } = await api<ListaEnvios>("/api/notas/a-enviar");
    const id = envios.find(e => JSON.stringify([...e.medicao_ids].sort()) === JSON.stringify([...ids].sort()))?.protocolo_id;
    if (!id || numero === undefined) return id;
    return mesmoOficio(numero, (await api<{ numero_oficio: string | null }>(`/api/protocolos/${id}`)).numero_oficio) ? id : null;
  };
  function juntar(o: Envio, descartarCarta = false): Promise<void> {
    const ids = [...new Set([...envio.medicao_ids, ...o.medicao_ids])].sort((a, b) => a - b);
    return agir(`juntar:${o.chave}`, () => iniciarEnvio(envio.contrato_id, ids, undefined, false, descartarCarta), comecou(ids), {
      feito: () => { mostrar({ titulo: "Nota juntada ao e-mail.", texto: resumoDoEnvio(o) }); return recarregarEnvios(); },
    }, () => void juntar(o, true));
  }

  function comecarComOficio(descartarCarta = false) {
    setTentouOficio(true);
    if (!oficio.trim()) { document.getElementById(`${base}-oficio`)?.focus(); return; }
    void agir("oficio", () => iniciarEnvio(envio.contrato_id, envio.medicao_ids, oficio, false, descartarCarta), comecou(envio.medicao_ids, oficio),
      { leva: oficio, formulario: true, feito: () => { esquecerRascunho(guardaDoOficio); return recarregarEnvios(); } }, () => comecarComOficio(true));
  }

  // a FRC assinada e a regularidade do mes, anexadas na propria linha do que falta. `aoEntrar`: com o envio ja' lido de novo, ou
  // nao, se a leitura falhou
  const envioLido = useRef(envio);
  useEffect(() => { envioLido.current = envio; }, [envio]);
  async function anexarItem(acao: AcaoDeAnexar, subida: EnvioDeArquivo, f: File, aoEntrar: (relido: boolean) => void) {
    const frc = acao.tipo === "frc", rota = frc ? `/api/medicoes/${acao.medicaoId}/notas` : "/api/documentos/regularidades";
    const fd = new FormData(), antes = envio;
    fd.append("arquivo", f);
    if (frc) fd.append("tipo_doc", "fatura"); else fd.append("entidade_id", String(acao.entidadeId));
    const entrou = async () => {
      const { empresas } = await api<{ empresas: ComRegularidade[] }>("/api/documentos");
      const vigente = empresas.find(e => acao.tipo === "regularidade" && e.entidade_id === acao.entidadeId)?.regularidade?.regularidade;
      return vigente && await mesmoArquivo(f, vigente) ? vigente : null;
    };
    setSaiuDe(null);
    type Anexado = { saiu_de?: SaiuDe | null; sha256?: string; frc_renumerada?: number | null; frc_numero_anterior?: number; frc_data_da_assinada?: boolean };
    await mudar(() => subida.enviar<Anexado>(rota, fd, entrou, { ...(frc && { reenvia: r => r }), feito: async r => {
      setSaiuDe(r?.saiu_de ?? null);
      if (frc && r?.frc_renumerada) {
        const anterior = r.frc_numero_anterior ? `Antes era o nº ${r.frc_numero_anterior}.` : "";
        const data = r.frc_data_da_assinada === false ? "Não foi possível confirmar a data da assinada. A nova FRC traz a data de hoje." : "";
        mostrar({ titulo: `FRC gerada de novo com o nº ${r.frc_renumerada} da assinada.`, texto: [anterior, data].filter(Boolean).join(" ") });
      } else {
        mostrar({ titulo: frc ? "FRC assinada anexada." : "Regularidade anexada.", texto: f.name });
      }
      await depoisDeAnexar();
      aoEntrar(envioLido.current !== antes);
    } }).catch(x => { if (envioReservado(x)) recusar("falta", x); }));
  }

  // #1046: remover age no primeiro clique. O documento tem o Desfazer de 15 s, que o servidor honra; a resposta dele vem no
  // mesmo canto da mensagem, tambem para quem ja' foi a outra pagina. Para o link do OneDrive o servidor ainda nao desfaz
  function tirar(chave: string, nome: string, acao: Extract<AcaoAnexo, { id: number }>) {
    const documento = acao.tipo === "extra", prazo = prazoDoDesfazer();
    return agir(`remover:${chave}`, () => api<unknown>(`/api/protocolos/${pid}/${documento ? "pecas" : "links"}/${acao.id}/remover`, { method: "POST", body: "{}" }),
      seJa(x => !(documento ? x.extras : x.previa.links ?? []).some(y => y.id === acao.id)), {
        feito: () => {
          mostrar(documento ? { titulo: "Anexo removido.", texto: nome, ...desfazerAte(prazo, () => void trazerDeVolta(acao.id, nome)) }
            : { titulo: "Link removido.", texto: nome });
          return relerAberto();
        },
      });
  }
  const desfazer = useDesfazer();
  const trazerDeVolta = (id: number, nome: string) => mudar(async () => {
    await desfazer({ chave: `anexo-${id}`, nome, feito: "Anexo de volta.", reler: () => relerAberto(true),
      trazer: () => api(`/api/protocolos/${pid}/pecas/${id}/desfazer-remocao`, { method: "POST", body: "{}" }),
      voltou: async () => (await api<Det>(`/api/notas/envio/${pid}`)).extras.some(x => x.id === id) });
  });

  function tirarCarta(chave: string, nome: string, sha256: string) {
    if (emailMexido && !window.confirm("Remover a carta assinada? O e-mail será montado novamente e o texto editado será mantido.")) return;
    const prazo = prazoDoDesfazer();
    const url = `/api/protocolos/${pid}/assinado`;
    return agir<{ remocao_id?: number }>(`remover:carta-${chave}`,
      () => api(`${url}/remover`, { method: "POST", body: JSON.stringify({ sha256 }) }),
      async () => (await api<Det>(`/api/notas/envio/${pid}`)).situacao_protocolo === "montado" ? {} : null, {
        leva: sha256,
        feito: ({ remocao_id }) => {
          const voltar = () => mudar(() => desfazer({
            chave: `carta-${pid}-${remocao_id}`, nome, feito: "Carta assinada de volta.", reler: () => relerAberto(true),
            trazer: () => api(`${url}/${remocao_id}/desfazer-remocao`, { method: "POST", body: "{}" }),
            voltou: async () => (await api<{ assinado_sha256: string | null }>(`/api/protocolos/${pid}`)).assinado_sha256 === sha256,
          }));
          mostrar({ titulo: "Carta assinada removida.", texto: nome, ...(remocao_id && desfazerAte(prazo, () => void voltar())) });
          return relerAberto();
        },
      });
  }

  // #1090: a carta assinada, uma por vez (duas soltas juntas nao viram uma so', com a outra sumindo sem aviso), com o
  // andamento na ficha dela. Entregue, o servidor a le ("Conferindo…"); a conferencia das paginas segue depois, no selo
  async function anexarAssinada(arquivos: File[]) {
    const [f] = arquivos;
    if (!f || pid === null) return;
    // a montagem apaga a assinada que o servidor tem: a que chega no meio dela sumiria. Recusada, a página se lê de novo: a carta
    // (ou o nº dela) pode ter mudado noutra página
    const motivo = cartaAssinada.enviando ? ESPERE_A_CARTA : fazendo === "montar" ? "Espere a carta nova, que está sendo montada."
      : arquivos.length > 1 ? "Solte uma carta assinada por vez." : ehPdf(f) ? "" : `Somente PDF: ${f.name}`;
    cartaAssinada.esquecer();
    setRecusa(motivo ? { de: "assinada", motivo } : null);
    if (motivo) return;
    const fd = new FormData();
    fd.append("arquivo", f);
    const entrou: Entrou<unknown> = async () => {
      const x = await api<{ assinado_sha256?: string | null }>(`/api/protocolos/${pid}`);
      return await mesmoArquivo(f, { sha256: x.assinado_sha256 ?? null }) ? x : null;
    };
    await mudar(() => cartaAssinada.enviar(`/api/protocolos/${pid}/assinado`, fd, entrou, { feito: () => {
      mostrar({ titulo: "Carta assinada anexada.", texto: f.name });
      return relerAberto();
    } }).catch(x => { if (envioReservado(x)) recusar("assinada", x); void relerAberto(true); }).finally(() => setRecusa(r => (r?.motivo === ESPERE_A_CARTA ? null : r))));
  }

  // a conferencia que nao terminou (o servidor reiniciou, o PDF demorou): "Tentar novamente" roda outra
  const conferirDeNovo = () => agir("conferir", () => api<unknown>(`/api/protocolos/${pid}/conferir`, { method: "POST", body: "{}" }),
    seJa(x => !!x.carta?.conferencia && x.carta.conferencia.situacao !== "nao_terminou"), { feito: () => relerAberto() });

  // esta tela nao mostra o texto da carta: o gravado sem o campo do termo da' lugar ao padrao
  const montar = () => {
    const leva = JSON.stringify({ refazer_texto: true, ...(dataCarta && dataCarta !== hojeLocal() ? { data: dataCarta } : {}) });
    const montada = seJa(x => x.situacao_protocolo === "montado" && !x.remontar && (x.carta?.data ?? dataCarta) === dataCarta);
    return agir<Montada>("montar", () => api(`/api/protocolos/${pid}/montar`, { method: "POST", body: leva }), async () => {
      const x = await montada(), numero_oficio = x?.carta?.oficio;
      return x && { numero_oficio, numero_mudou: mudouDeAno(det?.carta?.oficio, numero_oficio) };
    }, {
      leva, feito: r => {
        setRecusa(null);                             // "Espere a carta nova" nao vale mais
        cartaAssinada.esquecer();                    // a assinada recusada e' da carta de antes: "Tentar novamente" a poria nesta
        mostrar({ titulo: "Carta montada.", texto: r?.numero_mudou ? `Nº ${r.numero_oficio}, com o ano da data da carta.` : undefined });
        return reler();
      },
    });
  };

  // o nº digitado errado se corrige até o envio; a carta montada leva o antigo e deixa de valer
  function trocarNumero() {
    const novo = (trocaDoNumero ?? "").trim();
    if (!novo) { document.getElementById(`${base}-troca`)?.focus(); return; }
    void agir("numero", () => api<{ numero_oficio: string }>(`/api/protocolos/${pid}/numero-oficio`, { method: "POST", body: JSON.stringify({ numero_oficio: novo }) }),
      () => api<{ numero_oficio: string }>(`/api/protocolos/${pid}`).then(x => (mesmoOficio(novo, x.numero_oficio) ? x : null)), {
        leva: novo, formulario: true, feito: () => {
          setTrocaDoNumero(null);
          mostrar({ titulo: "Nº do ofício trocado.", texto: montado ? "Monte a carta de novo com ele." : undefined });
          return reler();
        },
      });
  }

  // a certidao que falta ou venceu: a janela do anexo (com Corrigir), sem sair da medicao
  function abrirCertidao(entidadeId: number, chave: string | null) {
    setAlvoCert({ entidadeId, chave });
    anexar.current?.escolher(chave ?? undefined, entidadeId);
  }
  const depoisDaCertidao = async () => { setVersaoCert(v => v + 1); await depoisDeAnexar(); };
  const empresaDe = (entidadeId: number) => empresas?.find(x => x.entidade_id === entidadeId);
  function emitirDe(cert: LinhaAnexo["certidao"]) {
    if (!cert) return null;
    const emp = empresaDe(cert.entidadeId);
    const c = emp?.certidoes.find(x => (cert.chave ? x.chave === cert.chave : x.tipo === cert.tipo));
    if (!emp || !c?.link_emissao) return null;
    return <BotaoEmitir link={c.link_emissao} empresa={emp.entidade} cnpj={emp.cnpj} certidao={c.tipo} className="k-botao--texto" />;
  }

  // a recusa da acao, no lugar dela, ate' o proximo ato; com o envio retido por outra pessoa (409), ja' com o "Liberar", que
  // confirma ali mesmo
  const recusaDe = (...acoes: string[]): ReactNode => {
    if (!recusa || !acoes.includes(recusa.de.split(":")[0])) return null;
    if (recusa.descartar) {
      return (
        <Aviso tom="ruim" papel="alert" acoes={<>
          <Botao pequeno onClick={() => { setRecusa(null); void (pid === null ? recarregarEnvios() : reler()); }}>{pid === null ? "Abrir esse envio" : "Manter a carta"}</Botao>
          <Botao tom="perigo" pequeno disabled={ocupado} onClick={recusa.descartar}>Descartar a carta</Botao></>}>{recusa.motivo}</Aviso>
      );
    }
    if (!reserva || pid === null) return <Recusa>{recusa.motivo}</Recusa>;
    return (
      <div className="ta-legado">
        {/* concluido o registro, a nota foi enviada e sai desta lista: quem se le de novo e' a pagina */}
        <LiberarEnvio tabela="protocolos" id={pid} reserva={reserva} aoLiberar={concluido => { duvida.resolvida(); if (concluido) void aoMudar(concluido); else void reler(); }} />
      </div>
    );
  };

  function acaoDaLinha(l: LinhaAnexo): ReactNode {
    if (!podeEditar) return null;
    const acao = l.acao;
    const emitir = l.estado !== "ok" ? emitirDe(l.certidao) : null;
    if (!acao) return emitir;
    if (acao.tipo === "regularidade" || acao.tipo === "frc") return null;      // LinhaDeAnexar
    if (acao.tipo === "certidao") {
      // sem o painel de Documentos (falha de leitura), a certidao se anexa em Documentos
      if (!empresas) return <>{emitir}<Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "documentos" }} aria-label={`Anexar ${l.texto} em Documentos`}>Anexar</Link></>;
      return <>{emitir}<Botao pequeno disabled={ocupado} onClick={() => abrirCertidao(acao.entidadeId, acao.chave)} aria-label={`Anexar ${l.texto}`}>Anexar</Botao></>;
    }
    if (acao.tipo === "documentos") return <Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "documentos" }} aria-label={`Anexar ${l.texto} em Documentos`}>Anexar</Link>;
    if (acao.tipo === "notas") return <Botao pequeno onClick={aoIrNotas}
      aria-label={acao.rotulo ? `${acao.rotulo}: ${l.texto}, no passo Notas` : `Anexar ${l.texto} no passo Notas`}>{acao.rotulo ?? "Anexar"}</Botao>;
    return <Botao pequeno {...botaoDe(`remover:${l.chave}`)} gerundio="Removendo…" aria-label={`Remover ${l.texto} do e-mail`}
      onClick={() => void tirar(l.chave, l.texto, acao)}>Remover do e-mail</Botao>;
  }

  const linhaDe = (l: LinhaAnexo): ReactNode => {
    const { acao } = l;
    const linha = { icone: ICONE_LINHA[l.estado], titulo: l.texto, apoio: apoioDaLinha(l), valor: l.valor != null ? brl(l.valor) : undefined };
    return podeEditar && (acao?.tipo === "regularidade" || acao?.tipo === "frc")
      ? <LinhaDeAnexar key={l.chave} {...linha} rotulo={l.texto} aoAnexar={(subida, f, aoEntrar) => anexarItem(acao, subida, f, aoEntrar)}
          seContinuaFaltando={acao.tipo === "regularidade" ? "O arquivo foi anexado, mas é de outro mês." : undefined} />
      : <LinhaLista key={l.chave} {...linha} acao={acaoDaLinha(l)} />;
  };

  // um link a mais, com este nome e este endereco, e' o que se mandou: o servidor aceita repetido, e ele iria duas vezes
  const adicionarLink = (nome: string, url: string) => {
    const antes = (det?.previa.links ?? []).map(l => l.id), leva = JSON.stringify({ nome, url });
    return agir("link", () => api<unknown>(`/api/protocolos/${pid}/links`, { method: "POST", body: leva }),
      seJa(x => !!x.previa.links?.some(l => l.nome === nome && l.url === url && !antes.includes(l.id))), {
        leva, formulario: true,
        feito: async (_r, aberto) => { mostrar({ titulo: "Link adicionado.", texto: nome }); await relerAberto(); documentos.linkEntrou(nome, url, aberto); },
      });
  };
  const anexarDocumento = podeEditar && pid !== null && (
    <AnexarDocumento documentos={documentos} botaoDoLink={botaoDe("link")} aoAdicionarLink={adicionarLink} recusa={recusaDe("documento", "link")} />
  );

  const { prontas, total } = contagem(linhas);
  const idAnexos = `${base}-anexos`;
  // issue #997: com o e-mail montado, os anexos que vao ficam dentro dele (as fichas); ao lado, so' o que falta e por
  // isso nao vai, com a acao de hoje. Sem nada faltando, o cartao sai e a pagina mostra o Resumo. Sem o e-mail (o no do
  // oficio, a espera da outra metade), a lista inteira fica ao lado, como antes. Pelo protocolo, e nao pela previa lida,
  // para o lado nao trocar de lista quando a previa chega
  const emailComAnexos = pid !== null && (!podeEditar || !esperando);
  const faltas = faltasDoEnvio(linhas);
  const ladoFalta = faltas.length === 0 ? null : (
    <section className="k-cartao" aria-labelledby={idAnexos}>
      <header className="k-cartao__cabeca"><div className="k-cartao__titulos"><div className="k-cartao__titulo-linha">
        <h2 className="k-titulo-cartao" id={idAnexos}>Falta no e-mail</h2>
        <Selo tom={faltas.some(l => l.estado === "vencida") ? "ruim" : "alerta"}>{String(faltas.length)}</Selo>
      </div></div></header>
      <div className="k-cartao__corpo">
        <Lista>{faltas.map(linhaDe)}</Lista>
        {recusaDe("falta")}
      </div>
    </section>
  );
  const anexos = emailComAnexos ? ladoFalta : (
    <section className="k-cartao" aria-labelledby={idAnexos}>
      <header className="k-cartao__cabeca"><div className="k-cartao__titulos"><div className="k-cartao__titulo-linha">
        <h2 className="k-titulo-cartao" id={idAnexos}>Anexos do e-mail</h2>
        {total > 0 && <Selo tom={tomDe(linhas)}>{`${prontas} de ${total}`}</Selo>}
      </div></div></header>
      <div className="k-cartao__corpo k-pilha k-pilha--3">
        {grupos.map(g => {
          const c = contagem(g.linhas);
          return (
            <div key={g.titulo} className="k-pilha k-pilha--2">
              <div className="k-cartao__titulo-linha">
                <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">{g.titulo}</h3>
                <Selo tom={tomDe(g.linhas)} pequeno>{`${c.prontas} de ${c.total}`}</Selo>
              </div>
              <Lista>{g.linhas.map(linhaDe)}</Lista>
            </div>
          );
        })}
        {recusaDe("falta", "remover")}
        {anexarDocumento && <div className="k-cartao__pe">{anexarDocumento}</div>}
      </div>
    </section>
  );

  const r = resumoDe(envio);
  const registraveis = todos.filter(e => e.situacao !== "esperando");
  const podeRegistrar = podeEditar && !esperando;
  const outrasAqui = podeEditar && !esperando ? outras.filter(o => o.situacao !== "esperando" && o.familia === envio.familia) : [];
  const cab = <CabecaBloco titulo="E-mail ao órgão" h="h3" sub={resumoDoEnvio(envio)} />;

  const btFora = podeRegistrar && (
    <Botao tom="contorno" igual icone="lapis" disabled={enviando || atualizandoAVista} onClick={() => { if (!atualizando) setFora(true); }}>Registrar envio externo</Botao>
  );
  // sempre na Dica, com ou sem texto: parado ou nao, e' o mesmo botao, do mesmo tamanho
  const btEnviar = (texto: string, enviar?: () => void, dica?: string) => (
    <Dica texto={dica} alinhar="fim">
      <Botao tom="cheio" igual icone="correio" aria-disabled={!!dica} disabled={!enviar && !dica} ocupado={!!enviar && enviando} onClick={enviar}
        aria-describedby={!enviar && !dica && pendencias.length > 0 ? `${base}-falta` : undefined}>{texto}</Botao>
    </Dica>
  );
  const saiPara = <p className="k-form__nota">Confira a prévia acima. O envio é feito pela sua conta, depois da confirmação.</p>;
  const rodapeDoEmail = (enviar: () => void, descartar: ReactNode) => {
    if (bloqueado) return <Rodape lado={descartar}>{btFora}{btEnviar("Envio bloqueado")}</Rodape>;
    if (comCarta && !assinado) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "Libera depois de anexar o assinado.")}</Rodape>;
    if (andando || saindo) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviando…", undefined, "O e-mail está saindo")}</Rodape>;
    if (preso) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "Há um envio retido")}</Rodape>;
    // enquanto outra acao muda o que o e-mail leva, ele nao sai; quem gira e' o botao dela
    if (atualizandoAVista) return <>{saiPara}<Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "O e-mail está sendo atualizado")}</Rodape></>;
    // issue #956: com o que falta ou a certidao vencida, o botao segue; a janela de confirmacao lista os dois
    return <>{saiPara}<Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", enviar)}</Rodape></>;
  };
  // a recusa que fechou a janela de confirmacao fica junto do botao que a abriu
  const pe = (enviar: () => void, descartar: ReactNode) => <>{recusaDe("enviar")}{rodapeDoEmail(enviar, descartar)}</>;

  // a justificativa do reajuste sem apostilamento (#278), gravada com o envio
  const campoJust = (rotulo: string, placeholder: string) => (
    <Campo rotulo={rotulo} id={idJust} obrigatorio ajuda={AJUDA_JUSTIFICATIVA} erro={erroJust}>
      <textarea id={idJust} name="justificativa" className="k-campo__entrada" rows={3} maxLength={2000} value={justificativa}
        placeholder={placeholder} aria-invalid={erroJust ? true : undefined} aria-describedby={erroJust ? `${idJust}-erro` : undefined}
        onChange={ev => setJustificativa(ev.target.value)} />
    </Campo>
  );
  const depois = mostraJust && campoJust("Justificativa", "Motivo do envio…");

  // issue #956 (P19), #997 e #1094: as certidoes do envio, dentro do e-mail, depois das fichas. Fechadas, uma linha:
  // quantas vao e, so' quando existe, o problema (vencida, vencendo, exigida fora do envio, revogada), com o Emitir.
  // Abertas, a grade: uma linha por certidao, uma coluna por empresa, e a celula liga ou desliga a certidao no envio
  // (no consorcio sao 20, que como lista empurravam o corpo do e-mail para o fim). A exigida sem certidao nenhuma fica
  // no que falta, ao lado; desmarcar a exigida vira o que falta, sem motivo
  const empresasCert = [...new Map(oferecidas.map(x => [x.entidade_id, x.entidade])).entries()];
  const idEscolha = `${base}-certidoes`;
  const naEscolha = oferecidas.filter(naEscolhaDoEnvio);
  const certAberta = naEscolha.length > 0 && !!verCert;
  const verbo = podeEditar ? "Escolher" : "Ver";
  const marcadaAgora = (x: CertidaoOferecida) => escolhidas.includes(x.chave);
  const problemas = naEscolha.flatMap(x => {
    const p = problemaDaCertidao(x, marcadaAgora(x));
    return p ? [{ x, ...p }] : [];
  });
  const comEmpresa = (x: CertidaoOferecida) => (empresasCert.length > 1 ? `${x.rotulo} · ${x.entidade}` : x.rotulo);
  const totalCert = oferecidas.filter(x => x.certidao_id !== null).length;
  // "Salvando…" toma o lugar do fim da conta: um texto a mais quebrava a linha no celular e as caixas desciam sob o dedo
  const contaCert = [`${escolhidas.length} de ${totalCert} no envio`,
    escolhaDemora ? "Salvando…" : empresasCert.length > 1 ? `${empresasCert.length} empresas` : null].filter(Boolean).join(" · ");
  const tiposCert = [...new Map(naEscolha.map(x => [x.tipo, x.rotulo])).entries()];
  const escolha = naEscolha.length > 0 && (
    <div className="medicao-certidoes" id={idEscolha} role="group" aria-labelledby={`${idEscolha}-titulo`}>
      <div className="medicao-certidoes__resumo">
        <IconeKit nome="pasta" className="k-icone--16" />
        <span className="k-texto k-texto--forte" id={`${idEscolha}-titulo`}>Certidões do envio</span>
        <span className="k-texto k-texto-fraco">{contaCert}</span>
        {problemas.length === 0 && !escolhaDemora && <Selo tom="bom" pequeno>em dia</Selo>}
        <button type="button" className="k-botao k-botao--texto k-botao--pequeno medicao-certidoes__abrir" aria-expanded={certAberta}
          aria-controls={certAberta ? `${idEscolha}-grade` : undefined} aria-label={`${verbo} as certidões`}
          onClick={() => setVerCert(!certAberta)}>{certAberta ? "Fechar" : verbo}</button>
      </div>
      {certAberta && (
        <div className="medicao-certidoes__rolagem" id={`${idEscolha}-grade`}>
          <table className="medicao-certidoes__grade" aria-label="Certidões do envio por empresa">
            <thead><tr>
              <th scope="col"><span className="k-so-leitor">Certidão</span></th>
              {empresasCert.map(([id, nome]) => <th key={id} scope="col" title={nome}>{nome}</th>)}
            </tr></thead>
            <tbody>
              {tiposCert.map(([tipo, rotulo]) => (
                <tr key={tipo}>
                  <th scope="row">{rotulo}</th>
                  {empresasCert.map(([id, nome]) => {
                    const x = naEscolha.find(c => c.tipo === tipo && c.entidade_id === id);
                    if (!x) return <td key={id} className="medicao-certidoes__vazia">—</td>;
                    const marcada = marcadaAgora(x);
                    const [tom, selo] = seloDaCertidao(x);
                    const ajuda = textoDaCertidao(x);
                    return (
                      <td key={id}>
                        <label className={`medicao-certidoes__celula${marcada ? "" : " medicao-certidoes__celula--fora"}`} title={ajuda}>
                          <input className="k-marcar__caixa" type="checkbox" checked={marcada}
                            disabled={!podeEditar || preso || x.certidao_id === null}
                            aria-label={`${x.rotulo} de ${nome}: ${selo}`} aria-description={ajuda}
                            onChange={ev => { if (podeEditar && !preso && x.certidao_id !== null) marcarCertidao(x.chave, ev.target.checked); }} />
                          <Selo tom={tom} pequeno>{selo}</Selo>
                        </label>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {recusaDe("certidoes")}
      {/* embaixo da grade: a certidao desmarcada vira um problema a mais, e a lista em cima empurraria a proxima caixa */}
      {problemas.length > 0 && (
        <ul className="medicao-certidoes__problemas">
          {problemas.map(({ x, tom, texto }) => {
            const emitir = podeEditar && x.certidao_id !== null && (x.situacao === "vencida" || x.situacao === "vencendo")
              ? emitirDe({ entidadeId: x.entidade_id, chave: x.tipo, entidade: x.entidade, tipo: x.rotulo }) : null;
            return (
              <li key={x.chave} className="medicao-certidoes__problema">
                <Selo tom={tom} pequeno>{texto}</Selo>
                <span className="k-texto">{comEmpresa(x)}</span>
                {emitir}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  // issue #997: os anexos dentro do e-mail, como no Outlook: uma ficha por arquivo da previa (o que o servidor envia) e
  // por link do OneDrive; o documento complementar e o link com o remover. A
  // ficha do .zip das certidoes leva a contagem e abre a escolha; sem o .zip (nenhuma escolhida, ou a carta que as leva
  // dentro), a escolha abre pelo botao ao lado das fichas
  // O servidor também inclui na prévia o pacote montado para baixar. Só a versão assinada entra no e-mail.
  const todasAsFichas = det ? fichasDoEmail(det.previa, det.extras ?? [])
    .filter(f => f.origem !== "pacote" || !comCarta || det.situacao_protocolo !== "montado") : [];
  const nCert = (det?.certidoes ?? []).length;
  const fichas = juntarZipsDeCertidoes(todasAsFichas, nCert, (det?.previa.anexos ?? []).filter(a => a.origem === "certidoes"));
  const acoesDaFicha = (f: FichaAnexo): ReactNode => {
    if (!podeEditar) return null;
    if (f.origem === "pacote" && comCarta && assinado && pid !== null && !envio.envio_reservado_em) {
      const sha = det.previa.anexos.find(a => a.origem === "pacote")?.sha256;
      return sha && <Tirar rotulo={`Remover ${f.nome} do e-mail`} desligado={ocupado || mudando}
        aoTirar={() => void tirarCarta(f.chave, f.nome, sha)} />;
    }
    const acao = f.acao;
    if (!acao) return null;
    return <Tirar rotulo={`Remover ${f.nome} do e-mail`} desligado={ocupado}
      aoTirar={() => void tirar(f.chave, f.nome, acao)} />;
  };
  const anexosDoEmail = det && (fichas.length > 0 || naEscolha.length > 0 || (podeEditar && pid !== null)) && (
    <>
      {fichas.length > 0 && (
        <ul className="medicao-anexos">
          {fichas.map(f => {
            const saindo = fazendo === `remover:${f.origem === "pacote" ? "carta-" : ""}${f.chave}`;
            const acoes = acoesDaFicha(f);
            return (
              <li key={f.chave} className="k-anexo-arquivo" data-estado={saindo ? "enviando" : undefined}>
                <span className="k-anexo-arquivo__icone">{saindo ? <Girador /> : <IconeKit nome={f.icone} />}</span>
                <span className="k-anexo-arquivo__texto">
                  <span className="k-anexo-arquivo__nome" title={f.nome}>
                    {f.url ? <a className="k-link" href={f.url} target="_blank" rel="noreferrer noopener">{f.nome}</a> : f.nome}
                  </span>
                  <span className="k-anexo-arquivo__detalhe">{saindo ? "Removendo…" : f.detalhe}</span>
                </span>
                {acoes && <span className="k-anexo-arquivo__acoes">{acoes}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {recusaDe("remover")}
      {escolha}
      {anexarDocumento}
    </>
  );

  // a carta (MTPAR, SES, prefeituras): o oficio, montar, baixar para assinar e devolver assinada. Issue #956 (parte B):
  // o selo da conferencia do assinado e "Tentar novamente" so' na que nao terminou; na MTPAR com mais de uma nota, os
  // numeros das cartas (uma por NF) vao juntos
  const conf = det?.carta?.conferencia ?? null;
  const naoConferida = assinado && (!conf || conf.situacao === "nao_terminou");
  const cartasNf = det?.carta?.cartas ?? [];
  const arquivoCarta = `Ofício ${(cartasNf.length > 1 ? cartasNf.map(c => c.numero_oficio).join(" e ") : det?.carta?.oficio ?? "").replace(/\//g, "-")}.pdf`;
  const carta = comCarta && det && pid !== null && (
    <div className="k-pilha k-pilha--3">
      <Pares itens={[[cartasNf.length > 1 ? "Ofícios" : "Ofício", podeEditar && trocaDoNumero === null
        ? <span key="oficio" className="k-botao-lista">{det.carta?.oficio ?? "—"}<BotaoLink disabled={ocupado || mudando || preso || andando}
            onClick={() => { limparRecusa(); setTrocaDoNumero(oficioAtual); }}>Trocar o nº</BotaoLink></span>
        : det.carta?.oficio ?? "—"],
        ["Carta", montado ? <Baixar key="carta" href={pacote} nome={arquivoCarta}>{arquivoCarta}</Baixar> : "a montar"],
        ...(assinado ? [["Assinada", <span key="conf" className="k-botao-lista">{seloDaConferencia(conf, true)}
          {podeEditar && naoConferida && <Botao pequeno {...botaoDe("conferir", cartaAssinada.enviando)} aria-label="Tentar novamente a conferência da carta assinada"
            onClick={() => void conferirDeNovo()}>Tentar novamente</Botao>}</span>] as Par] : [])]} />
      {podeEditar && trocaDoNumero !== null && (
        <form className="k-pilha k-pilha--3" noValidate aria-label="Trocar o nº do ofício" onSubmit={ev => { ev.preventDefault(); trocarNumero(); }}>
          <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
            <Trava fechada={fazendo === "numero"}><Campo rotulo={cartasNf.length > 1 ? "Nº da primeira carta" : "Nº do ofício"} id={`${base}-troca`} obrigatorio
              ajuda={numeroConferido?.na_carta} erro={trocaDoNumero.trim() ? undefined : "Informe o nº do ofício."}>
              <input id={`${base}-troca`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40}
                autoFocus placeholder="ex.: 362/2026…" value={trocaDoNumero} onChange={ev => setTrocaDoNumero(ev.target.value)} />
            </Campo></Trava>
            <Botao tom="cheio" type="submit" {...botaoDe("numero", mudando)} gerundio="Salvando…">Salvar o nº</Botao>
            <Botao disabled={ocupado} onClick={() => { limparRecusa(); setTrocaDoNumero(null); }}>Cancelar</Botao>
          </div>
          {montado && <Aviso tom="alerta" linha>{`A carta ${assinado ? "assinada" : "montada"} deixa de valer: ela leva o nº de antes.`}</Aviso>}
          <AvisoNumeroUsado numero={numeroConferido} />
        </form>
      )}
      {trocaDoNumero === null && itensPendencia.filter(x => x.codigo === "oficio_repetido").map(x => (
        <Aviso key={x.mensagem} tom="alerta" linha papel="status">{x.mensagem}</Aviso>
      ))}
      {recusaDe("numero")}
      {podeEditar && (det.situacao_protocolo === "rascunho" || det.remontar) && (
        <Campo rotulo="Data da carta" id={`${base}-data-carta`}>
          <input id={`${base}-data-carta`} type="date" className="k-campo__entrada" autoComplete="off" max={hojeLocal()}
            value={dataCarta} disabled={ocupado} onChange={ev => setDataCarta(ev.target.value)} />
        </Campo>
      )}
      {podeEditar && (
        <div className="k-botao-lista">
          {(det.situacao_protocolo === "rascunho" || det.remontar) && (
            <Botao tom={montado && !det.remontar ? "contorno" : "cheio"} pequeno gerundio="Montando…"
              {...botaoDe("montar", mudando || (!!det.bloqueio && !det.remontar_liberado))}
              onClick={() => void montar()}>{det.remontar ? "Montar novamente" : "Montar a carta"}</Botao>
          )}
          {montado && <Baixar cara="botao" pequeno controle={paraAssinar} href={pacote} nome={arquivoCarta}>Baixar para assinar</Baixar>}
        </div>
      )}
      <FalhaAoBaixar controle={paraAssinar} />
      {podeEditar && montado && (
        <Soltar texto={assinado ? "Arraste a carta assinada para trocar" : "Arraste a carta assinada"} linha aceitar=".pdf,application/pdf"
          varios aoEscolher={fs => void anexarAssinada(fs)} />
      )}
      <FichaDoEnvio envio={cartaAssinada} aoTentar={f => void anexarAssinada([f])} />
      {recusaDe("montar", "conferir", "assinada")}
      {conf?.situacao === "terminou" && !conf.ok && (
        <Aviso tom="alerta" titulo="Confira a carta assinada">{conf.avisos.map(a => a.mensagem).join(" ")}</Aviso>
      )}
    </div>
  );

  // o topo: o seletor dos dois e-mails, juntar, conferencia das notas, espera, trava e os avisos
  const topo = (
    <>
      {seletor}
      {outrasAqui.map(o => (
        <Aviso key={o.chave} tom="info" linha papel="status"
          acoes={<Botao pequeno {...botaoDe(`juntar:${o.chave}`, mudando)} gerundio="Juntando…" onClick={() => void juntar(o)}
            aria-label={`${fazendo === `juntar:${o.chave}` ? "Juntando" : "Juntar"} ${o.descricao} neste e-mail`}>Juntar neste e-mail</Botao>}>
          Há 1 nota desta obra ainda não enviada: <strong>{resumoDoEnvio(o)}</strong>
        </Aviso>
      ))}
      {recusaDe("juntar")}
      <ConferenciaNotas envios={[envio]} />
      {esperando && (
        <Aviso tom="alerta" linha papel="status"
          acoes={podeEditar && pronta ? <BotaoLink onClick={aoSemAOutra}>
            {pronta.tipo !== "reajuste" ? "Enviar a medição sem o reajuste…" : "Enviar o reajuste sem a medição…"}</BotaoLink> : undefined}>
          <strong>{`Aguardando as notas d${envio.espera?.tipo !== "reajuste" ? "a medição" : "o reajuste"}.`}</strong>
        </Aviso>
      )}
      {bloqueado && (
        <Aviso tom="ruim" linha papel="alert"><strong>Envio bloqueado.</strong> {(det?.bloqueio ?? r.motivo).replace(/^Envio bloqueado:?\s*/i, "")}</Aviso>
      )}
      {/* issue #956: a certidao vencida nao trava; o alerta fica, com o Anexar da nova */}
      {vencida && (
        <Aviso tom="ruim" linha papel="status"
          acoes={podeEditar && vencida.certidao ? <Botao pequeno disabled={ocupado} onClick={() => abrirCertidao(vencida.certidao!.entidadeId, vencida.certidao!.chave)}>
            Anexar a certidão nova</Botao> : undefined}>
          <strong>Certidão vencida:</strong> {vencida.texto}{vencida.apoio ? ` ${vencida.apoio}` : ""}.
        </Aviso>
      )}
      {/* a certidao renovada depois da montagem: o pacote leva a de antes ate' montar de novo */}
      {(det?.renovadas ?? []).length > 0 && (
        <Aviso tom="alerta" linha papel="status"><strong>Certidão renovada depois da montagem:</strong> {det!.renovadas!.join("; ")}. Monte a carta de novo para levá-la.</Aviso>
      )}
      {(det?.anexadas ?? []).length > 0 && (
        <Aviso tom="alerta" linha papel="status"><strong>Certidão anexada depois da montagem:</strong> {det!.anexadas!.join("; ")}. Monte a carta de novo para levá-la.</Aviso>
      )}
      {/* a nota do fornecedor solta em Notas: antes de montar a carta, que a leva dentro, e nao so' na janela */}
      {envio.notas.some(n => n.de_fora) && (
        <Aviso tom="alerta" linha papel="status" acoes={podeEditar ? <Botao pequeno onClick={aoIrNotas}>Ver em Notas</Botao> : undefined}>
          <strong>Nota de empresa fora do contrato:</strong> {envio.notas.filter(n => n.de_fora).map(n => n.arquivo ?? rotuloDaNota(n)).join(", ")} vai ao órgão. Se foi anexada por engano, use Tirar das notas.
        </Aviso>
      )}
      {/* o fiscal trocado no cadastro depois da montagem: o aviso fica ao lado do "Montar novamente", nao so' na janela */}
      {itensPendencia.filter(x => x.codigo === "carta_ac").map(x => (
        <Aviso key={x.mensagem} tom="alerta" linha papel="status">{x.mensagem}</Aviso>
      ))}
      {/* o envio retido que a leitura ja' traz (envio_reservado_em) tem o aviso e o "Liberar" da pagina; aqui, so' a
          recusa por reserva (409), junto da acao que a levou (`recusaDe`) */}
      {(andando || saindo) && (
        <Aviso tom="info" papel="status" titulo="E-mail ao órgão saindo">
          <ProgressoEnvio andamento={andamento ?? envio.envio_andamento ?? null} />
        </Aviso>
      )}
      {(erroDaLista || erroDet) && <Falha titulo={`Não foi possível ${det ? "atualizar" : "abrir"} o envio.`} tentando={fazendo === "ler"}
        aoTentar={() => void lerDeNovo()}>{erroDaLista || erroDet}</Falha>}
      {recusaDe("abrir")}
      {saiuDe && <Aviso tom="info" linha papel="status">{fraseSaiuDe(saiuDe)}.</Aviso>}
      {aviso && <Aviso tom="info" linha papel="status">{aviso}</Aviso>}
      <FilaPorSalvar n={naFila} aoReabrir={() => anexar.current?.escolher()} />
      {pendencias.length > 0 && <span className="k-so-leitor" id={`${base}-falta`}>Falta: {pendencias.join("; ")}</span>}
    </>
  );

  let corpo: ReactNode;
  if (!podeEditar) {
    corpo = <>{cab}{topo}{det ? <EmailLido m={det.previa} anexos={anexosDoEmail} /> : null}</>;
  } else if (pid === null && comOficio && !esperando && envio.situacao !== "bloqueado") {
    const erroOficio = tentouOficio && !oficio.trim() ? "Informe o nº do ofício." : undefined;
    corpo = (
      <>
        {cab}{topo}
        <CaixaForm titulo="Nº do ofício" aoEnviar={() => comecarComOficio()}>
          <p className="k-texto">{`${envio.orgao ? `${envio.orgao} exige` : "O órgão exige"} o nº do ofício antes do e-mail: a carta é emitida com ele.`}</p>
          <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
            <Trava fechada={fazendo === "oficio"}><Campo rotulo="Nº do ofício" id={`${base}-oficio`} obrigatorio erro={erroOficio} ajuda={numeroConferido?.na_carta}>
              <input id={`${base}-oficio`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40}
                placeholder="ex.: 362/2026…" value={oficio} aria-invalid={erroOficio ? true : undefined}
                aria-describedby={erroOficio ? `${base}-oficio-erro` : undefined} onChange={ev => setOficio(ev.target.value)} />
            </Campo></Trava>
            <Botao tom="cheio" type="submit" {...botaoDe("oficio")} gerundio="Montando…">Montar o e-mail</Botao>
          </div>
          <AvisoNumeroUsado numero={numeroConferido} />
          {recusaDe("oficio")}
        </CaixaForm>
        <Nota>Os anexos ao lado já valem para este envio.</Nota>
        {/* #1080: quem so' registra o que ja' saiu por fora nao precisa montar um e-mail que nao vai mandar */}
        {podeRegistrar && <Rodape>{btFora}</Rodape>}
      </>
    );
  } else if (noEditor && !esperando) {
    corpo = (
      <>
        {cab}{topo}{carta}
        <EmailEnvio key={pid} chave={rascunho} ocupado={ocupado} inicial={noEditor.inicial}
          aoMexer={setEmailMexido} aoEnviar={pedirEnvio} depois={depois} pe={pe} anexos={anexosDoEmail} />
      </>
    );
  } else if (falhouAbrir && abre && pid === null) {
    corpo = (
      <>
        {cab}{topo}
        {/* o estado pode ter mudado (a outra metade, o registro externo): le' os envios de novo antes de tentar */}
        <div><Botao pequeno ocupado={fazendo === "reabrir" || fazendo === "abrir"}
          onClick={() => void abrirDeNovo()}>Tentar novamente</Botao></div>
      </>
    );
  } else if ((pid === null && abre) || (pid !== null && !det && !erroDet)) {
    corpo = <>{cab}{topo}<Carregando rotulo="Montando o e-mail…" linhas={4} /></>;
  } else {
    corpo = <>{cab}{topo}{podeRegistrar && <Rodape>{btFora}</Rodape>}</>;
  }

  const n = det?.previa.anexos.length ?? 0;
  const k = det?.previa.links?.length ?? 0;
  // o servidor poe de volta o link que a pessoa apagou do texto: a janela diz qual (no corpo do editor, o "&" vem escapado)
  const linksForaDoTexto = (det?.previa.links ?? []).filter(l => !confirmar?.corpo.replaceAll("&amp;", "&").includes(l.url));
  const email = (
    <>
      {!podeEditar && <EsperaLeitura texto="Aguardando o registro do envio pela engenharia" />}
      {corpo}
      {confirmar && (
        <Janela titulo="Enviar a nota ao órgão?" simbolo="enviar" texto={`${envio.descricao} · pela sua conta (${remetente ?? "conta Microsoft"})`}
          aoFechar={() => setConfirmar(null)}
          pe={<>
            {!enviando && <Botao tom="contorno" onClick={() => setConfirmar(null)}>Voltar para o e-mail</Botao>}
            <Botao tom="cheio" icone="correio" manda={confirmar} ocupado={enviando} disabled={atualizando} gerundio="Enviando…" onClick={() => void enviarConfirmado()}>Enviar a nota</Botao>
          </>}>
          <div className="medicao-quebra" ref={noCorpoDaJanela}>
            <Pares dois={false} itens={[
              ["Para", confirmar.para.join(", ")],
              ...(confirmar.copia.length > 0 ? [["Com cópia para", confirmar.copia.join(", ")] as [string, string]] : []),
              ...(confirmar.cco.length > 0 ? [["Cópia oculta", confirmar.cco.join(", ")] as [string, string]] : []),
              ["Anexos", <>{`${n} ${n === 1 ? "arquivo" : "arquivos"}${k > 0 ? ` · ${k} ${k === 1 ? "link" : "links"} do OneDrive no corpo` : ""}`}
                <ListaCurta itens={(det?.previa.anexos ?? []).map(a => a.nome)} /></>],
            ]} />
          </div>
          {linksForaDoTexto.length > 0 && <Aviso tom="alerta" titulo="Link apagado do texto, mas vai no e-mail">
            {linksForaDoTexto.map(l => l.nome).join(", ")}. Para não mandar, volte e remova dos anexos.</Aviso>}
          {/* issue #956: o que falta e o que vai vencido, sem motivo; o servidor grava a lista com o envio */}
          {gruposDaConfirmacao(itensPendencia).map(g => <AvisoLista key={g.titulo} tom={g.tom} titulo={g.titulo} itens={g.itens} />)}
          {enviando
            ? <><ProgressoEnvio andamento={andamento} /><p className="k-texto">{PODE_SAIR}</p></>
            : <p className="k-texto">Depois de enviado, o e-mail não pode ser cancelado.</p>}
          {erroJanela && <Recusa>{erroJanela}</Recusa>}
        </Janela>
      )}
      {fora && (
        <RegistrarFora envios={registraveis} medicaoId={medicaoId} comSiga={comSiga}
          oficioInicial={(pid === null ? oficio.trim() : det?.carta?.oficio) || ""}
          pendencias={det ? { [envio.chave]: pendencias } : undefined}
          aoRecarregar={() => void aoMudar()} aoFechar={() => setFora(false)}
          aoFeito={a => { duvida.resolvida(); setFora(false); void aoMudar(a); }} />
      )}
      {podeEditar && empresas && (
        <JanelaAnexo ref={anexar} empresas={empresas} empresaPadrao={alvoCert ? empresaDe(alvoCert.entidadeId) : undefined}
          tipoPedido={alvoCert?.chave ?? undefined} aoGravar={depoisDaCertidao} aoFicarNaFila={setNaFila} />
      )}
    </>
  );

  return <>{children(email, anexos)}</>;
}

type AcaoDeAnexar = Extract<AcaoAnexo, { tipo: "regularidade" | "frc" }>;
/** Do painel de Documentos: o PDF da regularidade que vale em cada empresa. */
type ComRegularidade = { entidade_id: number; regularidade: { regularidade?: { sha256: string } | null } | null };
const ehPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

/** O que falta e se anexa aqui mesmo (a FRC assinada, a regularidade do mes). O "Anexar" diz o andamento, e embaixo fica a
 *  ficha do arquivo, com o motivo da recusa e "Tentar novamente": uma por linha, sem travar as outras. */
function LinhaDeAnexar({ rotulo, aoAnexar, seContinuaFaltando, ...linha }: {
  rotulo: string; aoAnexar: (subida: EnvioDeArquivo, arquivo: File, aoEntrar: (relido: boolean) => void) => Promise<void>;
  /** o que dizer quando o arquivo entrou e a linha continua aqui */
  seContinuaFaltando?: string;
} & Omit<ComponentProps<typeof LinhaLista>, "acao">) {
  const subida = useEnvioDeArquivo();
  const [aviso, setAviso] = useState("");
  function anexar(f: File) {
    subida.esquecer();
    setAviso(ehPdf(f) ? "" : `Somente PDF: ${f.name}`);
    // com o envio lido de novo, a linha resolvida ja' saiu da tela
    if (ehPdf(f)) void aoAnexar(subida, f, relido => { if (relido && seContinuaFaltando) setAviso(seContinuaFaltando); });
  }
  return (
    <>
      <LinhaLista {...linha} acao={<AnexarNaHora envio={subida} rotulo={`Anexar ${rotulo}`} aoEscolher={anexar}>Anexar</AnexarNaHora>} />
      {(subida.aVista || subida.erro || aviso) && (
        <li className="k-lista__item">
          <div className="k-lista__textos">
            {aviso && <div className="k-campo" data-estado="erro" role="alert"><MensagemCampo>{aviso}</MensagemCampo></div>}
            <FichaDoEnvio calada envio={subida} aoTentar={anexar} />
          </div>
        </li>
      )}
    </>
  );
}

/** O apoio da linha: a validade da certidao no tom do prazo, o "não anexada" da regularidade e da FRC assinada
 *  (issue #1031: o anexo que falta no e-mail tem um selo so', no mesmo tom). */
function apoioDaLinha(l: LinhaAnexo): ReactNode {
  if (l.certidao && l.apoio && (l.estado === "aviso" || l.estado === "vencida")) {
    return <span className={`k-prazo k-prazo--texto k-prazo--${l.estado === "vencida" ? "ruim" : "alerta"}`}>{l.apoio}</span>;
  }
  if (l.estado === "falta" && !l.apoio && (l.acao?.tipo === "regularidade" || l.chave.startsWith("frc:"))) return <Selo tom="alerta" pequeno>não anexada</Selo>;
  return l.apoio ?? undefined;
}

/** O selo da celula da grade das certidoes (#1094): em dia, vence em tal data, vencida ou revogada. */
function seloDaCertidao(x: CertidaoOferecida): [TomSelo, string] {
  if (x.revogada) return ["ruim", "revogada"];
  if (x.situacao === "vencida") return ["ruim", "vencida"];
  if (x.situacao === "vencendo" && x.validade) return ["alerta", `vence ${fmtDataPura(x.validade.slice(0, 10)).slice(0, 5)}`];
  return ["bom", "em dia"];
}

/** O que a linha fechada das certidoes mostra de uma (#1094): so' o problema que existe agora. */
function problemaDaCertidao(x: CertidaoOferecida, marcada: boolean): { tom: TomSelo; texto: string } | null {
  const data = (d: string) => fmtDataPura(d.slice(0, 10));
  if (x.revogada) return { tom: "ruim", texto: "revogada: monte de novo" };
  if (x.exigida && !marcada) return { tom: "alerta", texto: "exigida fora do envio" };
  if (!marcada) return null;
  if (x.situacao === "vencida") return { tom: "ruim", texto: x.validade ? `venceu em ${data(x.validade)}` : "vencida" };
  if (x.situacao === "vencendo") return { tom: "alerta", texto: x.validade ? `vence ${data(x.validade)}` : "vence em breve" };
  return null;
}

/** A ajuda de uma certidao da grade (no hover e no leitor de tela): exigida, emissao e validade. */
function textoDaCertidao(x: CertidaoOferecida): string {
  if (x.revogada) return `${x.exigida ? "Exigida · " : ""}revogada: monte de novo`;
  const data = (d: string) => fmtDataPura(d.slice(0, 10));
  return [x.exigida ? "Exigida" : null, x.emissao ? `emissão ${data(x.emissao)}` : null,
    x.validade ? `${x.situacao === "vencida" ? "venceu em" : "validade"} ${data(x.validade)}` : null].filter(Boolean).join(" · ");
}

/** Issue #1094: os .zip de certidoes de varias empresas viram uma ficha so' (a grade mostra o que vai dentro); um .zip
 *  so' continua com o nome dele. As duas levam a contagem das certidoes. */
function juntarZipsDeCertidoes(fichas: FichaAnexo[], nCert: number, zips: { nome: string; tamanho: number }[]): FichaAnexo[] {
  const dos = fichas.filter(f => f.origem === "certidoes");
  const conta = nCert > 0 ? ` · ${nCert} ${nCert === 1 ? "certidão" : "certidões"}` : "";
  if (dos.length <= 1) return fichas.map(f => (f.origem === "certidoes" ? { ...f, detalhe: `${f.detalhe}${conta}` } : f));
  const junta: FichaAnexo = { chave: "certidoes-zips", nome: `Certidões · ${dos.length} arquivos .zip`, icone: "pasta", origem: "certidoes",
    detalhe: `${tamanhoDoArquivo({ nome: "x.zip", tamanho: zips.reduce((t, z) => t + z.tamanho, 0) })}${conta}` };
  const primeira = fichas.indexOf(dos[0]);
  return fichas.flatMap((f, i) => (i === primeira ? [junta] : f.origem === "certidoes" ? [] : [f]));
}

/** Uma lista curta, sem fio (os anexos e as pendencias da janela de confirmacao). */
function ListaCurta({ itens }: { itens: string[] }) {
  if (itens.length === 0) return null;
  return (
    <ul className="k-lista k-lista--compacta k-lista--sem-fio">
      {itens.map((p, i) => <li key={i} className="k-lista__item"><span className="k-lista__textos"><span className="k-lista__titulo">{p}</span></span></li>)}
    </ul>
  );
}

/** O aviso com a lista (o que falta, o que vai vencido) dentro da janela de confirmacao. */
function AvisoLista({ tom, titulo, itens }: { tom: "alerta" | "ruim"; titulo: string; itens: string[] }) {
  return (
    <div className={`k-aviso k-aviso--${tom}`} role="group" aria-label={titulo}>
      <IconeKit nome={tom === "ruim" ? "selo-ruim" : "alerta"} className="k-aviso__icone" />
      <p className="k-aviso__titulo">{titulo}</p>
      <div className="k-aviso__texto"><ListaCurta itens={itens} /></div>
    </div>
  );
}

/** Os documentos a mais do e-mail, que sobem um atras do outro, e o formulario do link. Mora aqui, e nao no bloco que se ve,
 *  porque o e-mail se monta de novo a cada anexo e levaria junto o motivo da recusa e o que se escreveu. `espera`: por que nao da'
 *  para mandar agora. */
function useDocumentos(pid: number | null, { espera, extras, aoComecar, reler, aoRecusar }: {
  espera: string; extras: Extra[]; aoComecar: () => void; reler: () => Promise<unknown>; aoRecusar: (x: unknown) => void;
}) {
  const mostrar = useMensagem();
  const [aberto, setAberto] = useState(false);
  const [naoFoi, setNaoFoi] = useState("");
  const [link, setLink] = useState({ nome: "", url: "" });
  const fila = useFilaDeEnvio({
    enviar: (envio, arquivo) => {
      const fd = new FormData();
      fd.append("tipo", "anexo");
      fd.append("arquivo", arquivo);
      return envio.enviar(`/api/protocolos/${pid}/pecas`, fd, async () => {
        for (const x of (await api<Det>(`/api/notas/envio/${pid}`)).extras) if (!extras.some(y => y.id === x.id) && await mesmoArquivo(arquivo, x)) return x;
        return null;
      });
    },
    // o motivo do recusado so' existe no painel: ele se abre para a recusa, e so' se fecha sozinho sem nenhuma
    aoRecusar: x => { setAberto(true); aoRecusar(x); },
    dizOFim: true,
    aoAcabar: async ({ entraram, restam }) => {
      if (entraram.length === 0) return;
      mostrar(entraram.length === 1 ? { titulo: "Documento anexado.", texto: entraram[0].name } : { titulo: `${entraram.length} documentos anexados.` });
      await reler();
      if (restam === 0 && !naoFoi && !link.nome && !link.url) setAberto(false);
    },
  });
  return {
    aberto, setAberto, fila, naoFoi, link, setLink,
    escolher(arquivos: File[]) {
      const nomes = (l: File[]) => l.map(f => f.name).join(", ");
      if (espera) { setNaoFoi(`${espera}: ${nomes(arquivos)}`); return; }
      const fora = arquivos.filter(f => !/\.(pdf|zip)$/i.test(f.name)), vao = arquivos.filter(f => !fora.includes(f));
      setNaoFoi(fora.length > 0 ? `Somente PDF ou .zip: ${nomes(fora)}` : "");
      if (vao.length === 0) return;
      aoComecar();
      fila.juntar(vao, undefined);
    },
    /** Os campos deste link se limpam, e nao os de outro que ja' se escreve. */
    linkEntrou(nome: string, url: string, fechar: boolean) {
      setLink(l => (l.nome.trim() === nome && l.url.trim() === url ? { nome: "", url: "" } : l));
      if (fechar) setAberto(false);
    },
  };
}

/** "Anexar documento ou link do OneDrive": o PDF ou .zip a mais no e-mail (vai sempre solto) ou o link do arquivo
 *  grande, que entra no corpo e nao conta no limite dos anexos. Cada documento tem a sua ficha: o da vez com o andamento,
 *  os que esperam, e o recusado com o motivo e "Tentar novamente". */
function AnexarDocumento({ documentos, botaoDoLink, aoAdicionarLink, recusa }: {
  documentos: ReturnType<typeof useDocumentos>; botaoDoLink: { ocupado: boolean; disabled: boolean };
  aoAdicionarLink: (nome: string, url: string) => Promise<void>; recusa: ReactNode;
}) {
  const id = useId();
  const { aberto, setAberto, fila, naoFoi, link, setLink, escolher } = documentos;
  const [tentou, setTentou] = useState(false);
  const { nome, url } = link;
  const erroNome = tentou && !nome.trim() ? "Escreva o nome do arquivo." : undefined;
  const erroUrl = tentou && !url.trim() ? "Cole o link do OneDrive." : undefined;
  const travado = fila.envio.enviando || botaoDoLink.ocupado || botaoDoLink.disabled;

  function adicionarLink() {
    setTentou(true);
    if (!nome.trim()) { document.getElementById(`${id}-nome`)?.focus(); return; }
    if (!url.trim()) { document.getElementById(`${id}-url`)?.focus(); return; }
    void aoAdicionarLink(nome.trim(), url.trim()).then(() => setTentou(false));
  }

  return (
    <details className="medicao-recolhe" open={aberto} onToggle={ev => setAberto(ev.currentTarget.open)}>
      <summary className="k-botao k-botao--contorno k-botao--pequeno"><IconeKit nome="clipe" className="k-icone--16" />Anexar documento ou link do OneDrive</summary>
      <div className="k-pilha k-pilha--3">
        <Soltar texto="Arraste o PDF ou .zip" linha varios aceitar=".pdf,.zip,application/pdf,application/zip" aoEscolher={escolher} />
        {naoFoi && <Recusa>{naoFoi}</Recusa>}
        <FilaDoEnvio fila={fila} />
        <p className="k-texto k-texto--pequeno k-texto-fraco medicao-centro">ou</p>
        <Campo rotulo="Nome do arquivo" id={`${id}-nome`} erro={erroNome}>
          <input id={`${id}-nome`} className="k-campo__entrada" type="text" value={nome} maxLength={200} disabled={travado}
            placeholder="ex.: Diário de obra de outubro…" aria-invalid={erroNome ? true : undefined}
            aria-describedby={erroNome ? `${id}-nome-erro` : undefined} onChange={ev => setLink({ nome: ev.target.value, url })} />
        </Campo>
        <Campo rotulo="Link do OneDrive" id={`${id}-url`} erro={erroUrl}>
          <input id={`${id}-url`} className="k-campo__entrada" type="url" name="link_url" value={url} maxLength={2100} autoComplete="off"
            spellCheck={false} placeholder="https://…sharepoint.com/…" disabled={travado} aria-invalid={erroUrl ? true : undefined}
            aria-describedby={erroUrl ? `${id}-url-erro` : undefined} onChange={ev => setLink({ nome, url: ev.target.value })} />
        </Campo>
        <div><Botao pequeno ocupado={botaoDoLink.ocupado} gerundio="Adicionando…" disabled={travado && !botaoDoLink.ocupado} onClick={adicionarLink}>Adicionar link</Botao></div>
        {recusa}
      </div>
    </details>
  );
}

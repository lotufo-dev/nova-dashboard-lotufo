import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { api, ApiErro, comPontoFinal } from "./api";
import { Baixar, FalhaAoBaixar, FichaDoEnvio, SEM_RESPOSTA_DO_ENVIO, useBaixar, useEnvioDeArquivo, type EnvioDeArquivo } from "./arquivosKit";
import { PODE_SAIR, ProgressoEnvio, useAndamento } from "./AndamentoEnvio";
import EmailEnvio, { EmailLido, useRemetente, type Mensagem } from "./EmailEnvio";
import { seloDaConferencia, type Conferencia } from "./CartasDaMedicao";
import { BotaoEmitir } from "./emitirCertidao";
import { contagem, faltasDoEnvio, fichasDoEmail, gruposDeAnexos, naEscolhaDoEnvio, nomeDaNota, type AcaoAnexo, type AnexoPrevia,
         type CertidaoOferecida, type Extra, type FichaAnexo, type GrupoAnexos, type LinhaAnexo, type LinkPrevia,
         tamanhoDoArquivo } from "./envioAnexos";
import { brl } from "./formato";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import JanelaAnexo, { FilaPorSalvar, type AnexarRef } from "./JanelaAnexo";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { prazoDoDesfazer, useMensagem, type Mensagem as Flutuante } from "./mensagemFlutuante";
import LiberarEnvio, { envioReservado, podeTerFicadoRetido, type Reserva } from "./LiberarEnvio";
import { Link } from "./Link";
import { fraseSaiuDe, type EmpresaDoc, type SaiuDe } from "./matriz";
import type { Metade } from "./medicao";
import { Arquivo, Botao, BotaoLink, CabecaBloco, CaixaForm, Campo, EsperaLeitura, LinhaLista, Lista, MensagemCampo, Nota, Pares, Recusa, Rodape,
         Soltar, Tirar, type Par } from "./medicaoKit";
import { useNaVista } from "./naVista";
import { iniciarEnvio, mensagem, naturezaDoEnvio, pedeOficio, resumoDe, rotuloDaNota, type Envio, type ItemCertidao } from "./NotasAEnviar";
import { Aviso, Carregando, Dica, Falha, Janela, Selo, type TomSelo } from "./pecasKit";
import RegistrarFora from "./RegistrarFora";
import { fmtDataPura, fmtHora, hojeLocal } from "./tempo";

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

/** O pedido saiu e a resposta nao chegou (a rede caiu, o servidor reiniciou): nao se sabe se o servidor fez. */
const semResposta = (x: unknown) => x instanceof ApiErro && x.status === 0;
const ESPERE_A_CARTA = "Espere a carta que está subindo.";
/** O titulo da recusa para quem ja' saiu do passo, por acao. As outras ou nao foram um clique (a abertura do envio), ou
 *  sao de arquivo, e o `useEnvioDeArquivo` ja' avisa. */
const NAO_DEU: Record<string, string> = {
  certidoes: "As certidões não foram salvas", remover: "Não foi possível remover o anexo", link: "Não foi possível adicionar o link",
  juntar: "Não foi possível juntar a nota", oficio: "Não foi possível montar o e-mail", montar: "Não foi possível montar a carta",
  conferir: "Não foi possível conferir a carta assinada", enviar: "Não foi possível enviar a nota",
};
const SEM_RESPOSTA_DO_EMAIL = "A resposta do servidor não chegou, e o e-mail pode ter saído. Confira a caixa de Enviados antes de enviar novamente.";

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
  /** depois de enviar ou registrar: a pagina le tudo de novo e mostra o aviso */
  aoMudar: (aviso?: string | Flutuante) => void;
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
  const [ultima, setUltima] = useState<{ medicaoId?: number; envios: Envio[] } | null>(null);
  if (!erro && lidos && ultima?.envios !== lidos) setUltima({ medicaoId, envios: lidos });
  const envios = !erro ? lidos : ultima?.medicaoId === medicaoId ? ultima?.envios ?? null : null;
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [lendo, setLendo] = useState(false);
  const reler = () => { setLendo(true); void resto.recarregarEnvios().finally(() => setLendo(false)); };

  if (erro && !envios?.length) {
    return <>{children(<Falha titulo="Não foi possível ler o envio da nota." aoTentar={reler} tentando={lendo}>{erro}</Falha>, null)}</>;
  }
  if (envios === null) return <>{children(<Carregando rotulo="Lendo o envio da nota…" />, null)}</>;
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
    <UmEnvio key={atual.chave} envio={atual} todos={envios} medicaoId={medicaoId ?? atual.medicao_ids[0]} seletor={seletor} erroDaLista={erro} {...resto}>
      {children}
    </UmEnvio>
  );
}

function UmEnvio({ envio, todos, medicaoId, seletor, erroDaLista, outras, podeEditar, versaoDocs, recarregarEnvios, aoAnexarItem, aoMudar, pronta,
  aoSemAOutra, aoIrNotas, comSiga = false, children }: Omit<Props, "envios" | "envio" | "erro" | "medicaoId"> & {
  envio: Envio; todos: Envio[]; medicaoId: number; seletor: ReactNode; erroDaLista: string;
}) {
  const pid = envio.protocolo_id;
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
  const [recusa, setRecusa] = useState<{ de: string; motivo: string } | null>(null);
  // o que muda o e-mail com andamento proprio (o arquivo que sobe, a escolha das certidoes, o Desfazer): nao trava as
  // outras acoes; so' o que sairia sem ele (Enviar, Registrar envio externo, Montar a carta e Juntar) espera
  const [mudando, setMudando] = useState(0);
  async function mudar(f: () => Promise<unknown>) {
    setRecusa(null); setReserva(null);
    setMudando(n => n + 1);
    try { await f(); } finally { setMudando(n => n - 1); }
  }
  // #1090: a data impressa na carta (envio que ja' aconteceu). Sem escolha, a informada na ultima montagem: montar de
  // novo (certidao renovada) nao a perde; sem ela, hoje
  const [dataEscolhida, setDataCarta] = useState<string | null>(null);
  const dataCarta = dataEscolhida ?? det?.carta?.data ?? hojeLocal();
  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [escolhaPendente, setEscolhaPendente] = useState<string[] | null>(null);
  // a escolha que a pessoa ja' marcou e o servidor ainda nao confirmou, e a proxima a gravar
  const [escolhaNaTela, setEscolhaNaTela] = useState<string[] | null>(null);
  const porGravar = useRef<string[] | null>(null);
  const gravandoEscolha = useRef(false);
  // a gravacao que passa de 300 ms se anuncia (a mesma espera da casca); a rapida nao pisca
  const [escolhaDemora, setEscolhaDemora] = useState(false);
  const salvandoEscolha = escolhaNaTela !== null;
  useEffect(() => {
    if (!salvandoEscolha) return;
    const espera = setTimeout(() => setEscolhaDemora(true), 300);
    return () => { clearTimeout(espera); setEscolhaDemora(false); };
  }, [salvandoEscolha]);
  const [tentou, setTentou] = useState(false);
  const [emailMexido, setEmailMexido] = useState(false);
  // o e-mail na tela: monta-se de novo com o texto novo do servidor ou, ja' editado, com outros anexos (o que se escreveu
  // valia para os de antes). Com o mesmo texto fica como esta': montar de novo tirava o foco de quem clicou e a tela pulava
  const [montagem, setMontagem] = useState(0);
  const naTela = useRef({ texto: "", anexos: "", mexido: false });
  const [remover, setRemover] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<Mensagem | null>(null);
  const [erroJanela, setErroJanela] = useState("");
  const recusaDaJanela = useRef<HTMLDivElement>(null);
  useNaVista(erroJanela, () => recusaDaJanela.current);     // no fim da confirmacao, embaixo da lista do que vai e do que falta
  const [fora, setFora] = useState(false);
  const [oficio, setOficio] = useState("");
  const [tentouOficio, setTentouOficio] = useState(false);
  const [versaoCert, setVersaoCert] = useState(0);
  const [naFila, setNaFila] = useState(0);
  const [alvoCert, setAlvoCert] = useState<{ entidadeId: number; chave: string | null } | null>(null);
  // issue #997: a escolha das certidoes, aberta pela ficha do .zip (null: o padrao, aberta quando pede atencao)
  const [verCert, setVerCert] = useState<boolean | null>(null);
  const paraAssinar = useBaixar();
  // o endereco da carta muda a cada leitura do envio: o navegador guarda o PDF pelo endereco (a rota nao diz que ele muda)
  // e, montada de novo, entregava a velha para assinar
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
  const carregar = useCallback(async (): Promise<Det | null> => {
    const minha = ++leitura.current;
    if (pid === null) { setDet(null); return null; }
    try {
      const novo = await api<Det>(`/api/notas/envio/${pid}`);
      if (minha !== leitura.current) return novo;
      const assinatura = assinaturaAnexos(novo.previa.anexos);
      if (anexosLidos.current !== null && anexosLidos.current !== assinatura) setAviso("Os anexos foram alterados e o e-mail foi montado novamente: confira antes de enviar.");
      anexosLidos.current = assinatura;
      const { para, copia, assunto, corpo, links } = novo.previa, antes = naTela.current;
      const texto = JSON.stringify([para, copia, assunto, corpo]);
      const anexos = JSON.stringify([novo.situacao_protocolo, (novo.extras ?? []).map(x => x.id), (links ?? []).map(x => x.id), assinatura]);
      if (texto !== antes.texto || (antes.mexido && anexos !== antes.anexos)) setMontagem(n => n + 1);
      Object.assign(antes, { texto, anexos });
      setDet(novo); setErroDet(""); setLidoEm(v => Math.max(v + 1, Date.now()));
      return novo;
    } catch (x) { if (minha === leitura.current) setErroDet(mensagem(x)); return null; }
  }, [pid]);
  useEffect(() => { void carregar(); }, [carregar, versaoDocs]);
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

  // o que se clicou segue no servidor para quem sai do passo: a recusa, que nao tem mais o lugar dela, vai para a mensagem
  // flutuante, com a obra e a medicao, e fica ate' ser fechada
  const noPasso = useRef(false);
  useEffect(() => { noPasso.current = true; return () => { noPasso.current = false; }; }, []);
  function avisarQuemSaiu(titulo: string | undefined, motivo: string) {
    if (noPasso.current || !titulo) return;
    mostrar({ titulo, texto: `${envio.obra}, ${envio.descricao}. ${comPontoFinal(motivo)}`, tom: "alerta", permanente: true });
  }
  function recusar(de: string, x: unknown, frase = "") {
    avisarQuemSaiu(NAO_DEU[de.split(":")[0]], mensagem(x));
    setRecusa({ de, motivo: `${frase} ${mensagem(x)}`.trim() });
    setReserva(envioReservado(x) ? x.corpo : null);
  }
  // o bloqueio e o resumo vem da lista de envios e do envio aberto: o ato que muda um dos dois rele' os dois
  const reler = async () => { await recarregarEnvios(); return carregar(); };
  async function agir(acao: string, f: () => Promise<void>) {
    setFazendo(acao); setRecusa(null); setReserva(null);
    try { await f(); } catch (x) {
      recusar(acao, x);
      if (semResposta(x)) void reler();          // o servidor pode ter feito: a tela mostra o que ele tem
    } finally { setFazendo(null); }
  }
  const depoisDeAnexar = async () => { await reler(); aoAnexarItem(); };
  const documentos = useDocumentos(pid, { mudar, reler: carregar, aoRecusar: x => { if (envioReservado(x)) recusar("documento", x); } });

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
  const andando = !!envio.envio_reservado_em && !!envio.envio_andamento && !enviando && acabouNa !== envio.envio_reservado_em;
  const andamento = useAndamento(pid, andando || enviando, () => {
    if (!andando) return;
    setAcabouNa(envio.envio_reservado_em ?? null);
    void recarregarEnvios().then(carregar);
  });
  const preso = !!envio.envio_reservado_em && !andando && !reserva;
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
    setErroJanela("");
    setConfirmar(m);
  }

  async function enviarConfirmado() {
    if (pid === null || !confirmar) return;
    const m = confirmar;
    setFazendo("enviar"); setErroJanela(""); setRecusa(null); setReserva(null); setAviso("");
    try {
      await api(`/api/notas/envio/${pid}/enviar`, { method: "POST", body: JSON.stringify({
        para: m.para, copia: m.copia, cco: m.cco, assunto: m.assunto, corpo: m.corpo,
        ...(exige ? { justificativa: justificativa.trim() } : {}),
        confirmadas: pendencias.length > 0 ? pendencias : null, certidoes: det?.certidoes ?? null, anexos: anexosVistos,
        links: (det?.previa.links ?? []).map(l => l.id),
        sugeridos: det ? { para: det.previa.para, copia: det.previa.copia } : null }) });
    } catch (x) {
      setFazendo(null);
      if (!noPasso.current) { avisarQuemSaiu(semResposta(x) ? "Confira o envio da nota" : NAO_DEU.enviar, semResposta(x) ? SEM_RESPOSTA_DO_EMAIL : mensagem(x)); return; }
      // o que falta mudou desde a leitura: a lista de agora toma o lugar e o envio espera o novo clique, com o texto
      // escrito e o e-mail como estao (a vencida da lista de agora, pela leitura de novo)
      if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "CONFIRMAR_PENDENCIAS") {
        const agora: string[] = x.corpo.pendencias ?? [];
        setConfirmar(null);
        setDet(d => d && { ...d, pendencias: agora, vencidas: (d.vencidas ?? []).filter(v => agora.includes(v)),
          pendencias_itens: x.corpo.itens ?? undefined });
        void recarregarEnvios().then(carregar);
        if (agora.length > 0) setRecusa({ de: "enviar", motivo: "O que falta mudou: confira a lista e envie novamente." });
        return;
      }
      if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "ANEXOS_MUDARAM") {
        setConfirmar(null); recusar("enviar", x); await carregar(); return;
      }
      if (envioReservado(x)) { setConfirmar(null); recusar("enviar", x); return; }
      setErroJanela(semResposta(x) ? SEM_RESPOSTA_DO_EMAIL : mensagem(x));
      if (semResposta(x)) aoMudar();            // a pagina le tudo de novo: se a nota saiu, o passo vira "feito"
      // o e-mail pode ter saido sem o registro final, ou nao se sabe se saiu: a pagina relida mostra o aviso do envio retido
      else if (podeTerFicadoRetido(x)) void reler();
      return;
    }
    setFazendo(null);
    setConfirmar(null);
    // #1006: o fim do envio e' um marco (o visto com o anel): o que saiu, para quem e quando
    aoMudar({ titulo: "Nota enviada ao órgão.", texto: `Para ${m.para.join(", ")}, às ${fmtHora(new Date().toISOString())}.`, marco: true });
  }

  // issue #956: a escolha das certidoes. A caixa muda no clique e a gravacao vai atras: uma de cada vez e sempre a escolha
  // inteira, para tres cliques seguidos nem se perderem nem chegarem fora de ordem. Recusada, as caixas voltam ao que esta'
  // salvo, com o motivo junto delas. Gravada, o ZIP e o e-mail se montam de novo (sem o aviso de anexos alterados: foi a
  // pessoa quem mudou); com o e-mail editado, pede a confirmacao antes, como o "Remover do e-mail"
  const oferecidas = det?.certidoes_oferecidas ?? [];
  const escolhidas = escolhaPendente ?? escolhaNaTela ?? det?.certidoes ?? [];
  async function gravarEscolha(chaves: string[]) {
    setEscolhaPendente(null); setEscolhaNaTela(chaves); setRecusa(null); setReserva(null);
    porGravar.current = chaves;
    if (gravandoEscolha.current || pid === null) return;      // a volta que ja' corre leva esta
    gravandoEscolha.current = true;
    await mudar(async () => {
      let gravou = false;
      while (porGravar.current) {
        const vez = porGravar.current;
        porGravar.current = null;
        try {
          await api(`/api/notas/envio/${pid}/certidoes`, { method: "POST", body: JSON.stringify({ certidoes: vez }) });
          gravou = true;
          setDet(d => d && { ...d, certidoes: vez });          // a releitura pode falhar: a caixa ja' diz o que esta' salvo
        } catch (x) {
          porGravar.current = null;
          // sem a resposta, o servidor pode ter gravado: quem diz e' a releitura
          anexosLidos.current = semResposta(x) ? null : anexosLidos.current;
          const lido = semResposta(x) ? await reler() : null;
          if (lido && JSON.stringify(lido.certidoes) === JSON.stringify(vez)) continue;
          if (porGravar.current) continue;                     // outro clique no meio: a proxima gravacao leva as duas
          setEscolhaNaTela(null);
          recusar("certidoes", x, "As certidões não foram salvas.");
        }
        if (gravou && !porGravar.current) { gravou = false; anexosLidos.current = null; await reler(); }
      }
      gravandoEscolha.current = false;
      setEscolhaNaTela(null);
    });
  }
  function marcarCertidao(chave: string, sim: boolean) {
    const nova = sim ? [...new Set([...escolhidas, chave])].sort() : escolhidas.filter(k => k !== chave);
    if (emailMexido) setEscolhaPendente(nova);
    else void gravarEscolha(nova);
  }

  const juntar = (o: Envio) => agir(`juntar:${o.chave}`, async () => {
    await iniciarEnvio(envio.contrato_id, [...new Set([...envio.medicao_ids, ...o.medicao_ids])].sort((a, b) => a - b));
    mostrar({ titulo: "Nota juntada ao e-mail.", texto: resumoDoEnvio(o) });
    await recarregarEnvios();
  });

  function comecarComOficio() {
    setTentouOficio(true);
    if (!oficio.trim()) { document.getElementById(`${base}-oficio`)?.focus(); return; }
    void agir("oficio", async () => { await iniciarEnvio(envio.contrato_id, envio.medicao_ids, oficio); await recarregarEnvios(); });
  }

  // a FRC assinada e a regularidade do mes, anexadas na propria linha do que falta; devolve se entrou e o envio foi relido
  const envioLido = useRef(envio);
  useEffect(() => { envioLido.current = envio; }, [envio]);
  async function anexarItem(acao: AcaoDeAnexar, subida: EnvioDeArquivo, f: File): Promise<boolean> {
    const frc = acao.tipo === "frc", fd = new FormData();
    fd.append("arquivo", f);
    if (frc) fd.append("tipo_doc", "fatura"); else fd.append("entidade_id", String(acao.entidadeId));
    let entrou = false;
    const antes = envio;
    setSaiuDe(null);
    await mudar(async () => {
      try {
        const r = await subida.enviar<{ saiu_de?: SaiuDe | null } | undefined>(frc ? `/api/medicoes/${acao.medicaoId}/notas` : "/api/documentos/regularidades", fd);
        entrou = true;
        setSaiuDe(r?.saiu_de ?? null);
        mostrar({ titulo: frc ? "FRC assinada anexada." : "Regularidade anexada.", texto: f.name });
      } catch (x) {
        if (envioReservado(x)) recusar("falta", x);
        if (mensagem(x) !== SEM_RESPOSTA_DO_ENVIO) return;      // sem a resposta, pode ter entrado: a releitura diz
      }
      await depoisDeAnexar();
    });
    return entrou && envioLido.current !== antes;
  }

  // #1046: remover age no primeiro clique. O documento tem o Desfazer de 15 s, que o servidor honra; a resposta dele vem no
  // mesmo canto da mensagem, tambem para quem ja' foi a outra pagina. Para o link do OneDrive o servidor ainda nao desfaz
  const tirar = (chave: string, nome: string, acao: Extract<AcaoAnexo, { id: number }>) => agir(`remover:${chave}`, async () => {
    if (pid === null) return;
    const documento = acao.tipo === "extra";
    await api(`/api/protocolos/${pid}/${documento ? "pecas" : "links"}/${acao.id}/remover`, { method: "POST", body: "{}" });
    setRemover(null);
    mostrar(documento ? { titulo: "Anexo removido.", texto: nome, prazoAbsoluto: prazoDoDesfazer(), desfazer: () => void trazerDeVolta(acao.id, nome) }
      : { titulo: "Link removido.", texto: nome });
    await carregar();
  });
  const trazerDeVolta = (id: number, nome: string): Promise<void> => mudar(async () => {
    const chave = `anexo-${id}`;
    mostrar({ titulo: "Trazendo de volta…", texto: nome, tom: "info", permanente: true, chave });
    try {
      await api(`/api/protocolos/${pid}/pecas/${id}/desfazer-remocao`, { method: "POST", body: "{}" });
      mostrar({ titulo: "Anexo de volta.", texto: nome, chave });
    } catch (x) {
      mostrar({ titulo: `Não foi possível trazer ${nome} de volta`, texto: comPontoFinal(mensagem(x)), tom: "alerta", permanente: true, chave,
        acao: semResposta(x) ? { rotulo: "Tentar novamente", aoClicar: () => void trazerDeVolta(id, nome) } : undefined });
      if (!semResposta(x)) return;
    }
    await carregar();
  });

  // #1090: a carta assinada, uma por vez (duas soltas juntas nao viram uma so', com a outra sumindo sem aviso), com o
  // andamento na ficha dela. Entregue, o servidor a le ("Conferindo…"); a conferencia das paginas segue depois, no selo
  async function anexarAssinada(arquivos: File[]) {
    const [f] = arquivos;
    if (!f || pid === null) return;
    // a montagem apaga a assinada que o servidor tem: a que chega no meio dela sumiria
    const motivo = cartaAssinada.enviando ? ESPERE_A_CARTA : fazendo === "montar" ? "Espere a carta nova, que está sendo montada."
      : arquivos.length > 1 ? "Solte uma carta assinada por vez." : ehPdf(f) ? "" : `Somente PDF: ${f.name}`;
    cartaAssinada.esquecer();
    setRecusa(motivo ? { de: "assinada", motivo } : null);
    if (motivo) return;
    const fd = new FormData();
    fd.append("arquivo", f);
    await mudar(async () => {
      try {
        await cartaAssinada.enviar(`/api/protocolos/${pid}/assinado`, fd);
        mostrar({ titulo: "Carta assinada anexada.", texto: f.name });
      } catch (x) {
        if (envioReservado(x)) recusar("assinada", x);
        if (mensagem(x) !== SEM_RESPOSTA_DO_ENVIO) return;      // sem a resposta, pode ter entrado: a releitura diz
      } finally { setRecusa(r => (r?.motivo === ESPERE_A_CARTA ? null : r)); }
      await carregar();
    });
  }

  // a conferencia que nao terminou (o servidor reiniciou, o PDF demorou): "Tentar novamente" roda outra
  const conferirDeNovo = () => agir("conferir", async () => {
    if (pid === null) return;
    await api(`/api/protocolos/${pid}/conferir`, { method: "POST", body: "{}" });
    await carregar();
  });

  const montar = () => agir("montar", async () => {
    if (pid === null) return;
    // esta tela nao mostra o texto da carta: o gravado sem o campo do termo da' lugar ao padrao
    const r = await api<{ numero_oficio: string; numero_mudou?: boolean }>(`/api/protocolos/${pid}/montar`, { method: "POST",
      body: JSON.stringify({ refazer_texto: true, ...(dataCarta && dataCarta !== hojeLocal() ? { data: dataCarta } : {}) }) });
    setRecusa(null);                             // "Espere a carta nova" nao vale mais
    mostrar({ titulo: "Carta montada.", texto: r?.numero_mudou ? `Nº ${r.numero_oficio}, com o ano da data da carta.` : undefined });
    await reler();
  });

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
    if (!reserva || pid === null) return <Recusa>{recusa.motivo}</Recusa>;
    return (
      <div className="ta-legado">
        {/* concluido o registro, a nota foi enviada e sai desta lista: quem se le de novo e' a pagina */}
        <LiberarEnvio tabela="protocolos" id={pid} reserva={reserva} aoLiberar={concluido => { if (concluido) aoMudar(concluido); else void reler(); }} />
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
    if (remover !== l.chave) {
      // com o e-mail editado, tirar remonta o texto: pede a confirmacao antes
      return <Botao pequeno {...botaoDe(`remover:${l.chave}`)} gerundio="Removendo…" aria-label={`Remover ${l.texto} do e-mail`}
        onClick={() => (emailMexido ? setRemover(l.chave) : void tirar(l.chave, l.texto, acao))}>Remover do e-mail</Botao>;
    }
    return (
      <span className="k-botao-lista" role="group" aria-label={`Remover ${l.texto} do e-mail`}>
        <span className="k-texto k-texto--pequeno">O texto editado do e-mail será montado novamente.</span>
        <Botao tom="perigo" pequeno {...botaoDe(`remover:${l.chave}`)} gerundio="Removendo…" onClick={() => void tirar(l.chave, l.texto, acao)}>Remover do e-mail</Botao>
        <Botao tom="texto" pequeno onClick={() => setRemover(null)}>Manter</Botao>
      </span>
    );
  }

  const linhaDe = (l: LinhaAnexo): ReactNode => {
    const { acao } = l;
    const linha = { icone: ICONE_LINHA[l.estado], titulo: l.texto, apoio: apoioDaLinha(l), valor: l.valor != null ? brl(l.valor) : undefined };
    return podeEditar && (acao?.tipo === "regularidade" || acao?.tipo === "frc")
      ? <LinhaDeAnexar key={l.chave} {...linha} rotulo={l.texto} aoAnexar={(subida, f) => anexarItem(acao, subida, f)}
          seContinuaFaltando={acao.tipo === "regularidade" ? "O arquivo foi anexado, mas é de outro mês." : undefined} />
      : <LinhaLista key={l.chave} {...linha} acao={acaoDaLinha(l)} />;
  };

  const adicionarLink = (nome: string, url: string) => agir("link", async () => {
    await api(`/api/protocolos/${pid}/links`, { method: "POST", body: JSON.stringify({ nome, url }) });
    mostrar({ titulo: "Link adicionado.", texto: nome });
    await carregar();
    documentos.fechar();
  });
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
    <Botao tom="contorno" igual icone="lapis" disabled={ocupado || mudando > 0} onClick={() => setFora(true)}>Registrar envio externo</Botao>
  );
  const btEnviar = (texto: string, enviar?: () => void, dica?: string) => {
    if (dica) {
      return <Dica texto={dica} alinhar="fim"><Botao tom="cheio" igual icone="correio" aria-disabled>{texto}</Botao></Dica>;
    }
    return <Botao tom="cheio" igual icone="correio" disabled={!enviar} ocupado={!!enviar && enviando} onClick={enviar}
      aria-describedby={!enviar && pendencias.length > 0 ? `${base}-falta` : undefined}>{texto}</Botao>;
  };
  const saiPara = <p className="k-form__nota">Confira a prévia acima. O envio é feito pela sua conta, depois da confirmação.</p>;
  const rodapeDoEmail = (enviar: () => void, descartar: ReactNode) => {
    if (bloqueado) return <Rodape lado={descartar}>{btFora}{btEnviar("Envio bloqueado")}</Rodape>;
    if (comCarta && !assinado) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "Libera depois de anexar o assinado.")}</Rodape>;
    if (andando) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviando…", undefined, "O e-mail está saindo")}</Rodape>;
    if (preso) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "Há um envio retido")}</Rodape>;
    // a escolha das certidoes por confirmar: o e-mail ainda e' o da escolha gravada
    if (escolhaPendente) return <Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "Confirme ou desfaça a mudança das certidões")}</Rodape>;
    // enquanto outra acao muda o que o e-mail leva, ele nao sai; quem gira e' o botao dela
    if ((ocupado || mudando > 0) && !enviando) return <>{saiPara}<Rodape lado={descartar}>{btFora}{btEnviar("Enviar a nota", undefined, "O e-mail está sendo atualizado")}</Rodape></>;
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
  // no que falta, ao lado; desmarcar a exigida vira o que falta, sem motivo. Abre sozinha so' com a mudanca por confirmar
  const empresasCert = [...new Map(oferecidas.map(x => [x.entidade_id, x.entidade])).entries()];
  const idEscolha = `${base}-certidoes`;
  const naEscolha = oferecidas.filter(naEscolhaDoEnvio);
  const certAberta = naEscolha.length > 0 && (!!escolhaPendente || !!verCert);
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
      {escolhaPendente && (
        <span className="k-botao-lista" role="group" aria-label="Mudar as certidões do envio">
          <span className="k-texto k-texto--pequeno">O texto editado do e-mail será montado novamente.</span>
          <Botao tom="perigo" pequeno onClick={() => void gravarEscolha(escolhaPendente)}>Mudar as certidões</Botao>
          <Botao tom="texto" pequeno onClick={() => setEscolhaPendente(null)}>Manter</Botao>
        </span>
      )}
    </div>
  );

  // issue #997: os anexos dentro do e-mail, como no Outlook: uma ficha por arquivo da previa (o que o servidor envia) e
  // por link do OneDrive; o documento complementar e o link com o remover (a mesma confirmacao com o texto editado). A
  // ficha do .zip das certidoes leva a contagem e abre a escolha; sem o .zip (nenhuma escolhida, ou a carta que as leva
  // dentro), a escolha abre pelo botao ao lado das fichas
  const todasAsFichas = det ? fichasDoEmail(det.previa, det.extras ?? []) : [];
  const nCert = (det?.certidoes ?? []).length;
  const fichas = juntarZipsDeCertidoes(todasAsFichas, nCert, (det?.previa.anexos ?? []).filter(a => a.origem === "certidoes"));
  const removendo = fichas.find(f => f.chave === remover && f.acao);
  const acoesDaFicha = (f: FichaAnexo): ReactNode => {
    const acao = f.acao;
    if (!podeEditar || !acao) return null;
    return <Tirar rotulo={`Remover ${f.nome} do e-mail`} desligado={ocupado}
      aoTirar={() => (emailMexido ? setRemover(f.chave) : void tirar(f.chave, f.nome, acao))} />;
  };
  const anexosDoEmail = det && (fichas.length > 0 || naEscolha.length > 0 || (podeEditar && pid !== null)) && (
    <>
      {fichas.length > 0 && (
        <ul className="medicao-anexos">
          {fichas.map(f => {
            const saindo = fazendo === `remover:${f.chave}`;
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
      {removendo?.acao && (
        <span className="k-botao-lista" role="group" aria-label={`Remover ${removendo.nome} do e-mail`}>
          <span className="k-texto k-texto--pequeno">O texto editado do e-mail será montado novamente.</span>
          <Botao tom="perigo" pequeno {...botaoDe(`remover:${removendo.chave}`)} gerundio="Removendo…"
            onClick={() => void tirar(removendo.chave, removendo.nome, removendo.acao!)}>Remover do e-mail</Botao>
          <Botao tom="texto" pequeno onClick={() => setRemover(null)}>Manter</Botao>
        </span>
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
      <Pares itens={[[cartasNf.length > 1 ? "Ofícios" : "Ofício", det.carta?.oficio ?? "—"],
        ["Carta", montado ? <Baixar key="carta" href={pacote} nome={arquivoCarta}>{arquivoCarta}</Baixar> : "a montar"],
        ...(assinado ? [["Assinada", <span key="conf" className="k-botao-lista">{seloDaConferencia(conf, true)}
          {podeEditar && naoConferida && <Botao pequeno {...botaoDe("conferir", cartaAssinada.enviando)} aria-label="Tentar novamente a conferência da carta assinada"
            onClick={() => void conferirDeNovo()}>Tentar novamente</Botao>}</span>] as Par] : [])]} />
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
              {...botaoDe("montar", mudando > 0 || (!!det.bloqueio && !det.remontar_liberado))}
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
          acoes={<Botao pequeno {...botaoDe(`juntar:${o.chave}`, mudando > 0)} gerundio="Juntando…" onClick={() => void juntar(o)}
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
      {andando && (
        <Aviso tom="info" papel="status" titulo="E-mail ao órgão saindo">
          <ProgressoEnvio andamento={andamento ?? envio.envio_andamento ?? null} />
        </Aviso>
      )}
      {(erroDaLista || erroDet) && <Falha titulo={`Não foi possível ${det ? "atualizar" : "abrir"} o envio.`} tentando={fazendo === "ler"}
        aoTentar={() => void agir("ler", async () => { if (erroDaLista) await recarregarEnvios(); await carregar(); })}>{erroDaLista || erroDet}</Falha>}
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
        <CaixaForm titulo="Nº do ofício" aoEnviar={comecarComOficio}>
          <p className="k-texto">{`${envio.orgao ? `${envio.orgao} exige` : "O órgão exige"} o nº do ofício antes do e-mail: a carta é emitida com ele.`}</p>
          <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
            <Campo rotulo="Nº do ofício" id={`${base}-oficio`} obrigatorio erro={erroOficio}>
              <input id={`${base}-oficio`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40}
                placeholder="ex.: 362/2026…" value={oficio} aria-invalid={erroOficio ? true : undefined}
                aria-describedby={erroOficio ? `${base}-oficio-erro` : undefined} onChange={ev => setOficio(ev.target.value)} />
            </Campo>
            <Botao tom="cheio" type="submit" {...botaoDe("oficio")} gerundio="Montando…">Montar o e-mail</Botao>
          </div>
          {recusaDe("oficio")}
        </CaixaForm>
        <Nota>Os anexos ao lado já valem para este envio.</Nota>
        {/* #1080: quem so' registra o que ja' saiu por fora nao precisa montar um e-mail que nao vai mandar */}
        {podeRegistrar && <Rodape>{btFora}</Rodape>}
      </>
    );
  } else if (det && !esperando) {
    corpo = (
      <>
        {cab}{topo}{carta}
        <EmailEnvio key={`${pid}-${montagem}`}
          ocupado={ocupado} inicial={{ para: det.previa.para, copia: det.previa.copia, cco: [], assunto: det.previa.assunto, corpo: det.previa.corpo }}
          aoMexer={v => { naTela.current.mexido = v; setEmailMexido(v); }} aoEnviar={pedirEnvio} depois={depois} pe={pe} anexos={anexosDoEmail} />
      </>
    );
  } else if (falhouAbrir && abre && pid === null) {
    corpo = (
      <>
        {cab}{topo}
        {/* o estado pode ter mudado (a outra metade, o registro externo): le' os envios de novo antes de tentar */}
        <div><Botao pequeno ocupado={fazendo === "reabrir" || fazendo === "abrir"}
          onClick={() => void agir("reabrir", async () => { await recarregarEnvios(); setTentativa(t => t + 1); })}>Tentar novamente</Botao></div>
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
          aoFechar={() => { if (!enviando) setConfirmar(null); }}
          pe={<>
            {!enviando && <Botao tom="contorno" onClick={() => setConfirmar(null)}>Voltar para o e-mail</Botao>}
            <Botao tom="cheio" icone="correio" ocupado={enviando} disabled={mudando > 0} gerundio="Enviando…" onClick={() => void enviarConfirmado()}>Enviar a nota</Botao>
          </>}>
          <div className="medicao-quebra">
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
          {erroJanela && <div ref={recusaDaJanela}><Recusa>{erroJanela}</Recusa></div>}
        </Janela>
      )}
      {fora && (
        <RegistrarFora envios={registraveis} medicaoId={medicaoId} comSiga={comSiga}
          oficioInicial={oficio.trim() || det?.carta?.oficio || ""}
          pendencias={det ? { [envio.chave]: pendencias } : undefined}
          aoRecarregar={() => aoMudar()} aoFechar={() => setFora(false)}
          aoFeito={a => { setFora(false); aoMudar(a); }} />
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
const ehPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

/** O que falta e se anexa aqui mesmo (a FRC assinada, a regularidade do mes). O "Anexar" diz o andamento, e embaixo fica a
 *  ficha do arquivo, com o motivo da recusa e "Tentar novamente": uma por linha, sem travar as outras. */
function LinhaDeAnexar({ rotulo, aoAnexar, seContinuaFaltando, ...linha }: {
  rotulo: string; aoAnexar: (subida: EnvioDeArquivo, arquivo: File) => Promise<boolean>;
  /** o que dizer quando o arquivo entrou e a linha continua aqui */
  seContinuaFaltando?: string;
} & Omit<ComponentProps<typeof LinhaLista>, "acao">) {
  const subida = useEnvioDeArquivo();
  const [aviso, setAviso] = useState("");
  async function anexar(f: File | undefined) {
    if (!f || subida.enviando) return;
    subida.esquecer();
    if (!ehPdf(f)) { setAviso(`Somente PDF: ${f.name}`); return; }
    setAviso("");
    // o envio ja' foi lido de novo: a linha resolvida saiu da tela
    if (await aoAnexar(subida, f) && seContinuaFaltando) setAviso(seContinuaFaltando);
  }
  return (
    <>
      <LinhaLista {...linha} acao={
        <label className="k-anexo k-anexo--botao">
          <span className="k-botao k-botao--contorno k-botao--pequeno" aria-busy={subida.enviando || undefined}>
            {subida.enviando ? <><Girador />Enviando…</> : "Anexar"}</span>
          <input type="file" accept="application/pdf" className="k-so-leitor" disabled={subida.enviando} aria-label={`Anexar ${rotulo}`}
            onChange={ev => { void anexar(ev.currentTarget.files?.[0]); ev.currentTarget.value = ""; }} />
        </label>} />
      {(subida.enviando || subida.erro || aviso) && (
        <li className="k-lista__item">
          <div className="k-lista__textos">
            {aviso && <div className="k-campo" data-estado="erro" role="alert"><MensagemCampo>{aviso}</MensagemCampo></div>}
            <FichaDoEnvio envio={subida} aoTentar={f => void anexar(f)} />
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
 *  porque o e-mail se monta de novo a cada anexo e levaria junto o motivo da recusa e o que se escreveu. Quem sai da pagina
 *  nao cancela a fila. */
function useDocumentos(pid: number | null, { mudar, reler, aoRecusar }: {
  mudar: (f: () => Promise<unknown>) => Promise<void>; reler: () => Promise<unknown>; aoRecusar: (x: unknown) => void;
}) {
  const mostrar = useMensagem();
  const envio = useEnvioDeArquivo();
  const [aberto, setAberto] = useState(false);
  const [fila, setFila] = useState<{ arquivo: File; motivo?: string }[]>([]);
  const [tipoErrado, setTipoErrado] = useState("");
  const [link, setLink] = useState({ nome: "", url: "" });
  const porSubir = useRef<File[]>([]);
  const subindo = useRef(false);

  async function subir(arquivos: File[]) {
    porSubir.current.push(...arquivos);
    setFila(l => [...l.filter(x => !arquivos.includes(x.arquivo)), ...arquivos.map(arquivo => ({ arquivo }))]);
    if (subindo.current) return;                 // a volta que ja' corre leva os novos
    subindo.current = true;
    await mudar(async () => {
      const entraram: string[] = [];
      let recusou = false, conferir = false;
      for (let f = porSubir.current.shift(); f; f = porSubir.current.shift()) {
        const arquivo = f, fd = new FormData();
        fd.append("tipo", "anexo");
        fd.append("arquivo", arquivo);
        try {
          await envio.enviar(`/api/protocolos/${pid}/pecas`, fd);
          entraram.push(arquivo.name);
          setFila(l => l.filter(x => x.arquivo !== arquivo));
        } catch (x) {
          recusou = true;
          conferir ||= mensagem(x) === SEM_RESPOSTA_DO_ENVIO;      // pode ter entrado: a lista de anexos responde
          aoRecusar(x);
          setFila(l => l.map(y => (y.arquivo === arquivo ? { arquivo, motivo: mensagem(x) } : y)));
        }
      }
      subindo.current = false;
      if (entraram.length > 0) mostrar(entraram.length === 1 ? { titulo: "Documento anexado.", texto: entraram[0] } : { titulo: `${entraram.length} documentos anexados.` });
      if (entraram.length > 0 || conferir) await reler();
      if (!recusou) setAberto(false);
    });
  }
  return {
    aberto, setAberto, envio, fila, tipoErrado, link, setLink, subir,
    escolher(arquivos: File[]) {
      const recusados = arquivos.filter(f => !/\.(pdf|zip)$/i.test(f.name));
      setTipoErrado(recusados.length > 0 ? `Somente PDF ou .zip: ${recusados.map(f => f.name).join(", ")}` : "");
      if (recusados.length === 0 && arquivos.length > 0) void subir(arquivos);
    },
    desistir: (arquivo: File) => setFila(l => l.filter(x => x.arquivo !== arquivo)),
    fechar() { setLink({ nome: "", url: "" }); setAberto(false); },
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
  const { aberto, setAberto, envio, fila, tipoErrado, link, setLink, subir, escolher, desistir } = documentos;
  const [tentou, setTentou] = useState(false);
  const { nome, url } = link;
  const erroNome = tentou && !nome.trim() ? "Escreva o nome do arquivo." : undefined;
  const erroUrl = tentou && !url.trim() ? "Cole o link do OneDrive." : undefined;
  const daVez = envio.enviando ? envio.arquivos[0] : undefined;
  const travado = envio.enviando || botaoDoLink.ocupado || botaoDoLink.disabled;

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
        {tipoErrado && <Recusa>{tipoErrado}</Recusa>}
        <FichaDoEnvio envio={{ ...envio, erro: "" }} aoTentar={() => {}} />
        {fila.filter(x => x.arquivo !== daVez).map((x, i) => x.motivo
          ? <FichaDoEnvio key={i} envio={{ ...envio, enviando: false, erro: x.motivo, arquivos: [x.arquivo], esquecer: () => desistir(x.arquivo) }}
              aoTentar={f => void subir([f])} />
          : <Arquivo key={i} nome={x.arquivo.name} detalhe="Na fila" />)}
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

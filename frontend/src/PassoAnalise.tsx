import { useEffect, useId, useRef, useState } from "react";
import { api, apiForm } from "./api";
import { Baixar, BarraDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import { boletimVigente, CaixaBoletim, JanelaAceiteDiferenca, LinhaBoletim, LinhaDiferenca, precisaAceite, useAgirLocal } from "./Boletim";
import CampoValor from "./CampoValor";
import { fmtTamanho } from "./formato";
import { IconeKit } from "./iconesKit";
import { useApareceJunto } from "./leituraJunta";
import { Link } from "./Link";
import { diasUteis } from "./listaMedicoes";
import { descontaNaNota, EXCECOES } from "./medicao";
import { JanelaAncoras } from "./MedicaoJanelas";
import {
  Arquivo, Bloco, Botao, BotaoLink, CaixaForm, Campo, CampoRotulo, EsperaLeitura, FeitoEm, Grade, NaoFeito, Nota, Pares, Recusa, Rodape,
  Soltar, Tirar, Traco, type Par,
} from "./medicaoKit";
import type { AoMudar } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";
import { Aviso, Carregando, Contador, Falha, Janela, Selo, Trava } from "./pecasKit";
import { mesmoArquivo, mesmoTexto, usePedidoConferido } from "./pedidoConferido";
import { useRascunho } from "./rascunho";
import { diaMes } from "./Passos";
import { LENDO_AINDA, useValorDaRevisao } from "./leituraPlanilha";
import { centavosDoTexto, type DetalhePlanilha, registrarRevisao, versaoMaisNova, rotuloVersao, type Versao } from "./PlanilhaCarta";
import {
  CLASSIFICACOES, doFaturamento, EVENTO_RESPOSTAS_LIDAS, ORIGEM_DA_RESPOSTA, ROTULO_CLASSIFICACAO, type Classificacao, type PlanilhaDaResposta,
  type RespostaOrgao,
} from "./respostasOrgao";
import { ligadoAMedicao, type PainelSiga, type ProcessoSiga } from "./siga";
import { fmtDataPura, fmtHora } from "./tempo";
import { AvisoDoServidorDeEmail, CorpoResposta } from "./CorpoResposta";
import { PedidoDaResposta } from "./RespostaAoPedido";
import { useMostradas, useRespostas, type RespostaLida } from "./useRespostas";
import { coladoRecusado } from "./valorColado";

// Passo 2, "Análise do órgão", da pagina da medicao refeita no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js,
// pAnalise e blocoProcesso). Na vez: os fatos do envio (enviada em, oficio, versao), a localizacao do processo no SIGA
// (#508/#668: o processo ligado a' medicao, ou o campo unico "Processo ou link do SIGA"), a caixa "Boletim" (Boletim.tsx;
// a revisao troca a caixa pela "Solicitação de revisão", #553) e as respostas do orgao por e-mail (#644/#667); o pe'
// "Preparar PDF para assinatura" (as ancoras do DocuSign, em toda obra). Feito (aberto depois): "Feito em", o boletim
// registrado, a diferenca e o processo em leitura. Diretoria: tudo em leitura, sem formulario.

/** #1079: o nº igual ao do SIGA, sem espacos e sem diferenca de caixa (a mesma comparacao do servidor, siga.normalizar_numero). */
const mesmoNumero = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.replace(/\s+/g, "").toUpperCase() === b.replace(/\s+/g, "").toUpperCase();

/** O processo do SIGA desta medicao: o ligado a ela (o do nº da planilha, se houver), senao o avulso (sem medicao)
 *  com o mesmo nº. O ligado a outra medicao nunca aparece aqui. */
export function processoDa(processos: ProcessoSiga[], medicaoId: number, numero: string | null,
                           envio?: { codigo: string | null; numero: string | null } | null): ProcessoSiga | null {
  // No par, o processo pode ter um ou dois protocolos. A lista antiga só tinha o vínculo principal.
  if (envio?.codigo) return processos.find(p => p.codigo === envio.codigo && (ligadoAMedicao(p, medicaoId) || (!p.medicao_ids && p.medicao_id === null))) ?? null;
  const igual = (p: ProcessoSiga) => mesmoNumero(p.numero, numero);
  const daMedicao = processos.filter(p => ligadoAMedicao(p, medicaoId));
  return daMedicao.find(igual) ?? (envio?.numero ? null : daMedicao[0])
    ?? processos.find(p => p.medicao_id === null && !p.protocolo_id && igual(p)) ?? null;
}

const dia = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const ehLink = (t: string) => /^https?:\/\//i.test(t);

/** O campo unico "Processo ou link do SIGA": o link de acompanhamento vai para POST /api/siga/medicoes/{id}/link (#668:
 *  poe o processo em acompanhamento); o nº, para POST /api/medicoes/{id}/planilhas/numero-siga. O erro fica no campo. */
function CampoProcesso({ medicaoId, inicial, aoSalvar }: { medicaoId: number; inicial: string; aoSalvar: () => void }) {
  const id = useId();
  const conferir = usePedidoConferido(), { agir, erro, ocupado, limpar } = useAgirLocal();
  const [valor, setValor] = useState(inicial);
  const [tentou, setTentou] = useState(false);
  const falta = tentou && !valor.trim() ? "Informe o nº do processo ou o link do SIGA." : undefined;
  async function salvar() {
    setTentou(true);
    const t = valor.trim();
    if (!t) { limpar(); document.getElementById(id)?.focus(); return; }
    const link = ehLink(t);
    const entrou = async () => (link
      ? (await api<PainelSiga>("/api/siga")).processos.find(p => p.medicao_id === medicaoId && !!p.codigo && t.includes(p.codigo))
      : mesmoNumero((await api<DetalhePlanilha>(`/api/medicoes/${medicaoId}`)).planilha_siga?.numero, t));
    await agir(fim => conferir<unknown>(() => api(link ? `/api/siga/medicoes/${medicaoId}/link` : `/api/medicoes/${medicaoId}/planilhas/numero-siga`,
      { method: "POST", body: JSON.stringify(link ? { link: t } : { numero: t }) }), entrou,
    { leva: t, formulario: true, recado: () => ({ naoDeu: "O processo não foi salvo", se: "se o processo foi salvo", onde: t }), ...fim }),
    "Processo salvo.", { depois: aoSalvar });
  }
  const mensagem = falta ?? (erro || undefined);
  return (
    <form className="k-pilha k-pilha--3" noValidate aria-label="Processo do SIGA" onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
      <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
        <Campo rotulo="Processo ou link do SIGA" id={id} erro={mensagem}>
          <input id={id} name="processo_siga" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={500}
            placeholder="nº do processo ou https://…" value={valor} aria-invalid={mensagem ? true : undefined}
            aria-describedby={mensagem ? `${id}-erro` : undefined} onChange={ev => { setValor(ev.target.value); limpar(); }} />
        </Campo>
        <Botao type="submit" ocupado={ocupado}>Salvar</Botao>
      </div>
    </form>
  );
}

/** "Localização do processo": os pares do processo lido do SIGA, "Abrir no SIGA" e "Ver as movimentações"; sem processo
 *  ligado (e quem edita), o campo "Processo ou link do SIGA". A falha da leitura do SIGA tem "Tentar novamente". */
function BlocoProcesso({ medicaoId, siga, falhou, tentando, numero, podeLigar, aoTentar, aoSalvar }: {
  medicaoId: number; siga: PainelSiga | null; falhou: boolean; tentando: boolean; numero: string | null;
  /** quem edita, no passo da vez: oferece o campo quando falta o processo ligado a' medicao */
  podeLigar: boolean; aoTentar: () => void; aoSalvar: () => void;
}) {
  if (falhou) {
    return (
      <Bloco titulo="Localização do processo">
        <Falha aoTentar={aoTentar} tentando={tentando}>Não foi possível ler o SIGA agora.</Falha>
      </Bloco>
    );
  }
  if (!siga) return null;
  const proc = processoDa(siga.processos ?? [], medicaoId, numero);
  // o avulso de mesmo nº (sem medicao) aparece, mas o link ainda pode ligar o processo a' medicao (#668)
  const ligar = podeLigar && proc?.medicao_id !== medicaoId;
  if (!proc) {
    if (!ligar) return numero ? <Bloco titulo="Localização do processo"><Pares itens={[["Nº do SIGA", numero]]} /></Bloco> : null;
    return (
      <Bloco titulo="Localização do processo" sub="Nenhum processo vinculado a esta medição">
        <CampoProcesso medicaoId={medicaoId} inicial={numero ?? ""} aoSalvar={aoSalvar} />
      </Bloco>
    );
  }
  const n = proc.numero ?? proc.codigo ?? `Processo ${proc.id}`;
  const historico = { para: { tela: "siga" as const }, busca: { processo: String(proc.id) } };
  const itens: Par[] = [
    ["Processo", <Link key="p" {...historico} className="k-link">{n}</Link>],
    ["Setor atual", proc.setor || <Traco />],
    ["Pessoa no órgão", proc.com_quem || <Traco />],
    ["No setor desde", proc.desde ? `${dia(proc.desde)}${proc.dias_uteis !== null && proc.dias_uteis !== undefined ? ` · ${diasUteis(proc.dias_uteis)}` : ""}` : <Traco />],
  ];
  if (proc.ultima) itens.push(["Última movimentação", `${dia(proc.ultima.data)}: ${proc.ultima.evento || proc.ultima.tipo}`, true]);
  return (
    <Bloco titulo="Localização do processo" sub={siga.lido_em ? `Lido do SIGA às ${fmtHora(siga.lido_em)}` : undefined}>
      <Pares itens={itens} />
      {(proc.link || proc.movimentacoes.length > 0) && (
        <div className="k-botao-lista">
          {proc.link && (
            <a className="k-botao k-botao--contorno k-botao--pequeno" href={proc.link} target="_blank" rel="noreferrer">
              <IconeKit nome="externo" />Abrir no SIGA</a>
          )}
          {proc.movimentacoes.length > 0 && <Link {...historico} className="k-link">Ver as movimentações</Link>}
        </div>
      )}
      {ligar && <CampoProcesso medicaoId={medicaoId} inicial={proc.link ?? ""} aoSalvar={aoSalvar} />}
    </Bloco>
  );
}

/** "Usar como versão" (#954): a planilha da resposta que o leitor nao leu vira a proxima versao, com o total da
 *  medicao que a pessoa confere (o servidor recusa o que nao pode: depois do boletim, a mesma planilha de uma versao). */
function JanelaUsarVersao({ medicaoId, planilha, aoFechar, aoUsada }: {
  medicaoId: number; planilha: PlanilhaDaResposta; aoFechar: () => void; aoUsada: (aberto: boolean) => void;
}) {
  const p = useId();
  const conferir = usePedidoConferido(), { agir, erro, ocupado } = useAgirLocal();
  const [valor, setValor] = useState("");
  const [tentou, setTentou] = useState(false);
  const falta = !valor ? "Informe o total da medição nesta planilha." : undefined;
  async function usar() {
    setTentou(true);
    if (falta) { document.getElementById(`${p}-valor`)?.focus(); return; }
    if (coladoRecusado(`${p}-valor`)) return;
    const lista = `/api/medicoes/${medicaoId}/respostas-orgao`, leva = JSON.stringify({ valor });
    const entrou = async () => {
      const usada = (await api<RespostaOrgao[]>(lista)).flatMap(r => r.planilhas ?? []).find(x => x.id === planilha.id)?.versao;
      const v = usada && (await api<DetalhePlanilha>(`/api/medicoes/${medicaoId}`)).planilhas.find(x => x.versao === usada);
      return v && v.valor_pedido_centavos === centavosDoTexto(valor) ? v : null;
    };
    await agir(fim => conferir<{ versao: number }>(() => api(`${lista}/planilhas/${planilha.id}/usar`, { method: "POST", body: leva }), entrou,
      { leva, formulario: true, recado: () => ({ naoDeu: "A planilha não foi registrada como versão", se: "se a planilha foi registrada como versão", onde: planilha.nome }), ...fim }),
    r => `${rotuloVersao((r as { versao: number }).versao)} registrada.`, { depois: aoUsada });
  }
  return (
    <Janela titulo="Usar como versão" largura="media" formulario presa={ocupado} aoFechar={aoFechar} texto={planilha.nome}
      pe={<>
        <Botao onClick={aoFechar} disabled={ocupado}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={`${p}-form`} ocupado={ocupado}>Usar como versão</Botao>
      </>}>
      <form id={`${p}-form`} className="k-pilha k-pilha--4" noValidate aria-label="Usar como versão"
        onSubmit={ev => { ev.preventDefault(); void usar(); }}>
        {planilha.motivo && <Nota>{`Não lido: ${planilha.motivo}`}</Nota>}
        <Campo rotulo="Total da medição nesta planilha" id={`${p}-valor`} obrigatorio erro={tentou ? falta : undefined}>
          <CampoValor id={`${p}-valor`} name="valor" className="k-campo__entrada k-num" required value={valor} onChange={setValor} />
        </Campo>
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

/** A planilha .xlsx guardada de uma resposta (#954): baixar, e a versao que ela virou, ou "Usar como versão". */
function PlanilhaRecebida({ medicaoId, planilha, podeUsar, aoUsar }: {
  medicaoId: number; planilha: PlanilhaDaResposta; podeUsar: boolean; aoUsar: (p: PlanilhaDaResposta) => void;
}) {
  if (!planilha.baixada) return <Arquivo tipo="xls" nome={planilha.nome} detalhe={planilha.motivo ?? undefined} />;
  const baixar = <Baixar href={`/api/medicoes/${medicaoId}/respostas-orgao/planilhas/${planilha.id}`} nome={planilha.nome}>Baixar</Baixar>;
  const acoes = planilha.versao !== null
    ? <>{baixar}<Selo tom="info" pequeno>{rotuloVersao(planilha.versao)}</Selo></>
    : podeUsar && planilha.recusa === null
      ? <>{baixar}<Botao pequeno onClick={() => aoUsar(planilha)}>Usar como versão</Botao></>
      : baixar;
  const abertos = [planilha.chegou_antes_da ? `Chegou antes da ${rotuloVersao(planilha.chegou_antes_da).toLowerCase()}, que continua valendo` : "",
    planilha.mesmo_dia_da ? `Chegou no dia do envio da ${rotuloVersao(planilha.mesmo_dia_da).toLowerCase()}: confira qual vale` : "",
    planilha.motivo ? `Não lido: ${planilha.motivo}` : ""].filter(Boolean).join(" · ");
  const detalhe = planilha.versao === null ? planilha.recusa ?? (abertos || undefined) : undefined;
  return <Arquivo tipo="xls" nome={planilha.nome} detalhe={detalhe} acoes={acoes} />;
}

/** A classificacao da resposta (#957, P13): o selo da escolha (o pedido aberto em alerta) e "Trocar"; sem escolha, os
 *  seis botoes, um clique. "Outros" abre a janela do texto e do documento. */
function Classificar({ r, medicaoId, aoMudar, aoOutros }: {
  r: RespostaOrgao; medicaoId: number;
  /** a lista e' relida; os botoes so' destravam com ela */
  aoMudar?: () => unknown; aoOutros?: (r: RespostaOrgao) => void;
}) {
  const conferir = usePedidoConferido();
  const [trocando, setTrocando] = useState(false);
  const [clicada, setClicada] = useState<Classificacao | null>(null);
  const { agir, erro, ocupado } = useAgirLocal();
  const escolhida = r.classificacao ?? null;
  const pode = !!aoMudar && !!aoOutros;
  async function escolher(c: Classificacao) {
    if (c === "outros") { aoOutros?.(r); setTrocando(false); return; }
    const fd = new FormData();
    fd.append("classificacao", c);
    setClicada(c);
    const lista = `/api/medicoes/${medicaoId}/respostas-orgao`;
    await agir(fim => conferir<unknown>(() => apiForm(`${lista}/${r.id}/classificacao`, fd),
      async () => (await api<RespostaOrgao[]>(lista)).find(x => x.id === r.id && x.classificacao === c), {
        leva: c, recado: () => ({ naoDeu: "Não foi possível classificar a resposta do órgão", se: "se a classificação da resposta do órgão foi salva", onde: r.assunto || r.remetente }), ...fim,
      }), `Resposta classificada: ${ROTULO_CLASSIFICACAO[c]}.`, { depois: async () => { await aoMudar?.(); setTrocando(false); } });
  }
  if (escolhida && !trocando) {
    return (
      <div className="k-mensagem__pe">
        <Selo tom={r.pedido_aberto ? "alerta" : escolhida === "aprovou" ? "bom" : "neutro"} pequeno>{ROTULO_CLASSIFICACAO[escolhida]}</Selo>
        {r.classificada_por && <span className="k-texto k-texto--pequeno">{r.classificada_por}{r.classificada_em ? ` · ${diaMes(r.classificada_em)}` : ""}</span>}
        {pode && <BotaoLink onClick={() => setTrocando(true)}>Trocar</BotaoLink>}
      </div>
    );
  }
  if (!pode) return null;
  return (
    <div className="k-pilha k-pilha--2">
      <div className="k-mensagem__pe" role="group" aria-label="Classificar a resposta">
        {CLASSIFICACOES.map(([c, rotulo]) => (
          <Botao key={c} pequeno ocupado={ocupado && clicada === c} aria-disabled={ocupado || undefined}
            aria-pressed={escolhida === c || undefined} onClick={() => void escolher(c)}>{rotulo}</Botao>
        ))}
        {trocando && <BotaoLink onClick={() => setTrocando(false)}>Cancelar</BotaoLink>}
      </div>
      {erro && <Recusa>{erro}</Recusa>}
    </div>
  );
}

/** "Outros" (#957, P13): o que o orgao disse, em texto livre, e/ou o documento de resposta (PDF ou .xlsx). */
function JanelaOutros({ medicaoId, resposta, aoFechar, aoSalvo }: {
  medicaoId: number; resposta: RespostaOrgao; aoFechar: () => void; aoSalvo: (aberto: boolean) => void;
}) {
  const p = useId();
  const { agir, erro, ocupado } = useAgirLocal();
  const [texto, setTexto] = useState(resposta.classificacao === "outros" ? resposta.classificacao_texto ?? "" : "");
  const [arquivo, setArquivo] = useState<File | null>(null);
  useRascunho(!!arquivo);
  // o documento que a classificacao ja' guarda, ate' a pessoa tira-lo no X ou soltar outro no lugar
  const [guardado, setGuardado] = useState(resposta.arquivos?.[0] ?? null);
  const envio = useEnvioDeArquivo({ antes: "Salvando…", depois: arquivo ? undefined : "Salvando…", oQue: "a classificação da resposta" });
  const [tentou, setTentou] = useState(false);
  const falta = !texto.trim() && !arquivo && !guardado ? "Escreva o que o órgão disse ou anexe o documento." : undefined;
  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${p}-texto`)?.focus(); return; }
    const fd = new FormData();
    fd.append("classificacao", "outros");
    if (texto.trim()) fd.append("texto", texto.trim());
    if (arquivo) fd.append("arquivo", arquivo); else if (resposta.arquivos?.length && !guardado) fd.append("sem_arquivo", "true");
    const lista = `/api/medicoes/${medicaoId}/respostas-orgao`;
    const entrou = async () => {
      const x = (await api<RespostaOrgao[]>(lista)).find(y => y.id === resposta.id && y.classificacao === "outros" && mesmoTexto(texto, y.classificacao_texto));
      if (!x || !arquivo) return x && (x.arquivos ?? []).length === (guardado ? 1 : 0) ? x : null;
      for (const a of x.arquivos ?? []) if (!resposta.arquivos?.some(y => y.id === a.id) && await mesmoArquivo(arquivo, a)) return x;
      return null;
    };
    await agir(fim => envio.enviar<unknown>(`${lista}/${resposta.id}/classificacao`, fd, entrou, { formulario: true, ...fim }),
      "Resposta classificada: Outros.", { depois: aoSalvo });
  }
  return (
    <Janela titulo="Outros" largura="media" formulario presa={ocupado} aoFechar={aoFechar} texto={resposta.assunto || resposta.remetente}
      pe={<>
        <Botao onClick={aoFechar} disabled={ocupado}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={`${p}-form`} ocupado={ocupado} gerundio={envio.texto}>Salvar</Botao>
      </>}>
      <form id={`${p}-form`} className="k-pilha k-pilha--4" noValidate aria-label="Outros"
        onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
        <Trava fechada={ocupado}>
          <Campo rotulo="O que o órgão disse" id={`${p}-texto`} erro={tentou ? falta : undefined}>
            <textarea id={`${p}-texto`} name="texto" className="k-campo__entrada" rows={4} maxLength={2000}
              value={texto} onChange={ev => setTexto(ev.target.value)} />
          </Campo>
        </Trava>
        {arquivo
          ? <Arquivo tipo={arquivo.name.toLowerCase().endsWith(".xlsx") ? "xls" : "pdf"} nome={arquivo.name} detalhe={fmtTamanho(arquivo.size)}
              acoes={<Tirar rotulo={`Tirar ${arquivo.name}`} desligado={ocupado} aoTirar={() => setArquivo(null)} />} />
          : guardado
          ? <Arquivo tipo={guardado.nome.toLowerCase().endsWith(".xlsx") ? "xls" : "pdf"} nome={guardado.nome} detalhe={fmtTamanho(guardado.tamanho)}
              acoes={<Tirar rotulo={`Tirar ${guardado.nome}`} desligado={ocupado} aoTirar={() => setGuardado(null)} />} />
          : <Soltar texto="Arraste o documento" sub="PDF ou .xlsx" aceitar=".pdf,.xlsx" desligado={ocupado} aoEscolher={a => setArquivo(a[0] ?? null)} />}
        <BarraDoEnvio envio={envio} />
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

const naoDoFaturamento = (r: RespostaOrgao) => !doFaturamento(r);

/** As respostas por e-mail lidas das conversas que o sistema enviou (#644): a da planilha/carta e, desde a #957, as da
 *  nota (a do espelho, que e' do faturamento, fica no passo Notas desde a #996), no desenho da mensagem do kit; a que trouxe o link de acompanhamento (#667) leva o selo
 *  "Protocolo do SIGA" e o processo dela. Dos anexos, so' a planilha .xlsx fica guardada (#954); o resto tem so' o
 *  nome. Quem opera classifica cada uma com um clique (#957). */
export function RespostasPorEmail({ medicoes, siga, podeEditar, podeUsar = false, aoMudar }: {
  /** a medicao da pagina e, no par, a outra metade: o reajuste pode ter saido num e-mail so' dele */
  medicoes: Medicao[]; siga: Pick<PainelSiga, "processos"> | null;
  /** quem opera classifica, atende o pedido e corrige; quem so' consulta le */
  podeEditar: boolean;
  /** "Usar como versão" na planilha que o leitor nao leu: so' na Analise da vez */
  podeUsar?: boolean;
  /** gravada a classificacao ou o atendimento: a pagina (com quem esta') e' relida */
  aoMudar: AoMudar;
}) {
  const { respostas, falhou, tentando, ler, tentar } = useRespostas(medicoes.map(m => m.id), naoDoFaturamento);
  const [outros, setOutros] = useState<RespostaLida | null>(null);
  const [usando, setUsando] = useState<{ planilha: PlanilhaDaResposta; da: number } | null>(null);       // #954: "Usar como versão"
  const caixa = useRef<HTMLDivElement>(null);
  useMostradas(caixa, respostas);
  // #957: classificada a resposta, a lista e a pagina (com quem esta') sao relidas; a promessa e' a da lista
  const classificada: AoMudar = x => { aoMudar(x); return ler(); };
  const aoClassificada = podeEditar ? classificada : undefined;
  const doReajuste = (r: RespostaLida) => medicoes.length > 1 && medicoes.find(m => m.id === r.da)?.tipo === "reajuste";
  if (respostas.length === 0 && !falhou) return null;
  return (
    <div id="respostas" ref={caixa}>
      <Bloco titulo="Respostas por e-mail" lado={respostas.length > 0 && <Contador tom="info">{respostas.length}</Contador>}>
        {falhou && <Falha aoTentar={tentar} tentando={tentando}>Não foi possível ler as respostas por e-mail.</Falha>}
        {respostas.length > 0 && <ol className="k-pilha k-pilha--3" aria-label="Respostas por e-mail">
          {respostas.map(r => {
            const protocolo = r.siga_processo_id ? siga?.processos?.find(p => p.id === r.siga_processo_id) ?? null : null;
            const medicaoId = r.da;
            const origem = [r.envio_tipo ? ORIGEM_DA_RESPOSTA[r.envio_tipo] : undefined, doReajuste(r) && "reajuste"].filter(Boolean).join(" · ");
            return (
              <li key={r.id}>
                <article className="k-cartao k-mensagem">
                  <div className="k-mensagem__cabeca">
                    <span className="k-mensagem__remetente">{r.remetente_nome || r.remetente}
                      {origem && <span className="k-mensagem__endereco">{origem}</span>}
                      {(r.da_empresa || r.ausencia) && <Selo pequeno>{r.ausencia ? "Resposta automática" : "Da empresa"}</Selo>}</span>
                    <time className="k-mensagem__data" dateTime={r.recebida_em}>{diaMes(r.recebida_em)} {fmtHora(r.recebida_em)}</time>
                  </div>
                  <div data-resposta={r.id}><CorpoResposta texto={r.trecho} /></div>
                  {r.anexos.length > 0 && (
                    <ul className="k-mensagem__anexos">
                      {r.anexos.filter(a => !(r.planilhas ?? []).some(p => p.nome === a)).map(a => <li key={a}><Arquivo tipo="pdf" nome={a} /></li>)}
                      {(r.planilhas ?? []).map(p => (
                        <li key={`planilha-${p.id}`}>
                          <PlanilhaRecebida medicaoId={medicaoId} planilha={p} podeUsar={podeUsar && podeEditar} aoUsar={x => setUsando({ planilha: x, da: r.da })} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {r.siga_processo_id ? (
                    <div className="k-mensagem__pe medicao-selos-quebram">
                      <Selo tom="info">Protocolo do SIGA</Selo>
                      {protocolo && <span className="k-texto k-texto--pequeno">
                        {[`Processo ${protocolo.numero ?? protocolo.codigo ?? ""}`.trim(), protocolo.setor].filter(Boolean).join(" · ")}</span>}
                      {protocolo?.link && (
                        <a className="k-link k-link--icone" href={protocolo.link} target="_blank" rel="noreferrer"><IconeKit nome="externo" />Abrir no SIGA</a>
                      )}
                    </div>
                  ) : null}
                  {r.aviso_automatico && <AvisoDoServidorDeEmail aviso={r.aviso_automatico} />}
                  {(!r.aviso_automatico || r.classificacao) && (
                    <Classificar r={r} medicaoId={medicaoId} aoMudar={aoClassificada} aoOutros={aoClassificada ? () => setOutros(r) : undefined} />)}
                  <PedidoDaResposta r={r} medicaoId={medicaoId} aoMudar={aoClassificada} />
                  {r.classificacao === "outros" && (r.classificacao_texto || (r.arquivos ?? []).length > 0) && (
                    <div className="k-pilha k-pilha--2">
                      {r.classificacao_texto && <p className="k-texto">{r.classificacao_texto}</p>}
                      {(r.arquivos ?? []).length > 0 && (
                        <ul className="k-mensagem__anexos">
                          {(r.arquivos ?? []).map(a => (
                            <li key={`arquivo-${a.id}`}>
                              <Arquivo tipo={a.nome.toLowerCase().endsWith(".xlsx") ? "xls" : "pdf"} nome={a.nome} detalhe={fmtTamanho(a.tamanho)}
                                acoes={<Baixar href={`/api/medicoes/${medicaoId}/respostas-orgao/arquivos/${a.id}`} nome={a.nome}>Baixar</Baixar>} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </article>
              </li>
            );
          })}
        </ol>}
      </Bloco>
      {outros && aoClassificada && <JanelaOutros medicaoId={outros.da} resposta={outros} aoFechar={() => setOutros(null)}
        aoSalvo={aberto => { if (aberto) setOutros(null); void aoClassificada(); }} />}
      {usando && <JanelaUsarVersao medicaoId={usando.da} planilha={usando.planilha} aoFechar={() => setUsando(null)}
        aoUsada={aberto => { if (aberto) setUsando(null); void classificada(); }} />}
    </div>
  );
}

/** "Solicitação de revisão" (a versão seguinte): a versao nova da planilha/carta, com motivo, periodo, valor solicitado,
 *  oficio assinado e planilha. A mesma chamada de antes (POST /api/medicoes/{id}/planilhas); gravada, a medicao volta a'
 *  Planilha e carta para o envio da revisao (a pagina rele). A recusa fica dentro da caixa, sem perder o digitado.
 *  `cartaMontada` (#954, parte D): a obra tem o texto da carta cadastrado; a carta da revisao e' montada na Planilha e
 *  carta, e a caixa nao pede a assinada. */
function CaixaRevisao({ medicaoId, contratoId, numero, tipo, principal, vigente, cartaMontada, aoVoltar, aoRegistrada, aoRecusar }: {
  medicaoId: number; contratoId: number; numero: number; tipo: string; principal?: number | null; vigente: Versao; cartaMontada: boolean; aoVoltar: () => void;
  aoRegistrada: (aberto: boolean) => void; aoRecusar?: (e: unknown) => void;
}) {
  const p = useId();
  // a mais nova que a pessoa sabe que existe: a que entrou com a caixa aberta so' conta depois de ela ler o aviso
  const [vista, setVista] = useState(vigente.versao);
  const { agir, erro, ocupado } = useAgirLocal(undefined, e => {
    const nova = versaoMaisNova(e);
    if (nova) setVista(nova); else aoRecusar?.(e);       // a pagina relida sairia da Analise, com o que se digitou
  });
  const envio = useEnvioDeArquivo({ antes: "Registrando…" });
  const [motivo, setMotivo] = useState("");
  const [inicio, setInicio] = useState(vigente.periodo_inicio);
  const [fimDoPeriodo, setFimDoPeriodo] = useState(vigente.periodo_fim);
  const [oficio, setOficio] = useState<File | null>(null);
  const [planilha, setPlanilha] = useState<File | null>(null);
  const { valor, setValor, mudou, lendo, nota } = useValorDaRevisao({ contratoId, medicaoId, numero, tipo, principal, vigente: vigente.valor_pedido_centavos, planilha });
  useRascunho(!!(motivo.trim() || oficio || planilha || mudou || inicio !== vigente.periodo_inicio || fimDoPeriodo !== vigente.periodo_fim));
  const [tentou, setTentou] = useState(false);
  const erros = {
    motivo: !motivo.trim() ? "Informe o motivo da revisão." : undefined,
    valor: !valor ? (lendo ? LENDO_AINDA : "Informe o valor solicitado.") : undefined,
    oficio: !oficio && !cartaMontada ? "Anexe a carta de ofício assinada." : undefined,
    planilha: !planilha ? "Anexe a planilha." : undefined,
  };
  const mostra = (k: keyof typeof erros) => (tentou ? erros[k] : undefined);
  async function registrar() {
    setTentou(true);
    if (erros.motivo) { document.getElementById(`${p}-motivo`)?.focus(); return; }
    if (erros.valor) { document.getElementById(`${p}-valor`)?.focus(); return; }
    if (coladoRecusado(`${p}-valor`) || erros.oficio || !planilha) return;
    await agir(fim => registrarRevisao(envio, medicaoId, vista, { motivo, inicio, fim: fimDoPeriodo, valor, oficio: cartaMontada ? null : oficio, planilha }, fim),
      r => `${rotuloVersao((r as { versao: number }).versao)} registrada.`, { depois: aoRegistrada });
  }
  const anexo = (rotulo: string, k: "oficio" | "planilha", arquivo: File | null, set: (f: File | null) => void, texto: string, aceitar: string) => (
    <CampoRotulo rotulo={rotulo} obrigatorio erro={mostra(k)}>
      {arquivo ? <Arquivo tipo={k === "planilha" && !arquivo.name.toLowerCase().endsWith(".pdf") ? "xls" : "pdf"} nome={arquivo.name}
        detalhe={fmtTamanho(arquivo.size)} acoes={<Tirar rotulo={`Remover ${arquivo.name}`} aoTirar={() => set(null)} desligado={ocupado} />} />
        : <Soltar texto={texto} linha aceitar={aceitar} erro={!!mostra(k)} desligado={ocupado} aoEscolher={a => set(a[0] ?? null)} />}
    </CampoRotulo>
  );
  return (
    <CaixaForm titulo="Solicitação de revisão" id="form-revisao" aoEnviar={() => void registrar()}
      sub={`Salva a revisão, a medição volta à Planilha e carta para o registro do envio da ${rotuloVersao(vista + 1).toLowerCase()}`}
      pe={<>
        <Botao onClick={aoVoltar} disabled={ocupado}>Voltar ao boletim</Botao>
        <Botao tom="cheio" type="submit" ocupado={ocupado} gerundio={envio.texto}>{vista > vigente.versao ? `Registrar como ${rotuloVersao(vista + 1)}` : "Registrar revisão"}</Botao>
      </>}>
      <Trava fechada={ocupado}>
        <Grade n={2}>
          <Campo rotulo="Motivo" id={`${p}-motivo`} obrigatorio largo tipo="area" erro={mostra("motivo")}>
            <textarea id={`${p}-motivo`} name="motivo" className="k-campo__entrada" rows={2} maxLength={1000} autoFocus
              placeholder="Alterações solicitadas pelo órgão…" value={motivo} onChange={ev => setMotivo(ev.target.value)}
              aria-invalid={mostra("motivo") ? true : undefined} aria-describedby={mostra("motivo") ? `${p}-motivo-erro` : undefined} />
          </Campo>
          <Campo rotulo="Período de" id={`${p}-inicio`}>
            <input id={`${p}-inicio`} name="periodo_inicio" type="date" className="k-campo__entrada" autoComplete="off" required
              value={inicio} onChange={ev => setInicio(ev.target.value)} />
          </Campo>
          <Campo rotulo="até" id={`${p}-fim`}>
            <input id={`${p}-fim`} name="periodo_fim" type="date" className="k-campo__entrada" autoComplete="off" required
              value={fimDoPeriodo} onChange={ev => setFimDoPeriodo(ev.target.value)} />
          </Campo>
          <Campo rotulo="Valor solicitado" id={`${p}-valor`} erro={mostra("valor")} ajuda={nota?.tipo === "ajuda" ? nota.texto : undefined}>
            <CampoValor id={`${p}-valor`} name="valor" className="k-campo__entrada k-num" required value={valor} onChange={setValor} />
          </Campo>
          <div />
          {!cartaMontada && anexo("Carta de Ofício assinada (PDF)", "oficio", oficio, setOficio, "Arraste a carta", ".pdf,application/pdf")}
          {anexo("Planilha (xlsx)", "planilha", planilha, setPlanilha, "Arraste a planilha", ".xlsx,.pdf,application/pdf")}
        </Grade>
      </Trava>
      {nota?.tipo === "aviso" && <div role="status"><Aviso tom="alerta" linha>{nota.texto}</Aviso></div>}
      <BarraDoEnvio envio={envio} />
      {erro && <Recusa>{erro}</Recusa>}
    </CaixaForm>
  );
}

const sigaInteiro = () => api<PainelSiga>("/api/siga");

/** Passo 2 nas obras com planilha/carta (a MT-PAR usa `PassoBoletim`, Boletim.tsx).
 *  - `feito`: o passo ja' foi feito e esta' aberto depois ("Feito em", o boletim em leitura); sem a prop, vale o estado
 *    da medicao (depois de `planilha_enviada`).
 *  - `atual`/`aoIrAtual`: "Ir ao passo atual (…)" no Feito em.
 *  - `focarBoletim`: o endereco veio com #boletim (a frente do SIGA): rola ate' a caixa e foca o primeiro campo;
 *    `aoFocar` consome a ancora (uma vez: voltar a' aba nao reabre nem rouba o foco).
 *  - `comSiga` (padrao true): quem abre ve o SIGA (o bloco "Localização do processo"). `lerSiga` o le: na abertura, a mesma
 *    leitura da pagina (leituraJunta.ts).
 *  - `aoMudar`: depois de gravar (boletim, aceite, processo): a pagina le de novo; a confirmacao ja' saiu na mensagem
 *    flutuante. `aoRevisar`: a revisao foi gravada; a pagina descarta a conferencia antiga (gate Sol, PR #553). */
export default function PassoAnalise({ m, par = [m], planilha, podeEditar, feito, naoFeito = false, atual, aoIrAtual, focarBoletim, aoFocar, comSiga = true,
  lerSiga = sigaInteiro, conferindoRevisao, aoMudar, aoRevisar, aoRecusar }: {
  m: Medicao;
  /** as duas metades do par, quando ha': as respostas do reajuste que saiu em e-mail proprio aparecem junto */
  par?: Medicao[];
  planilha: DetalhePlanilha | null; podeEditar: boolean;
  conferindoRevisao?: boolean;
  feito?: boolean;
  /** #955 (P32): a medicao do espelho direto passou da Analise sem boletim (`passos_nao_feitos` do servidor) */
  naoFeito?: boolean; atual?: string | null; aoIrAtual?: () => void; focarBoletim?: boolean; aoFocar?: () => void; comSiga?: boolean;
  lerSiga?: () => Promise<PainelSiga>; aoMudar: AoMudar; aoRevisar?: () => void;
  /** a recusa do servidor (ja' mostrada perto do botao): a pagina se rele, porque outra pessoa pode ter agido antes */
  aoRecusar?: (e: unknown) => void;
}) {
  const [siga, setSiga] = useState<PainelSiga | null>(null);
  const [sigaFalhou, setSigaFalhou] = useState(false);
  const [lendoSiga, setLendoSiga] = useState(false);
  const numero = planilha?.planilha_siga?.numero ?? m.planilha_siga?.numero ?? null;
  const [relido, setRelido] = useState(0);     // #668: o processo salvo cria o acompanhamento; a tela SIGA e' relida
  useEffect(() => {
    if (!comSiga) return;
    let vivo = true;
    lerSiga()
      .then(p => { if (vivo) { setSiga(p); setSigaFalhou(false); } })
      .catch(() => { if (vivo) setSigaFalhou(true); })
      .finally(() => { if (vivo) setLendoSiga(false); });
    return () => { vivo = false; };
  }, [m.id, numero, relido, comSiga, lerSiga]);
  // #667: a resposta nova pode ter trazido o protocolo do SIGA (o processo nasce na leitura): a tela SIGA e' relida
  useEffect(() => {
    const reler = () => setRelido(n => n + 1);
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
    return () => window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
  }, []);
  const [caixa, setCaixa] = useState<"boletim" | "revisao">("boletim");
  // "Registrar boletim novo" no passo feito. #boletim com o boletim ja' recebido abre ja' com ele (o foco vai junto)
  const [novo, setNovo] = useState(() => !!focarBoletim && (feito ?? !["prevista", "planilha_gerada", "planilha_enviada"].includes(m.estado))
    && podeEditar && !EXCECOES.includes(m.estado));
  const [ancoras, setAncoras] = useState(false);
  const [aceitando, setAceitando] = useState(false);
  const boletim = useAgirLocal(undefined, aoRecusar);
  const aceite = useAgirLocal(aoMudar, aoRecusar);

  const esperando = m.estado === "planilha_enviada";
  const ehFeito = feito ?? !["prevista", "planilha_gerada", "planilha_enviada"].includes(m.estado);
  const edita = podeEditar && !EXCECOES.includes(m.estado);
  const vigente = planilha?.planilhas.at(-1) ?? null;
  const ultimoEnvio = planilha?.envio_planilha?.envios?.at(-1) ?? null;
  // o envio mais recente (a revisao enviada recomeca a conta, gate Sol PR #553); sem ele, o 1o envio
  const enviadaEm = m.planilha_ultimo_envio_em ?? m.planilha_enviada_em ?? planilha?.planilha_enviada_em ?? null;
  const fatos: Par[] = [
    ["Enviada em", enviadaEm ? `${dia(enviadaEm)}${ultimoEnvio?.origem === "sistema" ? " · pelo sistema" : ""}` : <Traco />],
    ["Ofício", ultimoEnvio?.numero_oficio || <Traco />],
    ["Versão", vigente ? rotuloVersao(vigente.versao) : <Traco />],
  ];
  const processo = comSiga ? (
    <BlocoProcesso medicaoId={m.id} siga={siga} falhou={sigaFalhou} tentando={lendoSiga} numero={numero}
      podeLigar={edita && !ehFeito && !!enviadaEm} aoTentar={() => { setLendoSiga(true); setRelido(n => n + 1); }}
      aoSalvar={() => { setRelido(n => n + 1); aoMudar(); }} />
  ) : null;
  const janelaAceite = aceitando && (
    <JanelaAceiteDiferenca m={m} salvando={aceite.ocupado} agir={aceite.agir} erro={aceite.erro} aoFechar={() => setAceitando(false)} />
  );
  // o bloco do processo fica acima do formulario do boletim: os dois aparecem juntos
  const comFormulario = podeEditar && !ehFeito;
  // Só o SIGA tem tempo máximo de espera. A revisão decide se o formulário pode aparecer.
  const junto = useApareceJunto(!comFormulario || !comSiga || !!siga || sigaFalhou) && !conferindoRevisao;
  // #boletim: a caixa (filha) ja' focou no efeito dela, que roda antes deste; a ancora e' consumida (uma vez)
  useEffect(() => { if (focarBoletim && junto) aoFocar?.(); }, [focarBoletim, junto, aoFocar]);

  if (ehFeito) {
    const b = boletimVigente(m);
    // #955 (P32): a medicao do espelho direto passou da Analise sem boletim: "não feito pelo sistema", aberta para o
    // boletim depois
    return (
      <>
        {naoFeito ? <NaoFeito atual={atual} aoIrAtual={aoIrAtual} /> : <FeitoEm data={dia(b?.atestado_em ?? m.atestado_em)} atual={atual} aoIrAtual={aoIrAtual} />}
        <Bloco titulo="Boletim">
          <LinhaBoletim m={m} />
          <LinhaDiferenca m={m} aoAceitar={edita && precisaAceite(m) ? () => setAceitando(true) : undefined} />
          {edita && !novo && !descontaNaNota(m) && <div><BotaoLink onClick={() => setNovo(true)}>{naoFeito ? "Registrar boletim" : "Registrar boletim novo"}</BotaoLink></div>}
        </Bloco>
        {edita && novo && (
          <CaixaBoletim m={m} agir={boletim.agir} salvando={boletim.ocupado} erro={boletim.erro} titulo="Boletim novo" id="form-boletim"
            focar aoCancelar={() => setNovo(false)} aoConcluir={aberto => { if (aberto) setNovo(false); aoMudar(); }} />
        )}
        {processo}
        {/* #957: as respostas da nota chegam depois da Analise */}
        <RespostasPorEmail medicoes={par} siga={siga} podeEditar={edita} aoMudar={aoMudar} />
        {janelaAceite}
      </>
    );
  }

  if (!podeEditar) {
    return (
      <>
        {esperando && <EsperaLeitura texto="Responsável: órgão" />}
        <Pares itens={fatos} />
        {processo}
        <RespostasPorEmail medicoes={par} siga={siga} podeEditar={false} aoMudar={aoMudar} />
      </>
    );
  }

  if (!junto) return <><Pares itens={fatos} /><div className="medicao-espera"><Carregando rotulo="Carregando a análise do órgão…" /></div></>;
  return (
    <>
      <Pares itens={fatos} />
      {processo}
      {caixa === "revisao" && vigente ? (
        <CaixaRevisao medicaoId={m.id} contratoId={planilha!.contrato_id} numero={m.numero} tipo={m.tipo} principal={planilha!.pedido_da_principal_centavos} vigente={vigente} cartaMontada={!!planilha?.envio_planilha.carta_montada}
          aoVoltar={() => setCaixa("boletim")} aoRecusar={aoRecusar}
          aoRegistrada={aberto => { if (aberto) setCaixa("boletim"); aoRevisar?.(); aoMudar(); }} />
      ) : edita ? (
        <CaixaBoletim m={m} agir={boletim.agir} salvando={boletim.ocupado} erro={boletim.erro} id="form-boletim" focar={focarBoletim}
          sub="Registre assim que o órgão aprovar; a medição passa a Espelhos (responsável: Lotufo)"
          // a revisao parte da versao vigente: so' se oferece depois de a planilha/carta ser lida
          aoRevisao={esperando && planilha && vigente ? () => setCaixa("revisao") : undefined}
          aoConcluir={() => aoMudar()} />
      ) : null}
      <RespostasPorEmail medicoes={par} siga={siga} podeEditar podeUsar aoMudar={aoMudar} />
      <Rodape lado={<Nota>Para o fiscal assinar no DocuSign, a Lotufo prepara o PDF com as âncoras.</Nota>}>
        <BotaoLink onClick={() => setAncoras(true)}>Preparar PDF para assinatura</BotaoLink>
      </Rodape>
      {ancoras && <JanelaAncoras aoFechar={() => setAncoras(false)} />}
      {janelaAceite}
    </>
  );
}

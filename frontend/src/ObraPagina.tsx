import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, ApiErro, mensagemDeErro } from "./api";
import { useAoDesfazerDeFora } from "./desfazerRegistro";
import { baseDosValores, brl, contar } from "./formato";
import { TentarJuntos, useBloco, useTentativa } from "./leituraDaObra";
import { useApareceJunto } from "./leituraJunta";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import ObraContrato from "./ObraContrato";
import ObraLado from "./ObraLado";
import ObraMedicoes from "./ObraMedicoes";
import ObraPrazos from "./ObraPrazos";
import type { Medicao } from "./Medicoes";
import type { Cabecalho, EmAbertoDaObra, Ficha, LinhaAndamentoObra, TentarBloco } from "./obraDados";
import { Abas, CabecaPagina, Carregando, Esqueleto, Falha, Selo, type TomSelo, type TrechoCaminho } from "./pecasKit";
import { pode } from "./permissoes";
import type { AbaObra, Busca, Ir } from "./rota";
import { fmtDataPura, hojeLocal } from "./tempo";
import type { AndamentoDoServidor } from "./valores";
import "./ta-obra.css";

// A pagina da obra no kit (prototipo aprovado prototipos/obra/final-kit, 03/12/2026; docs/adr/0027): o caminho
// "Obras › contratante", o titulo, o cartao do alto (os numeros e a faixa do prazo) e, embaixo, as tres abas (Medicoes,
// Prazos e reajuste, Contrato) nas 8 colunas da esquerda e a lateral (Medicoes em andamento, Avisos, Documentos para
// protocolar, Processos no SIGA) nas 4 da direita. No celular a lateral vem antes das abas: o que a obra pede agora
// fica em cima. A aba vem do endereco: "/obras/7" e' Medicoes, "/obras/7/prazos" e "/obras/7/contrato".

type AbaDaPagina = "medicoes" | "prazos" | "contrato";
const NOME_DA_ABA: Record<AbaDaPagina, string> = { medicoes: "Medições", prazos: "Prazos e reajuste", contrato: "Contrato" };

const data = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const diasTexto = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia" : "dias"}`;

/** "vencida há 63 dias", "vence hoje", "vence em 26 dias". */
export function textoDoPrazo(dias: number): string {
  return dias < 0 ? `vencida há ${diasTexto(-dias)}` : dias === 0 ? "vence hoje" : `vence em ${diasTexto(dias)}`;
}
export const TOM_DO_NIVEL: Record<string, TomSelo> = { critico: "ruim", atencao: "alerta" };

/** O estado da obra que nao esta' em execucao normal, ao lado do titulo: paralisada, em encerramento, encerrada. */
export function situacaoDaObra(c: Cabecalho): { tom: TomSelo; texto: string } | null {
  const desde = (d: string | null | undefined) => (d ? ` desde ${data(d)}` : "");
  if (c.status === "suspenso" || c.paralisada_desde) return { tom: "alerta", texto: `Paralisada${desde(c.paralisada_desde ?? c.status_desde)}` };
  if (c.status === "em_encerramento") return { tom: "alerta", texto: `Em encerramento${desde(c.status_desde)}` };
  if (c.status === "encerrado") return { tom: "neutro", texto: c.status_desde ? `Encerrada em ${data(c.status_desde)}` : "Encerrada" };
  if (c.status === "rescindido") return { tom: "neutro", texto: c.status_desde ? `Rescindida em ${data(c.status_desde)}` : "Rescindida" };
  return null;
}

const PALAVRA_ANDAMENTO = { adiantada: ["bom", "Adiantada"], atencao: ["alerta", "Próxima do ritmo"], devagar: ["ruim", "Abaixo do ritmo"] } as const;
const ESCALA_ANDAMENTO = 1.5;   // a barra vai ate' 150% do necessario; a marca do necessario fica em 2/3

/** O andamento (ritmo sobre o necessario) na barra do kit com a marca do necessario; fora da regua, o motivo. */
export function PecaAndamento({ leitura, comRotulo = true }: { leitura: AndamentoDoServidor | null | undefined; comRotulo?: boolean }) {
  if (!leitura) return null;
  if (leitura.situacao === null || leitura.pct === null) {
    if (leitura.motivo === "sem_medicao" && leitura.sem_medicao_desde) {
      const c = leitura.sem_medicao_desde;
      return <span className="k-texto">Sem medição desde {c.slice(5, 7)}/{c.slice(0, 4)}</span>;
    }
    return null;
  }
  const [tom, palavra] = PALAVRA_ANDAMENTO[leitura.situacao];
  const largura = Math.min(100, leitura.pct / ESCALA_ANDAMENTO);
  return (
    <span className="k-pilha k-pilha--linha k-pilha--2 ob-andamento">
      {comRotulo && <span className="k-texto k-texto-fraco">Andamento</span>}
      <span className={`k-progresso k-progresso--${tom}`}>
        <span className="k-progresso__trilho" aria-hidden="true">
          <span className="k-progresso__barra" style={{ "--k-progresso": `${largura}%` } as CSSProperties} />
          <span className="k-progresso__alvo" style={{ "--k-alvo": `${(100 / ESCALA_ANDAMENTO).toFixed(2)}%` } as CSSProperties} />
        </span>
        <span className="k-progresso__rotulo"><b>{palavra}</b> · {leitura.pct.toLocaleString("pt-BR")}% do necessário</span>
      </span>
    </span>
  );
}

function ItemFaixa({ children }: { children: ReactNode }) {
  return <span className="k-pilha k-pilha--linha k-pilha--2 k-texto k-texto-fraco">{children}</span>;
}

/** A faixa de uma linha do prazo, no pe' do cartao do alto: a execucao (com o selo so' quando pede acao), o pedido de
 *  prorrogacao, a vigencia quando ela pede acao, e o andamento; o link leva ao cartao Prazo. */
function Faixa({ c, ficha, contratoId, ir }: { c: Cabecalho; ficha: Ficha | null | undefined; contratoId: number; ir: Ir }) {
  const parada = c.status === "suspenso" || !!c.paralisada_desde;
  const fora = c.status === "encerrado" || c.status === "rescindido";
  if (fora) return null;
  const leitura = ficha?.ritmo.leitura ?? null;
  const tomExec = TOM_DO_NIVEL[c.nivel_execucao ?? ""];
  const pedida = !!leitura?.prorrogacao_pedida;
  return (
    <div className="k-cartao__pe">
      <div className="k-pilha k-pilha--linha k-pilha--4">
        <ItemFaixa>
          Execução até <strong className="k-texto--forte k-num">{c.execucao_sem_prazo ? "—" : data(c.execucao_fim)}</strong>
          {parada ? <Selo tom="neutro" pequeno>prazo suspenso</Selo>
            : c.dias_execucao !== null && tomExec ? <Selo tom={tomExec} pequeno>{textoDoPrazo(c.dias_execucao)}</Selo>
              : c.dias_execucao !== null && c.dias_execucao > 0 ? <span>· em {diasTexto(c.dias_execucao)}</span> : null}
        </ItemFaixa>
        {pedida && <ItemFaixa><Selo tom="alerta" pequeno>prorrogação solicitada</Selo></ItemFaixa>}
        {c.vigencia_fim && TOM_DO_NIVEL[c.nivel_vigencia ?? ""] && c.dias_vigencia !== null && (
          <ItemFaixa>
            Vigência até <strong className="k-texto--forte k-num">{data(c.vigencia_fim)}</strong>
            <Selo tom={TOM_DO_NIVEL[c.nivel_vigencia ?? ""]} pequeno>{textoDoPrazo(c.dias_vigencia)}</Selo>
          </ItemFaixa>
        )}
        {!parada && !pedida && tomExec === undefined && <PecaAndamento leitura={leitura} />}
      </div>
      <Link className="k-link" para={{ tela: "obra", id: contratoId, aba: "prazos" }} secao="prazo" ir={ir}>Prazos e reajuste ›</Link>
    </div>
  );
}

/** O cartao do alto: a identificacao, a fileira de numeros (na cota da Lotufo, em consorcio) e a faixa do prazo. So' aparece
 *  com a ficha lida (nula: a leitura falhou); o Em aberto chega depois (`undefined`: a caminho) e a celula guarda o lugar. */
function Resumo({ c, ficha, emAberto: ea, falhaEmAberto, relendoEmAberto, tentar, contratoId, ir }: {
  c: Cabecalho; ficha: Ficha | null; emAberto: EmAbertoDaObra | null | undefined; falhaEmAberto: string; relendoEmAberto: boolean; tentar: TentarBloco; contratoId: number; ir: Ir;
}) {
  const t = ficha?.topo;
  const cota = baseDosValores(c.percentual_lotufo_bp);
  const ident = [c.contratante ?? c.orgao, c.orgao !== c.contratante ? c.orgao : null, `Contrato ${c.instrumento}`].filter(Boolean).join(" · ");
  const pct = t && t.vigente_centavos > 0 ? Math.floor((t.medido_centavos / t.vigente_centavos) * 100) : null;
  const celulas: ReactNode[] = [];
  const valor = (centavos: number | undefined, tom?: string) =>
    <span className={`k-numero__valor k-moeda${tom ? ` k-numero__valor--${tom}` : ""}`}>{t ? brl(centavos ?? 0) : "—"}</span>;
  celulas.push(
    <div className="k-numero" key="vigente">
      <span className="k-numero__rotulo">Valor vigente</span>{valor(t?.vigente_centavos)}
      {t && ficha && !ficha.contrato.original_igual && (
        <span className="k-numero__apoio">original {brl(ficha.contrato.original_centavos)} · aditivos + {brl(t.vigente_centavos - ficha.contrato.original_centavos)}</span>
      )}
    </div>,
    <div className="k-numero" key="medido">
      <span className="k-numero__rotulo">Medido</span>{valor(t?.medido_centavos)}
      {pct !== null && (
        <div className="k-progresso" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, pct))} aria-label={`${pct}% executado`}>
          <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${Math.max(0, Math.min(100, pct))}%` } as CSSProperties} /></span>
          <span className="k-progresso__rotulo">{pct}% executado</span>
        </div>
      )}
    </div>,
    <div className="k-numero" key="saldo">
      <span className="k-numero__rotulo">Saldo a executar</span>{valor(t?.saldo_centavos, t && t.saldo_centavos < 0 ? "ruim" : undefined)}
      {t && t.saldo_centavos < 0 && <span className="k-numero__apoio"><Selo tom="ruim" pequeno>medido acima do vigente</Selo></span>}
    </div>,
  );
  if (t && t.reajuste_centavos !== 0) {
    celulas.push(<div className="k-numero" key="reajuste"><span className="k-numero__rotulo">Reajuste contratado</span>{valor(t.reajuste_centavos)}</div>);
  }
  // Em aberto e' a porta para o Financeiro desta obra, com o mesmo numero de la' (docs/adr/0023). Enquanto ele nao chega, as
  // mesmas linhas viram a barra cinza (kit.css, data-estado="carregando"), para a fileira ja' nascer na altura final
  if (ea !== null) {
    celulas.push(
      <Link className="k-numero k-numero--porta" key="aberto" para={{ tela: "financeiro" }} busca={{ obra: String(contratoId) }} ir={ir}
        aria-busy={!ea || undefined} data-estado={ea ? undefined : "carregando"}>
        <span className="k-numero__rotulo">Em aberto</span>
        <span className="k-numero__valor k-moeda">{ea ? brl(ea.valor_centavos) : "\u00a0"}</span>
        <span className="k-numero__apoio">
          {!ea ? "\u00a0" : ea.linhas ? contar(ea.linhas, "cobrança", "cobranças") : "nada em aberto"}
          {ea && ea.a_parte_centavos > 0 && ` · mais ${brl(ea.a_parte_centavos)} à parte`}
        </span>
        <span className="k-numero__apoio"><span className="k-link">Abrir no Financeiro ›</span></span>
      </Link>,
    );
  } else {
    celulas.push(<div className="k-numero k-numero--sem-dado" key="aberto"><span className="k-numero__rotulo">Em aberto</span>
      {falhaEmAberto ? <Falha variante="compacta" aoTentar={tentar.agora} tentando={relendoEmAberto}>Não foi possível ler. {falhaEmAberto}</Falha>
        : <span className="k-numero__valor"><span className="k-vazio-valor">—</span></span>}</div>);
  }
  return (
    <section className={`k-cartao k-cartao--sem-recuo k-numeros k-numeros--${celulas.length}`} aria-label="Resumo do contrato">
      <div className="k-cartao__cabeca">
        <p className="k-apoio">{ident}{cota && <> · <strong className="k-texto--forte">Consórcio, participação da Lotufo {cota.replace("cota ", "")}</strong></>}</p>
      </div>
      {ficha === null && <div className="k-cartao__corpo"><Falha variante="compacta" aoTentar={tentar.agora} tentando={tentar.emCurso}>Não foi possível ler os números da obra.</Falha></div>}
      <div className="k-numeros__grade">{celulas}</div>
      <Faixa c={c} ficha={ficha} contratoId={contratoId} ir={ir} />
    </section>
  );
}

type Erro = { status: number; texto: string };

type PropsDaObra = { contratoId: number; usuario: Usuario; aba: AbaObra; busca: Busca; secao?: string; ir: Ir };

export default function ObraPagina(props: PropsDaObra) {
  return <TentarJuntos><Obra {...props} /></TentarJuntos>;
}

function Obra({ contratoId, usuario, aba, busca, secao, ir }: PropsDaObra) {
  const [c, setC] = useState<Cabecalho | null>(null);
  const [erro, setErro] = useState<Erro | null>(null);
  // o que um ato na pagina muda (medicao nova, resposta do orgao, documento anexado) relê os cartoes que dependem dele
  const [versao, setVersao] = useState(0);
  const [tentativa, setTentativa] = useState(0);
  const semCabecalho = useRef(false), semEmAberto = useRef(false);
  const { vez, tentar } = useTentativa();
  useEffect(() => {
    if (semCabecalho.current) setTentativa(n => n + 1);
    if (semEmAberto.current) {
      semEmAberto.current = false;
      if (c) setRelendoEmAberto(true); else { setEmAberto(undefined); setFalhaEmAberto(""); }      // como em `useBloco`
      setVezEmAberto(n => n + 1);
    }
  }, [vez]);
  const mudou = useCallback(() => setVersao(v => v + 1), []);
  useAoDesfazerDeFora(mudou);
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  const atual: AbaDaPagina = aba === "prazos" || aba === "reajuste" ? "prazos" : aba === "contrato" ? "contrato" : "medicoes";

  useEffect(() => {
    let vivo = true;
    setErro(null);
    api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`)
      .then(d => { if (vivo) { semCabecalho.current = false; setC(d); } })
      .catch(e => { if (vivo) { semCabecalho.current = true; setErro({ status: e instanceof ApiErro ? e.status : 0, texto: mensagemDeErro(e) }); } });
    return () => { vivo = false; };
  }, [contratoId, versao, tentativa]);

  const { dados: ficha, tentar: tentarFicha } = useBloco<Ficha>(`/api/contratos/${contratoId}/ficha`, versao, !c);

  // a lista de medicoes serve a aba Medicoes e a lateral (selo "aprovado abaixo do solicitado", competencia nao iniciada)
  const { dados: medicoes, tentar: tentarMedicoes } = useBloco<Medicao[]>(`/api/contratos/${contratoId}/medicoes`, versao, !c);

  // com quem esta' cada medicao aberta, ha' quantos dias e o ato da vez: a lateral e a tabela da aba Medicoes
  const { dados: andamento, tentar: tentarAndamento } = useBloco<LinhaAndamentoObra[]>(`/api/medicoes/andamento?contrato_id=${contratoId}`, versao, !c);

  // na aba Medicoes, a lateral e a tabela (e os nove pedidos delas) so' entram com a lista de medicoes lida: antes disso eles
  // disputavam o servidor com ela, e a tabela aparecia mais tarde. Com a rede ruim a espera tem fim, senao tudo chegaria depois
  const comLista = useApareceJunto(medicoes !== undefined);

  // o Em aberto percorre as medicoes todas: em leitura propria, o nome da obra nao espera por ele; e por
  // ultimo, para a lista de medicoes nao esperar uma ligacao que ele ocupe
  // (nulo: o total nao foi liberado, ou a leitura falhou, com o motivo em `falhaEmAberto`)
  const [emAberto, setEmAberto] = useState<EmAbertoDaObra | null | undefined>(undefined);
  const [falhaEmAberto, setFalhaEmAberto] = useState("");
  const [vezEmAberto, setVezEmAberto] = useState(0);
  const [relendoEmAberto, setRelendoEmAberto] = useState(false);
  useEffect(() => {
    let vivo = true;
    api<EmAbertoDaObra | null>(`/api/contratos/${contratoId}/em-aberto`)
      .then(d => { if (vivo) { semEmAberto.current = false; setEmAberto(d); setFalhaEmAberto(""); } })
      .catch(e => { if (vivo) { semEmAberto.current = true; setEmAberto(null); setFalhaEmAberto(mensagemDeErro(e)); } })
      .finally(() => { if (vivo) setRelendoEmAberto(false); });
    return () => { vivo = false; };
  }, [contratoId, versao, vezEmAberto]);

  useEffect(() => {
    document.title = `${c ? c.obra : "Obra"} · ${NOME_DA_ABA[atual]} · grupolotufo`;
  }, [c, atual]);

  const caminho: TrechoCaminho[] = [{ rotulo: "Obras", para: { tela: "obras" } }];
  if (c) {
    const nome = c.contratante ?? c.orgao;
    caminho.push(c.contratante_chave ? { rotulo: nome, para: { tela: "obras" }, busca: { contratante: c.contratante_chave } } : { rotulo: nome });
  }

  if (erro && !c) {
    if (erro.status === 404) {
      return (
        <div className="k-cartao"><div className="k-nao-encontrado" role="alert">
          <h2 className="k-nao-encontrado__titulo">Obra não encontrada</h2>
          <p className="k-nao-encontrado__texto">O endereço pode estar incorreto ou a obra foi removida do cadastro.</p>
          <div className="k-nao-encontrado__acoes"><Link className="k-botao k-botao--cheio" para={{ tela: "obras" }} ir={ir}>Voltar para Obras</Link></div>
        </div></div>
      );
    }
    if (erro.status === 403) {
      return (
        <div className="k-cartao"><div className="k-sem-permissao" role="alert">
          <h2 className="k-sem-permissao__titulo">Você não tem acesso a esta obra</h2>
          <p className="k-sem-permissao__texto">Para acessá-la, solicite acesso à Administração.</p>
          <div className="k-sem-permissao__acoes"><Link className="k-botao k-botao--contorno" para={{ tela: "obras" }} ir={ir}>Voltar para Obras</Link></div>
        </div></div>
      );
    }
    return (
      <>
        <CabecaPagina caminho={caminho} ir={ir} titulo="Obra" />
        <div className="k-cartao">
          <Falha variante="corpo" titulo="Não foi possível abrir a obra" aoTentar={tentar}>{erro.texto}</Falha>
        </div>
      </>
    );
  }
  // o cartao inteiro espera os 300 ms do kit: o nome comprido, que chega antes disso, nao empurra uma caixa vazia
  const espera = <div className="k-cartao k-esqueleto-espera"><Carregando rotulo="Carregando a obra…" linhas={4} /></div>;
  if (!c) {
    return (
      <div className="k-pilha k-pilha--6">
        {/* #1079: enquanto carrega, o titulo e' o esqueleto, e nao a palavra "Obra" */}
        <CabecaPagina caminho={caminho} ir={ir} titulo={<Esqueleto forma="titulo" />} />
        {espera}
      </div>
    );
  }

  const situacao = situacaoDaObra(c);
  const numero = c.obra_numero && c.obra.startsWith(`${c.obra_numero}`) ? c.obra_numero : null;
  const nome = numero ? c.obra.slice(numero.length).replace(/^\s*·\s*/, "") : c.obra;
  const hoje = hojeLocal();
  const cabeca = (
    <CabecaPagina caminho={caminho} ir={ir}
      titulo={<>{numero && <span className="k-cabeca-pagina__complemento">{numero} ·</span>}{numero ? " " : ""}{nome}</>}
      acoes={situacao ? <Selo tom={situacao.tom}>{situacao.texto}</Selo> : undefined} />
  );
  // o nome sai com o cabecalho; o cartao do alto e o que vem embaixo dele, com a ficha, que diz se sao 4 ou 5 numeros:
  // desenhados antes dela, tudo embaixo descia quando ela chegava
  if (ficha === undefined) return <div className="k-pilha k-pilha--6">{cabeca}{espera}</div>;
  return (
    <div className="k-pilha k-pilha--6">
      {cabeca}
      <Resumo c={c} ficha={ficha} emAberto={emAberto} falhaEmAberto={falhaEmAberto} tentar={tentarFicha} relendoEmAberto={relendoEmAberto} contratoId={contratoId} ir={ir} />
      {atual === "medicoes" && !comLista ? espera : <div className="k-grade k-grade--principal ob-grade">
        <ObraLado c={c} contratoId={contratoId} podeEditar={podeEditar} verSiga={pode(usuario, "ver_siga")} ficha={ficha}
          medicoes={medicoes} andamento={andamento} tentarAndamento={tentarAndamento} versao={versao} aoMudar={mudou} secao={secao} hoje={hoje} ir={ir} />
        <div className="k-grade__principal k-pilha k-pilha--6">
          <Abas rotulo="Abas da obra" atual={atual} ir={ir} abas={[
            { chave: "medicoes", rotulo: "Medições", para: { tela: "obra", id: contratoId, aba: "ficha" } },
            { chave: "prazos", rotulo: "Prazos e reajuste", para: { tela: "obra", id: contratoId, aba: "prazos" } },
            { chave: "contrato", rotulo: "Contrato", para: { tela: "obra", id: contratoId, aba: "contrato" } },
          ]} />
          {atual === "medicoes" && <ObraMedicoes c={c} contratoId={contratoId} podeEditar={podeEditar} medicoes={medicoes} tentarMedicoes={tentarMedicoes} andamento={andamento} busca={busca} versao={versao} ir={ir} aIniciar={ficha?.a_iniciar_prevista?.a_mao ? null : ficha?.a_iniciar} />}
          {atual === "prazos" && <ObraPrazos c={c} ficha={ficha} contratoId={contratoId} podeEditar={podeEditar} versao={versao} aoMudar={mudou} secao={secao} hoje={hoje} ir={ir} />}
          {atual === "contrato" && <ObraContrato contratoId={contratoId} secao={secao} ir={ir} />}
        </div>
      </div>}
    </div>
  );
}


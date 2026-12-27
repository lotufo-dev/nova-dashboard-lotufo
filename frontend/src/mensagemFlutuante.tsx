import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { comPontoFinal, mensagemDeErro, RecusaDaTela, semResposta } from "./api";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { EVENTO_JANELA } from "./pecasKit";

// A mensagem flutuante do kit (.k-toast, C41): a confirmacao curta depois de um ato, no canto de baixo. Empilham, a mais
// nova embaixo, ate' MAXIMO_NA_PILHA: a que passa do limite tira a mais antiga das que somem sozinhas (nem o Desfazer pendente nem
// a permanente saem por causa de outra mensagem). Some sozinha em 6 s e para com o mouse ou o foco nela. Com Desfazer, fica 15 s e o
// botao conta o tempo ("Desfazer (12 s)", como nos prototipos aprovados de Medicoes); essa contagem para so' com o foco
// dentro da mensagem (quem esta' no botao nao perde o prazo), nao com o mouse. Nenhuma conta enquanto a aba esta'
// escondida. `permanente` nao some sozinha (so' o X): a falha que a pessoa ainda precisa ler. `tom`: sucesso (o visto
// verde), info ou alerta. Qualquer tela dispara com useMensagem(); o provedor mora na Moldura.
// Com uma Janela aberta, a pilha vai para dentro da janela de cima (fora dela, o veu da <dialog> a deixaria inerte) e
// sobe para a camada de cima do navegador (popover="manual"), para nao ficar atras do veu nem presa na caixa da janela.
// A pilha e' um no' so', movido entre a casca e a janela (as mensagens entram nele por portal): a regiao viva e as
// mensagens sobrevivem ao abrir e fechar de janela, e o "Salvar e fechar" e' anunciado. Nada disso tapa o botao da
// janela: a confirmacao do passo anterior, sem botao, sai quando a janela abre; as outras sobem para cima do rodape dela.

export type TomMensagem = "sucesso" | "info" | "alerta";

export type Mensagem = {
  titulo: string;
  texto?: string;
  /** Desfazer: o botao aparece e a mensagem fica 15 s. Clicar fecha a mensagem e chama isto. */
  desfazer?: () => void;
  /** Um ato na propria mensagem ("Tentar novamente"): clicar fecha a mensagem e chama `aoClicar`. */
  acao?: { rotulo: string; aoClicar: () => void };
  /** A mensagem nova toma o lugar da que tem a mesma chave: o "Baixado" no lugar do "Não foi possível baixar". */
  chave?: string;
  /** As que dizem a mesma coisa de itens diferentes (os arquivos que nao baixaram sem conexao) viram uma so', com o titulo de todas: uma
   *  por item cobriria a tela. O ato dela faz o de cada uma. */
  junta?: { com: string; titulo: (quantas: number) => string };
  icone?: NomeIconeKit;
  /** O tom do icone (.k-toast--info, .k-toast--alerta); sucesso e' o padrao, com o visto verde. */
  tom?: TomMensagem;
  /** Nao some sozinha: fica ate' a pessoa fechar no X. */
  permanente?: boolean;
  /** Com Desfazer: o instante (ms, `Date.now()`) depois do qual o servidor nao desfaz mais. A mensagem sai nele mesmo
   *  com a contagem parada (aba escondida, foco dentro): quem volta depois do prazo nao clica para receber recusa. */
  prazoAbsoluto?: number;
  /** A comemoracao curta (#1012): fagulhas saem do visto uma vez, em 0,6 s, e nada mais muda. So' o fim do ciclo da
   *  medicao (o Recebido) a usa; com menos movimento, nao aparece. */
  comemorar?: boolean;
  /** O fim de uma tarefa longa (#1006: a nota ao faturamento, o protocolo ao orgao): o visto salta e um anel abre em volta
   *  dele, uma vez. O titulo diz o que saiu; o texto, para quem. So' no tom sucesso. */
  marco?: boolean;
};

/** Quantas fagulhas a comemoracao solta (cada uma num angulo, pela variavel --k-festa-i). */
export const FAGULHAS = 8;

/** O prazo absoluto do Desfazer de um registro: 5 s antes dos 60 s do servidor (`desfazer.JANELA`), para o clique no
 *  limite nao chegar depois dele. */
export const prazoDoDesfazer = () => Date.now() + 55_000;

/** O Desfazer de uma mensagem que pode chegar tarde (a conexao caiu depois do clique): passado o `prazo`, contado do clique, o servidor
 *  nao desfaz mais, e ela diz so' o que foi feito. */
export const desfazerAte = (prazo: number, desfazer: () => void): Pick<Mensagem, "desfazer" | "prazoAbsoluto"> =>
  (Date.now() < prazo ? { desfazer, prazoAbsoluto: prazo } : {});

export const SEGUNDOS_MENSAGEM = 6;
export const SEGUNDOS_DESFAZER = 15;
export const MAXIMO_NA_PILHA = 3;

const ICONE_DO_TOM: Record<TomMensagem, NomeIconeKit> = { sucesso: "feito", info: "info", alerta: "alerta" };

type Mostrar = (m: Mensagem) => void;
type Retirar = (chave: string) => void;
const Contexto = createContext<{ mostrar: Mostrar; retirar: Retirar; naTela: () => boolean }>({ mostrar: () => {}, retirar: () => {}, naTela: () => false });

/** Dispara a mensagem flutuante. Fora do provedor (teste de tela sem Moldura), nao faz nada. */
export function useMensagem(): Mostrar {
  return useContext(Contexto).mostrar;
}

/** Tira a mensagem desta `chave`, sem por outra: a permanente que deixou de valer (o que nao se leu ja' foi lido; o "Desfazendo…",
 *  quando a falha aparece no passo). */
export function useRetirarMensagem(): Retirar {
  return useContext(Contexto).retirar;
}

/** A pilha de mensagens continua na tela? Quem sai da sessao a leva embora: ninguem mais lera' o que se soubesse. */
export function useHaQuemLeia(): () => boolean {
  return useContext(Contexto).naTela;
}

const NAO_CHEGOU = "A resposta do servidor não chegou.";

/** O ato que se clicou: `naoDeu` e' o titulo da recusa ("Não foi possível montar a carta"), `se`, o que nao se sabe quando a resposta se
 *  perde ("se a carta foi montada"; sem ele, quando se sabe que o pedido nem chegou ao servidor), `onde` diz de que obra ou medicao ele
 *  e', e `chave` e' a da mensagem, para ela sair quando se souber. */
export type AtoRecusado = { naoDeu: string; se?: string; onde?: string; chave?: string };
/** O que dizer a quem saiu: o ato, ou a mensagem pronta do que tem frase propria (o e-mail que pode ter saido). */
export type Recado = AtoRecusado | ((erro: unknown) => Mensagem);

/** O que se clicou segue no servidor para quem sai da tela, e o lugar da recusa vai embora com ela: a recusa vai na mensagem, e
 *  fica ate' ser lida, porque o silencio seria entendido como feito. Com a tela aberta a recusa e' dela: nada se diz aqui, e a
 *  funcao devolve `false`. */
export function useAvisarQuemSaiu(): (erro: unknown, recado: Recado) => boolean {
  const mostrar = useMensagem();
  const naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  return useCallback((erro, recado) => {
    if (naTela.current) return false;
    if (typeof recado === "function") { mostrar(recado(erro)); return true; }
    const { naoDeu, se, onde, chave } = recado;
    const perdida = !!se && semResposta(erro), motivo = perdida ? NAO_CHEGOU : comPontoFinal(mensagemDeErro(erro));
    mostrar({ titulo: perdida ? `Confira ${se}` : naoDeu, texto: onde ? `${onde}. ${motivo}` : motivo, tom: "alerta", permanente: true, chave });
    return true;
  }, [mostrar]);
}

/** A releitura da tela depois de um ato. Quando falha, a tela fica como estava, com o que a pessoa escreve nela, e a mensagem diz isso ate'
 *  outra leitura dar certo ou a pessoa sair. */
export function useReleitura(titulo: string): { falhou: (erro: unknown, deNovo: () => void) => void; deuCerto: () => void } {
  const mostrar = useMensagem(), retirar = useRetirarMensagem(), chave = useId(), naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; retirar(chave); }; }, [retirar, chave]);
  const falhou = useCallback((erro: unknown, deNovo: () => void) => {
    if (naTela.current) mostrar({ titulo, texto: comPontoFinal(mensagemDeErro(erro)), tom: "alerta", permanente: true, chave,
      acao: { rotulo: "Tentar novamente", aoClicar: deNovo } });
  }, [mostrar, titulo, chave]);
  const deuCerto = useCallback(() => retirar(chave), [retirar, chave]);
  return { falhou, deuCerto };
}

/** O que se desfaz: `nome` e' o que volta ("fotos.pdf"), `feito` o titulo do fim ("Anexo de volta."), `trazer` o pedido e `voltou`
 *  a pergunta ao servidor se ja' esta' de volta. `texto`: a segunda linha, quando nao e' o nome. `soAqui`: so' a mensagem ainda tem o
 *  que volta (a imagem que o servidor nao guarda), e a recusa dele tambem oferece tentar de novo. `reler`: a releitura da tela, depois de
 *  cada tentativa, tambem a do "Tentar novamente" (`useRelerAberta`). */
export type Desfeito = { chave: string; nome: string; feito: string; texto?: string; soAqui?: boolean; reler?: () => unknown;
  trazer: () => Promise<unknown>; voltou: () => Promise<boolean> };

/** O Desfazer de uma remocao (#1004, #1046), do clique ao fim numa mensagem so': "Trazendo de volta…" na hora, o fim, ou por que nao
 *  deu. A resposta que se perde nao diz que nao voltou: o servidor e' perguntado, e a tentativa que ele recusa por ja' ter
 *  voltado vale como feita. */
export function useDesfazer(): (d: Desfeito) => Promise<void> {
  const mostrar = useMensagem();
  return useCallback(async function desfazer(d: Desfeito): Promise<void> {
    const { chave, nome, feito, texto = nome } = d;
    mostrar({ titulo: "Trazendo de volta…", texto, tom: "info", permanente: true, chave });
    try { await d.trazer(); } catch (e) {
      if (!await d.voltou().catch(() => false)) {
        const perdida = semResposta(e);
        mostrar({ titulo: perdida ? `Confira se ${nome} voltou` : `Não foi possível trazer ${nome} de volta`,
          texto: perdida ? NAO_CHEGOU : comPontoFinal(mensagemDeErro(e)), tom: "alerta", permanente: true, chave,
          acao: perdida || (d.soAqui && !(e instanceof RecusaDaTela)) ? { rotulo: "Tentar novamente", aoClicar: () => void desfazer(d) } : undefined });
        await d.reler?.();
        return;
      }
    }
    mostrar({ titulo: feito, texto, chave });
    await d.reler?.();
  }, [mostrar]);
}

type Reler = (calada?: boolean) => Promise<unknown>;
const abertas = new Map<string, Reler>();
/** A releitura do que esta' aberto agora com esta `chave`. O ato que acaba depois de a pessoa ir a outro passo e voltar (o Desfazer, o
 *  arquivo que subia) rele' a tela que ela ve, e nao a que ja' saiu; sem nenhuma aberta, nada se le. */
export function useRelerAberta(chave: string, reler: Reler): Reler {
  const atual = useRef(reler);
  useEffect(() => { atual.current = reler; });
  useEffect(() => {
    const ler: Reler = calada => atual.current(calada);
    abertas.set(chave, ler);
    return () => { if (abertas.get(chave) === ler) abertas.delete(chave); };
  }, [chave]);
  return useCallback(async calada => abertas.get(chave)?.(calada), [chave]);
}

type NaPilha = Mensagem & { id: number; em: number };       // `em`: quando nasceu (ms)
/** A mensagem dita no mesmo ato que abre a janela ("Ofício salvo.") ainda nao foi lida: fica. */
const ACABOU_DE_NASCER = 800;
/** O vao entre a pilha e o rodape da janela que ela taparia. */
const VAO_DO_RODAPE = 12;

type Juntada<M> = M & { partes?: M[] };
/** Varias num so' lugar; uma sozinha volta a ser ela mesma. */
function juntar<M extends Mensagem>(partes: M[]): Juntada<M> {
  const ultima = partes[partes.length - 1];
  return partes.length === 1 ? ultima : { ...ultima, chave: undefined, partes, titulo: ultima.junta!.titulo(partes.length),
    acao: ultima.acao && { ...ultima.acao, aoClicar: () => partes.forEach(p => p.acao?.aoClicar()) } };
}
/** A pilha sem a mensagem da `chave`, tambem a que esta' junto de outras. */
const semA = <M extends Mensagem>(pilha: Juntada<M>[], chave?: string): Juntada<M>[] => (chave === undefined ? pilha : pilha.flatMap(m => {
  if (!m.partes) return m.chave === chave ? [] : [m];
  const ficam = m.partes.filter(p => p.chave !== chave);
  return ficam.length === m.partes.length ? [m] : ficam.length ? [juntar(ficam)] : [];
}));

/** A pilha depois de entrar `nova`: sai a da mesma `chave`, as que se juntam viram uma e, passando do maximo, sai a mais antiga das que
 *  somem sozinhas. Se todas tem Desfazer ou esperam ser lidas, nenhuma sai: a recusa que some sem ninguem ler parece ato feito. */
export function empilhar<M extends Mensagem>(pilha: Juntada<M>[], nova: M): Juntada<M>[] {
  const sem = semA(pilha, nova.chave), par = nova.junta && sem.find(m => m.junta?.com === nova.junta!.com);
  const lista = [...sem.filter(m => m !== par), par ? juntar([...(par.partes ?? [par]), nova]) : nova];
  while (lista.length > MAXIMO_NA_PILHA) {
    const i = lista.findIndex((m, n) => !m.desfazer && !m.permanente && n < lista.length - 1);
    if (i < 0) break;
    lista.splice(i, 1);
  }
  return lista;
}

/** A <dialog> modal aberta de cima (a ultima aberta fica por ultimo no DOM da casca), ou null. */
function janelaDeCima(): HTMLElement | null {
  const abertas = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return abertas[abertas.length - 1] ?? null;
}

/** No canto, a pilha pode cair sobre o rodape da janela, onde esta' o botao em que a pessoa clica em seguida (e o mouse parado ali em
 *  cima segura a mensagem): ai' ela sobe para cima dele. */
function livrarOsBotoes(no: HTMLElement): void {
  no.style.bottom = "";
  const pe = janelaDeCima()?.querySelector(".k-janela__pe")?.getBoundingClientRect(), p = no.getBoundingClientRect();
  if (pe && p.height > 0 && p.left < pe.right && p.right > pe.left && p.top < pe.bottom && p.bottom > pe.top) {
    no.style.bottom = `${Math.ceil(window.innerHeight - pe.top) + VAO_DO_RODAPE}px`;
  }
}

export function ProvedorMensagens({ acimaDoRodape, children }: { acimaDoRodape?: boolean; children: ReactNode }) {
  const [pilha, setPilha] = useState<Juntada<NaPilha>[]>([]);
  const seq = useRef(0), naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  const [canal] = useState(() => ({
    naTela: () => naTela.current,
    mostrar: (m: Mensagem) => { seq.current += 1; const nova = { ...m, id: seq.current, em: Date.now() }; setPilha(p => empilhar(p, nova)); },
    retirar: (chave: string) => setPilha(p => semA(p, chave)),
  }));
  const sair = useCallback((id: number) => setPilha(p => p.filter(m => m.id !== id)), []);

  // UM no' de pilha, criado uma vez e so' movido: a regiao viva continua a mesma (o leitor de tela anuncia o que entra
  // nela) e as mensagens nao remontam (o Desfazer nao recomeca a contagem) quando uma janela abre ou fecha
  const [no] = useState(() => {
    const d = document.createElement("div");
    d.setAttribute("aria-live", "polite");
    return d;
  });
  useLayoutEffect(() => { no.className = `k-toast-pilha${acimaDoRodape ? " k-toast-pilha--acima-do-rodape" : ""}`; }, [no, acimaDoRodape]);
  useLayoutEffect(() => {
    let conhecidas = new Set<Element>(document.querySelectorAll("dialog[open]"));
    let acompanhada: Element | null = null;
    const assentar = () => livrarOsBotoes(no);
    const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(assentar);     // a recusa que nasce na janela desce os botoes
    const acompanhar = (janela: Element | null) => {
      if (janela !== acompanhada) {
        for (const ev of ["animationend", "transitionend"]) {      // a janela entra crescendo: a medida certa e' a do fim
          acompanhada?.removeEventListener(ev, assentar);
          janela?.addEventListener(ev, assentar);
        }
        observador?.disconnect();
        acompanhada = janela;
        if (janela) { observador?.observe(no); observador?.observe(janela); }
      }
      assentar();
    };
    const levar = () => {
      const janela = janelaDeCima();
      if (janela && !conhecidas.has(janela)) {
        const agora = Date.now();
        setPilha(p => p.filter(m => m.desfazer || m.acao || m.permanente || m.tom === "alerta" || agora - m.em < ACABOU_DE_NASCER));
      }
      conhecidas = new Set(document.querySelectorAll("dialog[open]"));
      const destino = janela ?? document.querySelector<HTMLElement>(".k-casca") ?? document.body;
      const comPopover = typeof no.showPopover === "function";
      if (comPopover && no.hasAttribute("popover")) { try { no.hidePopover(); } catch { /* ja' escondida */ } }
      if (no.parentElement !== destino) mover(no, destino);
      // de novo a cada janela: o popover mostrado depois do showModal fica acima dele na camada de cima
      if (comPopover) { if (janela) { no.setAttribute("popover", "manual"); no.showPopover(); } else no.removeAttribute("popover"); }
      acompanhar(janela);
    };
    levar();
    document.addEventListener(EVENTO_JANELA, levar);
    window.addEventListener("resize", assentar);
    return () => {
      acompanhar(null);
      window.removeEventListener("resize", assentar);
      document.removeEventListener(EVENTO_JANELA, levar);
      no.remove();
    };
  }, [no]);
  useLayoutEffect(() => { livrarOsBotoes(no); }, [no, pilha]);

  return (
    <Contexto.Provider value={canal}>
      {children}
      {createPortal(pilha.map(m => <MensagemFlutuante key={m.id} {...m} aoSair={() => sair(m.id)} />), no)}
    </Contexto.Provider>
  );
}

/** Leva a pilha para `destino`. Com `moveBefore` (Chrome 133+), sem tirar do documento: animacao e foco ficam. */
function mover(no: HTMLElement, destino: HTMLElement) {
  const moverAntes = (destino as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void }).moveBefore;
  if (no.isConnected && typeof moverAntes === "function") {
    try { moverAntes.call(destino, no, null); return; } catch { /* outro documento ou outra raiz: appendChild */ }
  }
  destino.appendChild(no);
}

/** A aba esta' escondida (document.hidden): nada conta enquanto a pessoa nao ve. */
function useAbaEscondida(): boolean {
  const [escondida, setEscondida] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const ver = () => setEscondida(document.hidden);
    document.addEventListener("visibilitychange", ver);
    return () => document.removeEventListener("visibilitychange", ver);
  }, []);
  return escondida;
}

/** Uma mensagem (.k-toast). Usada pelo provedor; solta, serve a' vitrine e a quem tiver pilha propria. */
export function MensagemFlutuante({ titulo, texto, desfazer, acao, icone, tom = "sucesso", permanente, prazoAbsoluto, comemorar, marco, aoSair }: Mensagem & { aoSair: () => void }) {
  const total = desfazer ? SEGUNDOS_DESFAZER : SEGUNDOS_MENSAGEM;
  const [resta, setResta] = useState(total);
  const [mouse, setMouse] = useState(false);
  const [foco, setFoco] = useState(false);
  const [entrou, setEntrou] = useState(false);     // a entrada ja' animou: movida com a pilha, nao anima de novo
  const escondida = useAbaEscondida();
  const aoSairRef = useRef(aoSair);
  aoSairRef.current = aoSair;
  const parada = permanente || escondida || foco || (mouse && !desfazer);

  useEffect(() => {
    if (resta <= 0) { aoSairRef.current(); return; }
    if (parada) return;
    const t = setTimeout(() => setResta(r => r - 1), 1000);
    return () => clearTimeout(t);
  }, [resta, parada]);
  // o prazo do servidor corre no relogio, nao na contagem: conferido ao voltar a' aba (o timer da aba escondida atrasa)
  useEffect(() => {
    if (!desfazer || prazoAbsoluto === undefined) return;
    const falta = prazoAbsoluto - Date.now();
    if (falta <= 0) { aoSairRef.current(); return; }
    const t = setTimeout(() => aoSairRef.current(), falta);
    return () => clearTimeout(t);
  }, [desfazer, prazoAbsoluto, escondida]);

  return (
    <div className={tom === "sucesso" ? "k-toast" : `k-toast k-toast--${tom}`} role={tom === "alerta" ? "alert" : "status"}
      data-estado={entrou ? "entrou" : undefined} onAnimationEnd={ev => { if (ev.target === ev.currentTarget) setEntrou(true); }}
      onMouseEnter={() => setMouse(true)} onMouseLeave={() => setMouse(false)}
      onFocus={() => setFoco(true)}
      onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setFoco(false); }}>
      {marco && tom === "sucesso"
        ? <span className="k-marco"><IconeKit nome={icone ?? ICONE_DO_TOM[tom]} className="k-toast__icone" /></span>
        : <IconeKit nome={icone ?? ICONE_DO_TOM[tom]} className="k-toast__icone" />}
      {comemorar && (
        <span className="k-toast__festa" aria-hidden="true">
          {Array.from({ length: FAGULHAS }, (_, i) => <i key={i} style={{ "--k-festa-i": i } as CSSProperties} />)}
        </span>
      )}
      <p className="k-toast__titulo">{titulo}</p>
      {texto && <p className="k-toast__texto">{texto}</p>}
      {(desfazer || acao) && (
        <div className="k-toast__acoes">
          {acao && (
            <button type="button" className="k-botao k-botao--contorno k-botao--pequeno"
              onClick={() => { aoSairRef.current(); acao.aoClicar(); }}>{acao.rotulo}</button>
          )}
          {/* o nome fica "Desfazer": a contagem muda a cada segundo e o leitor de tela nao deve repeti-la */}
          {desfazer && (
            <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-label="Desfazer"
              onClick={() => { aoSairRef.current(); desfazer(); }}>
              Desfazer <span aria-hidden="true">({resta} s)</span>
            </button>
          )}
        </div>
      )}
      <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-toast__fechar" aria-label="Fechar a mensagem"
        onClick={() => aoSairRef.current()}>
        <IconeKit nome="x" />
      </button>
    </div>
  );
}

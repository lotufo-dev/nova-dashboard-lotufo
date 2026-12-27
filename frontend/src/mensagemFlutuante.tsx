import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { EVENTO_JANELA } from "./pecasKit";

// A mensagem flutuante do kit (.k-toast, C41): a confirmacao curta depois de um ato, no canto de baixo. Empilham, a mais
// nova embaixo, ate' MAXIMO_NA_PILHA: a que passa do limite tira a mais antiga sem Desfazer (um Desfazer pendente nunca
// some por causa de outra mensagem). Some sozinha em 6 s e para com o mouse ou o foco nela. Com Desfazer, fica 15 s e o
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
  /** So' tira da pilha a mensagem da mesma `chave`, sem por outra: o "Desfazendo…" quando a falha aparece no passo. */
  sai?: boolean;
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

export const SEGUNDOS_MENSAGEM = 6;
export const SEGUNDOS_DESFAZER = 15;
export const MAXIMO_NA_PILHA = 3;

const ICONE_DO_TOM: Record<TomMensagem, NomeIconeKit> = { sucesso: "feito", info: "info", alerta: "alerta" };

type Mostrar = (m: Mensagem) => void;
const Contexto = createContext<Mostrar>(() => {});

/** Dispara a mensagem flutuante. Fora do provedor (teste de tela sem Moldura), nao faz nada. */
export function useMensagem(): Mostrar {
  return useContext(Contexto);
}

type NaPilha = Mensagem & { id: number; em: number };       // `em`: quando nasceu (ms)
/** A mensagem dita no mesmo ato que abre a janela ("Ofício salvo.") ainda nao foi lida: fica. */
const ACABOU_DE_NASCER = 800;
/** O vao entre a pilha e o rodape da janela que ela taparia. */
const VAO_DO_RODAPE = 12;

/** A pilha depois de entrar `nova`: sai a da mesma `chave` e, passando do maximo, a mais antiga sem Desfazer (se todas
 *  tiverem, nenhuma sai). */
export function empilhar<M extends Mensagem>(pilha: M[], nova: M): M[] {
  const resto = nova.chave ? pilha.filter(m => m.chave !== nova.chave) : pilha;
  if (nova.sai) return resto;
  const lista = [...resto, nova];
  while (lista.length > MAXIMO_NA_PILHA) {
    const i = lista.findIndex(m => !m.desfazer && m !== nova);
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

export function ProvedorMensagens({ acimaDoRodape, children }: { acimaDoRodape?: boolean; children: ReactNode }) {
  const [pilha, setPilha] = useState<NaPilha[]>([]);
  const seq = useRef(0);
  const mostrar = useCallback<Mostrar>(m => { seq.current += 1; const nova = { ...m, id: seq.current, em: Date.now() }; setPilha(p => empilhar(p, nova)); }, []);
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
    // no canto, a pilha pode cair sobre o rodape da janela, onde esta' o botao principal: ai' ela sobe para cima dele
    const assentar = () => {
      no.style.bottom = "";
      const pe = acompanhada?.querySelector(".k-janela__pe")?.getBoundingClientRect();
      const p = no.getBoundingClientRect();
      if (pe && p.height > 0 && p.left < pe.right && p.right > pe.left && p.top < pe.bottom && p.bottom > pe.top) {
        no.style.bottom = `${window.innerHeight - pe.top + VAO_DO_RODAPE}px`;
      }
    };
    const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(assentar);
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

  return (
    <Contexto.Provider value={mostrar}>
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

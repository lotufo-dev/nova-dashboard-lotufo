import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

export type TomMensagem = "sucesso" | "info" | "alerta";

export type Mensagem = {
  titulo: string;
  texto?: string;
  /** Desfazer: o botao aparece e a mensagem fica 15 s. Clicar fecha a mensagem e chama isto. */
  desfazer?: () => void;
  icone?: NomeIconeKit;
  /** O tom do icone (.k-toast--info, .k-toast--alerta); sucesso e' o padrao, com o visto verde. */
  tom?: TomMensagem;
  /** Nao some sozinha: fica ate' a pessoa fechar no X. */
  permanente?: boolean;
};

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

type NaPilha = Mensagem & { id: number };

/** A pilha depois de entrar `nova`: passando do maximo, sai a mais antiga sem Desfazer (se todas tiverem, nenhuma sai). */
export function empilhar(pilha: NaPilha[], nova: NaPilha): NaPilha[] {
  const lista = [...pilha, nova];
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
  const mostrar = useCallback<Mostrar>(m => { seq.current += 1; const nova = { ...m, id: seq.current }; setPilha(p => empilhar(p, nova)); }, []);
  const sair = useCallback((id: number) => setPilha(p => p.filter(m => m.id !== id)), []);

  const [janela, setJanela] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const ver = () => setJanela(janelaDeCima());
    ver();
    document.addEventListener(EVENTO_JANELA, ver);
    return () => document.removeEventListener(EVENTO_JANELA, ver);
  }, []);

  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.showPopover !== "function") return;
    if (!janela) { if (el.hasAttribute("popover")) { try { el.hidePopover(); } catch { /* ja' escondida */ } el.removeAttribute("popover"); } return; }
    // de novo a cada janela: o popover mostrado depois do showModal fica acima dele na camada de cima
    el.setAttribute("popover", "manual");
    try { el.hidePopover(); } catch { /* ainda nao mostrada */ }
    el.showPopover();
  }, [janela]);

  const caixa = (
    // a pilha fica sempre no DOM: o leitor de tela so' anuncia o que entra numa regiao viva que ja' existia
    <div ref={ref} className={`k-toast-pilha${acimaDoRodape ? " k-toast-pilha--acima-do-rodape" : ""}`} aria-live="polite">
      {pilha.map(m => <MensagemFlutuante key={m.id} {...m} aoSair={() => sair(m.id)} />)}
    </div>
  );
  return (
    <Contexto.Provider value={mostrar}>
      {children}
      {janela ? createPortal(caixa, janela) : caixa}
    </Contexto.Provider>
  );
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
export function MensagemFlutuante({ titulo, texto, desfazer, icone, tom = "sucesso", permanente, aoSair }: Mensagem & { aoSair: () => void }) {
  const total = desfazer ? SEGUNDOS_DESFAZER : SEGUNDOS_MENSAGEM;
  const [resta, setResta] = useState(total);
  const [mouse, setMouse] = useState(false);
  const [foco, setFoco] = useState(false);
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

  return (
    <div className={tom === "sucesso" ? "k-toast" : `k-toast k-toast--${tom}`} role={tom === "alerta" ? "alert" : "status"}
      onMouseEnter={() => setMouse(true)} onMouseLeave={() => setMouse(false)}
      onFocus={() => setFoco(true)}
      onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setFoco(false); }}>
      <IconeKit nome={icone ?? ICONE_DO_TOM[tom]} className="k-toast__icone" />
      <p className="k-toast__titulo">{titulo}</p>
      {texto && <p className="k-toast__texto">{texto}</p>}
      {desfazer && (
        <div className="k-toast__acoes">
          {/* o nome fica "Desfazer": a contagem muda a cada segundo e o leitor de tela nao deve repeti-la */}
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-label="Desfazer"
            onClick={() => { aoSairRef.current(); desfazer(); }}>
            Desfazer <span aria-hidden="true">({resta} s)</span>
          </button>
        </div>
      )}
      <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-toast__fechar" aria-label="Fechar a mensagem"
        onClick={() => aoSairRef.current()}>
        <IconeKit nome="x" />
      </button>
    </div>
  );
}

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { IconeKit, type NomeIconeKit } from "./iconesKit";

// A mensagem flutuante do kit (.k-toast, C41): a confirmacao curta depois de um ato, no canto de baixo. Uma por vez (a
// nova troca a anterior). Some sozinha em 6 s e para com o mouse ou o foco nela. Com Desfazer, fica 15 s e o botao
// conta o tempo ("Desfazer (12 s)", como nos prototipos aprovados de Medicoes); essa contagem nao para, porque o
// desfazer tem prazo. Nunca leva erro: o erro fica onde a acao foi feita. Qualquer tela dispara com useMensagem(); o
// provedor mora na Moldura.

export type Mensagem = {
  titulo: string;
  texto?: string;
  /** Desfazer: o botao aparece e a mensagem fica 15 s. Clicar fecha a mensagem e chama isto. */
  desfazer?: () => void;
  icone?: NomeIconeKit;
};

export const SEGUNDOS_MENSAGEM = 6;
export const SEGUNDOS_DESFAZER = 15;

type Mostrar = (m: Mensagem) => void;
const Contexto = createContext<Mostrar>(() => {});

/** Dispara a mensagem flutuante. Fora do provedor (teste de tela sem Moldura), nao faz nada. */
export function useMensagem(): Mostrar {
  return useContext(Contexto);
}

export function ProvedorMensagens({ acimaDoRodape, children }: { acimaDoRodape?: boolean; children: ReactNode }) {
  const [atual, setAtual] = useState<(Mensagem & { id: number }) | null>(null);
  const seq = useRef(0);
  const mostrar = useCallback<Mostrar>(m => { seq.current += 1; setAtual({ ...m, id: seq.current }); }, []);
  const sair = useCallback((id: number) => setAtual(a => (a && a.id === id ? null : a)), []);
  return (
    <Contexto.Provider value={mostrar}>
      {children}
      {/* a pilha fica sempre no DOM: o leitor de tela so' anuncia o que entra numa regiao viva que ja' existia */}
      <div className={`k-toast-pilha${acimaDoRodape ? " k-toast-pilha--acima-do-rodape" : ""}`} aria-live="polite">
        {atual && <MensagemFlutuante key={atual.id} {...atual} aoSair={() => sair(atual.id)} />}
      </div>
    </Contexto.Provider>
  );
}

/** Uma mensagem (.k-toast). Usada pelo provedor; solta, serve a' vitrine e a quem tiver pilha propria. */
export function MensagemFlutuante({ titulo, texto, desfazer, icone = "feito", aoSair }: Mensagem & { aoSair: () => void }) {
  const total = desfazer ? SEGUNDOS_DESFAZER : SEGUNDOS_MENSAGEM;
  const [resta, setResta] = useState(total);
  const [parada, setParada] = useState(false);
  const aoSairRef = useRef(aoSair);
  aoSairRef.current = aoSair;

  useEffect(() => {
    if (resta <= 0) { aoSairRef.current(); return; }
    if (parada && !desfazer) return;
    const t = setTimeout(() => setResta(r => r - 1), 1000);
    return () => clearTimeout(t);
  }, [resta, parada, desfazer]);

  return (
    <div className="k-toast" role="status"
      onMouseEnter={() => setParada(true)} onMouseLeave={() => setParada(false)}
      onFocus={() => setParada(true)}
      onBlur={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setParada(false); }}>
      <IconeKit nome={icone} className="k-toast__icone" />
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

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { tempoDaAbertura } from "./abertura";
import { FormularioEntrar } from "./entrarComum";
import { Girador, Marca } from "./iconesKit";
import SemServidor from "./SemServidor";
// A folha do kit (ta-tokens.css, ta-casca.css, kit.css) entra pela moldura (Moldura.tsx), que o App importa sempre: importa-la
// aqui a traria antes das folhas das telas TA na ordem do pacote e mudaria a cascata delas. Aqui, so' o que e' do Entrar.
import "./entrar.css";

// A TELA ENTRAR, a unica fora da moldura (prototipo aprovado em 03/12/2026, prototipos/entrar/final-kit; decisoes em
// docs/adr/0022): a peca .k-entrar do kit, em duas metades a partir de 1024 px, o formulario a' esquerda e, a' direita,
// o painel escuro so' com a marca da Lotufo; abaixo de 1024 px, uma coluna, com a marca pequena acima do titulo. O
// formulario (campos, linha de situacao, espera) e' o mesmo da janela "Sessao expirada" (entrarComum.tsx).

// /api/auth/eu; `permissoes`: as do perfil, pela regra do servidor (#829, permissoes.ts)
export interface Usuario { id: number; nome: string; perfil: string; email: string; permissoes?: readonly string[] }

/** O nome da marca no Entrar, como no prototipo aprovado (a moldura escreve "Lotufo"; ver docs/backlog.md). */
export const NOME_DA_MARCA = "grupolotufo";

// Issue #417: fora do servidor oficial a dashboard sobe em modo copia (sem envio de e-mail e sem RM) e o /api/health diz
// `instalacao: nao-autorizada`. A faixa vermelha do kit fica presa ao pe; aqui (no Entrar) a pagina reserva a
// altura dela, medida, para o botao Entrar nao ficar atras (na moldura, a .k-casca--com-faixa faz o mesmo).
export function FaixaInstalacao({ aoMedir }: { aoMedir?: (altura: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !aoMedir) return;
    const medir = () => aoMedir(el.offsetHeight);
    medir();
    if (typeof ResizeObserver !== "function") return;
    const obs = new ResizeObserver(medir);
    obs.observe(el);
    return () => obs.disconnect();
  }, [aoMedir]);
  return (
    <div ref={ref} className="k-faixa-instalacao" role="status">
      Instalação não autorizada da Dashboard Lotufo. Envio de e-mail e sincronização com o RM estão desligados.
    </div>
  );
}

/** A raiz das telas fora da moldura (Entrar e abertura): a pagina do kit, com a folga da faixa quando ela existe. */
function Raiz({ copia = false, children }: { copia?: boolean; children: React.ReactNode }) {
  const [faixa, setFaixa] = useState(0);
  const estilo = copia && faixa ? ({ "--entrar-faixa-h": `${faixa}px` } as React.CSSProperties) : undefined;
  return (
    <div className={`k-pagina ta${copia ? " entrar--com-faixa" : ""}`} data-identidade="ta" style={estilo}>
      {children}
      {copia && <FaixaInstalacao aoMedir={setFaixa} />}
    </div>
  );
}

/** Abrindo: enquanto confere se ja' ha' sessao, a janela fica em branco; passado 1 s, o girador do kit no centro. A conta comeca no
 *  index.html, com o mesmo girador: aqui ela continua de onde estava (o tempo e o angulo da volta), sem sumir nem dar salto. */
export function Abrindo() {
  const [antes] = useState(tempoDaAbertura);
  const [girar, setGirar] = useState(antes >= 1_000);
  const caixa = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const giro = caixa.current?.querySelector("svg")?.getAnimations?.()[0];
    if (giro) giro.currentTime = antes;
    const id = window.setTimeout(() => setGirar(true), Math.max(0, 1_000 - antes));
    return () => window.clearTimeout(id);
  }, [antes]);
  return (
    <Raiz>
      <div ref={caixa} className="entrar-abrindo" role="status" aria-label="Conferindo a sessão">
        {girar && <Girador className="k-icone--24 k-girador--marca" />}
      </div>
    </Raiz>
  );
}

/** A abertura sem resposta do servidor: nao se sabe se ha' sessao, entao nao se pede a senha. */
export function AbrirSemServidor({ motivo, tentar }: { motivo: string; tentar: () => Promise<unknown> }) {
  return (
    <Raiz>
      <main className="entrar-sem-servidor"><SemServidor titulo="Não foi possível abrir a dashboard" motivo={motivo} tentar={tentar} /></main>
    </Raiz>
  );
}

export default function Login({ aoEntrar, copia = false }: { aoEntrar: (u: Usuario) => void; copia?: boolean }) {
  // O App so' titula as telas depois do login; sem isto a aba herdava o titulo da tela de antes.
  useEffect(() => { document.title = `Entrar · ${NOME_DA_MARCA}`; }, []);

  return (
    <Raiz copia={copia}>
      <main className="k-entrar">
        <div className="k-entrar__formulario">
          <FormularioEntrar idBase="entrar" className="k-entrar__bloco" focoInicial="email" aoEntrar={aoEntrar}
            antes={<>
              <div className="k-entrar__marca-pequena" aria-hidden="true">
                <Marca /><span className="k-menu__nome-marca">{NOME_DA_MARCA}</span>
              </div>
              <h1 className="k-titulo-pagina">Entrar</h1>
            </>} />
        </div>
        <div className="k-entrar__painel" aria-hidden="true">
          <div className="k-entrar__marca">
            <Marca className="k-marca--clara k-marca--grande" /><span className="k-menu__nome-marca">{NOME_DA_MARCA}</span>
          </div>
        </div>
      </main>
    </Raiz>
  );
}

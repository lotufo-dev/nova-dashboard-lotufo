import { useEffect, useId, useRef, useState } from "react";
import { api } from "./api";
import { ESPERA_MS, MAX_PERGUNTA, POR_GRUPO, ehMac, ferramentasAchadas, secoesDe, trechosAchados, type Opcao, type RespostaBusca } from "./buscaDados";
import { Girador, IconeKit } from "./iconesKit";
import { cliqueSimples, hrefDe, type Ir, type Rota } from "./rota";

// BUSCA UNICA no topo (#819; moldura do kit aprovada em 03/12/2026): obra, medicao, processo, nota e entidade, pela peca
// .k-busca do kit. A moldura (Moldura.tsx) a desenha na barra a partir de 1280 px (--topo) e, abaixo disso, na fileira
// que a lupa abre sob a barra (--linha); o atalho (Ctrl K, ou Cmd K no Mac, e "/") tambem mora na moldura. O dado vem de
// GET /api/busca?q=, que aplica o recorte do perfil num lugar so'; aqui so' se desenha o que o servidor manda.
//
// Teclado: setas andam pelos resultados (a primeira linha ja' vem pronta para o Enter); Enter abre; Esc fecha a lista e
// deixa o foco no campo (com a lista fechada, o Esc vai para a moldura, que fecha a fileira). Clique fora fecha a lista.

export const ESPERA_DA_BUSCA = "Buscar obra, medição, processo, nota ou entidade…";
const ROTULO = "Buscar obra, medição, processo, nota ou entidade";

function Realce({ texto, pergunta }: { texto: string; pergunta: string }) {
  const chars = [...texto];
  const partes: React.ReactNode[] = [];
  let ate = 0;
  for (const [ini, fim] of trechosAchados(texto, pergunta)) {
    if (ini > ate) partes.push(chars.slice(ate, ini).join(""));
    partes.push(<mark key={ini}>{chars.slice(ini, fim).join("")}</mark>);
    ate = fim;
  }
  if (ate < chars.length) partes.push(chars.slice(ate).join(""));
  return <>{partes}</>;
}

export default function Busca({ variante, ir, aoAbrir, aoEsc, campoRef, permitida }: {
  variante: "topo" | "linha"; ir: Ir;
  /** se o perfil abre a pagina de uma ferramenta (#1023); sem ela, nenhuma ferramenta aparece */
  permitida?: (r: Rota) => boolean;
  /** chamado depois de abrir um resultado (a moldura fecha a fileira) */
  aoAbrir?: () => void;
  /** Esc com a lista ja' fechada */
  aoEsc?: () => void;
  campoRef?: React.Ref<HTMLInputElement>;
}) {
  const [texto, setTexto] = useState("");
  // a ultima resposta do servidor e a pergunta dela (ou a falha dela)
  const [resultado, setResultado] = useState<{ pergunta: string; dados?: RespostaBusca; erro?: boolean } | null>(null);
  const [aberta, setAberta] = useState(false);
  const [ativo, setAtivo] = useState(0);
  const [tentativa, setTentativa] = useState(0);
  const caixa = useRef<HTMLDivElement>(null);
  const id = useId();
  const pergunta = texto.trim();

  // Espera a pessoa parar de digitar e cancela a pergunta anterior: a lista nao pisca a cada letra; o resultado
  // antigo fica na tela ate' o novo chegar.
  useEffect(() => {
    if (!pergunta) return;
    const controle = new AbortController();
    const t = window.setTimeout(() => {
      api<RespostaBusca>(`/api/busca?q=${encodeURIComponent(pergunta)}`, { signal: controle.signal })
        .then(dados => { if (!controle.signal.aborted) { setResultado({ pergunta, dados }); setAtivo(0); } })
        .catch(() => { if (!controle.signal.aborted) setResultado({ pergunta, erro: true }); });
    }, ESPERA_MS);
    return () => { window.clearTimeout(t); controle.abort(); };
  }, [pergunta, tentativa]);

  // clique fora fecha a lista
  useEffect(() => {
    if (!aberta) return;
    const fora = (ev: MouseEvent) => { if (!caixa.current?.contains(ev.target as Node)) setAberta(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberta]);

  const atual = pergunta ? resultado : null;
  const erro = !!atual?.erro;
  const pronta = !!atual && atual.pergunta === pergunta;        // a resposta e' da pergunta que esta' no campo
  const lendo = !!pergunta && !pronta;
  const secoes = atual?.dados ? secoesDe(atual.dados, permitida ? ferramentasAchadas(atual.pergunta, permitida) : []) : [];
  const opcoes = secoes.flatMap(s => s.opcoes);
  const mostra = aberta && !!atual;
  const total = opcoes.length;

  function abrir(o: Opcao) {
    setTexto(""); setResultado(null); setAberta(false);
    ir(o.para, o.busca || o.secao ? { busca: o.busca, secao: o.secao } : undefined);
    aoAbrir?.();
  }

  function teclas(ev: React.KeyboardEvent<HTMLInputElement>) {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      if (mostra) setAberta(false);
      else aoEsc?.();
      return;
    }
    if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && total > 0) {
      ev.preventDefault();
      setAberta(true);
      setAtivo(a => (a + (ev.key === "ArrowDown" ? 1 : -1) + total) % total);
      return;
    }
    // so' com a resposta da pergunta que esta' no campo: a lista antiga, ainda na tela enquanto a nova nao chega, nao se abre
    if (ev.key === "Enter" && mostra && pronta && opcoes[ativo]) { ev.preventDefault(); abrir(opcoes[ativo]); }
  }

  // a opcao ativa fica a' vista quando a lista rola
  useEffect(() => {
    if (!mostra) return;
    document.getElementById(`${id}-op-${ativo}`)?.scrollIntoView?.({ block: "nearest" });
  }, [ativo, id, mostra]);

  // o leitor de tela ouve a contagem quando a resposta da pergunta atual chega (a falha ja' tem role="alert")
  const anuncio = !mostra || erro || !pronta ? "" : total === 0 ? "Nada encontrado." : total === 1 ? "1 resultado." : `${total} resultados.`;

  let i = -1;
  return (
    <div ref={caixa} className={`k-busca k-busca--${variante}`} role="search" aria-busy={lendo || undefined}
      // sair da caixa com o Tab fecha a lista (o clique num resultado nao tira o foco do campo: o painel segura o mousedown)
      onBlur={ev => { if (!caixa.current?.contains(ev.relatedTarget as Node | null)) setAberta(false); }}>
      <IconeKit nome="lupa" className="k-busca__lupa" />
      <input ref={campoRef} id={`${id}-campo`} className="k-busca__campo moldura-busca__campo" type="search" autoComplete="off" spellCheck={false}
        value={texto} maxLength={MAX_PERGUNTA} placeholder={ESPERA_DA_BUSCA} aria-label={ROTULO}
        role="combobox" aria-expanded={mostra} aria-controls={`${id}-painel`} aria-autocomplete="list"
        aria-activedescendant={mostra && opcoes[ativo] ? `${id}-op-${ativo}` : undefined}
        aria-keyshortcuts={ehMac() ? "/ Meta+K" : "/ Control+K"}
        onChange={ev => { setTexto(ev.target.value); setAberta(true); }}
        onFocus={() => { if (pergunta) setAberta(true); }} onKeyDown={teclas} />
      <span className="k-busca__fim">
        {lendo ? <Girador className="k-icone--16 k-girador--marca" /> : <kbd className="k-busca__atalho" aria-hidden="true">{ehMac() ? "⌘ K" : "Ctrl K"}</kbd>}
      </span>
      <div className="k-busca__painel" id={`${id}-painel`} role="listbox" aria-label="Resultados da busca" hidden={!mostra}
        onMouseDown={ev => ev.preventDefault()}>
        {erro && (
          <div className="k-busca__lista">
            <div className="k-falha" role="alert">
              <IconeKit nome="octo" className="k-falha__icone" />
              <p className="k-falha__texto">Não foi possível buscar agora.</p>
              <button type="button" className="k-botao k-botao--contorno k-botao--pequeno k-falha__acao"
                onClick={() => { setResultado(null); setTentativa(t => t + 1); }}>Tentar novamente</button>
            </div>
          </div>
        )}
        {!erro && pronta && total === 0 && (
          <div className="k-vazio">
            <p className="k-vazio__texto">Nenhuma obra, medição, processo, nota ou entidade com <strong>“{pergunta}”</strong>. Busque pelo nome
              da obra, pelo nº da medição, do processo ou da nota, ou pelo nome ou CNPJ da entidade.</p>
          </div>
        )}
        {!erro && secoes.map(s => (
          <div key={s.id} className="k-busca__grupo" role="group" aria-label={s.rotulo}>
            <h3 className="k-busca__cabeca">{s.rotulo}<span className="k-contador">{s.total > s.opcoes.length ? `${s.opcoes.length} de ${s.total}` : s.total}</span></h3>
            <ul className="k-busca__lista" role="presentation">
              {s.opcoes.map(o => {
                i += 1;
                const n = i;
                return (
                  <li key={o.chave} role="presentation">
                    <a id={`${id}-op-${n}`} role="option" aria-selected={n === ativo} tabIndex={-1}
                      className="k-busca__opcao moldura-busca__opcao" href={hrefDe(o.para, o.busca, o.secao)}
                      onMouseEnter={() => setAtivo(n)}
                      onClick={ev => { if (cliqueSimples(ev)) { ev.preventDefault(); abrir(o); } }}>
                      <span className="k-busca__principal">
                        {o.numero && <span className="k-busca__numero"><Realce texto={o.numero} pergunta={pergunta} /> · </span>}
                        <Realce texto={o.principal} pergunta={pergunta} />
                      </span>
                      <span className="k-busca__detalhe">
                        <Realce texto={o.detalhe} pergunta={pergunta} />
                        {o.situacao && <>{o.detalhe ? " · " : ""}<span className="k-busca__situacao">{o.situacao}</span></>}
                      </span>
                      <span className="moldura-busca__enter" aria-hidden="true">Enter ↵</span>
                    </a>
                  </li>
                );
              })}
            </ul>
            {s.total > s.opcoes.length && s.opcoes.length >= POR_GRUPO && (
              <p className="k-busca__mais">Mostrando {s.opcoes.length} de {s.total}. Escreva mais para estreitar.</p>
            )}
          </div>
        ))}
        {!erro && total > 0 && (
          <div className="moldura-busca__rodape" aria-hidden="true">
            <span><kbd>↑</kbd> <kbd>↓</kbd> navegar</span><span><kbd>Enter</kbd> abrir</span><span><kbd>Esc</kbd> fechar</span>
          </div>
        )}
      </div>
      <span className="k-so-leitor" aria-live="polite">{anuncio}</span>
    </div>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import { semRSOrfao } from "./avisos";
import { brl } from "./formato";
import { IconeTa } from "./iconesTa";
import { Link } from "./Link";
import type { ItemAcao } from "./MaisAcoes";
import type { Evento } from "./medicao";
import NomeObra from "./NomeObra";
import { PASSOS, situacaoDoPasso } from "./Passos";
import { SeloTa } from "./pecasTa";
import type { Rota } from "./rota";
import { fmtDataHora, fmtDataPura, fmtHora, fmtMesExtenso } from "./tempo";
import "./ta-pecas.css";
import "./ta-medicao.css";

// As peças da página da medição na identidade TA (issue #925; protótipo aprovado pelo dono em 01/12/2026,
// prototipos/medicoes-revisto-2026-12-01/medicao.html, que copia a "Single Transaction" do TailAdmin React): o título com
// o caminho, a faixa do alto (o passo, há quanto tempo, o próximo passo e as exceções), o aviso com o ato que o resolve,
// as abas dos passos (a "Line Variant"), o Resumo e a Linha do tempo. A página (MedicaoPagina.tsx) decide o que entra;
// aqui só se desenha.

export type TrechoDoCaminho = { rotulo: React.ReactNode; para?: Rota; nome?: string };

/** "12ª medição · competência outubro de 2026" e o caminho Obras › contratante › obra › medição, que leva à obra. */
export function TituloDaMedicao({ titulo, competencia, caminho, prefixo = "" }: {
  titulo: string; competencia: string | null; caminho: TrechoDoCaminho[]; prefixo?: string;
}) {
  return (
    <div className="ta-medp__titulo">
      <h1>{titulo}{competencia && <> <span className="ta-medp__n">· {prefixo}competência {fmtMesExtenso(competencia)} de {competencia.slice(0, 4)}</span></>}</h1>
      <nav className="ta-caminho" aria-label="Caminho">
        <ol>
          {caminho.map((t, i) => (
            <li key={i} aria-current={i === caminho.length - 1 ? "page" : undefined}>
              {i > 0 && <IconeTa nome="seguinte" className="ta-caminho__seta" />}
              {t.para && i < caminho.length - 1 ? <Link para={t.para} aria-label={t.nome}>{t.rotulo}</Link> : t.rotulo}
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

/** O nome da obra no caminho, com o número em cinza. */
export const ObraNoCaminho = ({ obra, numero }: { obra: string; numero?: string | null }) => <NomeObra obra={obra} numero={numero} />;

/** "Mais ações": só as exceções da medição. Botão com a seta; o menu fecha com Esc (o foco volta ao botão) e com o
 *  clique fora. O item de perigo (cancelar) vai em vermelho; o separador abre o grupo dele. */
export function MaisAcoesTa({ itens, desabilitado = false, aoEscolher }: { itens: ItemAcao[]; desabilitado?: boolean; aoEscolher: (id: string) => void }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    raiz.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  if (itens.length === 0) return null;
  const teclar = (ev: React.KeyboardEvent) => {
    if (ev.key === "Escape" && aberto) { ev.stopPropagation(); setAberto(false); botao.current?.focus(); return; }
    if (!aberto || (ev.key !== "ArrowDown" && ev.key !== "ArrowUp")) return;
    const lista = [...(raiz.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const aqui = lista.indexOf(document.activeElement as HTMLElement);
    lista[(aqui + (ev.key === "ArrowDown" ? 1 : lista.length - 1)) % lista.length]?.focus();
    ev.preventDefault();
  };
  return (
    <div className="ta-medp__menu" ref={raiz} onKeyDown={teclar}
      // o foco que sai do menu pelo teclado fecha a lista (o clique fora ja' fecha)
      onBlur={ev => { if (ev.relatedTarget instanceof Node && !raiz.current?.contains(ev.relatedTarget)) setAberto(false); }}>
      <button ref={botao} type="button" className="ta-btn-contorno ta-btn-contorno--campo" aria-haspopup="menu" aria-expanded={aberto}
        aria-controls={aberto ? `${id}-menu` : undefined} disabled={desabilitado} onClick={() => setAberto(a => !a)}>
        Mais ações<IconeTa nome="seta" />
      </button>
      {aberto && (
        <ul className="ta-medp__menu-lista" id={`${id}-menu`} role="menu" aria-label="Mais ações">
          {itens.map(it => (
            <li key={it.id} role="none" className={it.separador ? "ta-medp__menu-risco" : undefined}>
              <button type="button" role="menuitem" className={it.perigo ? "ta-medp__perigo" : undefined}
                onClick={() => { setAberto(false); aoEscolher(it.id); }}>{it.rotulo}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A faixa do alto: o passo da vez, com quem e há quanto tempo, a posição e o próximo passo; à direita, as exceções. */
export function FaixaDaMedicao({ passo, selo, detalhe, children }: { passo: string; selo?: string | null; detalhe?: string | null; children?: React.ReactNode }) {
  return (
    // o nome do passo nao e' titulo: o painel do passo, logo abaixo, ja' tem o dele
    <section className="ta-cartao ta-medp__faixa" aria-label="Passo da vez">
      <div className="ta-medp__faixa-dados">
        <div className="ta-medp__faixa-passo">
          <p className="ta-medp__faixa-nome">{passo}</p>
          {selo && <SeloTa tom="info" pequeno>{selo}</SeloTa>}
        </div>
        {detalhe && <><span className="ta-medp__risco" aria-hidden="true" /><p className="ta-medp__faixa-comp">{detalhe}</p></>}
      </div>
      {children && <div className="ta-medp__faixa-acoes">{children}</div>}
    </section>
  );
}

/** O aviso da página (o "Warning Alert" da referência): o título, a frase e o ato que o resolve. Só existe com o estado. */
export function AvisoTa({ titulo, children, acoes, nivel = "atencao" }: { titulo?: string; children: React.ReactNode; acoes?: React.ReactNode; nivel?: "atencao" | "critico" }) {
  return (
    <div className={`ta-aviso ta-aviso--${nivel}`} role={nivel === "critico" ? "alert" : "status"}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path fillRule="evenodd" clipRule="evenodd" d="M12 2.5a9.5 9.5 0 100 19 9.5 9.5 0 000-19zM11 8a1 1 0 112 0v4.5a1 1 0 11-2 0V8zm1 7a1.1 1.1 0 100 2.2 1.1 1.1 0 000-2.2z" /></svg>
      {titulo && <p className="ta-aviso__titulo">{titulo}</p>}
      {/* o nivel se le antes da frase, como na caixa de aviso da identidade antiga */}
      <p className="ta-aviso__texto"><span className="sr-only">{nivel === "critico" ? "Crítico: " : "Atenção: "}</span>{children}</p>
      {acoes && <div className="ta-aviso__acoes">{acoes}</div>}
    </div>
  );
}

/** As abas dos passos (a "Line Variant" da referência): o nome, com o visto verde no passo feito. A data do passo feito
 *  fica na Linha do tempo e no nome lido ("Passo 1: Planilha e carta, feito em 05/11"). O passo futuro não abre;
 *  o Pagamento, quando existe, é o último, só para leitura. `abre` diz o passo futuro que abre mesmo assim (a metade
 *  pronta do par, que espera a outra no Envio da nota). */
export function PassosTa({ passos, atual, vendo, datas, espera = false, abre, aoIr }: {
  passos: number[]; atual: number; vendo: number; datas: Record<number, string | null>; espera?: boolean; abre?: number | null;
  aoIr: (n: number) => void;
}) {
  return (
    <nav className="ta-medp__passos" aria-label="Passos da medição">
      <ol>
        {passos.map((n, i) => {
          const nome = PASSOS[n - 1];
          const s = situacaoDoPasso(n, atual);
          const data = s === "feito" ? datas[n] ?? null : null;
          const naoFeito = atual === 0 && !data;
          const parada = espera && s === "atual";
          const fechado = s === "futuro" && n !== abre;
          const classes = [`ta-medp__passo--${parada ? "espera" : naoFeito ? "encerrado" : s}`];
          if (n === vendo) classes.push("ta-medp__passo--aberto");
          if (n === 6) classes.push("ta-medp__passo--leitura");
          return (
            <li key={n} className={classes.join(" ")} aria-current={s === "atual" ? "step" : undefined}>
              <button type="button" disabled={fechado} aria-pressed={n === vendo}
                aria-label={`Passo ${i + 1}: ${nome}${data ? `, feito em ${data}` : ""}${parada ? " · em espera" : ""}`}
                onClick={() => aoIr(n)}>
                {s === "feito" && !naoFeito && <IconeTa nome="feito" className="ta-medp__visto" />}
                <span className="ta-medp__passo-nome">{nome}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** "Você está vendo Planilha e carta, passo já feito · Voltar ao passo atual". */
export function DeVolta({ vendo, atual, aoVoltar }: { vendo: number; atual: number; aoVoltar: () => void }) {
  if (atual === 0 || vendo === Math.min(atual, 6)) return null;
  const feito = situacaoDoPasso(vendo, atual) === "feito";
  return (
    <div className="ta-medp__de-volta">
      <span>Você está vendo {PASSOS[vendo - 1]}{feito ? ", passo já feito" : ""}.</span>
      <button type="button" onClick={aoVoltar}>Voltar ao passo atual</button>
    </div>
  );
}

/** O Resumo: período, pedido, aprovado e o processo do SIGA (que leva ao histórico dele). O resto já está no título. */
export function ResumoTa({ periodo, pedido, aprovado, processo, editarPedido, base }: {
  periodo: { inicio: string | null; fim: string | null }; pedido: number | null; aprovado: number | null;
  processo: { id: number; numero: string } | { id: null; numero: string } | null; editarPedido?: React.ReactNode;
  /** a base dos valores, so' em consorcio (`baseDosValores`): entra uma vez, sob o titulo */
  base?: string | null;
}) {
  const traco = <span className="ta-medp__traco">—</span>;
  const dia = (iso: string | null) => (iso ? fmtDataPura(iso.slice(0, 10)) : null);
  const ini = dia(periodo.inicio), fim = dia(periodo.fim);
  // "01/10 a 31/10/2026": o ano só no fim quando os dois estão no mesmo ano
  const texto = ini && fim ? `${ini.slice(6) === fim.slice(6) ? ini.slice(0, 5) : ini} a ${fim}` : null;
  return (
    <section className="ta-cartao ta-medp__lado-cartao" aria-labelledby="ta-medp-resumo">
      <h2 className="ta-medp__cartao-titulo" id="ta-medp-resumo">Resumo</h2>
      {base && <p className="ta-medp__vazio">{base}</p>}
      <dl className="ta-medp__pares">
        <div><dt>Período</dt><dd>{texto ?? traco}</dd></div>
        <div><dt>Pedido</dt><dd>{pedido === null ? traco : brl(pedido)}{editarPedido}</dd></div>
        <div><dt>Aprovado</dt><dd>{aprovado === null ? traco : brl(aprovado)}</dd></div>
        <div><dt>Processo SIGA</dt><dd>{!processo ? traco
          : processo.id !== null ? <Link para={{ tela: "siga" }} busca={{ processo: String(processo.id) }}>{processo.numero}</Link> : processo.numero}</dd></div>
      </dl>
    </section>
  );
}

const ICONE_DO_EVENTO: [RegExp, string][] = [
  [/SIGA|processo/i, "M4 4h16v16H4z M4 9h16 M9 9v11"],
  [/enviad|envio|e-mail|protocol/i, "M21 3L3 10l7 3 3 7z M10 13l5-5"],
  [/planilha|espelho|nota|boletim/i, "M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"],
];

/** A Linha do tempo (o "Order History" da referência), do mais recente para o mais antigo. */
export function LinhaDoTempoTa({ eventos }: { eventos: Evento[] }) {
  return (
    <section className="ta-cartao ta-medp__lado-cartao" aria-labelledby="ta-medp-tempo">
      <h2 className="ta-medp__cartao-titulo" id="ta-medp-tempo">Linha do tempo</h2>
      {eventos.length === 0 ? <p className="ta-medp__vazio">Nada registrado ainda.</p> : (
        <ol className="ta-tempo">
          {[...eventos].reverse().map((e, i) => {
            const d = ICONE_DO_EVENTO.find(([re]) => re.test(e.texto))?.[1] ?? "M12 21a9 9 0 100-18 9 9 0 000 18z M8.5 12l2.5 2.5 4.5-5";
            const comHora = e.data.length > 10;
            return (
              <li key={i}>
                <div className="ta-tempo__marca"><div className="ta-tempo__bola"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg></span></div><div className="ta-tempo__fio" /></div>
                <div className="ta-tempo__texto">
                  <div className="ta-tempo__linha"><p className="ta-tempo__evento">{semRSOrfao(e.texto)}</p>
                    <time dateTime={e.data}>{comHora ? fmtDataHora(e.data).slice(0, 10) : fmtDataPura(e.data)}</time></div>
                  {(comHora || e.href) && (
                    <div className="ta-tempo__linha">
                      <p className="ta-tempo__detalhe">{e.href && <a href={e.href} target="_blank" rel="noopener noreferrer">Ver o boletim</a>}</p>
                      {comHora && <span>{fmtHora(e.data)}</span>}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

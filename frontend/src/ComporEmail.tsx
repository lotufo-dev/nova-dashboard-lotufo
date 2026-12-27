import { useRascunho } from "./rascunho";
import { useCedoParaMandar } from "./tempoDeVer";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { api } from "./api";
import CaixaAviso from "./CaixaAviso";
import { campoComSolto, NADA_SOLTO, recolherSoltos, useDestinatarios, type Campo, type Contato, type Solto } from "./destinatarios";
import EditorCorpo from "./EditorCorpo";
import ErroCampo from "./ErroCampo";
import { fmtTamanho as tamanho } from "./formato";
import { Link } from "./Link";

// Busca que nunca derruba a tela: sem resposta (servidor antigo, teste), a janela abre do mesmo jeito.
function buscar<T>(caminho: string): Promise<T> {
  return Promise.resolve().then(() => api<T>(caminho));
}

// Envio de e-mail como no Outlook (pedido do dono em 2026-09-25): "De:" com a conta Microsoft,
// destinatarios em etiquetas com sugestao enquanto digita, botao "Para" que abre "Adicionar Destinatarios",
// Cc e Cco, "Adicionar um assunto", anexos em cartoes e a assinatura de quem envia no fim do corpo.
// Sugestoes: GET /api/correio/contatos (so' o que a dashboard conhece).

export type Mensagem = { para: string[]; copia: string[]; cco: string[]; assunto: string; corpo: string };
const ROTULO: Record<Campo, string> = { para: "Para", copia: "Cc", cco: "Cco" };
/** O nome do campo no aviso do que ficou como a pessoa escreveu. */
const NO_AVISO: Record<keyof Mensagem, string> = { ...ROTULO, assunto: "assunto", corpo: "texto" };
const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const CORES = ["var(--cor-papel-escuro)"];   // o avatar da fundacao e' um so' tom neutro (#719)

function iniciais(c: Contato): string {
  const base = (c.nome || c.email.split("@")[0]).replace(/[^A-Za-zÀ-ÿ ]/g, " ").trim();
  const partes = base.split(/\s+/).filter(Boolean);
  return ((partes[0]?.[0] ?? "?") + (partes.length > 1 ? partes[partes.length - 1][0] : "")).toUpperCase();
}

function Avatar({ c }: { c: Contato }) {
  const cor = CORES[[...c.email].reduce((s, ch) => s + ch.charCodeAt(0), 0) % CORES.length];
  return <span className="ol-avatar" style={{ background: cor }} aria-hidden="true">{iniciais(c)}</span>;
}

const IconePessoa = () => (
  <svg className="ol-chip__icone" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);
const IconeFechar = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);


function Destinatarios({ campo, valor, nomes, aoMudar, solto, aoDigitar, aoAbrirCatalogo, direita, idCampo, erro, ta = false }: {
  campo: Campo; valor: string[]; nomes: Map<string, string | null>;
  aoMudar: (v: string[]) => void; solto: Solto; aoDigitar: (s: Solto) => void; aoAbrirCatalogo: () => void; direita?: React.ReactNode;
  idCampo: string; erro?: string;     // `erro`: a recusa do clique em Enviar, mostrada logo abaixo do campo
  /** issue #925: a linha da caixa de e-mail da identidade TA (o passo Envio da nota); a mesma logica, outras classes */
  ta?: boolean;
}) {
  const k = (nome: string) => `${ta ? "ta-env-" : "ol-"}${nome}`;
  const { entrada, escrever, sugestoes, ativa, escolher, teclas, colar, entrar, sair, corrigir, tirar, tirarRecusado, erro: erroTexto } =
    useDestinatarios({ valor, aoMudar, solto, aoDigitar });
  const erroCampo = erroTexto ?? erro;
  const lista = useId();          // liga o campo (combobox) a' lista de sugestoes para o leitor de tela

  return (
    <div className={k("linha")}>
      <button type="button" className={k("rotulo")} onClick={aoAbrirCatalogo}
        title={`Escolher destinatários (${ROTULO[campo]})`}>{ROTULO[campo]}</button>
      <div className={k("coluna")}>
      <div className={k("campo")} onClick={() => entrada.current?.focus()}>
        {valor.map(e => (
          <span className={k("chip")} key={e} title={e}>
            {!ta && <IconePessoa />}
            <span className={k("chip__nome")}>{nomes.get(e) || e}</span>
            <button type="button" aria-label={`Remover ${nomes.get(e) || e}`}
              onClick={ev => { ev.stopPropagation(); tirar(e); }}><IconeFechar /></button>
          </span>
        ))}
        {/* o texto que nao entrou: o clique nele o devolve ao campo para corrigir */}
        {solto.recusados.map(r => (
          <span className={`${k("chip")} ${k("chip--recusada")}`} key={r} title={r}>
            <button type="button" className={`${k("chip__nome")} ${k("chip__corrigir")}`} aria-label={`Corrigir ${r}`}
              onClick={ev => { ev.stopPropagation(); corrigir(r); }}>{r}</button>
            <button type="button" aria-label={`Remover ${r}`}
              onClick={ev => { ev.stopPropagation(); tirarRecusado(r); }}><IconeFechar /></button>
          </span>
        ))}
        <input ref={entrada} id={idCampo} className={k("entrada")} value={solto.texto} aria-label={`${ROTULO[campo]}: digite um nome ou e-mail`}
          aria-invalid={erroCampo ? true : undefined} aria-describedby={erroCampo ? `${idCampo}-erro` : undefined}
          role="combobox" aria-autocomplete="list" aria-expanded={sugestoes.length > 0} aria-controls={lista}
          aria-activedescendant={sugestoes[ativa] ? `${lista}-${ativa}` : undefined}
          autoComplete="off" spellCheck={false}
          onChange={e => escrever(e.target.value)} onKeyDown={teclas} onPaste={colar} onFocus={entrar} onBlur={sair} />
        {direita && <span className={k("campo__direita")}>{direita}</span>}
      </div>
      {/* a lista vem depois do aviso e abre embaixo dele, e nao por cima */}
      <ErroCampo id={`${idCampo}-erro`} erro={erroCampo} />
      {sugestoes.length > 0 && (
        <ul className={k("sugestoes")} role="listbox" id={lista} aria-label={`Sugestões para ${ROTULO[campo]}`}>
          {sugestoes.map((c, i) => (
            <li key={c.email} id={`${lista}-${i}`} role="option" aria-selected={i === ativa} className={`${k("sugestao")}${i === ativa ? ` ${k("sugestao--ativa")}` : ""}`}
              onMouseDown={ev => { ev.preventDefault(); escolher(c); }}>
              <Avatar c={c} />
              <span className={k("sugestao__texto")}><span className={k("sugestao__nome")}>{c.nome || c.email}</span>
                <span className={k("sugestao__email")}>{c.email}</span></span>
            </li>
          ))}
        </ul>
      )}
      </div>
    </div>
  );
}

function Catalogo({ campo, inicial, aoSalvar, aoCancelar }: {
  campo: Campo; inicial: string[]; aoSalvar: (v: string[]) => void; aoCancelar: () => void;
}) {
  const [busca, setBusca] = useState("");
  const [lista, setLista] = useState<Contato[] | null>(null);
  const [escolhidos, setEscolhidos] = useState<string[]>(inicial);
  const [nomes, setNomes] = useState<Map<string, string | null>>(new Map());

  useEffect(() => {
    let vivo = true;
    const t = setTimeout(() => {
      buscar<Contato[]>(`/api/correio/contatos?todos=true&q=${encodeURIComponent(busca.trim())}`)
        .then(l => { if (vivo) { setLista(l); setNomes(n => new Map([...n, ...l.map(c => [c.email, c.nome] as const)])); } })
        .catch(() => { if (vivo) setLista([]); });
    }, 200);
    return () => { vivo = false; clearTimeout(t); };
  }, [busca]);

  const alternar = (e: string) => setEscolhidos(v => v.includes(e) ? v.filter(x => x !== e) : [...v, e]);

  // Janela modal de verdade para o teclado: Escape fecha, o Tab da' a volta dentro dela e, ao fechar,
  // o foco volta ao botao Para/Cc/Cco que a abriu (sem isto ele caia no <body>).
  const caixa = useRef<HTMLDivElement>(null);
  // Capturado no PRIMEIRO render: num efeito, o `autoFocus` da busca ja' teria roubado o foco e o
  // "anterior" seria o proprio campo, que sai da pagina junto com a janela. A devolucao mora nos
  // comandos de fechar, e nao no cleanup de um efeito: no StrictMode do dev o efeito desmonta e
  // remonta ao abrir, e o cleanup devolveria o foco com a janela ainda aberta.
  const [antes] = useState(() => document.activeElement as HTMLElement | null);
  const cancelar = () => { aoCancelar(); antes?.focus(); };
  const salvar = () => { aoSalvar(escolhidos); antes?.focus(); };
  function teclas(ev: React.KeyboardEvent<HTMLDivElement>) {
    if (ev.key === "Escape") { ev.stopPropagation(); cancelar(); return; }
    if (ev.key !== "Tab") return;
    const focaveis = caixa.current?.querySelectorAll<HTMLElement>("button, input, [tabindex]:not([tabindex='-1'])");
    if (!focaveis || focaveis.length === 0) return;
    const primeiro = focaveis[0], ultimo = focaveis[focaveis.length - 1];
    if (ev.shiftKey && document.activeElement === primeiro) { ev.preventDefault(); ultimo.focus(); }
    else if (!ev.shiftKey && document.activeElement === ultimo) { ev.preventDefault(); primeiro.focus(); }
  }

  return (
    <div className="ol-modal-fundo" role="presentation" onMouseDown={cancelar}>
      <div ref={caixa} className="ol-modal" role="dialog" aria-modal="true" aria-label="Adicionar Destinatários"
        onMouseDown={ev => ev.stopPropagation()} onKeyDown={teclas}>
        <div className="ol-modal__cabeca">
          <span>Adicionar Destinatários</span>
          <button type="button" className="ol-icone" aria-label="Fechar" onClick={cancelar}><IconeFechar /></button>
        </div>
        <div className="ol-modal__corpo">
          <input className="ol-busca" type="search" autoFocus placeholder="Pesquisar contatos…" aria-label="Pesquisar contatos"
            autoComplete="off" spellCheck={false} value={busca} onChange={e => setBusca(e.target.value)} />
          <div className="ol-tabela-wrap">
            <table className="ol-tabela">
              <thead><tr><th aria-label="Escolher" /><th>Nome</th><th>Email</th></tr></thead>
              <tbody>
                {lista === null && <tr><td colSpan={3} className="ol-vazio">Carregando…</td></tr>}
                {lista?.length === 0 && <tr><td colSpan={3} className="ol-vazio">Nenhum resultado correspondente</td></tr>}
                {lista?.map(c => (
                  <tr key={c.email} onClick={() => alternar(c.email)}>
                    <td><input type="checkbox" checked={escolhidos.includes(c.email)} onChange={() => alternar(c.email)}
                      onClick={ev => ev.stopPropagation()} aria-label={`Escolher ${c.nome || c.email}`} /></td>
                    <td><span className="ol-pessoa"><Avatar c={c} /><span><span className="ol-sugestao__nome">{c.nome || c.email}</span>
                      <span className="ol-sugestao__email">{c.email}</span></span></span></td>
                    <td>{c.email}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ol-escolhidos">
            <span className="ol-escolhidos__rotulo">{ROTULO[campo]}</span>
            <div>{escolhidos.map(e => (
              <span className="ol-chip" key={e} title={e}><IconePessoa /><span className="ol-chip__nome">{nomes.get(e) || e}</span>
                <button type="button" aria-label={`Remover ${e}`} onClick={() => alternar(e)}><IconeFechar /></button></span>
            ))}</div>
          </div>
        </div>
        <div className="ol-modal__rodape">
          <button type="button" className="ol-enviar" onClick={salvar}>Salvar</button>
          <button type="button" className="ol-botao" onClick={cancelar}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}

// `bloqueado`: o envio nao pode sair nem tentado (o motivo esta' na tela de quem abriu). O que falta preencher nao
// bloqueia o botao: o clique mostra o erro junto do campo (issue #11); `validarAntes` e' a parte de quem abriu
// (ex.: a justificativa que fica acima do e-mail) -- mostra o proprio erro e devolve false se nao pode enviar.
// `acompanha`: quem abriu troca o `inicial` com o e-mail na tela (o oficio mudou, e a previa se releu). O campo em que a
// pessoa nao mexeu passa ao de agora; o que ela escreveu fica, e um aviso diz quais conferir. Sem ele, `inicial` so' vale ao abrir.
// `aoMexer`: avisa quem abriu se o e-mail difere do que abriu (ex.: para avisar antes de uma acao que remonta o e-mail).
export default function ComporEmail({ inicial, anexos, ocupado, bloqueado, antes, aoEnviar, aoDescartar, validarAntes, rotuloEnviar = "Enviar", aoMexer, acompanha, ta }: {
  inicial: Mensagem; anexos: { nome: string; tamanho?: number }[]; ocupado: boolean; bloqueado?: boolean;
  antes?: React.ReactNode; aoEnviar: (m: Mensagem) => void; aoDescartar: () => void; validarAntes?: () => boolean;
  rotuloEnviar?: string; aoMexer?: (mexido: boolean) => void; acompanha?: boolean;
  /** issue #925: a caixa de e-mail da identidade TA (passo Envio da nota). Os anexos ficam fora dela (o cartao ao
   *  lado); `depois` entra acima do rodape (a justificativa) e `acoes` recebe o `enviar` e desenha os botoes do rodape. */
  ta?: { depois?: React.ReactNode; acoes: (enviar: () => void) => React.ReactNode };
}) {
  const base = useId();
  const [tentou, setTentou] = useState(false);
  const [m, setM] = useState<Mensagem>(inicial);
  const [soltos, setSoltos] = useState(NADA_SOLTO);      // o que esta' escrito e ainda nao virou destinatario
  const solto = campoComSolto(soltos);
  const mexido = !!solto || !igual(m, inicial);
  // o texto com que o editor do corpo (que nao e' controlado) abriu: trocar o `inicial` dele apagaria o que se escreveu
  const [versaoCorpo, setVersaoCorpo] = useState(0);
  const [corpoAberto, setCorpoAberto] = useState(inicial.corpo);
  const [mantido, setMantido] = useState<Partial<Mensagem>>({});
  const lido = useRef(inicial);
  useEffect(() => {
    const antes = lido.current;
    lido.current = inicial;
    if (!acompanha || igual(antes, inicial)) return;
    const mudou = (Object.keys(inicial) as (keyof Mensagem)[]).filter(k => !igual(antes[k], inicial[k]) && !igual(m[k], inicial[k]));
    const daPessoa = mudou.filter(k => !igual(m[k], antes[k]));
    const de = (origem: Mensagem, campos: (keyof Mensagem)[]) => Object.fromEntries(campos.map(k => [k, origem[k]]));
    const troca = mudou.filter(k => !daPessoa.includes(k));
    setM(x => ({ ...x, ...de(inicial, troca) }));
    if (troca.includes("corpo")) { setCorpoAberto(inicial.corpo); setVersaoCorpo(v => v + 1); }
    setMantido(x => ({ ...x, ...de(m, daPessoa) }));
  }, [acompanha, inicial, m]);
  const aConferir = (Object.keys(mantido) as (keyof Mensagem)[]).filter(k => igual(m[k], mantido[k])).map(k => NO_AVISO[k]);
  const [comCco, setComCco] = useState(inicial.cco.length > 0);
  const [catalogo, setCatalogo] = useState<Campo | null>(null);
  const [remetente, setRemetente] = useState<string | null>(null);
  const [nomes, setNomes] = useState<Map<string, string | null>>(new Map());
  const [assinatura, setAssinatura] = useState<"carregando" | "sim" | "nao">("carregando");
  const versao = useMemo(() => Date.now(), []);
  useRascunho(mexido);   // e-mail editado e ainda nao enviado

  useEffect(() => {
    buscar<{ remetente: string | null }>("/api/correio/remetente").then(r => setRemetente(r.remetente)).catch(() => setRemetente(null));
    buscar<Contato[]>("/api/correio/contatos?todos=true")
      .then(l => setNomes(new Map(l.map(c => [c.email, c.nome] as const)))).catch(() => {});
  }, []);

  const erroPara = tentou && m.para.length === 0 ? "Informe ao menos um destinatário." : undefined;
  const erroAssunto = tentou && !m.assunto.trim() ? "Informe o assunto." : undefined;

  const recolher = () => {
    const r = recolherSoltos(m, soltos);
    setM(r.m); setSoltos(r.soltos);
    return r;
  };
  const cedo = useCedoParaMandar(JSON.stringify([inicial, anexos]));       // a caixa abre no lugar do botao que a pediu
  function enviar() {
    if (cedo) return;
    setTentou(true);
    const { m: lido, soltos: sobrou } = recolher();
    const falta = campoComSolto(sobrou);
    const deFora = validarAntes ? validarAntes() : true;
    if (!deFora) return;          // quem abriu ja' mostrou o erro dele e levou o foco (o campo fica acima do e-mail)
    if (falta) document.getElementById(`${base}-${falta}`)?.focus();      // o aviso ja' diz o que nao entrou
    else if (lido.para.length === 0) document.getElementById(`${base}-para`)?.focus();
    else if (!m.assunto.trim()) document.getElementById(`${base}-assunto`)?.focus();
    else aoEnviar(lido);
  }

  // issue #28: descartar o que a pessoa escreveu pede confirmacao; sem nada mudado desde que abriu, nao ha' o
  // que perder e fecha direto. Confirmado, o e-mail volta ao que abriu (quem esta' embutido nao fecha a janela).
  const [confirmarDescarte, setConfirmarDescarte] = useState(false);
  const avisarMexido = useRef(aoMexer);
  useEffect(() => { avisarMexido.current = aoMexer; });
  useEffect(() => { avisarMexido.current?.(mexido); }, [mexido]);
  function descartar() {
    if (!mexido) aoDescartar();
    else setConfirmarDescarte(true);
  }
  function confirmarDescartar() {
    // flushSync: o e-mail volta ao que abriu e solta a marca de rascunho ANTES de quem abriu navegar; senao o
    // roteador ainda o veria sujo e perguntaria de novo o que a pessoa acabou de confirmar.
    flushSync(() => {
      setConfirmarDescarte(false);
      setM(inicial); setSoltos(NADA_SOLTO); setComCco(inicial.cco.length > 0); setTentou(false);
      setMantido({}); setCorpoAberto(inicial.corpo);
      setVersaoCorpo(v => v + 1);          // o editor do corpo nao e' controlado: remonta com o texto do inicio
    });
    aoDescartar();
  }

  const campo = (c: Campo, direita?: React.ReactNode) => (
    <Destinatarios campo={c} valor={m[c]} nomes={nomes} aoMudar={v => setM(x => ({ ...x, [c]: v }))}
      solto={soltos[c]} aoDigitar={s => setSoltos(x => ({ ...x, [c]: s }))} ta={!!ta}
      aoAbrirCatalogo={() => { recolher(); setCatalogo(c); }} direita={direita} idCampo={`${base}-${c}`} erro={c === "para" ? erroPara : undefined} />
  );
  const lixeira = (classe: string) => (
    <button type="button" className={classe} disabled={ocupado} onClick={descartar} title="Descartar" aria-label="Descartar">
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path fill="currentColor"
        d="M8.5 4h3a1.5 1.5 0 0 0-3 0Zm-1 0a2.5 2.5 0 0 1 5 0h5a.5.5 0 0 1 0 1h-1.05l-1.2 10.34A3 3 0 0 1 12.27 18H7.73a3 3 0 0 1-2.98-2.66L3.55 5H2.5a.5.5 0 0 1 0-1h5ZM5.74 15.23A2 2 0 0 0 7.73 17h4.54a2 2 0 0 0 1.99-1.77L15.44 5H4.56l1.18 10.23Z" /></svg>
    </button>
  );
  // o catalogo de destinatarios fica como hoje (identidade antiga): na TA abre fora da raiz `.ta`, como manda a regra
  const janelaCatalogo = catalogo && (
    <Catalogo campo={catalogo} inicial={m[catalogo]}
      aoSalvar={v => { setM({ ...m, [catalogo]: v }); setCatalogo(null); }} aoCancelar={() => setCatalogo(null)} />
  );

  if (ta) {
    return (
      <div className="ta-env-caixa">
        {antes}
        {campo("para", !comCco && <button type="button" className="ta-env-cco" onClick={() => setComCco(true)}>Cco</button>)}
        {campo("copia")}
        {comCco && campo("cco")}
        <div className="ta-env-linha ta-env-linha--assunto">
          <span className="ta-env-rotulo ta-env-rotulo--texto" aria-hidden="true">Assunto</span>
          <textarea id={`${base}-assunto`} rows={1} value={m.assunto} maxLength={300} placeholder="Adicionar um assunto…" aria-label="Assunto"
            aria-invalid={erroAssunto ? true : undefined} aria-describedby={erroAssunto ? `${base}-assunto-erro` : undefined}
            onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
            onChange={e => setM({ ...m, assunto: e.target.value.replace(/[\r\n]+/g, " ") })} />
        </div>
        <ErroCampo id={`${base}-assunto-erro`} erro={erroAssunto} />
        {/* o editor com a barra de formatacao continua o da identidade antiga, na ilha dela */}
        <div className="ta-env-corpo ta-legado">
          <EditorCorpo key={versaoCorpo} inicial={inicial.corpo} aoMudar={corpo => setM(x => ({ ...x, corpo }))} />
        </div>
        <div className="ta-env-assinatura">
          {assinatura !== "nao" && (
            <img src={`/api/correio/assinatura?v=${versao}`} loading="lazy" decoding="async" alt="Sua assinatura"
              onLoad={() => setAssinatura("sim")} onError={() => setAssinatura("nao")} />
          )}
          {assinatura === "nao" && <p>Sem assinatura: cadastre a sua em <Link para={{ tela: "conta" }} secao="assinatura">Minha conta</Link>.</p>}
        </div>
        {confirmarDescarte && (
          <div className="ta-env-descarte" role="group" aria-label="Confirmar o descarte">
            <span aria-live="polite">Descartar o que foi escrito neste e-mail? O texto não fica guardado.</span>
            <div className="ta-botoes">
              <button type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq ta-env-perigo" onClick={confirmarDescartar}>Descartar o e-mail</button>
              <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" autoFocus onClick={() => setConfirmarDescarte(false)}>Continuar escrevendo</button>
            </div>
          </div>
        )}
        {ta.depois}
        <div className="ta-env-pe">
          <span className="ta-env-de">De: {remetente ?? "sua conta Microsoft"}</span>
          <div className="ta-env-pe__acoes">
            {lixeira("ta-env-lixo")}
            {ta.acoes(enviar)}
          </div>
        </div>
        {janelaCatalogo && createPortal(janelaCatalogo, document.body)}
      </div>
    );
  }

  return (
    <div className="ol-janela">
      {antes}
      {aConferir.length > 0 && <CaixaAviso nivel="atencao" role="status">O e-mail sugerido mudou. Confira o que ficou como você escreveu: {aConferir.join(", ")}.</CaixaAviso>}
      <div className="ol-topo">
        <button type="button" className="ol-enviar" disabled={ocupado || bloqueado || cedo} onClick={enviar}>
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor"
            d="M2.2 2.3a.5.5 0 0 1 .6-.1l15 7.5a.5.5 0 0 1 0 .9l-15 7.5a.5.5 0 0 1-.7-.6L4.4 10 2.1 2.9a.5.5 0 0 1 .1-.6ZM5.3 10.5l-1.9 5.6L16.4 10 3.4 3.9l1.9 5.6H11a.5.5 0 0 1 0 1H5.3Z" /></svg>
          {ocupado ? "Enviando…" : rotuloEnviar}
        </button>
        <span className="ol-de">De: {remetente ?? "sua conta Microsoft"}</span>
        {lixeira("ol-icone ol-descartar")}
      </div>
      {confirmarDescarte && (
        <div className="ol-confirmar" role="group" aria-label="Confirmar o descarte">
          <span aria-live="polite">Descartar o que foi escrito neste e-mail? O texto não fica guardado.</span>
          <button type="button" className="btn btn--pequeno btn--destrutivo" onClick={confirmarDescartar}>
            Descartar o e-mail
          </button>
          <button type="button" className="btn btn--pequeno" autoFocus onClick={() => setConfirmarDescarte(false)}>Continuar escrevendo</button>
        </div>
      )}
      {campo("para", !comCco && <button type="button" className="ol-cco" onClick={() => setComCco(true)}>Cco</button>)}
      {campo("copia")}
      {comCco && campo("cco")}
      <div className="ol-assunto">
        {/* o nome do campo a' vista so' na pagina da medicao (#722); o campo ja' se chama "Assunto" para o leitor de tela */}
        <span className="ol-assunto__rotulo" aria-hidden="true">Assunto</span>
        {/* area de texto de uma linha que cresce com o texto (#779): o assunto longo quebra em duas linhas em vez de
            esconder o fim, onde fica o numero do oficio. O assunto continua sendo uma linha so': quebra digitada ou
            colada vira espaco. */}
        <textarea id={`${base}-assunto`} rows={1} value={m.assunto} maxLength={300} placeholder="Adicionar um assunto…" aria-label="Assunto"
          aria-invalid={erroAssunto ? true : undefined} aria-describedby={erroAssunto ? `${base}-assunto-erro` : undefined}
          onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
          onChange={e => setM({ ...m, assunto: e.target.value.replace(/[\r\n]+/g, " ") })} />
        <ErroCampo id={`${base}-assunto-erro`} erro={erroAssunto} />
      </div>
      {anexos.length > 0 && (
        <ul className="ol-anexos" aria-label="Anexos">
          {anexos.map(a => (
            <li className="ol-anexo" key={a.nome} title={a.nome}>
              <span className={`ol-anexo__tipo ol-anexo__tipo--${a.nome.split(".").pop()?.toLowerCase()}`} aria-hidden="true">
                {a.nome.split(".").pop()?.toUpperCase()}</span>
              <span className="ol-anexo__texto"><span className="ol-anexo__nome">{a.nome}</span>
                {a.tamanho !== undefined && <span className="ol-anexo__tamanho">{tamanho(a.tamanho)}</span>}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="ol-corpo">
        <EditorCorpo key={versaoCorpo} inicial={acompanha ? corpoAberto : inicial.corpo} aoMudar={corpo => setM(x => ({ ...x, corpo }))} />
        <div className="ol-assinatura">
          {assinatura !== "nao" && (
            <img src={`/api/correio/assinatura?v=${versao}`} loading="lazy" decoding="async" alt="Sua assinatura"
              onLoad={() => setAssinatura("sim")} onError={() => setAssinatura("nao")} />
          )}
          {assinatura === "nao" && (
            <p className="ol-sem-assinatura">Sem assinatura: cadastre a sua em <Link para={{ tela: "conta" }} secao="assinatura">Minha conta</Link>.</p>
          )}
        </div>
      </div>
      {janelaCatalogo}
    </div>
  );
}

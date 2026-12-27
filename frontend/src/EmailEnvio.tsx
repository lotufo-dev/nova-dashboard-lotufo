import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { api } from "./api";
import { campoComSolto, NADA_SOLTO, recolherSoltos, useDestinatarios, type Campo, type Contato, type Solto, type Soltos } from "./destinatarios";
import { SEM_IMAGEM, useCorpoColado } from "./corpoColado";
import { comSugestao, igual, linksQueFicaram, linksTirados, somarEscritos, trocarLinhas } from "./emailSugerido";
import { limparHtml, textoParaHtml } from "./htmlEmail";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { Botao, MensagemCampo } from "./medicaoKit";
import { esquecerRascunho, guardarRascunho, rascunhoGuardado, rascunhosGuardados, useRascunho } from "./rascunho";

// O e-mail montado do passo Envio da nota, no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js, emailMontado):
// o cartao de mensagem com as linhas Para, Cc, Cco e Assunto, a barra de formatacao, o corpo editavel, a assinatura de
// quem envia e o "De:". A mesma logica do ComporEmail (identidade antiga, que outras telas ainda usam): destinatario em
// ficha com sugestao enquanto digita (GET /api/correio/contatos), o corpo que sai em texto enquanto ninguem mexe e em
// HTML (a lista fechada do servidor, backend/app/html_email.py) depois de mexido, o descarte que pede confirmacao e o
// rascunho marcado enquanto o e-mail difere do que abriu. `lido`: o mesmo cartao sem editor (diretoria).

export type Mensagem = { para: string[]; copia: string[]; cco: string[]; assunto: string; corpo: string };
const ROTULO: Record<Campo, string> = { para: "Para", copia: "Cc", cco: "Cco" };
// as tags que o servidor reconhece como corpo vindo do editor (backend/app/html_email.py, `_TAG`)
const TAG_DO_EDITOR = /<\/?(div|p|br|b|strong|i|em|u|s|strike|span|font|ul|ol|li)(\s[^<>]*)?\/?>/i;

/** O corpo como esta' no editor. O servidor so' trata como HTML o que tem alguma tag dele; texto sem tag vai embrulhado num <div>. */
const corpoDo = (editor: HTMLElement) => (TAG_DO_EDITOR.test(editor.innerHTML) ? editor.innerHTML : `<div>${editor.innerHTML}</div>`);

// busca que nunca derruba a tela: sem resposta (servidor antigo, teste), o e-mail abre do mesmo jeito
function buscar<T>(caminho: string): Promise<T> {
  return Promise.resolve().then(() => api<T>(caminho));
}

function Linha({ rotulo, id, children }: { rotulo: string; id?: string; children: ReactNode }) {
  return (
    <div className="medicao-email__linha">
      {id ? <label className="medicao-email__rotulo" htmlFor={id}>{rotulo}</label> : <span className="medicao-email__rotulo">{rotulo}</span>}
      <div className="medicao-email__valor">{children}</div>
    </div>
  );
}

function Ficha({ texto, titulo, aoTirar }: { texto: string; titulo: string; aoTirar?: () => void }) {
  return (
    <span className="k-chip k-chip--ficha" title={titulo}>
      <span className="k-chip__valor">{texto}</span>
      {aoTirar && (
        <button type="button" className="k-chip__tirar" aria-label={`Remover ${texto}`} onClick={aoTirar}>
          <IconeKit nome="x" className="k-icone--16" />
        </button>
      )}
    </span>
  );
}

/** O texto que nao entrou como destinatario: o clique nele o devolve ao campo para corrigir. */
function FichaRecusada({ texto, aoCorrigir, aoTirar }: { texto: string; aoCorrigir: () => void; aoTirar: () => void }) {
  return (
    <span className="k-chip k-chip--ficha medicao-envio__recusada" title={texto}>
      <IconeKit nome="erro" className="k-icone--14" />
      <button type="button" className="k-chip__valor medicao-envio__corrigir" aria-label={`Corrigir ${texto}`} onClick={aoCorrigir}>{texto}</button>
      <button type="button" className="k-chip__tirar" aria-label={`Remover ${texto}`} onClick={aoTirar}>
        <IconeKit nome="x" className="k-icone--16" />
      </button>
    </span>
  );
}

function Destinatarios({ campo, valor, nomes, aoMudar, solto, aoDigitar, id, erro, lado }: {
  campo: Campo; valor: string[]; nomes: Map<string, string | null>; aoMudar: (v: string[]) => void; id: string;
  solto: Solto; aoDigitar: (s: Solto) => void;
  erro?: string; lado?: ReactNode;
}) {
  const { entrada, escrever, sugestoes, ativa, escolher, teclas, colar, entrar, sair, corrigir, tirar, tirarRecusado, erro: erroTexto } =
    useDestinatarios({ valor, aoMudar, solto, aoDigitar });
  const lista = useId();
  const erroCampo = erroTexto ?? erro;

  return (
    <Linha rotulo={ROTULO[campo]} id={id}>
      {valor.map(e => <Ficha key={e} texto={nomes.get(e.toLowerCase()) || e} titulo={e} aoTirar={() => tirar(e)} />)}
      {solto.recusados.map(r => <FichaRecusada key={r} texto={r} aoCorrigir={() => corrigir(r)} aoTirar={() => tirarRecusado(r)} />)}
      <span className="medicao-envio__digitar">
        <input ref={entrada} id={id} className="medicao-envio__entrada" value={solto.texto} autoComplete="off" spellCheck={false}
          role="combobox" aria-autocomplete="list" aria-expanded={sugestoes.length > 0} aria-controls={lista}
          aria-activedescendant={sugestoes[ativa] ? `${lista}-${ativa}` : undefined}
          aria-invalid={erroCampo ? true : undefined} aria-describedby={erroCampo ? `${id}-erro` : undefined}
          onChange={ev => escrever(ev.target.value)} onKeyDown={teclas} onPaste={colar} onFocus={entrar} onBlur={sair} />
        <ul className="k-lista-solta" role="listbox" id={lista} aria-label={`Sugestões para ${ROTULO[campo]}`} hidden={sugestoes.length === 0}>
          {sugestoes.map((c, i) => (
            <li key={c.email} id={`${lista}-${i}`} role="option" aria-selected={i === ativa}
              className="k-lista-solta__item" onMouseDown={ev => { ev.preventDefault(); escolher(c); }}>
              <span className="k-lista-solta__texto">{c.nome || c.email}{c.nome && <span className="k-lista-solta__apoio">{c.email}</span>}</span>
            </li>
          ))}
        </ul>
      </span>
      {lado}
      {/* dentro da linha: a lista de sugestoes abre embaixo do aviso, e nao por cima dele (medicao.css) */}
      {erroCampo && <MensagemCampo id={`${id}-erro`}>{erroCampo}</MensagemCampo>}
    </Linha>
  );
}

/** A barra de formatacao: os comandos do editor (negrito, italico, sublinhado, tachado e listas), os mesmos que o servidor
 *  deixa passar. */
const FORMATOS: { cmd: string; rotulo: string; marca: ReactNode }[] = [
  { cmd: "bold", rotulo: "Negrito", marca: <b>N</b> }, { cmd: "italic", rotulo: "Itálico", marca: <i>I</i> },
  { cmd: "underline", rotulo: "Sublinhado", marca: <u>S</u> }, { cmd: "strikeThrough", rotulo: "Tachado", marca: <s>ab</s> },
  { cmd: "insertUnorderedList", rotulo: "Lista", marca: "•" }, { cmd: "insertOrderedList", rotulo: "Lista numerada", marca: "1." },
];

/** Quem envia e a assinatura, lidos uma vez (o e-mail editavel e a confirmacao do envio usam). `ligado` falso (quem so'
 *  le, como a diretoria) nao pergunta: o servidor responde 403 a quem nao envia. */
export function useRemetente(ligado = true): string | null {
  const [remetente, setRemetente] = useState<string | null>(null);
  useEffect(() => {
    if (!ligado) return;
    let vivo = true;
    buscar<{ remetente: string | null }>("/api/correio/remetente").then(r => { if (vivo) setRemetente(r?.remetente ?? null); }).catch(() => {});
    return () => { vivo = false; };
  }, [ligado]);
  return remetente;
}

/** O e-mail em leitura (diretoria, passo da vez de outro): as fichas sem o X, o assunto e o corpo, sem barra. */
export function EmailLido({ m, anexos }: { m: Pick<Mensagem, "para" | "copia" | "assunto" | "corpo"> & { cco?: string[] }; anexos?: ReactNode }) {
  // o HTML passa pela lista fechada aqui tambem: a leitura nao confia que o corpo gravado ja' veio limpo
  const html = useMemo(() => ({ __html: TAG_DO_EDITOR.test(m.corpo) ? limparHtml(m.corpo) : textoParaHtml(m.corpo) }), [m.corpo]);
  return (
    <article className="k-cartao k-mensagem medicao-email" aria-label="E-mail ao órgão">
      <div className="medicao-email__campos">
        <Linha rotulo="Para">{m.para.length ? m.para.map(e => <Ficha key={e} texto={e} titulo={e} />) : <span className="k-vazio-valor">—</span>}</Linha>
        {m.copia.length > 0 && <Linha rotulo="Cc">{m.copia.map(e => <Ficha key={e} texto={e} titulo={e} />)}</Linha>}
        {(m.cco ?? []).length > 0 && <Linha rotulo="Cco">{(m.cco ?? []).map(e => <Ficha key={e} texto={e} titulo={e} />)}</Linha>}
        <Linha rotulo="Assunto"><span className="k-texto k-texto--forte">{m.assunto}</span></Linha>
      </div>
      {/* o corpo vem do servidor em texto (a previa) ou em HTML, limpo de novo pela lista fechada (`limparHtml`) */}
      <div className="k-mensagem__corpo medicao-email__corpo" dangerouslySetInnerHTML={html} />
      <Anexos>{anexos}</Anexos>
    </article>
  );
}

/** Issue #997: os anexos dentro do e-mail (as fichas vem de quem monta). Issue #1094: depois do corpo, para o texto do
 *  e-mail ficar a' vista sem rolar mesmo com muitos anexos (o consorcio leva 4 notas, 4 .zip e 20 certidoes). */
function Anexos({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return <div className="medicao-email__anexos" role="group" aria-label="Anexos do e-mail">{children}</div>;
}

/** `mantido`: o que ficou como a pessoa escreveu quando a sugestao mudou, e o aviso pede para conferir ate' ela mexer nele.
 *  `tirados`: os links que sairam do e-mail; o que continuar escrito no texto se avisa. */
export type EmailGuardado = { m: Mensagem; soltos: Soltos; comCco: boolean; sugerido: Mensagem; mantido: Partial<Mensagem>; tirados: string[] };

/** O "Descartar" da janela do e-mail: com algo escrito, pergunta, porque ali o texto nao volta. */
export function descartarEmail(chave: string): boolean {
  if (rascunhoGuardado(chave) !== undefined && !window.confirm("Descartar o que foi escrito neste e-mail? O texto não fica guardado.")) return false;
  esquecerRascunho(chave);
  return true;
}

/** O e-mail editavel. `pe` recebe o `enviar` (que confere Para e Assunto antes) e desenha o rodape do cartao; `depois`
 *  entra entre o corpo e o rodape (a justificativa). `aoMexer` avisa se o e-mail difere do que abriu. `anexos` (issue
 *  #997): as fichas dos arquivos que o e-mail leva, depois do corpo e da assinatura (#1094). O `inicial` que muda com o e-mail
 *  aberto (outro anexo, outra nota) nao apaga nada: o que a pessoa nao tocou acompanha, o que ela escreveu fica (`emailSugerido`).
 *  `chave`: o e-mail que sai da tela (outro passo, a janela fechada) volta como a pessoa deixou; quem o envia o esquece
 *  (`esquecerRascunho`). */
export default function EmailEnvio({ chave, inicial, aoEnviar, aoMexer, depois, pe, ocupado, anexos }: {
  chave?: string; inicial: Mensagem; aoEnviar: (m: Mensagem) => void; aoMexer?: (mexido: boolean) => void; depois?: ReactNode; anexos?: ReactNode;
  pe: (enviar: () => void, descartar: ReactNode) => ReactNode; ocupado?: boolean;
}) {
  const base = useId();
  const [deAntes] = useState(() => {
    const escritos = chave ? rascunhosGuardados<EmailGuardado>(chave) : [];
    return escritos.length ? escritos.reduce(somarEscritos) : undefined;
  });
  const [m, setM] = useState<Mensagem>(deAntes?.m ?? inicial);
  const [soltos, setSoltos] = useState(deAntes?.soltos ?? NADA_SOLTO);      // o que esta' escrito e ainda nao virou destinatario
  const [comCco, setComCco] = useState(deAntes?.comCco ?? inicial.cco.length > 0);
  const [tentou, setTentou] = useState(false);
  const [nomes, setNomes] = useState<Map<string, string | null>>(new Map());
  const [assinatura, setAssinatura] = useState<"carregando" | "sim" | "nao">("carregando");
  const [versaoCorpo, setVersaoCorpo] = useState(0);
  const [confirmarDescarte, setConfirmarDescarte] = useState(false);
  const remetente = useRemetente();
  const [versao] = useState(() => Date.now());
  const editor = useRef<HTMLDivElement>(null);
  const salva = useRef<Range | null>(null);
  // o texto com que o editor abriu: ele nao e' controlado, e troca'-lo aqui apagaria o que se escreveu
  const [corpoAberto, setCorpoAberto] = useState(deAntes && deAntes.m.corpo !== deAntes.sugerido.corpo
    ? limparHtml(deAntes.m.corpo) : textoParaHtml((deAntes?.sugerido ?? inicial).corpo));
  const html = useMemo(() => ({ __html: corpoAberto }), [corpoAberto]);
  const solto = campoComSolto(soltos);
  const [sugerido, setSugerido] = useState(deAntes?.sugerido ?? inicial);
  const [mantido, setMantido] = useState<Partial<Mensagem>>(deAntes?.mantido ?? {});
  const [tirados, setTirados] = useState<string[]>(deAntes?.tirados ?? []);
  const mexido = !!solto || !igual(m, sugerido);
  useRascunho(mexido && !chave);
  useEffect(() => {
    if (chave) guardarRascunho(chave, mexido ? { m, soltos, comCco, sugerido, mantido, tirados } satisfies EmailGuardado : undefined);
  }, [chave, mexido, m, soltos, comCco, sugerido, mantido, tirados]);
  useLayoutEffect(() => {
    if (igual(inicial, sugerido)) return;
    const vai = comSugestao(sugerido, m, inicial), fica: Partial<Mensagem> = {};
    if (inicial.assunto !== sugerido.assunto && vai.assunto !== inicial.assunto) fica.assunto = vai.assunto;
    if (mantido.assunto === m.assunto && vai.assunto === m.assunto) fica.assunto = m.assunto;
    if (inicial.corpo !== sugerido.corpo && editor.current) {
      if (m.corpo === sugerido.corpo) { editor.current.innerHTML = textoParaHtml(inicial.corpo); vai.corpo = inicial.corpo; }
      else {
        const coube = trocarLinhas(editor.current, sugerido.corpo, inicial.corpo);
        vai.corpo = corpoDo(editor.current);
        if (!coube || mantido.corpo === m.corpo) fica.corpo = vai.corpo;
      }
    } else if (mantido.corpo === m.corpo) fica.corpo = m.corpo;
    setM(vai); setSugerido(inicial); setMantido(fica); setTirados(t => linksTirados(t, sugerido.corpo, inicial.corpo));
  }, [inicial, sugerido, m, mantido]);
  const linksNoTexto = linksQueFicaram(tirados, m.corpo);
  const aConferir = [mantido.assunto !== undefined && mantido.assunto === m.assunto && "assunto",
    mantido.corpo !== undefined && mantido.corpo === m.corpo && "texto"].filter(Boolean);

  // #1090: logo depois de "Montar o e-mail" os destinatarios saiam como endereco cru e, recarregada a pagina, pelo nome.
  // O nome vale sem olhar caixa (o endereco do cadastro do orgao pode vir com maiusculas) e a leitura dos contatos que
  // falha (o servidor ocupado montando o e-mail) tenta de novo, em vez de deixar o e-mail sem nomes ate' recarregar.
  useEffect(() => {
    let vivo = true;
    let espera: ReturnType<typeof setTimeout> | undefined;
    const ler = (tentativa: number) => {
      buscar<Contato[]>("/api/correio/contatos?todos=true")
        .then(l => { if (vivo && Array.isArray(l)) setNomes(new Map(l.map(c => [c.email.toLowerCase(), c.nome] as const))); })
        .catch(() => { if (vivo && tentativa < 3) espera = setTimeout(() => ler(tentativa + 1), 1500 * tentativa); });
    };
    ler(1);
    return () => { vivo = false; clearTimeout(espera); };
  }, []);
  const avisarMexido = useRef(aoMexer);
  useEffect(() => { avisarMexido.current = aoMexer; });
  useEffect(() => { avisarMexido.current?.(mexido); }, [mexido]);

  // a selecao dentro do corpo fica guardada: o clique na barra tira o foco do corpo
  useEffect(() => {
    const guardar = () => {
      const s = document.getSelection();
      if (s && s.rangeCount > 0 && editor.current?.contains(s.getRangeAt(0).commonAncestorContainer)) salva.current = s.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", guardar);
    return () => document.removeEventListener("selectionchange", guardar);
  }, []);
  const avisar = () => {
    if (!editor.current) return;
    const corpo = corpoDo(editor.current);
    setM(x => ({ ...x, corpo }));
  };
  const colado = useCorpoColado(editor, avisar);
  const comando = (cmd: string) => {
    if (typeof document.execCommand !== "function") return;
    const s = document.getSelection();
    if (salva.current && s) { s.removeAllRanges(); s.addRange(salva.current); } else editor.current?.focus();
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(cmd, false);
    avisar();
  };

  const erroPara = tentou && m.para.length === 0 ? "Informe ao menos um destinatário." : undefined;
  const erroAssunto = tentou && !m.assunto.trim() ? "Informe o assunto." : undefined;
  const recolher = () => {
    const r = recolherSoltos(m, soltos);
    setM(r.m); setSoltos(r.soltos);
    return r;
  };
  function enviar() {
    setTentou(true);
    const { m: lido, soltos: sobrou } = recolher();
    const falta = campoComSolto(sobrou);
    if (falta) document.getElementById(`${base}-${falta}`)?.focus();      // o aviso ja' diz o que nao entrou
    else if (lido.para.length === 0) document.getElementById(`${base}-para`)?.focus();
    else if (!m.assunto.trim()) document.getElementById(`${base}-assunto`)?.focus();
    else aoEnviar(lido);
  }
  function descartar() {
    if (mexido) setConfirmarDescarte(true);
  }
  function confirmarDescartar() {
    // flushSync: o e-mail volta ao que abriu e solta a marca de rascunho antes de qualquer navegacao
    flushSync(() => {
      setConfirmarDescarte(false);
      setM(inicial); setSoltos(NADA_SOLTO); setComCco(inicial.cco.length > 0); setTentou(false);
      setMantido({}); setTirados([]); setCorpoAberto(textoParaHtml(inicial.corpo));
      setVersaoCorpo(v => v + 1);        // o corpo nao e' controlado: remonta com o texto do inicio
    });
  }

  const campo = (c: Campo, lado?: ReactNode) => (
    <Destinatarios campo={c} valor={m[c]} nomes={nomes} aoMudar={v => setM(x => ({ ...x, [c]: v }))}
      solto={soltos[c]} aoDigitar={s => setSoltos(x => ({ ...x, [c]: s }))} id={`${base}-${c}`}
      erro={c === "para" ? erroPara : undefined} lado={lado} />
  );
  const botaoDescartar = (
    <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label="Descartar o e-mail"
      title="Descartar o e-mail" disabled={ocupado || !mexido} onClick={descartar}><IconeKit nome="lixo" /></button>
  );

  return (
    <article className="k-cartao k-mensagem medicao-email" aria-label="E-mail ao órgão" tabIndex={-1} data-email="" data-guardado={chave ? "" : undefined}>
      <div className="medicao-email__campos">
        {campo("para", !comCco && <button type="button" className="k-link" onClick={() => setComCco(true)}>Cco</button>)}
        {campo("copia")}
        {comCco && campo("cco")}
        <Linha rotulo="Assunto" id={`${base}-assunto`}>
          <textarea id={`${base}-assunto`} className="medicao-envio__assunto" rows={1} value={m.assunto} maxLength={300}
            placeholder="Adicionar um assunto…" aria-invalid={erroAssunto ? true : undefined}
            aria-describedby={erroAssunto ? `${base}-assunto-erro` : undefined}
            onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
            onChange={e => setM(x => ({ ...x, assunto: e.target.value.replace(/[\r\n]+/g, " ") }))} />
        </Linha>
        {erroAssunto && <MensagemCampo id={`${base}-assunto-erro`}>{erroAssunto}</MensagemCampo>}
      </div>
      <div className="medicao-email__barra" role="toolbar" aria-label="Formatação">
        {FORMATOS.map(f => (
          <button key={f.cmd} type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label={f.rotulo}
            title={f.rotulo} onMouseDown={e => e.preventDefault()} onClick={() => comando(f.cmd)}>{f.marca}</button>
        ))}
      </div>
      <div key={versaoCorpo} ref={editor} className="k-mensagem__corpo medicao-email__corpo" contentEditable suppressContentEditableWarning
        role="textbox" aria-multiline="true" aria-label="Corpo do e-mail" dangerouslySetInnerHTML={html}
        onInput={() => { colado.esquecerImagem(); avisar(); }} {...colado.noEditor} />
      {colado.imagemFora && <div role="status"><MensagemCampo>{SEM_IMAGEM}</MensagemCampo></div>}
      <div className="medicao-envio__assinatura">
        {assinatura !== "nao" && (
          <img src={`/api/correio/assinatura?v=${versao}`} loading="lazy" decoding="async" alt="Sua assinatura" onLoad={() => setAssinatura("sim")} onError={() => setAssinatura("nao")} />
        )}
        {assinatura === "nao" && <p className="k-texto k-texto-fraco">Sem assinatura: cadastre a sua em <Link className="k-link" para={{ tela: "conta" }}>Minha conta</Link>.</p>}
      </div>
      <Anexos>{anexos}</Anexos>
      <div className="medicao-email__de">De: {remetente ?? "sua conta Microsoft"}</div>
      {confirmarDescarte && (
        <div className="k-aviso k-aviso--alerta" role="group" aria-label="Confirmar o descarte">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__texto" aria-live="polite">Descartar o que foi escrito neste e-mail? O texto não fica guardado.</p>
          <div className="k-aviso__acoes">
            <Botao tom="perigo" pequeno onClick={confirmarDescartar}>Descartar o e-mail</Botao>
            <Botao tom="texto" pequeno autoFocus onClick={() => setConfirmarDescarte(false)}>Continuar escrevendo</Botao>
          </div>
        </div>
      )}
      {aConferir.length > 0 && (
        <div className="k-aviso k-aviso--alerta" role="status">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__texto">O e-mail sugerido mudou. Confira o que ficou como você escreveu: {aConferir.join(" e ")}.</p>
        </div>
      )}
      {linksNoTexto.length > 0 && (
        <div className="k-aviso k-aviso--alerta" role="status">
          <IconeKit nome="alerta" className="k-aviso__icone" />
          <p className="k-aviso__texto medicao-quebra">{linksNoTexto.length === 1 ? "O link removido continua" : "Os links removidos continuam"} no texto: {linksNoTexto.join(" e ")}</p>
        </div>
      )}
      {depois}
      <div className="k-mensagem__pe medicao-email__pe">{pe(enviar, botaoDescartar)}</div>
    </article>
  );
}

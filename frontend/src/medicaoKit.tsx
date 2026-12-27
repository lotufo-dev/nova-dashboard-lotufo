import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { useFocoNaCaixa } from "./foco";
import { Girador, IconeKit, type NomeIconeKit } from "./iconesKit";
import { Selo } from "./pecasKit";
import { tomDaRecusa } from "./pedidoConferido";
import "./medicao.css";

// As pecas pequenas da pagina da medicao refeita no kit (prototipo aprovado em 03/12/2026, prototipos/medicao/final-kit,
// passos.js): o HTML do prototipo em componente, so' com classes k- (kit.css) e o que o kit nao tem em medicao.css
// (medicao-). Os passos (planilha, analise, espelhos, notas, envio, pagamento) montam o corpo com elas; as pecas gerais
// (Janela, Selo, Aviso, MaisAcoes, Tabela...) continuam vindo de pecasKit.tsx.

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

export type TomBotao = "cheio" | "contorno" | "perigo" | "texto";

/** Quanto tempo o botao fica no feito ("Salvo") antes de voltar ao texto normal (#1006). */
export const MS_CONFIRMACAO = 2000;

/** A confirmacao no proprio botao (#1006): `texto` e' o feito ("Salvo", "Copiado"); `anuncio`, a frase que o leitor de tela
 *  ouve ("Processo salvo."); `ativa`, se ela esta' na tela agora. */
export type Confirmacao = { texto: string; anuncio: string; ativa: boolean };

/** Liga a confirmacao do botao por MS_CONFIRMACAO e devolve ao texto normal; chamar de novo reinicia a conta. */
export function useConfirmacao(texto: string, anuncio = texto, ms = MS_CONFIRMACAO): [Confirmacao, () => void] {
  const [ativa, setAtiva] = useState(false);
  const relogio = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(relogio.current), []);
  const confirmar = useCallback(() => {
    window.clearTimeout(relogio.current);
    setAtiva(true);
    relogio.current = window.setTimeout(() => setAtiva(false), ms);
  }, [ms]);
  return [{ texto, anuncio, ativa }, confirmar];
}

/** O botao do kit: `tom` (cheio no ato principal do passo; contorno no par dele), `pequeno` (36 px, dentro de peca),
 *  `igual` (a mesma largura do irmao: o por fora e o pelo sistema lado a lado), `icone` antes do texto, `ocupado`
 *  (girador, aria-busy e o clique preso enquanto grava; com `gerundio`, o texto vira ele: "Enviando…"; guarda a largura do
 *  clique, para o vizinho nao andar) e `confirmacao` (#1006, de useConfirmacao: o texto vira o feito com o visto e a regiao
 *  viva ao lado o anuncia). O segundo clique de um clique duplo nao age: o primeiro ja' agiu, e ele cairia de novo no mesmo
 *  ato ou no botao que tomou o lugar. */
export function Botao({ tom = "contorno", pequeno, igual, icone, ocupado, gerundio, confirmacao, className, children, onClick, ...resto }: {
  tom?: TomBotao; pequeno?: boolean; igual?: boolean; icone?: NomeIconeKit; ocupado?: boolean; gerundio?: string;
  confirmacao?: Confirmacao; children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const confirmado = !ocupado && !!confirmacao?.ativa;
  const [largura, setLargura] = useState<string>();
  const botao = (
    <button type="button" {...resto}
      className={cx("k-botao", `k-botao--${tom}`, pequeno && "k-botao--pequeno", igual && "medicao-botao--igual", className)}
      style={ocupado ? { ...resto.style, minWidth: largura } : resto.style}
      data-estado={confirmado ? "confirmado" : undefined}
      aria-busy={ocupado || undefined} aria-disabled={ocupado || resto["aria-disabled"] || undefined}
      onClick={ev => {
        if (ocupado || ev.detail > 1 || resto["aria-disabled"] === true || resto["aria-disabled"] === "true") { ev.preventDefault(); return; }
        setLargura(getComputedStyle(ev.currentTarget).width);
        onClick?.(ev);
      }}>
      {ocupado ? <><Girador />{gerundio ?? children}</>
        : confirmado ? <><IconeKit nome="visto" className="k-botao__visto" /><span className="k-botao__feito">{confirmacao!.texto}</span></>
        : <>{icone && <IconeKit nome={icone} />}{children}</>}
    </button>
  );
  if (!confirmacao) return botao;
  // a regiao viva existe antes do feito (o leitor de tela so' anuncia a mudanca de uma regiao que ja' estava la')
  return <>{botao}<span className="k-so-leitor" role="status">{confirmado ? confirmacao.anuncio : ""}</span></>;
}

/** O link do kit em forma de botao (ato que nao sai da pagina): "Registrar revisão", "Preparar PDF para assinatura".
 *  `ocupado` e `gerundio` como no `Botao`, com a largura do clique; o gerundio que nao cabe nela fica para o leitor de tela, e so' o
 *  girador aparece. */
export function BotaoLink({ icone, ocupado, gerundio, className, children, onClick, ...resto }: {
  icone?: NomeIconeKit; ocupado?: boolean; gerundio?: string; children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const link = useRef<HTMLButtonElement>(null);
  const [largura, setLargura] = useState<string>(), [soGira, setSoGira] = useState(false);
  useLayoutEffect(() => {
    if (!ocupado) setSoGira(false);
    else if (largura && link.current!.offsetWidth > Math.ceil(parseFloat(largura))) setSoGira(true);
  }, [ocupado, gerundio, largura]);
  const parado = ocupado || resto["aria-disabled"] === true || resto["aria-disabled"] === "true";
  return (
    <button type="button" {...resto} ref={link} className={cx("k-link", icone && "k-link--icone", className)}
      style={ocupado ? { ...resto.style, minWidth: largura } : resto.style}
      aria-busy={ocupado || undefined} aria-disabled={parado || undefined}
      onClick={ev => {
        if (parado) { ev.preventDefault(); return; }
        setLargura(getComputedStyle(ev.currentTarget).width);
        onClick?.(ev);
      }}>
      {ocupado ? <><Girador className={icone ? undefined : "k-icone--16"} />{soGira ? <span className="k-so-leitor">{gerundio ?? children}</span> : gerundio ?? children}</>
        : <>{icone && <IconeKit nome={icone} />}{children}</>}
    </button>
  );
}

/** A mensagem de erro do campo (.k-campo__mensagem), com o icone. */
export function MensagemCampo({ id, tom = "erro", children }: { id?: string; tom?: "erro" | "alerta"; children: ReactNode }) {
  return <p className="k-campo__mensagem" id={id}><IconeKit nome={tom} className="k-icone--14" />{children}</p>;
}

/** O campo do kit (.k-campo): rotulo ligado ao controle (`id`), o asterisco do obrigatorio, o selo "Lido da capa"
 *  (`lido`, data-estado="certo"), a ajuda, o erro (data-estado="erro") ou o aviso que nao impede (data-estado="aviso"). `tipo="lista"` envolve o <select> com a seta;
 *  `largo` ocupa a linha toda da grade. O controle (input, select, textarea) vem como filho, com a classe k-campo__entrada. */
export function Campo({ rotulo, id, obrigatorio, ajuda, erro, aviso, lido, largo, tipo, className, children }: {
  rotulo: ReactNode; id?: string; obrigatorio?: boolean; ajuda?: ReactNode; erro?: ReactNode; aviso?: ReactNode; lido?: boolean; largo?: boolean;
  tipo?: "lista" | "area"; className?: string; children: ReactNode;
}) {
  const estado = erro ? "erro" : aviso ? "aviso" : lido ? "certo" : undefined;
  return (
    <div className={cx("k-campo", tipo && `k-campo--${tipo}`, largo && "k-form__largo", className)} data-estado={estado}>
      <label className="k-campo__rotulo" htmlFor={id}>
        {rotulo}{obrigatorio && <> <span className="k-campo__obrigatorio" aria-hidden="true">*</span></>}
        {lido && <> <Selo tom="bom" pequeno>Lido da capa</Selo></>}
      </label>
      {tipo === "lista" ? <div className="k-campo__controle">{children}<IconeKit nome="baixo" className="k-campo__icone" /></div> : children}
      {erro ? <MensagemCampo id={id ? `${id}-erro` : undefined}>{erro}</MensagemCampo> : aviso ? <MensagemCampo tom="alerta">{aviso}</MensagemCampo> : ajuda ? <p className="k-campo__ajuda">{ajuda}</p> : null}
    </div>
  );
}

/** O rotulo de um conjunto sem <label> (a area de soltar, o arquivo anexado), com o erro embaixo. */
export function CampoRotulo({ rotulo, obrigatorio, largo, erro, children }: {
  rotulo: ReactNode; obrigatorio?: boolean; largo?: boolean; erro?: ReactNode; children: ReactNode;
}) {
  const campo = useFocoNaCaixa<HTMLDivElement>();       // a area de soltar que vira o arquivo escolhido (e a volta)
  return (
    <div ref={campo} className={cx("k-campo", largo && "k-form__largo")} data-estado={erro ? "erro" : undefined}>
      <span className="k-campo__rotulo">{rotulo}{obrigatorio && <> <span className="k-campo__obrigatorio" aria-hidden="true">*</span></>}</span>
      {children}
      {erro && <MensagemCampo>{erro}</MensagemCampo>}
    </div>
  );
}

/** A area de soltar (.k-soltar): "Arraste … aqui ou escolha", com o escolha como link que abre o seletor de arquivo.
 *  `linha` e' a faixa baixa de dentro do formulario; `forte` (data-estado="passar") chama a atencao (espelho sem nota ha'
 *  7 dias uteis); `aceitar` filtra o seletor (".pdf", ".eml"). Sem `aoEscolher`, o "escolha" e' so' texto (diretoria). */
export function Soltar({ texto, sub, linha, forte, erro, aceitar, varios, aoEscolher, desligado }: {
  texto: string; sub?: ReactNode; linha?: boolean; forte?: boolean; erro?: boolean; aceitar?: string; varios?: boolean;
  aoEscolher?: (arquivos: File[]) => void; desligado?: boolean;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const [passando, setPassando] = useState(false);
  const receber = (lista: FileList | null) => {
    const a = lista ? Array.from(lista) : [];
    // dentro da trava (.k-form__trava) o navegador desliga o botao e o campo, mas nao o arquivo solto na caixa
    if (a.length && aoEscolher && !desligado && !entrada.current?.matches(":disabled")) aoEscolher(varios ? a : a.slice(0, 1));
  };
  const estado = [forte || passando ? "passar" : "", erro ? "erro" : ""].filter(Boolean).join(" ") || undefined;
  const pede = (
    <span className="k-soltar__pede">
      <span className="k-soltar__texto">{texto} aqui ou {aoEscolher
        ? <button type="button" className="k-link" disabled={desligado} onClick={ev => { ev.stopPropagation(); entrada.current?.click(); }}>escolha</button> : "escolha"}</span>
      {sub && <span className="k-soltar__tipos">{sub}</span>}
    </span>
  );
  const arrastar = aoEscolher && !desligado ? {
    onDragOver: (ev: DragEvent) => { ev.preventDefault(); setPassando(true); },
    onDragLeave: () => setPassando(false),
    onDrop: (ev: DragEvent) => { ev.preventDefault(); setPassando(false); receber(ev.dataTransfer.files); },
  } : {};
  // pedido do dono (16/12/2026, #1072): clicar em qualquer ponto da caixa abre a escolha, nao so' no "escolha" (que
  // continua sendo o alvo do teclado); o clique que o proprio seletor devolve nao abre de novo
  const clicar = aoEscolher && !desligado
    ? { onClick: (ev: MouseEvent) => { if (ev.target !== entrada.current) entrada.current?.click(); } } : {};
  return (
    <div className={cx("k-soltar", linha ? "k-soltar--linha" : "k-soltar--compacta")}
      data-estado={estado} {...arrastar} {...clicar}>
      <span className="k-soltar__icone"><IconeKit nome="subir" /></span>
      {linha ? <span className="k-soltar__miolo">{pede}<span className="k-soltar__solte k-soltar__texto">Solte para anexar</span></span>
        : <>{pede}<span className="k-soltar__solte k-soltar__texto">Solte para anexar</span></>}
      {aoEscolher && <input ref={entrada} type="file" hidden accept={aceitar} multiple={varios}
        onChange={ev => { receber(ev.target.files); ev.target.value = ""; }} />}
    </div>
  );
}

export type TipoArquivo = "pdf" | "xls" | "eml" | "doc";
const ICONE_ARQUIVO: Record<TipoArquivo, NomeIconeKit> = { pdf: "documento", xls: "planilha", eml: "correio", doc: "documento" };

/** O arquivo anexado (.k-anexo-arquivo): icone do tipo, nome, detalhe e os atos a' direita; `estado` "enviando" ou "erro". */
export function Arquivo({ tipo = "pdf", nome, detalhe, acoes, estado }: {
  tipo?: TipoArquivo; nome: ReactNode; detalhe?: ReactNode; acoes?: ReactNode; estado?: "enviando" | "erro";
}) {
  return (
    <div className="k-anexo-arquivo" data-estado={estado}>
      <span className="k-anexo-arquivo__icone"><IconeKit nome={ICONE_ARQUIVO[tipo]} /></span>
      <span className="k-anexo-arquivo__texto"><span className="k-anexo-arquivo__nome">{nome}</span>{detalhe && <span className="k-anexo-arquivo__detalhe">{detalhe}</span>}</span>
      {acoes && <span className="k-anexo-arquivo__acoes">{acoes}</span>}
    </div>
  );
}

/** O X que tira um arquivo anexado. O segundo clique de um clique duplo nao age: o X do arquivo seguinte ja' subiu para o lugar. */
export function Tirar({ rotulo, aoTirar, desligado }: { rotulo: string; aoTirar: () => void; desligado?: boolean }) {
  return (
    <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label={rotulo}
      aria-disabled={desligado || undefined} onClick={ev => { if (!desligado && ev.detail <= 1) aoTirar(); }}>
      <IconeKit nome="x" />
    </button>
  );
}

/** A cabeca de um bloco do corpo: o titulo pequeno (h4) ou de bloco (h3), o selo ou contador ao lado e o apoio a' direita. */
export function CabecaBloco({ titulo, h = "h4", sub, lado }: { titulo: ReactNode; h?: "h3" | "h4"; sub?: ReactNode; lado?: ReactNode }) {
  const T = h;
  return (
    <div className="k-pilha k-pilha--linha k-pilha--separada k-pilha--2">
      <div className="k-cartao__titulo-linha"><T className={cx("k-titulo-bloco", h === "h4" && "k-titulo-bloco--pequeno")}>{titulo}</T>{lado}</div>
      {sub && <p className="k-apoio k-apoio--pequeno">{sub}</p>}
    </div>
  );
}

/** Um bloco do corpo do passo: cabeca (opcional) e o conteudo embaixo, com 12 px entre eles. */
export function Bloco({ titulo, h, sub, lado, id, children }: { titulo?: ReactNode; h?: "h3" | "h4"; sub?: ReactNode; lado?: ReactNode; id?: string; children: ReactNode }) {
  return (
    <div className="k-pilha k-pilha--3" id={id}>
      {titulo && <CabecaBloco titulo={titulo} h={h} sub={sub} lado={lado} />}
      {children}
    </div>
  );
}

/** O formulario em cartao de secao (.k-form > .k-cartao--dividido): cabeca com titulo, selo e apoio; corpo; e o pe' com
 *  a fileira de botoes (o lado esquerdo vai em <LadoRodape>). Com `aoEnviar`, o cartao e' um <form>. */
export function CaixaForm({ titulo, sub, lado, pe, id, h = "h3", aoEnviar, rotulo, children }: {
  titulo: ReactNode; sub?: ReactNode; lado?: ReactNode; pe?: ReactNode; id?: string; h?: "h3" | "h4";
  aoEnviar?: () => void; rotulo?: string; children: ReactNode;
}) {
  const T = h;
  const idTitulo = useId();
  const corpo = (
    <section className="k-cartao k-cartao--dividido" id={id} aria-labelledby={rotulo ? undefined : idTitulo} aria-label={rotulo}>
      <header className="k-cartao__cabeca"><div className="k-cartao__titulos">
        <div className="k-cartao__titulo-linha"><T className="k-titulo-bloco" id={idTitulo}>{titulo}</T>{lado}</div>
        {sub && <p className="k-apoio">{sub}</p>}
      </div></header>
      <div className="k-cartao__corpo k-pilha">{children}</div>
      {pe && <footer className="k-cartao__pe k-botao-lista k-botao-lista--rodape">{pe}</footer>}
    </section>
  );
  return aoEnviar
    ? <form className="k-form" noValidate onSubmit={ev => { ev.preventDefault(); aoEnviar(); }}>{corpo}</form>
    : <div className="k-form">{corpo}</div>;
}

/** O lado esquerdo da fileira de botoes do rodape (o "Registrar revisão", a frase do que falta). */
export function LadoRodape({ children }: { children?: ReactNode }) {
  if (children === null || children === undefined || children === false || children === "") return null;
  return <div className="k-botao-lista__lado">{children}</div>;
}

/** A fileira de botoes solta (fora de cartao): o lado esquerdo e os botoes a' direita. */
export function Rodape({ lado, children }: { lado?: ReactNode; children?: ReactNode }) {
  return <div className="k-botao-lista k-botao-lista--rodape"><LadoRodape>{lado}</LadoRodape>{children}</div>;
}

/** O texto pequeno e fraco (nota sob um bloco). */
export function Nota({ children }: { children: ReactNode }) {
  return <p className="k-texto k-texto--pequeno k-texto-fraco">{children}</p>;
}

export type Par = [ReactNode, ReactNode] | [ReactNode, ReactNode, boolean];

/** Os pares rotulo e valor (.k-pares), em duas colunas a partir de 640 px; o terceiro item do par o faz largo. */
export function Pares({ itens, dois = true, linha, className }: { itens: Par[]; dois?: boolean; linha?: boolean; className?: string }) {
  return (
    <dl className={cx("k-pares", dois && !linha && "k-pares--2", linha && "k-pares--linha", className)}>
      {itens.map(([r, v, largo], i) => (
        <div key={i} className={cx("k-pares__par", largo && "k-pares__par--largo")}>
          <dt className="k-pares__rotulo">{r}</dt><dd className="k-pares__valor">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A grade do formulario (.k-form__grade), em 2 ou 4 colunas na tela larga. */
export function Grade({ n = 2, children }: { n?: 1 | 2 | 3 | 4; children: ReactNode }) {
  return <div className={cx("k-form__grade", n > 1 && `k-form__grade--${n}`)}>{children}</div>;
}

/** O recolhido (<details>) com o resumo em link do kit e a seta que gira. */
export function Recolhe({ titulo, children }: { titulo: ReactNode; children: ReactNode }) {
  return (
    <details className="medicao-recolhe">
      <summary className="k-link k-link--icone"><IconeKit nome="direita" className="k-icone--16" />{titulo}</summary>
      <div className="k-pilha k-pilha--3">{children}</div>
    </details>
  );
}

/** O aviso "Feito em 05/11/2026 · Ir ao passo atual (…)" no alto do passo feito saiu a pedido do dono (16/12/2026,
 *  #1072): a barra de passos ja' diz o passo feito e o da vez. Fica a assinatura para os passos que o chamam. */
export function FeitoEm(_: { data: ReactNode; extra?: ReactNode; atual?: string | null; aoIrAtual?: () => void }) {
  return null;
}

/** #955 (P32): o passo que a medicao passou sem ele ser feito pelo sistema (o escape "Emitir espelho direto"). Fica
 *  aberto: o que se anexa depois e' opcional. */
export function NaoFeito({ atual, aoIrAtual }: { atual?: string | null; aoIrAtual?: () => void }) {
  return (
    <div className="k-aviso k-aviso--linha">
      <IconeKit nome="info" className="k-aviso__icone" />
      <p className="k-aviso__texto"><strong>Não feito pelo sistema</strong></p>
      {atual && aoIrAtual && <div className="k-aviso__acoes"><BotaoLink onClick={aoIrAtual}>Ir ao passo atual ({atual})</BotaoLink></div>}
    </div>
  );
}

/** A espera em leitura (diretoria e passo da vez de outro): o relogio e o selo "Aguardando …". */
export function EsperaLeitura({ texto, sub }: { texto: string; sub?: ReactNode }) {
  return (
    <div className="k-aviso k-aviso--linha medicao-selos-quebram">
      <IconeKit nome="relogio" className="k-aviso__icone" />
      <p className="k-aviso__texto"><Selo tom="info">{texto}</Selo>{sub && <> <span className="k-texto-fraco">{sub}</span></>}</p>
    </div>
  );
}

/** Uma linha da lista compacta (.k-lista__item): icone, titulo, apoio, valor e o ato. */
export function LinhaLista({ icone, titulo, apoio, valor, acao }: { icone: NomeIconeKit; titulo: ReactNode; apoio?: ReactNode; valor?: ReactNode; acao?: ReactNode }) {
  const linha = useFocoNaCaixa<HTMLLIElement>();       // o "Anexar" que vira "Remover": o foco fica na linha do arquivo
  return (
    <li className="k-lista__item" ref={linha}>
      <span className="k-lista__icone"><IconeKit nome={icone} /></span>
      <span className="k-lista__textos"><span className="k-lista__titulo">{titulo}</span>{apoio && <span className="k-lista__apoio">{apoio}</span>}</span>
      {valor && <span className="k-num">{valor}</span>}
      {acao && <span className="k-lista__acao">{acao}</span>}
    </li>
  );
}

export function Lista({ children }: { children: ReactNode }) {
  return <ul className="k-lista k-lista--compacta">{children}</ul>;
}

/** Solicitado · Aprovado · Diferenca ao vivo (.k-total --lista), com a diferenca em vermelho quando `negativa`. */
export function TotalVivo({ pedido, aprovado, diferenca, negativa, rotuloPedido = "Solicitado" }: {
  pedido: ReactNode; aprovado: ReactNode; diferenca: ReactNode; negativa?: boolean; rotuloPedido?: string;
}) {
  return (
    <dl className="k-total k-total--lista">
      <div className="k-total__linha"><dt className="k-total__rotulo">{rotuloPedido}</dt><dd className="k-total__valor">{pedido}</dd></div>
      <div className="k-total__linha"><dt className="k-total__rotulo">Aprovado</dt><dd className="k-total__valor">{aprovado}</dd></div>
      <div className="k-total__linha k-total__linha--resultado"><dt className="k-total__rotulo">Diferença</dt>
        <dd className="k-total__valor">{negativa ? <span className="k-num k-num--negativo">{diferenca}</span> : diferenca}</dd></div>
    </dl>
  );
}

/** O traco do valor que falta. */
export const Traco = () => <span className="k-vazio-valor">—</span>;

/** A recusa do servidor dentro do formulario, perto do botao, sem perder o digitado. O que ja' tinha entrado vai em alerta. */
export function Recusa({ children, tom = tomDaRecusa(children) }: { tom?: "ruim" | "alerta"; children: ReactNode }) {
  return (
    <div className={`k-aviso k-aviso--${tom}`} role="alert">
      <IconeKit nome={tom === "ruim" ? "octo" : "alerta"} className="k-aviso__icone" />
      <p className="k-aviso__texto">{children}</p>
    </div>
  );
}

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { desmarcarSessao } from "./adiantar";
import { api } from "./api";
import Busca from "./Busca";
import { ehMac } from "./buscaDados";
import { EVENTO_CONTA_MICROSOFT, situacaoDoAvatar, type SituacaoDoAvatar, type StatusCorreio } from "./contaMicrosoft";
import { Girador, IconeKit, IconeMenu, Marca } from "./iconesKit";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import { gruposDe, ITENS, itemAceso, paraDoItem } from "./menuMoldura";
import { itemDe, temPagina } from "./navegacao";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { Conferindo } from "./pecasKit";
import { confirmarRecarga, liberarSaida } from "./rascunho";
import JanelaDoDia from "./JanelaDoDia";
import Sino from "./Sino";
import type { Ir, Rota } from "./rota";
import { depoisDaTela, semContar } from "./velocidade";
import "./ta-tokens.css";
// a reposicao da TA entra antes do kit: ela (uma classe) perde para toda peca do kit
import "./ta-casca.css";
import "./kit.css";
import "./moldura.css";

// A MOLDURA de toda tela logada (kit e moldura aprovados pelo dono em 03/12/2026; decisoes em docs/identidade-ta.md,
// secao "Moldura"), pelas pecas do kit (.k-casca, .k-menu, .k-topo, .k-busca, .k-sino, .k-avatar):
// - menu lateral de 240 px a partir de 1280 px, recolhivel para 90 (so' icones, a dica com o nome), escolha guardada no
//   navegador; abaixo de 1280 px, gaveta por cima da tela (no maximo 85% da largura), com o X, o veu e o Esc, e o foco preso nela;
// - barra do topo: o botao do menu, a busca (na barra a partir de 1280 px; abaixo, na fileira que a lupa abre), o sino
//   (nao na diretoria) e o avatar com Minha conta e Sair;
// - o aviso azul no alto da pagina quando o endereco aberto nao era do perfil (o App redireciona para a Inicio);
// - a faixa vermelha presa ao pe na instalacao nao autorizada.
// Raiz `.ta` com data-identidade="ta": as paginas ja' refeitas na TA continuam com o CSS delas; a pagina antiga entra
// na ilha `.ta-legado` (App.tsx), com a letra e a tinta da identidade antiga.

const CHAVE_MENU = "menu-lateral-ta";
const LARGO = "(min-width: 1280px)";

function telaLarga(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(LARGO).matches;
}

/** A escolha guardada no computador: "recolhido" ou "aberto" (padrao aberto). */
function recolhidoGuardado(): boolean {
  try { return localStorage.getItem(CHAVE_MENU) === "recolhido"; } catch { return false; }
}

const PERFIL: Record<string, string> = { engenharia: "Engenharia", admin: "Administração", diretoria: "Diretoria" };

/** As iniciais do avatar: a primeira letra do primeiro e do ultimo nome ("Admin Exemplo" -> "AE"). */
export function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "";
  const ult = partes.length > 1 ? partes[partes.length - 1] : "";
  return (partes[0][0] + (ult ? ult[0] : "")).toUpperCase();
}

/* ------------------------------------------------------------------ avatar: Minha conta e Sair */

function Avatar({ usuario, ir }: { usuario: Usuario; ir: Ir }) {
  const [aberto, setAberto] = useState(false);
  const [saindo, setSaindo] = useState(false);
  const [erro, setErro] = useState(false);
  // a conta Microsoft que envia os e-mails (docs/adr/0029): so' quem envia (nao a diretoria); sem leitura, nada se
  // afirma. Ponto amarelo sem conta conectada, vermelho com a conexao recusada pela Microsoft; Minha conta avisa quando
  // a situacao muda (EVENTO_CONTA_MICROSOFT), sem esperar outra leitura.
  const [situacao, setSituacao] = useState<SituacaoDoAvatar>(null);
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const lista = useRef<HTMLDivElement>(null);
  const id = useId();
  const envia = usuario.perfil !== "diretoria";

  useEffect(() => {
    if (!envia) return;
    const desistir = depoisDaTela(() => {
      semContar(() => api<StatusCorreio>("/api/correio/status")).then(s => setSituacao(situacaoDoAvatar(s))).catch(() => {});
    });
    const mudou = (ev: Event) => setSituacao(situacaoDoAvatar((ev as CustomEvent<StatusCorreio>).detail));
    window.addEventListener(EVENTO_CONTA_MICROSOFT, mudou);
    return () => { desistir(); window.removeEventListener(EVENTO_CONTA_MICROSOFT, mudou); };
  }, [envia]);

  const itensDoMenu = () => Array.from(lista.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!aberto) return;
    // o menu aberto recebe o foco no primeiro item (padrao do botao de menu): as setas andam entre os itens
    itensDoMenu()[0]?.focus();
    const fora = (ev: MouseEvent) => { if (!caixa.current?.contains(ev.target as Node)) setAberto(false); };
    const tecla = (ev: KeyboardEvent) => { if (ev.key === "Escape") { setAberto(false); botao.current?.focus(); } };
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", fora); document.removeEventListener("keydown", tecla); };
  }, [aberto]);

  // A pagina recarrega so' DEPOIS de o servidor confirmar a saida: com a rede caida, quem clicou nao fica logado
  // achando que saiu.
  // O rascunho e' perguntado ANTES do logout: depois dele, recusar a caixa do navegador deixaria a pessoa na tela, com o
  // rascunho, mas ja' sem sessao.
  async function sair() {
    if (saindo) return;
    if (!confirmarRecarga()) return;
    setErro(false); setSaindo(true);
    try {
      await api("/api/auth/logout", { method: "POST" });
      desmarcarSessao();
      // o endereco volta para "/" antes de recarregar: quem entra depois cai na propria Inicio, e nao na tela de quem saiu
      history.replaceState(null, "", "/");
      liberarSaida();
      location.reload();
    } catch {
      setErro(true); setSaindo(false);
    }
  }

  /** Setas, Home e End andam entre os itens; Tab sai do menu e o fecha. */
  function teclaNoMenu(ev: React.KeyboardEvent<HTMLDivElement>) {
    if (ev.key === "Tab") { setAberto(false); return; }
    const itens = itensDoMenu();
    const i = itens.indexOf(document.activeElement as HTMLElement);
    const alvo = ev.key === "ArrowDown" ? itens[(i + 1) % itens.length]
      : ev.key === "ArrowUp" ? itens[(i - 1 + itens.length) % itens.length]
      : ev.key === "Home" ? itens[0] : ev.key === "End" ? itens[itens.length - 1] : null;
    if (alvo) { ev.preventDefault(); alvo.focus(); }
  }

  const perfil = PERFIL[usuario.perfil] ?? usuario.perfil;
  return (
    <div className="k-avatar" ref={caixa}>
      <button ref={botao} type="button" className="k-avatar__botao" aria-haspopup="menu" aria-expanded={aberto} aria-controls={id}
        aria-label={`${usuario.nome}, ${perfil}: abrir o menu da conta${situacao ? ` (conta Microsoft: ${situacao.texto.toLowerCase()})` : ""}`}
        onClick={() => setAberto(a => !a)}
        onKeyDown={ev => { if (ev.key === "ArrowDown" && !aberto) { ev.preventDefault(); setAberto(true); } }}>
        <span className="k-contador__alvo">
          <span className="k-avatar__iniciais" aria-hidden="true">{iniciais(usuario.nome)}</span>
          <span className={`k-contador k-contador--ponto k-contador--${situacao?.tom ?? "alerta"}`} aria-hidden="true" hidden={!situacao} />
        </span>
        <span className="k-avatar__nome">{usuario.nome}</span>
        <IconeKit nome="baixo" className="k-avatar__seta" />
      </button>
      <div ref={lista} className="k-lista-solta" id={id} role="menu" aria-label="Conta" hidden={!aberto} onKeyDown={teclaNoMenu}>
        <div className="k-avatar__quem" role="none">
          <span className="k-avatar__nome-completo">{usuario.nome}</span>
          <span className="k-avatar__perfil">{perfil}</span>
        </div>
        <hr className="k-lista-solta__separador" />
        <Link className="k-lista-solta__item" role="menuitem" para={{ tela: "conta" }} menu ir={(d, o) => { setAberto(false); ir(d, o); }}>
          <IconeKit nome="conta" />
          <span className="k-lista-solta__texto">Minha conta
            {situacao && (
              <span className={`k-lista-solta__situacao k-lista-solta__situacao--${situacao.tom}`}>
                <span className={`k-contador k-contador--ponto k-contador--${situacao.tom}`} aria-hidden="true" />Conta Microsoft: {situacao.texto.toLowerCase()}
              </span>
            )}
          </span>
        </Link>
        <hr className="k-lista-solta__separador" />
        <button type="button" className="k-lista-solta__item" role="menuitem" aria-busy={saindo || undefined} aria-disabled={saindo || undefined}
          onClick={() => void sair()}>
          {saindo ? <><Girador />Saindo…</> : <><IconeKit nome="sair" />Sair</>}
        </button>
        {erro && <p className="k-avatar__erro" role="alert">Não foi possível sair: o servidor não confirmou.</p>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ a moldura */

/** O complemento do aviso de pagina recusada: a frase de onde ver aquilo e o link para la'. */
export type DicaDoAviso = { texto: string; rotulo: string; para: Rota };

export default function Moldura({ usuario, rota, ir, aviso, aoFecharAviso, dica, copia, janela, children }: {
  usuario: Usuario; rota: Rota; ir: Ir;
  /** a janela "Sessao expirada" (App.tsx), por cima da pagina sem desmonta-la */
  janela?: React.ReactNode;
  /** o aviso azul no alto da pagina (o endereco aberto nao era do perfil) */
  aviso?: string | null; aoFecharAviso?: () => void;
  /** junto do aviso, onde ver o que a pagina recusada mostrava (Administracao > Envios e Conferencia) */
  dica?: DicaDoAviso | null;
  /** instalacao nao autorizada: a faixa vermelha no pe */
  copia?: boolean;
  children: React.ReactNode;
}) {
  const [recolhido, setRecolhido] = useState(recolhidoGuardado);
  const [larga, setLarga] = useState(telaLarga);
  const [gaveta, setGaveta] = useState(false);
  // so' no clique de recolher/abrir: o conteudo do menu entra deslizando (kit .k-casca--trocando); sai no fim da animacao
  const [trocando, setTrocando] = useState(false);
  const [buscaAberta, setBuscaAberta] = useState(false);
  const id = useId();
  const lateral = useRef<HTMLElement>(null);
  const principal = useRef<HTMLDivElement>(null);
  const botaoMenu = useRef<HTMLButtonElement>(null);
  const botaoLupa = useRef<HTMLButtonElement>(null);
  const campoBusca = useRef<HTMLInputElement>(null);

  const grupos = gruposDe(usuario);
  const aceso = itemAceso(rota);
  const recolhidoAgora = larga && recolhido;
  const fileiraAberta = !larga && buscaAberta;

  // ao passar para o computador a gaveta e a fileira da busca nao fazem mais sentido: fecham
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(LARGO);
    const mudou = (ev: MediaQueryListEvent) => { setLarga(ev.matches); if (ev.matches) { setGaveta(false); setBuscaAberta(false); } };
    m.addEventListener("change", mudou);
    return () => m.removeEventListener("change", mudou);
  }, []);

  // Gaveta aberta: o foco vai para o primeiro item e fica preso nela (o Tab e o Shift Tab dao a volta entre a marca, o X
  // e os itens; a pagina atras do veu fica inerte); o Esc fecha. Fechada de qualquer jeito (Esc, X, veu, navegar), o
  // foco que estava nela (ou no veu, que o Chrome foca no clique) volta ao botao do menu, em vez de cair no corpo da
  // pagina. A janela aberta por cima (a "Sessao expirada", um <dialog> fora da pagina inerte) cuida das proprias teclas:
  // com ela aberta, a gaveta nao prende o Tab nem fecha no Esc.
  useEffect(() => {
    if (!gaveta) return;
    const caixa = lateral.current, botao = botaoMenu.current, pagina = principal.current;
    caixa?.querySelector<HTMLElement>(".k-menu__item")?.focus();
    const janelaAberta = (alvo: EventTarget | null) =>
      !!document.querySelector("dialog[open]") || (alvo instanceof Element && !!alvo.closest("dialog"));
    const tecla = (ev: KeyboardEvent) => {
      if (janelaAberta(ev.target)) return;
      if (ev.key === "Escape") { setGaveta(false); return; }
      if (ev.key !== "Tab" || !caixa) return;
      const focaveis = [...caixa.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
      if (focaveis.length === 0) return;
      const primeiro = focaveis[0], ultimo = focaveis[focaveis.length - 1];
      const ativo = document.activeElement;
      const fora = !(ativo instanceof Node) || !caixa.contains(ativo);
      // do ultimo para o primeiro e do primeiro (no Shift Tab) para o ultimo; vindo de fora, entra pela ponta da vez
      if (fora || (ev.shiftKey ? ativo === primeiro : ativo === ultimo)) {
        ev.preventDefault();
        (ev.shiftKey ? ultimo : primeiro).focus();
      }
    };
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("keydown", tecla);
      // Depois do commit que fechou a gaveta: a barra ja' nao esta' inerte e o botao recebe o foco, a menos que ele ja'
      // esteja na pagina (o atalho da busca o leva ao campo) ou numa janela aberta por cima.
      const ativo = document.activeElement;
      if (telaLarga() || janelaAberta(ativo)) return;
      if (!ativo || !(pagina?.contains(ativo) ?? false)) botao?.focus();
    };
  }, [gaveta]);

  // a fileira da busca abre com o foco no campo
  useEffect(() => { if (fileiraAberta) campoBusca.current?.focus(); }, [fileiraAberta]);

  // Ctrl K (Cmd K no Mac) e "/" (fora de campo de texto) levam a' busca, de qualquer tela
  // quem tinha o foco antes do atalho: o Esc, com a lista fechada, devolve o foco a ele
  const anterior = useRef<HTMLElement | null>(null);
  const irParaBusca = useCallback(() => {
    const atual = document.activeElement;
    if (atual instanceof HTMLElement && atual !== campoBusca.current && atual !== document.body) anterior.current = atual;
    if (!telaLarga()) { setGaveta(false); setBuscaAberta(true); }
    campoBusca.current?.focus();
    campoBusca.current?.select();
  }, []);
  useEffect(() => {
    const tecla = (ev: KeyboardEvent) => {
      const alvo = ev.target as HTMLElement | null;
      const digitando = !!alvo && (alvo.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName));
      const modal = !!document.querySelector("dialog[open]");
      if (modal) return;
      // No Mac o atalho e' so' o Cmd K: o Ctrl K fica com o campo de texto, onde apaga ate' o fim da linha. Com Shift ou
      // Alt a tecla e' do navegador (Ctrl Shift K abre o console do Firefox).
      const comando = ehMac() ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
      const k = (ev.key === "k" || ev.key === "K") && comando && !ev.altKey && !ev.shiftKey;
      const barra = ev.key === "/" && !digitando && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
      if (k || barra) {
        ev.preventDefault();
        irParaBusca();
      }
    };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [irParaBusca]);

  // Esc sobre a dica do menu recolhido a esconde ate' o mouse ou o foco sair dela (o kit: data-estado~="escondido")
  useEffect(() => {
    const tecla = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      const d = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(".k-menu .k-dica");
      if (!d) return;
      d.dataset.estado = "escondido";
      const limpar = () => d.removeAttribute("data-estado");
      d.addEventListener("mouseleave", limpar, { once: true });
      d.addEventListener("focusout", limpar, { once: true });
    };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, []);

  // fim da animacao do proprio menu (nao de um filho) tira a .k-casca--trocando; ouvido direto no elemento porque o
  // onAnimationEnd do React depende do nome do evento que o navegador expoe
  useEffect(() => {
    const menu = lateral.current?.querySelector(".k-menu");
    if (!menu) return;
    const fim = (ev: Event) => { if (ev.target === menu) setTrocando(false); };
    menu.addEventListener("animationend", fim);
    return () => menu.removeEventListener("animationend", fim);
  }, []);

  function alternarMenu() {
    if (larga) {
      const novo = !recolhido;
      setRecolhido(novo);
      setTrocando(true);
      try { localStorage.setItem(CHAVE_MENU, novo ? "recolhido" : "aberto"); } catch { /* sem armazenamento: vale so' agora */ }
    } else setGaveta(g => !g);
  }

  // o foco volta ao botao do menu pelo efeito da gaveta, quando ela fecha
  function fecharGaveta() { setGaveta(false); }

  function fecharFileira() { setBuscaAberta(false); botaoLupa.current?.focus(); }

  // Esc na busca do topo com a lista fechada: o foco volta para onde estava antes do atalho
  function sairDaBusca() {
    const volta = anterior.current;
    anterior.current = null;
    if (volta?.isConnected) volta.focus(); else campoBusca.current?.blur();
  }

  const rotuloMenu = larga ? (recolhido ? "Abrir o menu" : "Recolher o menu") : gaveta ? "Fechar o menu" : "Abrir o menu";

  const busca = (
    <Busca variante={larga ? "topo" : "linha"} ir={ir} campoRef={campoBusca}
      permitida={r => { const i = itemDe(r, usuario.perfil); return i === null || temPagina(usuario.perfil, i, usuario.permissoes); }}
      aoAbrir={larga ? undefined : () => setBuscaAberta(false)} aoEsc={larga ? sairDaBusca : fecharFileira} />
  );

  const classes = ["k-pagina", "k-casca", "ta"];
  if (recolhido) classes.push("k-casca--recolhido");
  if (copia) classes.push("k-casca--com-faixa");
  if (trocando && larga) classes.push("k-casca--trocando");

  return (
    <div className={classes.join(" ")} data-identidade="ta" data-estado={gaveta ? "aberto" : undefined}>
      {/* Primeira parada de Tab: pula o menu e a barra direto para a tela. So' move o foco: a navegacao por fragmento
          empilharia historico sem a origem e poria "conteudo" como secao na URL. */}
      <a className="k-casca__pular" href="#conteudo" onClick={ev => {
        ev.preventDefault();
        document.getElementById("conteudo")?.focus();
      }}>Pular para o conteúdo</a>

      <aside className="k-casca__lateral" id={`${id}-menu`} aria-label="Menu principal" ref={lateral}
        // na gaveta, navegar a fecha
        onClick={ev => { if ((ev.target as HTMLElement).closest("a")) setGaveta(false); }}>
        <div className="k-menu">
          <Link className="k-menu__marca" para={{ tela: "inicio" }} menu ir={ir} aria-label="Lotufo, ir para a Início">
            <Marca /><span className="k-menu__nome-marca" aria-hidden="true">Lotufo</span>
          </Link>
          <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-menu__fechar" aria-label="Fechar o menu"
            onClick={fecharGaveta}>
            {/* o mesmo icone do botao do topo, que a gaveta cobre: vira X com ela abrindo (#1004, kit.css) */}
            <IconeMenu />
          </button>
          <nav aria-label="Páginas">
            {grupos.map(g => {
              const idGrupo = g.rotulo ? `${id}-g-${g.itens[0]}` : undefined;
              return (
                // o titulo e a lista ficam direto na <nav>, como no kit (a folga entre os grupos depende disso)
                <Fragment key={g.itens[0]}>
                  {g.rotulo && <h2 className="k-menu__grupo" id={idGrupo}>{g.rotulo}</h2>}
                  <ul className="k-menu__lista" aria-labelledby={idGrupo}>
                    {g.itens.map(i => {
                      const item = ITENS[i];
                      return (
                        <li key={i} className="k-dica k-dica--direita">
                          <Link className="k-menu__item k-dica__gatilho" para={paraDoItem(i, usuario.perfil)} menu ir={ir} aria-current={aceso === i ? "page" : undefined}>
                            <IconeKit nome={item.icone} className="k-icone--24" />
                            <span className="k-menu__rotulo">{item.rotulo}</span>
                          </Link>
                          <span className="k-dica__texto" role="tooltip" aria-hidden="true" hidden={!recolhidoAgora}>{item.rotulo}</span>
                        </li>
                      );
                    })}
                  </ul>
                </Fragment>
              );
            })}
          </nav>
        </div>
      </aside>
      <button type="button" className="k-veu" aria-label="Fechar o menu" tabIndex={-1} hidden={!gaveta} onClick={fecharGaveta} />

      {/* com a gaveta aberta, a barra e a pagina atras do veu ficam inertes (nem Tab nem leitor de tela chegam a elas).
          `inert: ""` e' a forma do React 18, que nao conhece o atributo; no React 19 ele e' booleano (`inert={gaveta}`). */}
      <div className="k-casca__principal" ref={principal} {...(gaveta ? { inert: "" } : {})}>
        <header className="k-topo k-casca__topo">
          <div className="k-topo__barra">
            <button ref={botaoMenu} type="button" className="k-botao k-botao--contorno k-botao--icone k-topo__botao" aria-label={rotuloMenu}
              aria-controls={`${id}-menu`} aria-expanded={larga ? undefined : gaveta} onClick={alternarMenu}>
              <IconeMenu />
            </button>
            {larga && busca}
            <div className="k-topo__fim">
              {!larga && (
                <button ref={botaoLupa} type="button" className="k-botao k-botao--contorno k-botao--icone k-topo__botao k-topo__botao--busca"
                  aria-label="Abrir a busca" aria-expanded={buscaAberta} aria-controls={`${id}-linha-busca`}
                  onClick={() => setBuscaAberta(a => !a)}>
                  <IconeKit nome="lupa" />
                </button>
              )}
              {usuario.perfil !== "diretoria" && <Sino ir={ir} />}
              {usuario.perfil !== "diretoria" && <JanelaDoDia rota={rota} ir={ir} usuarioId={usuario.id} />}
              <Avatar usuario={usuario} ir={ir} />
            </div>
          </div>
          {!larga && (
            <div className="k-topo__linha-busca" id={`${id}-linha-busca`} hidden={!buscaAberta}>{buscaAberta && busca}</div>
          )}
          <Conferindo />
        </header>
        <main className="k-conteudo" id="conteudo" tabIndex={-1}>
          {aviso && (
            <div className="k-aviso k-aviso--info k-aviso--linha k-aviso--fechavel moldura-aviso-pagina" role="status">
              <IconeKit nome="info" className="k-aviso__icone" />
              <p className="k-aviso__texto">{aviso}</p>
              <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone k-aviso__fechar" aria-label="Fechar o aviso"
                onClick={aoFecharAviso}>
                <IconeKit nome="x" />
              </button>
            </div>
          )}
          {aviso && dica && (
            <div className="k-aviso k-aviso--info k-aviso--linha moldura-aviso-pagina">
              <IconeKit nome="info" className="k-aviso__icone" />
              <p className="k-aviso__texto">{dica.texto} <Link className="k-link" para={dica.para} ir={ir}>{dica.rotulo}</Link></p>
            </div>
          )}
          <ProvedorMensagens acimaDoRodape={copia}>{children}</ProvedorMensagens>
        </main>
      </div>
      {copia && (
        <div className="k-faixa-instalacao" role="alert">Instalação não autorizada: envio de e-mail e sincronização com o RM desligados.</div>
      )}
      {janela}
    </div>
  );
}

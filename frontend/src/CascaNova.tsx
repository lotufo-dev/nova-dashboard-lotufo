import { useEffect, useId, useRef, useState } from "react";
import Busca from "./Busca";
import { ehMac } from "./buscaDados";
import { Conta } from "./Casca";
import { IconeMenuTa, IconeTa, type NomeIconeTa } from "./iconesTa";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import { menuDe, ROTULO, rotaDoItem, temPagina, type IdArea, type ItemMenu } from "./navegacao";
import type { Ir } from "./rota";
import "./ta-tokens.css";
import "./ta-casca.css";

// Casca da identidade TA (docs/adr/0019, docs/identidade-ta.md), nas rotas Inicio e Medicoes (App.tsx): menu lateral de 290 px
// (90 recolhido) a partir de 1280 px, gaveta com veu abaixo disso, barra do topo com o botao do menu, a busca unica, o
// sino (link para os Avisos, sem bolinha nem contagem) e a conta. O menu e' o de hoje: `menuDe(perfil, permissoes)`, os
// mesmos nomes e enderecos; area com uma pagina e' item direto, area com varias abre a lista dela. A area Sistema vem
// sob o titulo "Sistema". Raiz `.ta` com data-identidade="ta": o CSS (ta-casca.css) so' vale dentro dela. A pagina entra
// como `children`, dentro de <main id="conteudo" class="ta-conteudo">. Sem titulo, sem saudacao e sem faixa de dados de exemplo.

const CHAVE_MENU = "menu-lateral-ta";
const LARGO = "(min-width: 1280px)";

function telaLarga(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(LARGO).matches;
}

/** A escolha guardada no computador: recolhido ou largo (padrao largo). */
function recolhidoGuardado(): boolean {
  try { return localStorage.getItem(CHAVE_MENU) === "recolhido"; } catch { return false; }
}

const ICONE_DA_AREA: Record<IdArea, NomeIconeTa> = {
  painel: "inicio", medicoes: "medicoes", obras: "obras", financeiro: "financeiro", prazos: "prazos", orgaos: "orgaos",
  licitacoes: "licitacoes", documentos: "documentos", sistema: "admin",
};
const ICONE_DO_SISTEMA: Partial<Record<ItemMenu, NomeIconeTa>> = { "ancoras-docusign": "documentos", admin: "admin", conta: "conta" };

export default function CascaNova({ usuario, marcado, ir, children }: {
  usuario: Usuario; marcado: ItemMenu | null; ir: Ir; children: React.ReactNode;
}) {
  const [recolhido, setRecolhido] = useState(recolhidoGuardado);
  const [larga, setLarga] = useState(telaLarga);
  const [gaveta, setGaveta] = useState(false);
  const id = useId();
  const lateral = useRef<HTMLElement>(null);
  const botaoMenu = useRef<HTMLButtonElement>(null);
  const botaoBusca = useRef<HTMLButtonElement>(null);
  const linhaBusca = useRef<HTMLDivElement>(null);
  const [buscaAberta, setBuscaAberta] = useState(false);

  const areas = menuDe(usuario.perfil, usuario.permissoes);
  const principais = areas.filter(a => a.id !== "sistema");
  const sistema = areas.find(a => a.id === "sistema");
  const daMarcada = areas.find(a => marcado !== null && a.paginas.includes(marcado))?.id;
  const [abertas, setAbertas] = useState<IdArea[]>(daMarcada ? [daMarcada] : []);

  // a area da pagina aberta fica aberta (a navegacao pode trocar de area sem remontar a casca); ajuste durante a
  // renderizacao, quando a area marcada muda
  const [areaVista, setAreaVista] = useState(daMarcada);
  if (daMarcada !== areaVista) {
    setAreaVista(daMarcada);
    if (daMarcada && !abertas.includes(daMarcada)) setAbertas([...abertas, daMarcada]);
  }

  // ao passar para o computador a gaveta nao faz mais sentido: fecha
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(LARGO);
    const mudou = (ev: MediaQueryListEvent) => { setLarga(ev.matches); if (ev.matches) { setGaveta(false); setBuscaAberta(false); } };
    m.addEventListener("change", mudou);
    return () => m.removeEventListener("change", mudou);
  }, []);

  // gaveta aberta: o foco vai para o menu e o Esc fecha, devolvendo o foco ao botao
  useEffect(() => {
    if (!gaveta) return;
    lateral.current?.querySelector<HTMLElement>("a, button")?.focus();
    const tecla = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      setGaveta(false);
      botaoMenu.current?.focus();
    };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [gaveta]);

  // abaixo de 1280 px a busca e' uma fileira sob a barra: o foco vai para o campo; o Esc fecha e devolve o foco ao botao
  const fileiraAberta = !larga && buscaAberta;
  useEffect(() => {
    if (!fileiraAberta) return;
    linhaBusca.current?.querySelector<HTMLElement>("input")?.focus();
    const tecla = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      setBuscaAberta(false);
      botaoBusca.current?.focus();
    };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [fileiraAberta]);

  // navegar por um resultado fecha a fileira e devolve o foco ao botao
  const irDaBusca: Ir = (destino, opcoes) => {
    setBuscaAberta(false);
    botaoBusca.current?.focus();
    ir(destino, opcoes);
  };

  function guardar(novo: boolean) {
    setRecolhido(novo);
    try { localStorage.setItem(CHAVE_MENU, novo ? "recolhido" : "largo"); } catch { /* sem armazenamento: vale so' agora */ }
  }

  function alternarMenu() {
    if (larga) guardar(!recolhido);
    else setGaveta(g => !g);
  }

  const recolhidoAgora = larga && recolhido;

  function alternarArea(area: IdArea) {
    // recolhido so' ha' icones: abrir a lista de uma area abre o menu junto
    if (recolhidoAgora) guardar(false);
    setAbertas(a => (a.includes(area) ? a.filter(x => x !== area) : [...a, area]));
  }

  function titulo(i: ItemMenu) { return recolhidoAgora ? ROTULO[i] : undefined; }

  function itemDireto(i: ItemMenu, icone: NomeIconeTa) {
    return (
      <li key={i}>
        <Link className="ta-item" para={rotaDoItem(i)} menu ir={ir} title={titulo(i)} aria-current={marcado === i ? "page" : undefined}>
          <IconeTa nome={icone} />
          <span className="ta-item__rotulo">{ROTULO[i]}</span>
        </Link>
      </li>
    );
  }

  const temAvisos = temPagina(usuario.perfil, "avisos", usuario.permissoes);

  return (
    <div className="ta" data-identidade="ta" data-menu={recolhido ? "recolhido" : "largo"} data-gaveta={gaveta ? "aberta" : "fechada"}>
      {/* Primeira parada de Tab: pula o menu e a barra direto para a tela. So' move o foco: a navegacao por fragmento
          empilharia historico sem a origem e poria "conteudo" como secao na URL. */}
      <a className="ta-pular" href="#conteudo" onClick={ev => {
        ev.preventDefault();
        document.getElementById("conteudo")?.focus();
      }}>Pular para o conteúdo</a>

      <aside className="ta-lateral" id={`${id}-menu`} aria-label="Menu lateral" ref={lateral}
        // gaveta aberta: navegar a fecha
        onClick={ev => { if ((ev.target as HTMLElement).closest("a")) setGaveta(false); }}>
        <div className="ta-marca" aria-hidden="true"><span className="ta-marca__simbolo">L</span><span className="ta-marca__nome">Lotufo</span></div>
        <nav aria-label="Navegação principal">
          <p className="ta-grupo" id={`${id}-grupo-menu`}>Menu</p>
          <ul className="ta-itens" aria-labelledby={`${id}-grupo-menu`}>
            {principais.map(a => {
              if (a.paginas.length === 1) return itemDireto(a.paginas[0], ICONE_DA_AREA[a.id]);
              const aberta = abertas.includes(a.id);
              const acesa = marcado !== null && a.paginas.includes(marcado);
              return (
                <li key={a.id}>
                  <button type="button" className="ta-item" aria-expanded={aberta} aria-controls={`${id}-${a.id}`}
                    data-ativa={acesa ? "true" : undefined} title={recolhidoAgora ? a.rotulo : undefined} onClick={() => alternarArea(a.id)}>
                    <IconeTa nome={ICONE_DA_AREA[a.id]} />
                    <span className="ta-item__rotulo">{a.rotulo}</span>
                    <IconeTa nome="seta" className="ta-seta" />
                  </button>
                  <ul className="ta-subitens" id={`${id}-${a.id}`} hidden={!aberta}>
                    {a.paginas.map(i => (
                      <li key={i}>
                        <Link className="ta-subitem" para={rotaDoItem(i)} menu ir={ir} aria-current={marcado === i ? "page" : undefined}>{ROTULO[i]}</Link>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
          {sistema && (
            <>
              <p className="ta-grupo" id={`${id}-grupo-sistema`}>Sistema</p>
              <ul className="ta-itens" aria-labelledby={`${id}-grupo-sistema`}>
                {sistema.paginas.map(i => itemDireto(i, ICONE_DO_SISTEMA[i] ?? "admin"))}
              </ul>
            </>
          )}
        </nav>
      </aside>
      <button type="button" className="ta-veu" aria-label="Fechar o menu" hidden={!gaveta} onClick={() => setGaveta(false)} />

      <div className="ta-principal">
        <header className="ta-topo">
          <div className="ta-topo__dentro">
            <button ref={botaoMenu} type="button" className="ta-quadrado" aria-label="Menu" aria-controls={`${id}-menu`}
              aria-expanded={larga ? !recolhido : gaveta} onClick={alternarMenu}>
              <IconeMenuTa />
            </button>
            {larga && (
              <div className="ta-busca">
                <Busca perfil={usuario.perfil} ir={ir} />
                <kbd className="ta-busca__atalho" aria-hidden="true">{ehMac() ? "⌘ K" : "Ctrl K"}</kbd>
              </div>
            )}
            <div className="ta-topo__fim">
              {!larga && (
                <button ref={botaoBusca} type="button" className="ta-quadrado ta-quadrado--busca" aria-label="Buscar"
                  aria-expanded={buscaAberta} onClick={() => setBuscaAberta(a => !a)}>
                  <IconeTa nome="busca" />
                </button>
              )}
              {temAvisos && (
                <Link className="ta-quadrado ta-quadrado--sino" para={{ tela: "avisos" }} menu ir={ir} aria-label="Ir para os avisos">
                  <IconeTa nome="sino" />
                </Link>
              )}
              <Conta usuario={usuario} ir={ir} />
            </div>
          </div>
          {fileiraAberta && (
            <div className="ta-busca-linha" ref={linhaBusca}>
              <Busca perfil={usuario.perfil} ir={irDaBusca} />
            </div>
          )}
        </header>
        <main className="ta-conteudo" id="conteudo" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}

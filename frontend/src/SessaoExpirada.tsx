import { useEffect, useRef } from "react";
import { api, ApiErro, setCsrf } from "./api";
import { FormularioEntrar } from "./entrarComum";
import { NOME_DA_MARCA, type Usuario } from "./Login";
import { EVENTO_JANELA } from "./pecasKit";
import { confirmarRecarga } from "./rascunho";

// A JANELA "SESSAO EXPIRADA" (tela Entrar aprovada em 03/12/2026; docs/adr/0022): quando um pedido volta 401 no meio do
// trabalho, ela entra por cima da tela que esta' aberta, SEM desmonta-la: o que foi digitado continua la' quando a janela
// fecha. E' a .k-janela--presa do kit num <dialog> com showModal: nao fecha com Esc, com clique fora nem com X (nao tem
// X). O e-mail vem travado; o foco vai para a Senha; "Entrar com outra conta" pergunta antes, se ha' rascunho, e leva a'
// tela Entrar no mesmo endereco. Quando a aba volta ao foco, confere quem esta' logado: se a mesma pessoa entrou em
// outra aba, a janela fecha sozinha (com o CSRF novo); se foi outra pessoa, a pagina recarrega.

const TITULO = `Sessão expirada · ${NOME_DA_MARCA}`;
const TRAVA = "entrar-travado";

export default function SessaoExpirada({ usuario, aoEntrar, aoEntrarComOutraConta }: {
  usuario: Usuario;
  /** a sessao voltou (pela janela ou por outra aba, a mesma pessoa): o App fecha a janela */
  aoEntrar: () => void;
  /** a pessoa quer entrar com outra conta: o App mostra a tela Entrar inteira, no mesmo endereco */
  aoEntrarComOutraConta: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const aberta = useRef(true);
  const conferindo = useRef(false);

  // abre ao montar e fecha ao desmontar; o titulo da aba diz a janela e volta ao da tela quando ela fecha
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    aberta.current = true;
    // jsdom (testes) nao implementa showModal: la' a janela so' abre
    if (!d.open) { if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", ""); }
    // a pilha de mensagens sobe para a camada da janela (senao fica atras do veu e o Desfazer expira inerte)
    document.dispatchEvent(new Event(EVENTO_JANELA));
    // o showModal leva o foco ao primeiro campo (o e-mail travado): o foco e' da Senha
    d.querySelector<HTMLInputElement>('input[name="senha"]')?.focus();
    const anterior = document.title;
    document.title = TITULO;
    // a pagina atras nao rola enquanto a janela esta' aberta (entrar.css)
    document.documentElement.classList.add(TRAVA);
    return () => {
      aberta.current = false;
      document.documentElement.classList.remove(TRAVA);
      if (d.open) { if (typeof d.close === "function") d.close(); else d.removeAttribute("open"); }
      document.dispatchEvent(new Event(EVENTO_JANELA));    // e volta para a casca
      if (document.title === TITULO) document.title = anterior;
    };
  }, []);

  // presa: o Esc do navegador nao fecha (cancel), e se algo a fechar enquanto deve estar aberta, ela reabre
  function aoCancelar(ev: React.SyntheticEvent) { ev.preventDefault(); }
  function aoFechar() {
    const d = ref.current;
    if (d && aberta.current && !d.open && typeof d.showModal === "function") { d.showModal(); document.dispatchEvent(new Event(EVENTO_JANELA)); }
  }

  // o Tab fica dentro da janela (o <dialog> modal deixa o foco sair para a barra do navegador)
  function prenderTab(ev: React.KeyboardEvent<HTMLDialogElement>) {
    // o Esc tambem nao sobe: os atalhos da pagina atras (fechar a busca, um menu) nao agem por baixo da janela
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); return; }
    if (ev.key !== "Tab") return;
    const alvos = [...(ref.current?.querySelectorAll<HTMLElement>("input, button") ?? [])]
      .filter(el => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0);
    if (!alvos.length) return;
    const primeiro = alvos[0], ultimo = alvos[alvos.length - 1];
    if (ev.shiftKey && document.activeElement === primeiro) { ev.preventDefault(); ultimo.focus(); }
    else if (!ev.shiftKey && document.activeElement === ultimo) { ev.preventDefault(); primeiro.focus(); }
  }

  // a aba voltou ao foco com a janela aberta: alguem pode ter entrado em outra aba
  useEffect(() => {
    async function conferir() {
      if (!aberta.current || conferindo.current || document.visibilityState === "hidden") return;
      conferindo.current = true;
      try {
        const eu = await api<Usuario & { csrf?: string }>("/api/auth/eu");
        if (!aberta.current) return;
        if (eu.id === usuario.id) {
          if (eu.csrf) setCsrf(eu.csrf);
          aoEntrar();
        } else {
          location.reload();
        }
      } catch (e) {
        // 401: continua sem sessao, a janela fica; outra falha (rede) tambem nao decide nada
        if (!(e instanceof ApiErro)) console.error(e);
      } finally {
        conferindo.current = false;
      }
    }
    const aoVoltar = () => { void conferir(); };
    document.addEventListener("visibilitychange", aoVoltar);
    window.addEventListener("focus", aoVoltar);
    return () => {
      document.removeEventListener("visibilitychange", aoVoltar);
      window.removeEventListener("focus", aoVoltar);
    };
  }, [usuario.id, aoEntrar]);

  function entrou(eu: Usuario) {
    // o CSRF novo ja' foi guardado pelo formulario (setCsrf da resposta do login); outra pessoa nao entra por aqui (o
    // e-mail e' travado), mas se o servidor disser outra, a pagina recarrega para nao misturar as duas
    if (eu.id !== usuario.id) { location.reload(); return; }
    aoEntrar();
  }

  function outraConta() {
    if (!confirmarRecarga()) return;
    aoEntrarComOutraConta();
  }

  return (
    <dialog ref={ref} className="k-janela k-janela--estreita k-janela--presa" aria-labelledby="sessao-titulo" aria-describedby="sessao-texto"
      onCancel={aoCancelar} onClose={aoFechar} onKeyDown={prenderTab}>
      <div className="k-janela__cabeca">
        <div className="k-janela__titulos">
          <h2 className="k-janela__titulo" id="sessao-titulo">Sessão expirada</h2>
          <p className="k-janela__texto" id="sessao-texto">Entre novamente para continuar de onde parou. O que você preencheu nesta página continua aqui.</p>
        </div>
      </div>
      <FormularioEntrar idBase="sessao" className="k-janela__corpo" emailFixo={usuario.email} focoInicial="senha" aoEntrar={entrou} />
      <div className="k-janela__pe k-botao-lista k-botao-lista--rodape">
        <button type="button" className="k-link" onClick={outraConta}>Entrar com outra conta</button>
      </div>
    </dialog>
  );
}

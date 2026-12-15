import { navegarComContinuidade } from "./movimentoQueOrienta";
import { cliqueSimples, hrefDe, ir, type Busca, type Ir, type Rota } from "./rota";

// Fica fora de rota.tsx para o fast refresh: aquele arquivo so' exporta funcoes e tipos.
/** <a> que navega pelo roteador. Mesmo `href` real: copiar o link, abrir em nova aba e o leitor de tela
 *  ("link") funcionam como em qualquer pagina. `menu` marca o link do menu: ele nao guarda origem. `continuidade`
 *  (#1009): a linha do link cresce e vira a pagina seguinte, onde o navegador tem a transicao de vista. */
export function Link({ para, busca, secao, menu, continuidade, ir: irPor = ir, children, ...resto }:
    { para: Rota; busca?: Busca; secao?: string; menu?: boolean; continuidade?: boolean; ir?: Ir; children: React.ReactNode }
    & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">) {
  return (
    <a href={hrefDe(para, busca, secao)} {...resto}
      onClick={ev => {
        if (!cliqueSimples(ev)) return;
        ev.preventDefault();
        const navegar = () => irPor(para, { busca, secao, menu });
        if (continuidade) navegarComContinuidade(ev.currentTarget, navegar); else navegar();
      }}>
      {children}
    </a>
  );
}

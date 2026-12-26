import { useCallback, useId, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import { baixarArquivo, comPontoFinal, mensagemDeErro, type ProgressoAoBaixar } from "./api";
import { Girador, IconeKit } from "./iconesKit";
import { useMensagem } from "./mensagemFlutuante";
import { Falha } from "./pecasKit";
import { cliqueSimples } from "./rota";

// As pecas de arquivo do kit: baixar com retorno (pedido do dono, 25/12/2026: "quando eu clicar em baixar, aparecer um
// retorno de que algo está baixando"). O link simples para a rota do arquivo nao dizia nada enquanto baixava e, na recusa,
// trocava o sistema pelo texto tecnico do servidor. Aqui o clique responde na hora, e o fim e a falha tem lugar certo.
// "Baixa" fica para o pagamento no RM (GLOSSARY.md): aqui e' sempre "baixar".

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

// ------------------------------------------------------------------------------------------------------------- baixar

/** O "Baixando…" fica na tela ao menos isto: na rede local o arquivo chega em dezenas de milissegundos e o texto
 *  piscaria. So' o texto espera; o arquivo ja' foi salvo. */
export const MS_MINIMO_BAIXANDO = 300;
/** A porcentagem so' entra no arquivo que passou disto: no rapido, o numero piscaria no botao. */
export const MS_SEM_PORCENTAGEM = 1000;

/** Quem pede o arquivo: `baixarArquivo`, `baixarArquivoForm` ou `baixarArquivoJson` (api.ts), que devolvem o nome que o
 *  servidor deu. */
export type PedirArquivo = (aoProgresso: (p: ProgressoAoBaixar) => void) => Promise<string | void>;

export type OpcoesAoBaixar = {
  /** O nome do arquivo enquanto o servidor nao diz o dele: a falha o usa ("Não foi possível baixar FRC.pdf"). */
  nome: string;
  /** A segunda linha do "Baixado: …" (o recorte do CSV). */
  detalhe?: string;
  /** A recusa que a tela resolve do jeito dela (o quadro que mudou, a FRC desatualizada): `true`, e a falha nao aparece. */
  aoFalhar?: (erro: unknown) => boolean | void;
  /** Para onde o foco volta em "Tentar novamente"; sem ele, quem tinha o foco no clique. */
  origem?: HTMLElement | null;
};

export type ControleDeBaixar = {
  baixando: boolean;
  /** "Baixando…" ou "Baixando… 40%". */
  texto: string;
  falha: { motivo: string; aoTentar: () => void } | null;
  /** Baixa e mostra o retorno; devolve se deu certo. Com um pedido em curso, nao pede outro. */
  baixar: (pedir: PedirArquivo, op: OpcoesAoBaixar) => Promise<boolean>;
  /** De `FalhaAoBaixar`: diz que a tela tem lugar para a falha; devolve a retirada. */
  darLugar: () => () => void;
};

type EstadoAoBaixar = Pick<ControleDeBaixar, "baixando" | "falha"> & { pct: number | null };
const PARADO: EstadoAoBaixar = { baixando: false, pct: null, falha: null };

/** O retorno de baixar para a tela que tem o proprio botao (o arquivo que nasce de um POST) ou que da' lugar a' falha. O
 *  fim vai na mensagem flutuante, "Baixado: <nome>". A falha vai em <FalhaAoBaixar>, se a tela tiver uma montada; sem
 *  ela, ou com a pagina ja' trocada, na mensagem flutuante, que fica ate' ser lida. Sair da pagina nao cancela: a pessoa
 *  pediu o arquivo, e ele chega. */
export function useBaixar(): ControleDeBaixar {
  const mostrar = useMensagem();
  const chave = useId();
  const [estado, setEstado] = useState<EstadoAoBaixar>(PARADO);
  const emCurso = useRef(false);
  const lugares = useRef(0);
  const darLugar = useCallback(() => { lugares.current += 1; return () => { lugares.current -= 1; }; }, []);

  const baixar = useCallback(async function baixar(pedir: PedirArquivo, op: OpcoesAoBaixar): Promise<boolean> {
    if (emCurso.current) return false;
    emCurso.current = true;
    const inicio = Date.now();
    const minimo = new Promise<void>(ok => { setTimeout(ok, MS_MINIMO_BAIXANDO); });
    const origem = op.origem ?? (document.activeElement as HTMLElement | null);
    const deNovo = () => { if (origem?.isConnected) origem.focus(); void baixar(pedir, { ...op, origem }); };
    let fim = PARADO;
    setEstado({ baixando: true, pct: null, falha: null });
    try {
      const nome = await pedir(({ recebidos, total }) => {
        if (Date.now() - inicio < MS_SEM_PORCENTAGEM) return;
        const pct = Math.min(100, Math.floor((recebidos / total) * 100));
        setEstado(e => (e.pct === pct ? e : { ...e, pct }));
      });
      await minimo;
      mostrar({ titulo: `Baixado: ${nome || op.nome}`, texto: op.detalhe, chave });
      return true;
    } catch (e) {
      await minimo;
      if (op.aoFalhar?.(e) === true) return false;
      const motivo = comPontoFinal(mensagemDeErro(e));
      if (lugares.current > 0) fim = { ...PARADO, falha: { motivo, aoTentar: deNovo } };
      else {
        mostrar({
          titulo: `Não foi possível baixar ${op.nome}`, texto: motivo, tom: "alerta", permanente: true, chave,
          // o link pode estar longe do canto, ou ja' ter saido da tela: a resposta aparece onde a pessoa clicou
          acao: { rotulo: "Tentar novamente", aoClicar: () => { mostrar({ titulo: `Baixando ${op.nome}…`, tom: "info", icone: "baixar", chave }); deNovo(); } },
        });
      }
      return false;
    } finally {
      emCurso.current = false;
      setEstado(fim);
    }
  }, [mostrar, chave]);

  return { baixando: estado.baixando, falha: estado.falha, texto: estado.pct === null ? "Baixando…" : `Baixando… ${estado.pct}%`, baixar, darLugar };
}

/** O lugar da falha na tela (acima do cartao, no corpo da janela): fica sempre montada, sem desenhar nada, e com ela a
 *  falha de `controle` aparece aqui, com o motivo e "Tentar novamente", e nao na mensagem flutuante. */
export function FalhaAoBaixar({ controle }: { controle: ControleDeBaixar }) {
  const { darLugar, falha } = controle;
  useLayoutEffect(darLugar, [darLugar]);      // sai junto com a pagina: a falha que chega depois vai na mensagem
  return falha && <Falha aoTentar={falha.aoTentar}><strong>Não foi possível baixar.</strong> {falha.motivo}</Falha>;
}

type PropsDeBaixar = Omit<OpcoesAoBaixar, "origem"> & {
  /** A rota do arquivo (GET). O que nasce de um POST nao tem endereco: use `useBaixar` com o botao da tela. */
  href: string;
  /** "link" (.k-link, o padrao), "botao" (.k-botao, com o icone de baixar) ou "icone" (so' o icone, na linha de tabela). */
  cara?: "link" | "botao" | "icone";
  /** Do botao. */
  tom?: "contorno" | "cheio" | "texto"; pequeno?: boolean;
  /** Poe o icone de baixar tambem no link. */
  icone?: boolean;
  /** Do `useBaixar` da tela, quando ela da' lugar a' falha com <FalhaAoBaixar>. */
  controle?: ControleDeBaixar;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick" | "children" | "download">
  & ({ cara: "icone"; "aria-label": string; children?: undefined } | { cara?: "link" | "botao"; children: ReactNode });

/** Todo arquivo que a pessoa baixa: o clique vira "Baixando…" na hora, com o girador, e o segundo e' ignorado; no fim,
 *  "Baixado: <nome que o servidor deu>"; na falha, o motivo e "Tentar novamente", sem sair da pagina. Continua sendo um
 *  link de verdade: abrir em outra aba, copiar o endereco e o leitor de tela ("link") funcionam como antes. */
export function Baixar({
  href, nome, detalhe, aoFalhar, cara = "link", tom = cara === "icone" ? "texto" : "contorno", pequeno = cara === "icone", icone = cara !== "link",
  controle: daTela, className, style, children, "aria-label": rotulo, ...resto
}: PropsDeBaixar) {
  const proprio = useBaixar();
  const { baixando, texto, baixar } = daTela ?? proprio;
  // a largura do clique ("auto" no link em texto corrido): "Baixando…" e' mais curto que "Exportar CSV", e os vizinhos andariam
  const [largura, setLargura] = useState<string>();
  const classes = cara === "link" ? cx("k-link", icone && "k-link--icone")
    : cx("k-botao", `k-botao--${tom}`, pequeno && "k-botao--pequeno", cara === "icone" && "k-botao--icone");
  return (
    <>
      <a {...resto} href={href} className={cx(classes, className)} style={baixando ? { ...style, minWidth: largura } : style}
        aria-busy={baixando || undefined} aria-disabled={baixando || undefined}
        // o nome acompanha o que se ve ("Baixando… 40%") e continua dizendo qual arquivo
        aria-label={baixando && rotulo ? `${texto}: ${rotulo}` : rotulo}
        onClick={ev => {
          if (!cliqueSimples(ev)) return;          // Ctrl, ⌘, Shift, botao do meio: o navegador abre a rota
          ev.preventDefault();
          if (ev.detail > 1) return;               // o segundo clique de um clique duplo, com o arquivo ja' entregue
          if (!baixando) setLargura(getComputedStyle(ev.currentTarget).width);
          void baixar(p => baixarArquivo(href, nome, p), { nome, detalhe, aoFalhar, origem: ev.currentTarget });
        }}>
        {baixando ? <><Girador className={icone ? undefined : "k-icone--16"} />{cara !== "icone" && texto}</>
          : <>{icone && <IconeKit nome="baixar" />}{children}</>}
      </a>
      {/* a regiao viva existe antes do clique (o leitor de tela so' anuncia a mudanca do que ja' estava la'); o fim e a
          falha sao anunciados pela mensagem */}
      <span className="k-so-leitor" aria-live="polite">{baixando ? "Baixando o arquivo." : ""}</span>
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { IconeSetaSeloTa, IconeTa } from "./iconesTa";
import "./ta-pecas.css";

// Pecas comuns da identidade TA (docs/identidade-ta.md): o que mais de uma tela usa. Nasceram na Inicio e vieram para
// ca' quando a tela Medicoes precisou delas (issue #923). A aparencia mora em `ta-pecas.css`; a tela nao escreve outra
// peca com a mesma funcao.

export type TomDoSelo = "bom" | "ruim" | "alerta" | "neutro" | "info";

/** O selo da TA: situacao, prazo ou variacao. `pequeno` e' o de linha de tabela (22 px); `seta` poe a seta cheia antes
 *  do texto (sobe ou desce). O resto das propriedades vai para o <span> (role, aria-label, tabIndex). */
export function SeloTa({ tom, pequeno = false, seta, className, children, ...resto }:
    { tom: TomDoSelo; pequeno?: boolean; seta?: "sobe" | "desce" } & React.HTMLAttributes<HTMLSpanElement>) {
  const classes = ["ta-selo", pequeno && "ta-selo--p", `ta-selo--${tom}`, seta && "ta-selo--seta", className].filter(Boolean).join(" ");
  return <span className={classes} {...resto}>{seta && <IconeSetaSeloTa sobe={seta === "sobe"} />}{children}</span>;
}

/** Abas de uma peca: botoes com `aria-pressed`, um por opcao. `grande` e' a fileira alta do cabecalho de uma lista;
 *  `quantidade` vira o contador ao lado do rotulo. Quem chama decide o que a escolha faz (estado, busca do endereco). */
export function AbasTa<T extends string>({ rotulo, opcoes, valor, aoEscolher, grande = false }: {
  rotulo: string; opcoes: readonly { id: T; rotulo: string; quantidade?: number }[]; valor: T; aoEscolher: (id: T) => void; grande?: boolean;
}) {
  return (
    <div className={grande ? "ta-abas ta-abas--g" : "ta-abas"} role="group" aria-label={rotulo}>
      {opcoes.map(o => (
        <button key={o.id} type="button" aria-pressed={valor === o.id} onClick={() => aoEscolher(o.id)}>
          {o.rotulo}
          {o.quantidade !== undefined && <span className="ta-conta">{o.quantidade.toLocaleString("pt-BR")}</span>}
        </button>
      ))}
    </div>
  );
}

/** Menu de botao ("⋯", "Filtrar"): `aria-haspopup="menu"`, Esc e clique fora fecham, e o foco volta ao botao. */
export function MenuTa({ rotulo, icone, classe, texto, children }:
    { rotulo?: string; icone: "mais" | "filtrar"; classe: string; texto?: string; children: React.ReactNode }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const fechar = () => { setAberto(false); botao.current?.focus(); };
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    raiz.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  const teclar = (ev: React.KeyboardEvent) => {
    if (ev.key === "Escape" && aberto) { ev.stopPropagation(); fechar(); return; }
    if (!aberto || (ev.key !== "ArrowDown" && ev.key !== "ArrowUp")) return;
    const itens = [...(raiz.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const aqui = itens.indexOf(document.activeElement as HTMLElement);
    itens[(aqui + (ev.key === "ArrowDown" ? 1 : itens.length - 1)) % itens.length]?.focus();
    ev.preventDefault();
  };
  return (
    <div className="ta-menu" ref={raiz} onKeyDown={teclar}>
      <button type="button" ref={botao} className={classe} aria-haspopup="menu" aria-expanded={aberto} aria-label={rotulo}
        onClick={() => setAberto(a => !a)}>
        <IconeTa nome={icone} />{texto}
      </button>
      {aberto && <div className="ta-menu__lista" role="menu" onClick={fechar}>{children}</div>}
    </div>
  );
}

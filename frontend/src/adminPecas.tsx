import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, mensagemDeErro } from "./api";
import { textoDaObra } from "./administracao";
import { Girador, IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Esqueleto, Falha, Pares as ParesKit, Selo, type TomSelo } from "./pecasKit";
import type { Ir } from "./rota";

// Pecas da Administracao que o kit nao tem pronto (o resto vem de pecasKit.tsx): os icones dos cartoes de servico, os
// pares rotulo/valor, o pe' do cartao, a obra e a medicao como link e a leitura de uma rota com espera e falha.

/* ------------------------------------------------------------------------------------------------- icones */

// Os tracos dos icones dos cartoes de servico (prototipo aprovado; o iconesKit, compartilhado, nao os tem).
const TRACOS = {
  rm: "M12 3.5c4.1 0 7.5 1.2 7.5 2.75S16.1 9 12 9 4.5 7.8 4.5 6.25 7.9 3.5 12 3.5z M4.5 6.25v11.5c0 1.5 3.4 2.75 7.5 2.75s7.5-1.25 7.5-2.75V6.25 M4.5 12c0 1.5 3.4 2.75 7.5 2.75s7.5-1.25 7.5-2.75",
  robo: "M5 8.5h14v10.5H5z M12 4.5v4 M12 4.5h.01 M9.2 13h.01 M14.8 13h.01 M9.5 16h5 M2.5 12.5v3 M21.5 12.5v3",
  radar: "M12 21a9 9 0 100-18 9 9 0 000 18z M12 16.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9z M12 12l5.5-5.5 M12 12h.01",
  servidor: "M4 4.5h16v6H4z M4 13.5h16v6H4z M7.5 7.5h.01 M7.5 16.5h.01 M11 7.5h5.5 M11 16.5h5.5",
  nuvem: "M7 18.5a4.5 4.5 0 01-.6-8.96A6 6 0 0117.7 8.6 5 5 0 0117.5 18.5z M12 11.5v5 M9.8 14.3l2.2 2.2 2.2-2.2",
  cadeado: "M5.5 10.5h13v10h-13z M8.5 10.5V7.5a3.5 3.5 0 017 0v3 M12 14.5v2.5",
  mail: "M3.5 5.5h17v13h-17z M3.5 6.5l8.5 6.5 8.5-6.5",
  escudo: "M12 3l7.5 2.8v5.7c0 4.6-3.2 8.1-7.5 9.5-4.3-1.4-7.5-4.9-7.5-9.5V5.8z M9 12l2 2 4-4",
  atualizar: "M20 12a8 8 0 11-2.34-5.66 M20 4.5v4.5h-4.5",
  maisSinal: "M12 5v14 M5 12h14",
  olho: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z M12 15a3 3 0 100-6 3 3 0 000 6z",
} as const;
export type NomeIconeAd = keyof typeof TRACOS;

export function IconeAd({ nome, className }: { nome: NomeIconeAd; className?: string }) {
  return (
    <svg className={`k-icone${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d={TRACOS[nome]} /></svg>
  );
}

/* --------------------------------------------------------------------------------------- textos pequenos */

export const Traco = () => <span className="k-vazio-valor">—</span>;
export const Sub = ({ children }: { children: ReactNode }) => <span className="k-tabela__sub">{children}</span>;
export const Fraco = ({ children }: { children: ReactNode }) => <span className="k-texto-fraco">{children}</span>;
export const Nota = ({ children }: { children: ReactNode }) => <p className="k-apoio k-apoio--pequeno">{children}</p>;
export const Ruim = ({ children }: { children: ReactNode }) => <span className="k-prazo k-prazo--texto k-prazo--ruim">{children}</span>;

/** O selo pequeno da tabela (Selo do kit com o tom do servidor; "neutro" e' o cinza). */
export function SeloP({ tom, children }: { tom: TomSelo; children: ReactNode }) {
  return <Selo tom={tom} pequeno>{children}</Selo>;
}

/** Os pares rotulo/valor em linha do cartao de servico (Pares do kit com `linha`), escritos como [rotulo, valor, "ruim"?]:
 *  `ruim` pinta o valor de vermelho. */
export function Pares({ itens }: { itens: [string, ReactNode, ("ruim" | undefined)?][] }) {
  return <ParesKit linha pares={itens.map(([rotulo, valor, tom]) => ({ rotulo, valor: tom === "ruim" ? <Ruim>{valor}</Ruim> : valor, num: true }))} />;
}

/** O pe' do cartao: os botoes a' esquerda e os links a' direita. */
export function PeCartao({ esquerda, direita }: { esquerda?: ReactNode; direita?: ReactNode }) {
  return (
    <div className="k-cartao__pe">
      {esquerda && <div className="k-botao-lista">{esquerda}</div>}
      {direita && <div className="k-botao-lista">{direita}</div>}
    </div>
  );
}

/** O rodape do cartao da tabela: a frase da contagem e, com `botoes`, o "Carregar mais" (k-paginacao--mais). `falha`: por
 *  que o "Carregar mais" nao trouxe nada, logo abaixo dele, e nao no alto da lista comprida. */
export function RodapeTabela({ esquerda, botoes, direita, falha }: { esquerda: ReactNode; botoes?: ReactNode; direita?: ReactNode; falha?: string }) {
  const pe = useRef<HTMLDivElement>(null);
  useNaVista(falha, () => recusaEm(pe.current));
  if (botoes) {
    return (
      <div className="k-cartao__pe" ref={pe}>
        <div className="k-paginacao k-paginacao--mais"><p className="k-paginacao__resumo">{esquerda}</p><div className="k-botao-lista">{botoes}</div></div>
        {falha && <div className="ad-pe-falha"><Aviso tom="ruim" linha papel="alert">{falha}</Aviso></div>}
      </div>
    );
  }
  return (
    <div className="k-cartao__pe">
      <p className="k-texto k-texto-fraco">{esquerda}</p>
      {direita && <p className="k-texto k-texto-fraco">{direita}</p>}
    </div>
  );
}

/** O "Carregar mais" do rodape: enquanto carrega, gira e nao aceita outro clique. */
export function CarregarMais({ carregando, aoCarregar }: { carregando: boolean; aoCarregar: () => void }) {
  return (
    <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy={carregando || undefined}
      onClick={() => { if (!carregando) aoCarregar(); }}>{carregando ? <><Girador />Carregando…</> : "Carregar mais"}</button>
  );
}

/** O link com a seta (.k-link--icone) que leva a outra aba ou tela. */
export function LinkSeta({ children, ...resto }: Parameters<typeof Link>[0]) {
  return <Link className="k-link k-link--icone" {...resto}>{children}<IconeKit nome="direita" className="k-icone--16" /></Link>;
}

/** A obra na tabela: o numero como link e o nome em cinza, cortado em ate' duas linhas (title com o nome inteiro). */
export function ObraCelula({ o, ir }: { o: { contrato_id: number | null; obra: string | null; obra_numero: string | null }; ir: Ir }) {
  if (!o.contrato_id) return <Traco />;
  const numero = o.obra_numero || o.obra || `Obra ${o.contrato_id}`;
  return (
    <span className="ad-obra" title={textoDaObra(o)}>
      <Link className="k-link" para={{ tela: "obra", id: o.contrato_id, aba: "medicoes" }} ir={ir}>{numero}</Link>
      {o.obra_numero && o.obra && <> <span className="k-texto-fraco">· {o.obra}</span></>}
    </span>
  );
}

/** A medicao como link, na secao da pagina dela (Notas = passo-4, Pagamento = passo-6, Analise = passo-2). */
export function MedicaoLink({ contrato, medicao, secao, ir, children }: {
  contrato: number; medicao: number; secao?: string; ir: Ir; children: ReactNode;
}) {
  return <Link className="k-link" para={{ tela: "medicao", obra: contrato, id: medicao }} secao={secao} ir={ir}>{children}</Link>;
}

/** O botao pequeno do kit; `agindo` poe o girador, aria-busy e aria-disabled. */
export function Botao({ azul, perigo, agindo, textoAgindo, onClick, desligado, children, className }: {
  azul?: boolean; perigo?: boolean; agindo?: boolean; textoAgindo?: string; onClick?: () => void; desligado?: boolean;
  children: ReactNode; className?: string;
}) {
  const cls = `k-botao k-botao--pequeno ${perigo ? "k-botao--perigo" : azul ? "k-botao--cheio" : "k-botao--contorno"}${className ? ` ${className}` : ""}`;
  return (
    <button type="button" className={cls} aria-busy={agindo || undefined} aria-disabled={agindo || desligado || undefined}
      onClick={() => { if (!agindo && !desligado) onClick?.(); }}>
      {agindo && <svg className="k-icone k-girador" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>}
      {agindo && textoAgindo ? textoAgindo : children}
    </button>
  );
}

/** As linhas de esqueleto da tabela enquanto a leitura nao chega. */
export function LinhasEsqueleto({ linhas, colunas }: { linhas: number; colunas: number }) {
  const formas = ["medio", "longo", "curto", "longo", "medio"] as const;
  return (
    <div className="k-cartao__rolagem">
      <table className="k-tabela" data-estado="carregando" aria-busy="true">
        <tbody>
          {Array.from({ length: linhas }, (_, i) => (
            <tr key={i}>{Array.from({ length: colunas }, (_, c) => <td key={c}><Esqueleto forma={formas[c % 5]} /></td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A aba que nao se leu: o cartao com a falha do kit e "Tentar novamente". */
export function FalhaDaAba({ nome, erro, aoTentar, tentando }: { nome: string; erro: string; aoTentar: () => void; tentando?: boolean }) {
  return (
    <div className="k-cartao">
      <Falha variante="corpo" titulo={`Não foi possível abrir ${nome}.`} aoTentar={aoTentar} tentando={tentando}>
        {`O servidor respondeu: “${erro}”. As outras abas continuam disponíveis.`}
      </Falha>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- leitura */

/** Le uma rota (GET) ao montar e quando `recarregar` e' chamado. `dados` e `erro` valem para a `url` em que foram
 *  lidos: no "Recarregar" da mesma url, `dados` fica com a ultima leitura boa enquanto a seguinte nao chega (e o
 *  `erro` vem junto, para a tela avisar sem esconder o que ja' tinha); trocar a url (outro filtro) zera os dois, para a
 *  tabela nao mostrar o filtro velho sob o seletor novo. `url` null nao le. */
export function useLeitura<T>(url: string | null) {
  const [lido, setLido] = useState<{ url: string | null; dados: T | null }>({ url, dados: null });
  const [falha, setFalha] = useState<{ url: string | null; erro: string }>({ url, erro: "" });
  const [lendo, setLendo] = useState(url !== null);
  const seq = useRef(0);
  const ler = useCallback(() => {
    if (url === null) return Promise.resolve();
    const n = ++seq.current;
    setLendo(true);
    return api<T>(url).then(d => { if (n === seq.current) { setLido({ url, dados: d }); setFalha({ url, erro: "" }); } })
      .catch(e => { if (n === seq.current) setFalha({ url, erro: mensagemDeErro(e) }); })
      .finally(() => { if (n === seq.current) setLendo(false); });
  }, [url]);
  useEffect(() => { void ler(); }, [ler]);
  const dados = lido.url === url ? lido.dados : null;
  const erro = falha.url === url ? falha.erro : "";
  return { dados, erro, lendo: lendo || (url !== null && lido.url !== url && !erro), recarregar: ler };
}

/** O aviso da releitura que falhou quando a tela ja' tem o que mostrar (a leitura anterior da mesma url). */
export function FalhaDaReleitura({ erro, aoTentar, tentando }: { erro: string; aoTentar: () => void; tentando?: boolean }) {
  return (
    <Aviso tom="ruim" linha papel="alert" acoes={<button type="button" className="k-link ad-link-botao" disabled={tentando}
      onClick={aoTentar}>Tentar novamente</button>}>{`Não foi possível atualizar: ${erro}. A lista abaixo é a da leitura anterior.`}</Aviso>
  );
}

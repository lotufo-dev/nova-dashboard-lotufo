import { partesDaObra } from "./listaObras";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { casaBusca, diasUteis, type SigaDaLinha } from "./listaMedicoes";
import { Dica } from "./pecasKit";
import type { Ir, Rota } from "./rota";
import { diaLocal, fmtDiaNoAno } from "./tempo";
import { percentualDaBase } from "./valores";

// As pecas que as tres vistas de Medicoes dividem (#925): o valor, a diferenca contra o solicitado, os dias sem
// movimentacao, o SIGA da linha do orgao, os chips de contratante, a busca e a barra dos passos. So' classes k- do kit e
// as med- de medicoesLista.css.

export const DICA_SEM_DATA = "O evento que abriu este passo não tem data registrada. Por isso a linha aparece no fim do grupo, e não por ser recente. Registre a data na medição.";

/** O traco de "sem valor". */
export function Traco() {
  return <span className="k-vazio-valor" aria-label="sem valor">—</span>;
}

export function Valor({ centavos }: { centavos: number | null | undefined }) {
  return centavos === null || centavos === undefined ? <Traco /> : <span className="k-moeda">{brl(centavos)}</span>;
}

/** O texto que abre uma dica: sublinhado pontilhado, focavel pelo teclado. */
export function TextoComDica({ texto, children, posicao, alinhar, className }: {
  texto: ReactNode; children: ReactNode; posicao?: "baixo"; alinhar?: "inicio" | "fim"; className?: string;
}) {
  return (
    <Dica texto={texto} posicao={posicao} alinhar={alinhar}>
      <span className={className ?? "med-gatilho-texto"} tabIndex={0}>{children}</span>
    </Dica>
  );
}

/** A diferenca entre o aprovado e o solicitado (a conta e' do servidor, a do Fechamento: ate' R$ 0,05 e' igual): o selo
 *  pequeno com a seta e o percentual; o valor em reais vem na dica. `base` e' o solicitado das medicoes com boletim. */
export function SeloDiferenca({ abaixo, acima, base, nota }: {
  abaixo: number | null | undefined; acima?: number | null; base: number | null | undefined; nota?: string;
}) {
  const desce = (abaixo ?? 0) > 0, sobe = (acima ?? 0) > 0;
  if (!desce && !sobe) return null;
  const centavos = desce ? abaixo! : acima!;
  const pct = percentualDaBase(centavos, base);
  const texto = `${brl(centavos)} ${desce ? "abaixo do solicitado" : "acima do solicitado"}${nota ?? ""}`;
  return (
    <Dica texto={texto} alinhar="fim">
      <span className={`k-selo k-selo--pequeno k-selo--${desce ? "ruim" : "bom"}`} tabIndex={0}
        aria-label={`Diferença de ${brl(centavos)} ${desce ? "a menos" : "a mais"}`}>
        {desce ? "↓ " : "↑ "}{pct ?? brl(centavos)}
      </span>
    </Dica>
  );
}

/** O aprovado com a diferenca embaixo; sem diferenca, so' o valor. */
export function Aprovado({ l, nota }: {
  l: { aprovado_centavos: number | null; abaixo_do_pedido_centavos: number | null; acima_do_pedido_centavos?: number | null; pedido_do_aprovado_centavos: number | null };
  nota?: string;
}) {
  const dif = <SeloDiferenca abaixo={l.abaixo_do_pedido_centavos} acima={l.acima_do_pedido_centavos} base={l.pedido_do_aprovado_centavos} nota={nota} />;
  if (l.aprovado_centavos === null) return <Traco />;
  const tem = (l.abaixo_do_pedido_centavos ?? 0) > 0 || (l.acima_do_pedido_centavos ?? 0) > 0;
  return tem ? <span className="med-aprovado"><Valor centavos={l.aprovado_centavos} />{dif}</span> : <Valor centavos={l.aprovado_centavos} />;
}

const CLASSE_DO_TOM: Record<string, string> = { alerta: " k-parada--alerta", ruim: " k-parada--ruim", bom: " k-parada--bom" };

/** Os dias uteis sem movimentacao, com o tom que o servidor leu (critério 10/20) e o apoio embaixo. */
export function Parada({ dias, tom, apoio }: { dias: number; tom?: string | null; apoio?: ReactNode }) {
  return (
    <span className={`k-parada${CLASSE_DO_TOM[tom ?? ""] ?? ""}`}>
      <span className="k-parada__dias">{diasUteis(dias)}</span>
      {apoio && <span className="k-parada__apoio">{apoio}</span>}
    </span>
  );
}

/** O passo sem a data do evento que o abriu: "sem data", com a dica que explica por que a linha esta' no fim. */
export function SemData({ apoio }: { apoio?: ReactNode }) {
  return (
    <span className="k-parada k-parada--sem-data">
      <TextoComDica texto={DICA_SEM_DATA} alinhar="inicio"><span className="k-parada__dias">sem data</span></TextoComDica>
      {apoio && <span className="k-parada__apoio">{apoio}</span>}
    </span>
  );
}

/** "desde 27/11" (o ano so' quando nao e' o de hoje). */
export function desde(iso: string | null | undefined, hoje: string): string {
  const d = fmtDiaNoAno(iso, hoje);
  return d ? `desde ${d}` : "";
}

/** O texto de espera da coluna do ato, com o relogio quando e' o responsavel. */
export function Espera({ children, relogio }: { children: ReactNode; relogio?: boolean }) {
  return <span className="k-tabela__espera">{relogio && <IconeKit nome="relogio" className="k-icone--16" />}{children}</span>;
}

/** O botao do ato, como link para a pagina onde ele se faz. */
export function BotaoAto({ para, busca, secao, ir, cheio = true, rotulo, desligado, children }: {
  para: Rota; busca?: Record<string, string>; secao?: string; ir: Ir; cheio?: boolean; rotulo?: string; desligado?: boolean; children: ReactNode;
}) {
  return (
    <span className="k-tabela__acoes">
      <Link className={`k-botao k-botao--${cheio ? "cheio" : "contorno"} k-botao--pequeno`} para={para} busca={busca} secao={secao} ir={ir}
        aria-label={rotulo} aria-disabled={desligado || undefined} tabIndex={desligado ? -1 : undefined}>{children}</Link>
    </span>
  );
}

/** O SIGA na linha do orgao: o setor como link para o processo e a situacao pela regra do SIGA (vermelho a partir de 10
 *  dias uteis), com o dia da leitura; sem processo, "Responsável: órgão" e "sem processo no SIGA". */
export function SigaBloco({ siga, hoje, ir, quebra }: { siga: SigaDaLinha | null | undefined; hoje: string; ir: Ir; quebra?: boolean }) {
  if (!siga || siga.sem_processo) {
    return (
      <div className="med-siga">
        <Espera relogio>Responsável: órgão</Espera>
        <span className="k-parada__apoio">sem processo no SIGA</span>
      </div>
    );
  }
  const dias = siga.dias_sem_movimentacao;
  const lido = siga.lido_em ? fmtDiaNoAno(diaLocal(siga.lido_em), hoje) : null;
  const setor = <>{siga.setor ?? "Processo no SIGA"}<IconeKit nome="externo" className="k-icone--16" /></>;
  const quebrar = quebra ? <br /> : " ";
  let estado: ReactNode, tom = "";
  if (siga.sobrestado) estado = <>sobrestado{dias !== null && <> há {diasUteis(dias)}</>}</>;
  else if (dias === 0) { estado = "movimentado hoje"; tom = " k-parada--bom"; }
  else if (dias !== null) { estado = <>sem movimentação{quebrar}há {diasUteis(dias)}</>; if (dias >= 10) tom = " k-parada--ruim"; }
  else estado = "processo no SIGA";
  return (
    <div className="med-siga">
      {siga.link
        ? <a className="k-link k-link--icone med-siga__setor" href={siga.link} target="_blank" rel="noreferrer"
            aria-label={`${siga.setor ?? "Processo"}, abrir o processo no SIGA`}>{setor}</a>
        : <Link className="k-link k-link--icone med-siga__setor" para={{ tela: "siga" }} busca={{ processo: String(siga.processo_id) }} ir={ir}>{setor}</Link>}
      <span className={`k-parada${tom}`}>
        <span className="k-parada__dias">{estado}</span>
        <span className="k-parada__apoio">{siga.sobrestado ? "sem movimentação no SIGA" : "no SIGA"}{lido && ` · lido em ${lido}`}</span>
      </span>
    </div>
  );
}

/** Os chips do contratante: "Todos" e cada contratante com linha (ou o escolhido), com a contagem de cada um. */
export function ChipsContratante({ contratantes, contagem, atual, aoEscolher, desligado, semContagem }: {
  contratantes: string[]; contagem: Map<string, number>; atual: string | null; aoEscolher: (c: string | null) => void;
  desligado?: boolean; semContagem?: boolean;
}) {
  const lista: [string | null, string][] = [[null, "Todos"], ...contratantes
    .filter(c => (contagem.get(c) ?? 0) > 0 || c === atual).map(c => [c, c] as [string, string])];
  return (
    <div className="k-chips k-chips--quebra" role="group" aria-label="Contratante">
      {lista.map(([c, rotulo]) => (
        <button key={rotulo} type="button" className="k-chip" aria-pressed={atual === c} disabled={desligado} onClick={() => aoEscolher(c)}>
          {rotulo}{!semContagem && <> <span className="k-contador">{contagem.get(c ?? "") ?? 0}</span></>}
        </button>
      ))}
    </div>
  );
}

/** A busca da lista (nome ou nº da obra): grava no endereco 250 ms depois da ultima tecla; Esc limpa. */
export function Procura({ valor, aoMudar }: { valor: string; aoMudar: (v: string) => void }) {
  const [texto, setTexto] = useState(valor);
  const espera = useRef<number | undefined>(undefined);
  useEffect(() => { setTexto(valor); }, [valor]);
  useEffect(() => () => window.clearTimeout(espera.current), []);
  const mudar = (v: string, ja = false) => {
    setTexto(v);
    window.clearTimeout(espera.current);
    if (ja) aoMudar(v); else espera.current = window.setTimeout(() => aoMudar(v), 250);
  };
  return (
    <label className="k-procura">
      <span className="k-procura__lupa"><IconeKit nome="lupa" /></span>
      <input className="k-procura__campo" type="search" placeholder="Buscar obra…" aria-label="Buscar obra pelo nome ou nº" value={texto}
        onChange={ev => mudar(ev.target.value)} onKeyDown={ev => { if (ev.key === "Escape" && texto) { ev.preventDefault(); mudar("", true); } }} />
      {texto && (
        <button type="button" className="k-procura__limpar" aria-label="Limpar a busca" onClick={() => mudar("", true)}>
          <IconeKit nome="x" className="k-icone--16" />
        </button>
      )}
    </label>
  );
}

/** O nome do passo sobre o trilho dos passos (.k-passos-barra). `passo` conta de 0; negativo e' "Não iniciada". */
export function PassosBarra({ nome, passo, total, tudoFeito, nomeDoPasso }: {
  nome: string; passo: number; total: number; tudoFeito?: boolean; nomeDoPasso?: string;
}) {
  const lido = tudoFeito ? "Todos os passos feitos" : passo < 0 ? "Não iniciada" : `${nomeDoPasso ?? nome}, passo ${passo + 1} de ${total}`;
  return (
    <div className="k-passos-barra">
      <span className={`k-passos-barra__nome${passo < 0 && !tudoFeito ? " k-passos-barra__nome--fraco" : ""}`}>{nome}</span>
      <span className="k-passos-barra__trilho" role="img" aria-label={lido}>
        {Array.from({ length: total }, (_, i) => (
          <i key={i} className={`k-passos-barra__seg${tudoFeito || (passo >= 0 && i < passo) ? " k-passos-barra__seg--feito" : passo >= 0 && i === passo ? " k-passos-barra__seg--atual" : ""}`} />
        ))}
      </span>
    </div>
  );
}

/** O nome da obra com o nº em cinza (docs/adr/0020): `obra` ja' e' o nome inteiro ("082/2025 · Rodovia MT-388") e
 *  `obra_numero` diz a parte dele que vai em cinza; sem ele, ou se ele nao abre o nome, o nome fica inteiro. */
export function TextoDaObra({ obra, numero }: { obra: string; numero?: string | null }) {
  const p = partesDaObra(obra, numero);
  // o espaco depois do ponto fica fora do <span>: dentro dele, o nome acessivel do link sai "082/2025 ·Rodovia"
  return p.numero === null ? <>{obra}</> : <><span className="k-tabela__numero">{p.numero} ·</span>{` ${p.nome}`}</>;
}

/** O nome da obra que abre a linha: o nº em cinza e o nome, como link. */
export function NomeDaObra({ l, para, ir }: { l: { obra: string; obra_numero?: string | null }; para: Rota; ir: Ir }) {
  return <Link className="k-tabela__titulo" para={para} ir={ir}><TextoDaObra obra={l.obra} numero={l.obra_numero} /></Link>;
}

export { casaBusca };

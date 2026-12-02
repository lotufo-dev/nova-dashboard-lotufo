import { useId, useLayoutEffect, useEffect, useRef, useState } from "react";
import { brl, fmtPercentual } from "./formato";
import { fmtCompetencia, fmtMesCurto } from "./tempo";

// Os tres graficos da Inicio (docs/adr/0019), desenhados aqui em SVG, sem biblioteca: dados entram, SVG sai. A geometria
// e' a que se mediu no prototipo aprovado (desenhado com ApexCharts) a 1440 e a 390 px: area da barra de 131,7 px sob 30 px
// de margem; grade de 4 intervalos nas barras e de 5 na area; barra de canto de 8 px com largura de ~18 px; arco de -90 a
// 90 graus com traco de 11 px e ponta redonda; area com traco de 2 px e preenchimento de 55% a 0%. Cor, letra e tamanho vem
// das classes de ta-inicio.css (variaveis `--ta-*`); nada de literal aqui. A dica (tooltip) e' enfeite: todo grafico tem
// `role="img"` com resumo e uma tabela so' para leitor de tela com todos os valores.

const LARGURA_PADRAO = 600;     // sem layout (jsdom) o observador diz 0
const CELULAR_ATE = 640;        // o mesmo corte do CSS da Inicio

/** A largura da caixa, acompanhada por um ResizeObserver; 0 (sem layout) cai na padrao. */
function useLargura(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [largura, setLargura] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ler = () => setLargura(el.clientWidth);
    ler();
    if (typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(ler);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, largura > 0 ? largura : LARGURA_PADRAO];
}

/** Janela estreita (celular): rotulo de barra sem "R$" e mes sim, mes nao no eixo da area. */
function useCelular(): boolean {
  const [celular, setCelular] = useState(() => window.innerWidth < CELULAR_ATE);
  useEffect(() => {
    const ler = () => setCelular(window.innerWidth < CELULAR_ATE);
    window.addEventListener("resize", ler);
    return () => window.removeEventListener("resize", ler);
  }, []);
  return celular;
}

const MANTISSAS = [1, 1.15, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/** O teto do eixo: o menor "numero redondo" por intervalo (1, 1,2, 1,5, 2, 2,5, 3, 4, 5, 6, 8 ou 10 vezes uma potencia de
 *  dez) que, vezes os intervalos, cobre o maior valor. Sem valor positivo, um por intervalo. */
export function tetoDoEixo(maior: number, intervalos: number): number {
  if (!(maior > 0)) return intervalos;
  const bruto = maior / intervalos;
  const potencia = 10 ** Math.floor(Math.log10(bruto));
  const mantissa = MANTISSAS.find(m => m * potencia >= bruto * (1 - 1e-9)) ?? 10;
  return Math.round(mantissa * potencia * intervalos * 1e6) / 1e6;   // 1,15 vezes 4 daria 459999999,99999994
}

/** O arco de meia volta: do ponto da esquerda por cima, ate' a fracao pedida (0 a 1) da meia volta. */
export function caminhoDoArco(cx: number, cy: number, raio: number, fracao: number): string {
  const f = Math.min(1, Math.max(0, fracao));
  const angulo = Math.PI * f;
  const fim = f === 1 ? [cx + raio, cy] : [cx - raio * Math.cos(angulo), cy - raio * Math.sin(angulo)];
  return `M ${cx - raio} ${cy} A ${raio} ${raio} 0 0 1 ${fim[0]} ${fim[1]}`;
}

const NBSP = " ";
const POUCO = 1_000_000;        // R$ 10.000,00 em centavos: abaixo disso "mi" nao diz nada

/** Milhoes de reais, curto: "R$ 4,21 mi" (com `rs`) ou "4,21 mi". Abaixo de R$ 10.000 (em modulo) a forma curta daria
 *  "0,00 mi" ou "-0,00 mi": vale o valor inteiro em reais, de `brl`. Dinheiro inteiro e' `brl`, de formato.ts. */
export function milhoes(centavos: number, { rs = false }: { rs?: boolean } = {}): string {
  if (Math.abs(centavos) < POUCO) return brl(centavos === 0 ? 0 : centavos);
  const valor = (centavos / 1e8).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${rs ? `R$${NBSP}` : ""}${valor}${NBSP}mi`;
}

/** Quebra o nome em linhas de ate' `maximo` letras (palavra maior que a linha parte-se), para o nome nunca sair da fatia. */
export function quebrar(texto: string, maximo: number): string[] {
  const linhas: string[] = [];
  let atual = "";
  for (const palavra of texto.split(/\s+/).filter(Boolean)) {
    for (let resto = palavra; resto; resto = resto.slice(maximo)) {
      const pedaco = resto.slice(0, maximo);
      if (atual && `${atual} ${pedaco}`.length > maximo) { linhas.push(atual); atual = pedaco; }
      else atual = atual ? `${atual} ${pedaco}` : pedaco;
    }
  }
  if (atual) linhas.push(atual);
  return linhas.length ? linhas : [texto];
}

const limitar = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** Os ids de gradiente de um grafico: unicos na pagina, e sem os dois-pontos que o React poe no `useId`. */
const useIdSvg = () => useId().replace(/:/g, "");

type Dica = { x: number; y: number; esquerda: boolean; indice: number };

function Tabela({ legenda, colunas, linhas }: { legenda: string; colunas: string[]; linhas: string[][] }) {
  return (
    <div className="sr-only"><table>
      <caption>{legenda}</caption>
      <thead><tr>{colunas.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
      <tbody>{linhas.map((l, k) => <tr key={`${k}-${l[0]}`}><th scope="row">{l[0]}</th>{l.slice(1).map((c, i) => <td key={colunas[i + 1]}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

// ------------------------------------------------------------------ barras

export type BarraDado = { rotulo: string; centavos: number; porMil: number | null };

const BARRA = { topo: 30, alto: 133.3, intervalos: 4, raio: 8, rotuloDe: 24, linha: 16, rodape: 12.7, letra: 6.5 };

/** Barras verticais de gradiente, uma por contratante, na ordem recebida. */
export function GraficoBarras({ barras, titulo }: { barras: BarraDado[]; titulo: string }) {
  const [ref, largura] = useLargura();
  const celular = useCelular();
  const gradiente = useIdSvg();
  const [dica, setDica] = useState<Dica | null>(null);
  const n = barras.length;
  // o prototipo desenhava a grade 9 px alem da caixa no celular e 13 px aquem dela no computador (medido a 390 e a 1440)
  const grade = celular ? largura + 9 : largura - 12;
  const fatia = grade / n;
  // a barra tem ~18 px: a fatia vezes a porcentagem que o prototipo calculava pela largura da caixa
  const larguraDaBarra = fatia * Math.round(1810 / ((largura - 24) / n)) / 100;
  const teto = tetoDoEixo(Math.max(0, ...barras.map(b => b.centavos)), BARRA.intervalos);
  const base = BARRA.topo + BARRA.alto;
  const nomes = barras.map(b => quebrar(b.rotulo, Math.max(4, Math.floor((fatia - 8) / BARRA.letra))));
  const linhasDoNome = Math.max(1, ...nomes.map(l => l.length));
  const altura = base + BARRA.rotuloDe + BARRA.rodape + (linhasDoNome - 1) * BARRA.linha;
  const resumo = `${titulo}: ${barras.map(b => `${b.rotulo} ${brl(b.centavos)}`).join("; ")}`;

  const mover = (i: number, ev: React.MouseEvent) => {
    const caixa = ref.current?.getBoundingClientRect();
    const centro = i * fatia + fatia / 2;
    const direita = centro + larguraDaBarra / 2 + 8;
    setDica({ indice: i, esquerda: direita + 232 > largura, x: direita, y: Math.max(0, ev.clientY - (caixa?.top ?? 0) - 25) });
  };
  const dicaDe = dica ? barras[dica.indice] : undefined;

  return (
    <div className="ta-grafico ta-grafico--barras" ref={ref}>
      <svg width={largura} height={altura} viewBox={`0 0 ${largura} ${altura}`} role="img" aria-label={resumo}>
        <defs>
          <linearGradient id={`barra${gradiente}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="ta-g-barra-topo" />
            <stop offset="1" className="ta-g-barra-base" />
          </linearGradient>
        </defs>
        {Array.from({ length: BARRA.intervalos + 1 }, (_, k) => {
          const y = BARRA.topo + BARRA.alto * k / BARRA.intervalos;
          return <line key={k} className="ta-g-grade" x1={0} x2={grade} y1={y} y2={y} />;
        })}
        {barras.map((b, i) => {
          const centro = i * fatia + fatia / 2;
          const alto = b.centavos > 0 ? BARRA.alto * b.centavos / teto : 0;
          return (
            <g key={`${b.rotulo}-${i}`}>
              {alto > 0 && <rect className="ta-g-barra" fill={`url(#barra${gradiente})`} x={centro - larguraDaBarra / 2} y={base - alto}
                width={larguraDaBarra} height={alto} rx={Math.min(BARRA.raio, larguraDaBarra / 2, alto / 2)} />}
              <text className="ta-g-rotulo" x={centro} y={base - alto - 7} textAnchor="middle">{milhoes(b.centavos, { rs: !celular })}</text>
              <text className="ta-g-eixo ta-g-eixo--escuro" x={centro} y={base + BARRA.rotuloDe} textAnchor="middle">
                {nomes[i].map((l, k) => <tspan key={l} x={centro} dy={k === 0 ? 0 : BARRA.linha}>{l}</tspan>)}
              </text>
            </g>
          );
        })}
        {barras.map((b, i) => (
          <rect key={`alvo-${b.rotulo}-${i}`} className="ta-g-alvo" x={i * fatia} y={0} width={fatia} height={altura}
            onMouseMove={ev => mover(i, ev)} onMouseLeave={() => setDica(null)} onClick={ev => mover(i, ev)} />
        ))}
      </svg>
      {dica && dicaDe && (
        <div className={`ta-dica${dica.esquerda ? " ta-dica--esquerda" : ""}`} style={{ left: dica.esquerda ? dica.x - larguraDaBarra - 16 : dica.x, top: dica.y }} aria-hidden="true">
          <span className="ta-dica__linha"><i className="ta-dica__ponto ta-dica__ponto--medido" />Medido:{" "}
            <b>{brl(dicaDe.centavos)}{dicaDe.porMil === null ? "" : ` · ${fmtPercentual(dicaDe.porMil / 1000, 1)}`}</b></span>
        </div>
      )}
      <Tabela legenda={titulo} colunas={["Contratante", "Valor"]} linhas={barras.map(b => [b.rotulo, brl(b.centavos)])} />
    </div>
  );
}

// ------------------------------------------------------------------ arco

const ARCO = { alto: 180, centroY: 165, raio: 138.5, traco: 11, tamanho: 330, valorY: 130 };

/** A meia volta com o percentual no centro: a trilha cinza e o arco de gradiente, de ponta redonda. */
export function GraficoArco({ porMil, protocoladas, ativas }: { porMil: number; protocoladas: number; ativas: number }) {
  const [ref, largura] = useLargura();
  const gradiente = useIdSvg();
  // abaixo de 330 px o prototipo encolhia o raio com a largura mais 2 px e o traco com a largura menos 3,6 px (medido a 390)
  const escala = Math.min(largura + 2, ARCO.tamanho) / ARCO.tamanho, escalaDoTraco = Math.min(largura - 3.6, ARCO.tamanho) / ARCO.tamanho;
  // o prototipo arredondava o angulo do arco para o grau inteiro (63,6% de 180 graus: 114, nao 114,48)
  const raio = ARCO.raio * escala, cx = largura / 2, fracao = Math.round(porMil * 0.18) / 180;
  const percentual = fmtPercentual(porMil / 1000, 1, true);
  return (
    <div className="ta-grafico ta-grafico--arco" ref={ref}>
      <svg width={largura} height={ARCO.alto} viewBox={`0 0 ${largura} ${ARCO.alto}`} role="img"
        aria-label={`${percentual} das obras ativas: ${protocoladas} de ${ativas}`}>
        <defs>
          <linearGradient id={`arco${gradiente}`} x1="0" y1="1" x2="1" y2="1">
            <stop offset="0" className="ta-g-arco-ini" />
            <stop offset="1" className="ta-g-arco-fim" />
          </linearGradient>
        </defs>
        <path className="ta-g-trilha" d={caminhoDoArco(cx, ARCO.centroY, raio, 1)} strokeWidth={ARCO.traco * escalaDoTraco} />
        {fracao > 0 && <path className="ta-g-arco" d={caminhoDoArco(cx, ARCO.centroY, raio, fracao)} stroke={`url(#arco${gradiente})`}
          strokeWidth={ARCO.traco * escalaDoTraco} />}
        <text className="ta-g-valor" x={cx} y={ARCO.valorY} textAnchor="middle">{percentual}</text>
      </svg>
      <Tabela legenda="Medições protocoladas" colunas={["Medida", "Valor"]}
        linhas={[["Obras ativas com a medição protocolada", String(protocoladas)], ["Obras ativas", String(ativas)], ["Percentual", percentual]]} />
    </div>
  );
}

// ------------------------------------------------------------------ area

export type MesDado = { competencia: string; medidoCentavos: number; protocoladoCentavos: number };
export type SeriesVisiveis = { medido: boolean; protocolado: boolean };

const SERIES = [
  { chave: "medido", nome: "Medido", valor: (m: MesDado) => m.medidoCentavos },
  { chave: "protocolado", nome: "Protocolado", valor: (m: MesDado) => m.protocoladoCentavos },
] as const;

const DICA_DA_AREA = 180;
const AREA = { esquerda: 48, direita: 22, topo: 30, alto: 242, intervalos: 5, rotuloDe: 24, rodape: 14 };

const nomeDoMes = (competencia: string) => {
  const curto = fmtMesCurto(competencia).split("/")[0];
  return curto.charAt(0).toUpperCase() + curto.slice(1);
};
const mesEAno = (competencia: string) => `${fmtMesCurto(competencia).split("/")[0]}/${competencia.slice(0, 4)}`;

/** Duas areas (medido e protocolado) por competencia, com a guia vertical e a dica no mes sob o cursor. As series ocultas
 *  saem do desenho, e o eixo continua o das duas, para nao saltar a cada troca. */
export function GraficoArea({ meses, visiveis }: { meses: MesDado[]; visiveis: SeriesVisiveis }) {
  const [ref, largura] = useLargura();
  const celular = useCelular();
  const gradiente = useIdSvg();
  const [indice, setIndice] = useState<number | null>(null);
  const n = meses.length;
  const plano = largura - AREA.esquerda - AREA.direita;
  const passo = n > 1 ? plano / (n - 1) : 0;
  const teto = tetoDoEixo(Math.max(0, ...meses.flatMap(m => [m.medidoCentavos, m.protocoladoCentavos])), AREA.intervalos);
  const base = AREA.topo + AREA.alto;
  const altura = base + AREA.rotuloDe + AREA.rodape;
  const x = (i: number) => AREA.esquerda + i * passo;
  const y = (v: number) => AREA.topo + AREA.alto * (1 - v / teto);
  const ativas = SERIES.filter(s => visiveis[s.chave]);

  const mover = (ev: React.MouseEvent<SVGRectElement>) => {
    const caixa = ev.currentTarget.getBoundingClientRect();
    const px = (ev.clientX - caixa.left) * (caixa.width > 0 ? plano / caixa.width : 1);
    setIndice(passo > 0 ? limitar(Math.round(px / passo), 0, n - 1) : 0);
  };
  const dicaMes = indice === null ? undefined : meses[indice];
  // a dica (~180 px) passa para a esquerda do ponto quando nao cabe a' direita dentro da caixa (a 390 px, ja' no meio do grafico)
  const esquerda = indice !== null && x(indice) + 12 + DICA_DA_AREA > largura;
  const topoDaDica = indice === null ? 0 : limitar(Math.min(...ativas.map(s => y(s.valor(meses[indice])))) - 10, 0, altura - 96);

  return (
    <div className="ta-grafico ta-grafico--area" ref={ref}>
      <svg width={largura} height={altura} viewBox={`0 0 ${largura} ${altura}`} role="img"
        aria-label={`Medido e protocolado em ${n} competências, de ${mesEAno(meses[0]?.competencia ?? "")} a ${mesEAno(meses[n - 1]?.competencia ?? "")}`}>
        <defs>
          {SERIES.map(s => (
            <linearGradient key={s.chave} id={`${s.chave}${gradiente}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className={`ta-g-area-topo ta-g-area-topo--${s.chave}`} />
              <stop offset="1" className={`ta-g-area-topo ta-g-area-topo--${s.chave}`} style={{ stopOpacity: 0 }} />
            </linearGradient>
          ))}
          <linearGradient id={`guia${gradiente}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="ta-g-guia-topo" />
            <stop offset="1" className="ta-g-guia-base" />
          </linearGradient>
        </defs>
        {Array.from({ length: AREA.intervalos + 1 }, (_, k) => {
          const linha = AREA.topo + AREA.alto * k / AREA.intervalos;
          const valor = teto * (AREA.intervalos - k) / AREA.intervalos / 1e8;
          return (
            <g key={k}>
              <line className="ta-g-grade" x1={AREA.esquerda} x2={AREA.esquerda + plano} y1={linha} y2={linha} />
              <text className="ta-g-eixo" x={AREA.esquerda - 10} y={linha + 4} textAnchor="end">
                {valor.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}</text>
            </g>
          );
        })}
        {indice !== null && <rect className="ta-g-guia" fill={`url(#guia${gradiente})`} x={x(indice) - 1} y={AREA.topo} width={2} height={AREA.alto} />}
        {ativas.map(s => {
          const pontos = meses.map((m, i) => `${x(i)} ${y(s.valor(m))}`);
          const linha = `M ${pontos.join(" L ")}`;
          return (
            <g key={s.chave}>
              <path className="ta-g-area" fill={`url(#${s.chave}${gradiente})`} d={`${linha} L ${x(n - 1)} ${base} L ${x(0)} ${base} Z`} />
              <path className={`ta-g-linha ta-g-linha--${s.chave}`} d={linha} />
            </g>
          );
        })}
        {indice !== null && ativas.map(s => (
          <circle key={s.chave} className={`ta-g-marca ta-g-marca--${s.chave}`} cx={x(indice)} cy={y(s.valor(meses[indice]))} r={6} />
        ))}
        {meses.map((m, i) => (!celular || (n - 1 - i) % 2 === 0) && (
          <text key={m.competencia} className="ta-g-eixo" x={x(i)} y={base + AREA.rotuloDe} textAnchor="middle">{nomeDoMes(m.competencia)}</text>
        ))}
        <rect className="ta-g-alvo" x={AREA.esquerda} y={AREA.topo} width={plano} height={AREA.alto}
          onMouseMove={mover} onMouseLeave={() => setIndice(null)} onClick={mover} />
      </svg>
      {indice !== null && dicaMes && (
        <div className={`ta-dica${esquerda ? " ta-dica--esquerda" : ""}`} style={{ left: x(indice) + (esquerda ? -12 : 12), top: topoDaDica }} aria-hidden="true">
          <p className="ta-dica__titulo">{mesEAno(dicaMes.competencia)}</p>
          {ativas.map(s => (
            <span key={s.chave} className="ta-dica__linha"><i className={`ta-dica__ponto ta-dica__ponto--${s.chave}`} />{s.nome}
              <b>{milhoes(s.valor(dicaMes), { rs: true })}</b></span>
          ))}
        </div>
      )}
      <Tabela legenda="Medido e protocolado por competência" colunas={["Competência", "Medido", "Protocolado"]}
        linhas={meses.map(m => [fmtCompetencia(m.competencia), brl(m.medidoCentavos), brl(m.protocoladoCentavos)])} />
    </div>
  );
}

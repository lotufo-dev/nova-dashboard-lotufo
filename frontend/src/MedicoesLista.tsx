import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, mensagemDeErro } from "./api";
import Falha from "./Falha";
import { brl } from "./formato";
import { IconeFiltroTa, IconeTa } from "./iconesTa";
import IniciarMedicao from "./IniciarMedicao";
import Janela from "./Janela";
import { Link } from "./Link";
import { alternar, competenciasDe, contratantesDe, diasUteis, filtrar, filtrosDaBusca, GRUPO_DE_QUEM, paraBusca, ROTULO_DO_ATO,
         type LinhaDaLista, type ListaMedicoes } from "./listaMedicoes";
import type { Usuario } from "./Login";
import NomeObra from "./NomeObra";
import { AbasTa, SeloTa } from "./pecasTa";
import { mesPorExtenso, type ObraResumo } from "./resumoMedicoes";
import { trocarBusca, type Busca, type Ir } from "./rota";
import { fmtDiaNoAno, fmtMesAno } from "./tempo";
import { percentualDaBase } from "./valores";
import "./ta-medicoes.css";

// Medições na identidade TA, uma fila sem mês (issue #925; aprovada pelo dono em 01/12/2026, no lugar das três
// situações da #923): toda medição em aberto, de qualquer competência, agrupada por quem age (Lotufo, faturamento,
// órgão), a mais parada primeiro. Botão só nas linhas da Lotufo, com o nome do ato; nas outras, "Aguardando". As
// concluídas no mês (nota enviada) ficam numa linha recolhida no fim. A competência vira dado da linha; o mês fica no
// quadro do mês ("/medicoes/quadro"), a outra vista. Tudo vem de GET /api/medicoes/lista (`fila_medicoes.lista`); a
// tela só filtra e desenha. Os filtros (?competencia=, ?contratante=) ficam no endereço.

const traco = <span className="ta-med__traco">—</span>;
const COLUNAS = 6;

/** O nome do passo e a barra dos passos da medição (sem o Pagamento). A barra é desenho: quem ouve a tela recebe
 *  "Espelhos, passo 3 de 5". Na concluída, "Nota enviada" com o dia; na obra sem medição, "Não iniciada". */
function Passo({ l, hoje }: { l: LinhaDaLista; hoje: string }) {
  const concluida = l.passo.numero >= 6;
  const dia = fmtDiaNoAno(l.nota_enviada_em, hoje);
  const nome = concluida ? `Nota enviada${dia ? ` ${dia}` : ""}` : l.passo.nome ?? "Não iniciada";
  const lido = concluida ? `, os ${l.passo.total} passos feitos`
    : l.passo.posicao !== null ? `, passo ${l.passo.posicao} de ${l.passo.total}` : "";
  return (
    <>
      {nome}{lido && <span className="sr-only">{lido}</span>}
      <span className="ta-med__passos" aria-hidden="true">
        {l.passos.map(p => <i key={p.numero} className={p.situacao === "futuro" ? undefined : `ta-med__passo--${p.situacao}`} />)}
      </span>
    </>
  );
}

/** Há quantos dias úteis a medição está no passo, com o tom que o servidor leu (cinza, âmbar, vermelho). */
function Parada({ l }: { l: LinhaDaLista }) {
  const dias = l.parada?.dias_uteis;
  if (dias === null || dias === undefined) return traco;
  return <span className={`ta-med__dias ta-med__dias--${l.parada?.tom ?? "neutro"}`}>{diasUteis(dias)}</span>;
}

/** O selo da diferença entre o aprovado e o pedido: seta e percentual do pedido; a diferença em reais aparece na dica,
 *  com o mouse em cima ou com o foco do teclado, e é lida junto com o percentual. Sem base positiva (o reajuste
 *  negativo) não há percentual, e o selo escreve a diferença em reais. */
function SeloDaDiferenca({ centavos, base, sobe }: { centavos: number; base: number | null; sobe: boolean }) {
  const pct = percentualDaBase(centavos, base);
  const reais = brl(centavos);
  if (pct === null) {
    return (
      <SeloTa tom={sobe ? "bom" : "ruim"} pequeno seta={sobe ? "sobe" : "desce"} role="img"
        aria-label={`${reais} ${sobe ? "acima" : "abaixo"} do pedido`}>{reais}</SeloTa>
    );
  }
  return (
    <SeloTa tom={sobe ? "bom" : "ruim"} pequeno seta={sobe ? "sobe" : "desce"} className="ta-selo--dica" tabIndex={0} role="img"
      aria-label={`${pct.replace("< ", "menos de ")} ${sobe ? "acima" : "abaixo"} do pedido, diferença de ${reais}`}>
      {pct}<span className="ta-selo__dica" aria-hidden="true">{sobe ? "+" : "−"} {reais}</span>
    </SeloTa>
  );
}

/** O aprovado e, colado nele, o selo da diferença contra o pedido. Quem diz se há diferença é o servidor (a conta do
 *  Fechamento: até R$ 0,05 é igual): vermelho para baixo quando o órgão aprovou menos, verde para cima quando mais. */
function Aprovado({ l }: { l: LinhaDaLista }) {
  if (l.aprovado_centavos === null) return traco;
  const abaixo = l.abaixo_do_pedido_centavos ?? 0, acima = l.acima_do_pedido_centavos ?? 0;
  return (
    <span className="ta-med__valor">
      {brl(l.aprovado_centavos)}
      {abaixo > 0 && <SeloDaDiferenca centavos={abaixo} base={l.pedido_do_aprovado_centavos} sobe={false} />}
      {acima > 0 && <SeloDaDiferenca centavos={acima} base={l.pedido_do_aprovado_centavos} sobe />}
    </span>
  );
}

/** A célula da ação. Na linha da Lotufo, o botão com o nome do ato: leva à página da medição, no passo da vez, ou abre
 *  o "Iniciar" na obra sem medição (só para quem opera). Na do faturamento e do órgão, "Aguardando", sem botão. A
 *  concluída não tem ação. */
function Ato({ l, opera, podeIniciar, aoIniciar, ir }: { l: LinhaDaLista; opera: boolean; podeIniciar: boolean; aoIniciar: (contratoId: number) => void; ir: Ir }) {
  if (l.com_quem === null) return null;
  if (l.com_quem !== "lotufo" || l.acao === null) {
    return <span className="ta-med__espera"><IconeTa nome="relogio" />Aguardando</span>;
  }
  if (!opera) return null;
  const rotulo = ROTULO_DO_ATO[l.acao];
  const nome = `${rotulo}: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`;
  return l.medicao_id !== null
    ? <Link className="ta-btn-cheio" para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} ir={ir}
        secao={`passo-${l.passo.numero}`} aria-label={nome}>{rotulo}</Link>
    : <button type="button" className="ta-btn-cheio" disabled={!podeIniciar} aria-label={nome} onClick={() => aoIniciar(l.contrato_id)}>{rotulo}</button>;
}

function Linha({ l, hoje, opera, aoIniciar, ir }: { l: LinhaDaLista; hoje: string; opera: boolean; aoIniciar: (contratoId: number) => void; ir: Ir }) {
  // a linha é a medição: o nome leva à página dela; a obra sem medição leva à obra
  const destino = l.medicao_id !== null ? { tela: "medicao" as const, obra: l.contrato_id, id: l.medicao_id } : { tela: "obra" as const, id: l.contrato_id, aba: "medicoes" as const };
  return (
    <tr>
      <th scope="row">
        <Link className="ta-med__obra" para={destino} ir={ir}><NomeObra obra={l.obra} numero={l.obra_numero} /></Link>
        <span className="ta-med__apoio">{l.medicao ? `${l.medicao} · ` : ""}competência {fmtMesAno(l.competencia)}</span>
      </th>
      <td className="ta-med__curto" data-rotulo="Passo"><Passo l={l} hoje={hoje} /></td>
      <td className="ta-med__curto" data-rotulo="Parada há"><Parada l={l} /></td>
      <td className="ta-med__num" data-rotulo="Pedido">{l.pedido_centavos === null ? traco : brl(l.pedido_centavos)}</td>
      <td className="ta-med__num" data-rotulo="Aprovado"><Aprovado l={l} /></td>
      <td className="ta-med__c-acao"><Ato l={l} opera={opera} podeIniciar={opera} aoIniciar={aoIniciar} ir={ir} /></td>
    </tr>
  );
}

/** O botão "Filtrar" e o painel dele: competência e contratante, em caixas de marcar. A quantidade de filtros ligados
 *  vai no botão. O Esc fecha e devolve o foco ao botão; o clique fora e o foco que sai pelo teclado fecham. O painel
 *  abre alinhado à direita do botão; quando assim ele sairia da tela pela esquerda, abre alinhado à esquerda. */
function Filtro({ competencias, contratantes, opcoesDeCompetencia, opcoesDeContratante }:
    { competencias: string[]; contratantes: string[]; opcoesDeCompetencia: string[]; opcoesDeContratante: string[] }) {
  const [aberto, setAberto] = useState(false);
  const [lado, setLado] = useState<"direita" | "esquerda">("direita");
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const id = useId();
  const n = competencias.length + contratantes.length;
  const alternarPainel = () => { setLado("direita"); setAberto(a => !a); };
  useLayoutEffect(() => {
    if (aberto && (painel.current?.getBoundingClientRect().left ?? 0) < 0) setLado("esquerda");
  }, [aberto]);
  useEffect(() => {
    if (!aberto) return;
    const fora = (ev: MouseEvent) => { if (!raiz.current?.contains(ev.target as Node)) setAberto(false); };
    const tecla = (ev: KeyboardEvent) => { if (ev.key === "Escape") { setAberto(false); botao.current?.focus(); } };
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", fora); document.removeEventListener("keydown", tecla); };
  }, [aberto]);
  const grupo = (chave: "competencia" | "contratante", titulo: string, opcoes: readonly (readonly [string, string])[], marcados: string[]) => (
    <div className="ta-filtro__grupo" role="group" aria-labelledby={`${id}-${chave}`}>
      <p className="ta-filtro__titulo" id={`${id}-${chave}`}>{titulo}</p>
      {opcoes.map(([valor, rotulo]) => (
        <label key={valor} className="ta-opcao">
          <input type="checkbox" checked={marcados.includes(valor)}
            onChange={ev => trocarBusca({ [chave]: paraBusca(alternar(marcados, valor, ev.target.checked)) })} />
          {rotulo}
        </label>
      ))}
    </div>
  );
  return (
    <div className="ta-filtro" ref={raiz}
      onBlur={ev => { if (ev.relatedTarget instanceof Node && !raiz.current?.contains(ev.relatedTarget)) setAberto(false); }}>
      <button ref={botao} type="button" className="ta-btn-contorno ta-btn-contorno--campo" aria-expanded={aberto} aria-controls={`${id}-painel`}
        aria-label={n > 0 ? `Filtrar, ${n === 1 ? "1 filtro ativo" : `${n} filtros ativos`}` : undefined} onClick={alternarPainel}>
        <IconeFiltroTa /><span>Filtrar</span>{n > 0 && <span className="ta-conta">{n}</span>}
      </button>
      <div ref={painel} className="ta-filtro__painel" id={`${id}-painel`} data-lado={lado} hidden={!aberto}>
        {grupo("competencia", "Competência", opcoesDeCompetencia.map(c => [c, fmtMesAno(c)] as const), competencias)}
        {opcoesDeContratante.length > 0 && grupo("contratante", "Contratante", opcoesDeContratante.map(c => [c, c] as const), contratantes)}
        <button type="button" className="ta-filtro__limpar" onClick={() => trocarBusca({ competencia: null, contratante: null })}>Limpar filtros</button>
      </div>
    </div>
  );
}

export default function MedicoesLista({ usuario, busca = {}, ir }: { usuario: Usuario; busca?: Busca; ir: Ir }) {
  const [dados, setDados] = useState<ListaMedicoes | null>(null);
  const [erro, setErro] = useState("");
  const [texto, setTexto] = useState("");
  const [verConcluidas, setVerConcluidas] = useState(false);
  const [iniciando, setIniciando] = useState<ObraResumo | null>(null);
  const opera = usuario.perfil !== "diretoria";
  const idConcluidas = useId();

  useEffect(() => {
    let vivo = true;
    api<ListaMedicoes>("/api/medicoes/lista")
      .then(d => { if (vivo) { setDados(d); setErro(""); } })
      .catch(e => { if (vivo) setErro(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, []);

  if (!dados) {
    return (
      <div className="ta-med">
        <h1 className="sr-only">Medições</h1>
        {erro ? <Falha>Não foi possível ler as medições: {erro} Recarregue a página para tentar de novo.</Falha> : <p className="ta-carregando" role="status">Carregando…</p>}
      </div>
    );
  }

  const filtros = { ...filtrosDaBusca(busca), busca: texto };
  const grupos = dados.grupos.map(g => ({ ...g, linhas: filtrar(g.linhas, filtros) })).filter(g => g.linhas.length > 0);
  const concluidas = filtrar(dados.concluidas, filtros);
  const aoIniciar = (contratoId: number) => setIniciando(dados.obras.find(o => o.contrato_id === contratoId) ?? null);
  const linha = (l: LinhaDaLista) => <Linha key={l.medicao_id ?? `obra-${l.contrato_id}`} l={l} hoje={dados.hoje} opera={opera} aoIniciar={aoIniciar} ir={ir} />;

  return (
    <div className="ta-med">
      <div className="ta-med__titulo">
        <h1>Medições</h1>
        <p className="ta-med__sub">Toda medição em aberto, de qualquer competência. A mais parada primeiro.</p>
      </div>

      <section className="ta-cartao ta-med__lista" aria-labelledby="ta-med-t-lista">
        <div className="ta-med__cab">
          <h2 id="ta-med-t-lista">Em aberto</h2>
          <div className="ta-med__controles">
            {/* a moldura do kit tirou os subitens do menu (03/12/2026): o Resumo das medicoes, pagina da mesma area, fica aqui */}
            <AbasTa rotulo="Vista" grande valor="fila"
              aoEscolher={v => { if (v === "quadro") ir({ tela: "medicoes", aba: "quadro" }); else if (v === "resumo") ir({ tela: "resumo-medicoes" }); }}
              opcoes={[{ id: "fila", rotulo: "Fila", quantidade: dados.numeros.abertas }, { id: "quadro", rotulo: "Quadro do mês" },
                { id: "resumo", rotulo: "Resumo das medições" }]} />
            <label className="ta-procura">
              <span className="ta-procura__lupa"><IconeTa nome="busca" /></span>
              <input type="search" placeholder="Buscar obra…" aria-label="Buscar obra" value={texto} onChange={ev => setTexto(ev.target.value)} />
            </label>
            <Filtro competencias={filtros.competencias} contratantes={filtros.contratantes}
              opcoesDeCompetencia={competenciasDe(dados, filtros.competencias)} opcoesDeContratante={contratantesDe(dados, filtros.contratantes)} />
          </div>
        </div>
        <div className="ta-med__rolagem">
          <table className="ta-tabela ta-med__tabela" aria-labelledby="ta-med-t-lista">
            <thead>
              <tr>
                <th scope="col">Medição</th><th scope="col">Passo</th><th scope="col">Parada há</th>
                <th scope="col">Pedido</th><th scope="col">Aprovado</th><th scope="col"><span className="sr-only">Ação</span></th>
              </tr>
            </thead>
            {grupos.length === 0 && <tbody><tr><td className="ta-med__vazio" colSpan={COLUNAS}>Nenhuma medição em aberto.</td></tr></tbody>}
            {grupos.map(g => (
              <tbody key={g.com_quem} aria-label={GRUPO_DE_QUEM[g.com_quem].rotulo}>
                <tr className="ta-med__grupo">
                  <th scope="colgroup" colSpan={COLUNAS}>
                    {GRUPO_DE_QUEM[g.com_quem].rotulo}<span className="ta-conta">{g.linhas.length}</span>
                    <span className="ta-med__grupo-nota">{GRUPO_DE_QUEM[g.com_quem].nota}</span>
                  </th>
                </tr>
                {g.linhas.map(linha)}
              </tbody>
            ))}
            {concluidas.length > 0 && (
              <tbody>
                <tr className="ta-med__concl">
                  <td colSpan={COLUNAS}>
                    <button type="button" aria-expanded={verConcluidas} aria-controls={idConcluidas} onClick={() => setVerConcluidas(v => !v)}>
                      <IconeTa nome="seguinte" />Concluídas no mês · {concluidas.length.toLocaleString("pt-BR")}
                      <span>com a nota enviada ao órgão</span>
                    </button>
                  </td>
                </tr>
              </tbody>
            )}
            {concluidas.length > 0 && <tbody id={idConcluidas} hidden={!verConcluidas}>{verConcluidas && concluidas.map(linha)}</tbody>}
          </table>
        </div>
      </section>

      {/* a janela "Iniciar" é a da identidade antiga: abre fora da raiz `.ta`, para a reposição dos elementos não a desmontar */}
      {iniciando && createPortal(
        <Janela titulo={`${iniciando.obra} · ${mesPorExtenso(dados.em_trabalho)}`} aoFechar={() => setIniciando(null)}>
          <IniciarMedicao key={iniciando.contrato_id} obra={iniciando} mes={dados.em_trabalho} />
        </Janela>, document.body)}
    </div>
  );
}

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, mensagemDeErro } from "./api";
import Falha from "./Falha";
import { brl } from "./formato";
import { IconeFiltroTa, IconeTa } from "./iconesTa";
import IniciarMedicao from "./IniciarMedicao";
import Janela from "./Janela";
import { Link } from "./Link";
import { alternar, COM_QUEM, contratantesDe, filtrar, filtrosDaBusca, paraBusca, ROTULO_DA_SITUACAO, ROTULO_DE_QUEM,
         type LinhaDaLista, type ListaMedicoes, type SituacaoDaLista } from "./listaMedicoes";
import type { Usuario } from "./Login";
import { AbasTa, SeloTa, type TomDoSelo } from "./pecasTa";
import { mesPorExtenso, somarMes, type ObraResumo } from "./resumoMedicoes";
import { trocarBusca, type AbaMedicoes, type Busca, type Ir } from "./rota";
import { fmtDiaNoAno, fmtMesAno, hojeLocal } from "./tempo";
import { percentualDaBase } from "./valores";
import "./ta-medicoes.css";

// Medições na identidade TA (issue #923; decisões do dono de 30/11/2026), do protótipo aprovado: a competência em três
// situações (pendente, enviada, aprovada) numa tabela só. Linha do título com a competência e as setas, três cartões de
// quantidade e o cartão da lista, com as abas, a busca por obra e o filtro. A lista termina na nota enviada: pagamento
// e recebimento ficam na página Em aberto e no Fechamento. Tudo vem de GET /api/medicoes/lista (`fila_medicoes.lista`);
// a tela só filtra e desenha. A competência (?mes=), a aba da situação (?situacao=) e os filtros (?quem=, ?contratante=)
// ficam no endereço; "/medicoes/anteriores" abre a aba dos meses anteriores. O quadro do mês segue em "/medicoes/quadro".

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
type Aba = "todas" | SituacaoDaLista | "anteriores";
const TOM_DA_SITUACAO: Record<SituacaoDaLista, TomDoSelo> = { pendente: "alerta", enviada: "info", aprovada: "bom" };
const CARTOES = [
  { chave: "pendentes", rotulo: "Pendentes", icone: "pendente" }, { chave: "enviadas", rotulo: "Enviadas", icone: "enviado" },
  { chave: "aprovadas", rotulo: "Aprovadas", icone: "feito" },
] as const;

const traco = <span className="ta-med__traco">—</span>;

/** O nome do passo e a barra dos passos da medição (sem o Pagamento). A barra é desenho: quem ouve a tela recebe
 *  "Espelhos, passo 3 de 5". Na aprovada, "Nota enviada" com o dia; na obra sem medição, "Não iniciada". */
function Passo({ l, hoje }: { l: LinhaDaLista; hoje: string }) {
  const dia = fmtDiaNoAno(l.nota_enviada_em, hoje);
  const nome = l.situacao === "aprovada" ? `Nota enviada${dia ? ` ${dia}` : ""}` : l.passo.nome ?? "Não iniciada";
  const lido = l.situacao === "aprovada" ? `, os ${l.passo.total} passos feitos`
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

/** O selo da diferença entre o aprovado e o protocolado: seta e percentual do protocolado; a diferença em reais aparece
 *  na dica, com o mouse em cima ou com o foco do teclado, e é lida junto com o percentual. Sem base positiva (o
 *  reajuste negativo) não há percentual, e o selo escreve a diferença em reais. */
function SeloDaDiferenca({ centavos, base, sobe }: { centavos: number; base: number | null; sobe: boolean }) {
  const pct = percentualDaBase(centavos, base);
  const reais = brl(centavos);
  if (pct === null) {
    return (
      <SeloTa tom={sobe ? "bom" : "ruim"} pequeno seta={sobe ? "sobe" : "desce"} role="img"
        aria-label={`${reais} ${sobe ? "acima" : "abaixo"} do protocolado`}>{reais}</SeloTa>
    );
  }
  return (
    <SeloTa tom={sobe ? "bom" : "ruim"} pequeno seta={sobe ? "sobe" : "desce"} className="ta-selo--dica" tabIndex={0} role="img"
      aria-label={`${pct.replace("< ", "menos de ")} ${sobe ? "acima" : "abaixo"} do protocolado, diferença de ${reais}`}>
      {pct}<span className="ta-selo__dica" aria-hidden="true">{sobe ? "+" : "−"} {reais}</span>
    </SeloTa>
  );
}

/** O aprovado e, colado nele, o selo da diferença contra o protocolado. Quem diz se há diferença é o servidor (a conta
 *  do Fechamento: até R$ 0,05 é igual): vermelho para baixo quando o órgão aprovou menos, verde para cima quando mais. */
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

function Linha({ l, hoje, comCompetencia, opera, podeIniciar, aoIniciar, ir }: {
  l: LinhaDaLista; hoje: string; comCompetencia: boolean; opera: boolean; podeIniciar: boolean; aoIniciar: (contratoId: number) => void; ir: Ir;
}) {
  const nome = `Continuar: ${l.medicao ? `${l.medicao} de ` : ""}${l.obra}`;
  return (
    <tr>
      <th scope="row"><Link className="ta-med__obra" para={{ tela: "obra", id: l.contrato_id, aba: "medicoes" }} ir={ir}>{l.obra}</Link></th>
      <td className="ta-med__c-medicao">{l.medicao ?? traco}</td>
      {comCompetencia && <td className="ta-med__curto">{fmtMesAno(l.competencia)}</td>}
      <td className="ta-med__curto"><Passo l={l} hoje={hoje} /></td>
      <td className="ta-med__num">{l.pedido_centavos === null ? traco : brl(l.pedido_centavos)}</td>
      <td className="ta-med__num"><Aprovado l={l} /></td>
      <td><SeloTa tom={TOM_DA_SITUACAO[l.situacao]} pequeno>{ROTULO_DA_SITUACAO[l.situacao]}</SeloTa></td>
      <td className="ta-med__c-acao">
        {/* "Continuar" leva à página da medição, no passo da vez; na obra sem medição abre o "Iniciar", só para quem opera */}
        {l.medicao_id !== null
          ? <Link className="ta-btn-cheio" para={{ tela: "medicao", obra: l.contrato_id, id: l.medicao_id }} ir={ir}
              secao={`passo-${l.passo.numero}`} aria-label={nome}>Continuar</Link>
          : opera && <button type="button" className="ta-btn-cheio" disabled={!podeIniciar} aria-label={nome} onClick={() => aoIniciar(l.contrato_id)}>Continuar</button>}
      </td>
    </tr>
  );
}

/** O botão "Filtrar" e o painel dele: com quem está e contratante, em caixas de marcar. A quantidade de filtros ligados
 *  vai no botão. O Esc fecha e devolve o foco ao botão; o clique fora e o foco que sai pelo teclado fecham. O painel
 *  abre alinhado à direita do botão; quando assim ele sairia da tela pela esquerda (o botão encostado nela, com a
 *  fileira de controles quebrada), abre alinhado à esquerda do botão. */
function Filtro({ quem, contratantes, opcoesDeContratante }: { quem: string[]; contratantes: string[]; opcoesDeContratante: string[] }) {
  const [aberto, setAberto] = useState(false);
  const [lado, setLado] = useState<"direita" | "esquerda">("direita");
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const id = useId();
  const n = quem.length + contratantes.length;
  const alternarPainel = () => { setLado("direita"); setAberto(a => !a); };
  // medido com o painel já no lugar e antes de a tela ser pintada: se passou da borda esquerda, troca de lado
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
  const grupo = (chave: "quem" | "contratante", titulo: string, opcoes: readonly (readonly [string, string])[], marcados: string[]) => (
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
      // o foco que sai do filtro pelo teclado fecha o painel (o clique fora já fecha; sem destino, o foco não saiu)
      onBlur={ev => { if (ev.relatedTarget instanceof Node && !raiz.current?.contains(ev.relatedTarget)) setAberto(false); }}>
      <button ref={botao} type="button" className="ta-btn-contorno ta-btn-contorno--campo" aria-expanded={aberto} aria-controls={`${id}-painel`}
        aria-label={n > 0 ? `Filtrar, ${n === 1 ? "1 filtro ativo" : `${n} filtros ativos`}` : undefined} onClick={alternarPainel}>
        <IconeFiltroTa /><span>Filtrar</span>{n > 0 && <span className="ta-conta">{n}</span>}
      </button>
      <div ref={painel} className="ta-filtro__painel" id={`${id}-painel`} data-lado={lado} hidden={!aberto}>
        {grupo("quem", "Com quem está", COM_QUEM.map(q => [q, ROTULO_DE_QUEM[q]] as const), quem)}
        {opcoesDeContratante.length > 0 && grupo("contratante", "Contratante", opcoesDeContratante.map(c => [c, c] as const), contratantes)}
        <button type="button" className="ta-filtro__limpar" onClick={() => trocarBusca({ quem: null, contratante: null })}>Limpar filtros</button>
      </div>
    </div>
  );
}

export default function MedicoesLista({ usuario, aba, busca = {}, ir }: { usuario: Usuario; aba?: AbaMedicoes; busca?: Busca; ir: Ir }) {
  const [dados, setDados] = useState<ListaMedicoes | null>(null);
  const [erro, setErro] = useState("");
  // a competência em trabalho (o mês anterior ao de hoje) é a padrão e não entra no endereço
  const [emTrabalho] = useState(() => somarMes(hojeLocal().slice(0, 7), -1));
  const mes = busca.mes && MES.test(busca.mes) ? busca.mes : emTrabalho;
  const [texto, setTexto] = useState("");
  const [iniciando, setIniciando] = useState<ObraResumo | null>(null);
  const opera = usuario.perfil !== "diretoria";

  useEffect(() => {
    let vivo = true;
    api<ListaMedicoes>(`/api/medicoes/lista?mes=${mes}`)
      .then(d => { if (vivo) { setDados(d); setErro(""); } })
      .catch(e => { if (vivo) setErro(mensagemDeErro(e)); });
    return () => { vivo = false; };
  }, [mes]);

  if (!dados) {
    return (
      <div className="ta-med">
        <h1 className="sr-only">Medições</h1>
        {erro ? <Falha>Não foi possível ler as medições: {erro} Recarregue a página para tentar de novo.</Falha> : <p className="ta-carregando" role="status">Carregando…</p>}
      </div>
    );
  }

  // enquanto o mês escolhido não chega, o que está na tela ainda é do mês anterior: nada de iniciar nele
  const carregando = dados.mes !== mes;
  const trocarMes = (n: number) => {
    const novo = somarMes(mes, n);
    setIniciando(null);
    trocarBusca({ mes: novo === emTrabalho ? null : novo });
  };
  const filtros = filtrosDaBusca(busca);
  const nosAnteriores = aba === "anteriores";
  const abaAtual: Aba = nosAnteriores ? "anteriores" : filtros.situacao ?? "todas";
  const escolherAba = (nova: Aba) => {
    if (nova === abaAtual) return;
    // a situação é filtro da mesma lista (busca do endereço); os meses anteriores são outra vista (caminho)
    if (!nosAnteriores && nova !== "anteriores") { trocarBusca({ situacao: nova === "todas" ? null : nova }); return; }
    const resto = Object.fromEntries(Object.entries({ mes: busca.mes, quem: busca.quem, contratante: busca.contratante,
      situacao: nova === "todas" || nova === "anteriores" ? undefined : nova }).filter((par): par is [string, string] => !!par[1]));
    ir(nova === "anteriores" ? { tela: "medicoes", aba: "anteriores" } : { tela: "medicoes" }, { busca: resto });
  };
  const linhas = filtrar(nosAnteriores ? dados.anteriores : dados.linhas,
    { ...filtros, situacao: nosAnteriores ? null : filtros.situacao, busca: texto });
  const aoIniciar = (contratoId: number) => setIniciando(dados.obras.find(o => o.contrato_id === contratoId) ?? null);
  const abas: { id: Aba; rotulo: string; quantidade?: number }[] = [
    { id: "todas", rotulo: "Todas" }, { id: "pendente", rotulo: "Pendentes" }, { id: "enviada", rotulo: "Enviadas" },
    { id: "aprovada", rotulo: "Aprovadas" }, { id: "anteriores", rotulo: "Meses anteriores", quantidade: dados.numeros.anteriores },
  ];

  return (
    <div className="ta-med" aria-busy={carregando || undefined}>
      <div className="ta-med__mes">
        <h1 aria-live="polite"><span className="sr-only">Medições de </span>{mesPorExtenso(mes)}</h1>
        <div className="ta-med__setas" role="group" aria-label="Trocar a competência">
          <button type="button" className="ta-med__seta" aria-label="Mês anterior" onClick={() => trocarMes(-1)}><IconeTa nome="anterior" /></button>
          <button type="button" className="ta-med__seta" aria-label="Mês seguinte" onClick={() => trocarMes(1)}><IconeTa nome="seguinte" /></button>
        </div>
      </div>
      {erro && <Falha>Não foi possível ler as medições: {erro}</Falha>}

      <div className="ta-med__cartoes">
        {CARTOES.map(c => (
          <section key={c.chave} className={`ta-cartao ta-numero ta-numero--${c.chave}`} aria-labelledby={`ta-med-n-${c.chave}`}>
            <div className="ta-numero__icone"><IconeTa nome={c.icone} /></div>
            <div>
              <p className="ta-numero__valor">{dados.numeros[c.chave].toLocaleString("pt-BR")}</p>
              <p className="ta-numero__rotulo" id={`ta-med-n-${c.chave}`}>{c.rotulo}</p>
            </div>
          </section>
        ))}
      </div>

      <section className="ta-cartao ta-med__lista" aria-labelledby="ta-med-t-lista">
        <div className="ta-med__cab">
          <h2 id="ta-med-t-lista">Medições</h2>
          <div className="ta-med__controles">
            <AbasTa rotulo="Situação" opcoes={abas} valor={abaAtual} aoEscolher={escolherAba} grande />
            <label className="ta-procura">
              <span className="ta-procura__lupa"><IconeTa nome="busca" /></span>
              <input type="search" placeholder="Buscar obra…" aria-label="Buscar obra" value={texto} onChange={ev => setTexto(ev.target.value)} />
            </label>
            <Filtro quem={filtros.quem} contratantes={filtros.contratantes} opcoesDeContratante={contratantesDe(dados, filtros.contratantes)} />
          </div>
        </div>
        <div className="ta-med__rolagem">
          <table className="ta-tabela ta-med__tabela" aria-labelledby="ta-med-t-lista">
            <thead>
              <tr>
                <th scope="col">Obra</th><th scope="col" className="ta-med__c-medicao">Medição</th>
                {nosAnteriores && <th scope="col">Competência</th>}
                <th scope="col">Passo</th><th scope="col">Protocolado</th><th scope="col">Aprovado</th><th scope="col">Situação</th>
                <th scope="col"><span className="sr-only">Ação</span></th>
              </tr>
            </thead>
            <tbody>
              {linhas.length === 0
                ? <tr><td className="ta-med__vazio" colSpan={nosAnteriores ? 8 : 7}>Nenhuma medição.</td></tr>
                : linhas.map(l => (
                  <Linha key={l.medicao_id ?? `obra-${l.contrato_id}`} l={l} hoje={dados.hoje} comCompetencia={nosAnteriores} opera={opera}
                    podeIniciar={opera && !carregando} aoIniciar={aoIniciar} ir={ir} />
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* a janela "Iniciar" é a da identidade antiga: abre fora da raiz `.ta`, para a reposição dos elementos não a desmontar */}
      {iniciando && createPortal(
        <Janela titulo={`${iniciando.obra} · ${mesPorExtenso(mes)}`} aoFechar={() => setIniciando(null)}>
          <IniciarMedicao key={`${iniciando.contrato_id}-${mes}`} obra={iniciando} mes={mes} />
        </Janela>, document.body)}
    </div>
  );
}

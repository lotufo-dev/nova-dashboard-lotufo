import { useEffect, useState } from "react";
import Alertas, { avisosDaObra, type Aviso } from "./Alertas";
import { api, mensagemDeErro } from "./api";
import FichaObra, { MedicoesAgora, PrazoDaObra, type Ficha } from "./FichaObra";
import { IconeVoltar } from "./icones";
import LegendaCor from "./LegendaCor";
import type { Usuario } from "./Login";
import IniciarProxima from "./IniciarProxima";
import Medicoes, { type Medicao } from "./Medicoes";
import { ContratoObra, DocumentosObra } from "./ObraAbas";
import Prazos from "./Prazos";
import Reajuste from "./Reajuste";
import { NovoProtocolo } from "./Protocolo";
import { ir, medicaoDaBusca, type AbaObra as Aba, type Busca, type Origem } from "./rota";
import { Link } from "./Link";
import { useNomesDoCaminho } from "./nomesDoCaminho";
import { Abas, destinoDeHref, VoltarOrigem } from "./Topo";
import { baseDosValores } from "./formato";
import Selo from "./Selo";
import { situacaoDoNivel } from "./situacao";
import "./obra.css";
import Falha from "./Falha";
import NomeObra from "./NomeObra";

// Bloco 6 (spec §10.3): cabecalho da obra, montado no servidor (`contratos.cabecalho`).
type Cabecalho = {
  id: number; obra: string; obra_numero?: string | null; orgao: string; instrumento: string;
  // #805: a sigla do contratante e a chave da pagina dele, para o caminho "Obras › contratante › obra"
  contratante?: string | null; contratante_chave?: string | null;
  percentual_lotufo_bp: number;
  // os inicios alimentam as linhas do tempo (#160); nulos quando o cadastro nao os tem
  execucao_inicio?: string | null; vigencia_inicio?: string | null;
  execucao_fim: string | null; dias_execucao: number | null; vigencia_fim: string | null; dias_vigencia: number | null;
  execucao_sem_prazo?: boolean;      // #662: execucao registrada vencida e aditivo posterior so' de vigencia
  nivel_execucao?: "critico" | "atencao" | "normal"; nivel_vigencia?: "critico" | "atencao" | "normal";   // `prazos.situacao` no servidor
  status: StatusObra;
  status_desde?: string | null; paralisada_desde?: string | null;   // desde quando a obra esta' parada ou encerrada
  sem_fluxo_medicao?: boolean;       // #660: `passos_medicao: []` no cadastro: a obra não inicia medição
};

export type StatusObra = "ativo" | "suspenso" | "em_encerramento" | "encerrado" | "rescindido";

export const STATUS: Record<StatusObra, { rotulo: string; classe: string }> = {
  // Ativo e' o normal da carteira: neutro. Verde e' "concluido/recebido" (DESIGN.md › Colors) e 19
  // selos verdes abafavam os poucos que pedem atencao.
  ativo: { rotulo: "Ativo", classe: "" }, suspenso: { rotulo: "Suspenso", classe: "breve" },
  em_encerramento: { rotulo: "Em encerramento", classe: "breve" },
  encerrado: { rotulo: "Encerrado", classe: "" }, rescindido: { rotulo: "Rescindido", classe: "" },
};

// A ORDEM da faixa mora aqui, e nao no JSX: e' a do NAVEGACAO.md (Medicoes · Prazos · Reajuste ·
// Documentos · Contrato). As notas moram na pagina de cada medicao e na coluna Notas.
const ABAS: { id: Aba; rotulo: string }[] = [
  { id: "medicoes", rotulo: "Medições" },
  { id: "prazos", rotulo: "Prazos" },
  { id: "reajuste", rotulo: "Reajuste" },
  { id: "documentos", rotulo: "Documentos" },
  { id: "contrato", rotulo: "Contrato" },
];

/** A base dos numeros do resumo, uma vez no cabecalho e so' em consorcio: "Consórcio, cota Lotufo 40%". */
function cotaDaObra(c: Cabecalho): string | null {
  const cota = baseDosValores(c.percentual_lotufo_bp);
  return cota ? `Consórcio, ${cota.replace("cota ", "cota Lotufo ")}` : null;
}

/** Avisos desta obra (NAVEGACAO.md › Obra): os tres mais graves, do mais atrasado ao menos, e "ver todos" leva a
 *  tela de Avisos filtrada pela obra. O servidor ja' filtra pelo perfil: na diretoria, sao os motivos do farol. */
function AvisosDaObra({ contratoId, itens }: { contratoId: number; itens: Aviso[] | null | undefined }) {
  const n = itens?.length ?? 0;
  return <Alertas itens={itens} ir={ir} titulo="Avisos desta obra" limite={3} lateral id="titulo-avisos-obra"
    vazio="Nenhum aviso."
    verTodos={{ para: { tela: "avisos" }, busca: { obra: String(contratoId) }, rotulo: `Ver todos os ${n} avisos da obra` }} />;
}

/* ------------------------------------------------------------------- pagina */

// Pagina unica da obra (#646): o resumo da ficha no alto, o cartao "Ritmo e prazo" (#655) e as abas. A aba vem da URL (rota.tsx): cada
// aba tem endereco proprio ("/obras/7/prazos") e e' um link de verdade, entao F5, o link do e-mail e o "abrir em
// nova aba" abrem a secao certa. "/obras/7" (aba "ficha" na rota) abre a mesma pagina com a primeira aba, Medicoes.
export default function ContratoPagina({ contratoId, usuario, aba, origem, busca }:
    { contratoId: number; usuario: Usuario; aba: Aba; origem: Origem | null; busca: Busca }) {
  const [c, setC] = useState<Cabecalho | null>(null);
  const [erro, setErro] = useState("");
  const podeEditar = usuario.perfil === "engenharia" || usuario.perfil === "admin";
  // Bloco 2: o espelho cria/avanca medicoes por fora da tela de medicoes. Em vez de um
  // canal entre os cartoes, gerar/criar incrementa esta chave e a lista de medicoes e o
  // cartao de novo protocolo leem de novo.
  const [versaoMedicoes, setVersaoMedicoes] = useState(0);
  // issue #825: a lista de medicoes que a tabela da aba leu, com a obra dela; o atalho de iniciar a medicao usa esta,
  // em vez de pedir a mesma lista outra vez
  const [lidas, setLidas] = useState<{ obra: number; itens: Medicao[] } | null>(null);
  // os avisos da obra: o cartao da lateral, em qualquer aba
  const [avisos, setAvisos] = useState<Aviso[] | null | undefined>(undefined);
  // o resumo do alto (contrato, execucao, prazo, medicoes, vencimentos); a falha (null) vira "indisponível" nos cartoes
  const [ficha, setFicha] = useState<Ficha | null | undefined>(undefined);
  const abaAtiva: Exclude<Aba, "ficha"> = aba === "ficha" ? "medicoes" : aba;

  useEffect(() => {
    // `vigente` corta o setState de uma resposta que chega depois de a tela ja ter
    // trocado de contrato (ou saido). Sem ele, um A lento respondendo depois de um B
    // rapido montava uma pagina HIBRIDA: cabecalho, objeto e valor do contrato A com
    // as abas de medicoes/cronograma do B — e nada na tela denunciava a mistura.
    let vigente = true;
    setC(null); setErro("");
    api<Cabecalho>(`/api/contratos/${contratoId}/cabecalho`)
      .then(d => { if (vigente) setC(d); })
      .catch(e => { if (vigente) setErro(mensagemDeErro(e)); });
    return () => { vigente = false; };
  }, [contratoId]);

  // O resumo e' lido de novo quando uma medicao nasce ou anda na aba Medicoes (`versaoMedicoes`), sem voltar ao
  // "Carregando": os numeros de antes ficam ate' os novos chegarem.
  useEffect(() => {
    let vivo = true;
    api<Ficha>(`/api/contratos/${contratoId}/ficha`)
      .then(d => { if (vivo) setFicha(d); })
      .catch(() => { if (vivo) setFicha(null); });
    return () => { vivo = false; };
  }, [contratoId, versaoMedicoes]);

  useEffect(() => {
    let vivo = true;
    setAvisos(undefined);
    api<{ avisos: Aviso[] }>("/api/inicio")
      .then(d => { if (vivo) setAvisos(avisosDaObra(d.avisos, contratoId)); })
      .catch(() => { if (vivo) setAvisos(null); });
    return () => { vivo = false; };
  }, [contratoId]);

  // Titulo da aba do navegador: a obra e a aba, como o historico e o favorito precisam para distinguir.
  useEffect(() => {
    const rotulo = ABAS.find(a => a.id === aba)?.rotulo;
    document.title = `${c ? c.obra : "Obra"}${rotulo ? ` · ${rotulo}` : ""} · grupolotufo`;
  }, [c, aba]);

  // O caminho e' Obras › contratante › obra (#805), e o "voltar" segue o caminho: sobe um nivel, para a pagina do
  // contratante. Se foi de uma vista de Obras que se chegou (a tabela filtrada, o Andamento, o QDOP) ou da pagina do
  // contratante com filtro, volta a ela, como estava. A obra sem orgao no cadastro nao tem pagina de contratante.
  const doContratante = c?.contratante_chave ? { tela: "contratante" as const, chave: c.contratante_chave } : null;
  const nomeContratante = c ? c.contratante ?? c.orgao : null;
  const volta = origem?.tela === "obras" ? { ...destinoDeHref(origem.href), rotulo: "Obras" }
    : origem?.tela === "contratante" ? { ...destinoDeHref(origem.href), rotulo: nomeContratante ?? "Contratante" }
      : doContratante ? { para: doContratante, busca: undefined, rotulo: nomeContratante ?? "Contratante" }
        : { para: { tela: "obras" as const }, busca: undefined, rotulo: "Obras" };
  // O caminho em si ("Obras › SINFRA › MT-388") e' da barra do topo (#814): a pagina diz os nomes que ja' carregou. O
  // contratante leva a' pagina dele; o orgao sem chave no cadastro aparece so' com o nome.
  useNomesDoCaminho({ obra: c?.obra, contratante: nomeContratante ? { nome: nomeContratante, chave: c?.contratante_chave } : null });

  return (
    <>
      <header className="topbar topbar--detalhe topbar--obra">
        <div className="topbar__linha topbar__linha--quebra">
          <div className="topbar__trilha">
            <Link className="btn--voltar" para={volta.para} busca={volta.busca}>
              <IconeVoltar className="icone icone--p" /> {volta.rotulo}
            </Link>
            <VoltarOrigem origem={origem} alemDe={["obras", "contratante"]} />
          </div>
        </div>
        <div className="topbar__linha topbar__linha--quebra">
          <h1 className="topbar__titulo topbar__titulo--grande" title={c?.obra}>{c ? <NomeObra obra={c.obra} numero={c.obra_numero} /> : "Obra"}</h1>
          {c && c.status !== "ativo" && <Selo situacao={situacaoDoNivel(STATUS[c.status]?.classe)}>{STATUS[c.status]?.rotulo ?? c.status}</Selo>}
          {/* a base dos numeros do resumo entra uma vez, aqui: a cota da Lotufo, so' onde ela nao tem 100% */}
          {c && <p className="topbar__meta topbar__meta--obra">{[c.orgao, `Contrato ${c.instrumento}`, cotaDaObra(c)].filter(Boolean).join(" · ")}</p>}
        </div>
      </header>

      <div className="pagina obra">
        {erro && <Falha>{erro}</Falha>}

        {!c && !erro && (
          <section className="cartao">
            <div className="vazio"><p>Carregando a obra…</p></div>
          </section>
        )}

        {/* So depois que o contrato existe: se o GET falhou (404/403), abrir as abas
            faria as filhas repetirem o mesmo erro em cascata. */}
        {c && (
          <>
          <FichaObra ficha={ficha} />
          <div className="obra-grade">
            <div className="obra-grade__principal">
              <PrazoDaObra ficha={ficha} prazos={c} />

              {/* as secoes da obra: a faixa de abas direto na pagina e, embaixo, os paineis da aba (sem caixa em volta) */}
              <section className="obra-secoes" id="secoes" aria-label="Seções da obra">
                <Abas rotulo="Seções da obra" atual={abaAtiva} classe="abas--obra"
                  itens={ABAS.map(a => ({ id: a.id, rotulo: a.rotulo, para: { tela: "obra" as const, id: contratoId, aba: a.id } }))} />

                <div className="painel-aba">
                  {abaAtiva === "medicoes" && (
                    <div className="pilha">
                      {/* a medicao nasce do espelho, na etapa 1 da pagina dela (ou, no fluxo antigo, a mao): aqui so' o atalho.
                          Obra encerrada ou rescindida nao inicia medicao: sem o atalho e sem o formulario (o servidor nao a barra, a tela nao a oferece) */}
                      {podeEditar && !c.sem_fluxo_medicao && c.status !== "encerrado" && c.status !== "rescindido" && <IniciarProxima contratoId={contratoId} versao={versaoMedicoes} inicial={medicaoDaBusca(busca)}
                        medicoes={lidas?.obra === contratoId ? lidas.itens : null} aoCriar={() => setVersaoMedicoes(v => v + 1)} />}
                      <Medicoes contratoId={contratoId} busca={busca} versao={versaoMedicoes}
                        aoLer={itens => setLidas({ obra: contratoId, itens })} />
                      {podeEditar && <NovoProtocolo contratoId={contratoId} versao={versaoMedicoes} aoMudar={() => setVersaoMedicoes(v => v + 1)} />}
                    </div>
                  )}
                  {/* um quadro por natureza (medicao, reajuste): o veredito de hoje e empresa x documento */}
                  {abaAtiva === "documentos" && <DocumentosObra contratoId={contratoId} />}
                  {abaAtiva === "reajuste" && <Reajuste contratoId={contratoId} podeEditar={podeEditar} />}
                  {abaAtiva === "prazos" && <Prazos contratoId={contratoId} podeEditar={podeEditar} />}
                  {abaAtiva === "contrato" && <ContratoObra contratoId={contratoId} />}
                </div>
              </section>
            </div>

            <aside className="obra-grade__lateral" aria-label="Medições e avisos da obra">
              <div id="agora"><MedicoesAgora contratoId={contratoId} ficha={ficha} /></div>
              <div id="avisos-obra"><AvisosDaObra contratoId={contratoId} itens={avisos} /></div>
              <div id="legenda-obra"><LegendaCor /></div>
            </aside>
          </div>
          </>
        )}
      </div>
    </>
  );
}

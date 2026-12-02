import { useEffect, useState } from "react";
import { api, apiForm, mensagemDeErro } from "./api";
import { AceiteDiferenca, FormBoletim } from "./Boletim";
import { brl } from "./formato";
import type { Agir } from "./MedicaoAtos";
import type { Medicao } from "./Medicoes";
import { diaMes } from "./Passos";
import { type DetalhePlanilha, NumeroSiga, Revisao } from "./PlanilhaCarta";
import { EVENTO_RESPOSTAS_LIDAS, type RespostaOrgao } from "./respostasOrgao";
import { type PainelSiga, type ProcessoSiga } from "./siga";
import { fmtDataPura, fmtHora } from "./tempo";
import "./passos.css";
import { IconeTa } from "./iconesTa";
import { Link } from "./Link";
import { diasUteis } from "./listaMedicoes";
import { SeloTa } from "./pecasTa";
import Falha from "./Falha";

// Issue #508, passo 2 da pagina da obra (aprovado em 06/11/2026): "com o orgao ha N dias uteis", a data do envio, o
// processo SIGA, "onde esta' o processo" (setor atual e ultimas movimentacoes, da tela SIGA) e a resposta do orgao:
// aprovou (o boletim, com valor e data, leva ao passo 3) ou pediu revisao (nova versao da planilha, que volta ao
// passo 1 para ser enviada).

/** "Com o órgão há N dias úteis" (o servidor conta: o dia do envio entra, hoje nao). */
export function frasePrazo(dias: number | null | undefined): string {
  if (dias === null || dias === undefined) return "Com o órgão";
  if (dias < 1) return "Com o órgão há menos de 1 dia útil";
  return dias === 1 ? "Com o órgão há 1 dia útil" : `Com o órgão há ${dias} dias úteis`;
}

/** O processo do SIGA desta medicao: o ligado a ela (o do nº da planilha, se houver), senao o avulso (sem medicao)
 *  com o mesmo nº. O ligado a outra medicao nunca aparece aqui. */
export function processoDa(processos: ProcessoSiga[], medicaoId: number, numero: string | null): ProcessoSiga | null {
  const daMedicao = processos.filter(p => p.medicao_id === medicaoId);
  return daMedicao.find(p => numero && p.numero === numero) ?? daMedicao[0]
    ?? (numero ? processos.find(p => p.medicao_id === null && p.numero === numero) ?? null : null);
}

type Resposta = "aprovou" | "revisao" | null;

/** Issue #668: o link de acompanhamento que o orgao manda poe o processo da medicao em acompanhamento (o nº sozinho
 *  nao cria processo: o robo so' abre o que tem o codigo do link). O erro do servidor (link invalido, codigo ligado a
 *  outra medicao) fica no campo. */
function LinkSiga({ medicaoId, aoGravar }: { medicaoId: number; aoGravar: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [link, setLink] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  async function gravar(ev: React.FormEvent) {
    ev.preventDefault();
    setOcupado(true); setErro("");
    try {
      await api(`/api/siga/medicoes/${medicaoId}/link`, { method: "POST", body: JSON.stringify({ link: link.trim() }) });
      setAberto(false); setLink("");
      aoGravar();
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }
  if (!aberto) {
    return <p><button type="button" className="btn btn--pequeno" onClick={() => setAberto(true)}>Colar o link de acompanhamento</button></p>;
  }
  const idErro = `link-siga-erro-${medicaoId}`;
  return (
    <div className="pilha">
      <form className="form-inline" onSubmit={gravar} aria-label="Link de acompanhamento">
        <div className="campo">
          <label className="campo__rotulo" htmlFor={`link-siga-${medicaoId}`}>Link de acompanhamento</label>
          <input id={`link-siga-${medicaoId}`} name="link_siga_processo" autoComplete="off" spellCheck={false} required
            className="entrada--larga" maxLength={500} placeholder="Cole o link que o órgão mandou…" value={link} aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? idErro : undefined} onChange={e => { setLink(e.target.value); setErro(""); }} />
        </div>
        <button type="submit" className="btn" disabled={ocupado || !link.trim()}>{ocupado ? "Gravando…" : "Gravar"}</button>
        <button type="button" className="btn" onClick={() => { setAberto(false); setLink(""); setErro(""); }}>Voltar</button>
      </form>
      {erro && <Falha id={idErro}>{erro}</Falha>}
    </div>
  );
}

/** `aoRevisar`: a revisao foi gravada; a pagina descarta a conferencia antiga e espera o detalhe novo (gate Sol, PR
 *  #553): ate' la' nem outra revisao nem o espelho sem o boletim se oferecem. */
export default function PassoAnalise({ m, planilha, podeEditar, salvando, agir, aoMudarSiga, aoRevisar }: {
  m: Medicao; planilha: DetalhePlanilha | null; podeEditar: boolean; salvando: boolean; agir: Agir;
  aoMudarSiga: () => void; aoRevisar?: () => void;
}) {
  const [siga, setSiga] = useState<PainelSiga | null>(null);
  const [aberta, setAberta] = useState<Resposta>(null);
  const numero = planilha?.planilha_siga?.numero ?? null;
  const [relido, setRelido] = useState(0);     // #668: o link gravado cria o processo; a tela SIGA e' relida
  useEffect(() => {
    let vivo = true;
    // a tela SIGA e' a fonte (relida quando o nº do SIGA muda); sem ela (falha, sem processo), o passo mostra o que a
    // medicao tem
    api<PainelSiga>("/api/siga").then(p => { if (vivo) setSiga(p); }).catch(() => {});
    return () => { vivo = false; };
  }, [m.id, numero, relido]);
  // #644: as respostas do orgao lidas da conversa do e-mail enviado; relidas quando uma leitura registra resposta nova
  const [respostas, setRespostas] = useState<RespostaOrgao[]>([]);
  useEffect(() => {
    let vivo = true;
    const ler = () => api<RespostaOrgao[]>(`/api/medicoes/${m.id}/respostas-orgao`)
      .then(r => { if (vivo) setRespostas(Array.isArray(r) ? r : []); }).catch(() => {});
    // #667: a resposta nova pode ter trazido o protocolo do SIGA (o processo nasce na leitura): a tela SIGA e' relida
    const reler = () => { ler(); setRelido(n => n + 1); };
    ler();
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
    return () => { vivo = false; window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, reler); };
  }, [m.id]);

  const proc = siga ? processoDa(siga.processos ?? [], m.id, numero) : null;
  // #668: com o nº digitado e sem processo ligado a' medicao (o avulso de mesmo nº nao conta), oferece o link
  const ofereceLink = podeEditar && siga !== null && numero !== null && proc?.medicao_id !== m.id;
  const esperando = m.estado === "planilha_enviada";
  const podeResponder = podeEditar && esperando;
  const vigente = planilha?.planilhas.at(-1) ?? null;
  // o envio mais recente (a revisao enviada recomeca a conta, gate Sol PR #553); sem ele, o 1o envio
  const enviadaEm = m.planilha_ultimo_envio_em ?? m.planilha_enviada_em ?? planilha?.planilha_enviada_em ?? null;
  const alternar = (r: Exclude<Resposta, null>) => setAberta(a => (a === r ? null : r));
  // o boletim vigente: a resposta que o orgao ja' deu (valor aprovado e data)
  const aprovado = (m.boletins ?? []).filter(b => b.tem_arquivo).at(-1) ?? null;

  // o oficio do envio mais recente da planilha/carta
  const oficio = planilha?.envio_planilha?.envios?.at(-1)?.numero_oficio ?? null;
  const dias = m.dias_uteis_no_orgao;
  const historico = proc ? <Link para={{ tela: "siga" }} busca={{ processo: String(proc.id) }}>
    {proc.movimentacoes.length === 1 ? "Ver a movimentação no histórico do SIGA"
      : `Ver as ${proc.movimentacoes.length} movimentações no histórico do SIGA`}</Link> : null;

  // #925 (protótipo aprovado em 01/12/2026): o painel do passo em blocos da identidade TA. O que ainda e' formulario da
  // identidade antiga (o nº do SIGA, o link, o boletim, a revisao, o aceite da diferenca) fica na ilha dela.
  return (
    <>
      <div className="ta-bloco">
        <dl className="ta-fatos" aria-label={esperando ? "Planilha e carta no órgão" : aprovado ? "Aprovada pelo órgão" : "Análise concluída"}>
          <div><dt>{esperando ? "Com o órgão há" : "Situação"}</dt>
            <dd>{esperando ? (dias === null || dias === undefined ? "—" : dias < 1 ? "menos de 1 dia útil" : diasUteis(dias))
              : aprovado ? "Aprovada pelo órgão" : "Análise concluída"}</dd></div>
          <div><dt>Enviada em</dt><dd>{enviadaEm ? fmtDataPura(enviadaEm.slice(0, 10)) : "—"}</dd></div>
          <div><dt>Ofício</dt><dd>{oficio ?? "—"}</dd></div>
        </dl>
      </div>

      <section className="ta-bloco" aria-labelledby="orgao-onde">
        <div className="ta-bloco__cab">
          <h3 id="orgao-onde">Onde está o processo</h3>
          {(siga?.lido_em || proc?.link) && (
            <div className="ta-botoes">
              {siga?.lido_em && <span className="ta-bloco__lido">Lido do SIGA às <span className="num">{fmtHora(siga.lido_em)}</span></span>}
              {proc?.link && (
                <a className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" href={proc.link} target="_blank" rel="noreferrer">
                  Abrir no SIGA <IconeTa nome="externo" /></a>
              )}
            </div>
          )}
        </div>
        {proc ? (
          <>
            <dl className="ta-fatos">
              <div><dt>Setor atual</dt><dd>{proc.setor || "—"}</dd></div>
              <div><dt>Pessoa no órgão</dt><dd>{proc.com_quem || "—"}</dd></div>
              <div><dt>Desde</dt><dd>{proc.desde ? fmtDataPura(proc.desde.slice(0, 10)) : "—"}</dd></div>
            </dl>
            {proc.movimentacoes.length > 0 && <p className="ta-bloco__link">{historico}</p>}
          </>
        ) : (
          <div className="ta-legado">
            {enviadaEm ? <NumeroSiga medicaoId={m.id} atual={numero} podeEditar={podeEditar && esperando} aoGravar={aoMudarSiga} /> : <p>—</p>}
          </div>
        )}
        {ofereceLink && <div className="ta-legado"><LinkSiga medicaoId={m.id} aoGravar={() => setRelido(n => n + 1)} /></div>}
      </section>

      <section className="ta-bloco" aria-labelledby="orgao-resposta">
        <div className="ta-bloco__cab"><h3 id="orgao-resposta">Resposta do órgão</h3></div>
        {!esperando && aprovado ? (
          <>
            <dl className="ta-fatos" aria-label="Aprovação">
              <div><dt>Valor aprovado</dt><dd>{brl(aprovado.valor_centavos ?? null)}</dd></div>
              <div><dt>Data da aprovação</dt><dd>{aprovado.atestado_em ? fmtDataPura(aprovado.atestado_em) : "—"}</dd></div>
              {/* #288: a diferenca do aprovado vigente abaixo do pedido, so' enquanto existe (aceita, vira o selo) */}
              {m.valor_atestado_centavos !== null && m.valor_protocolado_centavos !== null
                && m.valor_atestado_centavos < m.valor_protocolado_centavos && !m.diferenca_aceita && (
                <div><dt>Diferença</dt><dd className="num">{brl(m.valor_atestado_centavos - m.valor_protocolado_centavos)}</dd></div>
              )}
            </dl>
            <div className="ta-legado"><AceiteDiferenca m={m} podeEditar={podeEditar} salvando={salvando} agir={agir} /></div>
          </>
        ) : !podeResponder ? <p className="ta-espera">{esperando ? "Aguardando a resposta do órgão" : "—"}</p> : (
          <>
            <p className="ta-espera">Quando o órgão responder, registre aqui.</p>
            <div className="ta-botoes">
              <button type="button" className="ta-medp__btn ta-medp__btn--cheio" aria-expanded={aberta === "aprovou"}
                onClick={() => alternar("aprovou")}>Registrar boletim</button>
              {/* a revisao parte da versao vigente: so' se oferece depois de a planilha/carta ser lida */}
              {planilha && vigente && (
                <button type="button" className="ta-medp__btn ta-medp__btn--contorno" aria-expanded={aberta === "revisao"}
                  onClick={() => alternar("revisao")}>Registrar pedido de revisão</button>
              )}
            </div>
            {aberta === "aprovou" && (
              <div className="ta-legado"><FormBoletim m={m} salvando={salvando} agir={agir} aoFechar={() => setAberta(null)} /></div>
            )}
            {aberta === "revisao" && planilha && vigente && (
              <div className="ta-legado">
                <Revisao medicao={planilha} vigente={vigente} ocupado={salvando} aoFechar={() => setAberta(null)}
                  aoRegistrar={async fd => {
                    const ok = await agir(async () => {
                      await apiForm(`/api/medicoes/${m.id}/planilhas`, fd);
                      aoRevisar?.();
                    }, "Revisão registrada.");
                    if (ok) setAberta(null);
                  }} />
              </div>
            )}
            <p className="ta-depois">Depois do boletim: assinatura no DocuSign e envio dos assinados ao órgão.</p>
          </>
        )}
      </section>

      {respostas.length > 0 && (
        <section className="ta-bloco" aria-labelledby="orgao-emails">
          <div className="ta-bloco__cab"><h3 id="orgao-emails">Respostas do órgão por e-mail</h3></div>
          <ol className="ta-respostas" aria-labelledby="orgao-emails">
            {respostas.map(r => {
              // #667: a resposta que trouxe o link de acompanhamento; o processo vem da tela SIGA (sem ela, so' a marca)
              const protocolo = r.siga_processo_id ? siga?.processos?.find(p => p.id === r.siga_processo_id) ?? null : null;
              return (
                <li key={r.id}>
                  <p className="ta-respostas__de">
                    <span>{r.remetente_nome || r.remetente}</span>
                    <time dateTime={r.recebida_em}>{diaMes(r.recebida_em)} {fmtHora(r.recebida_em)}</time>
                  </p>
                  {r.siga_processo_id ? (
                    <p className="ta-respostas__siga">
                      <SeloTa tom="bom" pequeno>Protocolo do SIGA</SeloTa>
                      {protocolo && <span>{[`Processo ${protocolo.numero ?? protocolo.codigo ?? ""}`.trim(), protocolo.setor].filter(Boolean).join(" · ")}</span>}
                      {protocolo?.link && <a href={protocolo.link} target="_blank" rel="noreferrer">Abrir no SIGA</a>}
                    </p>
                  ) : null}
                  <p>{r.trecho}</p>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
}

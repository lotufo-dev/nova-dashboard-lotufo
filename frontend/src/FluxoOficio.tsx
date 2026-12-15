import { useRascunho } from "./rascunho";
import { useEffect, useState } from "react";
import CaixaAviso, { CaixaJustificativa } from "./CaixaAviso";
import Checklist, { CartaRecolhivel, type ItemChecklist } from "./Checklist";
import ComporEmail, { type Mensagem } from "./ComporEmail";
import ErroCampo from "./ErroCampo";
import { api, apiForm, mensagemDeErro } from "./api";
import { FormMotivo } from "./MedicaoAtos";
import { brl, fmtTamanho as mb } from "./formato";
import { fmtCompetencia, fmtDataPura } from "./tempo";
import Selo from "./Selo";
import Pendencias from "./Pendencias";
import PleitoPrevisao from "./PleitoPrevisao";
import LiberarEnvio, { envioReservado, type Reserva } from "./LiberarEnvio";
import Falha from "./Falha";
import { prazoDoDesfazer, useMensagem } from "./mensagemFlutuante";

// Fluxo do oficio (bloco 7): pleito de reajuste, pedido de prorrogacao e comunicacao de conclusao. Mesmo caminho
// do protocolo (bloco 5), com um documento so': numero do oficio -> anexos -> carta -> assinado -> previa -> envio.
// As regras (anexos exigidos, "chuva" sem paralisacao, conferencia do assinado) moram em `app/pleitos.py`.

export type TipoPleito = "reajuste" | "prazo" | "conclusao";
type Pendencia = { codigo: string; mensagem: string };
type Conferencia = { ok: boolean; avisos: { codigo: string; mensagem: string }[]; paginas_montado: number;
  certificado: number };
export type Pleito = {
  id: number; tipo: TipoPleito; rotulo: string; origem: "sistema" | "cadastro"; numero_oficio: string | null;
  data_base_mes: string | null; ciclo: number | null; dias: number | null; justificativa: string | null;
  situacao: string; corpo_carta: string | null; corpo_padrao?: string | null; erro_carta?: string;
  montado_paginas: number | null; assinado_arquivo: string | null; nome_documento: string | null;
  conferencia: Conferencia | null; pendencias: Pendencia[]; enviado_em: string | null; envio_justificativa: string | null;
  /** `gerado`: a curva S que o servidor gera no pedido de prazo (issue #293); vai sempre e nao se remove. */
  anexos: { id: number; tipo: string; nome: string; tamanho: number; gerado?: boolean }[];
  exigidos: { tipo: string; rotulo: string }[];
  /** Reajuste: a chave do apostilamento que atendeu o pleito (o cadastro preenche, issue #271). */
  instrumento_chave?: string | null;
  // issue #277: a cadeia do pleito de reajuste (original -> reiteracoes/reemissoes) e o que o servidor deixa fazer
  reemite_pleito_id?: number | null; reemissao?: Reemissao | null; anterior?: EloPleito | null;
  reemissoes?: EloPleito[]; reemissoes_possiveis?: Reemissao[];
};
export type Reemissao = "reiteracao" | "cronograma";
type EloPleito = { id: number; numero_oficio: string | null; situacao: string; enviado_em: string | null;
  reemissao: Reemissao | null };

/** A cadeia do pleito numa linha: o que ele reitera/reemite e quem o reiterou/reemitiu depois. */
export function cadeiaDoPleito(p: Pleito): string[] {
  const elo = (e: EloPleito) => `${e.numero_oficio ?? "ofício sem número"}${e.situacao === "enviado"
    ? (e.enviado_em ? `, enviado em ${fmtDataPura(e.enviado_em.slice(0, 10))}` : ", enviado") : ` (${e.situacao})`}`;
  const out: string[] = [];
  if (p.anterior) out.push(`${p.reemissao === "reiteracao" ? "Reitera" : "Reemite"} o ${elo(p.anterior)}`);
  for (const r of p.reemissoes ?? []) out.push(`${r.reemissao === "reiteracao" ? "Reiterado" : "Reemitido"} pelo ${elo(r)}`);
  return out;
}
type Previa = { para: string[]; copia: string[]; assunto: string; corpo: string;
  anexos: { nome: string; tamanho: number }[]; total: number; limite: number; pendencias: Pendencia[] };

const MIN_JUSTIFICATIVA = 10;        // o servidor recusa menos que isso (pleitos.MIN_JUSTIFICATIVA)

function mensagem(e: unknown): string {
  return mensagemDeErro(e);
}

// Os anexos do oficio como checklist (F-67). Tudo o que o servidor lista em `exigidos` e' exigido, entao sem
// arquivo e' "Falta" (Atencao: se envia com justificativa, como no protocolo); a situacao basta, sem nota "Exigida". Anexo de um tipo que nao esta'
// entre os exigidos aparece em "Outros anexos", so' para remover. A curva S que o servidor gera no prazo (#293) tem
// linha propria e nao se remove (o servidor recusa).
function itensDoPleito(p: Pleito): ItemChecklist[] {
  const arquivosDe = (tipo: string) => p.anexos.filter(a => a.tipo === tipo).map(a => ({ id: a.id, nome: a.nome, tamanho: a.tamanho }));
  const itens: ItemChecklist[] = p.exigidos.map((x): ItemChecklist => {
    const arquivos = arquivosDe(x.tipo);
    return { chave: x.tipo, rotulo: x.rotulo, arquivos, situacao: arquivos.length > 0 ? "anexada" : "falta",
      aceita: ".xlsx,application/pdf" };
  });
  const conhecidos = new Set(p.exigidos.map(x => x.tipo));
  const so = (lista: Pleito["anexos"]) => lista.map(a => ({ id: a.id, nome: a.nome, tamanho: a.tamanho }));
  const curva = p.anexos.filter(a => a.gerado);
  if (curva.length > 0) itens.push({ chave: "curva_s", rotulo: "Curva S", situacao: "anexada", arquivos: so(curva),
    semAnexar: true, semRemover: true });
  const outros = so(p.anexos.filter(a => !a.gerado && !conhecidos.has(a.tipo)));
  if (outros.length > 0) itens.push({ chave: "outros", rotulo: "Outros anexos", situacao: "anexada", arquivos: outros, semAnexar: true });
  return itens;
}

/** Issue #292: os dias que o servidor sugere para a carta de prazo (`prazos.sugestao_dias`): saldo a executar no
 *  ritmo das ultimas competencias fechadas. `dias` nulo: nao sugere, e `motivo` diz por que. */
export type SugestaoDias = {
  saldo_centavos: number; medido_periodo_centavos: number; ritmo_centavos: number | null; meses: number;
  de: string; ate: string; execucao_fim: string | null; novo_fim: string | null; dias: number | null;
  motivo: string | null;
};

/** Passo 1: numero do oficio e os campos do tipo. */
export function NovoPleito({ contratoId, tipo, dataBase, reemite, sugestao, aoCriar, aoCancelar }: {
  contratoId: number; tipo: TipoPleito; dataBase?: string; aoCriar: (p: Pleito) => void; aoCancelar: () => void;
  // reiteracao ou reemissao do cronograma: o oficio novo nasce ligado ao pleito `id` (issue #277)
  reemite?: { id: number; reemissao: Reemissao };
  // pedido de prazo: a sugestao preenche o campo de dias, e a pessoa confirma ou muda (issue #292)
  sugestao?: SugestaoDias | null;
}) {
  const [oficio, setOficio] = useState("");
  const [dias, setDias] = useState(tipo === "prazo" && sugestao?.dias ? String(sugestao.dias) : "");
  const [justificativa, setJustificativa] = useState("");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);

  async function criar(ev: React.FormEvent) {
    ev.preventDefault();
    setOcupado(true); setErro("");
    try {
      if (reemite) {
        aoCriar(await api<Pleito>(`/api/pleitos/${reemite.id}/reemitir`, { method: "POST",
          body: JSON.stringify({ reemissao: reemite.reemissao, numero_oficio: oficio }) }));
        return;
      }
      aoCriar(await api<Pleito>(`/api/contratos/${contratoId}/pleitos`, { method: "POST", body: JSON.stringify({
        tipo, numero_oficio: oficio, data_base_mes: dataBase ?? null,
        dias: tipo === "prazo" ? Number(dias) || null : null, justificativa: tipo === "prazo" ? justificativa : null }) }));
    } catch (e) { setErro(mensagem(e)); } finally { setOcupado(false); }
  }

  return (
    <form className="cartao__corpo pilha" onSubmit={criar} aria-label="Novo ofício">
      {erro && <Falha>{erro}</Falha>}
      {dataBase && <p>Data-base <span className="num">{fmtCompetencia(dataBase)}</span></p>}
      <div className="campo">
        <label className="campo__rotulo" htmlFor={`oficio-${tipo}`}>Nº do ofício (CT)</label>
        {/* o formulario so' aparece depois do clique que o pediu: o foco vem para o primeiro campo */}
        <input id={`oficio-${tipo}`} name="numero_oficio" autoComplete="off" spellCheck={false} className="entrada--16ch" required maxLength={40} autoFocus
          placeholder="Ex.: 301…" value={oficio} onChange={e => setOficio(e.target.value)} />
      </div>
      {tipo === "prazo" && (
        <>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="prazo-dias">Dias de prorrogação</label>
            {/* max: o teto do pedido na API (api_pleitos.CriarIn.dias, 3.650 dias) */}
            <input id="prazo-dias" name="dias" autoComplete="off" spellCheck={false} className="entrada--16ch" type="number" min={1} max={3650} required
              aria-describedby={sugestao ? "prazo-dias-sugestao" : undefined}
              value={dias} onChange={e => setDias(e.target.value)} />
            {sugestao && (
              <p className="campo__nota" id="prazo-dias-sugestao">
                {sugestao.dias !== null
                  ? `Sugestão: ${sugestao.dias} ${sugestao.dias === 1 ? "dia" : "dias"} (saldo ${brl(sugestao.saldo_centavos)}, `
                    + `ritmo ${brl(sugestao.ritmo_centavos)}/mês de ${fmtCompetencia(sugestao.de)} a ${fmtCompetencia(sugestao.ate)})`
                  : `Sem sugestão de dias. ${sugestao.motivo ?? ""}`}
              </p>
            )}
          </div>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="prazo-just">Justificativa (vai na seção “2. DO PEDIDO”)</label>
            <textarea id="prazo-just" name="justificativa" autoComplete="off" rows={5} required value={justificativa}
              onChange={e => setJustificativa(e.target.value)} />
          </div>
        </>
      )}
      <div className="form-inline">
        <button type="submit" className="btn btn--primario" disabled={ocupado}>{ocupado ? "Criando…" : "Criar ofício"}</button>
        <button type="button" className="btn" onClick={aoCancelar}>Cancelar</button>
      </div>
    </form>
  );
}

/** Passos 2 a 6: anexos, carta, assinado, previa e envio. Pleito do cadastro (enviado antes do sistema) so' aparece. */
export function CartaoPleito({ p, podeEditar, aoMudar, desfecho, contexto }: {
  // `desfecho`: o que aconteceu depois do envio (na aba Prazos, o instrumento que atendeu o pedido);
  // `contexto`: o que o rotulo do servidor nao diz e a tela precisa (no Reajuste, o ciclo do pleito)
  p: Pleito; podeEditar: boolean; aoMudar: () => void; desfecho?: string; contexto?: string;
}) {
  const [corpo, setCorpo] = useState(p.corpo_carta || p.corpo_padrao || "");
  const [erro, setErro] = useState(p.erro_carta ?? "");
  const [reserva, setReserva] = useState<Reserva | null>(null);   // envio preso (409): oferece a liberacao
  const [ocupado, setOcupado] = useState(false);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [tentou, setTentou] = useState(false);   // clicou em Enviar: so' ai' o campo mostra o que falta
  const [descartando, setDescartando] = useState(false);
  const avisar = useMensagem();
  useEffect(() => { setCorpo(p.corpo_carta || p.corpo_padrao || ""); }, [p.id, p.corpo_carta, p.corpo_padrao]);
  const editavel = podeEditar && p.origem === "sistema" && !["enviado", "descartado"].includes(p.situacao);
  useRascunho(editavel && corpo.trim() !== (p.corpo_carta || p.corpo_padrao || "").trim());   // carta editada e ainda nao montada

  async function agir(f: () => Promise<unknown>) {
    setOcupado(true); setErro(""); setReserva(null);
    try { await f(); aoMudar(); } catch (e) { setErro(mensagem(e)); setReserva(envioReservado(e) ? e.corpo : null); } finally { setOcupado(false); }
  }
  function arquivo(caminho: string, extras: Record<string, string>, input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = "";
    if (!f) return;
    const fd = new FormData();
    fd.append("arquivo", f);
    for (const [k, v] of Object.entries(extras)) fd.append(k, v);
    void agir(() => apiForm(caminho, fd));
  }
  async function abrirPrevia() {
    setOcupado(true); setErro("");
    try {
      const pv = await api<Previa>(`/api/pleitos/${p.id}/previa`, { method: "POST" });
      setPrevia(pv);
      setJustificativa("");
      setTentou(false);
    } catch (e) { setErro(mensagem(e)); } finally { setOcupado(false); }
  }
  async function enviar(m: Mensagem) {
    await agir(async () => {
      await api(`/api/pleitos/${p.id}/enviar`, { method: "POST", body: JSON.stringify({
        ...m, justificativa: justificativa || null }) });
      setPrevia(null);
    });
  }
  // issue #447: a curva S fora dos dados de agora trava o envio e a justificativa nao a libera (so' "Atualizar curva S")
  const curvaBloqueia = previa?.pendencias.find(x => x.codigo === "curva_s");
  const precisaJustificativa = (previa?.pendencias.filter(x => x.codigo !== "curva_s").length ?? 0) > 0;
  const faltaJustificativa = precisaJustificativa && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const erroJustificativa = tentou && faltaJustificativa
    ? `Escreva a justificativa, com pelo menos ${MIN_JUSTIFICATIVA} caracteres.` : undefined;
  // o clique em Enviar chega aqui antes do envio: a justificativa que falta aparece junto do campo, com o foco nele
  function validarAntes(): boolean {
    setTentou(true);
    if (curvaBloqueia) { setErro(curvaBloqueia.mensagem); return false; }
    if (faltaJustificativa) document.getElementById(`pl-just-${p.id}`)?.focus();
    return !faltaJustificativa;
  }
  const itens = itensDoPleito(p);

  return (
    <section className="cartao" aria-labelledby={`pleito-${p.id}`} id={`oficio-${p.id}`}>
      <div className="cartao__cabeca">
        <h3 className="cartao__titulo" id={`pleito-${p.id}`}>
          {p.rotulo}{contexto ? ` (${contexto})` : ""}{p.numero_oficio ? ` · ${p.numero_oficio}` : ""}
        </h3>
        <Selo situacao={p.situacao === "enviado" ? "feito" : undefined}>
          {p.situacao === "enviado" ? `enviado ${p.enviado_em ? fmtDataPura(p.enviado_em.slice(0, 10)) : ""}` : p.situacao}
        </Selo>
        {p.origem === "cadastro" && <Selo>Antes do sistema</Selo>}
      </div>
      {desfecho && <p className="cartao__corpo campo__nota">{desfecho}</p>}
      {cadeiaDoPleito(p).map((t, i) => <p key={i} className="cartao__corpo campo__nota">{t}</p>)}
      {p.origem === "sistema" && p.situacao !== "enviado" && (
        <div className="cartao__corpo pilha">
          {erro && <Falha>{erro}</Falha>}
          {reserva && <LiberarEnvio tabela="pleitos" id={p.id} reserva={reserva} aoLiberar={() => { setErro(""); aoMudar(); }} />}

          {itens.length > 0 && (
            <div>
              <span className="painel__titulo">Anexos</span>
              <Checklist itens={itens} legenda={`Anexos de ${p.rotulo}`} editavel={editavel} ocupado={ocupado}
                aoAnexar={(tipo, input) => arquivo(`/api/pleitos/${p.id}/anexos`, { tipo }, input)}
                aoRemover={(id, nome) => void agir(async () => {
                  // #1046: remove no primeiro clique; o Desfazer (15 s) devolve o anexo, e a recusa aparece no cartao
                  await api(`/api/pleitos/${p.id}/anexos/${id}/remover`, { method: "POST" });
                  avisar({ titulo: "Anexo removido.", texto: nome, prazoAbsoluto: prazoDoDesfazer(),
                    desfazer: () => void agir(async () => {
                      await api(`/api/pleitos/${p.id}/anexos/${id}/desfazer-remocao`, { method: "POST" });
                      avisar({ titulo: "Anexo de volta.", texto: nome });
                    }) });
                })} />
            </div>
          )}

          {/* issue #272: a previsao por competencia se confere antes de montar a carta */}
          {/* a reiteracao nao traz cronograma (#277): a previsao e' a do pleito reiterado */}
          {editavel && p.tipo === "reajuste" && p.reemissao !== "reiteracao" && <PleitoPrevisao pleitoId={p.id} dataBase={p.data_base_mes} ciclo={p.ciclo} aoGravar={aoMudar} />}

          <div className="pilha">
            {/* montada a carta, o texto recolhe; montar e baixar ficam fora dele, sempre a' vista */}
            <CartaRecolhivel id={`carta-pleito-${p.id}`} linhas={12} valor={corpo} desabilitado={!editavel} aoMudar={setCorpo}
              montada={!!p.nome_documento} />
            {editavel && (
              <div className="form-inline">
                {/* primario so' enquanto a carta nao foi montada: depois dela o passo e' assinar e enviar */}
                <button type="button" className={`btn${p.nome_documento ? "" : " btn--primario"}`} disabled={ocupado}
                  onClick={() => agir(() => api(`/api/pleitos/${p.id}/montar`, { method: "POST", body: JSON.stringify({ corpo }) }))}>
                  {ocupado ? "Montando…" : "Montar carta"}
                </button>
                {p.nome_documento && (
                  <a className="btn" href={`/api/pleitos/${p.id}/documento`}>
                    Baixar{p.montado_paginas ? ` (${p.montado_paginas} páginas)` : ""}
                  </a>
                )}
              </div>
            )}
          </div>

          {p.nome_documento && editavel && (
            <div className="campo">
              <span className="campo__rotulo">PDF assinado no DocuSign</span>
              <label className="btn espelho__anexar">
                {p.assinado_arquivo ? "Trocar o assinado" : "Anexar o assinado"}
                <input type="file" accept="application/pdf" className="espelho__arquivo" aria-label="Anexar o PDF assinado"
                  onChange={ev => arquivo(`/api/pleitos/${p.id}/assinado`, {}, ev.currentTarget)} />
              </label>
            </div>
          )}
          {/* so' a divergencia do assinado aparece; conferido, o selo da situacao basta */}
          {p.conferencia && !p.conferencia.ok && (
            <ul className="lista-simples">{p.conferencia.avisos.map(a => <li key={a.codigo} className="notas__diverge">{a.mensagem}</li>)}</ul>
          )}

          {p.pendencias.length > 0 && (
            <div>
              <span className="painel__titulo">O que falta</span>
              <Pendencias itens={p.pendencias} />
              {/* issue #447: a curva S fora dos dados de agora se troca sem montar de novo (a carta assinada fica) */}
              {editavel && p.pendencias.some(x => x.codigo === "curva_s") && (
                <div className="form-inline">
                  <button type="button" className="btn" disabled={ocupado}
                    onClick={() => agir(async () => { await api(`/api/pleitos/${p.id}/curva-s`, { method: "POST" }); setPrevia(null); })}>
                    Atualizar curva S
                  </button>
                </div>
              )}
            </div>
          )}

          {editavel && p.nome_documento && !previa && (
            <div className="form-inline">
              <button type="button" className="btn btn--primario" disabled={ocupado} onClick={abrirPrevia}>Prévia do e-mail</button>
            </div>
          )}
          {editavel && (descartando
            ? <FormMotivo id={`descartar-pleito-${p.id}`} titulo="Descartar este ofício" rotulo="Motivo (obrigatório)"
                acao="Descartar o ofício" acaoOcupada="Descartando…" ocupado={ocupado}
                aoFechar={() => setDescartando(false)}
                aoConfirmar={motivo => void agir(() => api(`/api/pleitos/${p.id}/descartar`, { method: "POST", body: JSON.stringify({ motivo }) }))} />
            : <button type="button" className="btn btn--pequeno" disabled={ocupado} onClick={() => setDescartando(true)}>Descartar</button>)}

          {previa && (
            <div aria-label="Prévia do e-mail">
              <ComporEmail key={p.id} ocupado={ocupado} anexos={previa.anexos}
                validarAntes={validarAntes}
                inicial={{ para: previa.para, copia: previa.copia, cco: [], assunto: previa.assunto, corpo: previa.corpo }}
                antes={previa.pendencias.length > 0 && (
                  <>
                  <div className="campo ol-pendencias">
                    {/* issue #447: o motivo vem antes do pedido de justificativa */}
                    <Pendencias itens={previa.pendencias} />
                  </div>
                    {precisaJustificativa && <CaixaJustificativa>
                    <label className="campo__rotulo" htmlFor={`pl-just-${p.id}`}>
                      Justificativa (obrigatória para enviar com pendência)
                    </label>
                    <textarea id={`pl-just-${p.id}`} name="justificativa" autoComplete="off" rows={2} maxLength={2000} value={justificativa}
                      aria-invalid={erroJustificativa ? true : undefined} aria-describedby={erroJustificativa ? `pl-just-${p.id}-erro` : undefined}
                      onChange={e => setJustificativa(e.target.value)} />
                    {/* F-69: a condicao do Enviar aparece no erro do campo, quando o Enviar e' clicado sem ela */}
                    <ErroCampo id={`pl-just-${p.id}-erro`} erro={erroJustificativa} />
                    </CaixaJustificativa>}
                  </>
                )}
                aoEnviar={enviar} aoDescartar={() => setPrevia(null)} />
              {previa.total > previa.limite && (
                <p className="notas__diverge">Anexos passam do limite: {mb(previa.total)} de {mb(previa.limite)} permitidos.</p>
              )}
            </div>
          )}
        </div>
      )}
      {p.situacao === "enviado" && p.envio_justificativa && (
        <div className="cartao__corpo"><CaixaAviso nivel="atencao">Enviado com ressalva: {p.envio_justificativa}</CaixaAviso></div>
      )}
    </section>
  );
}

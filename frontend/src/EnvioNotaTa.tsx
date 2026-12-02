import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiForm, ApiErro } from "./api";
import ComporEmail, { type Mensagem } from "./ComporEmail";
import { contagem, fraseDaFalta, gruposDeAnexos, type AcaoAnexo, type AnexoPrevia, type EstadoAnexo, type Extra,
         type GrupoAnexos, type LinkPrevia } from "./envioAnexos";
import { ConferenciaNotas, travadoPorCertidao } from "./EtapaEnvio";
import Falha from "./Falha";
import { brl } from "./formato";
import { erroDaJustificativa, MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import LiberarEnvio, { envioReservado, type Reserva } from "./LiberarEnvio";
import { Link } from "./Link";
import type { Metade } from "./medicao";
import { AvisoTa } from "./MedicaoTa";
import { iniciarEnvio, mensagem, naturezaDoEnvio, notasDe, resumoDe, useCertidoes, type Envio } from "./NotasAEnviar";
import { SeloTa } from "./pecasTa";
import { fmtHora } from "./tempo";
import "./ta-envio.css";

// Envio da nota, o passo 5 da medição na identidade TA (issue #925; protótipo aprovado pelo dono em 01/12/2026,
// prototipos/todas-paginas-tailadmin-2026-12-01/paginas/envio-nota.html). O passo abre o e-mail ao órgão já montado:
// o envio começa sozinho na primeira visita de quem edita (POST /api/notas/envio/iniciar devolve o protocolo que já
// existe). Ao lado, no lugar do Resumo, a lista única dos anexos do e-mail. Com documento faltando o botão de envio
// fica travado e diz o que falta; a saída é "Enviar sem ela, com justificativa", e o servidor exige e grava a
// justificativa (protocolo.JUSTIFICATIVA_FALTA). Certidão vencida trava o pacote (docs/adr/0002). Só o envio sem carta
// (SINFRA) passa por aqui; o com carta (MTPAR, SES) e o de mais de um e-mail seguem em EtapaEnvio, sem desenho novo.

type Det = {
  envio: Envio | null; situacao_protocolo: string;
  previa: { para: string[]; copia: string[]; assunto: string; corpo: string; anexos: AnexoPrevia[]; links?: LinkPrevia[] };
  bloqueio: string | null; pendencias: string[];
  /** issue #278/#562: reajuste sem apostilamento ou nota divergente; o campo da justificativa diz o motivo */
  exige_justificativa?: boolean;
  extras: Extra[];
};

// a mesma conferência do EnviarNota (issue #100): os anexos sem depender da ordem
function assinaturaAnexos(anexos: { nome: string; tamanho: number }[]): string {
  return JSON.stringify(anexos.map(a => [a.nome, a.tamanho] as const).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1])));
}

const GLIFO: Record<EstadoAnexo, string> = {
  ok: "M5.5 8.2l1.8 1.8 3.2-3.5", aviso: "M8 4.8V8l2.2 1.4", falta: "M8 5v3.5 M8 11h.01", vencida: "M8 5v3.5 M8 11h.01",
};
const LIDO: Record<EstadoAnexo, string> = { ok: "pronto", aviso: "vence em breve", falta: "falta", vencida: "trava o envio" };

export default function EnvioNotaTa({ envio, outras, podeEditar, versaoDocs, recarregarEnvios, aoAnexarItem, aoMudar, pronta,
  aoSemAOutra, aoIrNotas, children }: {
  envio: Envio; outras: Envio[]; podeEditar: boolean; versaoDocs: number; recarregarEnvios: () => Promise<void>;
  aoAnexarItem: () => void;
  /** depois de enviar: a página lê tudo de novo e mostra o aviso */
  aoMudar: (aviso?: string) => void;
  pronta: Metade | null; aoSemAOutra: () => void; aoIrNotas: () => void;
  /** a página põe o e-mail no cartão do passo e os anexos no lugar do Resumo */
  children: (email: React.ReactNode, anexos: React.ReactNode) => React.ReactNode;
}) {
  const pid = envio.protocolo_id;
  const [det, setDet] = useState<Det | null>(null);
  const [erro, setErro] = useState("");
  const [erroAcao, setErroAcao] = useState("");
  const [aviso, setAviso] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [justificando, setJustificando] = useState(false);
  const [justificativa, setJustificativa] = useState("");
  const [tentou, setTentou] = useState(false);
  const [emailMexido, setEmailMexido] = useState(false);
  const [anexando, setAnexando] = useState(false);
  const [remover, setRemover] = useState<string | null>(null);
  const certidoes = useCertidoes(envio.contrato_id, naturezaDoEnvio(envio));
  const anexosLidos = useRef<string | null>(null);

  // o envio comeca sozinho na primeira visita de quem edita, uma vez por composicao. `manter`: o servidor devolve o
  // protocolo que ja' existe para estas medicoes, sem recompor o que outra aba juntou depois da leitura da lista
  const iniciados = useRef(new Set<string>());
  const [falhouAbrir, setFalhouAbrir] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const abre = podeEditar && pid === null && ["pronto", "pendente", "a_pedido"].includes(envio.situacao);
  useEffect(() => {
    const vez = `${envio.chave}#${tentativa}`;
    if (!abre || iniciados.current.has(vez)) return;
    iniciados.current.add(vez);
    setOcupado(true); setFalhouAbrir(false);
    iniciarEnvio(envio.contrato_id, envio.medicao_ids, undefined, true).then(() => recarregarEnvios())
      .catch(x => { setErroAcao(mensagem(x)); setFalhouAbrir(true); }).finally(() => setOcupado(false));
  }, [abre, tentativa, envio.chave, envio.contrato_id, envio.medicao_ids, recarregarEnvios]);

  const carregar = useCallback(async () => {
    if (pid === null) { setDet(null); return; }
    try {
      const novo = await api<Det>(`/api/notas/envio/${pid}`);
      const assinatura = assinaturaAnexos(novo.previa.anexos);
      if (anexosLidos.current !== null && anexosLidos.current !== assinatura) setAviso("Os anexos mudaram e o e-mail foi montado de novo: confira antes de enviar.");
      anexosLidos.current = assinatura;
      setDet(novo); setErro("");
    } catch (x) { setErro(mensagem(x)); }
  }, [pid]);
  useEffect(() => { void carregar(); }, [carregar, versaoDocs]);

  async function agir(f: () => Promise<void>) {
    setOcupado(true); setErroAcao(""); setReserva(null);
    try { await f(); } catch (x) { setErroAcao(mensagem(x)); setReserva(envioReservado(x) ? x.corpo : null); } finally { setOcupado(false); }
  }
  const depoisDeAnexar = async () => { await recarregarEnvios(); await carregar(); aoAnexarItem(); };

  const grupos: GrupoAnexos[] = gruposDeAnexos(envio, certidoes, det?.previa ?? null, det?.extras ?? []);
  const todas = grupos.flatMap(g => g.linhas);
  const pendencias = det?.pendencias ?? [];
  const exige = !!det?.exige_justificativa;
  const pedeTexto = pendencias.length > 0 || exige;
  const falta = fraseDaFalta(grupos, pendencias.length);
  const bloqueado = !!det?.bloqueio || envio.situacao === "bloqueado";
  const idJust = `envio-justificativa-${pid ?? 0}`;
  const erroJust = tentou ? erroDaJustificativa(justificativa) : undefined;
  const anexosVistos = (det?.previa.anexos ?? []).map(a => ({ nome: a.nome, tamanho: a.tamanho }));

  async function enviar(m: Mensagem) {
    if (pid === null) return;
    if (pedeTexto) {
      setTentou(true);
      if (erroDaJustificativa(justificativa)) { document.getElementById(idJust)?.focus(); return; }
    }
    setAviso("");
    await agir(async () => {
      try {
        await api(`/api/notas/envio/${pid}/enviar`, { method: "POST", body: JSON.stringify({
          para: m.para, copia: m.copia, cco: m.cco, assunto: m.assunto, corpo: m.corpo,
          ...(pedeTexto ? { justificativa: justificativa.trim() } : {}),
          confirmadas: pendencias.length > 0 ? pendencias : null, anexos: anexosVistos }) });
      } catch (x) {
        // o que falta mudou desde a leitura: a lista de agora toma o lugar e o envio espera o novo clique, com o texto
        // escrito e o e-mail como estao
        if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "CONFIRMAR_PENDENCIAS") {
          const agora: string[] = x.corpo.pendencias ?? [];
          setDet(d => d && { ...d, pendencias: agora });
          if (agora.length === 0) setJustificando(false);
          void recarregarEnvios();
          setAviso(agora.length > 0 ? "O que falta mudou: confira a lista e envie de novo." : "");
          return;
        }
        if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "ANEXOS_MUDARAM") await carregar();
        throw x;
      }
      aoMudar(`Nota enviada às ${fmtHora(new Date().toISOString())}.`);
    });
  }

  const juntar = (o: Envio) => agir(async () => {
    await iniciarEnvio(envio.contrato_id, [...new Set([...envio.medicao_ids, ...o.medicao_ids])].sort((a, b) => a - b));
    await recarregarEnvios();
  });

  async function anexarItem(acao: AcaoAnexo, arquivos: FileList | null) {
    const f = Array.from(arquivos ?? []).find(x => x.type === "application/pdf" || x.name.toLowerCase().endsWith(".pdf"));
    if (!f) return;
    const fd = new FormData();
    fd.append("arquivo", f);
    await agir(async () => {
      if (acao.tipo === "regularidade") {
        fd.append("entidade_id", String(acao.entidadeId));
        await apiForm("/api/documentos/regularidades", fd);
      } else if (acao.tipo === "frc") {
        fd.append("tipo_doc", "fatura");
        await apiForm(`/api/medicoes/${acao.medicaoId}/notas`, fd);
      }
      await depoisDeAnexar();
    });
  }

  const tirar = (acao: Extract<AcaoAnexo, { id: number }>) => agir(async () => {
    if (pid === null) return;
    const caminho = acao.tipo === "extra" ? `/api/protocolos/${pid}/pecas/${acao.id}/remover` : `/api/protocolos/${pid}/links/${acao.id}/remover`;
    await api(caminho, { method: "POST", body: "{}" });
    setRemover(null);
    await carregar();
  });

  function acaoDaLinha(chave: string, texto: string, acao?: AcaoAnexo) {
    if (!acao || !podeEditar) return null;
    const peq = "ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq";
    if (acao.tipo === "regularidade" || acao.tipo === "frc") {
      return (
        <label className={`${peq} ta-env-item__acao`}>{ocupado ? "Anexando…" : "Anexar"}
          <input type="file" accept="application/pdf" className="sr-only" disabled={ocupado} aria-label={`Anexar ${texto}`}
            onChange={ev => { const fs = ev.currentTarget.files; void anexarItem(acao, fs); ev.currentTarget.value = ""; }} />
        </label>
      );
    }
    if (acao.tipo === "documentos") return <Link className={`${peq} ta-env-item__acao`} para={{ tela: "documentos" }} aria-label={`Anexar ${texto} em Documentos`}>Anexar</Link>;
    if (acao.tipo === "notas") return <button type="button" className={`${peq} ta-env-item__acao`} onClick={aoIrNotas} aria-label={`Anexar ${texto} no passo Notas`}>Anexar</button>;
    if (remover !== chave) {
      return <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq ta-env-item__acao" disabled={ocupado}
        onClick={() => setRemover(chave)} aria-label={`Tirar ${texto} do e-mail`}>Tirar</button>;
    }
    return (
      <span className="ta-env-item__confirmar" role="group" aria-label={`Tirar ${texto} do e-mail`}>
        {emailMexido && <span>O texto editado do e-mail será montado de novo.</span>}
        <button type="button" className={`${peq} ta-env-perigo`} disabled={ocupado} onClick={() => void tirar(acao)}>Tirar do e-mail</button>
        <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" onClick={() => setRemover(null)}>Manter</button>
      </span>
    );
  }

  const { prontas, total } = contagem(todas);
  const anexos = (
    <section className="ta-cartao ta-medp__lado-cartao ta-env-anexos" aria-labelledby="ta-env-anexos-t">
      <div className="ta-env-anexos__cab">
        <h2 className="ta-medp__cartao-titulo" id="ta-env-anexos-t">Anexos do e-mail</h2>
        {total > 0 && <SeloTa pequeno tom={todas.some(l => l.estado === "vencida") ? "ruim" : prontas === total ? "bom" : "alerta"}>{`${prontas} de ${total}`}</SeloTa>}
      </div>
      {grupos.map(g => {
        const c = contagem(g.linhas);
        return (
          <div key={g.titulo} className="ta-env-grupo">
            <div className="ta-env-grupo__cab">
              <h3>{g.titulo}</h3>
              <SeloTa pequeno tom={g.linhas.some(l => l.estado === "vencida") ? "ruim" : c.prontas === c.total ? "bom" : "alerta"}>{`${c.prontas} de ${c.total}`}</SeloTa>
            </div>
            <ul>
              {g.linhas.map(l => (
                <li key={l.chave} className={`ta-env-item ta-env-item--${l.estado}`}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" /><path d={GLIFO[l.estado]} /></svg>
                  <span className="sr-only">{LIDO[l.estado]}: </span>
                  <span className="ta-env-item__texto">{l.texto}{l.apoio && <small>{l.apoio}</small>}</span>
                  {l.valor != null && <span className="ta-env-item__valor">{brl(l.valor)}</span>}
                  {acaoDaLinha(l.chave, l.texto, l.acao)}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {podeEditar && pid !== null && !anexando && (
        <div className="ta-env-anexos__pe">
          <button type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" onClick={() => setAnexando(true)}>
            Anexar documento ou link do OneDrive</button>
        </div>
      )}
      {podeEditar && pid !== null && anexando && (
        <AnexarDocumento protocoloId={pid} ocupado={ocupado} agir={agir} aoMudar={carregar} aoFechar={() => setAnexando(false)} />
      )}
    </section>
  );

  const r = resumoDe(envio);
  const esperando = envio.situacao === "esperando";
  const temDivergencia = (envio.divergencias ?? []).length > 0 || (envio.acima_da_medicao ?? []).length > 0;
  const outrasAqui = podeEditar && !esperando ? outras.filter(o => o.situacao !== "esperando" && o.familia === envio.familia) : [];

  const rodape = (enviarAgora: () => void) => {
    if (bloqueado || esperando) {
      return <button type="button" className="ta-env-enviar" disabled>Enviar o e-mail</button>;
    }
    if (pendencias.length > 0 && !justificando) {
      return <>
        <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" disabled={ocupado}
          onClick={() => { setJustificando(true); setTimeout(() => document.getElementById(idJust)?.focus(), 0); }}>{falta.saida}</button>
        <button type="button" className="ta-env-enviar" disabled aria-describedby="ta-env-falta">{falta.botao}</button>
      </>;
    }
    return <>
      {justificando && !exige && (
        <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" disabled={ocupado}
          onClick={() => { setJustificando(false); setTentou(false); }}>Cancelar</button>
      )}
      <button type="button" className="ta-env-enviar" disabled={ocupado} onClick={enviarAgora}>
        {ocupado ? "Enviando…" : pedeTexto ? "Enviar com justificativa" : "Enviar o e-mail"}</button>
    </>;
  };

  // a justificativa: o que vai faltar no e-mail e o texto, gravado com o envio. O reajuste sem apostilamento e a nota
  // divergente (#278, #562) pedem o texto desde a abertura, como antes
  const caixaJustificativa = pedeTexto && (justificando || exige) && !bloqueado && (
    <div className="ta-env-just">
      {pendencias.length > 0 && (
        <div>
          <p className="ta-env-just__titulo">{pendencias.length === 1 ? "Vai sem:" : `Vão sem estes ${pendencias.length} itens:`}</p>
          <ul>{pendencias.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </div>
      )}
      <label htmlFor={idJust}>{(envio.divergencias ?? []).some(d => d.grau === "divergente") ? "Motivo do envio com a nota divergente" : "Justificativa"}</label>
      <textarea id={idJust} name="justificativa" rows={3} maxLength={2000} value={justificativa} placeholder={`Pelo menos ${MIN_JUSTIFICATIVA} caracteres`}
        aria-invalid={erroJust ? true : undefined} aria-describedby={erroJust ? `${idJust}-erro` : undefined}
        onChange={ev => setJustificativa(ev.target.value)} />
      {erroJust && <p className="ta-env-erro" id={`${idJust}-erro`}>{erroJust}</p>}
    </div>
  );

  const email = (
    <section className="ta-env" aria-labelledby="ta-env-t">
      <div className="ta-env__cab">
        <h2 id="ta-env-t">E-mail ao órgão</h2>
        <p>{[envio.descricao, notasDe(envio), brl(envio.valor_centavos)].filter(Boolean).join(" · ")}</p>
      </div>
      {outrasAqui.length > 0 && (
        <div className="ta-env-juntar" role="group" aria-label="Notas desta obra ainda não enviadas">
          <p>{outrasAqui.length === 1 ? "Há 1 nota desta obra ainda não enviada:" : `Há ${outrasAqui.length} notas desta obra ainda não enviadas:`}</p>
          {outrasAqui.map(o => (
            <div key={o.chave} className="ta-env-juntar__linha">
              <strong>{[o.descricao, notasDe(o), brl(o.valor_centavos)].filter(Boolean).join(" · ")}</strong>
              <button type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" disabled={ocupado}
                onClick={() => void juntar(o)} aria-label={`Juntar ${o.descricao} neste e-mail`}>Juntar neste e-mail</button>
            </div>
          ))}
        </div>
      )}
      {temDivergencia && <div className="ta-legado"><ConferenciaNotas envios={[envio]} /></div>}
      {esperando && (
        <AvisoTa titulo={r.selo} acoes={podeEditar && pronta ? (
          <button type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" onClick={aoSemAOutra}>
            {pronta.tipo === "execucao" ? "Enviar a medição sem o reajuste…" : "Enviar o reajuste sem a medição…"}</button>) : undefined}>
          {r.motivo}
        </AvisoTa>
      )}
      {bloqueado && (
        <AvisoTa nivel="critico" titulo="Envio bloqueado">
          {travadoPorCertidao([envio]) ? <>Certidão vencida: emita a nova em <Link para={{ tela: "documentos" }}>Documentos</Link>.</>
            : det?.bloqueio ?? r.motivo}
        </AvisoTa>
      )}
      {erro && <div className="ta-legado"><Falha>Não foi possível abrir o envio: {erro}</Falha></div>}
      {erroAcao && <div className="ta-legado"><Falha>{erroAcao}</Falha></div>}
      {reserva && pid !== null && (
        <div className="ta-legado"><LiberarEnvio tabela="protocolos" id={pid} reserva={reserva} aoLiberar={() => { setErroAcao(""); void carregar(); }} /></div>
      )}
      <p className={aviso ? "ta-env-aviso" : "sr-only"} role="status">{aviso}</p>
      {pendencias.length > 0 && <span className="sr-only" id="ta-env-falta">Falta: {pendencias.join("; ")}</span>}
      {podeEditar && det && !esperando ? (
        <ComporEmail key={`${pid}-${(det.extras ?? []).map(x => x.id).join(".")}-${(det.previa.links ?? []).map(x => x.id).join(".")}-${assinaturaAnexos(anexosVistos)}`}
          ocupado={ocupado} anexos={det.previa.anexos}
          inicial={{ para: det.previa.para, copia: det.previa.copia, cco: [], assunto: det.previa.assunto, corpo: det.previa.corpo }}
          aoMexer={setEmailMexido} aoEnviar={m => void enviar(m)} aoDescartar={() => undefined}
          ta={{ depois: caixaJustificativa, acoes: rodape }} />
      ) : !podeEditar && det ? <EmailLido det={det} />
        : falhouAbrir && abre && pid === null ? (
          <div className="ta-botoes">
            {/* o estado pode ter mudado (a outra metade, o registro por fora): le' os envios de novo antes de tentar */}
            <button type="button" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" disabled={ocupado}
              onClick={() => { setErroAcao(""); void recarregarEnvios().then(() => setTentativa(t => t + 1)); }}>Tentar de novo</button>
          </div>)
        : (pid === null && abre) || (pid !== null && !det && !erro) ? <p className="ta-medp__vazio">Montando o e-mail…</p> : null}
    </section>
  );

  return <>{children(email, anexos)}</>;
}

/** Quem só consulta vê o e-mail montado, sem as ações. */
function EmailLido({ det }: { det: Det }) {
  const p = det.previa;
  return (
    <dl className="ta-env-lido">
      <div><dt>Para</dt><dd>{p.para.join(", ") || "—"}</dd></div>
      {p.copia.length > 0 && <div><dt>Cc</dt><dd>{p.copia.join(", ")}</dd></div>}
      <div><dt>Assunto</dt><dd>{p.assunto}</dd></div>
      <div className="ta-env-lido__corpo"><dt className="sr-only">Corpo</dt><dd>{p.corpo}</dd></div>
    </dl>
  );
}

/** "Anexar documento ou link do OneDrive": o PDF ou .zip a mais no e-mail (vai sempre solto) ou o link do arquivo
 *  grande, que entra no corpo e não conta no limite dos anexos. */
function AnexarDocumento({ protocoloId, ocupado, agir, aoMudar, aoFechar }: {
  protocoloId: number; ocupado: boolean; agir: (f: () => Promise<void>) => Promise<void>; aoMudar: () => Promise<void>; aoFechar: () => void;
}) {
  const [nome, setNome] = useState("");
  const [url, setUrl] = useState("");
  const [tentou, setTentou] = useState(false);
  const erroNome = tentou && !nome.trim() ? "Escreva o nome do arquivo." : undefined;
  const erroUrl = tentou && !url.trim() ? "Cole o link do OneDrive." : undefined;
  const id = `ta-env-link-${protocoloId}`;

  function anexar(arquivos: FileList | null) {
    const todos = Array.from(arquivos ?? []);
    if (todos.length === 0) return;
    void agir(async () => {
      const recusados = todos.filter(f => !/\.(pdf|zip)$/i.test(f.name));
      if (recusados.length > 0) throw new Error(`Só PDF ou .zip: ${recusados.map(f => f.name).join(", ")}`);
      for (const f of todos) {
        const fd = new FormData();
        fd.append("tipo", "anexo");
        fd.append("arquivo", f);
        await apiForm(`/api/protocolos/${protocoloId}/pecas`, fd);
      }
      await aoMudar();
      aoFechar();
    });
  }

  function adicionarLink(ev: React.FormEvent) {
    ev.preventDefault();
    setTentou(true);
    if (!nome.trim()) { document.getElementById(`${id}-nome`)?.focus(); return; }
    if (!url.trim()) { document.getElementById(`${id}-url`)?.focus(); return; }
    void agir(async () => {
      await api(`/api/protocolos/${protocoloId}/links`, { method: "POST", body: JSON.stringify({ nome: nome.trim(), url: url.trim() }) });
      await aoMudar();
      aoFechar();
    });
  }

  return (
    <div className="ta-env-anexar" role="group" aria-label="Anexar documento ou link do OneDrive">
      <label className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq">
        {ocupado ? "Anexando…" : "Escolher PDF ou .zip"}
        <input type="file" accept=".pdf,.zip,application/pdf,application/zip" multiple className="sr-only" disabled={ocupado}
          aria-label="Anexar documento em PDF ou .zip" onChange={ev => { const fs = ev.currentTarget.files; anexar(fs); ev.currentTarget.value = ""; }} />
      </label>
      <form className="ta-env-anexar__link" onSubmit={adicionarLink} noValidate>
        <div className="ta-env-dado">
          <label htmlFor={`${id}-nome`}>Nome do arquivo</label>
          <input id={`${id}-nome`} type="text" value={nome} maxLength={200} disabled={ocupado}
            aria-invalid={erroNome ? true : undefined} aria-describedby={erroNome ? `${id}-nome-erro` : undefined} onChange={ev => setNome(ev.target.value)} />
          {erroNome && <p className="ta-env-erro" id={`${id}-nome-erro`}>{erroNome}</p>}
        </div>
        <div className="ta-env-dado">
          <label htmlFor={`${id}-url`}>Link do OneDrive</label>
          <input id={`${id}-url`} type="url" name="link_url" value={url} maxLength={2100} placeholder="https://…sharepoint.com/…" autoComplete="off" spellCheck={false}
            disabled={ocupado} aria-invalid={erroUrl ? true : undefined} aria-describedby={erroUrl ? `${id}-url-erro` : undefined} onChange={ev => setUrl(ev.target.value)} />
          {erroUrl && <p className="ta-env-erro" id={`${id}-url-erro`}>{erroUrl}</p>}
        </div>
        <div className="ta-botoes">
          <button type="submit" className="ta-medp__btn ta-medp__btn--contorno ta-medp__btn--peq" disabled={ocupado}>Adicionar link</button>
          <button type="button" className="ta-medp__btn ta-medp__btn--texto ta-medp__btn--peq" onClick={aoFechar}>Fechar</button>
        </div>
      </form>
    </div>
  );
}

import { useId, useState } from "react";
import { api, mensagemDeErro } from "./api";
import { FINAIS, tituloMedicao } from "./medicao";
import { Bloco, BotaoLink, Botao, Campo, FeitoEm, Recusa, Traco, useConfirmacao } from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { Selo } from "./pecasKit";
import type { ProtocoloDet } from "./Protocolo";
import RegistrarFora from "./RegistrarFora";
import { fmtDataPura } from "./tempo";

// Envio da nota feito (prototipo aprovado em 03/12/2026, final-kit/passos.js, pEnvio modo "feito"): "Feito em", os envios
// da medicao (o pelo sistema, com quem enviou, e o externo, com a observacao registrada), o nº do processo no orgao com
// Salvar (POST /api/notas/{medicao_id}/numero-orgao, que aceita o nº ou o link do SIGA) e "Registrar novo envio externo"
// (o reprotocolo, na janela do envio externo). Onde o orgao junta medicao e reajuste (SINFRA, Pref. VG) o processo e' um
// so'; onde separa (MTPAR, SES), um campo por medicao. Diretoria: em leitura.

type Linha = { chave: string; data: string; sistema: boolean; por?: string | null; obs?: string | null; oficio?: string | null };

const dia = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");

/** Os envios das medicoes do grupo, do mais antigo ao mais novo, sem repetir o que um registro so' gravou nas duas. */
export function enviosDoGrupo(grupo: Medicao[], protocolos: ProtocoloDet[] | null): Linha[] {
  const ids = new Set(grupo.map(x => x.id));
  const doSistema = (protocolos ?? []).filter(p => p.situacao === "enviado" && p.medicoes.some(x => ids.has(x.id)));
  const linhas: Linha[] = doSistema.map(p => ({ chave: `p${p.id}`, data: p.enviado_em ?? p.criado_em, sistema: true, por: p.enviado_por ?? null }));
  const vistos = new Set<string>();
  for (const x of grupo) {
    for (const r of x.protocolos.filter(r => !r.protocolo_id)) {
      const chave = `${r.data}|${r.numero_oficio ?? ""}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      const m = x as Medicao & { envio_externo_em?: string | null; envio_externo_obs?: string | null };
      linhas.push({ chave: `m${r.id}`, data: r.data, sistema: false, oficio: r.numero_oficio,
        obs: m.envio_externo_em && m.envio_externo_em.slice(0, 10) === r.data.slice(0, 10) ? m.envio_externo_obs ?? null : null });
    }
  }
  return linhas.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
}

/** O nº do processo que vale para a medicao: o do envio pelo sistema ou, no externo, o do registro mais novo. */
function processoDe(x: Medicao, protocolos: ProtocoloDet[] | null): string {
  const doSistema = (protocolos ?? []).filter(p => p.situacao === "enviado" && p.medicoes.some(y => y.id === x.id)).map(p => p.numero_orgao).find(Boolean);
  return doSistema ?? x.protocolos.filter(r => !r.protocolo_id).map(r => r.numero_processo).filter(Boolean).at(-1) ?? "";
}

export function EnvioFeito({ m, grupo, junta, contratoId, protocolos, podeEditar, comSiga = false, atual, aoIrAtual, aoMudar }: {
  /** a medicao da pagina e o grupo (no par, a medicao e o reajuste) */
  m: Medicao; grupo: Medicao[];
  /** o orgao junta medicao e reajuste num processo so' (SINFRA, Pref. VG) */
  junta: boolean;
  contratoId: number;
  /** os protocolos da obra (useProtocolos(...).dados?.protocolos); null enquanto le */
  protocolos: ProtocoloDet[] | null;
  podeEditar: boolean;
  /** a obra acompanha o processo pelo SIGA: o campo e' "Processo ou link do SIGA" */
  comSiga?: boolean;
  /** "Ir ao passo atual (…)" no Feito em, quando a medicao segue aberta */
  atual?: string | null; aoIrAtual?: () => void;
  /** depois de salvar o processo ou registrar o reprotocolo: a pagina le de novo */
  aoMudar: (aviso?: string) => void;
}) {
  const [fora, setFora] = useState(false);
  const linhas = enviosDoGrupo(grupo, protocolos);
  const primeiro = grupo.flatMap(x => x.protocolos.map(p => p.data)).sort().at(0) ?? linhas[0]?.data ?? null;
  const abertas = grupo.filter(x => !FINAIS.includes(x.estado));
  const edita = podeEditar && !FINAIS.includes(m.estado);
  const unidades = abertas.length === 0 ? [] : junta ? [abertas] : abertas.map(x => [x]);
  const rotulo = comSiga ? "Processo ou link do SIGA" : "Nº do processo no órgão";

  return (
    <>
      <FeitoEm data={dia(primeiro)} atual={atual} aoIrAtual={aoIrAtual} />
      <Bloco titulo="Envios">
        {linhas.length === 0 && <p className="k-texto"><Traco /></p>}
        {linhas.map(l => (
          <p key={l.chave} className="k-texto">
            {l.sistema
              ? <>Enviada em <strong>{dia(l.data)}</strong> · pelo sistema{l.por ? ` por ${l.por}` : ""}</>
              : <>Envio externo registrado em <strong>{dia(l.data)}</strong>{l.oficio ? ` · ofício ${l.oficio}` : ""}{l.obs ? ` · ${l.obs}` : ""} <Selo>Externo</Selo></>}
          </p>
        ))}
      </Bloco>
      <Bloco titulo="Processo no órgão">
        {!edita || unidades.length === 0 ? (
          (junta || grupo.length === 1 ? [grupo] : grupo.map(x => [x])).map(u => {
            const valor = u.map(x => processoDe(x, protocolos)).find(Boolean);
            return (
              <p key={u.map(x => x.id).join("-")} className="k-texto">
                {!junta && grupo.length > 1 && <>{tituloMedicao(u[0])}: </>}{valor || <Traco />}
              </p>
            );
          })
        ) : unidades.map(u => (
          <CampoProcesso key={u.map(x => x.id).join("-")} ms={u} rotulo={unidades.length > 1 ? `${rotulo} · ${tituloMedicao(u[0])}` : rotulo}
            inicial={u.map(x => processoDe(x, protocolos)).find(Boolean) ?? ""} comSiga={comSiga} aoMudar={aoMudar} />
        ))}
        {edita && (
          <p className="k-texto">
            <BotaoLink onClick={() => setFora(true)}>Registrar novo envio externo</BotaoLink>{" "}
            <span className="k-texto k-texto--pequeno k-texto-fraco">· reprotocolo</span>
          </p>
        )}
      </Bloco>
      {fora && (
        <RegistrarFora reprotocolo={{ contratoId, medicoes: grupo, medicaoId: m.id }} comSiga={comSiga}
          aoRecarregar={() => aoMudar()} aoFechar={() => setFora(false)} aoFeito={a => { setFora(false); aoMudar(a); }} />
      )}
    </>
  );
}

/** O nº do processo (ou o link do SIGA) de uma unidade: no par que o orgao junta, gravado nas duas medicoes. */
function CampoProcesso({ ms, rotulo, inicial, comSiga, aoMudar }: {
  ms: Medicao[]; rotulo: string; inicial: string; comSiga: boolean; aoMudar: (aviso?: string) => void;
}) {
  const id = useId();
  // #1006: o Salvar confirma no proprio lugar ("Salvo" com o visto) e volta ao texto normal; o campo continua a' vista
  const [confirmacao, confirmar] = useConfirmacao("Salvo", "Processo salvo.");
  const [numero, setNumero] = useState(inicial);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  // O botao nao fica apagado esperando o numero (issue #11): o clique diz o que falta, junto do campo.
  const [tentou, setTentou] = useState(false);
  const erroNumero = tentou && !numero.trim() ? (comSiga ? "Informe o nº do processo ou o link do SIGA." : "Informe o nº do processo no órgão.") : undefined;

  async function salvar() {
    setTentou(true);
    if (!numero.trim()) { document.getElementById(id)?.focus(); return; }
    setOcupado(true); setErro("");
    const gravadas: string[] = [];
    try {
      for (const x of ms) {
        await api(`/api/notas/${x.id}/numero-orgao`, { method: "POST", body: JSON.stringify({ numero: numero.trim() }) });
        gravadas.push(tituloMedicao(x));
      }
      confirmar();
      aoMudar();
    } catch (e) {
      setErro(gravadas.length > 0 ? `${mensagemDeErro(e)} O processo já ficou na ${gravadas.join(" e na ")}; salve novamente para a outra.` : mensagemDeErro(e));
      if (gravadas.length > 0) aoMudar();   // a pagina le de novo e mostra o que ja' foi gravado
    } finally { setOcupado(false); }
  }

  return (
    <form className="k-pilha k-pilha--3" noValidate onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
      <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
        <Campo rotulo={rotulo} id={id} erro={erroNumero}>
          <input id={id} name="numero_orgao" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={300} value={numero}
            placeholder={comSiga ? "nº do processo ou https://…" : "nº atribuído pelo órgão ao protocolo…"}
            aria-invalid={erroNumero ? true : undefined} aria-describedby={erroNumero ? `${id}-erro` : undefined}
            onChange={ev => setNumero(ev.target.value)} />
        </Campo>
        <Botao type="submit" ocupado={ocupado} gerundio="Salvando…" confirmacao={confirmacao}>Salvar</Botao>
      </div>
      {erro && <Recusa>{erro}</Recusa>}
    </form>
  );
}

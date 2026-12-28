import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, ApiErro, comPontoFinal, mensagemDeErro } from "./api";
import { IconeKit } from "./iconesKit";
import { FINAIS, tituloMedicao } from "./medicao";
import { Bloco, BotaoLink, Botao, Campo, FeitoEm, LinhaLista, Lista, Recusa, Traco } from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { useMensagem } from "./mensagemFlutuante";
import { Falha, Selo } from "./pecasKit";
import { usePedidoConferido } from "./pedidoConferido";
import type { ProtocoloDet } from "./Protocolo";
import type { ProcessoSiga } from "./siga";
import RegistrarFora from "./RegistrarFora";
import { fmtDataPura, fmtHora } from "./tempo";

// Envio da nota feito (prototipo aprovado em 03/12/2026, final-kit/passos.js, pEnvio modo "feito"): "Feito em", os envios
// da medicao (o pelo sistema, com quem enviou, e o externo, com a observacao registrada), o processo no orgao (gravado, uma
// linha que se le, com o "Trocar"; sem ele, o campo com Salvar: POST /api/notas/{medicao_id}/numero-orgao, que aceita o nº
// ou o link do SIGA; issue #1114) e "Registrar novo envio externo" (o reprotocolo, na janela do envio externo). Onde o orgao
// junta medicao e reajuste (SINFRA, Pref. VG) o processo e' um so'; onde separa (MTPAR, SES), um por medicao. Diretoria: em
// leitura.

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

const ehLink = (t: string) => /^https?:\/\//i.test(t);

/** O processo da medicao no orgao como o servidor o guarda: o nº (o do envio pelo sistema ou, no externo, o do registro mais
 *  novo) e o processo do SIGA ligado pelo link. No envio externo a lista da obra so' diz que ha' um link gravado. */
type Gravado = { numero: string | null; link: string | null; codigo: string | null };
const linkGravadoEm = (x: Medicao) => (x as Medicao & { siga_registrado_em?: string | null }).siga_registrado_em ?? null;

export function processoDoEnvio(x: Medicao, protocolos: ProtocoloDet[] | null, processos?: ProcessoSiga[] | null): Gravado | null {
  const doSistema = (protocolos ?? []).filter(p => p.situacao === "enviado" && p.medicoes.some(y => y.id === x.id));
  const externos = x.protocolos.filter(r => !r.protocolo_id);
  const numero = doSistema.map(p => p.numero_orgao).find(Boolean) ?? externos.map(r => r.numero_processo).filter(Boolean).at(-1) ?? null;
  const linkDoExterno = doSistema.length === 0 && externos.length > 0 && !!linkGravadoEm(x);
  const siga = doSistema.map(p => p.siga).find(Boolean) ?? (linkDoExterno
    ? processos?.find(p => p.codigo && (p.medicao_ids_sem_protocolo?.includes(x.id) ?? (p.medicao_id === x.id && !p.protocolo_id))) : null);
  return numero || siga || linkDoExterno ? { numero, link: siga?.link ?? null, codigo: siga?.codigo ?? null } : null;
}

/** O processo que a medicao tem `agora` e' o que se mandou? Do link no envio externo o servidor so' diz quando ele foi gravado. */
function processoEntrou(texto: string, antes: Medicao, agora: Medicao, protocolos: ProtocoloDet[]): boolean {
  const g = processoDoEnvio(agora, protocolos);
  if (!ehLink(texto)) return g?.numero === texto;
  return g?.codigo ? texto.includes(g.codigo) : !!g && linkGravadoEm(agora) !== linkGravadoEm(antes);
}

export function EnvioFeito({ m, grupo, junta, contratoId, protocolos, processos, erroProtocolos = "", aoLerProtocolos, podeEditar, comSiga = false, atual, aoIrAtual, aoMudar }: {
  /** a medicao da pagina e o grupo (no par, a medicao e o reajuste) */
  m: Medicao; grupo: Medicao[];
  /** o orgao junta medicao e reajuste num processo so' (SINFRA, Pref. VG) */
  junta: boolean;
  contratoId: number;
  /** os protocolos da obra (useProtocolos(...).dados?.protocolos); null enquanto le */
  protocolos: ProtocoloDet[] | null; processos?: ProcessoSiga[] | null;
  /** por que a lista nao se leu, e a leitura de novo */
  erroProtocolos?: string; aoLerProtocolos?: () => Promise<unknown>;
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
  // o envio pelo sistema e o processo dele so' estao na lista: sem ela, nao da' para dizer que nao ha' nada
  const naLista = (x: Medicao) => x.protocolos.some(r => r.protocolo_id);
  const semLer = protocolos === null && !!erroProtocolos && grupo.some(naLista);
  const [lendoDeNovo, setLendoDeNovo] = useState(false);
  const lerDeNovo = () => { setLendoDeNovo(true); void aoLerProtocolos?.().finally(() => setLendoDeNovo(false)); };

  return (
    <>
      <FeitoEm data={dia(primeiro)} atual={atual} aoIrAtual={aoIrAtual} />
      <Bloco titulo="Envios">
        {semLer ? <Falha titulo="Não foi possível ler o envio e o processo no órgão." aoTentar={lerDeNovo} tentando={lendoDeNovo}>{erroProtocolos}</Falha>
          : linhas.length === 0 && <p className="k-texto"><Traco /></p>}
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
            const qual = !junta && grupo.length > 1 ? tituloMedicao(u[0]) : null;
            const gravado = u.map(x => processoDoEnvio(x, protocolos, processos)).find(Boolean);
            return gravado ? <Lista key={u.map(x => x.id).join("-")}><LinhaDoProcesso gravado={gravado} qual={qual} /></Lista>
              : semLer ? null : <p key={u.map(x => x.id).join("-")} className="k-texto">{qual && <>{qual}: </>}<Traco /></p>;
          })
        ) : unidades.map(u => {
          const qual = unidades.length > 1 ? tituloMedicao(u[0]) : null;
          return <ProcessoNoOrgao key={u.map(x => x.id).join("-")} contratoId={contratoId} ms={u} rotulo={qual ? `${rotulo} · ${qual}` : rotulo} qual={qual}
            gravado={u.map(x => processoDoEnvio(x, protocolos, processos)).find(Boolean) ?? null} comSiga={comSiga} aoMudar={aoMudar}
            lendo={protocolos === null && u.some(naLista)} semLer={semLer && u.some(naLista)} />;
        })}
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

/** O processo gravado, numa linha: o nº (com so' o link gravado, "Processo no SIGA" e o codigo dele, o mesmo que o Resumo
 *  mostra), quem salvou, o endereco no SIGA e o ato. `qual`: a medicao, quando cada uma tem o seu. */
function LinhaDoProcesso({ gravado, qual, salvo, acao }: {
  gravado: Gravado; qual: string | null; salvo?: { as?: string } | null; acao?: ReactNode;
}) {
  return (
    <LinhaLista icone="feito" titulo={gravado.numero ?? "Processo no SIGA"}
      apoio={[qual, gravado.numero ? null : gravado.codigo, salvo && (salvo.as ? `Salvo por você às ${salvo.as}` : "Salvo por você")].filter(Boolean).join(" · ") || undefined}
      acao={(gravado.link || acao) && <>
        {gravado.link && <a className="k-botao k-botao--contorno k-botao--pequeno" href={gravado.link} target="_blank" rel="noreferrer"><IconeKit nome="externo" />Abrir no SIGA</a>}
        {acao}
      </>} />
  );
}

/** O processo (o nº ou o link do SIGA) de uma unidade: no par que o orgao junta, gravado nas duas medicoes. Issue #1114:
 *  o que esta' gravado se le; o campo so' abre sem nada gravado, no "Trocar" ou na recusa. */
function ProcessoNoOrgao({ contratoId, ms, rotulo, qual, gravado, lendo, semLer, comSiga, aoMudar }: {
  contratoId: number; ms: Medicao[]; rotulo: string; qual: string | null; gravado: Gravado | null;
  /** a lista de envios da obra ainda nao chegou: o processo pode ja' estar gravado */
  lendo: boolean;
  /** ela nao se leu: o campo gravaria por cima do processo que ninguem viu */
  semLer: boolean;
  comSiga: boolean; aoMudar: (aviso?: string) => void;
}) {
  const id = useId();
  const mostrar = useMensagem();
  const [numero, setNumero] = useState("");
  const [trocando, setTrocando] = useState(false);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  // O botao nao fica apagado esperando o numero (issue #11): o clique diz o que falta, junto do campo.
  const [tentou, setTentou] = useState(false);
  // o que esta pessoa acabou de salvar vale ate' a leitura nova do servidor chegar; dali em diante vale o servidor, e o
  // "por você" fica enquanto o que ele le for o que ela salvou
  const [salvo, setSalvo] = useState<{ texto: string; as?: string; antes: string } | null>(null);
  const leitura = JSON.stringify(gravado);
  const meu = salvo && (salvo.antes === leitura || (gravado && (ehLink(salvo.texto)
    ? !gravado.codigo || salvo.texto.includes(gravado.codigo) : gravado.numero === salvo.texto))) ? salvo : null;
  const doLink = meu && gravado?.codigo && meu.texto.includes(gravado.codigo) ? gravado.codigo : null;
  const vale: Gravado | null = !meu ? gravado : ehLink(meu.texto) ? { numero: gravado?.numero ?? null, link: meu.texto, codigo: doLink }
    : { numero: meu.texto, link: gravado?.link ?? null, codigo: null };
  const aberto = trocando || !vale;
  const atual = vale?.numero ?? vale?.link ?? "";
  // a recusa deixa por gravar mesmo com o texto igual ao que a pagina releu (no par, a outra medicao ainda falta)
  const mudou = !vale || !!erro || numero.trim() !== atual;
  const erroNumero = tentou && !numero.trim() ? (comSiga ? "Informe o nº do processo ou o link do SIGA." : "Informe o nº do processo no órgão.") : undefined;

  const conferir = usePedidoConferido();
  // o foco acompanha: do Trocar para o campo, e do Salvar ou Cancelar, que saem da tela, para o Trocar
  const foco = useRef(false);
  useEffect(() => {
    if (!foco.current) return;
    foco.current = false;
    const alvo = document.getElementById(aberto ? id : `${id}-trocar`);
    alvo?.focus();
    if (alvo instanceof HTMLInputElement) alvo.select();
  }, [aberto, id]);
  const trocar = (abrir: boolean) => { foco.current = true; setNumero(abrir ? atual : ""); setErro(""); setTentou(false); setTrocando(abrir); };

  async function salvar() {
    if (ocupado) return;
    const texto = numero.trim();
    if (!mudou) { trocar(false); return; }
    setTentou(true);
    if (!texto) { document.getElementById(id)?.focus(); return; }
    setOcupado(true); setErro("");
    const gravadas: string[] = [];
    try {
      await conferir<unknown>(async () => {
        for (const x of ms) {
          await api(`/api/notas/${x.id}/numero-orgao`, { method: "POST", body: JSON.stringify({ numero: texto }) }).catch((e: unknown) => {
            throw e instanceof ApiErro && gravadas.length > 0
              ? new ApiErro(e.status, `${comPontoFinal(e.message)} O processo já ficou na ${gravadas.join(" e na ")}; salve novamente para a outra.`) : e;
          });
          gravadas.push(tituloMedicao(x));
        }
      }, async () => {
        const { protocolos } = await api<{ protocolos: ProtocoloDet[] }>(`/api/contratos/${contratoId}/protocolos`);
        for (const x of ms) if (!processoEntrou(texto, x, await api<Medicao>(`/api/medicoes/${x.id}`), protocolos)) return null;
        return true;
      }, {
        leva: texto, formulario: true, dizer: setErro,
        feito: (r, aberto) => {
          // `true`: quem disse foi a pergunta, que pode vir bem depois de salvar
          setSalvo({ texto, as: r === true ? undefined : fmtHora(new Date().toISOString()), antes: leitura });
          if (aberto) trocar(false);
          mostrar({ titulo: "Processo salvo." });
          aoMudar();
        },
        recado: () => ({ naoDeu: "O processo não foi salvo", se: "se o processo foi salvo", onde: ms.map(tituloMedicao).join(" e ") }),
      });
    } catch (e) {
      setErro(mensagemDeErro(e));
      if (gravadas.length > 0) aoMudar();          // a pagina le de novo e mostra o que ja' foi gravado
    } finally { setOcupado(false); }
  }

  if (semLer && !trocando) return null;            // quem ja' escrevia continua com o que escreveu
  if (!aberto) {
    return (
      <Lista>
        <LinhaDoProcesso gravado={vale} qual={qual} salvo={meu}
          acao={<Botao pequeno id={`${id}-trocar`} aria-label={`Trocar o processo${qual ? ` ${qual.startsWith("Reajuste") ? "do" : "da"} ${qual}` : ""}`}
            onClick={() => trocar(true)}>Trocar</Botao>} />
      </Lista>
    );
  }
  return (
    <form className="k-pilha k-pilha--3" noValidate onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
      <div className="k-pilha k-pilha--linha k-pilha--3 medicao-campo-com-botao">
        <Campo rotulo={rotulo} id={id} erro={erroNumero}>
          <input id={id} name="numero_orgao" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={300} value={numero} readOnly={ocupado}
            placeholder={lendo ? "Lendo…" : comSiga ? "nº do processo ou https://…" : "nº atribuído pelo órgão ao protocolo…"}
            aria-invalid={erroNumero ? true : undefined} aria-describedby={erroNumero ? `${id}-erro` : undefined}
            // quem ja' comecou a escrever fica com o campo, mesmo que a pagina leia de novo e traga um processo gravado (a
            // lista de envios que chega, ou, no par, a primeira das duas gravacoes)
            onChange={ev => { setNumero(ev.target.value); setTrocando(true); }} />
        </Campo>
        {mudou && <Botao type="submit" ocupado={ocupado} gerundio="Salvando…">Salvar</Botao>}
        {vale && !ocupado && <Botao tom="texto" onClick={() => trocar(false)}>Cancelar</Botao>}
      </div>
      {erro && <Recusa>{erro}</Recusa>}
    </form>
  );
}

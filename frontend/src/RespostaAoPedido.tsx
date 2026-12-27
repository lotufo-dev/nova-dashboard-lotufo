import { useEffect, useId, useRef, useState } from "react";
import { PODE_SAIR } from "./AndamentoEnvio";
import { api, ApiErro, mensagemDeErro } from "./api";
import { FichaDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import { useAgirLocal } from "./Boletim";
import { emailEnviado, envioNaoConfirmado, motivoDoEnvio, semResposta } from "./emailAoOrgao";
import EmailEnvio, { useRemetente, type Mensagem } from "./EmailEnvio";
import { fmtTamanho } from "./formato";
import AvisoEnvioRetido, { type EnvioReservadoLido } from "./AvisoEnvioRetido";
import { podeTerFicadoRetido } from "./LiberarEnvio";
import { Arquivo, Botao, BotaoLink, Campo, LadoRodape, Recusa, Soltar, Tirar } from "./medicaoKit";
import { useMensagem } from "./mensagemFlutuante";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Carregando, Janela } from "./pecasKit";
import { diaMes } from "./Passos";
import type { AtendimentoDoPedido, RespostaOrgao } from "./respostasOrgao";
import { fmtDataPura, hojeLocal } from "./tempo";

// Issue #1017: o pedido do orgao (resposta classificada "Pediu documento" ou "Pediu revisão") se atende sem trocar a
// classificacao. No cartao da resposta com pedido aberto: "Responder com documento" (so' o pedido de documento que
// chegou na conversa da nota; o da planilha sai pelo complemento) e "Respondi por fora". Fechado, o cartao diz como
// (pelo sistema, pelo Outlook ou por fora) e oferece "Reabrir", para o "vou verificar" que fechou sem atender. O envio da
// resposta que ficou retido aparece no proprio cartao, com o aviso que o conclui, encerra ou libera.

const COMO: Record<AtendimentoDoPedido["como"], string> = {
  sistema: "Atendido pelo sistema", outlook: "Atendido por e-mail enviado pelo Outlook", fora: "Respondido por fora",
};

const TITULO_RETIDO = "Resposta ao pedido do órgão";

/** A linha do pedido no cartao da resposta: os atos (quem edita) ou como ele foi atendido. */
export function PedidoDaResposta({ r, medicaoId, aoMudar }: { r: RespostaOrgao; medicaoId: number; aoMudar?: () => void }) {
  const [janela, setJanela] = useState<null | "fora" | "documento">(null);
  const { agir, erro, ocupado } = useAgirLocal();
  const url = `/api/medicoes/${medicaoId}/respostas-orgao/${r.id}`;
  const a = r.atendimento ?? null;
  const retido = aoMudar ? r.reserva : null;
  if (!r.pedido_aberto && !a && !retido) return null;
  return (
    <div className="k-pilha k-pilha--2">
      {retido && aoMudar && <AvisoEnvioRetido envio={retido} obra={r.assunto} titulo={TITULO_RETIDO} aoResolver={() => aoMudar()} />}
      {r.pedido_aberto ? (
        aoMudar && !retido?.ja_saiu && (
          <div className="k-mensagem__pe" role="group" aria-label="Atender o pedido">
            {r.responde_pelo_sistema && <Botao pequeno icone="correio" onClick={() => setJanela("documento")}>Responder com documento</Botao>}
            <Botao pequeno onClick={() => setJanela("fora")}>Respondi por fora</Botao>
          </div>
        )
      ) : a && (
        <div className="k-mensagem__pe">
          <span className="k-texto k-texto--pequeno">
            {COMO[a.como]} em {a.como === "fora" && a.dia ? fmtDataPura(a.dia) : diaMes(a.em)}{a.por ? ` · ${a.por}` : ""}
          </span>
          {aoMudar && <BotaoLink aria-disabled={ocupado || undefined}
            onClick={() => void agir(() => api(`${url}/reabrir`, { method: "POST" }), "Pedido reaberto.").then(ok => { if (ok) aoMudar(); })}>Reabrir</BotaoLink>}
        </div>
      )}
      {erro && <Recusa>{erro}</Recusa>}
      {janela === "fora" && aoMudar && <JanelaRespondiFora url={url} resposta={r} aoFechar={() => setJanela(null)}
        aoSalvo={() => { setJanela(null); aoMudar(); }} />}
      {janela === "documento" && aoMudar && <JanelaResponderComDocumento url={url} resposta={r}
        aoFechar={reler => { setJanela(null); if (reler) aoMudar(); }}
        aoEnviado={() => { setJanela(null); aoMudar(); }} />}
    </div>
  );
}

/** "Respondi por fora": o dia em que a pessoa respondeu (hoje, por padrao). Fecha o pedido com o dia e quem registrou. */
export function JanelaRespondiFora({ url, resposta, aoFechar, aoSalvo }: {
  url: string; resposta: RespostaOrgao; aoFechar: () => void; aoSalvo: () => void;
}) {
  const p = useId();
  const hoje = hojeLocal();
  const [dia, setDia] = useState(hoje);
  const [tentou, setTentou] = useState(false);
  const { agir, erro, ocupado } = useAgirLocal();
  const falta = !dia ? "Informe o dia em que respondeu." : undefined;
  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${p}-dia`)?.focus(); return; }
    const ok = await agir(() => api(`${url}/respondi-por-fora`, { method: "POST", body: JSON.stringify({ dia }) }),
      "Pedido registrado como respondido por fora.");
    if (ok) aoSalvo();
  }
  return (
    <Janela titulo="Respondi por fora" largura="estreita" formulario aoFechar={aoFechar} texto={resposta.assunto || resposta.remetente}
      pe={<>
        <Botao onClick={aoFechar}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={`${p}-form`} ocupado={ocupado}>Registrar</Botao>
      </>}>
      <form id={`${p}-form`} className="k-pilha k-pilha--4" noValidate aria-label="Respondi por fora"
        onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
        <Campo rotulo="Dia da resposta" id={`${p}-dia`} obrigatorio erro={tentou ? falta : undefined}>
          <input id={`${p}-dia`} name="dia" type="date" className="k-campo__entrada" max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
        </Campo>
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

type DocumentoDaObra = { chave: string; grupo: string; nome: string; detalhe: string | null; tamanho: number };
type Situacao = {
  recusa: string | null; arquivos: { id: number; nome: string; tamanho: number }[]; documentos_da_obra: DocumentoDaObra[];
  reserva: EnvioReservadoLido | null;
};
type Previa = {
  para: string[]; copia: string[]; assunto: string; corpo: string; total: number; limite: number;
  anexos: { nome: string; tamanho: number; sha256: string; origem: string }[];
  pendencias: { codigo: string; mensagem: string }[]; resposta: { assunto: string; enviado_em: string } | null;
};

/** "Responder com documento": o documento pedido (anexado aqui ou escolhido entre os da obra), o e-mail montado na
 *  mesma conversa da nota (GET .../resposta, POST .../resposta/previa) e o envio (POST .../resposta), que fecha o
 *  pedido. Os anexos mudaram depois da previa: ela abre de novo. O envio retido se resolve daqui ou do cartao, que se le de
 *  novo quando a janela fecha depois de um envio que falhou. Enquanto o e-mail sai, a janela nao fecha; a conexao que cai no
 *  meio nao diz que ele nao saiu: o pedido e' relido (`saiu`). */
export function JanelaResponderComDocumento({ url, resposta, aoFechar, aoEnviado }: {
  url: string; resposta: RespostaOrgao; aoFechar: (reler: boolean) => void;
  /** a resposta saiu (agora, ou o envio retido foi concluido ou encerrado): o pedido esta' atendido */
  aoEnviado: () => void;
}) {
  const mostrar = useMensagem();
  const remetente = useRemetente();
  const [s, setS] = useState<Situacao | null>(null);
  const [escolhidos, setEscolhidos] = useState<string[]>([]);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [fazendo, setFazendo] = useState<"" | "tirar" | "montar" | "enviar">("");
  const envio = useEnvioDeArquivo();
  const enviando = fazendo === "enviar", ocupado = !!fazendo || envio.enviando;
  const [recusa, setRecusa] = useState("");
  const miolo = useRef<HTMLDivElement>(null);
  useNaVista(recusa, () => recusaEm(miolo.current));
  const tentou = useRef(false);     // um envio que falhou pode ter deixado a reserva, que o cartao ainda nao mostra
  const enviarDoEmail = useRef<(() => void) | null>(null);
  const naTela = useRef(true);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);

  const reler = () => api<Situacao>(`${url}/resposta`).then(setS);
  const ler = () => reler().catch(e => setRecusa(mensagemDeErro(e)));
  useEffect(() => { void ler(); }, [url]);      // eslint-disable-line react-hooks/exhaustive-deps

  async function anexar(arquivos: File[]) {
    setRecusa("");
    for (const [i, a] of arquivos.entries()) {
      const fd = new FormData();
      fd.append("arquivo", a);
      try {
        setS(await envio.enviar<Situacao>(`${url}/resposta/arquivos`, fd));
        setPrevia(null);
      } catch (e) {
        envio.esquecer();       // a recusa daqui diz o arquivo, o motivo e os que ficaram por enviar
        const restantes = arquivos.slice(i + 1).map(f => f.name);
        const faltam = restantes.length ? ` Arquivos ainda não processados: ${restantes.join(", ")}.` : "";
        if (!(e instanceof ApiErro) || !e.status || e.status >= 500) {
          setPrevia(null);
          try {
            setS(await api<Situacao>(`${url}/resposta`));
            setRecusa(`A confirmação de “${a.name}” falhou. Confira a lista atualizada de anexos.${faltam}`);
          } catch {
            setS(null);
            setRecusa(`Não foi possível confirmar “${a.name}” nem atualizar os anexos. Reabra a resposta para conferir.${faltam}`);
          }
          return;
        }
        setRecusa(`Não foi possível confirmar o anexo “${a.name}”. ${mensagemDeErro(e)}${faltam}`);
        return;
      }
    }
  }
  async function tirar(id: number) {
    setFazendo("tirar"); setRecusa("");
    try {
      setS(await api<Situacao>(`${url}/resposta/arquivos/${id}/tirar`, { method: "POST" }));
      setPrevia(null);
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setFazendo(""); }
  }
  const marcar = (chave: string, sim: boolean) => {
    setEscolhidos(x => (sim ? [...x, chave] : x.filter(k => k !== chave))); setPrevia(null);
  };

  async function montar() {
    setFazendo("montar"); setRecusa("");
    try {
      setPrevia(await api<Previa>(`${url}/resposta/previa`, { method: "POST", body: JSON.stringify({ documentos: escolhidos }) }));
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setFazendo(""); }
  }

  /** Depois de a conexao cair, a lista das respostas diz se este pedido fechou pelo sistema: o e-mail saiu. */
  const saiu = () => api<RespostaOrgao[]>(url.replace(/\/\d+$/, ""))
    .then(l => l.find(x => x.id === resposta.id)?.atendimento?.como === "sistema", () => false);

  async function enviar(msg: Mensagem) {
    if (!previa) return;
    setFazendo("enviar"); setRecusa("");
    const terminar = (onde = "") => { mostrar(emailEnviado("Resposta enviada ao órgão.", msg.para, onde)); aoEnviado(); };
    try {
      const r = await api<{ na_conversa?: boolean }>(`${url}/resposta`, { method: "POST", body: JSON.stringify({
        documentos: escolhidos, para: msg.para, copia: msg.copia, cco: msg.cco, assunto: msg.assunto, corpo: msg.corpo,
        anexos_previa: previa.anexos.map(a => ({ nome: a.nome, tamanho: a.tamanho, sha256: a.sha256 })),
      }) });
      terminar(r?.na_conversa === false ? "Saiu como e-mail novo: a conversa da nota não estava na sua caixa." : "Na mesma conversa da nota.");
      return;
    } catch (e) {
      if (semResposta(e) && await saiu()) { terminar(); return; }
      tentou.current = true;
      if (naTela.current) setRecusa(motivoDoEnvio(e)); else mostrar(envioNaoConfirmado(e));
      // o envio retido (o outro clique, ou o incerto): a situacao relida traz a reserva, que se resolve daqui
      if (podeTerFicadoRetido(e) || semResposta(e)) void reler().catch(() => {});
      if (e instanceof ApiErro && e.status === 422 && e.corpo?.codigo === "ANEXOS_MUDARAM") {
        try { setPrevia(await api<Previa>(`${url}/resposta/previa`, { method: "POST", body: JSON.stringify({ documentos: escolhidos }) })); }
        catch { setPrevia(null); }
      }
    } finally { setFazendo(""); }
  }

  const reserva = s?.reserva ?? null;
  const fechar = () => aoFechar(tentou.current);
  const total = previa?.total ?? 0;
  const acima = !!previa && previa.total > previa.limite;
  return (
    <Janela titulo="Responder com documento" largura="tela-cheia" formulario presa={enviando} aoFechar={fechar}
      texto={`Em resposta a ${resposta.remetente_nome || resposta.remetente} · ${diaMes(resposta.recebida_em)} · enviado pela sua conta${remetente ? ` (${remetente})` : ""}`}
      pe={<>
        {enviando && <LadoRodape><p className="k-texto k-texto--pequeno">{PODE_SAIR}</p></LadoRodape>}
        <Botao disabled={ocupado} onClick={fechar}>Descartar</Botao>
        {previa
          ? <Botao tom="cheio" icone="correio" ocupado={enviando} onClick={() => enviarDoEmail.current?.()}>{enviando ? "Enviando…" : "Enviar resposta"}</Botao>
          : <Botao tom="cheio" ocupado={fazendo === "montar"} gerundio="Montando…" disabled={!s || !!s.recusa || (ocupado && fazendo !== "montar")}
              onClick={() => void montar()}>Montar o e-mail</Botao>}
      </>}>
      <div className="k-grade k-grade--principal">
        <div className="k-grade__principal k-pilha" ref={miolo}>
          {!s && !recusa && <Carregando rotulo="Carregando…" linhas={3} />}
          {s?.recusa && <Aviso tom="alerta">{s.recusa}</Aviso>}
          {reserva && (
            // concluido ou encerrado, a janela nao tem mais o que enviar; so' liberado, ela fica com o e-mail escrito
            <AvisoEnvioRetido envio={reserva} obra={resposta.assunto} titulo={TITULO_RETIDO}
              aoResolver={concluido => { if (concluido) aoEnviado(); else { setRecusa(""); void ler(); } }} />
          )}
          {previa ? (
            <>
              {previa.resposta && <p className="k-texto k-texto--apoio">Em resposta a {previa.resposta.assunto}</p>}
              <EmailEnvio key={previa.anexos.map(a => a.sha256).join(".")} ocupado={ocupado}
                inicial={{ para: previa.para, copia: previa.copia, cco: [], assunto: previa.assunto, corpo: previa.corpo }}
                aoEnviar={msg => void enviar(msg)}
                pe={(enviarJa, descartar) => { enviarDoEmail.current = enviarJa; return <div className="k-botao-lista">{descartar}<BotaoLink onClick={() => setPrevia(null)}>Trocar os documentos</BotaoLink></div>; }} />
            </>
          ) : s && !s.recusa && (
            <>
              <div className="k-pilha k-pilha--2">
                <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Documento pedido</h3>
                {s.arquivos.map(a => (
                  <Arquivo key={a.id} nome={a.nome} detalhe={fmtTamanho(a.tamanho)}
                    acoes={<Tirar rotulo={`Tirar ${a.nome}`} desligado={ocupado} aoTirar={() => void tirar(a.id)} />} />
                ))}
                <FichaDoEnvio envio={envio} aoTentar={f => void anexar([f])} />
                <Soltar texto="Arraste o documento" sub="PDF ou .xlsx" aceitar=".pdf,.xlsx" varios desligado={ocupado} aoEscolher={a => void anexar(a)} />
              </div>
              {s.documentos_da_obra.length > 0 && (
                <fieldset className="k-form__conjunto">
                  <legend className="k-form__legenda">Ou escolha entre os documentos da obra</legend>
                  <div className="k-form__opcoes k-form__opcoes--coluna">
                    {s.documentos_da_obra.map(d => (
                      <label key={d.chave} className="k-marcar">
                        <input className="k-marcar__caixa" type="checkbox" checked={escolhidos.includes(d.chave)}
                          onChange={ev => marcar(d.chave, ev.target.checked)} />
                        <span className="k-marcar__texto">{d.nome}{d.detalhe ? ` · ${d.detalhe}` : ""} · {fmtTamanho(d.tamanho)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </>
          )}
          {recusa && <Recusa>{recusa}</Recusa>}
        </div>
        <div className="k-grade__lado k-pilha">
          {previa && (
            <div className="k-pilha k-pilha--2">
              <h3 className="k-titulo-bloco k-titulo-bloco--pequeno">Anexos</h3>
              <ul className="k-mensagem__anexos" aria-label="Anexos">
                {previa.anexos.map(a => <li key={a.sha256 + a.nome}><Arquivo nome={a.nome} detalhe={fmtTamanho(a.tamanho)} /></li>)}
              </ul>
              <p className="k-texto k-texto--pequeno">{fmtTamanho(total)} de {fmtTamanho(previa.limite)}</p>
              {acima && <Aviso tom="ruim">{`Anexos passam do limite: ${fmtTamanho(total)} de ${fmtTamanho(previa.limite)} permitidos.`}</Aviso>}
            </div>
          )}
        </div>
      </div>
    </Janela>
  );
}

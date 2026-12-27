import { useEffect, useId, useRef, useState } from "react";
import { PODE_SAIR } from "./AndamentoEnvio";
import { api, ApiErro, mensagemDeErro } from "./api";
import { FilaDoEnvio, useFilaDeEnvio } from "./arquivosKit";
import { useAgirLocal } from "./Boletim";
import type { AoMudar } from "./MedicaoAtos";
import { emailEnviado, envioNaoConfirmado, mandarEmail, motivoDoEnvio, useDuvidaDoEmail, type DuvidaDoEmail, type SituacaoDoEmail } from "./emailAoOrgao";
import EmailEnvio, { descartarEmail, useRemetente, type Mensagem } from "./EmailEnvio";
import { fmtTamanho } from "./formato";
import AvisoEnvioRetido, { type EnvioReservadoLido } from "./AvisoEnvioRetido";
import { podeTerFicadoRetido } from "./LiberarEnvio";
import { Arquivo, Botao, BotaoLink, Campo, LadoRodape, Recusa, Soltar, Tirar } from "./medicaoKit";
import { useMensagem } from "./mensagemFlutuante";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Carregando, Falha, Janela } from "./pecasKit";
import { usePedidoConferido, type Entrou } from "./pedidoConferido";
import { diaMes } from "./Passos";
import { esquecerRascunho } from "./rascunho";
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

/** Para `entrou`: a resposta que o servidor tem agora (`url`: a rota dela), se nela o ato ja' esta' feito. */
const seJa = (url: string, feito: (x: RespostaOrgao) => boolean): Entrou<unknown> => async () =>
  (await api<RespostaOrgao[]>(url.replace(/\/\d+$/, ""))).find(x => url.endsWith(`/${x.id}`) && feito(x));

/** A linha do pedido no cartao da resposta: os atos (quem edita) ou como ele foi atendido. */
export function PedidoDaResposta({ r, medicaoId, aoMudar }: { r: RespostaOrgao; medicaoId: number; aoMudar?: AoMudar }) {
  const [janela, setJanela] = useState<null | "fora" | "documento">(null);
  const conferir = usePedidoConferido(), duvida = useDuvidaDoEmail(), { agir, erro, ocupado } = useAgirLocal();
  const url = `/api/medicoes/${medicaoId}/respostas-orgao/${r.id}`;
  const a = r.atendimento ?? null;
  const retido = aoMudar ? r.reserva : null;
  if (!r.pedido_aberto && !a && !retido) return null;
  return (
    <div className="k-pilha k-pilha--2">
      {retido && aoMudar && <AvisoEnvioRetido envio={retido} obra={r.assunto} titulo={TITULO_RETIDO} aoResolver={concluido => { if (concluido) esquecerRascunho(`resposta:${url}`); duvida.resolvida(); aoMudar(); }} />}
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
            onClick={() => void agir(fim => conferir<unknown>(() => api(`${url}/reabrir`, { method: "POST" }), seJa(url, x => !!x.pedido_aberto),
              { recado: () => ({ naoDeu: "Não foi possível reabrir o pedido", se: "se o pedido foi reaberto", onde: r.assunto || r.remetente }), ...fim }),
            "Pedido reaberto.", { depois: () => aoMudar() })}>Reabrir</BotaoLink>}
        </div>
      )}
      {erro && <Recusa>{erro}</Recusa>}
      {janela === "fora" && aoMudar && <JanelaRespondiFora url={url} resposta={r} aoFechar={() => setJanela(null)}
        aoSalvo={aberta => { esquecerRascunho(`resposta:${url}`); duvida.resolvida(); if (aberta) setJanela(null); aoMudar(); }} />}
      {janela === "documento" && aoMudar && <JanelaResponderComDocumento url={url} resposta={r} duvida={duvida}
        aoFechar={reler => { setJanela(null); if (reler) aoMudar({ gravou: false }); }} aoReler={() => { aoMudar({ gravou: false }); }}
        aoEnviado={aberta => { if (aberta) setJanela(null); aoMudar(); }} />}
    </div>
  );
}

/** "Respondi por fora": o dia em que a pessoa respondeu (hoje, por padrao). Fecha o pedido com o dia e quem registrou. */
export function JanelaRespondiFora({ url, resposta, aoFechar, aoSalvo }: {
  url: string; resposta: RespostaOrgao; aoFechar: () => void; aoSalvo: (aberta: boolean) => void;
}) {
  const p = useId();
  const hoje = hojeLocal();
  const [dia, setDia] = useState(hoje);
  const [tentou, setTentou] = useState(false);
  const conferir = usePedidoConferido(), { agir, erro, ocupado } = useAgirLocal();
  const falta = !dia ? "Informe o dia em que respondeu." : undefined;
  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${p}-dia`)?.focus(); return; }
    const leva = JSON.stringify({ dia });
    await agir(fim => conferir<unknown>(() => api(`${url}/respondi-por-fora`, { method: "POST", body: leva }),
      seJa(url, x => x.atendimento?.como === "fora" && x.atendimento.dia === dia),
      { leva, formulario: true, recado: () => ({ naoDeu: "A resposta por fora não foi registrada", se: "se a resposta por fora foi registrada", onde: resposta.assunto || resposta.remetente }), ...fim }),
    "Pedido registrado como respondido por fora.", { depois: aoSalvo });
  }
  return (
    <Janela titulo="Respondi por fora" largura="estreita" formulario presa={ocupado} aoFechar={aoFechar} texto={resposta.assunto || resposta.remetente}
      pe={<>
        <Botao onClick={aoFechar} disabled={ocupado}>Cancelar</Botao>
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
 *  novo quando a janela fecha depois de um envio que falhou, ou quando ele falha com ela ja' fechada. Fechada com o e-mail
 *  saindo, o fim vai na mensagem; a conexao que cai no meio nao diz que ele nao saiu: quem diz e' o servidor (`situacao`). */
export function JanelaResponderComDocumento({ url, resposta, duvida, aoFechar, aoReler, aoEnviado }: {
  url: string; resposta: RespostaOrgao; duvida: DuvidaDoEmail; aoFechar: (reler: boolean) => void; aoReler: () => void;
  /** a resposta saiu (agora, ou o envio retido foi concluido ou encerrado): o pedido esta' atendido */
  aoEnviado: (aberta: boolean) => void;
}) {
  const mostrar = useMensagem();
  const remetente = useRemetente();
  const rascunho = `resposta:${url}`;     // trocar os documentos ou fechar a janela guarda o e-mail
  const [s, setS] = useState<Situacao | null>(null);
  // a leitura que abre a janela falhou: sem ela nao ha' o que montar
  const [naoAbriu, setNaoAbriu] = useState("");
  const [lendo, setLendo] = useState(false);
  const [escolhidos, setEscolhidos] = useState<string[]>([]);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [fazendo, setFazendo] = useState<"" | "tirar" | "montar" | "enviar">("");
  const [recusa, setRecusa] = useState("");
  const miolo = useRef<HTMLDivElement>(null);
  useNaVista(recusa, () => recusaEm(miolo.current));
  const tentou = useRef(false);     // um envio que falhou pode ter deixado a reserva, que o cartao ainda nao mostra
  const naTela = useRef(false);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  const enviarDoEmail = useRef<(() => void) | null>(null);
  const conferir = usePedidoConferido();
  // montado o e-mail, o foco vai para ele, que e' o que se le agora, e nao para o Enviar, que nasce no lugar do botao clicado
  const acabouDeMontar = useRef(false);
  useEffect(() => {
    if (!previa || fazendo || !acabouDeMontar.current) return;
    acabouDeMontar.current = false;
    miolo.current?.querySelector<HTMLElement>("[data-email]")?.focus();
  }, [previa, fazendo]);

  const situacaoAgora = () => api<Situacao>(`${url}/resposta`), reler = () => situacaoAgora().then(setS);
  const ler = () => reler().catch(e => setRecusa(mensagemDeErro(e)));
  async function abrir() {
    setLendo(true);
    try { await reler(); setNaoAbriu(""); } catch (e) { setNaoAbriu(mensagemDeErro(e)); } finally { setLendo(false); }
  }
  useEffect(() => { void abrir(); }, [url]);      // eslint-disable-line react-hooks/exhaustive-deps

  const fila = useFilaDeEnvio({
    enviar: async (envio, arquivo) => {
      const fd = new FormData();
      fd.append("arquivo", arquivo);
      // o servidor reconhece o arquivo que ja' tem: repetir devolve a mesma lista
      setS(await envio.enviar<Situacao>(`${url}/resposta/arquivos`, fd, undefined, { reenvia: r => r }));
      setPrevia(null);
    },
    aoAcabar: () => reler().catch(() => {}),
  });
  const enviando = fazendo === "enviar", ocupado = !!fazendo || fila.andando;
  async function tirar(a: Situacao["arquivos"][number]) {
    setFazendo("tirar"); setRecusa("");
    try {
      await conferir<Situacao>(() => api(`${url}/resposta/arquivos/${a.id}/tirar`, { method: "POST" }), async () => {
        const x = await situacaoAgora();
        return x.arquivos.some(y => y.id === a.id) ? null : x;
      }, { ato: `tirar ${a.id}`, dizer: setRecusa, feito: x => { setS(x); setPrevia(null); },
        recado: () => ({ naoDeu: "Não foi possível tirar o documento", se: "se o documento foi tirado", onde: a.nome }) });
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setFazendo(""); }
  }
  const marcar = (chave: string, sim: boolean) => {
    setEscolhidos(x => (sim ? [...x, chave] : x.filter(k => k !== chave))); setPrevia(null);
  };

  async function montar() {
    setFazendo("montar"); setRecusa("");
    try {
      setPrevia(await api<Previa>(`${url}/resposta/previa`, { method: "POST", body: JSON.stringify({ documentos: escolhidos }) }));
      acabouDeMontar.current = true;
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setFazendo(""); }
  }

  /** O e-mail desta resposta, no servidor: o pedido fechado pelo sistema, ou o envio ainda reservado. */
  const situacao = async (): Promise<SituacaoDoEmail> => {
    if (await seJa(url, x => x.atendimento?.como === "sistema")()) return "saiu";
    const { reserva: r } = await situacaoAgora();
    return r?.ja_saiu ? "retido" : r ? "saindo" : "nao";
  };

  /** O envio retido (o outro clique, ou o incerto): a situacao relida traz a reserva, que se resolve daqui ou, fechada a janela, do cartao. */
  const mostrarRetido = () => { if (naTela.current) void reler().catch(() => {}); else aoReler(); };
  async function enviar(msg: Mensagem) {
    if (!previa) return;
    setFazendo("enviar"); setRecusa("");
    const leva = JSON.stringify({ documentos: escolhidos, para: msg.para, copia: msg.copia, cco: msg.cco, assunto: msg.assunto, corpo: msg.corpo,
      anexos_previa: previa.anexos.map(a => ({ nome: a.nome, tamanho: a.tamanho, sha256: a.sha256 })) });
    try {
      await conferir<{ na_conversa?: boolean }>(() => mandarEmail(() => api(`${url}/resposta`, { method: "POST", body: leva }), situacao), duvida.saiu(situacao, mostrarRetido), {
        ato: "enviar", leva, desistiu: duvida.sinal(), dizer: setRecusa,
        feito: (r, aberta) => {
          esquecerRascunho(rascunho);
          mostrar(emailEnviado("Resposta enviada ao órgão.", msg.para, r, r.na_conversa === undefined ? ""
            : r.na_conversa ? "Na mesma conversa da nota." : "Saiu como e-mail novo: a conversa da nota não estava na sua caixa."));
          aoEnviado(aberta);
        },
        recado: () => e => envioNaoConfirmado(e, "a resposta ao pedido", resposta.assunto || resposta.remetente),
      });
    } catch (e) {
      tentou.current = true;
      setRecusa(motivoDoEnvio(e));
      if (podeTerFicadoRetido(e)) mostrarRetido();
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
    <Janela titulo="Responder com documento" largura="tela-cheia" formulario aoFechar={fechar}
      texto={`Em resposta a ${resposta.remetente_nome || resposta.remetente} · ${diaMes(resposta.recebida_em)} · enviado pela sua conta${remetente ? ` (${remetente})` : ""}`}
      pe={<>
        {enviando && <LadoRodape><p className="k-texto k-texto--pequeno">{PODE_SAIR}</p></LadoRodape>}
        <Botao disabled={ocupado} onClick={() => { if (descartarEmail(rascunho)) fechar(); }}>Descartar</Botao>
        {previa
          ? <Botao key="enviar" tom="cheio" icone="correio" manda={previa} ocupado={enviando} onClick={() => enviarDoEmail.current?.()}>{enviando ? "Enviando…" : "Enviar resposta"}</Botao>
          : <Botao tom="cheio" ocupado={fazendo === "montar"} gerundio="Montando…" disabled={!s || !!s.recusa || (ocupado && fazendo !== "montar")}
              onClick={() => void montar()}>Montar o e-mail</Botao>}
      </>}>
      <div className="k-grade k-grade--principal">
        <div className="k-grade__principal k-pilha" ref={miolo}>
          {!s && (naoAbriu ? <Falha titulo="Não foi possível abrir a resposta ao pedido." aoTentar={() => void abrir()} tentando={lendo}>{naoAbriu}</Falha>
            : <Carregando rotulo="Carregando…" linhas={3} />)}
          {s?.recusa && <Aviso tom="alerta">{s.recusa}</Aviso>}
          {reserva && (
            // concluido ou encerrado, a janela nao tem mais o que enviar; so' liberado, ela fica com o e-mail escrito
            <AvisoEnvioRetido envio={reserva} obra={resposta.assunto} titulo={TITULO_RETIDO}
              aoResolver={concluido => { duvida.resolvida(); if (concluido) { esquecerRascunho(rascunho); aoEnviado(true); } else { setRecusa(""); void ler(); } }} />
          )}
          {previa ? (
            <>
              {previa.resposta && <p className="k-texto k-texto--apoio">Em resposta a {previa.resposta.assunto}</p>}
              <EmailEnvio chave={rascunho} ocupado={ocupado}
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
                    acoes={<Tirar rotulo={`Tirar ${a.nome}`} desligado={ocupado} aoTirar={() => void tirar(a)} />} />
                ))}
                <FilaDoEnvio fila={fila} />
                <Soltar texto="Arraste o documento" sub="PDF ou .xlsx" aceitar=".pdf,.xlsx" varios desligado={!!fazendo} aoEscolher={a => { setRecusa(""); fila.juntar(a, undefined); }} />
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

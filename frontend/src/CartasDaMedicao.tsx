import { useEffect, useId, useRef, useState } from "react";
import { api, ApiErro, baixarArquivoJson, mensagemDeErro } from "./api";
import { Baixar, FalhaAoBaixar, FichaDoEnvio, SEM_RESPOSTA_DO_ENVIO, useBaixar, useEnvioDeArquivo } from "./arquivosKit";
import { fmtTamanho } from "./formato";
import { Arquivo, Bloco, Botao, Campo, Grade, LinhaLista, Lista, Recusa, Tirar } from "./medicaoKit";
import { useMensagem } from "./mensagemFlutuante";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Janela, Selo } from "./pecasKit";
import { anoImpossivel, DATA_MINIMA, fmtData, fmtDataPura, hojeLocal } from "./tempo";

// Issue #953, parte B: o bloco "Cartas" do passo "Planilha e carta". O sistema escreve a carta com o texto do contrato
// (cadastro `carta_medicao`); a pessoa confere o texto e o numero, monta o PDF (carta, PDF da planilha e o que vai no
// oficio, com as ancoras do DocuSign), baixa, assina e anexa o assinado. Na obra sem texto cadastrado, anexa a carta
// pronta. O servidor diz tudo (GET /api/medicoes/{id}/cartas); a tela so' mostra e chama.
// Parte C: o servidor confere o assinado sozinho, em segundo plano, ao anexar. Enquanto roda, a tela le de novo a cada
// `RELER_MS` (e segue tentando se a releitura falhar); terminou, mostra o resultado sem botao; nao terminou, "Tentar novamente" (Q6 da rodada de 06/12/2026).

export type Conferencia = { situacao: "conferindo" } | { situacao: "nao_terminou"; motivo: string }
  | { situacao: "terminou"; ok: boolean; avisos: { codigo: string; mensagem: string }[] };
export type CartaMontada = { id: number; origem: "montada" | "pronta"; numero_oficio: string | null; na_carta: string | null;
  data: string | null; paginas: number | null; montada_em: string | null; assinada: boolean; assinada_em: string | null;
  desatualizada: boolean; conferencia?: Conferencia | null; sem_campo?: string | null; ac_mudou?: string | null;
  /** os simbolos do texto que a letra do PDF nao desenha */
  letra?: string | null };
export type CartaDoPasso = { papel: string; rotulo: string; data: string; destinatario: string[]; ac: string[]; ac_sugerido?: string[]; ac_aviso?: string | null; referencia: string;
  assunto: string; vocativo: string; corpo: string; numero_oficio: string | null; na_carta: string | null;
  montada: CartaMontada | null; faltam: { rotulo: string; exigido: boolean }[] };
type ArquivoDaPlanilha = { tipo: string; rotulo: string; ext: string;
  atual: { id: number; nome: string; tamanho: number; usuario: string | null; criado_em: string; desatualizado: boolean } | null };
export type EstadoCartas = { medicao_id: number; cadastrado: boolean; aviso: string | null; com_reajuste: boolean;
  cartas: CartaDoPasso[]; arquivos: ArquivoDaPlanilha[]; pronta: CartaMontada | null; carta_da_versao: boolean; com_envio: boolean };
type Numero = { numero_oficio: string; na_carta: string; usos: string[] };

/** A medicao segue o caminho das cartas deste bloco (sem a carta assinada na versao). */
export const usaCartas = (e: EstadoCartas | null): e is EstadoCartas =>
  !!e && Array.isArray(e.cartas) && e.com_envio && !e.carta_da_versao;

const RELER_MS = 3000;
// Releituras seguidas que falham antes de desistir (~6 min, o prazo da conferencia no servidor); 401 e 403 param na hora.
const FALHAS_MAX = 120;

/** Alguma carta com a conferencia do assinado rodando no servidor. */
const conferindo = (e: EstadoCartas | null) =>
  !!e && [e.pronta, ...e.cartas.map(c => c.montada)].some(c => c?.conferencia?.situacao === "conferindo");

/** O estado das cartas, lido de novo a cada `versao` (a pagina sobe o numero depois de cada gravacao) e, enquanto uma
 * conferencia roda, a cada `RELER_MS`. */
export function useCartas(medicaoId: number, versao: unknown): [EstadoCartas | null, (e: EstadoCartas) => void, () => void] {
  const [e, setE] = useState<EstadoCartas | null>(null);
  const [n, setN] = useState(0);
  const atual = useRef<EstadoCartas | null>(null);
  const falhas = useRef(0);
  useEffect(() => { atual.current = e; }, [e]);
  useEffect(() => {
    let vivo = true;
    let espera: ReturnType<typeof setTimeout> | undefined;
    // a proxima releitura sai depois da resposta: servidor lento nao acumula pedidos
    const seguir = (x: EstadoCartas | null) => { if (conferindo(x)) espera = setTimeout(() => setN(k => k + 1), RELER_MS); };
    api<EstadoCartas>(`/api/medicoes/${medicaoId}/cartas`)
      .then(x => {
        if (!vivo) return;
        falhas.current = 0;
        const novo = x && Array.isArray(x.cartas) ? x : null;
        setE(novo); seguir(novo);
      })
      .catch(erro => {
        if (!vivo) return;
        // a releitura que falha (servidor reiniciando) guarda o que a tela mostrava e segue tentando, ate' o teto;
        // sessao vencida ou sem permissao nao se resolve tentando de novo
        const antes = atual.current?.medicao_id === medicaoId ? atual.current : null;
        setE(antes);
        falhas.current += 1;
        const negado = erro instanceof ApiErro && (erro.status === 401 || erro.status === 403);
        if (!negado && falhas.current < FALHAS_MAX) seguir(antes);
      });
    return () => { vivo = false; if (espera) clearTimeout(espera); };
  }, [medicaoId, versao, n]);
  return [e, setE, () => setN(x => x + 1)];
}

function situacao(c: CartaMontada | null) {
  if (!c) return <Selo>Não montada</Selo>;
  if (c.desatualizada) return <Selo tom="ruim">Desatualizada</Selo>;
  if (!c.assinada) return <Selo tom="alerta">Sem assinatura</Selo>;
  return seloDaConferencia(c.conferencia);
}

export function seloDaConferencia(f: Conferencia | null | undefined, pequeno = false) {
  if (!f || f.situacao === "nao_terminou") return <Selo tom="alerta" pequeno={pequeno}>Não conferida</Selo>;
  if (f.situacao === "conferindo") return <Selo tom="info" pequeno={pequeno}>Conferindo</Selo>;
  return f.ok ? <Selo tom="bom" pequeno={pequeno}>Conferida</Selo>
    : <Selo tom="ruim" pequeno={pequeno}>Divergente</Selo>;
}

/** O que a conferencia apontou, uma linha por aviso (a que nao terminou ja' diz isso no selo, com o botao). */
function avisosDaConferencia(rotulo: string, c: CartaMontada | null) {
  const f = c?.assinada && !c.desatualizada ? c.conferencia : null;
  if (f?.situacao !== "terminou") return [];
  return f.avisos.map(a => <Aviso key={`${rotulo}-${a.codigo}`} tom="ruim" linha>{`${rotulo}: ${a.mensagem}`}</Aviso>);
}

const naoTerminou = (c: CartaMontada | null) =>
  !!c?.assinada && (!c.conferencia || c.conferencia.situacao === "nao_terminou");

const baixar = (href: string, nome: string, rotulo: string) => <Baixar href={href} nome={nome} aria-label={rotulo}>Baixar</Baixar>;

/** O estado novo que a gravacao devolve; sem ele, a pagina rele. */
const estadoNovo = (r: unknown) => (r && typeof r === "object" && Array.isArray((r as EstadoCartas).cartas) ? r as EstadoCartas : undefined);

/** Para onde vai o arquivo escolhido, e o que se diz quando ele entra. */
type Alvo = { url: string; campos: Record<string, string>; feito: string };

export function CartasDaMedicao({ e, editavel, aoMudar }: { e: EstadoCartas; editavel: boolean; aoMudar: (x?: EstadoCartas) => void }) {
  const mostrar = useMensagem();
  const entrada = useRef<HTMLInputElement>(null);
  const alvo = useRef<Alvo | null>(null);
  const alvoDaFicha = useRef<Alvo | null>(null);       // o do arquivo da ficha: "Tentar novamente" o manda para a mesma carta
  const envio = useEnvioDeArquivo();
  const [aceita, setAceita] = useState("application/pdf,.pdf");
  const [ocupado, setOcupado] = useState(false);
  const [recusa, setRecusa] = useState("");
  const [aberta, setAberta] = useState<CartaDoPasso | null>(null);
  const mid = e.medicao_id;

  async function agir(fn: () => Promise<unknown>, feito: string) {
    setOcupado(true); setRecusa("");
    try {
      const r = await fn();
      mostrar({ titulo: feito });
      aoMudar(estadoNovo(r));
    } catch (x) { setRecusa(mensagemDeErro(x)); } finally { setOcupado(false); }
  }
  function escolher(url: string, feito: string, campos: Record<string, string> = {}, ext = "pdf") {
    alvo.current = { url, campos, feito };
    setAceita(ext === "xlsx" ? ".xlsx" : "application/pdf,.pdf");
    setTimeout(() => entrada.current?.click());
  }
  async function anexar(arquivo: File | undefined, a: Alvo | null) {
    if (!arquivo || !a) return;
    alvoDaFicha.current = a;
    const fd = new FormData();
    for (const [k, v] of Object.entries(a.campos)) fd.append(k, v);
    fd.append("arquivo", arquivo);
    setRecusa("");
    let r: unknown;
    try { r = await envio.enviar(a.url, fd); } catch (x) {       // o motivo esta' na ficha
      if (mensagemDeErro(x) === SEM_RESPOSTA_DO_ENVIO) aoMudar();       // as cartas relidas dizem se ele entrou
      return;
    }
    mostrar({ titulo: a.feito });
    aoMudar(estadoNovo(r));
  }
  const parado = ocupado || envio.enviando;
  useNaVista(envio.enviando || envio.erro, () => entrada.current?.nextElementSibling);       // a ficha, logo depois do campo de arquivo

  const tentar = (c: CartaMontada, rotulo: string) => (
    <Botao pequeno aria-disabled={parado} aria-label={`Conferir de novo ${rotulo.toLowerCase()}`}
      onClick={() => void agir(() => api(`/api/medicoes/${mid}/cartas/${c.id}/conferir`, { method: "POST", body: "{}" }),
        "Conferência iniciada.")}>Tentar novamente</Botao>
  );

  const semTexto = !e.cadastrado;
  return (
    <Bloco titulo="Cartas">
      {semTexto && e.aviso && <Aviso tom="alerta">{e.aviso}</Aviso>}
      {semTexto ? (
        <Lista>
          <LinhaLista icone={e.pronta ? "feito" : "erro"} titulo="Carta assinada"
            apoio={e.pronta ? (e.pronta.desatualizada ? <Selo tom="ruim" pequeno>Desatualizada</Selo>
              : <>{`anexada em ${fmtData(e.pronta.assinada_em ?? "")}`} {seloDaConferencia(e.pronta.conferencia, true)}</>)
              : <Selo tom="alerta" pequeno>faltando</Selo>}
            acao={<span className="k-botao-lista">
              {e.pronta && baixar(`/api/medicoes/${mid}/cartas/${e.pronta.id}/assinado`, "Carta assinada", "Baixar a carta assinada")}
              {editavel && e.pronta && !e.pronta.desatualizada && naoTerminou(e.pronta) && tentar(e.pronta, "Carta assinada")}
              {editavel && <Botao pequeno aria-disabled={parado} onClick={() => escolher(`/api/medicoes/${mid}/cartas/pronta`, "Carta anexada.")}>
                {e.pronta ? "Trocar" : "Anexar"}</Botao>}
            </span>} />
        </Lista>
      ) : null}
      {semTexto && avisosDaConferencia("Carta assinada", e.pronta)}
      {semTexto ? null : (
        <>
          <div className="k-cartao k-cartao--sem-recuo"><div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--compacta k-tabela--blocos" aria-label="Cartas da medição">
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Carta</th><th scope="col">Nº</th><th scope="col">Situação</th><th scope="col"><span className="k-so-leitor">Ações</span></th>
              </tr></thead>
              <tbody>
                {e.cartas.map(c => {
                  const m = c.montada;
                  return (
                    <tr key={c.papel} className="k-tabela__linha">
                      <th scope="row"><span className="k-tabela__titulo">{c.rotulo}</span></th>
                      <td data-rotulo="Nº">{m?.na_carta ?? "—"}</td>
                      <td data-rotulo="Situação">{situacao(m)}</td>
                      <td><span className="k-botao-lista">
                        {m && baixar(`/api/medicoes/${mid}/cartas/${m.id}/${m.assinada ? "assinado" : "montado"}`, c.rotulo,
                          `Baixar ${c.rotulo.toLowerCase()}${m.assinada ? " assinada" : ""}`)}
                        {editavel && <Botao pequeno aria-disabled={parado} onClick={() => { setRecusa(""); setAberta(c); }}>
                          {m ? "Montar de novo" : "Montar PDF"}</Botao>}
                        {editavel && m && !m.desatualizada && naoTerminou(m) && tentar(m, c.rotulo)}
                        {editavel && m && (
                          <Botao pequeno aria-disabled={parado} aria-label={`Anexar ${c.rotulo.toLowerCase()} assinada`}
                            onClick={() => escolher(`/api/medicoes/${mid}/cartas/${c.papel}/assinada`, "Carta assinada anexada.")}>
                            Anexar assinada</Botao>
                        )}
                      </span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div></div>
          {e.cartas.flatMap(c => avisosDaConferencia(c.rotulo, c.montada))}
          {e.cartas.map(c => c.montada?.ac_mudou && <Aviso key={`${c.papel}-ac`} tom="alerta" linha>{c.montada.ac_mudou}</Aviso>)}
          {e.cartas.map(c => c.ac_aviso && <Aviso key={`${c.papel}-ac-aviso`} tom="alerta" linha>{c.ac_aviso}</Aviso>)}
          {e.cartas.map(c => c.montada?.sem_campo && <Aviso key={`${c.papel}-sem-campo`} tom="alerta" linha>{`${c.rotulo}: ${c.montada.sem_campo}`}</Aviso>)}
          {e.cartas.map(c => c.montada?.letra && <Aviso key={`${c.papel}-letra`} tom="alerta" linha>{`${c.rotulo}: ${c.montada.letra}`}</Aviso>)}
          {e.cartas.flatMap(c => c.faltam.filter(f => f.exigido).map(f => (
            <Aviso key={`${c.papel}-${f.rotulo}`} tom="alerta" linha>{`${c.rotulo} sem ${noMeio(f.rotulo)}`}</Aviso>
          )))}
          {e.arquivos.length > 0 && (
            <Lista>
              {e.arquivos.map(a => {
                const x = a.atual;
                return (
                  <LinhaLista key={a.tipo} icone={x ? "feito" : "arquivo"} titulo={a.rotulo}
                    apoio={x ? <>{`${x.nome} · ${fmtTamanho(x.tamanho)}`}{x.desatualizado && <> <Selo tom="alerta" pequeno>versão anterior</Selo></>}</> : "—"}
                    acao={<span className="k-botao-lista">
                      {x && baixar(`/api/medicoes/${mid}/planilha-arquivos/${x.id}`, x.nome, `Baixar ${a.rotulo}`)}
                      {editavel && <Botao pequeno aria-disabled={parado} aria-label={`${x ? "Trocar" : "Anexar"} ${a.rotulo}`}
                        onClick={() => escolher(`/api/medicoes/${mid}/planilha-arquivos`, "Arquivo anexado.", { tipo: a.tipo }, a.ext)}>
                        {x ? "Trocar" : "Anexar"}</Botao>}
                      {editavel && x && <Tirar rotulo={`Remover ${a.rotulo}`} desligado={parado}
                        aoTirar={() => void agir(() => api(`/api/medicoes/${mid}/planilha-arquivos/${x.id}/remover`, { method: "POST", body: "{}" }), "Arquivo removido.")} />}
                    </span>} />
                );
              })}
            </Lista>
          )}
        </>
      )}
      {editavel && <input ref={entrada} type="file" hidden accept={aceita} onChange={ev => { void anexar(ev.target.files?.[0], alvo.current); ev.target.value = ""; }} />}
      {editavel && <FichaDoEnvio envio={envio} aoTentar={f => void anexar(f, alvoDaFicha.current)} />}
      {recusa && <Recusa>{recusa}</Recusa>}
      {aberta && <JanelaCarta mid={mid} carta={aberta} aoFechar={() => setAberta(null)}
        aoMontar={(r, numero) => { setAberta(null); mostrar({ titulo: "PDF montado.", texto: `Carta ${numero}.` }); aoMudar(r); }} />}
    </Bloco>
  );
}

/** O rotulo no meio da frase: "memória de cálculo", mas "PDF da planilha". */
const noMeio = (t: string) => (/^\p{Lu}{2}/u.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));

const linhas = (t: string) => t.split("\n").map(x => x.trim()).filter(Boolean);

const conta = (n: number) => n.toLocaleString("pt-BR");
/** Os tetos da API (`api_cartas_medicao.CartaIn`). O campo nao leva `maxLength`: o navegador cortaria calado o que se cola. */
const passou = (t: string, cabem: number) => (t.length > cabem ? `${conta(t.length)} letras; cabem ${conta(cabem)}.` : undefined);
function linhasDemais(t: string): string | undefined {
  const l = linhas(t), longa = l.find(x => x.length > 300);
  return l.length > 12 ? `${l.length} linhas; cabem 12.` : longa && `Linha com ${conta(longa.length)} letras; cabem 300.`;
}

/** "Montar PDF": o texto da carta para conferir e editar, o numero (com o aviso do numero ja' usado, que nao trava) e a
 *  data (a de hoje; a pessoa troca). "Baixar prévia" baixa o PDF so' da carta; "Montar PDF" grava a montagem. */
function JanelaCarta({ mid, carta, aoFechar, aoMontar }: {
  mid: number; carta: CartaDoPasso; aoFechar: () => void; aoMontar: (r: EstadoCartas, numero: string) => void;
}) {
  const id = useId();
  const [numero, setNumero] = useState(carta.numero_oficio ?? "");
  const [data, setData] = useState(carta.data);       // Q13: a data da carta e' o dia da montagem, tambem ao montar de novo
  const [destinatario, setDestinatario] = useState(carta.destinatario.join("\n"));
  const [ac, setAc] = useState(carta.ac.join("\n"));
  const [referencia, setReferencia] = useState(carta.referencia);
  const [assunto, setAssunto] = useState(carta.assunto);
  const [vocativo, setVocativo] = useState(carta.vocativo);
  const [corpo, setCorpo] = useState(carta.corpo);
  const [conferido, setConferido] = useState<Numero | null>(null);
  const [tentou, setTentou] = useState(false);
  const [montando, setMontando] = useState(false);
  const [recusa, setRecusa] = useState("");
  const pdf = useBaixar();
  const miolo = useRef<HTMLDivElement>(null);
  useNaVista(recusa || pdf.falha, () => recusaEm(miolo.current));

  const faltaNumero = !numero.trim() ? "Informe o nº da carta." : undefined;
  const erroNumero = tentou ? faltaNumero : undefined;
  const faltaData = data > hojeLocal() ? "A data da carta não pode ser futura." : anoImpossivel(data);
  const erroData = tentou ? faltaData : undefined;
  // o que passa do teto aparece na hora; o que falta, depois do clique. A chave e' o fim do id do campo
  const demais: Record<string, string | undefined> = { dest: linhasDemais(destinatario), ac: linhasDemais(ac), ref: passou(referencia, 1000),
    assunto: passou(assunto, 300), voc: passou(vocativo, 300), corpo: passou(corpo, 20000) };
  const vazio: Record<string, string | undefined> = { dest: destinatario.trim() ? undefined : "Informe o destinatário.",
    ref: referencia.trim() ? undefined : "Informe a referência.", assunto: assunto.trim() ? undefined : "Informe o assunto.",
    voc: vocativo.trim() ? undefined : "Informe o vocativo.", corpo: corpo.trim() ? undefined : "Escreva o texto da carta." };
  const erroDe = (k: string) => demais[k] ?? (tentou ? vazio[k] : undefined);
  const invalido = (k: string) => (erroDe(k) ? { "aria-invalid": true as const, "aria-describedby": `${id}-${k}-erro` } : {});
  /** O primeiro campo que segura a carta, com o cursor nele; falso, nada segura. */
  function faltaCampo(): boolean {
    const k = faltaNumero ? "numero" : faltaData ? "data" : Object.keys(demais).find(x => demais[x] ?? vazio[x]);
    if (k) document.getElementById(`${id}-${k}`)?.focus();
    return !!k;
  }

  useEffect(() => {
    const n = numero.trim();
    if (!n) { setConferido(null); return; }
    let vivo = true;
    const t = setTimeout(() => {
      api<Numero>(`/api/medicoes/${mid}/cartas/numero?papel=${carta.papel}&numero=${encodeURIComponent(n)}${data ? `&data=${data}` : ""}`)
        .then(x => { if (vivo) setConferido(x && typeof x.na_carta === "string" ? x : null); })
        .catch(() => { if (vivo) setConferido(null); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [mid, carta.papel, numero, data]);

  const corpoDoPedido = () => JSON.stringify({ numero_oficio: numero.trim(), data: data || null, destinatario: linhas(destinatario),
    ac: linhas(ac), ac_sugerido: carta.ac_sugerido, referencia, assunto, vocativo, corpo });     // o do cadastro ao abrir a janela
  const pedidoDeAgora = useRef(corpoDoPedido);       // o "Tentar novamente" da previa leva o texto que esta' na janela
  useEffect(() => { pedidoDeAgora.current = corpoDoPedido; });

  function previa() {
    setTentou(true);
    if (faltaCampo()) return;
    setRecusa("");
    void pdf.baixar(p => baixarArquivoJson(`/api/medicoes/${mid}/cartas/${carta.papel}/previa`, pedidoDeAgora.current(), "carta-previa.pdf", p),
      { nome: "carta-previa.pdf" });
  }

  async function montar() {
    setTentou(true);
    if (faltaCampo()) return;
    setMontando(true); setRecusa("");
    try {
      const r = await api<EstadoCartas & { numero_oficio: string }>(`/api/medicoes/${mid}/cartas/${carta.papel}/montar`,
        { method: "POST", body: corpoDoPedido() });
      aoMontar(r, conferido?.na_carta ?? r.numero_oficio);
    } catch (x) { setRecusa(mensagemDeErro(x)); } finally { setMontando(false); }
  }

  return (
    <Janela titulo={`Montar ${carta.rotulo.toLowerCase()}`} largura="larga" formulario presa={montando} aoFechar={aoFechar}
      pe={<>
        <Botao disabled={montando} onClick={aoFechar}>Descartar</Botao>
        <Botao disabled={montando} ocupado={pdf.baixando} gerundio={pdf.texto} onClick={previa}>Baixar prévia</Botao>
        <Botao tom="cheio" ocupado={montando} gerundio="Montando…" onClick={() => void montar()}>Montar PDF</Botao>
      </>}>
      <div className="k-pilha" ref={miolo}>
        {carta.montada?.assinada && <Aviso tom="alerta">A carta assinada deixa de valer: o PDF novo precisa ser assinado de novo.</Aviso>}
        <Grade n={2}>
          <Campo rotulo="Nº da carta" id={`${id}-numero`} obrigatorio erro={erroNumero} ajuda={conferido ? conferido.na_carta : undefined}>
            <input id={`${id}-numero`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={40} autoFocus
              placeholder="Ex.: 404…" value={numero} onChange={ev => setNumero(ev.target.value)} />
          </Campo>
          <Campo rotulo="Data" id={`${id}-data`} erro={erroData}>
            <input id={`${id}-data`} type="date" className="k-campo__entrada" min={DATA_MINIMA} max={hojeLocal()} value={data}
              aria-invalid={erroData ? true : undefined} aria-describedby={erroData ? `${id}-data-erro` : undefined} onChange={ev => setData(ev.target.value)} />
          </Campo>
        </Grade>
        {conferido && conferido.usos.length > 0 && (
          <Aviso tom="alerta" titulo={`Nº ${conferido.na_carta} já usado`}>{conferido.usos.join("; ")}</Aviso>
        )}
        <Grade n={2}>
          <Campo rotulo="Destinatário" id={`${id}-dest`} tipo="area" obrigatorio erro={erroDe("dest")}>
            <textarea id={`${id}-dest`} {...invalido("dest")} className="k-campo__entrada" rows={3} value={destinatario} onChange={ev => setDestinatario(ev.target.value)} />
          </Campo>
          <Campo rotulo="A/C" id={`${id}-ac`} tipo="area" erro={erroDe("ac")}>
            <textarea id={`${id}-ac`} {...invalido("ac")} className="k-campo__entrada" rows={3} value={ac} onChange={ev => setAc(ev.target.value)} />
          </Campo>
        </Grade>
        {carta.ac_aviso && <Aviso tom="alerta" linha>{carta.ac_aviso}</Aviso>}
        <Campo rotulo="Referência" id={`${id}-ref`} obrigatorio largo erro={erroDe("ref")}>
          <input id={`${id}-ref`} {...invalido("ref")} className="k-campo__entrada" value={referencia} onChange={ev => setReferencia(ev.target.value)} />
        </Campo>
        <Campo rotulo="Assunto" id={`${id}-assunto`} obrigatorio largo erro={erroDe("assunto")}>
          <input id={`${id}-assunto`} {...invalido("assunto")} className="k-campo__entrada" value={assunto} onChange={ev => setAssunto(ev.target.value)} />
        </Campo>
        <Campo rotulo="Vocativo" id={`${id}-voc`} obrigatorio largo erro={erroDe("voc")}>
          <input id={`${id}-voc`} {...invalido("voc")} className="k-campo__entrada" value={vocativo} onChange={ev => setVocativo(ev.target.value)} />
        </Campo>
        <Campo rotulo="Texto" id={`${id}-corpo`} tipo="area" obrigatorio largo erro={erroDe("corpo")}>
          <textarea id={`${id}-corpo`} {...invalido("corpo")} className="k-campo__entrada" rows={12} value={corpo} onChange={ev => setCorpo(ev.target.value)} />
        </Campo>
        {carta.faltam.length > 0 && (
          <Aviso tom="alerta" titulo="Fora do PDF">{carta.faltam.map(f => f.rotulo).join("; ")}</Aviso>
        )}
        {carta.montada && (
          <Arquivo tipo="pdf" nome={`${carta.rotulo} ${carta.montada.na_carta ?? ""}`.trim()}
            detalhe={`montada em ${carta.montada.montada_em ? fmtData(carta.montada.montada_em) : "—"}${carta.montada.data ? ` · data ${fmtDataPura(carta.montada.data)}` : ""}`} />
        )}
        <FalhaAoBaixar controle={pdf} />
        {recusa && <Recusa>{recusa}</Recusa>}
      </div>
    </Janela>
  );
}

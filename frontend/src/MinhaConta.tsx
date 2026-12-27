import { Fragment, useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { recusadas as soRecusadas, TabelaAcessos, type Acesso } from "./Acessos";
import { api, ApiErro, apiForm, comPontoFinal, mensagemDeErro, novoPedido, RecusaDaTela, SEM_CONEXAO, semResposta } from "./api";
import { FichaDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import { avisarContaMicrosoft, EVENTO_CONTA_MICROSOFT, type StatusConferido, type StatusCorreio } from "./contaMicrosoft";
import { copiarTexto } from "./documentosDados";
import { Girador, IconeKit, LogoMicrosoft, type NomeIconeKit } from "./iconesKit";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import { desfazerAte, prazoDoDesfazer, useDesfazer, useMensagem } from "./mensagemFlutuante";
import { tituloDe } from "./navegacao";
import { AnuncioCarga, Aviso, CabecaPagina, Esqueleto, Falha, Janela, Pares, Selo, Soltar, type TomSelo } from "./pecasKit";
import { usePedidoConferido } from "./pedidoConferido";
import { pode } from "./permissoes";
import { parseRota, type Busca, type Ir, type Origem, type Rota } from "./rota";
import { EVENTO_ABRIR_SINO } from "./Sino";
import { fmtDataHora, fmtHora } from "./tempo";
import "./conta.css";

// MINHA CONTA (prototipo aprovado pelo dono, 03/12/2026; docs/adr/0029): dois cartoes, "E-mail pelo sistema" (a conta
// Microsoft, a assinatura e o e-mail de teste; so' de quem envia) e "Acesso ao sistema" (quem e', a senha numa janela e
// os ultimos acessos). Ao abrir, a tela pergunta a' Microsoft se a conexao salva ainda vale (POST /api/correio/conferir,
// com teto de tempo); a moldura so' le o que o servidor guardou. Chega-se pelo menu do avatar (sem "Voltar") ou de uma
// acao que envia e-mail (com o "Voltar para…" da origem); `#assinatura` leva a' linha da assinatura.

type Ms = "conectada" | "conferindo" | "nao" | "pedindo" | "esperando" | "expirado" | "recusado" | "erro" | "reconectar"
  | "semresposta" | "indisponivel";
type Teste =
  | { fase: "enviando" }
  | { fase: "enviado"; hora: string; destino: string; redirecionado: string | null }
  | { fase: "falhou"; causa: "servidor" | "conexao" | "erro"; detalhe: string };
type CampoSenha = "atual" | "nova" | "conf";
type Acessos = { fase: "fechado" | "carregando" | "falha" } | { fase: "lido"; lista: Acesso[] };

const CAMINHO_ASSINATURAS = "%APPDATA%\\Microsoft\\Signatures";
const UM_MB = 1024 * 1024;
const NOS_DEZ = ["", "Uma entrada recusada", "Duas entradas recusadas", "Três entradas recusadas", "Quatro entradas recusadas"];

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");
const caracteres = (t: string) => [...t].length;
/** "28/11 às 06:00" (Cuiaba) */
const diaHora = (iso: string) => fmtDataHora(iso).replace(/\/\d{4} às/, " às");

// ------------------------------------------------------------------------------------------------- pecas da tela

/** A linha de configuracao (padrao Security do /ai-settings do TailAdmin): nome, selo e texto a' esquerda, o ato a'
 *  direita, o corpo embaixo. */
function Linha({ id, logo, nome, selo, texto, acao, corpo, corpoId, corpoOculto, textosId, ocupada }: {
  id?: string; logo?: boolean; nome: string; selo?: ReactNode; texto?: ReactNode; acao?: ReactNode; corpo?: ReactNode;
  corpoId?: string; corpoOculto?: boolean; textosId?: string; ocupada?: boolean;
}) {
  return (
    <div className="conta-linha" id={id} aria-busy={ocupada || undefined}>
      <div className="conta-linha__cabeca">
        {logo && <LogoMicrosoft />}
        <div className="conta-linha__textos" id={textosId}>
          <div className="k-pilha k-pilha--linha k-pilha--2"><h3 className="k-titulo-bloco">{nome}</h3>{selo}</div>
          {texto}
        </div>
      </div>
      {acao && <div className="conta-linha__acao">{acao}</div>}
      {(corpo || corpoId) && <div className="conta-linha__corpo" id={corpoId} hidden={corpoOculto}>{corpo}</div>}
    </div>
  );
}

const ICONE_AVISO: Record<"bom" | "ruim" | "alerta" | "info", NomeIconeKit> = { bom: "feito", ruim: "xcirc", alerta: "alerta", info: "info" };

/** O .k-aviso --linha com o texto em <div>: aqui o texto leva bloco (o "Detalhe do servidor" que abre e fecha). */
function AvisoLinha({ tom, acoes, papel, children }: {
  tom: "bom" | "ruim" | "alerta" | "info"; acoes?: ReactNode; papel?: "status" | "alert" | "note"; children: ReactNode;
}) {
  return (
    <div className={`k-aviso k-aviso--${tom} k-aviso--linha`} role={papel ?? (tom === "ruim" ? "alert" : "status")}>
      <IconeKit nome={ICONE_AVISO[tom]} className="k-aviso__icone" />
      <div className="k-aviso__texto">{children}</div>
      {acoes && <div className="k-aviso__acoes">{acoes}</div>}
    </div>
  );
}

/** A linha curta com icone: por que o botao esta' desligado, a trava, a conta que nao e' a do login. */
function Motivo({ glifo, alerta, id, children }: { glifo: NomeIconeKit; alerta?: boolean; id?: string; children: ReactNode }) {
  return <p className={cx("conta-motivo", alerta && "conta-motivo--alerta")} id={id}><IconeKit nome={glifo} className="k-icone--16" /><span>{children}</span></p>;
}

const Apoio = ({ children }: { children: ReactNode }) => <p className="k-apoio">{children}</p>;
const Forte = ({ children }: { children: ReactNode }) => <strong className="k-texto--forte">{children}</strong>;

/** Para onde o "Voltar para…" leva: o endereco guardado na origem, com os filtros e a secao que ele tinha. */
function destinoDaOrigem(href: string): { para: Rota; busca?: Busca; secao?: string } {
  const u = new URL(href, window.location.origin);
  const busca = Object.fromEntries(u.searchParams);
  return { para: parseRota(u.pathname), busca: Object.keys(busca).length ? busca : undefined, secao: u.hash.replace(/^#/, "") || undefined };
}

// ----------------------------------------------------------------------------------------------------- a tela

export default function MinhaConta({ usuario, origem = null, ir }: { usuario: Usuario; origem?: Origem | null; ir?: Ir }) {
  // B-09 (10/10/2026): a diretoria nao manda e-mail pela dashboard: ve o e-mail de entrada e troca a senha
  const envia = pode(usuario, "editar_cadastros");
  const admin = usuario.perfil === "admin";

  // ---- o estado do e-mail
  const [st, setSt] = useState<StatusCorreio | null>(null);
  const [erroLeitura, setErroLeitura] = useState("");
  const [lendo, setLendo] = useState(false);
  const [conferencia, setConferencia] = useState<StatusConferido["conferencia"] | "conferindo" | null>(null);
  const [conta, setConta] = useState<string | null>(null);
  const [pedindo, setPedindo] = useState(false);
  const [erroConectar, setErroConectar] = useState(false);
  const [acompanhando, setAcompanhando] = useState(false);      // a conexao por codigo foi pedida (ou vista) nesta visita
  const [veioDeReconectar, setVeioDeReconectar] = useState(false);
  const [alertaConta, setAlertaConta] = useState(false);
  const [copiado, setCopiado] = useState<"" | "codigo" | "caminho">("");
  // ---- assinatura e teste
  const mostrar = useMensagem();
  const envio = useEnvioDeArquivo({ depois: "Salvando a imagem…" });
  // "incerta": a remocao ficou sem resposta, e nem a conta se leu
  const [assin, setAssin] = useState<"" | "gravada" | "erro" | "incerta">("");
  const [removendo, setRemovendo] = useState(false);
  const [assinErro, setAssinErro] = useState("");
  const [arrastando, setArrastando] = useState(false);
  const [versao, setVersao] = useState(() => Date.now());
  const [teste, setTeste] = useState<Teste | null>(null);
  // ---- senha e acessos
  const [janela, setJanela] = useState(false);
  const [trocando, setTrocando] = useState(false);
  const [campos, setCampos] = useState<Record<CampoSenha, string>>({ atual: "", nova: "", conf: "" });
  const [erros, setErros] = useState<Partial<Record<CampoSenha, string>>>({});
  const [erroServidor, setErroServidor] = useState("");
  const [ver, setVer] = useState<Partial<Record<CampoSenha, boolean>>>({});
  const [senhaAlterada, setSenhaAlterada] = useState(false);
  const [acessos, setAcessos] = useState<Acessos>({ fase: "fechado" });

  const [focar, setFocar] = useState<string | null>(null);
  const arquivo = useRef<HTMLInputElement>(null);
  const botaoSenha = useRef<HTMLButtonElement>(null);
  const vivo = useRef(true);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);

  // o foco que a acao pede, depois de a tela se redesenhar (o botao novo so' existe depois)
  useEffect(() => {
    if (!focar) return;
    const el = document.querySelector<HTMLElement>(focar);
    setFocar(null);
    el?.focus();
  }, [focar]);

  // ---------------------------------------------------------------------------------------------- leituras

  const ler = useCallback(async () => {
    const s = await api<StatusCorreio>("/api/correio/status");
    if (vivo.current) { setSt(s); setErroLeitura(""); }
    return s;
  }, []);

  const conferir = useCallback(async () => {
    setConferencia("conferindo");
    try {
      const r = await api<StatusConferido>("/api/correio/conferir", { method: "POST" });
      if (!vivo.current) return;
      setSt(r); setConferencia(r.conferencia); setConta(r.conta);
    } catch {
      if (vivo.current) setConferencia("sem_resposta");
    }
  }, []);

  const lerTudo = useCallback(async () => {
    setLendo(true);
    try {
      const s = await ler();
      if (s.login.estado === "aguardando") setAcompanhando(true);
      else if (s.configurado && s.conectado) void conferir();
    } catch (e) {
      if (vivo.current) setErroLeitura(mensagemDeErro(e));
    } finally {
      if (vivo.current) setLendo(false);
    }
  }, [ler, conferir]);

  useEffect(() => { if (envia) void lerTudo(); }, [envia, lerTudo]);

  // Enquanto a Microsoft espera a pessoa entrar, o estado e' lido a cada 5 s; o servidor acompanha o codigo sozinho
  const estadoLogin = st?.login.estado;
  const anterior = useRef<string | undefined>(undefined);
  useEffect(() => {
    const antes = anterior.current;
    anterior.current = estadoLogin;
    if (estadoLogin === "aguardando") {
      const t = window.setInterval(() => { void ler().catch(() => {}); }, 5000);
      return () => window.clearInterval(t);
    }
    if (antes === "aguardando" && estadoLogin === "ok") {
      // a conta acabou de conectar: o aviso verde, a conferencia (o endereco que envia) e o foco no Voltar
      setAlertaConta(true);
      void conferir();
      if (origem) setFocar("#btn-voltar-alerta");
    }
    return undefined;
  }, [estadoLogin, ler, conferir, origem]);

  // a moldura (ponto do avatar) e o sino leem de novo quando a situacao muda
  const chaveSituacao = st ? `${st.configurado}|${st.conectado}|${st.recusa?.recusada_em ?? ""}` : "";
  const stAtual = useRef(st);
  stAtual.current = st;
  useEffect(() => { if (stAtual.current) avisarContaMicrosoft(stAtual.current); }, [chaveSituacao]);
  // o Desfazer da assinatura vale tambem para quem saiu da pagina e voltou: a situacao nova chega por este aviso
  useEffect(() => {
    const ouvir = (ev: Event) => setSt((ev as CustomEvent<StatusCorreio>).detail);
    window.addEventListener(EVENTO_CONTA_MICROSOFT, ouvir);
    return () => window.removeEventListener(EVENTO_CONTA_MICROSOFT, ouvir);
  }, []);

  // ------------------------------------------------------------------------------------------- a situacao

  const ms: Ms = (() => {
    if (!st) return "nao";
    if (!st.configurado) return "indisponivel";
    const l = st.login.estado;
    if (pedindo || (l === "aguardando" && !st.login.user_code)) return "pedindo";
    if (l === "aguardando") return "esperando";
    if ((l === "expirado" || l === "recusado" || l === "erro") && (acompanhando || !st.conectado)) return l;
    if (erroConectar) return "erro";
    if (!st.conectado) return "nao";
    if (conferencia === "conferindo") return "conferindo";
    if (conferencia === "reconectar" || st.recusa) return "reconectar";
    if (conferencia === "sem_resposta") return "semresposta";
    return "conectada";
  })();
  const conectadaOk = ms === "conectada" || ms === "semresposta";
  const enviaComo = conta ?? usuario.email;
  const outraConta = !!conta && !!usuario.email && conta.toLowerCase() !== usuario.email.toLowerCase();
  const envioDesligado = !!st?.envio_desligado || (teste?.fase === "falhou" && teste.causa === "servidor");
  const rotuloOrigem = origem ? origem.rotulo ?? tituloDe(origem.tela) : null;
  const volta = origem ? destinoDaOrigem(origem.href) : null;
  const abrirSino = () => window.dispatchEvent(new Event(EVENTO_ABRIR_SINO));

  const linkVoltar = (classe: string, id?: string) => volta && (
    <Link className={classe} id={id} para={volta.para} busca={volta.busca} secao={volta.secao} menu ir={ir}>
      <IconeKit nome="voltar" />Voltar para {rotuloOrigem}
    </Link>
  );

  function limparAvisos() {
    setAlertaConta(false);
    setAssin("");
    envio.esquecer();
    setTeste(t => (t?.fase === "enviando" ? t : null));
  }

  // --------------------------------------------------------------------------------------------- acoes: conta

  async function conectar() {
    limparAvisos();
    setVeioDeReconectar(v => ms === "reconectar" || (v && ms !== "conectada"));
    setErroConectar(false); setPedindo(true); setConferencia(null); setConta(null);
    try {
      const s = await api<StatusCorreio>("/api/correio/conectar", { method: "POST" });
      if (!vivo.current) return;
      setSt(s); setAcompanhando(true);
      setFocar("#btn-abrir-ms");
    } catch {
      if (vivo.current) { setErroConectar(true); setFocar("#btn-conectar"); }
    } finally {
      if (vivo.current) setPedindo(false);
    }
  }

  function marcarCopiado(qual: "codigo" | "caminho") {
    setCopiado(qual);
    window.setTimeout(() => { if (vivo.current) setCopiado(c => (c === qual ? "" : c)); }, 2500);
  }

  // ----------------------------------------------------------------------------------------- acoes: assinatura

  async function receberArquivo(f: File | null | undefined) {
    if (envio.enviando || removendo) return;
    limparAvisos();
    const recusar = (texto: string) => { setAssinErro(texto); setAssin("erro"); };
    if (!f) { recusar("A área de transferência não tem imagem. Copie a imagem da assinatura e cole novamente."); return; }
    if (f.type !== "image/png" && f.type !== "image/jpeg") { recusar("A imagem precisa ser PNG ou JPG."); return; }
    if (f.size > UM_MB) {   // o mesmo limite do servidor (correio.ASSINATURA_MAX)
      recusar(`A imagem passa de 1 MB (${(f.size / UM_MB).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB). Use uma menor.`);
      return;
    }
    const fd = new FormData(); fd.append("arquivo", f);
    // a resposta se perdeu: se a imagem de agora e' esta, ela entrou
    const entrou = async () => (await mesmaImagem(f) ? api<StatusCorreio>("/api/correio/status") : null);
    await envio.enviar<StatusCorreio>("/api/correio/assinatura", fd, entrou, { feito: s => {
      if (!vivo.current) return;
      setSt(s); setVersao(Date.now()); setAssin("gravada");
      if (origem) setFocar("#btn-voltar-assinatura");
    } }).catch(() => {});      // o motivo fica na ficha da imagem
  }

  // Remover age no primeiro clique e a mensagem oferece o Desfazer (#1004, #1046). O servidor nao guarda a imagem removida:
  // ela e' lida antes, e o Desfazer a manda de volta. Sem conseguir le-la, nada se remove.
  async function imagemAtual(): Promise<File | null> {
    const r = await fetch("/api/correio/assinatura", { credentials: "include" }).catch(() => null);
    if (!r) throw new ApiErro(0, SEM_CONEXAO);
    if (r.status === 404 || r.status === 401) return null;      // ja' nao ha' imagem; a sessao que acabou, a remocao a diz
    if (!r.ok) throw new ApiErro(r.status, "Não foi possível ler a imagem atual.");
    const tipo = r.headers.get("Content-Type") ?? "image/png";
    return new File([await r.arrayBuffer()], tipo === "image/jpeg" ? "assinatura.jpg" : "assinatura.png", { type: tipo });
  }

  /** A assinatura que vale agora e' esta imagem, byte a byte (o servidor a guarda como veio). */
  async function mesmaImagem(f: File): Promise<boolean> {
    const agora = await imagemAtual();
    if (!agora || agora.size !== f.size) return false;
    const [a, b] = (await Promise.all([agora.arrayBuffer(), f.arrayBuffer()])).map(x => new Uint8Array(x));
    return a.every((byte, i) => byte === b[i]);
  }

  const desfazer = useDesfazer(), pedir = usePedidoConferido();
  const removida = useRef<File | null>(null);

  async function removerAssinatura() {
    if (removendo || envio.enviando) return;
    limparAvisos();
    setRemovendo(true);
    const prazo = prazoDoDesfazer();
    try {
      await pedir(async () => {
        removida.current = await imagemAtual();
        return api<StatusCorreio>("/api/correio/assinatura", { method: "DELETE" });
      }, async () => {
        const agora = await api<StatusCorreio>("/api/correio/status");
        return agora.assinatura ? null : agora;
      }, {
        dizer: setAssinErro, recado: () => ({ naoDeu: "Não foi possível remover a assinatura", se: "se a assinatura saiu" }),
        feito: s => {
          const imagem = removida.current;
          mostrar({ titulo: "Assinatura removida.", texto: "Os e-mails passam a ser enviados sem assinatura.", chave: "assinatura",
            ...(imagem && desfazerAte(prazo, () => void devolverAssinatura(imagem))) });
          if (vivo.current) { setAssin(""); setSt(s); setFocar("#soltar"); }
        },
      });
    } catch (e) {
      setAssinErro(comPontoFinal(mensagemDeErro(e)));
      setAssin(semResposta(e) && mensagemDeErro(e) !== SEM_CONEXAO ? "incerta" : "erro");
    } finally {
      if (vivo.current) setRemovendo(false);
    }
  }

  function devolverAssinatura(imagem: File) {
    const mostrarNaPagina = (s: StatusCorreio) => { avisarContaMicrosoft(s); if (vivo.current) { setVersao(v => v + 1); setFocar("#soltar"); } };
    return desfazer({ chave: "assinatura", nome: "a assinatura", feito: "Assinatura de volta.", texto: "", soAqui: true,
      trazer: async () => {
        const agora = await api<StatusCorreio>("/api/correio/status");
        if (agora.assinatura) { mostrarNaPagina(agora); throw new RecusaDaTela("Já há uma assinatura salva."); }
        const fd = new FormData(); fd.append("arquivo", imagem);
        mostrarNaPagina(await apiForm<StatusCorreio>("/api/correio/assinatura", fd));
      },
      voltou: async () => {
        const igual = await mesmaImagem(imagem);
        if (igual) mostrarNaPagina(await api<StatusCorreio>("/api/correio/status"));
        return igual;
      } });
  }

  // Colar (Ctrl+V) em qualquer lugar da pagina: o Outlook na web nao deixa salvar a imagem da assinatura, mas a captura
  // da tela (Win+Shift+S) cola. Nao rouba o colar dos campos nem o da janela da senha.
  const receberRef = useRef(receberArquivo);
  receberRef.current = receberArquivo;
  const podeColar = envia && !!st && !janela && !envio.enviando && !removendo;
  useEffect(() => {
    if (!podeColar) return;
    const colar = (ev: ClipboardEvent) => {
      const alvo = ev.target as HTMLElement | null;
      if (alvo?.closest?.("input:not([type=file]), textarea")) return;
      const img = [...(ev.clipboardData?.items ?? [])].find(i => i.kind === "file" && i.type.startsWith("image/"));
      if (img) { ev.preventDefault(); void receberRef.current(img.getAsFile()); return; }
      if (document.activeElement?.closest("[data-soltar]")) void receberRef.current(null);
    };
    document.addEventListener("paste", colar);
    return () => document.removeEventListener("paste", colar);
  }, [podeColar]);

  // ------------------------------------------------------------------------------------------- acoes: teste

  async function enviarTeste() {
    limparAvisos();
    setTeste({ fase: "enviando" });
    try {
      const r = await api<{ remetente: string; redirecionado_para?: string | null }>("/api/correio/teste", { method: "POST" });
      if (!vivo.current) return;
      setTeste({ fase: "enviado", hora: fmtHora(new Date().toISOString()), destino: r.redirecionado_para || r.remetente,
        redirecionado: r.redirecionado_para || null });
      if (st?.envio_desligado) void ler().catch(() => {});
    } catch (e) {
      if (!vivo.current) return;
      const codigo = e instanceof ApiErro ? e.corpo?.codigo : undefined;
      setTeste({ fase: "falhou", causa: codigo === "envio_desligado" ? "servidor" : codigo === "reconectar" ? "conexao" : "erro",
        detalhe: mensagemDeErro(e) });
      // a recusa ficou gravada no servidor: a linha passa a "Precisa reconectar" e o avatar fica vermelho
      if (codigo === "reconectar") { setConferencia("reconectar"); void ler().catch(() => {}); }
    }
  }

  // -------------------------------------------------------------------------------------------- acoes: senha

  function abrirSenha() {
    setSenhaAlterada(false); setCampos({ atual: "", nova: "", conf: "" }); setErros({}); setErroServidor(""); setVer({});
    setJanela(true);
  }
  function fecharSenha() { if (!trocando) setJanela(false); }

  // sem resposta, a senha pode ja' ter mudado, e a atual digitada seria a antiga: clicar de novo com o mesmo repete o mesmo pedido,
  // e o servidor responde o que ja' fez, em vez de contar uma senha errada
  const semSaber = useRef<{ leva: string; pedido: string } | null>(null);
  async function salvarSenha(ev: FormEvent) {
    ev.preventDefault();
    if (trocando) return;
    const e: Partial<Record<CampoSenha, string>> = {};
    if (!campos.atual) e.atual = "Digite a sua senha atual.";
    const n = caracteres(campos.nova);
    if (n < 10) e.nova = n ? `A senha nova precisa de pelo menos 10 caracteres (tem ${n}).` : "Digite a senha nova (mínimo de 10 caracteres).";
    if (campos.conf !== campos.nova) e.conf = "A confirmação não confere com a senha nova.";
    setErros(e); setErroServidor("");
    const primeiro = (["atual", "nova", "conf"] as const).find(k => e[k]);
    if (primeiro) { setFocar(`#c-${primeiro}`); return; }
    setTrocando(true);
    const leva = JSON.stringify({ senha_atual: campos.atual, senha_nova: campos.nova });
    const pedido = semSaber.current?.leva === leva ? semSaber.current.pedido : novoPedido();
    semSaber.current = null;
    try {
      await api("/api/auth/senha", { method: "POST", body: leva, headers: { "X-Pedido": pedido } });
      if (!vivo.current) return;
      setTrocando(false); setJanela(false); setSenhaAlterada(true);
      setCampos({ atual: "", nova: "", conf: "" }); setVer({});
    } catch (err) {
      if (!vivo.current) return;
      setTrocando(false);
      if (semResposta(err)) semSaber.current = { leva, pedido };
      // a tela decide pelo codigo (decisao 6 do dono): no 5o erro da senha atual a conta fica suspensa 15 minutos
      setErroServidor(err instanceof ApiErro && err.corpo?.codigo === "conta_suspensa" ? "Conta temporariamente suspensa."
        : semResposta(err) ? "Não deu para confirmar: a conexão caiu, e a senha pode já ter mudado. Clique em Alterar senha de novo."
        : comPontoFinal(mensagemDeErro(err)));
      setFocar("#c-atual");
    }
  }

  // ------------------------------------------------------------------------------------------ acoes: acessos

  async function lerAcessos() {
    setAcessos({ fase: "carregando" });
    try {
      const lista = await api<Acesso[]>("/api/auth/acessos");
      if (vivo.current) setAcessos({ fase: "lido", lista });
    } catch {
      if (vivo.current) setAcessos({ fase: "falha" });
    }
  }

  // ------------------------------------------------------------------------------------------------ desenho

  const faixa = envia && st?.redirecionado_para && (
    <div className="conta-faixa">
      <AvisoLinha tom="alerta">Cópia de teste: todo e-mail que o sistema envia vai para <Forte>{st.redirecionado_para}</Forte>.</AvisoLinha>
    </div>
  );

  return (
    <div className="conta-pagina">
      {faixa}
      <CabecaPagina titulo="Minha conta" acoes={volta && linkVoltar("k-link k-link--icone conta-voltar")} />
      <div className="k-pilha k-pilha--6">
        {envia && cartaoEmail()}
        {cartaoAcesso()}
      </div>
      {janela && janelaSenha()}
    </div>
  );

  // ---- cartao E-mail pelo sistema

  function situacao(): { tom: TomSelo; glifo: NomeIconeKit | "girador" | null; texto: ReactNode } {
    if (lendo && !st) return { tom: "neutro", glifo: "girador", texto: "Conferindo a sua conta…" };
    if (ms === "conferindo") return { tom: "neutro", glifo: "girador", texto: "Conferindo a sua conta com a Microsoft…" };
    // o envio desligado na instalacao: a frase nao diz "Pronto" (a conta continua "Conectada"); neutra, como o servidor
    // sem Microsoft 365, porque nao e' a conta da pessoa
    if (envioDesligado && conectadaOk) {
      return { tom: "neutro", glifo: null, texto: `Não envia: o envio de e-mail está desligado neste servidor. ${admin ? "Veja em Administração › Monitoramento." : "Fale com a administração."}` };
    }
    switch (ms) {
      case "conectada": return { tom: "bom", glifo: "feito", texto: <>Pronto para enviar. Os e-mails são enviados como {enviaComo}{st?.assinatura ? "." : <span className="k-texto-fraco"> · sem assinatura</span>}</> };
      case "esperando": return { tom: "info", glifo: "relogio", texto: "Aguardando você entrar na Microsoft." };
      case "reconectar": return { tom: "ruim", glifo: "xcirc", texto: "Não envia: a Microsoft não aceita mais a conexão. Reconecte a conta." };
      case "semresposta": return { tom: "neutro", glifo: null, texto: "Não foi possível conferir com a Microsoft agora." };
      case "indisponivel": return { tom: "neutro", glifo: null, texto: "O envio de e-mail não está configurado neste servidor." };
      default: return { tom: "alerta", glifo: "alerta", texto: "Ainda não envia: falta conectar a sua conta Microsoft." };
    }
  }

  function cartaoEmail() {
    let corpo: ReactNode;
    if (erroLeitura && !st) {
      corpo = (
        <div className="conta-linha"><div className="conta-linha__corpo">
          <Falha aoTentar={() => void lerTudo()} tentando={lendo}>
            <strong>Não foi possível ler o estado do e-mail.</strong> {comPontoFinal(erroLeitura)} A senha e os acessos, abaixo, continuam funcionando.
          </Falha>
        </div></div>
      );
    } else {
      const s = situacao();
      corpo = (
        <>
          <div className={`conta-situacao conta-situacao--${s.tom}`} role="status">
            {s.glifo && <span className="conta-situacao__glifo">{s.glifo === "girador" ? <Girador className="k-icone--24" /> : <IconeKit nome={s.glifo} className="k-icone--24" />}</span>}
            <p className="conta-situacao__texto">{s.texto}</p>
          </div>
          {!st ? linhasEsqueleto() : <>{linhaMicrosoft()}{linhaAssinatura()}{linhaTeste()}</>}
        </>
      );
    }
    return (
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="t-email">
        <header className="k-cartao__cabeca"><div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="t-email">E-mail pelo sistema</h2></div></header>
        {corpo}
      </section>
    );
  }

  function linhasEsqueleto() {
    const l = (nome: string, logo?: boolean) => (
      <Linha logo={logo} nome={nome} ocupada selo={<Esqueleto forma="selo" />} texto={<Esqueleto forma="medio" />} acao={<Esqueleto forma="botao" />} />
    );
    return <>{l("Conta Microsoft", true)}{l("Assinatura")}{l("E-mail de teste")}</>;
  }

  function linhaMicrosoft() {
    const dependencia = <Apoio>Sem ela, nenhum e-mail é enviado em seu nome: envio da nota, espelho ao faturamento, cartas ao órgão.</Apoio>;
    const ainda = st?.conectado && <Motivo glifo="info">A conexão anterior continua valendo até esta concluir.</Motivo>;
    const btnConectar = (texto: string, estilo: "cheio" | "contorno" = "cheio") => (
      <button type="button" id="btn-conectar" className={`k-botao k-botao--${estilo} k-botao--pequeno`} onClick={() => void conectar()}>{texto}</button>
    );
    let selo: ReactNode, texto: ReactNode = null, acao: ReactNode = null;
    const corpo: ReactNode[] = [];
    switch (ms) {
      case "conectada":
        selo = <Selo tom="bom">Conectada</Selo>;
        texto = <Apoio>Envia como <Forte>{enviaComo}</Forte></Apoio>;
        acao = btnConectar("Reconectar", "contorno");
        if (outraConta) corpo.push(<Motivo key="outra" glifo="alerta" alerta>A conta conectada não é a do seu login ({usuario.email}).</Motivo>);
        if (alertaConta) {
          // depois de "Precisa reconectar": o que a pessoa mandou e nao saiu nao e' refeito sozinho; mora no sino
          const certidoes = st?.remetente_cobranca ? " A cobrança automática de certidões será repetida na próxima execução." : "";
          const naoSaiu = veioDeReconectar
            ? ` Os envios não realizados enquanto a conexão estava recusada não são refeitos automaticamente: cada um está no sino (Notificações), com o link para reenviar.${certidoes}`
            : "";
          corpo.push(
            <AvisoLinha key="alerta" tom="bom" acoes={volta ? linkVoltar("k-botao k-botao--cheio k-botao--pequeno", "btn-voltar-alerta")
              : veioDeReconectar ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={abrirSino}><IconeKit nome="sino" />Ver envios com falha</button> : undefined}>
              <Forte>Conta conectada: {enviaComo}.</Forte>{naoSaiu}
            </AvisoLinha>,
          );
        }
        break;
      case "conferindo":
        selo = <Selo tom="neutro" className="k-selo--glifo"><Girador />Conferindo…</Selo>;
        texto = <Apoio>Conferindo o endereço com a Microsoft…</Apoio>;
        acao = <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled>Reconectar</button>;
        break;
      case "nao":
        selo = <Selo tom="alerta">Não conectada</Selo>;
        texto = dependencia;
        acao = btnConectar("Conectar a conta Microsoft");
        break;
      case "pedindo":
        selo = <Selo tom="alerta">Não conectada</Selo>;
        texto = dependencia;
        acao = <button type="button" id="btn-conectar" className="k-botao k-botao--cheio k-botao--pequeno" aria-busy="true" aria-disabled="true"><Girador />Conectando…</button>;
        break;
      case "esperando":
        selo = <Selo tom="info">Aguardando a Microsoft</Selo>;
        texto = <Apoio>Siga os três passos abaixo, numa aba nova do navegador.</Apoio>;
        corpo.push(<Fragment key="painel">{painelCodigo()}</Fragment>);
        if (ainda) corpo.push(<Fragment key="ainda">{ainda}</Fragment>);
        // o servidor acompanha o codigo sozinho: sair desta tela nao interrompe a conexao
        if (volta) {
          corpo.push(
            <Motivo key="volta" glifo="info">Se voltar para {rotuloOrigem} antes do fim, a conexão é concluída normalmente quando você entrar na
              Microsoft (o código é válido por 15 minutos). <Link className="k-link" para={volta.para} busca={volta.busca} secao={volta.secao} menu ir={ir}>Voltar para {rotuloOrigem}</Link></Motivo>,
          );
        }
        break;
      case "expirado":
        selo = <Selo tom="alerta">Não conectada</Selo>;
        texto = dependencia;
        corpo.push(<AvisoLinha key="a" tom="alerta" acoes={btnConectar("Solicitar outro código")}><Forte>O código expirou antes da conclusão.</Forte> Solicite outro e siga os passos novamente.</AvisoLinha>);
        if (ainda) corpo.push(<Fragment key="ainda">{ainda}</Fragment>);
        break;
      case "recusado":
        selo = <Selo tom="alerta">Não conectada</Selo>;
        texto = dependencia;
        corpo.push(<AvisoLinha key="a" tom="ruim" acoes={btnConectar("Tentar novamente")}><Forte>A Microsoft recusou o acesso.</Forte> Confira se entrou com o e-mail da empresa e se aceitou a permissão.</AvisoLinha>);
        if (ainda) corpo.push(<Fragment key="ainda">{ainda}</Fragment>);
        break;
      case "erro":
        selo = <Selo tom="alerta">Não conectada</Selo>;
        texto = dependencia;
        corpo.push(<AvisoLinha key="a" tom="ruim" acoes={btnConectar("Tentar novamente")}><Forte>A Microsoft não respondeu à solicitação do código.</Forte> Tente novamente em alguns minutos.</AvisoLinha>);
        if (ainda) corpo.push(<Fragment key="ainda">{ainda}</Fragment>);
        break;
      case "reconectar": {
        selo = <Selo tom="ruim">Precisa reconectar</Selo>;
        const listaFalhas = admin
          ? <Link className="k-link" para={{ tela: "admin", aba: "envios" }} ir={ir}>Ver envios com falha em Administração › Envios</Link>
          : <button type="button" className="k-link" onClick={abrirSino}>Ver envios com falha</button>;
        const r = st?.recusa;
        if (teste?.fase === "falhou" && teste.causa === "conexao") {
          texto = <Apoio>A Microsoft não aceita mais a conexão salva.{admin && <> {listaFalhas}</>}</Apoio>;
        } else {
          texto = <>
            <Apoio>A Microsoft não aceita mais a conexão salva.</Apoio>
            {r && <Apoio><Forte>Interrompido em {diaHora(r.recusada_em)}{r.nao_enviados ? ` · ${quantosNaoEnviados(r.nao_enviados, r.cobrancas)}` : ""}.</Forte>{r.nao_enviados > 0 && <> {listaFalhas}</>}</Apoio>}
          </>;
        }
        acao = btnConectar("Reconectar");
        break;
      }
      case "semresposta":
        selo = <Selo tom="neutro">Não conferida</Selo>;
        texto = <Apoio>A Microsoft não respondeu agora.</Apoio>;
        acao = <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => { limparAvisos(); void conferir(); }}>Conferir novamente</button>;
        break;
      case "indisponivel":
        selo = <Selo tom="neutro">Não configurado</Selo>;
        texto = <Motivo glifo="cadeado">O envio de e-mail não está configurado neste servidor. Fale com a administração.</Motivo>;
        break;
    }
    // so' uma nota para quem e' o remetente da cobranca automatica de certidoes (decisao 3 do dono)
    if (st?.remetente_cobranca) {
      if (ms === "conectada" || ms === "conferindo" || ms === "semresposta") {
        corpo.unshift(<Motivo key="rem" glifo="info">Esta conta também envia a cobrança automática de certidões.</Motivo>);
      } else if (ms === "reconectar" || ms === "nao") {
        corpo.unshift(<Motivo key="rem" glifo="info">Esta conta também envia a cobrança automática de certidões, que fica suspensa até a conexão ser concluída.</Motivo>);
      }
    }
    return <Linha id="conta-microsoft" logo nome="Conta Microsoft" selo={selo} texto={texto} acao={acao} corpo={corpo.length ? corpo : null} />;
  }

  // .k-passos-numerados: conectar a conta Microsoft em tres passos
  function painelCodigo() {
    const codigo = st?.login.user_code ?? "";
    const uri = st?.login.verification_uri ?? "https://microsoft.com/devicelogin";
    const copiou = copiado === "codigo";
    const copiar = () => { void copiarTexto(codigo); marcarCopiado("codigo"); };
    const passo = (n: number, titulo: string, miolo: ReactNode, detalhe?: ReactNode) => (
      <li className="k-passos-numerados__item">
        <span className="k-passos-numerados__marca"><span className="k-passos-numerados__bola" aria-hidden="true">{n}</span><span className="k-passos-numerados__fio" /></span>
        <span className="k-passos-numerados__texto">
          <span className="k-passos-numerados__titulo">{titulo}</span>{miolo}
          {detalhe && <span className="k-passos-numerados__detalhe">{detalhe}</span>}
        </span>
      </li>
    );
    return (
      <div className="k-cartao" role="group" aria-label="Conectar por código">
        <ol className="k-passos-numerados">
          {passo(1, "Abra a página da Microsoft",
            <div><a id="btn-abrir-ms" className="k-botao k-botao--cheio k-botao--pequeno" href={uri} target="_blank" rel="noopener noreferrer" onClick={copiar}>
              Abrir a página da Microsoft<IconeKit nome="externo" /></a></div>,
            `${uri.replace(/^https?:\/\/(www\.)?/, "")} · já copia o código`)}
          {passo(2, "Cole o código na página da Microsoft", (
            <div className="k-campo" data-estado={copiou ? "certo" : undefined}>
              <div className="k-pilha k-pilha--linha k-pilha--2 conta-copiar">
                <input className="k-campo__entrada conta-codigo" id="codigo" readOnly value={codigo} aria-label="Código da Microsoft" />
                <button type="button" className="k-botao k-botao--contorno" onClick={copiar}><IconeKit nome="copiar" />Copiar</button>
              </div>
              {copiou
                ? <p className="k-campo__mensagem" role="status"><IconeKit nome="selo-bom" className="k-icone--14" />Código copiado: cole (Ctrl+V) na página da Microsoft.</p>
                : <p className="k-campo__ajuda">O botão do passo 1 já copia o código; este campo serve para consulta e cópia. Válido por 15 minutos.</p>}
            </div>
          ))}
          {passo(3, "Entre com o seu e-mail da empresa", null, `Use ${usuario.email} e aceite a permissão de enviar e-mail.`)}
        </ol>
        <div className="k-cartao__pe" role="status">
          <span className="k-pilha k-pilha--linha k-pilha--2 k-texto k-texto-fraco conta-espera"><Girador className="k-girador--marca" /><span>Aguardando a conclusão na Microsoft. Esta página é atualizada automaticamente.</span></span>
        </div>
      </div>
    );
  }

  function linhaAssinatura() {
    const tem = !!st?.assinatura;
    const agindo = envio.enviando || removendo;
    const soltarNaPrevia = {
      onDragEnter: (ev: DragEvent) => { ev.preventDefault(); setArrastando(true); },
      onDragOver: (ev: DragEvent) => { ev.preventDefault(); },
      onDragLeave: (ev: DragEvent) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setArrastando(false); },
      onDrop: (ev: DragEvent) => { ev.preventDefault(); setArrastando(false); void receberArquivo(ev.dataTransfer?.files?.[0]); },
    };
    const area = tem ? (
      <>
        <div className="conta-previa" id="soltar" tabIndex={0} data-soltar="" data-estado={arrastando ? "arrastando" : undefined}
          aria-label="Assinatura cadastrada. Cole ou arraste outra imagem aqui para substituir a atual." {...soltarNaPrevia}>
          <span className="k-texto-fraco k-texto--pequeno conta-previa__dica conta-so-mesa">Cole ou arraste outra para substituir</span>
          <div className="k-texto k-texto-fraco">
            <p className="conta-previa__saudacao">… Atenciosamente,</p>
            <div className="conta-previa__rodape"><img src={`/api/correio/assinatura?v=${versao}`} loading="lazy" decoding="async" alt="Prévia da assinatura, no tamanho em que aparece no e-mail" /></div>
          </div>
        </div>
        <div className="k-pilha k-pilha--linha k-pilha--3">
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled={agindo} onClick={() => arquivo.current?.click()}><IconeKit nome="imagem" />Alterar a imagem</button>
          <button type="button" className="k-link k-link--perigo" aria-busy={removendo || undefined} aria-disabled={agindo || undefined}
            onClick={() => void removerAssinatura()}>{removendo ? <><Girador className="k-icone--16" />Removendo…</> : "Remover"}</button>
        </div>
        <input ref={arquivo} type="file" accept="image/png,image/jpeg" className="k-so-leitor" tabIndex={-1} aria-hidden="true"
          onChange={ev => { const f = ev.currentTarget.files?.[0]; ev.currentTarget.value = ""; if (f) void receberArquivo(f); }} />
      </>
    ) : (
      <div data-soltar="">
        <Soltar variante="compacta" id="soltar" icone="imagem" aceitar="image/png,image/jpeg" desligado={agindo}
          rotulo="Escolher a imagem da assinatura. Também aceita colar com Ctrl+V ou arrastar o arquivo."
          texto={<><span className="conta-so-mesa">Cole (Ctrl+V), arraste ou escolha a imagem</span><span className="conta-so-toque">Escolha a imagem da assinatura</span></>}
          tipos={<>PNG ou JPG, até 1 MB<span className="conta-so-mesa"> · também aceita a captura da assinatura do Outlook: Win+Shift+S e Ctrl+V aqui</span></>}
          acao="Escolher a imagem"
          aoEscolher={a => void receberArquivo(a[0])} />
      </div>
    );
    const copiou = copiado === "caminho";
    return (
      <Linha id="assinatura" nome="Assinatura" selo={tem ? <Selo tom="bom">Cadastrada</Selo> : <Selo tom="alerta">Sem assinatura</Selo>}
        texto={<Apoio>A imagem vai no fim de todo e-mail que o sistema envia em seu nome. O sistema não lê a assinatura do Outlook.</Apoio>}
        corpo={<>
          {area}
          <FichaDoEnvio envio={envio} aoTentar={f => void receberArquivo(f)} />
          {(assin === "erro" || assin === "incerta") && <AvisoLinha tom="ruim"><Forte>{assinErro}</Forte>
            {assin === "erro" && tem ? " A imagem anterior foi mantida." : ""}</AvisoLinha>}
          {assin === "gravada" && (
            <AvisoLinha tom="bom" acoes={volta ? linkVoltar("k-botao k-botao--contorno k-botao--pequeno", "btn-voltar-assinatura") : undefined}>
              <Forte>Assinatura salva.</Forte>{conectadaOk ? " Use Enviar e-mail de teste, abaixo, para conferir como ela chega." : ""}
            </AvisoLinha>
          )}
          <details className="conta-onde">
            <summary><IconeKit nome="direita" className="k-icone--16" />Onde encontrar a imagem</summary>
            <div className="conta-onde__corpo">
              <p className="k-texto"><Forte>Forma mais rápida:</Forte> abra um e-mail novo no Outlook, pressione Win+Shift+S, recorte a assinatura e cole aqui com Ctrl+V.</p>
              <p className="k-texto"><Forte>Imagem original:</Forte> está em <code>{CAMINHO_ASSINATURAS}</code>, na pasta que termina em <code>_arquivos</code> (geralmente <code>image001.png</code>). Cole o caminho na barra do Explorador de Arquivos.</p>
              <div className="k-campo" data-estado={copiou ? "certo" : undefined}>
                <div className="k-pilha k-pilha--linha k-pilha--2">
                  <input className="k-campo__entrada conta-caminho" readOnly value={CAMINHO_ASSINATURAS} aria-label="Caminho da pasta de assinaturas" />
                  <button type="button" className="k-botao k-botao--contorno" onClick={() => { void copiarTexto(CAMINHO_ASSINATURAS); marcarCopiado("caminho"); }}><IconeKit nome="copiar" />Copiar o caminho</button>
                </div>
                {copiou && <p className="k-campo__mensagem" role="status"><IconeKit nome="selo-bom" className="k-icone--14" />Caminho copiado.</p>}
              </div>
            </div>
          </details>
        </>} />
    );
  }

  function linhaTeste() {
    const motivos: Partial<Record<Ms, string>> = {
      nao: "Conecte a conta Microsoft antes.", pedindo: "Conecte a conta Microsoft antes.", expirado: "Conecte a conta Microsoft antes.",
      recusado: "Conecte a conta Microsoft antes.", erro: "Conecte a conta Microsoft antes.", esperando: "Termine a conexão com a Microsoft antes.",
      reconectar: "Reconecte a conta Microsoft antes.", indisponivel: "Sem a conta Microsoft, o teste não pode ser enviado.",
      conferindo: "Aguardando a Microsoft confirmar a conta.",
    };
    const motivo = motivos[ms];
    const enviando = teste?.fase === "enviando";
    const desligado = !!motivo || enviando || envio.enviando;
    let corpo: ReactNode = null;
    if (teste?.fase === "enviado") {
      corpo = (
        <Aviso tom="bom" papel="status" titulo={`Enviado às ${teste.hora} para ${teste.destino}.`}>
          {teste.redirecionado ? `Redirecionamento de teste ativo: sem ele, o destino seria ${usuario.email}. ` : ""}
          Assunto “{teste.redirecionado ? "[TESTE] " : ""}Dashboard Lotufo — teste de envio”; confira também os itens enviados.
        </Aviso>
      );
    } else if (teste?.fase === "falhou") {
      const detalhe = <details className="conta-detalhe"><summary>Detalhe do servidor</summary><code>{teste.detalhe}</code></details>;
      corpo = teste.causa === "conexao" ? (
        <AvisoLinha tom="ruim"><p className="k-texto"><Forte>Teste não enviado: a Microsoft recusou a conexão salva.</Forte> Use Reconectar, acima, e repita o teste.</p>{detalhe}</AvisoLinha>
      ) : teste.causa === "servidor" ? (
        <AvisoLinha tom="ruim" acoes={admin ? <Link className="k-botao k-botao--contorno k-botao--pequeno" para={{ tela: "admin" }} ir={ir}>Abrir o Monitoramento</Link> : undefined}>
          <p className="k-texto"><Forte>Teste não enviado: o envio de e-mail está desligado neste servidor.</Forte> A sua conta Microsoft não é o problema. {admin ? "Veja a situação do envio em Administração › Monitoramento." : "Fale com a administração."}</p>{detalhe}
        </AvisoLinha>
      ) : (
        <AvisoLinha tom="ruim"><p className="k-texto"><Forte>Teste não enviado.</Forte> Tente novamente em alguns minutos.</p>{detalhe}</AvisoLinha>
      );
    }
    return (
      <Linha id="e-mail-de-teste" nome="E-mail de teste" textosId="motivo-teste"
        texto={motivo ? <Motivo glifo="proibido">{motivo}</Motivo> : <Apoio>Enviado para o seu e-mail, com a assinatura e um anexo pequeno.</Apoio>}
        acao={enviando
          ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy="true" aria-disabled="true"><Girador />Enviando…</button>
          : <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled={desligado} aria-describedby={desligado ? "motivo-teste" : undefined}
              onClick={() => void enviarTeste()}><IconeKit nome="enviar" />Enviar e-mail de teste</button>}
        corpo={corpo} />
    );
  }

  // ---- cartao Acesso ao sistema

  function cartaoAcesso() {
    const aberto = acessos.fase !== "fechado";
    let corpoAcessos: ReactNode = null;
    if (acessos.fase === "carregando") {
      corpoAcessos = (
        <div className="k-pilha k-pilha--2" aria-busy="true">
          <AnuncioCarga rotulo="Carregando…" /><Esqueleto forma="longo" /><Esqueleto forma="medio" /><Esqueleto forma="longo" />
        </div>
      );
    } else if (acessos.fase === "falha") {
      corpoAcessos = <Falha aoTentar={() => void lerAcessos()}><strong>Não foi possível ler os últimos acessos.</strong> O servidor não respondeu.</Falha>;
    } else if (acessos.fase === "lido" && acessos.lista.length === 0) {
      corpoAcessos = <div className="k-vazio"><p className="k-vazio__texto">Nenhum acesso registrado.</p></div>;
    } else if (acessos.fase === "lido") {
      const rec = soRecusadas(acessos.lista);
      corpoAcessos = <>
        {rec.length > 0 && (
          <AvisoLinha tom="alerta" papel="note" acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={abrirSenha}>Alterar senha agora</button>}>
            <Forte>{NOS_DEZ[rec.length] ?? `${rec.length} entradas recusadas`} nos 10 últimos acessos, a última em {fmtDataHora(rec[0].data)}.</Forte> Não
            reconhece algum acesso? Altere a senha: as outras sessões abertas com a sua conta são encerradas.
            {admin && <> <Link className="k-link" para={{ tela: "admin", aba: "auditoria" }} ir={ir}>Ver em Administração › Auditoria</Link></>}
          </AvisoLinha>
        )}
        <TabelaAcessos acessos={acessos.lista} />
      </>;
    }
    const perfil = usuario.perfil === "admin" ? "Administração" : usuario.perfil === "diretoria" ? "Diretoria" : "Engenharia";
    return (
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="t-acesso">
        <header className="k-cartao__cabeca"><div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="t-acesso">Acesso ao sistema</h2></div></header>
        <div className="conta-perfil">
          <span className="conta-perfil__iniciais" aria-hidden="true">{iniciais(usuario.nome)}</span>
          <div className="conta-perfil__info">
            <p className="k-titulo-bloco">{usuario.nome}</p>
            {/* gate Sol S6 (10/10/2026): sem e-mail, sem a linha */}
            <Pares colunas={2} pares={[...(usuario.email ? [{ rotulo: "E-mail de entrada", valor: usuario.email }] : []), { rotulo: "Perfil", valor: perfil }]} />
            {usuario.perfil === "diretoria" && <Aviso tom="info" linha>Perfil de consulta: sem envio de e-mail pelo sistema.</Aviso>}
          </div>
        </div>
        <Linha id="senha" nome="Senha" texto={<Apoio>Mínimo de 10 caracteres.</Apoio>}
          acao={<button ref={botaoSenha} type="button" id="btn-trocar-senha" className="k-botao k-botao--contorno k-botao--pequeno" onClick={abrirSenha}>Alterar senha</button>}
          corpo={senhaAlterada && <AvisoLinha tom="bom"><Forte>Senha alterada.</Forte> As outras sessões abertas com a sua conta foram encerradas.</AvisoLinha>} />
        <Linha id="ultimos-acessos" nome="Últimos acessos" texto={<Apoio>As 10 últimas entradas com a sua conta, inclusive as recusadas.</Apoio>}
          acao={<button type="button" id="btn-acessos" className="k-botao k-botao--contorno k-botao--pequeno" aria-expanded={aberto} aria-controls="corpo-acessos"
            onClick={() => { if (aberto) setAcessos({ fase: "fechado" }); else void lerAcessos(); }}>{aberto ? "Ocultar" : "Ver os 10 últimos"}</button>}
          corpo={corpoAcessos} corpoId="corpo-acessos" corpoOculto={!aberto} />
      </section>
    );
  }

  // ---- janela Alterar senha

  function janelaSenha() {
    const campo = (id: CampoSenha, rotulo: string, auto: string) => {
      const erro = erros[id];
      const visivel = !!ver[id];
      const certo = id === "nova" && !erro && caracteres(campos.nova) >= 10;
      const n = caracteres(campos.nova);
      return (
        <div className="k-campo k-campo--senha" data-estado={erro ? "erro" : certo ? "certo" : undefined} aria-disabled={trocando || undefined}>
          <label className="k-campo__rotulo" htmlFor={`c-${id}`}>{rotulo}</label>
          <div className="k-campo__controle">
            <input className="k-campo__entrada" id={`c-${id}`} name={id} type={visivel ? "text" : "password"} autoComplete={auto}
              value={campos[id]} disabled={trocando} aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? `e-${id}` : id === "nova" ? "conta-nova" : undefined}
              onChange={ev => {
                const v = ev.target.value;
                setCampos(c => ({ ...c, [id]: v }));
                // mexer na senha nova invalida tambem o erro da confirmacao (que comparava com o valor antigo)
                setErros(e => ({ ...e, [id]: undefined, ...(id === "nova" ? { conf: undefined } : {}) }));
                setErroServidor("");
              }} />
            <button type="button" className="k-campo__botao" aria-label={`${visivel ? "Ocultar" : "Mostrar"} ${rotulo.toLowerCase()}`} aria-pressed={visivel}
              disabled={trocando} onClick={() => setVer(v => ({ ...v, [id]: !v[id] }))}>
              <IconeKit nome={visivel ? "olho-fechado" : "olho"} />
            </button>
          </div>
          {erro ? <p className="k-campo__mensagem" id={`e-${id}`}><IconeKit nome="xcirc" className="k-icone--14" />{erro}</p>
            : id === "nova" && <div className="k-campo__rodape"><span className="k-campo__contador" id="conta-nova" aria-live="polite">{n >= 10 ? `${n} caracteres ✓` : `${n} de 10 caracteres`}</span></div>}
        </div>
      );
    };
    return (
      <Janela titulo="Alterar senha" formulario aoFechar={fecharSenha} focoAoFechar={() => botaoSenha.current}
        texto="Esta sessão continua aberta; as outras sessões com a sua conta são encerradas."
        pe={<>
          <button type="button" className="k-botao k-botao--contorno" disabled={trocando} onClick={fecharSenha}>Cancelar</button>
          <button type="submit" form="form-senha" className="k-botao k-botao--cheio" aria-busy={trocando || undefined} aria-disabled={trocando || undefined}>
            {trocando ? <><Girador />Alterando…</> : "Alterar senha"}
          </button>
        </>}>
        <form id="form-senha" className="conta-form-senha" noValidate onSubmit={ev => void salvarSenha(ev)}>
          {campo("atual", "Senha atual", "current-password")}
          {campo("nova", "Senha nova (mínimo de 10 caracteres)", "new-password")}
          {campo("conf", "Confirmar a senha nova", "new-password")}
          {erroServidor && <AvisoLinha tom="ruim"><Forte>{erroServidor}</Forte></AvisoLinha>}
        </form>
      </Janela>
    );
  }
}

/** "2 e-mails não enviados (1 cobrança de certidão)" */
function quantosNaoEnviados(n: number, cobrancas: number): string {
  const base = n === 1 ? "1 e-mail não enviado" : `${n} e-mails não enviados`;
  return cobrancas ? `${base} (${cobrancas} ${cobrancas === 1 ? "cobrança" : "cobranças"} de certidão)` : base;
}

/** As iniciais do cartao de quem e': a primeira letra do primeiro e do ultimo nome. */
function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "";
  return (partes[0][0] + (partes.length > 1 ? partes[partes.length - 1][0] : "")).toUpperCase();
}

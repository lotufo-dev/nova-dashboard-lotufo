import { useEffect, useRef, useState } from "react";
import { api, ApiErro, setCsrf } from "./api";
import type { Usuario } from "./Login";

// O FORMULARIO DE ENTRAR, o mesmo na tela Entrar (Login.tsx) e na janela "Sessao expirada" (SessaoExpirada.tsx): e-mail,
// senha com o olho e o selo de Caps Lock, a linha de situacao com o lugar reservado entre a Senha e o botao, e o botao que
// espera ("Entrando…", o aviso de demora aos 5 s, a desistencia aos 15 s). Prototipo aprovado em 03/12/2026
// (prototipos/entrar/final-kit); os textos sao os dele, sem tirar nem pôr.

/** Textos da linha de situacao e do botao, os do prototipo aprovado. */
const TEXTO = {
  recusa: "E-mail ou senha não conferem.",
  // da segunda recusa em diante, a regra da trava (auth.py: MAX_FALHAS = 5, BLOQUEIO_MIN = 15) e o que fazer
  recusaRepetida: "E-mail ou senha não conferem. Com 5 erros seguidos a conta é bloqueada por 15 minutos; se esqueceu a senha, solicite uma nova ao administrador.",
  servidor: "Não foi possível entrar: o servidor não respondeu. Tente novamente em instantes.",
  // o login respondeu 200, mas o navegador nao devolveu o cookie da sessao em /api/auth/eu
  semCookie: "Não foi possível entrar: o navegador não guardou a sessão.",
  entrando: "Entrando…",
  demorando: "Entrando… o servidor está demorando",
} as const;

/** O limite de tentativas do computador (429): os minutos do `Retry-After`, arredondados para cima; sem ele, "alguns". */
function textoDoLimite(segundos: number | null): string {
  if (segundos == null) return "Muitas tentativas neste computador. Tente novamente em alguns minutos.";
  const n = Math.max(1, Math.ceil(segundos / 60));
  return `Muitas tentativas neste computador. Tente novamente em ${n} ${n === 1 ? "minuto" : "minutos"}.`;
}

const DEMORA_MS = 5_000;   // passados 5 s, o botao diz que o servidor esta' demorando
const TETO_MS = 15_000;    // passados 15 s, a tentativa desiste e a linha diz que o servidor nao respondeu

type Linha =
  | { tipo: "erro" | "aviso"; texto: string }
  | { tipo: "limite"; fim: number | null };

const desenhoOlho = <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>;
const desenhoOlhoRiscado = <><path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.6" /><path d="M6.6 6.6C3.9 8.3 2 12 2 12s3.6 7 10 7c1.8 0 3.4-.5 4.8-1.3" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="M3 3l18 18" /></>;
const desenhoErro = <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16v.5" /></>;
const desenhoAviso = <><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></>;

function Icone({ desenho, className }: { desenho: React.ReactNode; className?: string }) {
  return <svg className={`k-icone${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" aria-hidden="true">{desenho}</svg>;
}

/** A linha de situacao: a .k-campo__mensagem do kit dentro do .k-entrar__situacao, que guarda o lugar de uma linha mesmo
 *  vazia (o botao nao pula quando a mensagem aparece). Erro em vermelho; servidor sem resposta em ambar. */
function LinhaDeSituacao({ id, linha, agora }: { id: string; linha: Linha | null; agora: number }) {
  let conteudo: React.ReactNode = null;
  if (linha) {
    const ambar = linha.tipo === "aviso";
    const texto = linha.tipo === "limite"
      ? textoDoLimite(linha.fim == null ? null : Math.max(1, linha.fim - agora) / 1000)
      : linha.texto;
    conteudo = (
      <div className="k-campo" data-estado={ambar ? "aviso" : "erro"}>
        <p className="k-campo__mensagem"><Icone desenho={ambar ? desenhoAviso : desenhoErro} className="k-icone--14" /><span>{texto}</span></p>
      </div>
    );
  }
  return <div className="k-entrar__situacao" id={id} role="alert">{conteudo}</div>;
}

export interface PropsFormularioEntrar {
  /** prefixo dos ids (dois formularios podem estar na pagina: a tela Entrar e a janela) */
  idBase: string;
  className: string;
  /** o que vem antes dos campos, dentro do <form> (a marca pequena e o titulo, na tela Entrar) */
  antes?: React.ReactNode;
  /** o e-mail travado da janela "Sessao expirada"; sem ele, o campo e' livre */
  emailFixo?: string;
  /** o foco inicial: o E-mail na tela Entrar, a Senha na janela */
  focoInicial: "email" | "senha";
  aoEntrar: (eu: Usuario & { csrf?: string }) => void;
}

/** O <form> de entrar, com a tentativa inteira: POST /api/auth/login, o CSRF novo e a conferencia em /api/auth/eu. */
export function FormularioEntrar({ idBase, className, antes, emailFixo, focoInicial, aoEntrar }: PropsFormularioEntrar) {
  const [email, setEmail] = useState(emailFixo ?? "");
  const [senha, setSenha] = useState("");
  const [visivel, setVisivel] = useState(false);
  const [caps, setCaps] = useState(false);
  const [esperando, setEsperando] = useState(false);
  const [demorando, setDemorando] = useState(false);
  const [linha, setLinha] = useState<Linha | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const recusas = useRef(0);
  const tentativa = useRef(0);
  const vivo = useRef(true);
  const campoEmail = useRef<HTMLInputElement>(null);
  const campoSenha = useRef<HTMLInputElement>(null);

  useEffect(() => {
    vivo.current = true;
    (focoInicial === "senha" ? campoSenha : campoEmail).current?.focus();
    return () => { vivo.current = false; };
    // so' na montagem
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // limite do computador: os minutos descem sozinhos a partir do Retry-After (o texto muda quando o numero muda; para em
  // "1 minuto", e a proxima tentativa diz se ja' liberou)
  const fimDoLimite = linha?.tipo === "limite" ? linha.fim : null;
  useEffect(() => {
    if (fimDoLimite == null) return;
    setAgora(Date.now());
    const id = window.setInterval(() => setAgora(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [fimDoLimite]);

  function focarSenha() {
    const s = campoSenha.current;
    if (!s) return;
    s.focus();
    const fim = s.value.length;
    try { s.setSelectionRange(fim, fim); } catch { /* campo que nao aceita selecao */ }
  }

  function lerCaps(ev: React.KeyboardEvent<HTMLInputElement>) {
    if (typeof ev.getModifierState !== "function") return;
    setCaps(document.activeElement === campoSenha.current && ev.getModifierState("CapsLock"));
  }

  async function tentar() {
    const minha = ++tentativa.current;
    const vale = () => vivo.current && minha === tentativa.current;
    setLinha(null); setVisivel(false); setEsperando(true); setDemorando(false);
    const parar = new AbortController();
    const demora = window.setTimeout(() => { if (vale()) setDemorando(true); }, DEMORA_MS);
    const teto = window.setTimeout(() => parar.abort(), TETO_MS);
    let resultado: { eu: Usuario & { csrf?: string } } | { linha: Linha | null; recusa?: boolean };
    try {
      const r = await api<{ csrf: string }>("/api/auth/login",
        { method: "POST", body: JSON.stringify({ email, senha }), signal: parar.signal });
      setCsrf(r.csrf);
      try {
        resultado = { eu: await api<Usuario & { csrf?: string }>("/api/auth/eu", { signal: parar.signal }) };
      } catch (e) {
        if (!(e instanceof ApiErro && e.status === 401)) throw e;
        setCsrf(null);
        resultado = { linha: { tipo: "erro", texto: TEXTO.semCookie } };
      }
    } catch (e) {
      const status = e instanceof ApiErro ? e.status : 0;
      if (status === 429) {
        const seg = (e as ApiErro).retryAfter;
        resultado = { linha: { tipo: "limite", fim: seg == null ? null : Date.now() + seg * 1000 } };
      } else if (status >= 400 && status < 500) {
        // 401 e' a recusa do servidor ("E-mail ou senha inválidos, ou usuário bloqueado"); 400/422 (e-mail sem forma de
        // e-mail, texto longo demais) tambem nao entram, e a pessoa confere o que digitou
        resultado = { linha: null, recusa: true };
      } else {
        // sem conexao, 5xx ou a desistencia aos 15 s
        resultado = { linha: { tipo: "aviso", texto: TEXTO.servidor } };
      }
    } finally {
      window.clearTimeout(demora);
      window.clearTimeout(teto);
    }
    if (!vale()) return;
    setEsperando(false); setDemorando(false);
    if ("eu" in resultado) {
      recusas.current = 0;
      aoEntrar(resultado.eu);
      return;
    }
    if (resultado.recusa) {
      recusas.current += 1;
      setLinha({ tipo: "erro", texto: recusas.current >= 2 ? TEXTO.recusaRepetida : TEXTO.recusa });
      setSenha("");
      // o campo volta a ser editavel no proximo quadro; so' entao o foco
      window.setTimeout(() => campoSenha.current?.focus(), 0);
      return;
    }
    // sem entrar e sem recusa: os campos ficam, e o foco volta a' Senha, para o Enter tentar de novo. O relogio anda junto
    // com a linha: o limite ja' sai no primeiro desenho com os minutos de agora, e nao com os da montagem
    setAgora(Date.now());
    setLinha(resultado.linha);
    window.setTimeout(focarSenha, 0);
  }

  const idEmail = `${idBase}-email`, idSenha = `${idBase}-senha`, idLinha = `${idBase}-linha`;
  return (
    <form className={className} action="#" method="post"
      onSubmit={ev => { ev.preventDefault(); if (!esperando) void tentar(); }}>
      {antes}
      <div className="k-campo">
        <label className="k-campo__rotulo" htmlFor={idEmail}>E-mail</label>
        <div className="k-campo__controle">
          <input ref={campoEmail} className="k-campo__entrada" id={idEmail} name="email" type="email" autoComplete="username"
            autoCapitalize="none" spellCheck={false} required value={email}
            readOnly={emailFixo !== undefined || esperando} aria-readonly={emailFixo !== undefined ? true : undefined}
            onChange={ev => setEmail(ev.target.value)} />
        </div>
      </div>
      <div className="k-campo k-campo--senha">
        <label className="k-campo__rotulo" htmlFor={idSenha}>Senha</label>
        <div className={`k-campo__controle${caps ? " entrar-com-caps" : ""}`}>
          <input ref={campoSenha} className="k-campo__entrada" id={idSenha} name="senha" type={visivel ? "text" : "password"}
            autoComplete="current-password" required aria-describedby={idLinha} value={senha} readOnly={esperando}
            onChange={ev => setSenha(ev.target.value)} onKeyDown={lerCaps} onKeyUp={lerCaps} onBlur={() => setCaps(false)} />
          <span className="entrar-caps" aria-live="polite">
            {caps && <span className="k-selo k-selo--alerta k-selo--pequeno">Caps Lock</span>}
          </span>
          {/* o clique no olho nao tira o foco da Senha (o que se digita depois continua indo para ela); pelo teclado
              (Tab ate' o olho, Espaco ou Enter) o foco fica no olho, como em qualquer botao */}
          <button className="k-campo__botao" type="button" aria-label={visivel ? "Ocultar senha" : "Mostrar senha"} aria-pressed={visivel}
            aria-controls={idSenha}
            onMouseDown={ev => { if (document.activeElement === campoSenha.current) ev.preventDefault(); }}
            onClick={ev => { setVisivel(v => !v); if (ev.detail > 0) window.setTimeout(focarSenha, 0); }}>
            <Icone desenho={visivel ? desenhoOlhoRiscado : desenhoOlho} />
          </button>
        </div>
      </div>
      <LinhaDeSituacao id={idLinha} linha={linha} agora={agora} />
      <button className="k-botao k-botao--cheio k-botao--largura-toda" type="submit" disabled={esperando} aria-busy={esperando || undefined}>
        {esperando ? (demorando ? TEXTO.demorando : TEXTO.entrando) : "Entrar"}
      </button>
    </form>
  );
}

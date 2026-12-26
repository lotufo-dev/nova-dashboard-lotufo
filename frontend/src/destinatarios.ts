import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";

// O campo de destinatario dos dois e-mails do sistema (EmailEnvio, no kit, e ComporEmail, na identidade antiga). O que
// a pessoa digitou por inteiro vale; a sugestao so' entra quando ela a escolhe, com a seta ou com o clique. O texto que
// nao e' um e-mail inteiro fica no campo, com o aviso do que fazer, e segura o Enviar de quem montou o e-mail.

export type Contato = { nome: string | null; email: string };
export type Campo = "para" | "copia" | "cco";
/** O que esta' escrito no campo e ainda nao virou destinatario; `recusado`: a pessoa o confirmou e ele nao entrou. */
export type Solto = { texto: string; recusado: boolean };
export type Soltos = Record<Campo, Solto>;
const VAZIO: Solto = { texto: "", recusado: false };
export const NADA_SOLTO: Soltos = { para: VAZIO, copia: VAZIO, cco: VAZIO };
export const campoComSolto = (s: Soltos) => (Object.keys(s) as Campo[]).find(c => s[c].texto.trim());
// so' o que um endereco usa: dois-pontos, colchete, aspa curva e o que mais vier grudado na copia nao passam
const EMAIL = /^[a-z0-9_][a-z0-9_&'+-]*(\.[a-z0-9_&'+-]+)*@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
const LINK_REPETIDO = /([^\s<>;,]+)<mailto:\1>/gi;      // "endereco<mailto:endereco>", como o Microsoft 365 escreve em texto
// o que vem na copia sem ninguem ver: o "mailto:" do link e os caracteres sem largura (os de backend/app/texto_resposta.py
// e os de direcao do texto)
const DE_CARONA = /mailto:|\u00ad|[\u200b-\u200f]|[\u202a-\u202e]|[\u2060-\u2069]|\ufeff/gi;
const NENHUMA = -1;

/** O texto digitado ou colado, separado em enderecos inteiros e no que sobra. Le' o que o Outlook copia: "Nome <endereco>"
 *  e varios de uma vez, com ponto e virgula, virgula, tabulacao ou espaco. O nome antes do <endereco> sai; se ele trouxer
 *  outro endereco, os dois contam. Palavra solta num pedaco segura o pedaco inteiro: em "nome sobrenome@orgao" o espaco
 *  pode ser um ponto que faltou, e "sobrenome@orgao" seria o endereco de outra pessoa. */
export function lerEnderecos(texto: string): { inteiros: string[]; sobra: string } {
  const inteiros = new Set<string>();
  const sobras: string[] = [];
  for (const parte of texto.replace(LINK_REPETIDO, "$1").replace(DE_CARONA, "").replace(/"[^"@]*"(?=\s*<)/g, "").split(/[;,\t\r\n]+/)) {
    const palavras = parte.replace(/([^<>]*)<([^<>]*)>/g, (tudo: string, nome: string, e: string) =>
      EMAIL.test(e.trim()) ? `${nome.includes("@") ? nome : ""} ${e} ` : tudo)
      .split(/\s+/).map(p => p.replace(/^['"(<]+|['")>.]+$/g, "").toLowerCase()).filter(Boolean);
    if (palavras.length && palavras.every(p => EMAIL.test(p))) palavras.forEach(p => inteiros.add(p));
    else if (parte.trim()) sobras.push(parte.trim());
  }
  return { inteiros: [...inteiros], sobra: sobras.join("; ") };
}

/** O campo depois de confirmar o texto: o que e' inteiro entra, o que sobra fica escrito, com o aviso. */
function confirmar(valor: string[], texto: string): { valor: string[]; solto: Solto } {
  const { inteiros, sobra } = lerEnderecos(texto);
  const novos = inteiros.filter(e => !valor.includes(e));
  return { valor: novos.length ? [...valor, ...novos] : valor, solto: { texto: inteiros.length || !sobra ? sobra : texto, recusado: sobra !== "" } };
}

/** O e-mail com o texto solto dos campos ja' confirmado. Quem age com o e-mail no clique (Enviar, abrir o catalogo) le'
 *  por aqui: o campo so' se confirma depois do clique (`sair`, abaixo). */
export function recolherSoltos<M extends Record<Campo, string[]>>(m: M, soltos: Soltos): { m: M; soltos: Soltos } {
  let r = { m, soltos };
  for (const c of Object.keys(soltos) as Campo[]) {
    if (!soltos[c].texto.trim()) continue;
    const { valor, solto } = confirmar(m[c], soltos[c].texto);
    r = { m: { ...r.m, [c]: valor }, soltos: { ...r.soltos, [c]: solto } };
  }
  return r;
}

/** `solto` e `aoDigitar`: o texto do campo mora em quem monta o e-mail, que nao envia enquanto sobrar algum. */
export function useDestinatarios({ valor, aoMudar, solto, aoDigitar }: {
  valor: string[]; aoMudar: (v: string[]) => void; solto: Solto; aoDigitar: (s: Solto) => void;
}) {
  const { texto, recusado } = solto;
  const [sugestoes, setSugestoes] = useState<Contato[]>([]);
  const [ativa, setAtiva] = useState(NENHUMA);          // a sugestao escolhida com a seta
  const [busca, setBusca] = useState(0);                // procurar de novo o mesmo texto: a lista fechada volta a abrir
  const saiu = useRef(false);                           // fora do campo a lista nao abre
  const mouse = useRef({ apertado: false, aoSoltar: false });

  useEffect(() => {
    const q = texto.trim();
    if (q.length < 2) { setSugestoes([]); return; }
    let vivo = true;
    const t = setTimeout(() => {
      Promise.resolve().then(() => api<Contato[]>(`/api/correio/contatos?q=${encodeURIComponent(q)}`))
        .then(l => {
          if (!vivo || saiu.current) return;
          setSugestoes((Array.isArray(l) ? l : []).filter(c => !valor.includes(c.email))); setAtiva(NENHUMA);
        })
        .catch(() => { if (vivo) setSugestoes([]); });
    }, 200);
    return () => { vivo = false; clearTimeout(t); };
  }, [texto, valor, busca]);

  const escrever = (t: string) => { saiu.current = false; aoDigitar({ texto: t, recusado: false }); setAtiva(NENHUMA); };
  const escolher = (c: Contato) => {
    const e = c.email.toLowerCase();
    if (!valor.includes(e)) aoMudar([...valor, e]);
    escrever(""); setSugestoes([]);
  };
  const confirmarTexto = () => {
    if (!texto.trim()) return;
    const r = confirmar(valor, texto);
    if (r.valor !== valor) aoMudar(r.valor);
    if (r.solto.texto !== texto) { setSugestoes([]); setAtiva(NENHUMA); }
    aoDigitar(r.solto);
  };
  const teclas = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === "ArrowDown" && !sugestoes.length && texto.trim()) { ev.preventDefault(); setBusca(b => b + 1); }
    else if (ev.key === "ArrowDown" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a + 1) % sugestoes.length); }
    else if (ev.key === "ArrowUp" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a <= 0 ? sugestoes.length : a) - 1); }
    else if (ev.key === "Enter" || ev.key === "Tab" || ev.key === ";" || ev.key === ",") {
      if (!texto.trim()) return;
      const escolhida = sugestoes[ativa];
      // o Tab com texto que nao entra segue para o proximo campo (a saida mostra o aviso): segurar prenderia o teclado aqui
      if (ev.key === "Tab" && !escolhida && lerEnderecos(texto).sobra) return;
      ev.preventDefault();
      if (escolhida) escolher(escolhida);
      else { confirmarTexto(); if (!sugestoes.length) setBusca(b => b + 1); }
    // so' o toque novo tira um destinatario: a tecla segurada para apagar o texto para no campo vazio
    } else if (ev.key === "Backspace" && !ev.repeat && !texto && valor.length) aoMudar(valor.slice(0, -1));
    // preventDefault: sem ele o navegador fecha tambem a janela (<dialog>) em que o e-mail esta'
    else if (ev.key === "Escape" && sugestoes.length) { ev.preventDefault(); ev.stopPropagation(); setSugestoes([]); setAtiva(NENHUMA); }
  };
  // o aviso manda escolher na lista: quem volta ao campo com texto escrito a encontra aberta
  const entrar = () => { if (saiu.current) { saiu.current = false; setBusca(b => b + 1); } };
  // As fichas e o aviso mudam a altura da pagina. Quando o campo perde o foco porque a pessoa apertou o mouse em outro
  // lugar, eles esperam o mouse soltar e o clique chegar: antes disso o botao sairia de baixo do ponteiro.
  const sair = () => {
    saiu.current = true;
    setTimeout(() => { if (saiu.current) setSugestoes([]); }, 150);
    if (mouse.current.apertado) mouse.current.aoSoltar = true;
    else confirmarTexto();
  };
  const confirmarAgora = useRef(confirmarTexto);
  useEffect(() => { confirmarAgora.current = confirmarTexto; });
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const apertar = (ev: MouseEvent) => { if (ev.button === 0) mouse.current.apertado = true; };
    const soltar = () => {
      const esperava = mouse.current.aoSoltar;
      mouse.current = { apertado: false, aoSoltar: false };
      if (esperava) t = setTimeout(() => confirmarAgora.current(), 0);      // depois do clique, que vem logo apos o mouseup
    };
    // arrastar e o menu do botao direito terminam sem mouseup
    const fins = ["mouseup", "dragend", "contextmenu"] as const;
    document.addEventListener("mousedown", apertar, true);
    fins.forEach(f => document.addEventListener(f, soltar, true));
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", apertar, true);
      fins.forEach(f => document.removeEventListener(f, soltar, true));
    };
  }, []);

  const erro = recusado && texto.trim()
    ? `Não entrou como destinatário: ${texto.trim()}. Digite o e-mail inteiro, escolha a pessoa na lista ou apague.` : undefined;
  return { escrever, sugestoes, ativa, escolher, teclas, entrar, sair, erro };
}

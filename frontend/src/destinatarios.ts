import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { api } from "./api";
import { useUmaPorVez } from "./umaPorVez";

// O campo de destinatario dos dois e-mails do sistema (EmailEnvio, no kit, e ComporEmail, na identidade antiga). O que
// a pessoa digitou por inteiro vale; a sugestao so' entra quando ela a escolhe, com a seta ou com o clique. O texto que
// nao e' um e-mail inteiro sai do campo e vira ficha vermelha, com o aviso, e segura o Enviar de quem montou o e-mail:
// se ficasse escrito, o endereco digitado em seguida se juntaria a ele, e o resultado seria o de outra pessoa.

export type Contato = { nome: string | null; email: string };
export type Campo = "para" | "copia" | "cco";
/** O que ainda nao virou destinatario: o `texto` escrito no campo e os `recusados`, que a pessoa confirmou e nao entraram. */
export type Solto = { texto: string; recusados: string[] };
export type Soltos = Record<Campo, Solto>;
const VAZIO: Solto = { texto: "", recusados: [] };
export const NADA_SOLTO: Soltos = { para: VAZIO, copia: VAZIO, cco: VAZIO };
export const campoComSolto = (s: Soltos) => (Object.keys(s) as Campo[]).find(c => s[c].texto.trim() || s[c].recusados.length);
// so' o que um endereco usa: dois-pontos, colchete, aspa curva e o que mais vier grudado na copia nao passam
const EMAIL = /^[a-z0-9_][a-z0-9_&'+-]*(\.[a-z0-9_&'+-]+)*@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
const LINK_REPETIDO = /([^\s<>;,]+)<mailto:\1>/gi;      // "endereco<mailto:endereco>", como o Microsoft 365 escreve em texto
// o que vem na copia sem ninguem ver: o "mailto:" do link e os caracteres sem largura (os de backend/app/texto_resposta.py
// e os de direcao do texto)
const DE_CARONA = /mailto:|[\u200b-\u200f]|[\u202a-\u202e]|[\u2060-\u2069]|\ufeff/gi;
const NENHUMA = -1;
const SEM_LISTA: { de: string; itens: Contato[] } = { de: "", itens: [] };

// a virgula so' separa com um espaco ao lado ou entre dois "Nome <endereco>": colada, pode ser o ponto que faltou
const SEPARADOR = /[;\t\r\n]+|,(?=\s|[^,;<>@]*<)/;

/** O texto digitado ou colado, separado em enderecos inteiros e no que sobra. Le' o que o Outlook copia: "Nome <endereco>"
 *  e varios de uma vez, com ponto e virgula, virgula, tabulacao ou espaco. O nome antes do <endereco> sai; se ele trouxer
 *  outro endereco, os dois contam. Palavra solta num pedaco segura o pedaco inteiro: em "nome sobrenome@orgao" e em
 *  "nome,sobrenome@orgao" pode ter faltado um ponto, e "sobrenome@orgao" seria o endereco de outra pessoa. */
export function lerEnderecos(texto: string): { inteiros: string[]; sobras: string[] } {
  const inteiros = new Set<string>();
  const sobras = new Set<string>();
  const limpo = texto.replace(LINK_REPETIDO, "$1").replace(DE_CARONA, "").replace(/"[^"@]*"(?=\s*<)/g, "").replace(/([\s>]),/g, "$1;");
  for (const parte of limpo.split(SEPARADOR).map(p => p.replace(/^[\s,]+|[\s,]+$/g, ""))) {
    const palavras = parte.replace(/([^<>]*)<([^<>]*)>/g, (tudo: string, nome: string, e: string) =>
      EMAIL.test(e.trim()) ? `${nome.includes("@") ? nome : ""} ${e} ` : tudo)
      .split(/[\s,]+/).map(p => p.replace(/^['"(<]+|['")>.]+$/g, "").toLowerCase()).filter(Boolean);
    if (palavras.length && palavras.every(p => EMAIL.test(p))) palavras.forEach(p => inteiros.add(p));
    else if (parte) sobras.add(parte);
  }
  return { inteiros: [...inteiros], sobras: [...sobras] };
}

/** O campo depois de confirmar o texto: o que e' inteiro entra, o que sobra vira ficha vermelha, e o campo fica vazio. */
function confirmar(valor: string[], { texto, recusados }: Solto): { valor: string[]; solto: Solto } {
  const { inteiros, sobras } = lerEnderecos(texto);
  const novos = inteiros.filter(e => !valor.includes(e));
  return { valor: novos.length ? [...valor, ...novos] : valor, solto: { texto: "", recusados: [...new Set([...recusados, ...sobras])] } };
}

/** O e-mail com o texto solto dos campos ja' confirmado. Quem age com o e-mail no clique (Enviar, abrir o catalogo) le'
 *  por aqui: o campo so' se confirma depois do clique (`sair`, abaixo). */
export function recolherSoltos<M extends Record<Campo, string[]>>(m: M, soltos: Soltos): { m: M; soltos: Soltos } {
  let r = { m, soltos };
  for (const c of Object.keys(soltos) as Campo[]) {
    if (!soltos[c].texto.trim()) continue;
    const { valor, solto } = confirmar(m[c], soltos[c]);
    r = { m: { ...r.m, [c]: valor }, soltos: { ...r.soltos, [c]: solto } };
  }
  return r;
}

/** `solto` e `aoDigitar`: o texto do campo mora em quem monta o e-mail, que nao envia enquanto sobrar algum. */
export function useDestinatarios({ valor, aoMudar, solto, aoDigitar }: {
  valor: string[]; aoMudar: (v: string[]) => void; solto: Solto; aoDigitar: (s: Solto) => void;
}) {
  const { texto, recusados } = solto;
  const entrada = useRef<HTMLInputElement>(null);
  // com o campo vazio, a lista e' a do ultimo texto recusado: escolher nela poe a pessoa no lugar dele
  const procura = texto.trim() || (recusados.at(-1) ?? "");
  const [lista, setLista] = useState<{ de: string; itens: Contato[] }>(SEM_LISTA);
  const sugestoes = lista.itens;
  const [ativa, setAtiva] = useState(NENHUMA);          // a sugestao escolhida com a seta
  const [busca, setBusca] = useState(0);                // procurar de novo o mesmo texto: a lista fechada volta a abrir
  const saiu = useRef(false);                           // fora do campo a lista nao abre
  const mouse = useRef({ apertado: false, aoSoltar: false });
  const jaInteiro = useRef("");                         // o texto, ja' inteiro, que ficou escrito na troca de janela

  useEffect(() => {
    if (procura.length < 2) { setLista(SEM_LISTA); return; }
    let vivo = true;
    const t = setTimeout(() => {
      Promise.resolve().then(() => api<Contato[]>(`/api/correio/contatos?q=${encodeURIComponent(procura)}`))
        .then(l => {
          if (!vivo || saiu.current) return;
          setLista({ de: procura, itens: (Array.isArray(l) ? l : []).filter(c => !valor.includes(c.email)) }); setAtiva(NENHUMA);
        })
        .catch(() => { if (vivo) setLista(SEM_LISTA); });
    }, 200);
    return () => { vivo = false; clearTimeout(t); };
  }, [procura, valor, busca]);

  const fechar = () => { setLista(SEM_LISTA); setAtiva(NENHUMA); };
  const escrever = (t: string) => {
    const antes = jaInteiro.current, resto = antes && t.startsWith(antes) ? t.slice(antes.length) : "";
    jaInteiro.current = "";
    saiu.current = false;
    setAtiva(NENHUMA);
    // voltou de outra janela e comecou outra palavra atras do endereco inteiro: e' o proximo destinatario. O ponto, o
    // hifen e a arroba continuam o mesmo endereco
    if (!/^[^\s.,;@-]/.test(resto)) { aoDigitar({ texto: t, recusados }); return; }
    const r = confirmar(valor, { texto: antes, recusados });
    if (r.valor !== valor) aoMudar(r.valor);
    aoDigitar({ texto: resto, recusados: r.solto.recusados });
  };
  const escolher = (c: Contato) => {
    const e = c.email.toLowerCase();
    if (!valor.includes(e)) aoMudar([...valor, e]);
    saiu.current = false;
    aoDigitar({ texto: "", recusados: texto.trim() ? recusados : recusados.filter(r => r !== lista.de) });
    fechar();
  };
  const confirmarTexto = () => {
    if (!texto.trim()) return;
    const r = confirmar(valor, solto);
    if (r.valor !== valor) aoMudar(r.valor);
    if (r.solto.recusados.at(-1) !== procura) fechar();
    aoDigitar(r.solto);
  };
  // tirado um, o do lado vem para debaixo do mouse: o segundo clique o levaria junto
  const umaPorVez = useUmaPorVez();
  const tirar = (e: string) => umaPorVez(() => aoMudar(valor.filter(x => x !== e)));
  const tirarRecusado = (r: string) => umaPorVez(() => aoDigitar({ texto, recusados: recusados.filter(x => x !== r) }));
  /** O texto recusado volta ao campo para a pessoa corrigir; o que estava escrito se confirma antes. */
  const corrigir = (r: string) => {
    const antes = confirmar(valor, solto);
    if (antes.valor !== valor) aoMudar(antes.valor);
    aoDigitar({ texto: r, recusados: antes.solto.recusados.filter(x => x !== r) });
    entrada.current?.focus();
  };
  const teclas = (ev: KeyboardEvent<HTMLInputElement>) => {
    const escolhida = sugestoes[ativa];
    if (ev.key === "ArrowDown" && !sugestoes.length && procura) { ev.preventDefault(); setBusca(b => b + 1); }
    else if (ev.key === "ArrowDown" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a + 1) % sugestoes.length); }
    else if (ev.key === "ArrowUp" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a <= 0 ? sugestoes.length : a) - 1); }
    else if (escolhida && ["Enter", "Tab", ";", ","].includes(ev.key)) { ev.preventDefault(); escolher(escolhida); }
    else if (ev.key === "Enter" && texto.trim()) { ev.preventDefault(); confirmarTexto(); }
    // as outras teclas que separam so' confirmam o texto inteiro. Com texto que nao entra, o Tab segue para o proximo campo
    // (a saida o confirma), e o ponto e virgula e o espaco ficam escritos, para o texto se ler por inteiro. A virgula pode
    // ser o ponto que faltou ("orgao.mt,gov.br"), menos depois do .br, que nada continua
    else if (texto.trim() && (ev.key === "Tab" || ev.key === ";" || (ev.key === " " && texto.endsWith(","))
      || (ev.key === "," && /\.br$/i.test(texto.trim())))) {
      if (!lerEnderecos(texto).sobras.length) { ev.preventDefault(); confirmarTexto(); }
    // so' o toque novo tira um destinatario: a tecla segurada para apagar o texto para no campo vazio
    } else if (ev.key === "Backspace" && !ev.repeat && !texto && recusados.length) { ev.preventDefault(); corrigir(recusados[recusados.length - 1]); }
    else if (ev.key === "Backspace" && !ev.repeat && !texto && valor.length) aoMudar(valor.slice(0, -1));
    // preventDefault: sem ele o navegador fecha tambem a janela (<dialog>) em que o e-mail esta'
    else if (ev.key === "Escape" && sugestoes.length) { ev.preventDefault(); ev.stopPropagation(); fechar(); }
  };
  // O endereco inteiro colado junto do que ja' estava escrito fica separado por um espaco, como se a pessoa o digitasse:
  // "mar" e "silva@orgao" nao viram "marsilva@orgao", e a palavra solta segura os dois para ela conferir. Atras de outro
  // endereco inteiro, o ponto e virgula: sao dois destinatarios. O resto de um endereco ("@orgao") cola normalmente.
  const colar = (ev: ClipboardEvent<HTMLInputElement>) => {
    const colado = ev.clipboardData.getData("text").replace(/[\r\n]+/g, " ");      // como o navegador faz ao colar num campo de uma linha
    if (!lerEnderecos(colado).inteiros.length) return;
    const antes = texto.slice(0, ev.currentTarget.selectionStart ?? undefined), depois = texto.slice(ev.currentTarget.selectionEnd ?? texto.length);
    if (!antes.trim() && !depois.trim()) return;
    ev.preventDefault();
    const separa = lerEnderecos(antes).sobras.length ? " " : "; ";
    escrever(antes.replace(/[^\s,;]$/, `$&${separa}`) + colado + depois.replace(/^[^\s,;]/, " $&"));
  };
  // quem volta ao campo com texto que nao entrou encontra a lista dele aberta
  const entrar = () => { if (saiu.current) { saiu.current = false; setBusca(b => b + 1); } };
  // As fichas e o aviso mudam a altura da pagina. Quando o campo perde o foco porque a pessoa apertou o mouse em outro
  // lugar, eles esperam o mouse soltar e o clique chegar: antes disso o botao sairia de baixo do ponteiro.
  const sair = () => {
    // foi a janela que perdeu o foco, e o cursor continua no campo: a pessoa foi conferir o endereco em outro programa e
    // volta para terminar de escrever, ou, com ele inteiro, para o proximo (`escrever`)
    if (document.activeElement === entrada.current) {
      jaInteiro.current = texto.trim() && !lerEnderecos(texto).sobras.length ? texto : "";
      return;
    }
    saiu.current = true;
    setTimeout(() => { if (saiu.current) fechar(); }, 150);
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
      // depois do clique, que vem logo apos o mouseup; se ele devolveu o foco ao campo, a pessoa continua escrevendo
      if (esperava) t = setTimeout(() => { if (saiu.current) confirmarAgora.current(); }, 0);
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

  const erro = recusados.length
    ? `Não entrou como destinatário: ${recusados.join("; ")}. Clique na etiqueta vermelha para corrigir ou no X para tirar.` : undefined;
  return { entrada, escrever, sugestoes, ativa, escolher, teclas, colar, entrar, sair, corrigir, tirar, tirarRecusado, erro };
}

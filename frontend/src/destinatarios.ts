import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";

// O campo de destinatario dos dois e-mails do sistema (EmailEnvio, no kit, e ComporEmail, na identidade antiga). O que
// a pessoa digitou por inteiro vale; a sugestao so' entra quando ela a escolhe, com a seta ou com o clique. O texto que
// nao e' um e-mail inteiro fica no campo, com o aviso do que fazer, e segura o Enviar de quem montou o e-mail.

export type Contato = { nome: string | null; email: string };
// so' o que um endereco usa: dois-pontos, colchete, aspa curva e o que mais vier grudado na copia nao passam
const EMAIL = /^[a-z0-9_][a-z0-9_&'+-]*(\.[a-z0-9_&'+-]+)*@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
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
  for (const parte of texto.replace(DE_CARONA, "").replace(/"[^"@]*"(?=\s*<)/g, "").split(/[;,\t\r\n]+/)) {
    const palavras = parte.replace(/([^<>]*)<([^<>]*)>/g, (tudo: string, nome: string, e: string) =>
      EMAIL.test(e.trim()) ? `${nome.includes("@") ? nome : ""} ${e} ` : tudo)
      .split(/\s+/).map(p => p.replace(/^['"(<]+|['")>.]+$/g, "").toLowerCase()).filter(Boolean);
    if (palavras.length && palavras.every(p => EMAIL.test(p))) palavras.forEach(p => inteiros.add(p));
    else if (parte.trim()) sobras.push(parte.trim());
  }
  return { inteiros: [...inteiros], sobra: sobras.join("; ") };
}

/** `texto` e `aoDigitar`: o que esta' escrito no campo e ainda nao virou destinatario mora em quem monta o e-mail, que
 *  nao envia enquanto sobrar algum. */
export function useDestinatarios({ valor, aoMudar, texto, aoDigitar }: {
  valor: string[]; aoMudar: (v: string[]) => void; texto: string; aoDigitar: (t: string) => void;
}) {
  const [sugestoes, setSugestoes] = useState<Contato[]>([]);
  const [ativa, setAtiva] = useState(NENHUMA);          // a sugestao escolhida com a seta
  const [recusado, setRecusado] = useState(false);      // a pessoa confirmou o texto e ele nao entrou
  const saiu = useRef(false);                           // fora do campo a lista nao abre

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
  }, [texto, valor]);

  const escrever = (t: string) => { saiu.current = false; aoDigitar(t); setAtiva(NENHUMA); setRecusado(false); };
  const adicionar = (emails: string[], sobra = "") => {
    const novos = emails.filter(e => !valor.includes(e));
    if (novos.length) aoMudar([...valor, ...novos]);
    escrever(sobra); setSugestoes([]);
  };
  const escolher = (c: Contato) => adicionar([c.email.toLowerCase()]);
  const confirmarTexto = () => {
    const { inteiros, sobra } = lerEnderecos(texto);
    if (inteiros.length || !sobra) adicionar(inteiros, sobra);
    setRecusado(sobra !== "");
  };
  const teclas = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === "ArrowDown" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a + 1) % sugestoes.length); }
    else if (ev.key === "ArrowUp" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a <= 0 ? sugestoes.length : a) - 1); }
    else if (ev.key === "Enter" || ev.key === "Tab" || ev.key === ";" || ev.key === ",") {
      if (!texto.trim()) return;
      const escolhida = sugestoes[ativa];
      // o Tab com texto que nao entra segue para o proximo campo (a saida mostra o aviso): segurar prenderia o teclado aqui
      if (ev.key === "Tab" && !escolhida && lerEnderecos(texto).sobra) return;
      ev.preventDefault();
      if (escolhida) escolher(escolhida);
      else confirmarTexto();
    } else if (ev.key === "Backspace" && !texto && valor.length) aoMudar(valor.slice(0, -1));
    else if (ev.key === "Escape" && sugestoes.length) { ev.stopPropagation(); setSugestoes([]); setAtiva(NENHUMA); }
  };
  const sair = () => {
    if (texto.trim()) confirmarTexto();
    saiu.current = true;
    setTimeout(() => { if (saiu.current) setSugestoes([]); }, 150);
  };

  const erro = recusado && texto.trim()
    ? `Não entrou como destinatário: ${texto.trim()}. Digite o e-mail inteiro, escolha a pessoa na lista ou apague.` : undefined;
  return { escrever, sugestoes, ativa, escolher, teclas, sair, erro };
}

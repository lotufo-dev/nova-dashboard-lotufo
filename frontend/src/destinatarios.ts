import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";

// O campo de destinatario dos dois e-mails do sistema (EmailEnvio, no kit, e ComporEmail, na identidade antiga). O que
// a pessoa digitou por inteiro vale; a sugestao so' entra quando ela a escolhe, com a seta ou com o clique. O texto que
// nao e' um e-mail inteiro fica no campo, com o aviso do que fazer.

export type Contato = { nome: string | null; email: string };
const EMAIL = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]{2,}$/;
const NENHUMA = -1;

export function useDestinatarios(valor: string[], aoMudar: (v: string[]) => void) {
  const [texto, setTexto] = useState("");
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

  const escrever = (t: string) => { saiu.current = false; setTexto(t); setAtiva(NENHUMA); setRecusado(false); };
  const adicionar = (email: string) => {
    const e = email.trim().toLowerCase();
    if (!valor.includes(e)) aoMudar([...valor, e]);
    escrever(""); setSugestoes([]);
  };
  const confirmarTexto = () => {
    if (EMAIL.test(texto.trim())) adicionar(texto);
    else setRecusado(true);
  };
  const teclas = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === "ArrowDown" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a + 1) % sugestoes.length); }
    else if (ev.key === "ArrowUp" && sugestoes.length) { ev.preventDefault(); setAtiva(a => (a <= 0 ? sugestoes.length : a) - 1); }
    else if (ev.key === "Enter" || ev.key === "Tab" || ev.key === ";" || ev.key === ",") {
      if (!texto.trim()) return;
      const escolhida = sugestoes[ativa];
      // o Tab com texto que nao entra segue para o proximo campo (a saida mostra o aviso): segurar prenderia o teclado aqui
      if (ev.key === "Tab" && !escolhida && !EMAIL.test(texto.trim())) return;
      ev.preventDefault();
      if (escolhida) adicionar(escolhida.email);
      else confirmarTexto();
    } else if (ev.key === "Backspace" && !texto && valor.length) aoMudar(valor.slice(0, -1));
    else if (ev.key === "Escape" && sugestoes.length) { ev.stopPropagation(); setSugestoes([]); setAtiva(NENHUMA); }
  };
  const sair = () => {
    if (texto.trim()) confirmarTexto();
    saiu.current = true;
    setTimeout(() => { if (saiu.current) setSugestoes([]); }, 150);
  };

  const erro = recusado
    ? `Não entrou como destinatário: ${texto.trim()}. Digite o e-mail inteiro, escolha a pessoa na lista ou apague.` : undefined;
  return { texto, escrever, sugestoes, ativa, adicionar, teclas, sair, erro };
}

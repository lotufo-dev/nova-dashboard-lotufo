import { useCallback, useEffect, useRef, useState } from "react";
import { conferir } from "./velocidade";

// A MEMORIA DAS LISTAS: a ultima resposta de cada tela de lista fica nesta aba. A tela abre com ela, faz ao servidor a
// mesma pergunta de sempre e troca o que mudou; voltar a' lista deixa de passar pelo esqueleto. So' as listas (LISTAS): a
// pagina da obra e a da medicao, onde se age, continuam esperando o servidor.
//
// As regras que impedem numero velho de passar por novo:
// - vale MEMORIA_MS e morre com a aba (nada vai para o disco do navegador);
// - toda gravacao apaga tudo, antes de sair e depois de voltar, de' certo ou nao (api.ts); a resposta pedida antes dela e
//   chegada depois nao entra;
// - trocar de pessoa, sair e 401 apagam tudo;
// - a conferencia que falha apaga a resposta daquele endereco: a tela mostra a falha como quando abre sem memoria.
const MEMORIA_MS = 5 * 60_000;

/** Os enderecos que as telas de lista leem, sem o recorte (?competencia= do Mes, ?obra= do Em aberto). O /api/siga?obra= nao
 *  entra: e' da pagina da obra. */
const LISTAS = new Set([
  "/api/medicoes/lista", "/api/medicoes/mes", "/api/medicoes/12-meses",
  "/api/contratos", "/api/diretoria",
  "/api/inicio/painel", "/api/inicio?vencimentos=1", "/api/siga/a-conferir",
  "/api/siga", "/api/a-receber", "/api/fechamento", "/api/documentos",
]);
const RECORTE = /^(\/api\/medicoes\/mes)\?competencia=[\w-]+$|^(\/api\/a-receber)\?obra=[\w-]+$/;
export const ehDeLista = (caminho: string) => LISTAS.has(caminho.replace(RECORTE, "$1$2"));

/** As gravacoes que a tela faz sozinha e nao mudam lista nenhuma. A leitura das respostas do orgao apaga so' quando traz
 *  novidade (respostasOrgao.ts); a medida de velocidade (/api/velocidade) nem passa por `pedir`. */
const SOZINHAS = new Set(["/api/inicio/janela-do-dia", "/api/correio/respostas/ler"]);
export const mudaListas = (caminho: string, metodo = "GET") => !/^(GET|HEAD)$/i.test(metodo) && !SOZINHAS.has(caminho);

type Guardada = { texto: string; dados: unknown; quando: number };
const guardadas = new Map<string, Guardada>();
let vez = 0;            // soma a cada `esquecer`: a resposta pedida numa vez anterior nao entra

/** Apaga tudo o que a aba lembrava das listas. */
export function esquecer() { vez += 1; guardadas.clear(); }

/** A ultima resposta deste endereco nesta aba; nada, se passou do prazo ou foi apagada. */
export function lembrar<T>(caminho: string | null): T | undefined {
  const g = caminho === null ? undefined : guardadas.get(caminho);
  return g && Date.now() - g.quando < MEMORIA_MS ? g.dados as T : undefined;
}

/** Le um endereco de lista e guarda a resposta. A que veio igual a' de antes devolve o MESMO objeto: a tela que ja' o
 *  mostra nao se redesenha, e o texto nem e' lido de novo. Quem recebe a resposta nao mexe nela (copia antes de ordenar). */
export async function lerLista<T>(caminho: string, ler: () => Promise<Response>): Promise<T> {
  const minha = vez;
  try {
    const texto = await (await ler()).text();
    const antes = guardadas.get(caminho);
    const nova: Guardada = { texto, dados: antes?.texto === texto ? antes.dados : JSON.parse(texto), quando: Date.now() };
    if (minha === vez) {
      guardadas.set(caminho, nova);
      setTimeout(() => { if (guardadas.get(caminho) === nova) guardadas.delete(caminho); }, MEMORIA_MS);   // a vencida nao ocupa memoria
    }
    return nova.dados as T;
  } catch (e) {
    guardadas.delete(caminho);
    throw e;
  }
}

/** A lista que abriu com a resposta de antes, enquanto a conferencia nao chega. Passada a espera do esqueleto
 *  (--k-espera-esqueleto), o cinza de "relendo" do kit; passado 1 s, a moldura escreve "Conferindo…" (Moldura.tsx). O cinza
 *  vai direto no atributo dos blocos, como a marca que desliza (movimentoQueOrienta.ts): a tabela grande nao se redesenha
 *  para mudar de cor. Com mais de uma conferencia no ar, sai com a ultima. */
const ESPERA_MS = 300;
const DEMORA_MS = 1_000;
type Conferencia = { demorou: boolean };
const noAr = new Set<Conferencia>();          // as da tela aberta: ao sair, ela leva as suas
const ouvintes = new Set<() => void>();
const avisar = () => { for (const f of [...ouvintes]) f(); };

/** Ha' conferencia no ar? Com `demorada`, so' a que ja' passou de 1 s. Quem usa e' uma peca pequena (o aviso, o botao de
 *  exportar): a tabela nao se redesenha com ela. O fim entra no mesmo desenho da resposta que chegou. */
export function useConferindo(demorada = false): boolean {
  const [ha, setHa] = useState(false);
  useEffect(() => {
    const ver = () => setHa([...noAr].some(c => c.demorou || !demorada));
    ver();
    ouvintes.add(ver);
    return () => { ouvintes.delete(ver); };
  }, [demorada]);
  return ha;
}

/** Faz a conferencia (`ler`, que sai na hora) e a acompanha ate' o fim. Devolve o encerramento: quem troca de endereco no
 *  meio (o Mes, de competencia) nao espera mais pela resposta do anterior. */
export type Vigiar = (ler: () => Promise<unknown>) => () => void;
export function useRelendo(): [bloco: (el: HTMLElement | null) => void, vigiar: Vigiar] {
  const blocos = useRef(new Set<HTMLElement>());
  const demoradas = useRef(0);
  const encerrar = useRef(new Set<() => void>());
  const bloco = useCallback((el: HTMLElement | null) => { if (el) blocos.current.add(el); }, []);
  const vigiar = useCallback((ler: () => Promise<unknown>) => {
    const mudar = (n: 1 | -1) => {
      demoradas.current += n;
      for (const el of blocos.current) {
        if (demoradas.current > 0) { el.setAttribute("data-estado", "relendo"); el.setAttribute("aria-busy", "true"); }
        else { el.removeAttribute("data-estado"); el.removeAttribute("aria-busy"); }
      }
    };
    const esta: Conferencia = { demorou: false };
    let cinza = false;
    noAr.add(esta);
    avisar();
    const espera = setTimeout(() => { cinza = true; mudar(1); }, ESPERA_MS);
    const demora = setTimeout(() => { esta.demorou = true; avisar(); }, DEMORA_MS);
    const fim = () => {
      if (!encerrar.current.delete(fim)) return;
      clearTimeout(espera);
      clearTimeout(demora);
      if (cinza) mudar(-1);
      noAr.delete(esta);
      avisar();
    };
    encerrar.current.add(fim);
    conferir(ler).then(fim, fim);
    return fim;
  }, []);
  useEffect(() => { const minhas = encerrar.current; return () => { for (const fim of [...minhas]) fim(); }; }, []);
  return [bloco, vigiar];
}

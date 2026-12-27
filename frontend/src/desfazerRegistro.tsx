import { useEffect, useRef, useState } from "react";
import { ApiErro, comPontoFinal, mensagemDeErro } from "./api";
import { IconeKit } from "./iconesKit";
import type { Mensagem } from "./mensagemFlutuante";
import { useNaVista } from "./naVista";
import { TentarNovamente } from "./pecasKit";

// O Desfazer que falhou (docs/adr/0025): a mensagem flutuante ja' foi embora, entao a falha aparece no passo; se a pessoa ja'
// saiu dele, ou abriu uma janela por cima, numa mensagem no canto que diz de que registro se trata e fica ate' ser lida (o
// silencio seria entendido como feito). A recusa do servidor (passou o prazo, algo aconteceu depois) e' definitiva; a falta
// de resposta nao: a rede piscou, e ele pode ate' ter desfeito. A tela so' nega depois de conferir; sem conseguir, diz que
// nao sabe.

/** Tentar de novo o Desfazer sem resposta: vale para a `frase` que o trouxe, `ate` o prazo do servidor (ms). */
export type TentarDesfazer = { frase: string; ate: number; agora: () => Promise<void> };

export type Desfazer = {
  pedir: () => Promise<unknown>;
  /** Le o servidor e diz se o registro ja' esta' desfeito (a resposta e' que se perdeu). */
  jaDesfeito: () => Promise<boolean>;
  /** O prazo do servidor (ms). */
  ate: number;
  /** O objeto da frase, com o artigo ("o registro do envio", "a remoção do anexo"). */
  oQue: string;
  /** De que se trata, para quem ja' saiu do passo ("Obra de Exemplo, 3ª medição"). */
  onde: string;
  /** A medicao do registro (a pagina dela, reaberta, le de novo); `null` quando nao e' de uma medicao (o anexo do oficio). */
  medicaoId: number | null;
  feito: Mensagem;
  mostrar: (m: Mensagem) => void;
  /** Tira do canto a mensagem da `chave` (useRetirarMensagem). */
  retirar: (chave: string) => void;
  /** Os dois agem no passo (ou na pagina dele) e devolvem `false` se nenhum dos dois esta' mais na tela. */
  aoDesfazer: () => boolean;
  aoFalhar: (frase: string, tentar?: TentarDesfazer) => boolean;
};

/** Desfeito pela mensagem do canto, com o passo de origem fora da tela. O aviso diz de qual medicao e' o registro: a pagina
 *  aberta agora le de novo o que e' dela, e a de outra medicao, onde a pessoa pode estar preenchendo, fica como esta'. */
const DESFEITO = "dash:desfeito";
export function useAoDesfazerDeFora(reler: (medicaoId: number | null) => void) {
  const atual = useRef(reler);
  useEffect(() => { atual.current = reler; });
  useEffect(() => {
    const ouvir = (ev: Event) => atual.current((ev as CustomEvent<number | null>).detail);
    document.addEventListener(DESFEITO, ouvir);
    return () => document.removeEventListener(DESFEITO, ouvir);
  }, []);
}

const chaveDe = (o: Desfazer) => `desfazer-${o.oQue}-${o.onde}`;
const desfazendo = (o: Desfazer): Mensagem => ({ titulo: "Desfazendo…", texto: o.onde, tom: "info", permanente: true, chave: chaveDe(o) });

export function desfazerRegistro(o: Desfazer): Promise<void> {
  o.mostrar(desfazendo(o));       // a mensagem com o botao saiu no clique, e o servidor pode demorar
  return tentar(o, false);
}

/** `semResposta`: um pedido anterior ficou sem resposta, e o servidor pode ter desfeito. Ai' a recusa ("ja' foi desfeito")
 *  tambem se confere, e passado o prazo so' se confere, sem pedir de novo. */
async function tentar(o: Desfazer, semResposta: boolean): Promise<void> {
  const chave = chaveDe(o);
  let motivo = "O prazo para desfazer passou.", recusou = true;
  if (!semResposta || Date.now() < o.ate) {
    let erro: unknown = null;
    try { await o.pedir(); } catch (e) { erro = e ?? new Error("sem motivo"); }
    if (erro === null) { feito(); return; }
    motivo = comPontoFinal(mensagemDeErro(erro));
    recusou = erro instanceof ApiErro && erro.status > 0 && erro.status < 500;
    if (recusou && !semResposta) { falhou(mensagemDeErro(erro), false); return; }
  }
  const desfeito = await o.jaDesfeito().catch(() => null);
  if (desfeito) { feito(); return; }
  if (desfeito === null) { falhou(null, true); return; }
  falhou(recusou ? motivo : `Não foi possível desfazer ${o.oQue}. ${motivo}`, !recusou);

  function feito() {
    if (!o.aoDesfazer()) document.dispatchEvent(new CustomEvent(DESFEITO, { detail: o.medicaoId }));
    o.mostrar({ ...o.feito, chave });
  }
  /** `frase` nula: nao deu para saber se o servidor desfez. */
  function falhou(frase: string | null, outraChance: boolean) {
    const naoSei = `Não dá para saber se ${o.oQue} foi ${o.oQue.startsWith("a ") ? "desfeita" : "desfeito"}`;
    const dita = frase ?? `O servidor não respondeu. ${naoSei}.`;
    const outra = outraChance ? { frase: dita, ate: frase === null ? Infinity : o.ate, agora: () => tentar(o, true) } : undefined;
    // com uma janela aberta o passo esta' atras do veu dela, e fecha-la apaga a recusa da pagina: a falha fica no canto
    const coberto = !!document.querySelector("dialog[open]");
    if (!coberto && (outra ? o.aoFalhar(dita, outra) : o.aoFalhar(dita))) { o.retirar(chave); return; }
    o.mostrar({ titulo: frase === null ? naoSei : `Não foi possível desfazer ${o.oQue}`,
      texto: `${o.onde}. ${frase === null ? "O servidor não respondeu." : motivo}`, tom: "alerta", permanente: true, chave,
      acao: outra && { rotulo: "Tentar novamente", aoClicar: () => {
        o.mostrar(desfazendo(o));
        void outra.agora();
      } } });
  }
}

/** A falha do Desfazer no passo, com o "Tentar novamente" enquanto o servidor aceitar. Vem para a vista ao nascer: quem
 *  clicou na mensagem do canto pode estar com a pagina rolada. */
export function RecusaDoDesfazer({ frase, tentar }: { frase: string; tentar: TentarDesfazer | null }) {
  const caixa = useRef<HTMLDivElement>(null);
  const [tentando, setTentando] = useState(false);
  const deste = tentar?.frase === frase ? tentar : null;
  const [agora, setAgora] = useState(() => Date.now());
  useNaVista(deste ?? frase, () => caixa.current);
  useEffect(() => {
    if (!deste) return;
    setAgora(Date.now());
    if (!Number.isFinite(deste.ate)) return;       // sem saber se desfez, conferir vale depois do prazo tambem
    const t = setTimeout(() => setAgora(Date.now()), Math.max(0, deste.ate - Date.now()));
    return () => clearTimeout(t);
  }, [deste]);
  const naTela = useRef(true);
  useEffect(() => { naTela.current = true; return () => { naTela.current = false; }; }, []);
  return (
    <div ref={caixa} className="k-aviso k-aviso--ruim medicao-recusa" role="alert">
      <IconeKit nome="octo" className="k-aviso__icone" />
      <p className="k-aviso__texto">{frase}</p>
      {deste && (tentando || agora < deste.ate) && (
        <div className="k-aviso__acoes">
          <TentarNovamente tentando={tentando} aoTentar={() => {
            setTentando(true);
            void deste.agora().finally(() => { if (naTela.current) setTentando(false); });
          }} />
        </div>
      )}
    </div>
  );
}

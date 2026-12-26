import { useEffect, useRef, useState } from "react";
import { ApiErro, comPontoFinal, mensagemDeErro } from "./api";
import { IconeKit } from "./iconesKit";
import { useNaVista } from "./naVista";
import { TentarNovamente } from "./pecasKit";

// O Desfazer que falhou (docs/adr/0025): a mensagem flutuante ja' foi embora, entao a falha aparece no passo. A recusa do
// servidor (passou o prazo, algo aconteceu depois) e' definitiva; a falta de resposta nao: a rede piscou, e o servidor
// ainda aceita ate' o prazo. Nesse caso a tela confere se ele chegou a desfazer e, se nao, oferece tentar de novo.

/** Tentar de novo o Desfazer sem resposta: vale para a `frase` que o trouxe, `ate` o prazo do servidor (ms). */
export type TentarDesfazer = { frase: string; ate: number; agora: () => Promise<void> };

/** Pede o Desfazer. `oQue`: o objeto da frase ("o registro do envio"). `jaDesfeito`: le o servidor e diz se ele desfez (a
 *  resposta e' que se perdeu); sem ele, ou se a leitura tambem falhar, nao se afirma nada. `ate`: o prazo do servidor. */
export async function desfazerRegistro(o: {
  pedir: () => Promise<unknown>; jaDesfeito?: () => Promise<boolean>; ate: number; oQue: string;
  aoDesfazer: () => void; aoFalhar: (frase: string, tentar?: TentarDesfazer) => void;
}): Promise<void> {
  try {
    await o.pedir();
  } catch (e) {
    if (e instanceof ApiErro && e.status > 0 && e.status < 500) { o.aoFalhar(mensagemDeErro(e)); return; }
    if (await (o.jaDesfeito?.() ?? Promise.resolve(false)).catch(() => false)) { o.aoDesfazer(); return; }
    const frase = `Não foi possível desfazer ${o.oQue}. ${comPontoFinal(mensagemDeErro(e))}`;
    o.aoFalhar(frase, { frase, ate: o.ate, agora: () => desfazerRegistro(o) });
    return;
  }
  o.aoDesfazer();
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

import { useEffect, useState } from "react";
import { Falha } from "./pecasKit";

export const TENTA_DE_NOVO_MS = 5_000;

/** Nada para desenhar porque o servidor nao respondeu: o motivo, "Tentar novamente", e uma tentativa sozinha a cada 5 s, para a tela voltar
 *  quando ele voltar. A tentativa sozinha nao mexe no botao. `tentar` tem de ser estavel (um `useCallback` ou uma funcao do modulo). */
export default function SemServidor({ titulo, motivo, tentar }: { titulo: string; motivo: string; tentar: () => Promise<unknown> }) {
  const [tentando, setTentando] = useState(false);
  useEffect(() => {
    let relogio: ReturnType<typeof setTimeout> | undefined;
    let vivo = true;
    const marcar = () => { relogio = setTimeout(() => { void tentar().finally(() => { if (vivo) marcar(); }); }, TENTA_DE_NOVO_MS); };
    marcar();
    return () => { vivo = false; clearTimeout(relogio); };
  }, [tentar]);
  const aMao = () => { setTentando(true); void tentar().finally(() => setTentando(false)); };
  return <Falha variante="corpo" titulo={titulo} tentando={tentando} aoTentar={aMao}>{motivo}</Falha>;
}

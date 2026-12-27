import { useEffect, useState } from "react";
import { api } from "./api";
import { Aviso } from "./pecasKit";

/** O nº digitado como sai na carta e onde ele já foi usado (aviso, não trava). */
export type NumeroDaCarta = { numero_oficio: string; na_carta: string; usos: string[] };

/** Pergunta ao servidor pelo nº enquanto a pessoa digita. `rota`: o endereço, já com o nº; null sem o que perguntar. A
 *  resposta vale só para o nº de agora: trocado o campo, a de antes sai na hora. */
export function useNumeroDaCarta(rota: string | null): NumeroDaCarta | null {
  const [lido, setLido] = useState<{ rota: string; numero: NumeroDaCarta } | null>(null);
  useEffect(() => {
    if (!rota) return;
    let vivo = true;
    const t = setTimeout(() => {
      api<NumeroDaCarta>(rota)
        .then(x => { if (vivo) setLido(x && typeof x.na_carta === "string" ? { rota, numero: x } : null); })
        .catch(() => { if (vivo) setLido(null); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [rota]);
  return rota && lido?.rota === rota ? lido.numero : null;
}

/** "Nº CT/404/EX/2026 já usado", com onde. */
export function AvisoNumeroUsado({ numero }: { numero: NumeroDaCarta | null }) {
  if (!numero || numero.usos.length === 0) return null;
  return <Aviso tom="alerta" papel="status" titulo={`Nº ${numero.na_carta} já usado`}>{numero.usos.join("; ")}</Aviso>;
}

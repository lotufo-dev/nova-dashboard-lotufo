// Issue #1018: o andamento do e-mail que esta' saindo (anexo N de M), lido do servidor a cada segundo. O pedido que
// envia segue no servidor mesmo que a aba recarregue; a reserva do envio impede o segundo e-mail.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api, ApiErro } from "./api";
import { fmtTamanho } from "./formato";

export type Andamento = {
  fase: "lendo" | "anexos" | "enviando" | "registrando";
  anexo: number; anexos: number; nome: string | null; enviados: number; total: number; segundos: number;
};
export type LeituraAndamento = { andamento: Andamento | null; enviado: boolean; envio_reservado_em: string | null };

export const LER_ANDAMENTO_MS = 1000;

/** A frase do passo: "Subindo anexo 5 de 7: assinados.zip". */
export function fraseDoAndamento(a: Andamento | null): string {
  if (!a || a.fase === "lendo") return "Preparando os anexos…";
  if (a.fase === "anexos") return `Subindo anexo ${a.anexo} de ${a.anexos}${a.nome ? `: ${a.nome}` : ""}`;
  if (a.fase === "enviando") return "Enviando o e-mail…";
  return "E-mail enviado. Registrando o envio…";
}

/** Le o andamento enquanto `ativo`; a cada leitura sem pedido enviando, chama `aoAcabar` (quem chamou desliga). */
export function useAndamento(pid: number | null, ativo: boolean, aoAcabar?: (l: LeituraAndamento) => void): Andamento | null {
  const [andamento, setAndamento] = useState<Andamento | null>(null);
  const acabar = useRef(aoAcabar);
  useEffect(() => { acabar.current = aoAcabar; });
  useEffect(() => {
    if (!ativo || pid === null) return;
    let vivo = true;
    let espera: ReturnType<typeof setTimeout>;
    const ler = () => {
      api<LeituraAndamento>(`/api/notas/envio/${pid}/andamento`)
        .then(l => {
          if (!vivo) return;
          // sem andamento (o pedido ainda nao comecou ou ja' acabou) a leitura segue ate' quem chamou desligar
          setAndamento(a => l.andamento ?? a);
          if (l.andamento === null) acabar.current?.(l);
          espera = setTimeout(ler, LER_ANDAMENTO_MS);
        })
        // leitura que falha (rede, servidor ocupado) nao para o envio: tenta de novo; recusa que nao passa (protocolo que
        // sumiu, perfil sem acesso) para de ler
        .catch(x => {
          if (!vivo || (x instanceof ApiErro && x.status >= 400 && x.status < 500 && x.status !== 409 && x.status !== 429)) return;
          espera = setTimeout(ler, LER_ANDAMENTO_MS);
        });
    };
    espera = setTimeout(ler, LER_ANDAMENTO_MS);
    return () => { vivo = false; clearTimeout(espera); setAndamento(null); };
  }, [pid, ativo]);
  return ativo ? andamento : null;
}

/** Leituras seguidas sem resposta antes de desistir de saber: o servidor continua fora. */
const FALHAS_DA_QUEDA = 5;

/** A conexao caiu com o e-mail a caminho, e o servidor nao para o envio por isso: espera ele acabar e diz se o e-mail saiu. `false`
 *  quando nao saiu, e tambem quando nao da' para saber. */
export async function saiuDepoisDaQueda(pid: number): Promise<boolean> {
  for (let falhas = 0; falhas < FALHAS_DA_QUEDA;) {
    try {
      const l = await api<LeituraAndamento>(`/api/notas/envio/${pid}/andamento`);
      if (l.enviado || !l.andamento) return !!l.enviado;
      falhas = 0;
    } catch { falhas += 1; }
    await new Promise(r => setTimeout(r, LER_ANDAMENTO_MS));
  }
  return false;
}

/** A barra do envio: a frase do passo e os bytes que ja' subiram. */
export function ProgressoEnvio({ andamento }: { andamento: Andamento | null }) {
  const total = andamento?.total ?? 0;
  const enviados = Math.min(andamento?.enviados ?? 0, total);
  const pct = total > 0 ? Math.round((enviados / total) * 100) : 0;
  const frase = fraseDoAndamento(andamento);
  const bytes = total > 0 ? `${fmtTamanho(enviados)} de ${fmtTamanho(total)}` : "";
  return (
    <div className="k-progresso" role="progressbar" aria-label="Andamento do envio" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={pct} aria-valuetext={[frase, bytes].filter(Boolean).join(" · ")}>
      <span className="k-progresso__cabeca"><span aria-live="polite">{frase}</span><span>{bytes}</span></span>
      <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${pct}%` } as CSSProperties} /></span>
    </div>
  );
}

export const PODE_SAIR = "Pode sair desta página: o envio continua no servidor e o e-mail não sai duas vezes.";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import EnvioNotaTa from "./EnvioNotaTa";
import type { Metade } from "./medicao";
import { mensagem, type Envio, type ListaEnvios } from "./NotasAEnviar";

// O passo Envio da nota da pagina da medicao. Desde a pagina refeita no kit (prototipo aprovado em 03/12/2026) todo envio
// abre no desenho do kit (EnvioNotaTa: o e-mail montado no corpo do passo e os anexos na coluna ao lado). Aqui ficam a
// leitura dos envios da medicao (useEnvios) e o `EtapaEnvio`, que desenha o mesmo passo com os anexos embaixo do e-mail,
// para quem ainda nao poe os anexos na coluna.

export { ConferenciaNotas } from "./EnvioNotaTa";

/** Os envios da lista de Notas a enviar que contem alguma destas medicoes, relidos a cada acao da pagina. */
export function useEnvios(ids: number[]) {
  const [envios, setEnvios] = useState<Envio[] | null>(null);
  // issue #925: os outros envios das mesmas obras, para o passo oferecer "Juntar neste e-mail" logo de saida
  const [outros, setOutros] = useState<Envio[]>([]);
  const [erro, setErro] = useState("");
  const chave = ids.join(",");
  const alvo = useMemo(() => chave.split(",").filter(Boolean).map(Number), [chave]);
  const leitura = useRef(0);   // so' a leitura mais nova vale: uma resposta atrasada nao desfaz o que a acao acabou de mudar
  const carregar = useCallback(async () => {
    if (alvo.length === 0) return;
    const minha = ++leitura.current;
    try {
      const l = await api<ListaEnvios>("/api/notas/a-enviar");
      if (minha !== leitura.current) return;
      const daqui = l.envios.filter(e => e.medicao_ids.some(id => alvo.includes(id)));
      const obras = new Set(daqui.map(e => e.contrato_id));
      setEnvios(daqui);
      setOutros(l.envios.filter(e => obras.has(e.contrato_id) && !daqui.includes(e)));
      setErro("");
    } catch (x) { if (minha === leitura.current) { setErro(mensagem(x)); setEnvios([]); } }
  }, [alvo]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { envios, outros, erro, carregar };
}

/** O envio esta' bloqueado POR certidao vencida: a causa se le no proprio envio (item `vencida`, o estado com que o
 *  servidor trava o pacote, notas_envio._envio). Certidao que so' falta no checklist nao trava, e o bloqueio pode ter
 *  outra causa (FRC assinada recusada, pacote a montar de novo): ai' a tela nao fala em certidao. */
export const travadoPorCertidao = (envios: Envio[]) =>
  envios.some(e => e.situacao === "bloqueado" && e.itens.some(i => i.estado === "vencida"));

/** O passo Envio da nota com os anexos embaixo do e-mail (a mesma peca do kit; a pagina que tem a coluna ao lado usa
 *  EnvioNotaTa direto, com os anexos no lugar do Resumo). */
export function EtapaEnvio({ medicaoId, envios, erro, recarregarEnvios, podeEditar, versaoDocs, aoAnexarItem, aoMudar, pronta, aoSemAOutra,
  outras = [], aoIrNotas = () => {} }: {
  medicaoId: number; envios: Envio[] | null; erro: string; recarregarEnvios: () => Promise<void>;
  podeEditar: boolean; versaoDocs: number; aoAnexarItem: () => void;
  /** depois de enviar ou registrar por fora: a pagina le tudo de novo e mostra o aviso */
  aoMudar: (aviso?: string) => void;
  pronta: Metade | null; aoSemAOutra: () => void;
  outras?: Envio[]; aoIrNotas?: () => void;
}) {
  return (
    <EnvioNotaTa envios={envios} erro={erro} medicaoId={medicaoId} outras={outras} podeEditar={podeEditar} versaoDocs={versaoDocs}
      recarregarEnvios={recarregarEnvios} aoAnexarItem={aoAnexarItem} aoMudar={aoMudar} pronta={pronta} aoSemAOutra={aoSemAOutra}
      aoIrNotas={aoIrNotas}>
      {(email, anexos) => <div className="k-pilha k-pilha--6">{email}{anexos}</div>}
    </EnvioNotaTa>
  );
}

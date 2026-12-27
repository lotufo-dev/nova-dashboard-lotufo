import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import EnvioNotaTa from "./EnvioNotaTa";
import type { Metade } from "./medicao";
import type { Mensagem as Flutuante } from "./mensagemFlutuante";
import { mensagem, type Envio, type ListaEnvios } from "./NotasAEnviar";

// O passo Envio da nota da pagina da medicao. Desde a pagina refeita no kit (prototipo aprovado em 03/12/2026) todo envio
// abre no desenho do kit (EnvioNotaTa: o e-mail montado no corpo do passo e os anexos na coluna ao lado). Aqui ficam a
// leitura dos envios da medicao (useEnvios) e o `EtapaEnvio`, que desenha o mesmo passo com os anexos embaixo do e-mail,
// para quem ainda nao poe os anexos na coluna.

export { ConferenciaNotas } from "./EnvioNotaTa";

/** Os envios da lista de Notas a enviar que contem alguma destas medicoes, relidos a cada acao da pagina. A lista vem
 *  inteira do servidor e sai ja' no primeiro instante: `ids` (o par so' se conhece com a lista da obra) serve para separar,
 *  nao para pedir. */
export function useEnvios(ids: number[]) {
  const [lista, setLista] = useState<Envio[] | null>(null);
  const [erro, setErro] = useState("");
  const leitura = useRef(0);   // so' a leitura mais nova vale: uma resposta atrasada nao desfaz o que a acao acabou de mudar
  const carregar = useCallback(async () => {
    const minha = ++leitura.current;
    try {
      const l = await api<ListaEnvios>("/api/notas/a-enviar");
      if (minha !== leitura.current) return;
      setLista(l.envios ?? []);
      setErro("");
    } catch (x) {
      if (minha !== leitura.current) return;
      setErro(mensagem(x));
      setLista(l => l ?? []);      // o envio ja' lido fica: a pessoa pode estar escrevendo o e-mail
    }
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);
  const chave = ids.join(",");
  const { envios, outros } = useMemo((): { envios: Envio[] | null; outros: Envio[] } => {
    const alvo = chave.split(",").filter(Boolean).map(Number);
    if (lista === null || alvo.length === 0) return { envios: null, outros: [] };
    const daqui = lista.filter(e => e.medicao_ids.some(id => alvo.includes(id)));
    const obras = new Set(daqui.map(e => e.contrato_id));
    // issue #925: os outros envios das mesmas obras, para o passo oferecer "Juntar neste e-mail" logo de saida
    return { envios: daqui, outros: lista.filter(e => obras.has(e.contrato_id) && !daqui.includes(e)) };
  }, [lista, chave]);
  return { envios, outros, erro, carregar };
}

/** O passo Envio da nota com os anexos embaixo do e-mail (a mesma peca do kit; a pagina que tem a coluna ao lado usa
 *  EnvioNotaTa direto, com os anexos no lugar do Resumo). */
export function EtapaEnvio({ medicaoId, envios, erro, recarregarEnvios, podeEditar, versaoDocs, aoAnexarItem, aoMudar, pronta, aoSemAOutra,
  outras = [], aoIrNotas = () => {} }: {
  medicaoId: number; envios: Envio[] | null; erro: string; recarregarEnvios: () => Promise<void>;
  podeEditar: boolean; versaoDocs: number; aoAnexarItem: () => void;
  /** depois de enviar ou registrar por fora: a pagina le tudo de novo e mostra o aviso */
  aoMudar: (aviso?: string | Flutuante) => void;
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

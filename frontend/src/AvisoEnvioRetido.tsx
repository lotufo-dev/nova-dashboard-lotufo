import { useRef, useState } from "react";
import { useAgirLocal } from "./Boletim";
import { Botao } from "./medicaoKit";
import { JanelaLiberarEnvio, type TabelaReserva } from "./MedicaoJanelas";
import type { Agir } from "./MedicaoAtos";
import type { Liberacao, Reserva, Saida } from "./LiberarEnvio";
import { Aviso } from "./pecasKit";

/** O envio reservado e nao concluido de um documento, como a leitura do servidor o traz (`envio_reserva.leitura`). */
export type EnvioReservadoLido = {
  tabela: TabelaReserva; id: number; envio_reservado_em: string | null; reservado_por: string | null;
  /** o sistema sabe que o e-mail saiu (a frase diz quando e por qual conta): falta concluir o registro */
  ja_saiu?: string | null;
  saida?: Saida;
};

/** O envio retido que a recusa (409) descreve, para o aviso aparecer junto do ato recusado sem esperar a leitura. */
export const retidoDaRecusa = (tabela: TabelaReserva, id: number, r: Reserva): EnvioReservadoLido => ({ tabela, id,
  envio_reservado_em: r.reservado_em, reservado_por: r.reservado_por_nome, ja_saiu: r.ja_saiu ? r.mensagem : null, saida: r.saida });

/** No registro do envio externo com o envio pelo sistema retido: o registro o encerra e, por isso, nao tem o Desfazer. */
export const encerraORetido = (e: { reservado_por: string | null }) =>
  `Este registro encerra o envio retido${e.reservado_por ? `, iniciado por ${e.reservado_por}` : ""}, e não se desfaz depois.`;

/** O aviso do envio retido, que aparece sozinho a partir da leitura do documento (espelho, oficio, resposta ao pedido), com a
 *  janela que o resolve: "Concluir registro" quando o e-mail saiu, senao "Liberar o envio". `aoResolver` recebe a frase
 *  do servidor quando o envio terminou (registro concluido ou encerrado); sem ela, foi so' liberado e pode sair de novo.
 *  `recusa`: o detalhe do 409, quando foi ele que trouxe o aviso: a janela diz a partir de que horas se libera. */
export default function AvisoEnvioRetido({ envio, recusa, titulo, obra, aoResolver }: {
  envio: EnvioReservadoLido; recusa?: Reserva; titulo: string; obra: string; aoResolver: (concluido?: string) => void;
}) {
  const [aberta, setAberta] = useState(false);
  const concluido = useRef<string | undefined>(undefined);
  const { agir: agirLocal, erro, ocupado } = useAgirLocal(() => aoResolver(concluido.current));
  const agir: Agir = (fn, feito) => agirLocal(async () => {
    const r = await fn();
    concluido.current = (r as Liberacao | null)?.concluido;
    return r;
  }, feito);
  return (
    <>
      <Aviso tom="alerta" acoes={<Botao pequeno onClick={() => setAberta(true)}>{envio.ja_saiu ? "Concluir registro" : "Liberar o envio"}</Botao>}>
        {envio.ja_saiu ?? `Envio iniciado e não concluído${envio.reservado_por ? ` por ${envio.reservado_por}` : ""}.`}
      </Aviso>
      {aberta && (
        <JanelaLiberarEnvio titulo={titulo} obra={obra} salvando={ocupado} agir={agir} erro={erro} aoFechar={() => setAberta(false)}
          envios={[{ tabela: envio.tabela, id: envio.id, reserva: recusa, quem: envio.reservado_por, jaSaiu: envio.ja_saiu, saida: envio.saida }]} />
      )}
    </>
  );
}

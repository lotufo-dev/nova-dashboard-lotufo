import { useState } from "react";
import { useAgirLocal } from "./Boletim";
import { Botao } from "./medicaoKit";
import { JanelaLiberarEnvio, type TabelaReserva } from "./MedicaoJanelas";
import type { Saida } from "./LiberarEnvio";
import { Aviso } from "./pecasKit";

/** O envio reservado e nao concluido de um documento, como a leitura do servidor o traz (`envio_reserva.leitura`). */
export type EnvioReservadoLido = {
  tabela: TabelaReserva; id: number; envio_reservado_em: string | null; reservado_por: string | null;
  /** o sistema sabe que o e-mail saiu (a frase diz quando e por qual conta): falta concluir o registro */
  ja_saiu?: string | null;
  saida?: Saida;
};

/** O aviso do envio retido, que aparece sozinho a partir da leitura do documento (espelho, oficio), com a janela que o
 *  resolve: "Concluir registro" quando o e-mail saiu, senao "Liberar o envio". */
export default function AvisoEnvioRetido({ envio, titulo, obra, aoResolver }: {
  envio: EnvioReservadoLido; titulo: string; obra: string; aoResolver: () => void;
}) {
  const [aberta, setAberta] = useState(false);
  const { agir, erro, ocupado } = useAgirLocal(aoResolver);
  return (
    <>
      <Aviso tom="alerta" acoes={<Botao pequeno onClick={() => setAberta(true)}>{envio.ja_saiu ? "Concluir registro" : "Liberar o envio"}</Botao>}>
        {envio.ja_saiu ?? `Envio iniciado e não concluído${envio.reservado_por ? ` por ${envio.reservado_por}` : ""}.`}
      </Aviso>
      {aberta && (
        <JanelaLiberarEnvio titulo={titulo} obra={obra} salvando={ocupado} agir={agir} erro={erro} aoFechar={() => setAberta(false)}
          envios={[{ tabela: envio.tabela, id: envio.id, quem: envio.reservado_por, jaSaiu: envio.ja_saiu, saida: envio.saida }]} />
      )}
    </>
  );
}

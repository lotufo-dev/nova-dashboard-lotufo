import { useId, useState } from "react";
import { api, ApiErro, mensagemDeErro } from "./api";
import Falha from "./Falha";

// Reserva de envio presa (10/10/2026): o servidor nao a toma sozinho, porque nao sabe se o e-mail saiu. Quem
// decide e' a pessoa, depois de conferir a caixa de Enviados de quem iniciou o envio; a liberacao fica na auditoria com o motivo e a
// declaracao. O servidor recusa liberar antes de 15 minutos (o envio do outro pode ainda estar saindo). Quando ele sabe
// que o e-mail saiu (`ja_saiu`) nao ha' o que liberar: o mesmo pedido conclui o registro do envio, sem motivo nem declaracao.
// O e-mail que a pessoa achou nos Enviados sai pelo registro do envio externo ou, onde ele nao existe, encerra-se aqui.

/** `detail` do 409 de envio reservado (envio_reserva.EnvioEmAndamento.detalhe). */
/** O que faz quem achou nos Enviados o e-mail que o sistema nao confirmou (`envio_reserva.saida`): registrar o envio externo
 *  ou, no envio que nao tem esse registro, encerrar no proprio aviso. */
export type Saida = "por_fora" | "encerrar" | null;
export type Reserva = {
  mensagem: string; codigo: string; reservado_em: string | null; reservado_por_nome: string | null;
  liberavel_a_partir_de: string | null;
  /** Issue #482: envio em partes (copia do dono): qual parte esta' presa e o assunto a procurar nos Enviados. */
  parte?: number | null; partes?: number | null; assunto?: string | null;
  /** O sistema sabe que o e-mail saiu (a `mensagem` diz quando e por qual conta): falta so' concluir o registro. */
  ja_saiu?: boolean;
  saida?: Saida;
};
/** A resposta de POST /api/envios/liberar: `concluido` quando o e-mail tinha saido (o registro foi concluido, ou o envio
 *  encerrado porque ele consta nos Enviados). */
export type Liberacao = { ok: boolean; concluido?: string };

export function envioReservado(e: unknown): e is ApiErro & { corpo: Reserva } {
  return e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "ENVIO_RESERVADO";
}

/** O erro que pode ter deixado um envio retido: o servidor respondeu que o envio esta' reservado ou falhou no meio. So' ele
 *  pede a releitura da tela. Sem resposta, ou com a sessao expirada, a releitura falharia junto (docs/adr/0022). */
export function podeTerFicadoRetido(e: unknown): boolean {
  return envioReservado(e) || (e instanceof ApiErro && e.status >= 500);
}

const hora = (iso: string | null) => (iso ? iso.slice(11, 16) : "—");     // ISO local: "2026-10-10T10:05:00-04:00"

export default function LiberarEnvio({ tabela, id, reserva, aoLiberar, textoLiberado }: {
  tabela: "protocolos" | "espelhos" | "pleitos" | "medicao_planilha_envios" | "medicao_assinados_envios" | "copia_dono_envios"; id: number;
  /** `concluido`: o e-mail tinha saido e, em vez de liberar, o registro dele foi concluido (a frase para a tela). */
  aoLiberar: (concluido?: string) => void;
  /** Sem a reserva (a pessoa abriu a liberacao pelo menu da medicao), a tela nao sabe quem iniciou nem desde quando:
   *  o servidor decide se ha' o que liberar e se ja' passaram os 15 minutos. */
  reserva?: Reserva | null;
  /** Issue #482: o que dizer depois de liberar, quando "envie de novo" nao cabe (copia do dono). */
  textoLiberado?: string;
}) {
  const campo = useId();
  const declaracao = useId();
  const [motivo, setMotivo] = useState("");
  const [conferi, setConferi] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [liberado, setLiberado] = useState("");

  if (liberado) return <p className="feito" role="status">{liberado}</p>;

  async function liberar(consta = false) {
    setOcupado(true); setErro("");
    try {
      const r = await api<Liberacao>("/api/envios/liberar", { method: "POST",
        body: JSON.stringify({ tabela, id, justificativa: motivo, conferi_enviados: conferi, ...(consta ? { consta_nos_enviados: true } : {}) }) });
      setLiberado(r?.concluido ?? textoLiberado ?? "Trava removida. Confira os dados e envie de novo.");
      aoLiberar(r?.concluido);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }

  if (reserva?.ja_saiu) return (
    <div className="campo">
      <span className="campo__nota">{reserva.mensagem}</span>
      <div>
        <button type="button" className="btn btn--pequeno" disabled={ocupado} onClick={() => void liberar()}>Concluir registro</button>
      </div>
      {erro && <Falha>{erro}</Falha>}
    </div>
  );

  return (
    <div className="campo">
      {reserva && (
        <span className="campo__nota">
          Iniciado às {hora(reserva.reservado_em)} por {reserva.reservado_por_nome ?? "outro usuário"}. Só pode ser
          liberado a partir das {hora(reserva.liberavel_a_partir_de)}.
        </span>
      )}
      {reserva && (Boolean(reserva.partes && reserva.partes > 1) || Boolean(reserva.assunto)) && (
        <span className="campo__nota">
          {reserva.partes && reserva.partes > 1 ? `Parte ${reserva.parte} de ${reserva.partes} presa. ` : ""}
          {reserva.assunto ? `Procure nos Enviados o assunto “${reserva.assunto}”.` : ""}
        </span>
      )}
      <label className="campo__rotulo" htmlFor={campo}>Por que liberar (confira antes a caixa de Enviados)</label>
      <textarea id={campo} rows={2} maxLength={2000} value={motivo} onChange={ev => setMotivo(ev.target.value)} />
      <label htmlFor={declaracao}>
        <input id={declaracao} type="checkbox" checked={conferi} onChange={ev => setConferi(ev.target.checked)} />{" "}
        Conferi a caixa de Enviados de {reserva?.reservado_por_nome ?? "quem iniciou o envio"} no Outlook e este e-mail NÃO consta
      </label>
      <div>
        <button type="button" className="btn btn--pequeno" disabled={ocupado || !conferi} onClick={() => void liberar()}>
          Liberar envio
        </button>{" "}
        {reserva?.saida === "encerrar" && (
          <button type="button" className="btn btn--pequeno" disabled={ocupado} onClick={() => void liberar(true)}>O e-mail consta nos Enviados: encerrar</button>
        )}
      </div>
      {erro && <Falha>{erro}</Falha>}
    </div>
  );
}

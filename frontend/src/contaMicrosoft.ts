// A conta Microsoft de quem envia e-mail pelo sistema (docs/adr/0029): o que /api/correio/status diz, lido por Minha
// conta e pelo avatar da moldura. Minha conta avisa a moldura (e o sino) quando a situacao muda, sem esperar outra leitura.

export type LoginMicrosoft = {
  /** nenhum | aguardando | ok | expirado | recusado | erro (o acompanhamento do codigo, na memoria do servidor) */
  estado: string; user_code: string | null; verification_uri: string | null; erro?: string;
};

/** A Microsoft recusou a conexao salva: desde quando (ISO com fuso) e o que deixou de sair desde entao. */
export type RecusaConta = { recusada_em: string; nao_enviados: number; cobrancas: number };

export type StatusCorreio = {
  configurado: boolean; conectado: boolean; login: LoginMicrosoft; assinatura?: boolean;
  recusa?: RecusaConta | null;
  /** a pessoa e' quem envia a cobranca automatica de certidoes */
  remetente_cobranca?: boolean;
  /** a instalacao nao envia e-mail (copia, envio desligado): nao e' a conta da pessoa */
  envio_desligado?: boolean;
  /** o redirecionamento de teste ligado: todo e-mail vai para este endereco ("" quando mal configurado) */
  redirecionado_para?: string | null;
};

/** O que /api/correio/conferir devolve: o estado e o resultado da pergunta a' Microsoft. */
export type Conferencia = "ok" | "reconectar" | "sem_resposta" | "nao_conectada" | "indisponivel";
export type StatusConferido = StatusCorreio & { conferencia: Conferencia; conta: string | null };

/** Minha conta mudou a situacao (conectou, a Microsoft recusou, conferiu): o avatar e o sino leem de novo. */
export const EVENTO_CONTA_MICROSOFT = "conta-microsoft-mudou";

export function avisarContaMicrosoft(status: StatusCorreio): void {
  window.dispatchEvent(new CustomEvent<StatusCorreio>(EVENTO_CONTA_MICROSOFT, { detail: status }));
}

/** O ponto do avatar e a segunda linha de "Minha conta" no menu dele (decisao do dono de 03/12/2026): vermelho com a
 *  conexao recusada, amarelo sem conta conectada; nada quando envia, sem Microsoft 365 ou sem leitura. */
export type SituacaoDoAvatar = { tom: "ruim" | "alerta"; texto: string } | null;

export function situacaoDoAvatar(s: StatusCorreio | null | undefined): SituacaoDoAvatar {
  if (!s || !s.configurado) return null;
  if (s.recusa) return { tom: "ruim", texto: "Precisa reconectar" };
  if (!s.conectado) return { tom: "alerta", texto: "Não conectada" };
  return null;
}

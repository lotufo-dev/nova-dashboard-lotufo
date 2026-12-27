// Administracao (prototipo aprovado de 03/12/2026): as abas, os tipos do que cada rota manda e as contas da tela sobre
// eles. A situacao de cada servico NAO se calcula aqui: vem pronta de `GET /api/admin/monitoramento`
// (`monitoramento.situacao`, a regra unica do cartao, da faixa, da aba e do sino); a tela so' junta e desenha.
import type { AbaAdmin, Rota } from "./rota";
import type { Saida } from "./LiberarEnvio";
import { diaLocal, fmtHora, hojeLocal } from "./tempo";

/** As abas, na ordem do prototipo (o Monitoramento e' a padrao). */
export const ABAS_ADMIN: { chave: AbaAdmin; rotulo: string }[] = [
  { chave: "monitoramento", rotulo: "Monitoramento" }, { chave: "conferencia", rotulo: "Conferência com o RM" },
  { chave: "usuarios", rotulo: "Usuários" }, { chave: "auditoria", rotulo: "Auditoria" },
  { chave: "cadastro", rotulo: "Cadastro" }, { chave: "envios", rotulo: "Envios" },
];

/* ------------------------------------------------------------------------------------------------- tempo */

/** Instante -> "hoje às 10:40", "ontem às 16:05", "28/11 às 09:10" (outro ano: "28/11/2025 às 09:10"), em Cuiaba.
 *  `hoje` ("AAAA-MM-DD") e' para o teste. Ilegivel: o texto cru. */
export function diaHora(iso: string | null | undefined, hoje: string = hojeLocal()): string {
  if (!iso) return "—";
  const dia = diaLocal(iso);
  if (dia === null) return iso;
  const hora = fmtHora(iso);
  if (dia === hoje) return `hoje às ${hora}`;
  const ontem = new Date(`${hoje}T12:00:00Z`);
  ontem.setUTCDate(ontem.getUTCDate() - 1);
  if (dia === ontem.toISOString().slice(0, 10)) return `ontem às ${hora}`;
  const [a, m, d] = dia.split("-");
  return a === hoje.slice(0, 4) ? `${d}/${m} às ${hora}` : `${d}/${m}/${a} às ${hora}`;
}

/** Data pura ("AAAA-MM-DD") -> "28/11" no ano de hoje, "28/11/2025" em outro. */
export function diaCurto(dia: string | null | undefined, hoje: string = hojeLocal()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dia ?? "");
  if (m === null) return dia || "—";
  return m[1] === hoje.slice(0, 4) ? `${m[3]}/${m[2]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

/** Horas inteiras entre o instante e agora ("há 4 h"); null sem data. */
export function horasDesde(iso: string | null | undefined, agora: Date = new Date()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((agora.getTime() - t) / 3_600_000));
}

/* --------------------------------------------------------------------------------------- monitoramento */

export type NivelServico = "ok" | "atencao" | "falha" | "neutro" | "erro";
export type TomServico = "bom" | "ruim" | "alerta" | "info" | "neutro";
export type ChaveServico = "rm" | "siga" | "radar" | "backup" | "externa" | "copia_email" | "emails" | "seguranca";
export type FonteRadar = { fonte: string; nome: string; situacao: "problema" | "aguardando" | "lida"; lidos: number | null;
                           hora: string | null; problema: string | null; aguardando: string | null };
export type LinhaEmail = { chave: string; nome: string; situacao: string; selo: string; tom: TomServico;
                           remetente: { usuario_id: number; nome: string } | null; ultimo_envio: string | null;
                           nao_enviados?: number };
export type AlertaSeguranca = { nivel: "critico" | "atencao"; mensagem: string; data: string; ultima: string; primeira: string;
                                vezes: number };
/** A reserva presa da copia por e-mail (`copia_dono_envio.reserva_presa`): o que a liberacao precisa. */
export type ReservaPresa = { mensagem: string; reservado_em: string | null; reservado_por_nome: string | null;
                             liberavel_a_partir_de: string | null; tabela: string; id: number; parte: number | null;
                             partes: number | null; assunto: string | null;
                             assunto_antigo?: string | null;
                             saida?: Saida;
                             /** o e-mail saiu (a `mensagem` diz quando): falta concluir o registro */
                             ja_saiu?: boolean };

/** Um servico como `monitoramento.situacao` o manda: a situacao (nivel, selo, tom, a frase da faixa) e os dados do
 *  cartao dele (cada servico traz os seus; os outros campos vem ausentes). */
export type Servico = {
  chave: ChaveServico; nome: string; ancora: string; nivel: NivelServico; estado: string; selo: string; tom: TomServico;
  atencao: string | null;
  // RM
  ultima_rodada?: { id: number; disparo: string; estado: string; iniciado_em: string | null; terminado_em: string | null; erro: string | null } | null;
  ultima_boa_em?: string | null; lidas?: { notas: number; baixas: number; ambiguas: number; disparo: string } | null;
  exclusao_aviso?: string | null; atraso_horas?: number;
  // SIGA e radar
  ultima_leitura?: string | null; processos?: number; pedido_em?: string | null; erro_disparo?: string | null;
  pode_pedir?: boolean; atrasado?: boolean; atrasada?: boolean; fontes?: FonteRadar[];
  // Backup e Copia externa
  banco?: string | null; arquivos?: string | null; guardadas?: number; tamanho_bytes?: number | null; erro?: string | null;
  erro_em?: string | null; erro_arquivos?: boolean;
  // Copia de seguranca por e-mail
  ultima_copia?: string | null; ultimo_envio?: string | null; presa?: ReservaPresa | null; dias?: number | null;
  periodo_dias?: number;
  // E-mails automaticos
  linhas?: LinhaEmail[]; contas_conectadas?: number; usuarios_ativos?: number; redirecionamento?: boolean; alertas_erro?: string | null;
  // Seguranca
  alertas?: AlertaSeguranca[]; alertas_fora?: number; cadeia_integra?: boolean; cadeia_em?: string | null;
  sentinela?: { roda: boolean; verificada_em: string | null; parada: boolean; intervalo_min: number };
};
export type Monitoramento = { conferido_em: string; servicos: Servico[];
                              responsavel_tecnico: { nome: string; email: string | null } | null };

/** Quem avisar quando o problema e' de infraestrutura (disco, destino externo, cadeia da auditoria): o responsavel
 *  tecnico do cadastro (`geral.yaml`, chave `responsavel_tecnico`). Sem ele no cadastro, a frase sem nome. */
export function contatoTecnico(rt: Monitoramento["responsavel_tecnico"] | undefined): string {
  if (!rt) return "o responsável técnico";
  return `o responsável técnico, ${rt.nome}${rt.email ? ` (${rt.email})` : ""}`;
}

/** Os servicos que a faixa cita: em falha, que pedem atencao e os que nao se leram. */
export function resumoMonitoramento(servicos: Servico[]): { falha: Servico[]; atencao: Servico[]; erro: Servico[] } {
  return { falha: servicos.filter(s => s.nivel === "falha"), atencao: servicos.filter(s => s.nivel === "atencao"),
           erro: servicos.filter(s => s.nivel === "erro") };
}

/** A contagem da aba Monitoramento: os servicos em falha (vermelha); sem falha, os que pedem atencao (ambar); nada a
 *  olhar, sem contagem. */
export function contagemMonitoramento(servicos: Servico[]): { n: number; tom: "ruim" | "alerta"; rotulo: string } | null {
  const r = resumoMonitoramento(servicos);
  if (r.falha.length) return { n: r.falha.length, tom: "ruim", rotulo: `${r.falha.length} em falha` };
  if (r.atencao.length) return { n: r.atencao.length, tom: "alerta", rotulo: `${r.atencao.length} requer atenção` };
  return null;
}

/* ---------------------------------------------------------------------------------- conferencia com o RM */

export type ParadaConf = { desde: string | null; dias_uteis: number | null; hoje: boolean; situacao: string | null } | null;
type DaObra = { contrato_id: number; obra: string | null; obra_numero: string | null };
export type NotaSemMedicao = DaObra & { nota_id: number; numero: string; serie: string | null; coligada: number; empresa: string | null;
                                        emissao: string | null; valor_centavos: number; campo_livre1: string | null };
export type MedicaoSemNota = DaObra & { medicao_id: number; numero: number; tipo: string; competencia: string; estado: string;
                                        rotulo_estado: string; titulo: string; valor_centavos: number | null; desvinculada: boolean;
                                        parada: ParadaConf };
export type DivergenciaConf = DaObra & { medicao_id: number; titulo: string; competencia: string | null; valor_centavos: number;
                                         alocado_centavos: number };
export type VinculoDesfeito = DaObra & { id: number; medicao_id: number; desfeita_em: string; motivo_desfazer: string; numero: string;
                                         serie: string | null; titulo: string; estado: string;
                                         /** null: a linha veio do "Carregar mais" (a rota do RM nao diz se a medicao tem nota hoje) */
                                         vinculada_agora: boolean | null };
export type RecebidaSemBaixa = DaObra & { medicao_id: number; titulo: string; competencia: string | null; recebida_em: string | null;
                                          nota_id: number; numero_nf: string; serie: string | null; falta_centavos: number; a_mao: boolean };
export type BaixadaMenor = DaObra & { titulo_id: number; nota_id: number; medicao_id: number | null; titulo?: string;
                                      competencia: string | null; numero_nf: string; serie: string | null;
                                      valor_original_centavos: number; valor_baixado_centavos: number; diferenca_centavos: number;
                                      data_baixa: string | null };
export type Detectada = DaObra & { id: number; numero: number | null; tipo: string | null; competencia: string | null;
                                   valor_centavos: number | null; detectada_em: string | null };
export type FilaAntiga = { arquivada: { arquivada_em: string; usuario: string | null; medicoes: number; notas: number } | null;
                           detectadas: Detectada[]; notas: number };
export type Conferencia = {
  hoje: string; desfeitas_desde: string; notas_sem_medicao: NotaSemMedicao[]; medicoes_sem_nf: MedicaoSemNota[];
  divergencias: DivergenciaConf[]; alocacoes_desfeitas: VinculoDesfeito[]; recebidas_sem_baixa: RecebidaSemBaixa[];
  baixados_com_diferenca: BaixadaMenor[]; totais: { alocacoes_desfeitas: number }; ha_mais: { alocacoes_desfeitas: boolean };
  fila_antiga: FilaAntiga; rm: Servico;
};

export type GrupoConf = "notas" | "semnota" | "diverg" | "vinculos" | "recebidas" | "baixadas" | "detectadas";
/** Os grupos da Conferencia, na ordem da coluna. `conta`: entra na contagem da aba (o historico nao entra). */
export const GRUPOS_CONF: { id: GrupoConf; nome: string; desc: string; conta: boolean }[] = [
  { id: "notas", nome: "Notas sem medição", conta: true,
    desc: "Notas de cobrança ao órgão, com a obra identificada pelo centro de custo, que ainda não estão vinculadas a uma medição." },
  { id: "semnota", nome: "Medições sem nota do RM", conta: true,
    desc: "Medições com a nota emitida ou recebida que ainda não têm a nota do RM vinculada." },
  { id: "diverg", nome: "Divergências de valor", conta: true, desc: "A soma das notas vinculadas difere do valor da medição." },
  { id: "vinculos", nome: "Vínculos desfeitos (30 dias)", conta: false,
    desc: "Histórico: vínculos entre nota e medição desfeitos nos últimos 30 dias. Não entra na contagem da aba." },
  { id: "recebidas", nome: "Recebidas sem baixa", conta: true,
    desc: "Medições marcadas como recebidas cujo título ainda está em aberto no RM." },
  { id: "baixadas", nome: "Baixadas por valor menor", conta: true, desc: "Títulos que o RM baixou por um valor abaixo do emitido." },
  { id: "detectadas", nome: "Detectadas a conferir", conta: false,
    desc: "Temporário: as medições que a fila antiga detectou, para conferência antes do arquivamento. Ao terminar, use "
      + "Arquivar a fila antiga, no fim da lista: a fila é arquivada de uma só vez e o grupo deixa de aparecer." },
];

/** As linhas de um grupo (sem filtro de obra). Recebidas e baixadas, da mais antiga para a mais nova; as medicoes sem
 *  nota, da que espera ha' mais dias uteis para a mais nova. */
export function linhasDoGrupo(c: Conferencia, g: GrupoConf): DaObra[] {
  switch (g) {
    case "notas": return c.notas_sem_medicao;
    case "semnota": return [...c.medicoes_sem_nf].sort((a, b) => (b.parada?.dias_uteis ?? -1) - (a.parada?.dias_uteis ?? -1));
    case "diverg": return c.divergencias;
    case "vinculos": return c.alocacoes_desfeitas;
    case "recebidas": return [...c.recebidas_sem_baixa].sort((a, b) => (a.recebida_em ?? "").localeCompare(b.recebida_em ?? ""));
    case "baixadas": return [...c.baixados_com_diferenca].sort((a, b) => (a.data_baixa ?? "").localeCompare(b.data_baixa ?? ""));
    case "detectadas": return c.fila_antiga.detectadas;
  }
}

/** A contagem da aba: a soma dos grupos que pedem acao (sem o historico e sem a fila antiga). */
export function contagemConferencia(c: Conferencia): number {
  return GRUPOS_CONF.filter(g => g.conta).reduce((s, g) => s + linhasDoGrupo(c, g.id).length, 0);
}

/** Os grupos que aparecem: a fila antiga so' enquanto nao foi arquivada e tem o que conferir. */
export function gruposVisiveis(c: Conferencia): typeof GRUPOS_CONF {
  return GRUPOS_CONF.filter(g => g.id !== "detectadas" || (!c.fila_antiga.arquivada && c.fila_antiga.detectadas.length > 0));
}

/** O grupo que abre: o pedido no endereco (se existe), senao o primeiro com linhas, senao Notas sem medicao. */
export function grupoInicial(c: Conferencia, pedido: string | undefined): GrupoConf {
  const vis = gruposVisiveis(c);
  const achado = vis.find(g => g.id === pedido);
  if (achado) return achado.id;
  return vis.find(g => linhasDoGrupo(c, g.id).length > 0)?.id ?? "notas";
}

/** A obra como a tela a escreve ("082/2025 · Rodovia MT-388"), com o que houver. */
export function textoDaObra(o: { obra: string | null; obra_numero: string | null }): string {
  return [o.obra_numero, o.obra].filter(Boolean).join(" · ") || "—";
}

/* --------------------------------------------------------------------------------------------- usuarios */

export type Usuario = { id: number; nome: string; email: string; perfil: string; ativo: number; bloqueado_ate?: string | null;
                        ultimo_acesso?: { data: string; origem: string | null } | null };
export type ContaMicrosoft = { usuario_id: number; conectada: boolean; token_em: string | null; recusada_em?: string | null;
                               /** o endereco que envia por ela (nulo enquanto nao se sabe) e, se ele e' o login de outra pessoa, de quem */
                               conta?: string | null; conta_de?: string | null };
export const SENHA_MINIMA = 10;
/** Os perfis na janela de Novo usuario e Alterar perfil, com a frase de cada um. */
export const PERFIS: { id: "engenharia" | "admin" | "diretoria"; rotulo: string; ajuda: string }[] = [
  { id: "engenharia", rotulo: "Engenharia", ajuda: "Opera as medições e envia e-mails." },
  { id: "admin", rotulo: "Administrador", ajuda: "Acesso total, inclusive a esta Administração." },
  { id: "diretoria", rotulo: "Diretoria", ajuda: "Somente leitura." },
];

/** Ativos por nome e, no fim, os inativos. */
export function usuariosOrdenados(l: Usuario[]): Usuario[] {
  const nome = (a: Usuario, b: Usuario) => a.nome.localeCompare(b.nome, "pt-BR");
  return [...l.filter(u => u.ativo).sort(nome), ...l.filter(u => !u.ativo).sort(nome)];
}

/** O campo do formulario de Novo usuario a que a mensagem de erro da API se refere, se der para saber. */
export function campoDoErroDeUsuario(msg: string): "nome" | "email" | "senha" | "perfil" | null {
  if (/senha/i.test(msg)) return "senha";
  if (/e-?mail/i.test(msg)) return "email";
  if (/perfil/i.test(msg)) return "perfil";
  if (/nome/i.test(msg)) return "nome";
  return null;
}

/* ---------------------------------------------------------------------------------------------- auditoria */

export type Evento = { id: number; acao: string; entidade: string | null; entidade_id?: string | null; criado_em: string;
                       usuario_id: number | null; usuario_nome?: string | null;
                       /** O registro do evento (JSON), como a auditoria o gravou: o que valia e o que passou a valer. */
                       antes?: string | null; depois?: string | null;
                       /** O nome do objeto, como as outras telas o escrevem ("Nota 153 · 082/2025 · Rodovia"); nulo quando ele
                        *  sumiu ou nao tem nome. O `entidade_id` e' o id do banco: nao se mostra. */
                       objeto?: string | null;
                       /** A obra do objeto (a API resolve); nulo quando ele sumiu. */
                       contrato_id?: number | null };
export type PaginaAuditoria = { cadeia_integra: boolean | null; ha_mais: boolean; total: number; acoes: string[];
                                pessoas: { id: number; nome: string }[]; tem_sistema: boolean; eventos: Evento[] };

// A acao e o objeto do evento em portugues; o mapa cobre toda acao que backend/app grava (quem confere e'
// backend/tests/test_rotulos_da_auditoria.py) e as que scripts gravaram no banco; a desconhecida cai no codigo legivel.
const ROTULO_ACAO: Record<string, string> = {
  "auth.login": "Entrada", "usuario.login": "Entrada",
  "auth.login_falha": "Entrada recusada", "auth.logout": "Saída",
  "auth.lockout": "Conta bloqueada por tentativas",
  "seguranca.alerta": "Alerta de segurança", "seguranca.alerta_resolvido": "Alerta de segurança resolvido",
  "seguranca.alerta_envio_conferido": "E-mail de alerta de segurança conferido",
  "seguranca.sentinela": "Alerta da sentinela", "seguranca.sentinela.ponto": "Sentinela: ponto de leitura do log",
  "seguranca.arvore_alterada": "Arquivos do sistema alterados",
  "usuario.criar": "Usuário criado", "usuario.atualizar": "Usuário alterado", "usuario.desbloquear": "Usuário desbloqueado",
  "usuario.senha_redefinida": "Senha redefinida pelo administrador", "usuario.senha_trocada": "Senha trocada",
  "usuario.senha_recusada": "Troca de senha recusada",
  "medicao.criar": "Medição criada", "medicao.estado": "Situação da medição alterada",
  "medicao.protocolo": "Protocolo da medição", "medicao.protocolo_desfeito": "Protocolo da medição desfeito",
  "medicao.final": "Medição final marcada", "medicao.valor_protocolado": "Valor protocolado alterado",
  "medicao.valor_atestado": "Atestado alterado", "medicao.boletim_contrato_por_ocr": "Boletim com contrato de outra obra lido por OCR", "medicao.numero_orgao": "Número do órgão registrado na medição",
  "medicao.numero_siga": "Número do SIGA registrado na medição", "medicao.remover_teste": "Medição de teste removida",
  "medicao.documento": "Documento da medição", "medicao.faturada_legado": "Faturamento carregado do legado",
  "medicao.recebida_com_diferenca": "Recebida com diferença dentro da tolerância",
  "medicao.recebida_em": "Data do recebimento pela baixa do RM",
  "medicao.planilha_devolvida": "Entrega da planilha e carta recusada",
  "medicao.planilha_envio": "Planilha e carta enviadas ao protocolo", "medicao.planilha_peca": "Peça da planilha e carta",
  "medicao.planilha": "Planilha da medição", "medicao.assinados_envio": "Documentos assinados enviados",
  "medicao.assinatura": "Assinatura da medição", "medicao.resposta_orgao": "Resposta do órgão registrada", "medicao.resposta_nota": "Nota da resposta do faturamento lida", "medicao.resposta_nota_tentativa": "Nota da resposta do faturamento: download a tentar de novo",
  "medicao.sem_boletim": "Espelho gerado sem boletim", "medicao.competencia": "Competência da medição alterada",
  "medicao.tipo": "Tipo da medição alterado", "medicao.periodo_confirmado": "Período da medição confirmado",
  "medicao.diferenca_aceita": "Diferença aceita na medição", "medicao.correcao_cadastro": "Medição corrigida pelo cadastro",
  "medicao.carga_historico": "Histórico da medição carregado", "medicao.reajuste_da_planilha": "Reajuste da planilha",
  "medicao.reajuste_congelado": "Pedido do reajuste congelado no envio da planilha e carta",
  "medicao.reajuste_descongelado": "Pedido do reajuste descongelado", "medicao.reajuste_justificado": "Reajuste diferente do calculado justificado",
  "medicao.reajuste_atrasado": "Reajuste registrado depois da medição", "medicao.baixa": "Baixa da medição dada à mão",
  "medicao.documentos_abertura": "Documentos da abertura da medição", "medicao.grupos": "Itens da planilha lidos",
  "medicao.planilha_arquivo": "Arquivo da planilha alterado", "medicao.planilha_complemento": "Complemento da planilha enviado",
  "medicao.planilha_envio_desfeito": "Envio da planilha e carta desfeito", "medicao.numero_siga_desfeito": "Número do SIGA da medição desfeito",
  "medicao.anexo_fora": "Planilha ou carta anexada depois do passo",
  "medicao.carta_montada": "Carta da medição montada", "medicao.carta_assinada": "Carta assinada da medição anexada",
  "medicao.carta_pronta": "Carta pronta da medição anexada",
  "medicao.espelho_fora": "Espelho feito por fora registrado", "medicao.espelho_fora_arquivo": "PDF do espelho feito por fora anexado",
  "medicao.resposta_classificada": "Resposta do órgão classificada",
  "medicao.pedido_respondido_fora": "Pedido do órgão respondido por fora", "medicao.pedido_reaberto": "Pedido do órgão reaberto",
  "medicao.resposta_pedido_anexo": "Anexo da resposta ao pedido do órgão", "medicao.resposta_pedido_anexo_tirado": "Anexo da resposta ao pedido do órgão retirado",
  "medicao.resposta_pedido_envio": "Resposta ao pedido do órgão enviada",
  "espelho.gerar": "Espelho gerado", "espelho.enviar": "Espelho enviado ao faturamento",
  "espelho.envio_externo": "Envio externo do espelho registrado",
  "protocolo.criar": "Protocolo criado", "protocolo.peca": "Peça do protocolo anexada",
  "protocolo.peca_removida": "Peça do protocolo removida", "protocolo.peca_restaurada": "Remoção da peça do protocolo desfeita", "protocolo.montar": "Protocolo montado",
  "protocolo.assinado": "Protocolo assinado", "protocolo.enviar": "Nota enviada ao órgão",
  "protocolo.carta_conferida": "Carta assinada do protocolo conferida",
  "protocolo.carta_conferir_de_novo": "Conferência da carta do protocolo pedida de novo",
  "protocolo.certidoes": "Certidões do envio escolhidas",
  "medicao.carta_conferida": "Carta assinada da medição conferida",
  "medicao.carta_conferir_de_novo": "Conferência da carta da medição pedida de novo",
  "protocolo.envio_confirmado": "Envio da nota confirmado",
  "protocolo.numero_orgao": "Número do órgão registrado", "protocolo.descartar": "Protocolo descartado",
  "protocolo.link": "Link adicionado ao protocolo", "protocolo.link_removido": "Link removido do protocolo",
  "envio.liberar": "Envio liberado à mão", "envio.concluir": "Registro do envio concluído", "envio.encerrar": "Envio encerrado: o e-mail consta nos Enviados", "notas.envio_externo": "Envio externo da nota registrado", "frc.gerar": "FRC gerada",
  "pleito.criar": "Pleito criado", "pleito.anexo": "Anexo do pleito", "pleito.anexo_removido": "Anexo do pleito removido", "pleito.anexo_restaurado": "Remoção do anexo do pleito desfeita",
  "pleito.montar": "Pleito montado", "pleito.assinado": "Pleito assinado", "pleito.enviar": "Carta de reajuste ou prazo enviada",
  "pleito.envio_externo": "Envio externo da carta registrado", "prorrogacao.resposta": "Resposta do órgão à prorrogação registrada",
  "pleito.descartar": "Pleito descartado", "pleito.curva_s": "Curva S do pleito gerada",
  "pleito.curva_s_removida": "Curva S do pleito retirada", "pleito.previsao": "Previsão do pleito", "pleito.resposta": "Resposta do pleito",
  "reajuste.justificativa": "Justificativa do reajuste",
  "nf.alocar": "Nota vinculada à medição", "nf.desalocar": "Vínculo de nota desfeito",
  "nota.confirmacao": "Nota confirmada pelo RM", "nota.conferencia": "Nota conferida", "nota.justificar": "Nota justificada", "nota.validacao": "Notas validadas",
  "nota.manual": "Nota lançada à mão", "nota.desconsiderar": "Nota desconsiderada", "nota.reconsiderar": "Nota reconsiderada",
  "nota.juntada": "Nota do PDF juntada ao lançamento do RM", "nota.releitura": "Nota relida", "nota.residuo_encerrado": "Resíduo da nota encerrado", "nota.residuo_reaberto": "Resíduo da nota reaberto",
  "rm.sincronizacao": "Sincronização com o RM", "rm.exclusao_em_massa_recusada": "Exclusão em massa do RM recusada",
  "rm.exclusao_em_massa_liberada": "Exclusão em massa do RM liberada", "rm.nota_excluida": "Nota excluída no RM",
  "rm.nota_voltou": "Nota voltou do RM", "rm.titulo_excluido": "Título excluído no RM", "rm.titulo_voltou": "Título voltou do RM",
  "rm.vinculo_nao_refeito": "Vínculo não refeito pela sincronização",
  "conferencia.fila_arquivada": "Fila antiga arquivada",
  "siga.vinculo": "Processo do SIGA ligado ao protocolo ou à medição", "protocolo.siga": "Link do SIGA registrado",
  "siga.vinculo_desfeito": "Vínculo do SIGA desfeito", "siga.vinculo_medicao": "Processo do SIGA ligado à medição",
  "siga.classificacao": "Processo do SIGA classificado", "siga.encerramento": "Processo do SIGA encerrado",
  "siga.reabertura": "Processo do SIGA reaberto",
  "aditivo.criar": "Aditivo criado", "aditivo.atualizar": "Aditivo alterado", "aditivo.cancelar": "Aditivo cancelado",
  "aditivo.assinar": "Aditivo assinado", "aditivo.carga": "Aditivos carregados do legado",
  "contrato.criar": "Obra criada", "contrato.atualizar": "Obra alterada", "contrato.mudar_estado": "Situação da obra alterada",
  "contrato.encerramento": "Obra em encerramento", "cronograma.nova_versao": "Nova versão do cronograma",
  "certidao.marcar_estado": "Situação da certidão alterada", "certidao_tipo.criar": "Tipo de certidão criado",
  "certidao.registrar": "Certidão registrada", "certidao.nao_se_aplica": "Certidão marcada como não se aplica",
  "certidao.correcao_manual": "Certidão corrigida à mão", "certidao.arquivo_de_volta": "PDF da certidão guardado de novo",
  "regularidade.registrar": "Regularidade registrada", "regularidade.competencia_corrigida": "Competência da regularidade corrigida",
  "entidade.criar": "Entidade criada", "entidade.coligada_rm": "Coligada do RM da entidade", "entidade.desativar": "Entidade desativada",
  "correio.envio": "E-mail enviado", "correio.assinatura": "Assinatura de e-mail gravada", "correio.conta_conectada": "Conta Microsoft conectada",
  "copia_dono.reenviar": "Cópia de segurança por e-mail reenviada",
  "cadastro.aplicar": "Cadastro aplicado", "cadastro.orgao": "Cadastro: órgão", "cadastro.entidade": "Cadastro: entidade",
  "cadastro.consorciadas": "Cadastro: consorciadas", "cadastro.contrato": "Cadastro: obra", "cadastro.datas_base": "Cadastro: datas-base",
  "cadastro.fiscal": "Cadastro: fiscal", "cadastro.pleito": "Cadastro: pleito", "cadastro.instrumento": "Cadastro: instrumento",
  "cadastro.geral": "Cadastro: geral", "cadastro.espelho": "Cadastro: espelho", "cadastro.cronograma": "Cadastro: cronograma",
  "cadastro.custo": "Cadastro: custo", "cadastro.frc": "Cadastro: FRC", "cadastro.contrato_evento": "Cadastro: evento da obra",
  "cadastro.reajuste_previsoes": "Cadastro: previsões do reajuste", "cadastro.pleito_atendido": "Cadastro: pleito atendido",
  "cadastro.cronograma_superada": "Cadastro: cronograma superado",
  "licitacoes.favorita": "Licitação marcada como favorita", "licitacoes.favorita.remover": "Licitação tirada das favoritas",
  "licitacoes.descarte": "Licitação descartada", "licitacoes.descarte.desfazer": "Descarte de licitação desfeito",
  "licitacoes.etapa": "Etapa da licitação alterada", "licitacoes.conferencia": "Licitação conferida",
  "licitacoes.conferencia.desfazer": "Conferência de licitação desfeita", "licitacoes.corte": "Corte das licitações alterado",
  "licitacoes.mudancas_vistas": "Mudanças da licitação vistas", "licitacoes.analise.desfazer": "Análise da licitação desfeita",
  "carta_externa.registro": "Carta enviada por fora registrada", "carta_externa.remocao": "Registro da carta enviada por fora removido",
  "espelho.envio_externo_desfeito": "Registro do envio externo do espelho desfeito",
  "notas.envio_sem_a_outra_metade": "Envio da nota sem a outra metade do par liberado",
  "regularidade.correcao_manual": "Regularidade corrigida à mão",
  "siga.vinculo_medicao_desfeito_com_envio": "Vínculo do SIGA com a medição desfeito com o envio",
};
const ROTULO_ENTIDADE: Record<string, string> = {
  medicao: "Medição", boletim: "Boletim da medição", contrato: "Obra", usuario: "Usuário", entidade: "Entidade", orgao: "Órgão", instrumento: "Instrumento",
  aditivo: "Aditivo", cadastro: "Cadastro", cadastro_geral: "Cadastro geral", certidao: "Certidão", certidao_tipo: "Tipo de certidão",
  regularidade: "Regularidade", protocolo: "Protocolo", pleito: "Pleito", envio: "E-mail", nota: "Nota", nf: "Nota",
  fila_antiga: "Fila antiga", copia_dono: "Cópia de segurança por e-mail", copia_dono_envio: "Cópia de segurança por e-mail",
  nota_fiscal: "Nota fiscal", baixa: "Título", espelho: "Espelho", carta_externa: "Carta enviada por fora", frc_consorcio: "FRC do consórcio",
  siga_processo: "Processo do SIGA", licitacao: "Licitação", licitacao_par: "Par de licitações", licitacoes: "Licitações",
  rm_sincronizacao: "Sincronização com o RM", alerta_seguranca_envio: "E-mail de alerta de segurança", integridade: "Arquivos do sistema", sentinela: "Sentinela",
};

/** A acao de um evento em portugues; sem rotulo, o codigo legivel ("algo.novo_aqui" vira "Algo novo aqui"). */
export function rotuloAcao(acao: string): string {
  if (ROTULO_ACAO[acao]) return ROTULO_ACAO[acao];
  const texto = acao.replace(/[._]+/g, " ").trim();
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** O objeto de um evento: o nome que o servidor manda; sem ele, so' o tipo ("Nota fiscal"), sem o id do banco, que se le
 *  como numero de nota ou de medicao. A chave escrita do cadastro ("sessao_analise") fica. Sem entidade, "—". */
export function rotuloObjeto({ entidade, entidade_id: id, objeto }: Pick<Evento, "entidade" | "entidade_id" | "objeto">): string {
  if (objeto) return objeto;
  if (!entidade) return "—";
  const nome = ROTULO_ENTIDADE[entidade] ?? entidade.charAt(0).toUpperCase() + entidade.slice(1).replace(/_/g, " ");
  return id && !/^\d+$/.test(id) ? `${nome}: ${id.replace(/_/g, " ")}` : nome;
}

/** O registro que a auditoria gravou (`antes` ou `depois`); vazio quando nao ha' ou nao se le. */
function registro(texto: string | null | undefined): Record<string, unknown> {
  try {
    const d: unknown = JSON.parse(texto ?? "");
    return d && typeof d === "object" ? d as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** O que mudou na conta de uma pessoa, em palavras: criada, com outro perfil, desativada, reativada (o codigo gravado e' um
 *  so', `usuario.atualizar`, e dar acesso total saia igual a desativar) ou com a conta Microsoft que passou a enviar por ela.
 *  Null nos outros eventos e quando nada mudou. */
export function mudancaDoUsuario(ev: Pick<Evento, "acao" | "antes" | "depois">): { acao: string; detalhe: string | null } | null {
  const antes = registro(ev.antes), depois = registro(ev.depois);
  const perfil = (v: unknown) => PERFIS.find(p => p.id === v)?.rotulo ?? String(v);
  if (ev.acao === "usuario.criar" && depois.perfil) return { acao: rotuloAcao(ev.acao), detalhe: `como ${perfil(depois.perfil)}` };
  if (ev.acao === "correio.conta_conectada") {
    return { acao: rotuloAcao(ev.acao), detalhe: depois.conta ? `com ${String(depois.conta)}${depois.login_de ? `, o login de ${String(depois.login_de)}` : ""}`
      : "sem resposta da Microsoft sobre qual é a conta" };
  }
  if (ev.acao !== "usuario.atualizar") return null;
  const detalhe = depois.perfil && depois.perfil !== antes.perfil ? `de ${perfil(antes.perfil)} para ${perfil(depois.perfil)}` : null;
  if (typeof depois.ativo === "boolean" && depois.ativo !== Boolean(antes.ativo)) return { acao: depois.ativo ? "Usuário reativado" : "Usuário desativado", detalhe };
  return detalhe ? { acao: "Perfil alterado", detalhe } : null;
}

/** A acao do evento na coluna Ação: a do codigo ou, na conta de uma pessoa, o que mudou nela. */
export function rotuloDoEvento(ev: Pick<Evento, "acao" | "antes" | "depois">): string {
  return mudancaDoUsuario(ev)?.acao ?? rotuloAcao(ev.acao);
}

/** A nota desconsiderada (ou reconsiderada) pela correcao de cadastro so' aparece aqui, entao o objeto do evento traz a
 *  nota, o motivo e a fonte que a auditoria gravou ("NF 501. Motivo: … Fonte: …"). Null nos outros eventos. */
export function objetoDaCorrecaoDeNota(ev: Pick<Evento, "acao" | "depois">): string | null {
  if (ev.acao !== "nota.desconsiderar" && ev.acao !== "nota.reconsiderar") return null;
  const d = registro(ev.depois);
  if (d.numero == null) return null;
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().replace(/\.+$/, "") : null);
  const partes = [`NF ${String(d.numero)}`, texto(d.motivo) && `Motivo: ${texto(d.motivo)}`,
                  texto(d.substituida_por) && `Substituída por: ${texto(d.substituida_por)}`,
                  texto(d.fonte) && `Fonte: ${texto(d.fonte)}`];
  return partes.filter(Boolean).join(". ") + ".";
}

/** A entrada (certa ou recusada) mostra no Objeto a origem e o navegador que o login grava (`api_auth.login`, desde o
 *  #418): "Origem 10.0.0.12 · Edge 131". A troca de senha recusada traz antes o motivo. Null nos outros eventos e na
 *  entrada antiga, sem origem. */
export function objetoDoAcesso(ev: Pick<Evento, "acao" | "depois">): string | null {
  const troca = ev.acao === "usuario.senha_recusada";
  if (!troca && ev.acao !== "auth.login" && ev.acao !== "auth.login_falha") return null;
  const d = registro(ev.depois);
  if (typeof d.origem !== "string" || !d.origem) return null;
  return [troca && typeof d.motivo === "string" ? d.motivo : null, `Origem ${d.origem}`, typeof d.navegador === "string" && d.navegador ? d.navegador : null].filter(Boolean).join(" · ");
}

/** A tela do objeto de um evento, ou null quando ele nao tem tela (fica como texto). */
export function rotaDoObjeto(ev: Pick<Evento, "entidade" | "entidade_id" | "contrato_id">): Rota | null {
  const id = ev.entidade_id && /^[0-9]+$/.test(ev.entidade_id) ? Number(ev.entidade_id) : null;
  if (id === null || id < 1) return null;
  switch (ev.entidade) {
    case "contrato": return { tela: "obra", id, aba: "medicoes" };
    case "medicao": return ev.contrato_id ? { tela: "medicao", obra: ev.contrato_id, id } : null;
    case "protocolo": return ev.contrato_id ? { tela: "obra", id: ev.contrato_id, aba: "medicoes" } : null;
    case "usuario": return { tela: "admin", aba: "usuarios" };
    default: return null;
  }
}

// As areas do filtro de acao (prototipo: a acao agrupada por area). A acao cai na area pelo prefixo; as excecoes
// vem antes. A ordem e' a da lista do filtro.
const AREAS: { area: string; prefixos: string[] }[] = [
  { area: "Entrada e usuários", prefixos: ["auth.", "usuario."] },
  { area: "Medição", prefixos: ["medicao.", "espelho.", "protocolo.", "frc."] },
  { area: "Notas e RM", prefixos: ["nf.", "nota.", "rm.", "conferencia."] },
  { area: "Envios", prefixos: ["envio.", "notas.", "correio.", "copia_dono."] },
  { area: "Pleitos e reajuste", prefixos: ["pleito.", "reajuste.", "prorrogacao."] },
  { area: "Obras", prefixos: ["contrato.", "aditivo.", "cronograma."] },
  { area: "Documentos", prefixos: ["certidao", "regularidade.", "entidade."] },
  { area: "Cadastro", prefixos: ["cadastro."] },
  { area: "SIGA", prefixos: ["siga."] },
  { area: "Licitações", prefixos: ["licitacoes."] },
  { area: "Segurança", prefixos: ["seguranca."] },
];
const EXCECOES_DE_AREA: Record<string, string> = {
  "medicao.planilha_devolvida": "Envios",
  "protocolo.siga": "SIGA", "medicao.numero_siga": "SIGA", "medicao.planilha_envio": "Envios", "medicao.assinados_envio": "Envios",
  "espelho.enviar": "Envios", "espelho.envio_externo": "Envios", "protocolo.enviar": "Envios", "pleito.enviar": "Envios", "pleito.envio_externo": "Envios",
  "medicao.planilha_complemento": "Envios", "medicao.planilha_envio_desfeito": "Envios", "medicao.resposta_pedido_envio": "Envios",
  "medicao.numero_siga_desfeito": "SIGA", "espelho.envio_externo_desfeito": "Envios", "carta_externa.registro": "Envios", "carta_externa.remocao": "Envios",
};
export const OUTRA_AREA = "Outros";

/** A area de uma acao (o grupo dela no filtro). */
export function areaDaAcao(acao: string): string {
  if (EXCECOES_DE_AREA[acao]) return EXCECOES_DE_AREA[acao];
  return AREAS.find(a => a.prefixos.some(p => acao.startsWith(p)))?.area ?? OUTRA_AREA;
}

/** As acoes do filtro agrupadas por area, na ordem das areas e, dentro, pelo rotulo. */
export function acoesPorArea(acoes: string[]): { area: string; acoes: { acao: string; rotulo: string }[] }[] {
  const ordem = [...AREAS.map(a => a.area), OUTRA_AREA];
  const grupos = new Map<string, { acao: string; rotulo: string }[]>();
  for (const acao of acoes) {
    const area = areaDaAcao(acao);
    grupos.set(area, [...(grupos.get(area) ?? []), { acao, rotulo: rotuloAcao(acao) }]);
  }
  return ordem.filter(a => grupos.has(a))
    .map(area => ({ area, acoes: grupos.get(area)!.sort((x, y) => x.rotulo.localeCompare(y.rotulo, "pt-BR")) }));
}

export const MINIMO_DA_SEQUENCIA = 3;
export type LinhaAuditoria = { tipo: "evento"; ev: Evento }
  | { tipo: "sequencia"; chave: string; area: string; titulo: string; resumo: string; eventos: Evento[] };

/** As sequencias repetidas numa linha so' (a carga de cadastro que grava dezenas de eventos no mesmo minuto): eventos
 *  seguidos da mesma pessoa, no mesmo minuto e na mesma area, a partir de `MINIMO_DA_SEQUENCIA`. A linha diz a area (ou
 *  a acao, quando todas sao a mesma), quantos eventos e as acoes que entraram. */
export function agruparSequencias(eventos: Evento[]): LinhaAuditoria[] {
  const out: LinhaAuditoria[] = [];
  let i = 0;
  while (i < eventos.length) {
    const a = eventos[i];
    const chave = (e: Evento) => `${e.usuario_id ?? "s"}|${e.criado_em.slice(0, 16)}|${areaDaAcao(e.acao)}`;
    let j = i + 1;
    while (j < eventos.length && chave(eventos[j]) === chave(a)) j++;
    const bloco = eventos.slice(i, j);
    if (bloco.length >= MINIMO_DA_SEQUENCIA) {
      const rotulos = [...new Set(bloco.map(e => rotuloDoEvento(e).replace(/^Cadastro: /, "")))];
      const area = areaDaAcao(a.acao);
      const titulo = rotulos.length === 1 ? rotuloDoEvento(a) : area === "Cadastro" ? "Carga de cadastro" : area;
      const resumo = rotulos.length === 1 ? "" : rotulos.slice(0, 4).join(", ").toLowerCase() + (rotulos.length > 4 ? "…" : "");
      out.push({ tipo: "sequencia", chave: `${a.id}`, area, titulo, resumo, eventos: bloco });
    } else {
      for (const ev of bloco) out.push({ tipo: "evento", ev });
    }
    i = j;
  }
  return out;
}

/* ----------------------------------------------------------------------------------------------- cadastro */

// O documento que nao foi achado no cadastro. `desde` e' data (AAAA-MM-DD) ou competencia (AAAA-MM); `aba`, a da obra
// onde o documento se confere (nula: a ficha da obra).
export type PendenciaCadastro = { contrato_id: number; obra: string | null; obra_numero?: string | null; falta: string; desde: string | null;
                                  aba: "reajuste" | "prazos" | null };
export type AvisoSemData = { contrato_id: number | null; obra: string | null; obra_numero?: string | null; aviso: string };
export type CapaDiferente = { contrato_id: number; obra: string | null; obra_numero: string | null; medicao_id: number; titulo: string;
                              campo: string; formato: "data" | "dinheiro" | "texto"; na_capa: string | number | null;
                              no_cadastro: string | number | null; diferenca_centavos: number | null };
export type PendenciasCadastro = { documentos: PendenciaCadastro[]; sem_data: AvisoSemData[]; capa: CapaDiferente[];
                                   ultima_aplicacao: { aplicado_em: string; usuario: string | null } | null };

/** A mesma pendencia repetida por competencia na mesma obra vira uma linha so': "... entre 05/2022 e 05/2026 (49
 *  competências) ...", com o `desde` da primeira. So' a apresentacao. */
export function pendenciasAgrupadas(lista: PendenciaCadastro[]): PendenciaCadastro[] {
  const COMPETENCIA = /\b\d{2}\/\d{4}\b/;
  const grupos = new Map<string, PendenciaCadastro[]>();
  for (const p of lista) {
    const porCompetencia = p.desde?.length === 7 && COMPETENCIA.test(p.falta);
    const chave = porCompetencia ? `${p.contrato_id}|${p.falta.replace(COMPETENCIA, "#")}` : `${p.contrato_id}|${p.falta}|${p.desde}`;
    grupos.set(chave, [...(grupos.get(chave) ?? []), p]);
  }
  return [...grupos.values()].map(g => {
    if (g.length === 1) return g[0];
    const ordem = [...g].sort((a, b) => (a.desde ?? "").localeCompare(b.desde ?? ""));
    const mes = (p: PendenciaCadastro) => p.falta.match(COMPETENCIA)![0];
    return { ...ordem[0], falta: ordem[0].falta.replace(COMPETENCIA,
      `entre ${mes(ordem[0])} e ${mes(ordem[ordem.length - 1])} (${g.length} competências)`) };
  });
}

/** As linhas agrupadas pela obra, na ordem em que a obra aparece primeiro; sem obra, "Sem obra" no fim. */
export function porObra<T extends { contrato_id: number | null; obra: string | null; obra_numero?: string | null }>(l: T[]):
  { contrato_id: number | null; nome: string; itens: T[] }[] {
  const grupos = new Map<string, { contrato_id: number | null; nome: string; itens: T[] }>();
  for (const x of l) {
    const k = String(x.contrato_id ?? "sem");
    if (!grupos.has(k)) grupos.set(k, { contrato_id: x.contrato_id, nome: x.contrato_id === null ? "Sem obra" : textoDaObra({ obra: x.obra, obra_numero: x.obra_numero ?? null }), itens: [] });
    grupos.get(k)!.itens.push(x);
  }
  const lista = [...grupos.values()];
  return [...lista.filter(g => g.contrato_id !== null), ...lista.filter(g => g.contrato_id === null)];
}

/** A contagem da aba Cadastro: as pendencias que pedem acao (documentos agrupados, capa diferente e avisos sem data). */
export function contagemCadastro(p: PendenciasCadastro): number {
  return pendenciasAgrupadas(p.documentos).length + p.capa.length + p.sem_data.length;
}

/* ------------------------------------------------------------------------------------------------ envios */

export type MedicaoDoEnvio = { medicao_id: number; contrato_id: number; titulo: string; competencia: string | null;
                               obra: string | null; obra_numero: string | null };
export type Envio = {
  id: string; envio_id: number | null; tipo: string; codigo: string; meio: "sistema" | "externo"; quando: string; so_dia: boolean;
  conta: string | null; para: string[]; copia: string[]; cco: string[]; assunto: string | null;
  lista_anexos: { nome: string; tamanho: number | null }[]; anexos: number; contrato_id: number | null; obra: string | null;
  obra_numero: string | null; medicoes: MedicaoDoEnvio[];
  // o e-mail de teste que nao foi a quem esta' em `para` ("teste, foi para <endereco>")
  teste?: string | null;
  // a cobranca de certidoes conta uma vez por rodada
  rodada?: boolean; certidoes?: number; empresas?: { empresa: string; certidoes: string[] }[];
  // a copia por e-mail junta as partes
  partes?: number; partes_enviadas?: number; alerta?: string | null;
  // o envio externo registrado
  observacao?: string | null; numero_protocolo?: string | null; arquivo?: boolean; meio_externo?: string | null;
  versao?: number | null; registrado_em?: string | null;
  // o e-mail que nao saiu e ainda nao se resolveu (`falhas_envio`); `texto` e' o motivo pronto para a tela
  falha?: { motivo: "reconectar" | "erro"; texto: string; tentativas: number; primeira_em: string };
};
export type RespostaEnvios = { periodo: "30" | "7" | "todo"; desde: string | null; ate: string; tipos: { id: string; nome: string }[];
                               envios: Envio[] };

export type FiltroEnvios = { tipo?: string; meio?: string; conta?: string; obra?: string };

/** Os envios que passam nos filtros (`ignora`: o filtro que nao entra, para a contagem de cada opcao dele). */
export function filtrarEnvios(l: Envio[], f: FiltroEnvios, ignora?: keyof FiltroEnvios): Envio[] {
  return l.filter(e => (ignora === "tipo" || !f.tipo || e.tipo === f.tipo)
    && (ignora === "meio" || !f.meio || e.meio === f.meio)
    && (ignora === "conta" || !f.conta || e.conta === f.conta)
    && (ignora === "obra" || !f.obra || String(e.contrato_id ?? "") === f.obra
      || e.medicoes.some(m => String(m.contrato_id) === f.obra)));
}

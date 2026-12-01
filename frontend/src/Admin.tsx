import { Fragment, useEffect, useState } from "react";
import UltimosAcessos from "./Acessos";
import { contar } from "./formato";
import { rotuloPerfil } from "./navegacao";
import CaixaAviso from "./CaixaAviso";
import LiberarEnvio, { envioReservado, type Reserva } from "./LiberarEnvio";
import {
  ABAS_ADMIN, type PendenciasCadastro, campoDoErroDeUsuario, CATEGORIAS_REC, completarRec, contagemRec, contaRec, filtrarEventos, juntarPaginaRec, nfsPorEmissao, objetoDaCorrecaoDeNota, pendenciasAgrupadas, pessoaDoEvento,
  quantidadeRec,
  reconciliacaoDaObra, rotaDoObjeto, rotuloAcao, rotuloObjeto, rotuloRec, urlPaginaRec,
  type CategoriaRec, type Evento, type Reconciliacao,
} from "./administracao";
import { api, mensagemDeErro } from "./api";
import Falha from "./Falha";
import { nomeDaObra, type ObraLista } from "./listaObras";
import { tituloMedicao } from "./medicao";
import { brl, SeloDoEstado } from "./Medicoes";
import { trocarBusca, type AbaAdmin, type Busca } from "./rota";
import { Link } from "./Link";
import { fmtCompetencia, fmtDataHora, fmtDataPura, fmtDuracao, fmtHora } from "./tempo";
import "./admin.css";
import Rolagem from "./Rolagem";
import Selo, { Glifo } from "./Selo";
import type { Situacao } from "./situacao";
import { Abas } from "./Topo";
import NomeObra from "./NomeObra";

// Administracao (NAVEGACAO.md › Administracao), em abas na URL: Saude (a padrao: o RM, a reconciliacao em contagens e
// o backup), Reconciliacao (?categoria=, ?obra=), Usuarios (com a conta Microsoft de cada um) e Auditoria (?acao=,
// ?pessoa=, ?desde=). So' o admin chega aqui: o App manda os outros perfis para a entrada deles.

// bloqueado_ate: so' o bloqueio em vigor (hora de Cuiaba), null sem bloqueio (A-05, 10/10/2026)
interface Usr { id: number; nome: string; email: string; perfil: string; ativo: number; bloqueado_ate?: string | null; }

// Fase 5: integracao com o RM. `configurado` vem do ambiente do servidor; as rodadas sao a tabela
// rm_sincronizacoes, da mais nova para a mais antiga.
type Rodada = {
  id: number; disparo: string; estado: string; iniciado_em: string; terminado_em: string | null;
  nfs: number; baixas: number; alocacoes: number; sugestoes: number; recebimentos: number; erro: string | null;
  // #488: linhas do custo por tarefa e da baixa de estoque; null quando a rodada nao trouxe (falha em custo_erro)
  custo_tarefas?: number | null; estoque_baixas?: number | null; custo_erro?: string | null;
};
const contagem = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("pt-BR"));
type StatusRm = {
  configurado: boolean; ultima_sincronizacao: string | null; ultimo_erro: string | null;
  em_andamento: boolean; rodadas: Rodada[];
  // #603: aviso do retrato de custo vigente (linhas puladas), da última rodada que trouxe o custo
  custo_aviso?: string | null;
  // #755: a última rodada recusou uma exclusão em massa (notas demais deixaram de vir do RM); null sem recusa
  exclusao_aviso?: string | null;
};
// Bloco 9: fica so' quem conectou a propria conta para enviar e-mail; a conexao e' feita por cada pessoa em Minha conta.
type Conta = { usuario_id: number; nome: string; email: string; perfil: string; conectada: boolean; token_em: string | null };
// Issue #31: /api/admin/backup. O ultimo backup, o tamanho e a contagem vem do disco local; as tentativas e os erros
// (ultimo_*) moram na memoria do servidor e zeram quando ele reinicia. `atrasado` = mais de 2 h sem snapshot.
type Backup = { ultimo_backup: string | null; tamanho_bytes: number | null; guardados: number;
                copia_externa_configurada: boolean; atrasado: boolean;
                // *_erro: frase fixa em portugues (a excecao crua fica no log do servidor); *_erro_em: quando falhou
                ultimo_snapshot: string | null; ultimo_snapshot_erro: string | null; ultimo_snapshot_erro_em: string | null;
                ultima_copia_externa: string | null; ultima_copia_externa_erro: string | null;
                ultima_copia_externa_erro_em: string | null;
                // issue #55: copia de notas, espelhos, modelos e evidencias; aqui o *_erro ja' vem limpo do servidor
                // (o que faltou, ou "rodando ha N horas sem terminar"), sem caminho
                ultima_copia_arquivos?: string | null; ultima_copia_arquivos_erro?: string | null;
                ultima_copia_arquivos_erro_em?: string | null;
                ultima_copia_externa_arquivos?: string | null; ultima_copia_externa_arquivos_erro?: string | null;
                ultima_copia_externa_arquivos_erro_em?: string | null;
                // issue #419: copia cifrada semanal para a chave do dono (a data vem do disco)
                copia_dono_configurada?: boolean; copia_dono_atrasada?: boolean;
                ultima_copia_dono?: string | null; ultima_copia_dono_erro?: string | null; ultima_copia_dono_erro_em?: string | null;
                // issue #420: o envio dessa copia por e-mail (so' desta execucao do servidor)
                ultimo_envio_copia_dono?: string | null; ultimo_envio_copia_dono_erro?: string | null;
                ultimo_envio_copia_dono_erro_em?: string | null;
                // issue #482: a reserva interrompida do envio (de qualquer copia), com a linha a liberar
                copia_dono_presa?: (Reserva & { id: number }) | null };

// Issue #330: /api/admin/saude. ultima_leitura = quando o monitor do SIGA mandou a leitura mais recente (nulo: nunca leu)
type SaudeSiga = { ultima_leitura: string | null; atrasado: boolean; processos: number };
// Issue #418: o bloco Seguranca da mesma rota, montado por app/seguranca.py; `data` e' o instante UTC do que aconteceu
type ItemSeguranca = { nivel: string; mensagem: string; data: string };
// issue #424: por que os alertas por e-mail ao dono nao saem; `conectar`: falta conectar a conta de quem envia
type AlertasEmail = { erro: string | null; conectar?: boolean };

const ROTULO_ESTADO_RODADA: Record<string, string> = { success: "OK", failed: "Falhou", running: "Rodando" };
// A auditoria chega em paginas dos mais recentes; "Carregar mais" traz as anteriores e os filtros correm sobre
// tudo o que ja' chegou (a API aceita ate' 500 por pagina).
const LIMITE_AUDITORIA = 500;
type PaginaAuditoria = { cadeia_integra: boolean | null; ha_mais: boolean; eventos: Evento[] };
// Sem grupo escolhido, cada grupo da reconciliacao mostra as primeiras linhas; o resto abre pelo link dele.
const PRIMEIRAS = 10;

function mensagem(e: unknown): string {
  return mensagemDeErro(e);
}

// falha ao carregar: o proximo passo vai junto da mensagem da API
function falhaDeCarga(e: unknown): string {
  return `${mensagem(e)} Recarregue a página para tentar de novo.`;
}


function Erro({ texto, id }: { texto: string; id?: string }) {
  return <div className="cartao__corpo"><Falha id={id}>{texto}</Falha></div>;
}

// F-65: o resultado de uma rodada ou de um servico no vocabulario unico OK / Falhou / Rodando (cabeca do cartao e tabela)
function SeloRodada({ estado }: { estado: string }) {
  return (
    <Selo situacao={estado === "success" ? "feito" : estado === "failed" ? "critico" : estado === "running" ? "andamento" : undefined}>
      {ROTULO_ESTADO_RODADA[estado] ?? estado}
    </Selo>
  );
}


/* ------------------------------------------------------------------- saude */

// #768: as quatro situacoes da fundacao (feito, andamento, breve, critico), cada uma com o selo dela (glifo + palavra);
// "neutra" e' o que nao tem situacao a afirmar (carregando, nao configurado, sem leitura): fica sem selo.
type SituacaoSaude = Situacao | "neutra";
type Cartao = [titulo: string, valor: string, nota: string, situacao: SituacaoSaude, palavra?: string];
const PALAVRA_SITUACAO: Record<Situacao, string> = { feito: "Em dia", andamento: "Em andamento", breve: "Atenção", critico: "Falhou" };

/** Um item de situacao: titulo, o valor (a hora), o selo da situacao e a nota, so' quando ha' falha ou atraso. */
function CartaoSituacao({ titulo, valor, nota, situacao, palavra }: { titulo: string; valor: string; nota: string; situacao: SituacaoSaude; palavra?: string }) {
  return (
    <li className={`situacao situacao--${situacao}`}>
      <h2 className="situacao__titulo">{titulo}</h2>
      <span className="situacao__valor num">{valor}</span>
      {situacao !== "neutra" && <Selo situacao={situacao}>{palavra ?? PALAVRA_SITUACAO[situacao]}</Selo>}
      {nota && <span className="situacao__nota">{nota}</span>}
    </li>
  );
}

// o backup falhou: atrasado ou uma das tentativas de copia deu erro (o cartao de cima e o cartao Backup usam a mesma regra)
function backupFalhou(b: Backup | null | undefined): boolean {
  return !!b && (b.atrasado || !!b.ultimo_snapshot_erro || !!b.ultima_copia_externa_erro
    || !!b.ultima_copia_arquivos_erro || !!b.ultima_copia_externa_arquivos_erro
    || !!b.ultima_copia_dono_erro || !!b.copia_dono_atrasada || !!b.ultimo_envio_copia_dono_erro);
}

// O item "Ultimo backup" diz o que falhou ou atrasou. Falha do backup em si (snapshot e copias) e' critica; a copia do
// dono atrasada ou com erro, que tem o bloco dela no cartao Backup, so' pede atencao: o backup do banco esta' em dia.
function situacaoDoBackup(b: Backup): [nota: string, situacao: Situacao, palavra?: string] {
  if (b.atrasado) return ["atrasado: sem snapshot recente", "critico", "Atrasado"];
  if (b.ultimo_snapshot_erro) return ["o último snapshot falhou", "critico"];
  if (b.ultima_copia_externa_erro) return ["a cópia externa falhou", "critico"];
  if (b.ultima_copia_arquivos_erro) return ["a cópia dos arquivos falhou", "critico"];
  if (b.ultima_copia_externa_arquivos_erro) return ["a cópia externa dos arquivos falhou", "critico"];
  if (b.ultima_copia_dono_erro) return ["a cópia do dono falhou", "breve"];
  if (b.copia_dono_atrasada) return ["cópia do dono atrasada", "breve"];
  if (b.ultimo_envio_copia_dono_erro) return ["o envio da cópia do dono falhou", "breve"];
  return ["", "feito"];
}

/** O radar de licitacoes (fatia 4 da #906): a mesma leitura de "O radar nao le desde..." das paginas dele. */
/** `situacao`: o tom do cartao, do servidor (`licitacoes.saude`); nula sem leitura nenhuma. */
type SaudeRadar = { lido_em: string | null; atrasada: boolean; fontes_com_problema: number; situacao: "feito" | "critico" | null };

function Situacoes({ status, erroCarga, rodando, b, siga, radar }: {
  status: StatusRm | null; erroCarga: string; rodando: boolean; b: Backup | null | undefined; siga: SaudeSiga | null | undefined;
  radar: SaudeRadar | null | undefined;
}) {
  const neutro = (t: string, v: string, n: string): Cartao => [t, v, n, "neutra"];
  const T_BACKUP = "Último backup", T_EXTERNA = "Última cópia externa dos arquivos", T_RM = "Sincronização com o RM", T_SIGA = "Monitor do SIGA", T_RADAR = "Radar de licitações";
  const NAO_LEU = "recarregue a página para tentar de novo";
  // 1. ultimo backup
  const backup: Cartao = b === undefined ? neutro(T_BACKUP, "carregando…", "")
    : b === null ? neutro(T_BACKUP, "não foi possível ler", NAO_LEU)
    : [T_BACKUP, b.ultimo_backup ? fmtDataHora(b.ultimo_backup) : "—", ...situacaoDoBackup(b)];
  // 2. ultima copia externa dos arquivos (so' existe com pasta externa)
  const externa: Cartao = b === undefined ? neutro(T_EXTERNA, "carregando…", "")
    : b === null ? neutro(T_EXTERNA, "não foi possível ler", NAO_LEU)
    : b.ultima_copia_externa_arquivos_erro
      ? [T_EXTERNA, b.ultima_copia_externa_arquivos ? fmtDataHora(b.ultima_copia_externa_arquivos) : "—", "a última tentativa falhou", "critico"]
    : !b.copia_externa_configurada ? neutro(T_EXTERNA, "—", "")
    : b.ultima_copia_externa_arquivos
      ? [T_EXTERNA, fmtDataHora(b.ultima_copia_externa_arquivos), "", "feito"]
    : [T_EXTERNA, "nenhuma", "", "breve"];
  // 3. sincronizacao com o RM
  const rodadas = status?.rodadas ?? [];
  const ultima = rodadas[0] ?? null;
  const rm: Cartao = status === null ? neutro(T_RM, erroCarga ? "não foi possível ler" : "carregando…", erroCarga ? NAO_LEU : "")
    : !status.configurado ? neutro(T_RM, "não configurado", "")
    : rodando || status.em_andamento || ultima?.estado === "running" ? [T_RM, "rodando", "", "andamento"]
    : ultima === null ? neutro(T_RM, "—", "")
    : ultima.estado === "failed"
      ? [T_RM, `falhou em ${fmtDataHora(ultima.iniciado_em)}`, "", "critico"]
    // #755: a rodada terminou, mas recusou uma exclusao em massa; o aviso inteiro esta' no cartao das rodadas
    : status.exclusao_aviso
      ? [T_RM, fmtDataHora(ultima.terminado_em ?? ultima.iniciado_em), "exclusão em massa recusada", "breve"]
    : [T_RM, fmtDataHora(ultima.terminado_em ?? ultima.iniciado_em), "", "feito"];
  // 4. monitor do SIGA (issue #330): a hora da ultima leitura e quantos processos ele acompanha
  const monitor: Cartao = siga === undefined ? neutro(T_SIGA, "carregando…", "")
    : siga === null ? neutro(T_SIGA, "não foi possível ler", NAO_LEU)
    : siga.ultima_leitura === null ? neutro(T_SIGA, "—", "")
    : [T_SIGA, fmtDataHora(siga.ultima_leitura),
      `${siga.processos} ${siga.processos === 1 ? "processo" : "processos"}${siga.atrasado ? ", sem leitura recente" : ""}`,
      siga.atrasado ? "critico" : "feito", siga.atrasado ? "Atrasado" : undefined];
  // 5. radar de licitacoes (fatia 4 da #906): a hora da ultima leitura e as fontes com problema nela; o tom vem do
  // servidor, o mesmo da fonte com problema na pagina Fontes
  const problemas = radar?.fontes_com_problema ?? 0;
  const radarCartao: Cartao = radar === undefined ? neutro(T_RADAR, "carregando…", "")
    : radar === null ? neutro(T_RADAR, "não foi possível ler", NAO_LEU)
    : radar.lido_em === null || radar.situacao === null ? neutro(T_RADAR, "—", "")
    : [T_RADAR, fmtDataHora(radar.lido_em),
      [radar.atrasada ? "sem leitura recente" : "", problemas ? `${problemas} ${problemas === 1 ? "fonte" : "fontes"} com problema` : ""]
        .filter(Boolean).join(", "),
      radar.situacao, radar.atrasada ? "Atrasado" : problemas ? "Com problema" : undefined];
  return (
    <ul className="situacoes" aria-label="Situação do servidor">
      {[backup, externa, rm, monitor, radarCartao].map(([titulo, valor, nota, situacao, palavra]) => (
        <CartaoSituacao key={titulo} titulo={titulo} valor={valor} nota={nota} situacao={situacao} palavra={palavra} />
      ))}
    </ul>
  );
}

function Rodadas({ status, erroCarga }: { status: StatusRm | null; erroCarga: string }) {
  const ultima = status?.rodadas[0] ?? null;
  // #768: sem RM configurado e sem rodada, o painel seria so' o titulo; o motivo ja' esta' ao lado do botao
  if (status && !status.configurado && status.rodadas.length === 0 && !erroCarga && !status.custo_aviso) return null;
  return (
    <section className="cartao" aria-labelledby="titulo-rm">
      <div className="cartao__cabeca cartao__cabeca--quebra">
        <h2 className="cartao__titulo" id="titulo-rm">Rodadas de sincronização com o RM</h2>
      </div>
      {erroCarga && <Erro texto={erroCarga} />}

      {status?.custo_aviso && <div className="cartao__corpo"><CaixaAviso nivel="atencao" role="status">{status.custo_aviso}</CaixaAviso></div>}
      {status?.exclusao_aviso && <div className="cartao__corpo"><CaixaAviso nivel="atencao" role="status">{status.exclusao_aviso}</CaixaAviso></div>}

      {status?.configurado && ultima === null && <div className="vazio vazio--curto"><p>Nenhuma rodada.</p></div>}

      {status && status.rodadas.length > 0 && (
        <Rolagem rotulo="Rodadas de sincronização com o RM">
          <table className="tabela tabela--densa adm-rodadas">
            <caption className="sr-only">Últimas rodadas de sincronização com o RM</caption>
            <thead>
              <tr>
                <th scope="col">Início</th><th scope="col">Disparo</th><th scope="col">Duração</th><th scope="col">Resultado</th>
                <th scope="col" className="col-num">NFs</th><th scope="col" className="col-num">Baixas</th>
                <th scope="col" className="col-num">Alocadas</th><th scope="col" className="col-num">Ambíguas</th>
                <th scope="col" className="col-num">Recebidas</th>
                <th scope="col" className="col-num">Custo por tarefa</th><th scope="col" className="col-num">Baixa de estoque</th>
              </tr>
            </thead>
            <tbody>
              {status.rodadas.map((r, i) => (
                <tr key={r.id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                  <td className="num">{fmtDataHora(r.iniciado_em)}</td>
                  <td>{r.disparo}</td>
                  <td className="num">{r.terminado_em ? fmtDuracao(r.iniciado_em, r.terminado_em) : "—"}</td>
                  <td>
                    {/* a rodada que deu certo e' o estado comum: so' a palavra; o selo fica para a que falhou ou roda */}
                    {r.estado === "success" ? ROTULO_ESTADO_RODADA.success : <SeloRodada estado={r.estado} />}
                    {r.erro && <div className="campo__nota situacao__erro">{r.erro}</div>}
                    {r.custo_erro && <div className="campo__nota situacao__erro">Custos e estoque não atualizados.</div>}
                  </td>
                  <td className="col-num num">{r.nfs.toLocaleString("pt-BR")}</td>
                  <td className="col-num num">{r.baixas.toLocaleString("pt-BR")}</td>
                  <td className="col-num num">{r.alocacoes.toLocaleString("pt-BR")}</td>
                  <td className="col-num num">{r.sugestoes.toLocaleString("pt-BR")}</td>
                  <td className="col-num num">{r.recebimentos.toLocaleString("pt-BR")}</td>
                  <td className="col-num num">{contagem(r.custo_tarefas)}</td>
                  <td className="col-num num">{contagem(r.estoque_baixas)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rolagem>
      )}
    </section>
  );
}

/** As contagens da reconciliacao; cada uma leva ao grupo dela na aba Reconciliacao. */
function ReconciliacaoResumo({ versao }: { versao: number }) {
  const [rec, setRec] = useState<Reconciliacao | null>(null);
  const [erro, setErro] = useState("");
  useEffect(() => {
    api<Reconciliacao>("/api/rm/reconciliacao").then(r => { setRec(completarRec(r)); setErro(""); }).catch(e => setErro(falhaDeCarga(e)));
  }, [versao]);
  return (
    <section className="cartao" aria-labelledby="titulo-rec-resumo">
      <div className="cartao__cabeca cartao__cabeca--quebra">
        <h2 className="cartao__titulo" id="titulo-rec-resumo">Reconciliação RM × dashboard</h2>
      </div>
      {erro && <Erro texto={erro} />}
      {!rec && !erro && <div className="vazio"><p>Carregando…</p></div>}
      {rec && (
        <ul className="contagens cartao__corpo">
          {CATEGORIAS_REC.map(c => {
            const { n } = contaRec(rec, rec, c.id, false);
            const dado = (
              <>
                <span className="dado__valor num">{quantidadeRec(n)}</span>{" "}
                <span className="contagem__rotulo">{rotuloRec(c.id, n)}</span>
              </>
            );
            return (
              <li key={c.id}>{n === 0 ? <div className="dado">{dado}</div> : (
                <Link className="dado contagem" para={{ tela: "admin", aba: "reconciliacao" }} busca={{ categoria: c.id }}
                  aria-label={contagemRec(c.id, n)}>{dado}</Link>
              )}</li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A falha de uma copia, so' quando ha' falha: a linha da copia que deu certo nao aparece. */
function LinhaBackup({ rotulo, em, erro, erroEm }: { rotulo: string; em: string | null; erro: string | null; erroEm: string | null }) {
  if (!erro) return null;
  return (
    <CaixaAviso nivel="critico">
      {rotulo}: a última tentativa{erroEm ? `, em ${fmtDataHora(erroEm)},` : ""} falhou ({erro}).{em ? ` A última que deu certo foi em ${fmtDataHora(em)}.` : ""}
    </CaixaAviso>
  );
}

// Issue #482: a reserva liberada pode ser de uma copia anterior, ja' apagada: nada a "enviar de novo"
const LIBERADA = "Reserva removida. Nenhum e-mail foi enviado.";

/** Issue #419: a copia cifrada para a chave do dono e o botao que a gera na hora (a rota so' aceita admin). */
function CopiaDono({ b, aoGerar }: { b: Backup; aoGerar: () => void }) {
  const [gerando, setGerando] = useState(false);
  const [reenviando, setReenviando] = useState(false);
  const [erro, setErro] = useState("");
  const [enviada, setEnviada] = useState("");
  const [presa, setPresa] = useState<{ id: number; reserva: Reserva } | null>(null);
  async function gerar() {
    setErro(""); setEnviada(""); setPresa(null); setGerando(true);
    try {
      const r = await api<{ arquivo: string; emails?: number; partes?: number | null; completo?: boolean }>(
        "/api/admin/copia-dono", { method: "POST" });
      // issue #420: so' confirma o envio com todas as partes enviadas; o motivo da falha vem no erro do envio, relido
      // da Saude
      if (r.completo) setEnviada(`Cópia do dono gerada e enviada por e-mail (${contar(r.emails ?? 0, "e-mail", "e-mails")}).`);
      else if (r.emails && r.partes) setErro(`Cópia do dono gerada, mas não saiu inteira por e-mail: ${r.emails} de ${r.partes} e-mails enviados.`);
      else if (r.completo === false) setErro("Cópia do dono gerada, mas não saiu por e-mail.");
      aoGerar();
    } catch (e) {
      setErro(mensagem(e));
    } finally { setGerando(false); }
  }
  // Issue #420: a copia mais recente sai de novo por e-mail
  async function reenviar() {
    setErro(""); setEnviada(""); setPresa(null); setReenviando(true);
    try {
      const r = await api<{ arquivo: string; emails: number; resultado_auditado?: boolean }>(
        "/api/admin/copia-dono/reenviar", { method: "POST" });
      setEnviada(`Cópia do dono enviada por e-mail (${contar(r.emails, "e-mail", "e-mails")}).`
        + (r.resultado_auditado === false ? " O resultado não ficou na auditoria (banco ocupado); não envie de novo." : ""));
      aoGerar();
    } catch (e) {
      setErro(mensagem(e));
      // reserva presa: o 409 traz a linha a liberar, e a liberacao aparece ao lado do aviso
      if (envioReservado(e) && typeof e.corpo.id === "number") setPresa({ id: e.corpo.id, reserva: e.corpo });
    } finally { setReenviando(false); }
  }
  // a reserva presa vem do 409 do "Reenviar" ou, sem clicar, da Saude (issue #482: inclusive a de uma copia
  // anterior); a chave remonta a liberacao quando a Saude passa a mostrar a proxima parte presa
  const liberar = presa ?? (b.copia_dono_presa ? { id: b.copia_dono_presa.id, reserva: b.copia_dono_presa } : null);
  return (
    <div className="cartao__corpo pilha pilha--curta">
      <p className="saude-dado">
        {!b.copia_dono_configurada ? "Cópia do dono não configurada"
          : <><span className="saude-dado__rotulo">Cópia do dono<span className="sr-only">: </span></span>
              <span className="saude-dado__valor num">{b.ultima_copia_dono ? fmtDataHora(b.ultima_copia_dono) : "—"}</span></>}
      </p>
      {b.copia_dono_configurada && b.copia_dono_atrasada && (
        <CaixaAviso nivel="critico">
          {`Cópia do dono atrasada: ${b.ultima_copia_dono ? `a última foi em ${fmtDataHora(b.ultima_copia_dono)}, há mais de 8 dias.`
            : "nenhuma cópia gerada ainda."}`}
        </CaixaAviso>
      )}
      <LinhaBackup rotulo="Cópia do dono" em={b.ultima_copia_dono ?? null} erro={b.ultima_copia_dono_erro ?? null}
        erroEm={b.ultima_copia_dono_erro_em ?? null} />
      <LinhaBackup rotulo="Envio da cópia do dono" em={b.ultimo_envio_copia_dono ?? null}
        erro={b.ultimo_envio_copia_dono_erro ?? null} erroEm={b.ultimo_envio_copia_dono_erro_em ?? null} />
      {erro && <Falha>{erro}</Falha>}
      {liberar && (
        <LiberarEnvio key={liberar.id} tabela="copia_dono_envios" id={liberar.id} reserva={liberar.reserva}
          textoLiberado={LIBERADA}
          aoLiberar={() => { setErro(""); setPresa(null); setEnviada(LIBERADA); aoGerar(); }} />
      )}
      <div role="status">{enviada && !erro && <p className="adm-feito"><Glifo situacao="feito" />{enviada}</p>}</div>
      <div className="acoes-saude">
        <button type="button" className="btn btn--pequeno" onClick={gerar} disabled={gerando || reenviando}>
          {gerando ? "Gerando…" : "Gerar cópia do dono agora"}
        </button>
        {b.copia_dono_configurada && b.ultima_copia_dono && (
          <button type="button" className="btn btn--pequeno" onClick={reenviar} disabled={gerando || reenviando}>
            {reenviando ? "Enviando…" : "Reenviar cópia do dono"}
          </button>
        )}
      </div>
    </div>
  );
}

// b: undefined = carregando; null = nao deu para ler
function Backup({ b, aoGerar }: { b: Backup | null | undefined; aoGerar: () => void }) {
  const falhou = backupFalhou(b);
  // as falhas deste bloco; a copia do dono atrasada ou com erro aparece no bloco dela, logo abaixo
  const temLinha = !!b && (b.atrasado || !!b.ultimo_snapshot_erro || !!b.ultima_copia_externa_erro
    || !!b.ultima_copia_arquivos_erro || !!b.ultima_copia_externa_arquivos_erro);
  return (
    <section className="cartao" aria-labelledby="titulo-backup">
      <div className="cartao__cabeca cartao__cabeca--quebra">
        <h2 className="cartao__titulo" id="titulo-backup">Backup</h2>
        {/* o resultado de relance: Falhou se esta atrasado ou uma das tentativas falhou; OK com backup em dia */}
        {b && (falhou ? <SeloRodada estado="failed" /> : b.ultimo_backup ? <SeloRodada estado="success" /> : null)}
      </div>
      {(b === undefined || b === null || temLinha) && (
        <div className="cartao__corpo pilha pilha--curta">
          {b === undefined ? <p>Carregando…</p>
            : b === null ? <Falha>Não foi possível ler o estado do backup; recarregue a página para tentar de novo.</Falha>
            : <>
                {b.atrasado && (
                  <CaixaAviso nivel="critico" role="alert">
                    {`Backup atrasado: ${b.ultimo_backup ? `o último foi em ${fmtDataHora(b.ultimo_backup)}, há mais de 2 horas.`
                      : "nenhum backup guardado neste servidor."} Confira a tarefa do servidor e a pasta de backups.`}
                  </CaixaAviso>
                )}
                <LinhaBackup rotulo="Último snapshot" em={b.ultimo_snapshot} erro={b.ultimo_snapshot_erro} erroEm={b.ultimo_snapshot_erro_em} />
                <LinhaBackup rotulo="Última cópia externa" em={b.ultima_copia_externa} erro={b.ultima_copia_externa_erro} erroEm={b.ultima_copia_externa_erro_em} />
                {/* issue #55: notas, espelhos, modelos e evidencias */}
                <LinhaBackup rotulo="Última cópia dos arquivos" em={b.ultima_copia_arquivos ?? null} erro={b.ultima_copia_arquivos_erro ?? null}
                  erroEm={b.ultima_copia_arquivos_erro_em ?? null} />
                <LinhaBackup rotulo="Última cópia externa dos arquivos" em={b.ultima_copia_externa_arquivos ?? null}
                  erro={b.ultima_copia_externa_arquivos_erro ?? null} erroEm={b.ultima_copia_externa_arquivos_erro_em ?? null} />
              </>}
        </div>
      )}
      {b && <CopiaDono b={b} aoGerar={aoGerar} />}
    </section>
  );
}

// itens: undefined = carregando; null = nao deu para ler. Sem item, so' o selo na cabeca, como o Backup em dia; o selo
// diz "nenhum alerta" e nao "OK" (gate Sol S1): o bloco confere os alertas que conhece, nao a seguranca inteira.
// `fora`: quantos itens mais antigos a API deixou fora da lista (ela devolve no maximo 20, gate Sol S3).
/** O mesmo alerta repetido (a conferencia roda todo dia e grava de novo o que continua errado) vira uma caixa so', com
 *  a data da ultima vez, quantas vezes veio e desde quando. A ordem e' a do primeiro de cada grupo (o mais novo). */
function alertasAgrupados(itens: ItemSeguranca[]): { nivel: string; mensagem: string; ultima: string; primeira: string; vezes: number }[] {
  const grupos = new Map<string, { nivel: string; mensagem: string; ultima: string; primeira: string; vezes: number }>();
  for (const i of itens) {
    const chave = `${i.nivel}|${i.mensagem}`;
    const g = grupos.get(chave);
    if (!g) grupos.set(chave, { nivel: i.nivel, mensagem: i.mensagem, ultima: i.data, primeira: i.data, vezes: 1 });
    else { g.vezes += 1; if (i.data > g.ultima) g.ultima = i.data; if (i.data < g.primeira) g.primeira = i.data; }
  }
  return [...grupos.values()];
}

function Seguranca({ itens, fora, aviso, alertas }: { itens: ItemSeguranca[] | null | undefined; fora: number; aviso?: string | null; alertas?: AlertasEmail | null }) {
  return (
    <section className="cartao" aria-labelledby="titulo-seguranca">
      <div className="cartao__cabeca cartao__cabeca--quebra">
        <h2 className="cartao__titulo" id="titulo-seguranca">Segurança</h2>
        {itens?.length === 0 && <Selo situacao="feito">nenhum alerta</Selo>}
      </div>
      {(aviso || alertas?.erro || itens === undefined || itens === null || itens.length > 0) && (
        <div className="cartao__corpo pilha pilha--curta">
          {aviso && <CaixaAviso nivel="atencao">{aviso}</CaixaAviso>}
          {/* issue #424: por que os alertas por e-mail ao dono nao saem */}
          {alertas?.erro && (
            <CaixaAviso nivel="atencao">
              Alertas de segurança por e-mail: {alertas.erro}.{alertas.conectar && <> <Link para={{ tela: "conta" }}>Minha conta</Link></>}
            </CaixaAviso>
          )}
          {itens === undefined ? <p>Carregando…</p>
            : itens === null ? <Falha>Não foi possível ler a segurança; recarregue a página para tentar de novo.</Falha>
            : itens.length === 0 ? null : <>
                {alertasAgrupados(itens).map(g => (
                  <CaixaAviso key={`${g.nivel}-${g.mensagem}`} nivel={g.nivel === "atencao" ? "atencao" : "critico"}>
                    {g.mensagem}, em {fmtDataHora(g.ultima)}.{g.vezes > 1 && ` ${g.vezes} vezes desde ${fmtDataHora(g.primeira)}.`}
                  </CaixaAviso>
                ))}
                {fora > 0 && <p>Mais {contar(fora, "alerta anterior", "alertas anteriores")}.</p>}
              </>}
        </div>
      )}
    </section>
  );
}

function Saude() {
  const [status, setStatus] = useState<StatusRm | null>(null);
  // erroCarga: nao deu para ler o estado do RM; erro/concluida: o resultado de "Sincronizar agora"
  const [erroCarga, setErroCarga] = useState("");
  const [erro, setErro] = useState("");
  const [rodando, setRodando] = useState(false);
  const [concluida, setConcluida] = useState("");
  // undefined = carregando; null = nao deu para ler
  const [b, setB] = useState<Backup | null | undefined>(undefined);
  const [siga, setSiga] = useState<SaudeSiga | null | undefined>(undefined);
  const [radar, setRadar] = useState<SaudeRadar | null | undefined>(undefined);
  const [seguranca, setSeguranca] = useState<ItemSeguranca[] | null | undefined>(undefined);
  const [segurancaFora, setSegurancaFora] = useState(0);
  const [avisoSentinela, setAvisoSentinela] = useState<string | null>(null);
  const [alertas, setAlertas] = useState<AlertasEmail | null>(null);
  // depois de "Sincronizar agora", as contagens da reconciliacao sao lidas de novo
  const [versao, setVersao] = useState(0);

  const carregar = () => api<StatusRm>("/api/rm/status").then(s => { setStatus(s); setErroCarga(""); }).catch(e => setErroCarga(falhaDeCarga(e)));
  const carregarBackup = () => api<Backup>("/api/admin/backup").then(setB).catch(() => setB(null));
  useEffect(() => {
    carregar();
    carregarBackup();
    api<{ siga: SaudeSiga; radar?: SaudeRadar; seguranca?: ItemSeguranca[]; seguranca_fora?: number; sentinela?: { roda: boolean; mensagem: string | null }; alertas_seguranca?: AlertasEmail }>("/api/admin/saude")
      // sem o campo nao ha' o que afirmar: "nao foi possivel ler", nunca o selo de quem conferiu e nao achou nada
      .then(r => { setSiga(r.siga); setRadar(r.radar ?? null); setSeguranca(r.seguranca ?? null); setSegurancaFora(r.seguranca_fora ?? 0); setAvisoSentinela(r.sentinela?.mensagem ?? null); setAlertas(r.alertas_seguranca ?? null); })
      .catch(() => { setSiga(null); setRadar(null); setSeguranca(null); });
  }, []);

  async function sincronizar() {
    setErro(""); setConcluida(""); setRodando(true);
    try {
      const r = await api<{ estado: string; erro?: string }>("/api/rm/sincronizar", { method: "POST" });
      if (r.estado === "failed") setErro(`A sincronização falhou: ${r.erro ?? "erro desconhecido"}`);
      else if (r.estado === "success") setConcluida("Sincronização concluída.");
      await carregar();
      setVersao(v => v + 1);
    } catch (e) {
      setErro(mensagem(e));
    } finally { setRodando(false); }
  }

  const ultima = status?.rodadas[0] ?? null;
  // a ultima que deu certo: a rodada mais nova com sucesso (fica no banco); sem nenhuma entre as 10, a da memoria do
  // servidor (zera quando ele reinicia)
  const ultimaBoa = status?.rodadas.find(r => r.estado === "success") ?? null;
  const quandoBoa = ultimaBoa ? ultimaBoa.terminado_em ?? ultimaBoa.iniciado_em : status?.ultima_sincronizacao ?? null;
  return (
    <div className="saude pilha">
      <Situacoes status={status} erroCarga={erroCarga} rodando={rodando} b={b} siga={siga} radar={radar} />

      {status?.configurado && ultima?.estado === "failed" && !rodando && !erro && (
        <CaixaAviso nivel="critico">
          Última rodada: falhou em {fmtDataHora(ultima.iniciado_em)} ({ultima.disparo}). {ultima.erro ?? "Erro desconhecido."}
          {quandoBoa ? ` A última que deu certo foi em ${fmtDataHora(quandoBoa)}.` : ""}
        </CaixaAviso>
      )}

      <div className="acoes-saude">
        <button type="button" className="btn btn--primario" onClick={sincronizar} disabled={rodando || !status?.configurado || status.em_andamento || ultima?.estado === "running"}>
          {rodando ? "Sincronizando…" : "Sincronizar agora"}
        </button>
        {/* so' o motivo do bloqueio do botao, quando ha' */}
        {status && !status.configurado && <CaixaAviso nivel="trava" como="span">O RM não está configurado neste servidor.</CaixaAviso>}
        {status?.configurado && !rodando && (status.em_andamento || ultima?.estado === "running") && <Selo situacao="andamento">Uma rodada está em andamento.</Selo>}
      </div>
      {erro && <Falha>{erro}</Falha>}
      <div role="status">{concluida && !erro && <p className="adm-feito"><Glifo situacao="feito" />{concluida}</p>}</div>

      <Rodadas status={status} erroCarga={erroCarga} />

      <div className="saude-lado">
        <ReconciliacaoResumo versao={versao} />
        <Backup b={b} aoGerar={carregarBackup} />
        <Seguranca itens={seguranca} fora={segurancaFora} aviso={avisoSentinela} alertas={alertas} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ reconciliacao */

// `conta`: o total do grupo (contaRec); `carregadas`: as linhas que ja' chegaram da API (no recorte da obra);
// `mostrando`: as que a tabela mostra. "Ver as N linhas" abre o grupo; "Carregar mais" (`mais`) traz a pagina seguinte.
function Grupo({ id, titulo, conta, carregadas, mostrando, verTodas, mais, children }: {
  id: CategoriaRec; titulo: string; conta: { n: number; piso: boolean; haMais: boolean }; carregadas: number; mostrando: number;
  verTodas: React.ReactNode; mais: React.ReactNode; children: React.ReactNode;
}) {
  const { piso, haMais } = conta;
  return (
    <section className={`cartao adm-grupo${carregadas === 0 ? " adm-grupo--vazio" : ""}`} aria-labelledby={`titulo-rec-${id}`}>
      <div className="cartao__cabeca">
        <h2 className="cartao__titulo" id={`titulo-rec-${id}`}>{titulo}</h2>
      </div>
      {/* com `piso` ainda ha' linhas por carregar: o grupo nao esta' vazio, so' a pagina carregada */}
      {carregadas === 0 ? <p className="adm-grupo__vazio">{piso ? "Nenhuma linha entre as carregadas." : "Nenhuma linha."}</p> : children}
      {mostrando < carregadas && <div className="cartao__corpo">{verTodas}</div>}
      {mostrando === carregadas && haMais && <div className="cartao__corpo">{mais}</div>}
    </section>
  );
}

function ReconciliacaoAba({ busca }: { busca: Busca }) {
  const [rec, setRec] = useState<Reconciliacao | null>(null);
  const [erro, setErro] = useState("");
  // as obras dao o nome e o filtro; a alocacao desfeita acha a obra pelo instrumento (a API nao manda o id nela)
  const [obras, setObras] = useState<ObraLista[] | null | undefined>(undefined);
  // #22: o grupo cuja pagina seguinte esta' chegando, e o erro dela (fica junto do botao do grupo)
  const [carregando, setCarregando] = useState<CategoriaRec | null>(null);
  const [erroMais, setErroMais] = useState<{ c: CategoriaRec; texto: string } | null>(null);
  useEffect(() => {
    api<Reconciliacao>("/api/rm/reconciliacao").then(r => setRec(completarRec(r))).catch(e => setErro(falhaDeCarga(e)));
    api<ObraLista[]>("/api/contratos").then(setObras).catch(() => setObras(null));
  }, []);

  function carregarMais(c: CategoriaRec) {
    if (!rec || carregando) return;
    setCarregando(c); setErroMais(null);
    api<Reconciliacao>(urlPaginaRec(rec, c))
      .then(p => setRec(r => r && juntarPaginaRec(r, c, p)))
      .catch(e => setErroMais({ c, texto: mensagem(e) }))
      .finally(() => setCarregando(null));
  }

  const categoria = CATEGORIAS_REC.find(c => c.id === busca.categoria)?.id ?? null;
  const obraId = busca.obra && /^\d+$/.test(busca.obra) ? Number(busca.obra) : null;
  const porId = new Map((obras ?? []).map(o => [o.id, o]));
  const porInstrumento = new Map((obras ?? []).map(o => [o.numero_instrumento, o]));
  const obra = obraId === null ? null : porId.get(obraId) ?? null;
  const aqui = { tela: "admin" as const, aba: "reconciliacao" as const };
  const com = (m: Record<string, string | null>): Busca => {
    const b: Busca = { ...busca };
    for (const [k, v] of Object.entries(m)) { if (v === null) delete b[k]; else b[k] = v; }
    return b;
  };

  if (erro) return <section className="cartao"><Erro texto={erro} /></section>;
  // com obra na URL, espera a lista de obras: sem ela, as alocacoes desfeitas da obra nao se acham (o "0" seria falso)
  if (!rec || (obraId !== null && obras === undefined)) return <section className="cartao"><div className="vazio"><p>Carregando…</p></div></section>;
  // sem a lista de obras (falhou), o filtro por obra fica desligado
  const filtro = obraId !== null && obras !== null ? { id: obraId, numero_instrumento: obra?.numero_instrumento ?? null } : null;
  const d = reconciliacaoDaObra(rec, filtro);
  const mostra = (c: CategoriaRec) => categoria === null || categoria === c;
  const quantas = (n: number) => (categoria === null ? Math.min(n, PRIMEIRAS) : n);
  const conta = (c: CategoriaRec) => contaRec(rec, d, c, filtro !== null);
  const verTodas = (c: CategoriaRec) => {
    const { n, piso } = conta(c);
    return <Link para={aqui} busca={com({ categoria: c })}>Ver as {quantidadeRec(n, piso)} linhas</Link>;
  };
  const mais = (c: CategoriaRec) => (
    <>
      {erroMais?.c === c && <Falha>{erroMais.texto}</Falha>}
      <button type="button" className="btn btn--pequeno" onClick={() => carregarMais(c)} disabled={carregando !== null}>
        {carregando === c ? "Carregando…" : "Carregar mais"}
      </button>
    </>
  );
  const nomeObra = (id: number, instrumento: string) => {
    const o = porId.get(id);
    return <Link className="nome-link" para={{ tela: "obra", id, aba: "medicoes" }}>{o ? <NomeObra obra={nomeDaObra(o)} numero={o.obra_numero} /> : instrumento}</Link>;
  };
  const obrasOrdenadas = [...(obras ?? [])].sort((a, b) => nomeDaObra(a).localeCompare(nomeDaObra(b), "pt-BR"));
  const linhas = CATEGORIAS_REC.filter(c => mostra(c.id)).reduce((soma, c) => soma + d[c.campo].length, 0);

  return (
    <>
      <section className="cartao" aria-labelledby="titulo-rec-filtros">
        <div className="cartao__cabeca">
          <h2 className="cartao__titulo" id="titulo-rec-filtros">Reconciliação RM × dashboard</h2>
        </div>
        <div className="cartao__corpo adm-filtros">
          <p className="escolhas adm-filtros__grupos">
            <span className="adm-filtros__rotulo">Grupo</span>
            <Link className="escolha" para={aqui} busca={com({ categoria: null })} aria-current={categoria === null ? "true" : undefined}>todos</Link>
            {CATEGORIAS_REC.map(c => (
              <Link key={c.id} className="escolha" para={aqui} busca={com({ categoria: c.id })} aria-current={categoria === c.id ? "true" : undefined}>{c.titulo}</Link>
            ))}
          </p>
          <div className="form-inline">
            <div className="campo">
              <label className="campo__rotulo" htmlFor="rec-obra">Obra</label>
              <select id="rec-obra" value={obraId ?? ""} onChange={e => trocarBusca({ obra: e.target.value || null })}>
                <option value="">Todas</option>
                {obraId !== null && !obra && <option value={obraId}>obra {obraId}</option>}
                {obrasOrdenadas.map(o => <option key={o.id} value={o.id}>{nomeDaObra(o)}</option>)}
              </select>
            </div>
          </div>
          {/* so' a contagem do recorte na regiao viva: trocar o grupo ou a obra refaz as tabelas */}
          <span className="sr-only" role="status">{linhas === 1 ? "1 linha" : `${linhas.toLocaleString("pt-BR")} linhas`}</span>
          {obras === null && <Falha>Não foi possível ler as obras: o filtro por obra fica desligado e as alocações desfeitas ficam sem link. Recarregue a página para tentar de novo.</Falha>}
        </div>
      </section>

      {mostra("nfs") && (
        <Grupo id="nfs" titulo="NFs sem medição" conta={conta("nfs")} carregadas={d.nfs_sem_medicao.length}
          mostrando={quantas(d.nfs_sem_medicao.length)} verTodas={verTodas("nfs")} mais={mais("nfs")}>
          <Rolagem rotulo="NFs sem medição">
            <table className="tabela">
              <caption className="sr-only">NFs do RM sem medição na dashboard</caption>
              <thead><tr><th scope="col">NF</th><th scope="col" className="col-num">Coligada</th><th scope="col">Emissão</th>
                <th scope="col" className="col-num">Valor</th><th scope="col">Campo livre 1 (RM)</th></tr></thead>
              <tbody>
                {nfsPorEmissao(d.nfs_sem_medicao).slice(0, quantas(d.nfs_sem_medicao.length)).map((n, i) => (
                  <tr key={n.id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td className="num">{n.numero}{n.serie ? `/${n.serie}` : ""}</td><td className="col-num num">{n.coligada}</td>
                    <td className="num">{n.emissao ? fmtDataPura(n.emissao) : "sem data"}</td>
                    <td className="col-num dinheiro num">{brl(n.valor_centavos)}</td><td>{n.campo_livre1 ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}

      {mostra("medicoes") && (
        <Grupo id="medicoes" titulo="Medições sem NF do RM" conta={conta("medicoes")} carregadas={d.medicoes_sem_nf.length}
          mostrando={quantas(d.medicoes_sem_nf.length)} verTodas={verTodas("medicoes")} mais={null}>
          <Rolagem rotulo="Medições sem NF do RM">
            <table className="tabela">
              <caption className="sr-only">Medições com NF ou recebimento na dashboard e sem nota do RM alocada</caption>
              <thead><tr><th scope="col">Obra</th><th scope="col">Medição</th><th scope="col">Competência</th>
                <th scope="col">Situação</th><th scope="col" className="col-num">Valor</th></tr></thead>
              <tbody>
                {d.medicoes_sem_nf.slice(0, quantas(d.medicoes_sem_nf.length)).map((m, i) => (
                  <tr key={m.medicao_id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td>{nomeObra(m.contrato_id, m.numero_instrumento)}</td>
                    <td><Link para={{ tela: "medicao", obra: m.contrato_id, id: m.medicao_id }} secao="notas">{tituloMedicao(m)}</Link></td>
                    <td className="num">{fmtCompetencia(m.competencia)}</td>
                    <td><SeloDoEstado estado={m.estado} /></td>
                    <td className="col-num dinheiro num">{m.valor_centavos === null ? "—" : brl(m.valor_centavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}

      {mostra("divergencias") && (
        <Grupo id="divergencias" titulo="Divergências de valor" conta={conta("divergencias")} carregadas={d.divergencias.length}
          mostrando={quantas(d.divergencias.length)} verTodas={verTodas("divergencias")} mais={null}>
          <Rolagem rotulo="Divergências de valor">
            <table className="tabela">
              <caption className="sr-only">Medições cujo valor difere da soma das NFs alocadas a elas</caption>
              <thead><tr><th scope="col">Obra</th><th scope="col">Medição</th><th scope="col">Competência</th>
                <th scope="col" className="col-num">Valor da medição</th><th scope="col" className="col-num">NFs alocadas</th></tr></thead>
              <tbody>
                {d.divergencias.slice(0, quantas(d.divergencias.length)).map((x, i) => (
                  <tr key={x.medicao_id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td>{nomeObra(x.contrato_id, x.numero_instrumento)}</td>
                    <td><Link para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} secao="notas">{tituloMedicao(x)}</Link></td>
                    <td className="num">{x.competencia ? fmtCompetencia(x.competencia) : "—"}</td>
                    <td className="col-num dinheiro num">{brl(x.valor_centavos)}</td><td className="col-num dinheiro num">{brl(x.alocado_centavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}

      {mostra("desfeitas") && (
        <Grupo id="desfeitas" titulo="Alocações desfeitas" conta={conta("desfeitas")} carregadas={d.alocacoes_desfeitas.length}
          mostrando={quantas(d.alocacoes_desfeitas.length)} verTodas={verTodas("desfeitas")} mais={mais("desfeitas")}>
          <Rolagem rotulo="Alocações desfeitas">
            <table className="tabela adm-desfeitas">
              <caption className="sr-only">NFs cuja alocação a uma medição foi desfeita, da mais recente à mais antiga</caption>
              <thead><tr><th scope="col">Obra</th><th scope="col">Medição</th><th scope="col">NF</th><th scope="col">Desfeita em</th>
                <th scope="col">Motivo</th><th scope="col">Situação da medição</th></tr></thead>
              <tbody>
                {d.alocacoes_desfeitas.slice(0, quantas(d.alocacoes_desfeitas.length)).map((x, i) => {
                  const o = porInstrumento.get(x.numero_instrumento);
                  return (
                    <tr key={x.id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                      <td>{o ? <Link className="nome-link" para={{ tela: "obra", id: o.id, aba: "medicoes" }}><NomeObra obra={nomeDaObra(o)} numero={o.obra_numero} /></Link> : x.numero_instrumento}</td>
                      <td>{o ? <Link para={{ tela: "medicao", obra: o.id, id: x.medicao_id }} secao="notas">{x.numero_medicao}ª Medição</Link> : `${x.numero_medicao}ª Medição`}</td>
                      <td className="num">{x.numero}{x.serie ? `/${x.serie}` : ""}</td>
                      <td className="num">{fmtDataHora(x.desfeita_em)}</td>
                      <td>{x.motivo_desfazer}</td>
                      <td><SeloDoEstado estado={x.estado} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}

      {mostra("recebidas") && (
        <Grupo id="recebidas" titulo="Notas de medições recebidas sem baixa no RM" conta={conta("recebidas")} carregadas={d.recebidas_sem_baixa.length}
          mostrando={quantas(d.recebidas_sem_baixa.length)} verTodas={verTodas("recebidas")} mais={null}>
          <Rolagem rotulo="Notas de medições recebidas sem baixa no RM">
            <table className="tabela">
              <caption className="sr-only">NFs de medições recebidas cujo título ainda está aberto no RM, uma linha por NF</caption>
              <thead><tr><th scope="col">Obra</th><th scope="col">Medição</th><th scope="col">Recebida em</th><th scope="col">NF</th>
                <th scope="col">No a receber</th><th scope="col" className="col-num">Em aberto no RM</th></tr></thead>
              <tbody>
                {d.recebidas_sem_baixa.slice(0, quantas(d.recebidas_sem_baixa.length)).map((x, i) => (
                  <tr key={`${x.medicao_id}-${x.nota_id}`} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td>{nomeObra(x.contrato_id, x.numero_instrumento)}</td>
                    <td><Link para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} secao="notas">{tituloMedicao(x)}</Link></td>
                    <td className="num">{x.recebida_em ? fmtDataPura(x.recebida_em) : "sem data"}</td>
                    <td className="num">{x.numero_nf}{x.serie ? `/${x.serie}` : ""}</td>
                    {/* docs/adr/0006: so' o recebimento registrado a' mao tira a nota do a receber */}
                    <td>{x.a_mao ? "não: recebimento à mão" : "sim"}</td>
                    <td className="col-num dinheiro num">{brl(x.falta_centavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}

      {/* docs/adr/0006: o titulo baixado no RM nao tem falta; a diferenca acima de R$ 1,00 fica a' vista aqui */}
      {mostra("baixados") && (
        <Grupo id="baixados" titulo="Títulos baixados no RM por valor menor" conta={conta("baixados")} carregadas={d.baixados_com_diferenca.length}
          mostrando={quantas(d.baixados_com_diferenca.length)} verTodas={verTodas("baixados")} mais={null}>
          <Rolagem rotulo="Títulos baixados no RM por valor menor">
            <table className="tabela">
              <caption className="sr-only">Títulos que o RM deu como baixados com valor baixado menor que o original, um por linha</caption>
              <thead><tr><th scope="col">Obra</th><th scope="col">Medição</th><th scope="col">NF</th><th scope="col">Baixa em</th>
                <th scope="col" className="col-num">Valor do título</th><th scope="col" className="col-num">Valor baixado</th>
                <th scope="col" className="col-num">Diferença</th></tr></thead>
              <tbody>
                {d.baixados_com_diferenca.slice(0, quantas(d.baixados_com_diferenca.length)).map((x, i) => (
                  <tr key={x.titulo_id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td>{nomeObra(x.contrato_id, x.numero_instrumento)}</td>
                    <td>{x.medicao_id !== null && x.numero !== null && x.tipo !== null
                      ? <Link para={{ tela: "medicao", obra: x.contrato_id, id: x.medicao_id }} secao="notas">{tituloMedicao({ numero: x.numero, tipo: x.tipo })}</Link>
                      : "—"}</td>
                    <td className="num">{x.numero_nf}{x.serie ? `/${x.serie}` : ""}</td>
                    <td className="num">{x.data_baixa ? fmtDataPura(x.data_baixa) : "—"}</td>
                    <td className="col-num dinheiro num">{brl(x.valor_original_centavos)}</td>
                    <td className="col-num dinheiro num">{brl(x.valor_baixado_centavos)}</td>
                    <td className="col-num dinheiro num">{brl(x.diferenca_centavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </Grupo>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ usuarios */

// `eu`: quem esta' logado. A propria linha nao tem Desativar (a API tambem recusa: trancaria o unico admin fora),
// nem perfil editavel, nem Redefinir senha (derrubaria a propria sessao; a propria senha se troca em Minha conta).
function Usuarios({ eu }: { eu?: number }) {
  const [usuarios, setUsuarios] = useState<Usr[] | null>(null);
  // undefined = carregando; null = nao deu para ler as contas Microsoft
  const [contas, setContas] = useState<Map<number, Conta> | null | undefined>(undefined);
  const [novo, setNovo] = useState({ nome: "", email: "", senha: "", perfil: "engenharia" });
  const [erro, setErro] = useState("");
  // o formulario tem o proprio erro e o proprio aviso, junto dele
  const [erroNovo, setErroNovo] = useState("");
  // desativar tira o acesso: pede confirmacao na propria linha
  const [confirmar, setConfirmar] = useState<number | null>(null);
  const [criado, setCriado] = useState("");
  const [enviando, setEnviando] = useState(false);
  // A-05/B-10 (10/10/2026): a linha com o campo de senha nova aberto, a senha digitada e o aviso de feito
  const [redefinir, setRedefinir] = useState<number | null>(null);
  const [senhaNova, setSenhaNova] = useState("");
  const [aviso, setAviso] = useState("");
  // #418: a pessoa cujos ultimos acessos estao abertos (lidos so' ao abrir), embaixo da linha dela
  const [acessosDe, setAcessosDe] = useState<number | null>(null);
  // o campo a que o erro da API se refere: fica com aria-invalid e aponta para a mensagem (N05-09)
  const campoErro = erroNovo ? campoDoErroDeUsuario(erroNovo) : null;
  const apontaErro = (campo: string) => campoErro === campo ? { "aria-invalid": true, "aria-describedby": "erro-novo-usuario" } : {};

  const carregar = () => api<Usr[]>("/api/admin/usuarios").then(setUsuarios).catch(e => setErro(falhaDeCarga(e)));
  useEffect(() => {
    carregar();
    api<Conta[]>("/api/admin/contas-microsoft").then(l => setContas(new Map(l.map(c => [c.usuario_id, c]))))
      .catch(() => setContas(null));
  }, []);

  async function criar(e: React.FormEvent) {
    e.preventDefault();
    setErroNovo(""); setCriado(""); setEnviando(true);
    try {
      await api("/api/admin/usuarios", { method: "POST", body: JSON.stringify(novo) });
      setCriado(`Usuário ${novo.nome || novo.email} criado.`);
      setNovo({ nome: "", email: "", senha: "", perfil: "engenharia" });
      carregar();
    } catch (err) {
      setErroNovo(mensagem(err));
    } finally { setEnviando(false); }
  }

  async function alternar(u: Usr) {
    try {
      await api(`/api/admin/usuarios/${u.id}`, { method: "PUT", body: JSON.stringify({ ativo: !u.ativo }) });
      setErro(""); carregar();
    } catch (err) { setErro(mensagem(err)); }
  }

  // A-05/B-10: as acoes novas seguem o `alternar` (erro do servidor no topo do cartao, recarrega a lista)
  async function agir(caminho: string, opts: RequestInit, feito: string) {
    setAviso("");
    try {
      await api(caminho, opts);
      setErro(""); setAviso(feito); carregar();
      return true;
    } catch (err) { setErro(mensagem(err)); return false; }
  }

  async function confirmarSenha(e: React.FormEvent, u: Usr) {
    e.preventDefault();
    if (await agir(`/api/admin/usuarios/${u.id}/senha`, { method: "POST", body: JSON.stringify({ senha: senhaNova }) },
                   `Senha de ${u.nome} redefinida; as sessões abertas dessa pessoa foram encerradas.`)) {
      setRedefinir(null); setSenhaNova("");
    }
  }

  return (
    <>
      <section className="cartao" aria-labelledby="titulo-usuarios">
        <div className="cartao__cabeca">
          <h2 className="cartao__titulo" id="titulo-usuarios">Usuários</h2>
        </div>
        {erro && <Erro texto={erro} />}
        {!usuarios && !erro && <div className="vazio"><p>Carregando…</p></div>}
        {usuarios && (
          <Rolagem rotulo="Usuários">
            <table className="tabela">
              <caption className="sr-only">Usuários, com o perfil, a situação e a conta Microsoft usada para enviar e-mail</caption>
              <thead>
                <tr>
                  <th scope="col">Nome e e-mail</th><th scope="col">Perfil</th><th scope="col">Situação</th>
                  <th scope="col">Conta Microsoft</th><th scope="col"><span className="sr-only">Últimos acessos, senha, ativar ou desativar</span></th>
                </tr>
              </thead>
              <tbody>
                {usuarios.map((u, i) => {
                  const c = contas?.get(u.id);
                  const aberto = acessosDe === u.id;
                  return (
                    <Fragment key={u.id}>
                    <tr className={`linha${i % 2 === 1 ? " par" : ""}`}>
                      {/* #768: o nome e o e-mail numa celula so', para a linha caber a 1024 px com as acoes a' vista */}
                      <td className="adm-pessoa"><span className="adm-pessoa__nome">{u.nome}</span><span className="adm-pessoa__email">{u.email}</span></td>
                      {/* a inativa nao muda de perfil sem ser reativada (o servidor recusa): so' o texto */}
                      <td>{u.id === eu || !u.ativo ? rotuloPerfil(u.perfil) : (
                        <select aria-label={`Perfil de ${u.nome}`} value={u.perfil}
                                onChange={e => agir(`/api/admin/usuarios/${u.id}`, { method: "PUT", body: JSON.stringify({ perfil: e.target.value }) },
                                                    `Perfil de ${u.nome} alterado.`)}>
                          <option value="engenharia">Engenharia</option>
                          <option value="diretoria">Diretoria</option>
                          <option value="admin">Administrador</option>
                        </select>
                      )}</td>
                      {/* o comum (ativo) so' a palavra, em tinta; a excecao no selo, para destacar da coluna (D15): inativo, neutro;
                          bloqueado por tentativas (#768, na mesma coluna), "vence em breve" com a hora em que o bloqueio cai */}
                      <td><span className="adm-situacao">
                        {!u.ativo ? <Selo>inativo</Selo>
                          : !u.bloqueado_ate && "Ativo"}
                        {u.bloqueado_ate && (
                          <>
                            <Selo situacao="breve">Bloqueado</Selo>
                            <span className="num">até {fmtHora(u.bloqueado_ate)}</span>
                            <button type="button" className="btn btn--pequeno"
                                    onClick={() => agir(`/api/admin/usuarios/${u.id}/desbloquear`, { method: "POST" }, `${u.nome} desbloqueado.`)}>
                              Desbloquear<span className="sr-only"> {u.nome}</span>
                            </button>
                          </>
                        )}
                      </span></td>
                      <td>{!u.ativo || contas === null ? "—" : c?.conectada ? (
                        <Selo situacao="feito">conectada</Selo>
                      ) : contas === undefined ? "…" : <Selo>não conectada</Selo>}</td>
                      <td><div className="form-inline adm-acoes">
                        <button type="button" className="btn btn--pequeno" aria-expanded={aberto}
                                aria-controls={aberto ? `acessos-${u.id}` : undefined}
                                onClick={() => setAcessosDe(aberto ? null : u.id)}>
                          Últimos acessos<span className="sr-only"> de {u.nome}</span>
                        </button>
                        {/* a redefinicao abre numa linha propria, abaixo da pessoa (#779): dentro da celula das acoes ela
                            alargava a tabela e fazia a caixa rolar de lado a 1024 px */}
                        {u.id === eu || redefinir === u.id ? null
                          : !u.ativo ? (
                            <button type="button" className="btn btn--pequeno" onClick={() => alternar(u)}>
                              Reativar<span className="sr-only"> {u.nome}</span>
                            </button>
                          ) : confirmar === u.id ? (
                            <span className="form-inline">
                              <button type="button" className="btn btn--pequeno btn--destrutivo" onClick={() => { setConfirmar(null); alternar(u); }}>
                                Confirmar a desativação<span className="sr-only"> de {u.nome}</span>
                              </button>
                              <button type="button" className="btn btn--pequeno" autoFocus onClick={() => setConfirmar(null)}>Cancelar</button>
                            </span>
                          ) : (
                            <span className="form-inline">
                              <button type="button" className="btn btn--pequeno" onClick={() => { setRedefinir(u.id); setSenhaNova(""); }}>
                                Redefinir senha<span className="sr-only"> de {u.nome}</span>
                              </button>
                              <button type="button" className="btn btn--pequeno" onClick={() => setConfirmar(u.id)}>
                                Desativar<span className="sr-only"> {u.nome}</span>
                              </button>
                            </span>
                          )}
                      </div></td>
                    </tr>
                    {redefinir === u.id && u.id !== eu && (
                      <tr className="linha adm-acessos">
                        <td colSpan={5}>
                          <form className="form-inline adm-redefinir" onSubmit={e => confirmarSenha(e, u)}>
                            <div className="campo">
                              <label className="campo__rotulo" htmlFor={`senha-${u.id}`}>Senha nova de {u.nome} (mínimo de 10 caracteres)</label>
                              <input id={`senha-${u.id}`} type="password" required minLength={10} autoComplete="new-password" autoFocus
                                     value={senhaNova} onChange={e => setSenhaNova(e.target.value)} />
                            </div>
                            <button type="submit" className="btn btn--primario">Confirmar a senha nova</button>
                            <button type="button" className="btn" onClick={() => { setRedefinir(null); setSenhaNova(""); }}>Cancelar</button>
                          </form>
                        </td>
                      </tr>
                    )}
                    {aberto && (
                      <tr className="linha adm-acessos">
                        <td colSpan={5} id={`acessos-${u.id}`}>
                          <UltimosAcessos url={`/api/admin/usuarios/${u.id}/acessos`} rotulo={`Últimos acessos de ${u.nome}`} />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </Rolagem>
        )}
        {contas === null && <div className="cartao__corpo"><Falha>Não foi possível ler as contas Microsoft; recarregue a página para tentar de novo.</Falha></div>}
        <p className="sr-only" role="status">{aviso}</p>
        {aviso && <div className="cartao__corpo"><p className="adm-feito"><Glifo situacao="feito" />{aviso}</p></div>}
      </section>

      <section className="cartao" aria-labelledby="titulo-novo-usuario">
        <div className="cartao__cabeca"><h2 className="cartao__titulo" id="titulo-novo-usuario">Novo usuário</h2></div>
        <form className="cartao__corpo form-inline adm-novo" onSubmit={criar}>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="novo-nome">Nome</label>
            <input id="novo-nome" required autoComplete="off" value={novo.nome} onChange={e => setNovo({ ...novo, nome: e.target.value })}
              {...apontaErro("nome")} />
          </div>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="novo-email">E-mail</label>
            <input id="novo-email" type="email" required autoComplete="off" spellCheck={false} value={novo.email}
              onChange={e => setNovo({ ...novo, email: e.target.value })} {...apontaErro("email")} />
          </div>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="novo-senha">Senha (mínimo de 10 caracteres)</label>
            <input id="novo-senha" type="password" required minLength={10} autoComplete="new-password" value={novo.senha}
              onChange={e => setNovo({ ...novo, senha: e.target.value })} {...apontaErro("senha")} />
          </div>
          <div className="campo">
            <label className="campo__rotulo" htmlFor="novo-perfil">Perfil</label>
            <select id="novo-perfil" value={novo.perfil} onChange={e => setNovo({ ...novo, perfil: e.target.value })} {...apontaErro("perfil")}>
              <option value="engenharia">Engenharia</option>
              <option value="diretoria">Diretoria</option>
              <option value="admin">Administrador</option>
            </select>
          </div>
          <button type="submit" className="btn btn--primario" disabled={enviando}>{enviando ? "Criando…" : "Criar usuário"}</button>
        </form>
        {erroNovo && <Erro texto={erroNovo} id="erro-novo-usuario" />}
        <p className="sr-only" role="status">{criado}</p>
        {criado && <div className="cartao__corpo"><p className="adm-feito"><Glifo situacao="feito" />{criado}</p></div>}
      </section>
    </>
  );
}

/* ----------------------------------------------------------------- auditoria */

function Auditoria({ busca }: { busca: Busca }) {
  const [audit, setAudit] = useState<PaginaAuditoria | null>(null);
  // null = nao deu para ler os nomes (a coluna Quem mostra o numero do usuario, e uma nota diz por que)
  const [nomes, setNomes] = useState<Map<number, string> | null>(new Map());
  const [erro, setErro] = useState("");
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [erroMais, setErroMais] = useState("");
  useEffect(() => {
    api<PaginaAuditoria>(`/api/admin/auditoria?limite=${LIMITE_AUDITORIA}`)
      .then(setAudit).catch(e => setErro(falhaDeCarga(e)));
    // o nome de quem fez; sem ele, a coluna mostra o numero do usuario
    api<Usr[]>("/api/admin/usuarios").then(l => setNomes(new Map(l.map(u => [u.id, u.nome])))).catch(() => setNomes(null));
  }, []);

  // a pagina seguinte e' a dos eventos antes do ultimo que ja' chegou (cursor = id dele)
  function carregarMais() {
    if (!audit || carregandoMais) return;
    const cursor = audit.eventos[audit.eventos.length - 1].id;
    setCarregandoMais(true); setErroMais("");
    api<PaginaAuditoria>(`/api/admin/auditoria?limite=${LIMITE_AUDITORIA}&antes_de=${cursor}`)
      // a cadeia so' e' verificada na primeira pagina; as seguintes chegam sem esse campo
      .then(p => setAudit(a => a && { cadeia_integra: a.cadeia_integra, ha_mais: p.ha_mais, eventos: [...a.eventos, ...p.eventos] }))
      .catch(e => setErroMais(mensagem(e)))
      .finally(() => setCarregandoMais(false));
  }

  const f = { acao: busca.acao ?? null, pessoa: busca.pessoa ?? null, desde: busca.desde ?? null };
  const quem = (p: string) => (p === "sistema" ? "sistema" : nomes?.get(Number(p)) ?? `usuário ${p}`);
  const eventos = audit ? filtrarEventos(audit.eventos, f) : [];
  // o objeto e' link para a tela dele; sem tela, fica o texto
  const objeto = (ev: Evento) => {
    const nota = objetoDaCorrecaoDeNota(ev);      // #638: a nota, o motivo e a fonte da correcao
    if (nota) return nota;
    const rota = rotaDoObjeto(ev);
    return rota ? <Link para={rota}>{rotuloObjeto(ev.entidade, ev.entidade_id)}</Link> : rotuloObjeto(ev.entidade, ev.entidade_id);
  };
  // as opcoes do filtro em ordem alfabetica do rotulo em portugues (o valor segue sendo o codigo da acao)
  const acoes = audit ? [...new Set(audit.eventos.map(e => e.acao))].sort((a, b) => rotuloAcao(a).localeCompare(rotuloAcao(b), "pt-BR")) : [];
  const pessoas = audit ? [...new Set(audit.eventos.map(pessoaDoEvento))] : [];
  // enquanto houver anteriores no banco, a tela mostra so' os ultimos que ja' chegaram ("Carregar mais" traz o resto)
  const haMais = audit?.ha_mais ?? false;

  return (
    <section className="cartao" aria-labelledby="titulo-auditoria">
      <div className="cartao__cabeca">
        <h2 className="cartao__titulo" id="titulo-auditoria">Auditoria</h2>
        {audit && <Selo situacao={audit.cadeia_integra ? "feito" : "critico"}>{audit.cadeia_integra ? "cadeia íntegra" : "cadeia violada"}</Selo>}
      </div>
      {erro && <Erro texto={erro} />}
      {!audit && !erro && <div className="vazio"><p>Carregando…</p></div>}
      {audit && (
        <>
          <div className="cartao__corpo form-inline">
            <div className="campo">
              <label className="campo__rotulo" htmlFor="aud-acao">Ação</label>
              <select id="aud-acao" value={f.acao ?? ""} onChange={e => trocarBusca({ acao: e.target.value || null })}>
                <option value="">Todas</option>
                {f.acao && !acoes.includes(f.acao) && <option value={f.acao}>{rotuloAcao(f.acao)}</option>}
                {acoes.map(a => <option key={a} value={a}>{rotuloAcao(a)}</option>)}
              </select>
            </div>
            <div className="campo">
              <label className="campo__rotulo" htmlFor="aud-pessoa">Pessoa</label>
              <select id="aud-pessoa" value={f.pessoa ?? ""} onChange={e => trocarBusca({ pessoa: e.target.value || null })}>
                <option value="">Todas</option>
                {f.pessoa && !pessoas.includes(f.pessoa) && <option value={f.pessoa}>{quem(f.pessoa)}</option>}
                {pessoas.map(p => <option key={p} value={p}>{quem(p)}</option>)}
              </select>
            </div>
            <div className="campo">
              <label className="campo__rotulo" htmlFor="aud-desde">Desde</label>
              <input id="aud-desde" type="date" value={f.desde ?? ""} onChange={e => trocarBusca({ desde: e.target.value || null })} />
            </div>
          </div>
          {/* so' a contagem do recorte na regiao viva: trocar os filtros refaz a tabela */}
          <span className="sr-only" role="status">{contar(eventos.length, "evento", "eventos")}</span>
          {nomes === null && (
            <div className="cartao__corpo"><Falha>Não foi possível ler os nomes: a coluna Quem mostra o número de cada usuário. Recarregue a página para tentar de novo.</Falha></div>
          )}
          {audit.eventos.length === 0 ? (
            <div className="vazio vazio--curto"><p className="vazio__titulo">Nenhum evento registrado.</p></div>
          ) : eventos.length === 0 ? (
            <div className="vazio vazio--curto">
              <p className="vazio__titulo">Nenhum evento com esses filtros.</p>
              <p><Link para={{ tela: "admin", aba: "auditoria" }}>Limpar os filtros</Link></p>
            </div>
          ) : (
            <Rolagem rotulo="Eventos de auditoria" alta>
              <table className="tabela">
                {/* criado_em vem de datetime('now') do SQLite, sempre UTC: `fmtDataHora` converte para Cuiaba, o
                    mesmo fuso das rodadas do RM na Saude (antes a coluna ficava em UTC e quem cruzava os dois
                    horarios errava por 4 h). */}
                <caption className="sr-only">Eventos de auditoria, do mais recente ao mais antigo</caption>
                <thead>
                  <tr><th scope="col">Data e hora</th><th scope="col">Quem</th><th scope="col">Ação</th><th scope="col">Objeto</th></tr>
                </thead>
                <tbody>
                  {eventos.map((ev, i) => (
                    <tr key={ev.id} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                      <td className="num">{fmtDataHora(ev.criado_em)}</td>
                      <td>{quem(pessoaDoEvento(ev))}</td>
                      <td>{rotuloAcao(ev.acao)}</td>
                      <td>{objeto(ev)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Rolagem>
          )}
          {haMais && (
            <div className="cartao__corpo">
              {erroMais && <Falha>{erroMais}</Falha>}
              <button type="button" className="btn btn--pequeno" onClick={carregarMais} disabled={carregandoMais}>
                {carregandoMais ? "Carregando…" : "Carregar mais"}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ---------------------------------------------------- pendencias de cadastro */

/** Issue #649: a lista de conferencia do admin, com o documento que nao foi achado no cadastro de cada obra. Issue
 *  #656: o grupo "Sem data", a parte, com o aviso de fato sem data (que a agenda da tela Avisos nao mostra). */
function PendenciasCadastro() {
  const [dados, setDados] = useState<PendenciasCadastro | null>(null);
  const [erro, setErro] = useState("");
  useEffect(() => {
    api<PendenciasCadastro>("/api/admin/pendencias-cadastro").then(setDados).catch(e => setErro(falhaDeCarga(e)));
  }, []);
  // `desde` e' o dia (garantia) ou a competencia (termo de apostilamento)
  const lista = dados ? pendenciasAgrupadas(dados.documentos) : undefined, semData = dados?.sem_data ?? [];
  const desde = (d: string | null) => (!d ? "—" : d.length === 7 ? fmtCompetencia(d) : fmtDataPura(d));
  return (
    <section className="cartao" aria-labelledby="titulo-pendencias">
      <div className="cartao__cabeca">
        <h2 className="cartao__titulo" id="titulo-pendencias">Pendências de cadastro</h2>
      </div>
      {erro && <Erro texto={erro} />}
      {!lista && !erro && <div className="vazio"><p>Carregando…</p></div>}
      {lista && lista.length === 0 && semData.length === 0 && (
        <div className="vazio vazio--curto"><p className="vazio__titulo">Nenhuma pendência de cadastro.</p></div>
      )}
      {lista && lista.length > 0 && (
        <Rolagem rotulo="Pendências de cadastro" alta>
          <table className="tabela">
            <caption className="sr-only">Pendências de cadastro, por obra</caption>
            <thead>
              <tr><th scope="col">Obra</th><th scope="col">O que falta</th><th scope="col">Desde</th></tr>
            </thead>
            <tbody>
              {lista.map((p, i) => (
                <tr key={`${p.contrato_id}-${p.falta}`} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                  <td><Link className="nome-link" para={{ tela: "obra", id: p.contrato_id, aba: p.aba ?? "ficha" }}>{p.obra ? <NomeObra obra={p.obra} numero={p.obra_numero} /> : `Obra ${p.contrato_id}`}</Link></td>
                  <td>{p.falta}</td>
                  <td className="num">{desde(p.desde)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rolagem>
      )}
      {semData.length > 0 && (
        <>
          <div className="cartao__cabeca adm-subtitulo"><h3 className="cartao__titulo" id="titulo-sem-data">Sem data</h3></div>
          <Rolagem rotulo="Avisos sem data" alta>
            <table className="tabela">
              <caption className="sr-only">Avisos sem data, por obra</caption>
              <thead>
                <tr><th scope="col">Obra</th><th scope="col">Aviso</th></tr>
              </thead>
              <tbody>
                {semData.map((p, i) => (
                  <tr key={`${p.contrato_id}-${p.aviso}-${i}`} className={`linha${i % 2 === 1 ? " par" : ""}`}>
                    <td>{p.contrato_id === null ? "—"
                      : <Link className="nome-link" para={{ tela: "obra", id: p.contrato_id, aba: "ficha" }}>{p.obra ? <NomeObra obra={p.obra} numero={p.obra_numero} /> : `Obra ${p.contrato_id}`}</Link>}</td>
                    <td>{p.aviso}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rolagem>
        </>
      )}
    </section>
  );
}

export default function Admin({ aba = "saude", busca = {}, eu }: { aba?: AbaAdmin; busca?: Busca; eu?: number }) {
  return (
    <div className="pilha adm">
      <Abas rotulo="Seções da Administração" atual={aba}
        itens={ABAS_ADMIN.map(a => ({ ...a, para: { tela: "admin" as const, aba: a.id } }))} />
      {aba === "saude" && <Saude />}
      {aba === "reconciliacao" && <ReconciliacaoAba busca={busca} />}
      {aba === "usuarios" && <Usuarios eu={eu} />}
      {aba === "auditoria" && <Auditoria busca={busca} />}
      {aba === "pendencias" && <PendenciasCadastro />}
    </div>
  );
}

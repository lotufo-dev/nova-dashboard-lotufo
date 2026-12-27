import { useState, type ReactNode } from "react";
import { api, ApiErro, LIMITE_RM, LIMITE_SIGA, mensagemDeErro } from "./api";
import { contatoTecnico as contato, diaHora, horasDesde, resumoMonitoramento, type FonteRadar, type Monitoramento, type ReservaPresa, type Servico } from "./administracao";
import type { Liberacao } from "./LiberarEnvio";
import { Botao, IconeAd, LinkSeta, Nota, Pares, PeCartao, SeloP, Traco, useLeitura, type NomeIconeAd } from "./adminPecas";
import { fmtTamanho } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { useMensagem } from "./mensagemFlutuante";
import { Aviso, Esqueleto, Falha, Janela, Selo } from "./pecasKit";
import type { Ir } from "./rota";
import { fmtDuracao } from "./tempo";

// Administracao > Monitoramento (prototipo aprovado de 03/12/2026): a faixa "Conferido às…" e os oito cartoes de
// servico em tres grupos. A situacao (nivel, selo, tom, a frase da faixa) vem pronta do servidor
// (`monitoramento.situacao`); aqui so' se desenha e se age (sincronizar, pedir leitura, gerar, reenviar, liberar).

const ICONE: Record<Servico["chave"], NomeIconeAd> = {
  rm: "rm", siga: "robo", radar: "radar", backup: "servidor", externa: "nuvem", copia_email: "cadeado", emails: "mail", seguranca: "escudo",
};
const GRUPOS: { id: string; rotulo: string; chaves: Servico["chave"][] }[] = [
  { id: "ad-g-entram", rotulo: "Dados que entram", chaves: ["rm", "siga", "radar"] },
  { id: "ad-g-copias", rotulo: "Cópias", chaves: ["backup", "externa", "copia_email"] },
  { id: "ad-g-seguranca", rotulo: "E-mail e segurança", chaves: ["emails", "seguranca"] },
];

type Rodada = { id: number; disparo: string; estado: string; iniciado_em: string; terminado_em: string | null; nfs: number;
                baixas: number; alocacoes: number; sugestoes: number; recebimentos: number; erro: string | null;
                custo_tarefas?: number | null; estoque_baixas?: number | null; custo_erro?: string | null };
type JanelaAberta = "rodadas" | "fontes" | "liberar" | null;

const hoje = (iso: string | null | undefined) => diaHora(iso);

/** O cartao de servico (.k-cartao + .ad-serv): icone, titulo, selo, corpo e pe'. */
function Cartao({ s, larga, corpo, pe }: { s: Servico; larga?: boolean; corpo: ReactNode; pe?: ReactNode }) {
  return (
    <article className={`k-cartao ad-serv${larga ? " ad-larga" : ""}`} id={s.ancora} aria-labelledby={`t-${s.ancora}`}>
      <div className="k-cartao__cabeca">
        <span className="k-lista__icone"><IconeAd nome={ICONE[s.chave]} /></span>
        <div className="k-cartao__titulos">
          <h3 className="k-titulo-bloco" id={`t-${s.ancora}`}>{s.nome}</h3>
          {s.selo && <span><Selo tom={s.tom}>{s.selo}</Selo></span>}
        </div>
      </div>
      <div className="k-pilha k-pilha--3 ad-serv__corpo">{corpo}</div>
      {pe}
    </article>
  );
}

function CartaoLendo({ nome, icone, larga }: { nome: string; icone: NomeIconeAd; larga?: boolean }) {
  return (
    <article className={`k-cartao ad-serv${larga ? " ad-larga" : ""}`} data-estado="carregando" aria-busy="true">
      <div className="k-cartao__cabeca">
        <span className="k-lista__icone"><IconeAd nome={icone} /></span>
        <div className="k-cartao__titulos"><h3 className="k-titulo-bloco">{nome}</h3><Esqueleto forma="selo" /></div>
      </div>
      <div className="ad-serv__corpo"><Esqueleto forma="longo" /><Esqueleto forma="medio" /></div>
      <div className="k-cartao__pe"><Esqueleto forma="botao" /><Esqueleto forma="curto" /></div>
    </article>
  );
}

const NOMES_LENDO: [Servico["chave"], string][] = [
  ["rm", "Sincronização com o RM"], ["siga", "Leitura automática do SIGA"], ["radar", "Radar de licitações"],
  ["backup", "Backup"], ["externa", "Cópia externa"], ["copia_email", "Cópia de segurança por e-mail"],
  ["emails", "E-mails automáticos"], ["seguranca", "Segurança"],
];

/** A faixa-resumo: o que falhou, o que pede atencao e o que nao se leu, com os links para os cartoes. */
function Faixa({ m, ir, lendo, aoConferir }: { m: Monitoramento; ir: Ir; lendo: boolean; aoConferir: () => void }) {
  const r = resumoMonitoramento(m.servicos);
  const lk = (s: Servico) => <Link key={s.chave} para={{ tela: "admin" }} secao={s.ancora} ir={ir}>{s.nome}</Link>;
  const lista = (l: Servico[], comDetalhe = false) => l.map((s, i) => (
    <span key={s.chave}>{i > 0 && ", "}{lk(s)}{comDetalhe && s.atencao ? ` (${s.atencao})` : ""}</span>
  ));
  let tom: "bom" | "ruim" | "alerta";
  let texto: ReactNode;
  if (r.falha.length) {
    tom = "ruim";
    texto = <><strong>Com falha:</strong> {lista(r.falha)}.
      {r.erro.length > 0 && <> <strong>Não foi possível conferir:</strong> {lista(r.erro)}.</>}
      {r.atencao.length > 0 && <> Requer atenção: {lista(r.atencao, true)}.</>}</>;
  } else if (r.erro.length) {
    tom = "alerta";
    texto = <><strong>Não foi possível conferir:</strong> {lista(r.erro)}.
      {r.atencao.length > 0 && <> Requer atenção: {lista(r.atencao, true)}.</>}</>;
  } else if (r.atencao.length) {
    tom = "alerta";
    texto = <><strong>Requer atenção:</strong> {lista(r.atencao, true)}.</>;
  } else {
    tom = "bom";
    texto = <strong>Todos os serviços em dia.</strong>;
  }
  const icone = tom === "bom" ? "feito" : tom === "ruim" ? "selo-ruim" : "alerta";
  return (
    <div className={`k-aviso k-aviso--${tom} k-aviso--linha`} role="status">
      <IconeKit nome={icone} className="k-aviso__icone" />
      <p className="k-aviso__texto">{texto}</p>
      <div className="k-aviso__acoes ad-faixa__fim">
        <span className="k-texto">Conferido às {diaHora(m.conferido_em).replace(/^hoje às /, "")}</span>
        <Botao agindo={lendo} textoAgindo="Conferindo…" onClick={aoConferir}><IconeAd nome="atualizar" />Conferir novamente</Botao>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ cartoes */

function CartaoRm({ s, ir, aoSincronizar, sincronizando, aoVerRodadas }: {
  s: Servico; ir: Ir; aoSincronizar: () => void; sincronizando: boolean; aoVerRodadas: () => void;
}) {
  if (s.estado === "nao") {
    return <Cartao s={s} corpo={<p className="k-texto">O RM não está configurado neste servidor.</p>}
      pe={<PeCartao esquerda={<Nota>Sem ação até o RM ser configurado.</Nota>} />} />;
  }
  const lidas = s.lidas;
  const manual = lidas?.disparo === "manual";
  const numeros = lidas && (
    <div className="k-pilha k-pilha--2">
      <p className="k-rotulo">Lidas na última rodada{manual ? ` (manual, ${diaHora(s.ultima_boa_em).replace(/^hoje às /, "")})` : ""}</p>
      <div className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--3 k-numeros--em-linha ad-numeros">
        <div className="k-numeros__grade">
          <div className="k-numero k-numero--pequeno"><span className="k-numero__rotulo">Notas</span><span className="k-numero__valor k-num">{lidas.notas.toLocaleString("pt-BR")}</span></div>
          <div className="k-numero k-numero--pequeno"><span className="k-numero__rotulo">Baixas</span><span className="k-numero__valor k-num">{lidas.baixas.toLocaleString("pt-BR")}</span></div>
          <Link className="k-numero k-numero--porta k-numero--pequeno" para={{ tela: "admin", aba: "conferencia" }} busca={{ grupo: "notas" }} ir={ir}
            title="Ver as notas sem medição na Conferência com o RM">
            <span className="k-numero__rotulo">Ambíguas</span><span className="k-numero__valor k-num">{lidas.ambiguas.toLocaleString("pt-BR")}</span>
          </Link>
        </div>
      </div>
    </div>
  );
  const ultima = s.ultima_rodada;
  const azul = s.nivel === "falha" || s.nivel === "atencao";
  const pe = (
    <PeCartao esquerda={<Botao azul={azul} agindo={sincronizando || s.estado === "andamento"} textoAgindo="Sincronizando…" onClick={aoSincronizar}>Sincronizar agora</Botao>}
      direita={<button type="button" className="k-link k-link--icone ad-link-botao" onClick={aoVerRodadas}>Ver rodadas<IconeKit nome="direita" className="k-icone--16" /></button>} />
  );
  let corpo: ReactNode;
  if (s.estado === "andamento") {
    corpo = <><Pares itens={[["Rodada atual", `Começou às ${diaHora(ultima?.iniciado_em).replace(/^hoje às /, "")}`],
                             ["Última rodada bem-sucedida", hoje(s.ultima_boa_em)]]} />{numeros}</>;
  } else if (s.estado === "falhou") {
    corpo = <><Pares itens={[["Última rodada", hoje(ultima?.iniciado_em)], ["Última rodada bem-sucedida", hoje(s.ultima_boa_em)]]} />
      <Aviso tom="ruim" linha>{`Falha na rodada de ${hoje(ultima?.iniciado_em)} (${ultima?.disparo === "manual" ? "manual" : "agendada"})`
        + `${ultima?.erro ? `: ${ultima.erro}` : ""}. Última rodada bem-sucedida: ${hoje(s.ultima_boa_em)}.`}</Aviso></>;
  } else if (s.estado === "atrasado") {
    const h = s.atraso_horas ?? horasDesde(s.ultima_boa_em);
    // a rodada que falhou ha' pouco traz o motivo; sem tentativa ha' mais de duas horas, quem parou foi a tarefa
    const falhou = ultima?.estado === "failed" ? ultima : null;
    const parada = (horasDesde(ultima?.iniciado_em) ?? Infinity) >= 2;
    const porque = (falhou ? ` A última rodada, de ${hoje(falhou.iniciado_em)}, falhou${falhou.erro ? `: ${falhou.erro}` : ""}.` : "")
      + (parada ? " Ela roda de hora em hora: confira a tarefa no servidor." : "");
    corpo = <><Pares itens={[["Última rodada bem-sucedida", `${hoje(s.ultima_boa_em)}${h !== null ? ` (há ${h} h)` : ""}`, "ruim"]]} />
      <Aviso tom="ruim" linha>{s.ultima_boa_em
        ? `Sem rodada bem-sucedida desde ${hoje(s.ultima_boa_em)}${h !== null ? ` (há ${h} h)` : ""}.${porque}`
        : `Nenhuma rodada bem-sucedida ainda.${porque}`}</Aviso></>;
  } else if (s.estado === "exclusao") {
    corpo = <><Pares itens={[["Última rodada", hoje(ultima?.iniciado_em)]]} />{numeros}
      <Aviso tom="alerta" linha>{s.exclusao_aviso ?? "Exclusão em massa recusada. Nada foi marcado como excluído."}</Aviso></>;
  } else if (s.estado === "sem") {
    corpo = <p className="k-texto">Nenhuma rodada de sincronização ainda.</p>;
  } else {
    corpo = <><Pares itens={[["Última rodada", `${hoje(ultima?.terminado_em ?? ultima?.iniciado_em)}${ultima?.disparo === "manual" ? " · manual" : ""}`]]} />{numeros}</>;
  }
  return <Cartao s={s} corpo={corpo} pe={pe} />;
}

function CartaoSiga({ s, ir, aoPedir, pedindo }: { s: Servico; ir: Ir; aoPedir: () => void; pedindo: boolean }) {
  const abrir = <LinkSeta para={{ tela: "siga" }} ir={ir}>Abrir o SIGA</LinkSeta>;
  const proc = <p className="k-texto"><strong>{(s.processos ?? 0).toLocaleString("pt-BR")}</strong> processos acompanhados</p>;
  const h = s.atraso_horas ?? horasDesde(s.ultima_leitura);
  const ultima: [string, ReactNode, ("ruim" | undefined)?] = ["Última leitura",
    `${hoje(s.ultima_leitura)}${s.nivel === "falha" && h !== null ? ` (há ${h} h)` : ""}`, s.nivel === "falha" ? "ruim" : undefined];
  const pedir = (azul: boolean) => s.pode_pedir
    ? <Botao azul={azul} agindo={pedindo} textoAgindo="Solicitando…" onClick={aoPedir}>Solicitar leitura do SIGA</Botao>
    : <Nota>A leitura é pedida no computador do monitor.</Nota>;
  const solicitada = <Botao agindo textoAgindo="Leitura solicitada">Leitura solicitada</Botao>;
  if (s.estado === "sem") {
    return <Cartao s={s} corpo={<><p className="k-texto">O monitor do SIGA ainda não entregou leitura.</p>{proc}</>}
      pe={<PeCartao esquerda={pedir(false)} direita={abrir} />} />;
  }
  if (s.estado === "pedida") {
    const pedido = diaHora(s.pedido_em).replace(/^hoje às /, "");
    if (s.nivel === "falha") {
      return <Cartao s={s} corpo={<><Pares itens={[ultima, ["Leitura solicitada", hoje(s.pedido_em)]]} />{proc}
        <Aviso tom="ruim" linha>{`Sem leitura automática do SIGA desde ${hoje(s.ultima_leitura)}. Leitura solicitada às ${pedido}, aguardando a leitura automática: o selo Atrasado permanece até que ela chegue.`}</Aviso></>}
        pe={<PeCartao esquerda={solicitada} direita={abrir} />} />;
    }
    return <Cartao s={s} corpo={<><Pares itens={[ultima, ["Leitura solicitada", hoje(s.pedido_em)]]} />{proc}
      <Nota>Aguardando a leitura automática; o botão volta a ficar disponível quando ela chegar.</Nota></>}
      pe={<PeCartao esquerda={solicitada} direita={abrir} />} />;
  }
  if (s.estado === "atrasado" || s.estado === "naoacionado") {
    return <Cartao s={s} corpo={<><Pares itens={[ultima]} />{proc}
      <Aviso tom={s.nivel === "falha" ? "ruim" : "alerta"} linha>{s.estado === "naoacionado"
        ? `A leitura automática não foi acionada${s.erro_disparo ? `: ${s.erro_disparo}` : "."}`
        : `Sem leitura automática do SIGA desde ${hoje(s.ultima_leitura)}. A leitura costuma ocorrer a cada hora e meia.`}</Aviso></>}
      pe={<PeCartao esquerda={pedir(true)} direita={abrir} />} />;
  }
  return <Cartao s={s} corpo={<><Pares itens={[ultima]} />{proc}</>} pe={<PeCartao esquerda={pedir(false)} direita={abrir} />} />;
}

function SeloFonte({ f }: { f: FonteRadar }) {
  return f.situacao === "lida" ? <SeloP tom="bom">Lida</SeloP>
    : f.situacao === "aguardando" ? <SeloP tom="neutro">Aguardando</SeloP> : <SeloP tom="ruim">Com problema</SeloP>;
}

function CartaoRadar({ s, ir, aoVerFontes }: { s: Servico; ir: Ir; aoVerFontes: () => void }) {
  if (s.estado === "sem") {
    return <Cartao s={s} corpo={<><p className="k-texto">O radar ainda não entregou leitura.</p>
      <p className="k-apoio k-apoio--pequeno">As fontes aparecem aqui com a primeira leitura, e Licitações entra no menu.</p></>}
      pe={<PeCartao esquerda={<Nota>Sem ação aqui: a leitura vem de um serviço externo.</Nota>} />} />;
  }
  const fontes = s.fontes ?? [];
  return (
    <Cartao s={s} corpo={<>
      <Pares itens={[["Última leitura", hoje(s.ultima_leitura), s.estado === "atrasado" ? "ruim" : undefined]]} />
      {fontes.length > 0 && (
        <ul className="k-lista k-lista--compacta">
          {fontes.slice(0, 6).map(f => (
            <li key={f.fonte} className="k-lista__item">
              <span className="k-lista__textos ad-lista-textos"><span className="k-texto">{f.nome}</span>
                {f.situacao === "problema" && f.problema && <span className="k-lista__apoio">{f.problema}</span>}</span>
              <span className="k-lista__acao"><SeloFonte f={f} />
                <span className="k-apoio k-apoio--pequeno k-num ad-fonte__n">{f.lidos ? `${f.lidos.toLocaleString("pt-BR")} lidos` : "—"}</span></span>
            </li>
          ))}
        </ul>
      )}</>}
      pe={<PeCartao esquerda={fontes.length > 0 ? <button type="button" className="k-link k-link--icone ad-link-botao" onClick={aoVerFontes}>Ver todas as fontes ({fontes.length})<IconeKit nome="direita" className="k-icone--16" /></button> : undefined}
        direita={<LinkSeta para={{ tela: "licitacoes" }} ir={ir}>Abrir Licitações</LinkSeta>} />} />
  );
}

const contatoTecnico = (m: Monitoramento) => contato(m.responsavel_tecnico);

function CartaoBackup({ s, m }: { s: Servico; m: Monitoramento }) {
  const guardadas = s.pasta_sem_acesso ? "—" : `${(s.guardadas ?? 0).toLocaleString("pt-BR")} cópias${s.tamanho_bytes ? ` · ${fmtTamanho(s.tamanho_bytes)}` : ""}`;
  const falha = s.nivel === "falha";
  const nota = falha ? `Sem botão aqui. Avise ${contatoTecnico(m)}: ele confere o disco e executa a tarefa novamente.`
    : "Tarefa do servidor, de hora em hora. Sem ação aqui.";
  return <Cartao s={s} corpo={<>
    <Pares itens={[["Banco de dados", hoje(s.banco), falha && (s.atrasado || !s.erro_arquivos) ? "ruim" : undefined],
                   ["Arquivos", hoje(s.arquivos), falha && s.erro_arquivos ? "ruim" : undefined], ["Guardadas", guardadas]]} />
    {falha && <Aviso tom="ruim" linha>{s.erro
      ? `Falha ${s.erro_em ? `em ${hoje(s.erro_em)} ` : ""}(${s.erro}). ${s.banco ? `Último snapshot válido: ${hoje(s.banco)}. ` : ""}Confira a tarefa do servidor e a pasta de backups.`
      : `${s.banco ? `Sem snapshot desde ${hoje(s.banco)}.` : s.pasta_sem_acesso ? "A pasta de backups está sem acesso." : "Nenhum snapshot guardado neste servidor."} Confira a tarefa do servidor e a pasta de backups.`}</Aviso>}</>}
    pe={<PeCartao esquerda={<Nota>{nota}</Nota>} />} />;
}

function CartaoExterna({ s, m }: { s: Servico; m: Monitoramento }) {
  if (s.estado === "nao") {
    return <Cartao s={s} corpo={<p className="k-texto">A cópia externa não está configurada neste servidor.</p>}
      pe={<PeCartao esquerda={<Nota>Tarefa do servidor. Sem ação aqui.</Nota>} />} />;
  }
  const falha = s.nivel === "falha";
  const nota = falha ? `Sem botão aqui. Avise ${contatoTecnico(m)}: ele confere a tarefa do servidor e a pasta externa.`
    : "Tarefa do servidor, uma vez por noite. Sem ação aqui.";
  return <Cartao s={s} corpo={<>
    <Pares itens={[["Banco de dados", hoje(s.banco), falha && !s.erro_arquivos ? "ruim" : undefined],
                   ["Arquivos", hoje(s.arquivos), falha && s.erro_arquivos ? "ruim" : undefined]]} />
    {falha && <Aviso tom="ruim" linha>{`Falha na cópia ${s.erro_arquivos ? "dos arquivos" : "do banco"}${s.erro_em ? ` em ${hoje(s.erro_em)}` : ""}${s.erro ? ` (${s.erro})` : ""}.`}</Aviso>}
    {s.estado === "nenhuma" && <Aviso tom="alerta" linha>Nenhuma cópia externa feita ainda.</Aviso>}</>}
    pe={<PeCartao esquerda={<Nota>{nota}</Nota>} />} />;
}

function CartaoCopia({ s, falha, gerando, reenviando, aoGerar, aoReenviar, aoLiberar }: {
  s: Servico; falha?: string; gerando: boolean; reenviando: boolean; aoGerar: () => void; aoReenviar: () => void; aoLiberar: () => void;
}) {
  if (s.estado === "nao") {
    return <Cartao s={s} corpo={<p className="k-texto">A cópia cifrada enviada por e-mail ainda não foi configurada neste servidor.</p>}
      pe={<PeCartao esquerda={<Nota>Sem botão até a configuração.</Nota>} />} />;
  }
  // sem copia gerada nao ha' o que reenviar: o link so' aparece com a ultima copia
  const reenviar = s.ultima_copia ? <button type="button" className="k-link k-link--icone ad-link-botao" aria-busy={reenviando || undefined}
    onClick={() => { if (!reenviando) aoReenviar(); }}>{reenviando ? "Reenviando…" : "Reenviar por e-mail"}<IconeKit nome="direita" className="k-icone--16" /></button> : undefined;
  const gerar = (azul: boolean) => <Botao azul={azul} agindo={gerando} textoAgindo="Gerando…" onClick={aoGerar}>Gerar cópia de segurança por e-mail agora</Botao>;
  const atrasada = s.estado === "atrasada";
  // a falha do clique fica no cartao, junto dos botoes: no alto da pagina quem clicou nao a via, e o cartao seguia "Em dia"
  const pares = <><Pares itens={[["Última cópia", s.ultima_copia ? hoje(s.ultima_copia) : "nenhuma", atrasada ? "ruim" : undefined],
                                 ["Último envio por e-mail", s.ultimo_envio ? hoje(s.ultimo_envio) : "nenhum"]]} />
    {falha && <Aviso tom="ruim" linha papel="alert">{falha}</Aviso>}</>;
  if (s.estado === "presa" && s.presa) {
    const p = s.presa;
    return <Cartao s={s} corpo={<>{pares}<Aviso tom="alerta" linha>{p.ja_saiu ? p.mensagem : `Envio retido: ${p.partes && p.partes > 1 ? `a parte ${p.parte} de ${p.partes}` : "o envio"} está reservado desde ${hoje(p.reservado_em)}, sem confirmação de que saiu.`}</Aviso></>}
      pe={<PeCartao esquerda={<Botao azul onClick={aoLiberar}>{p.ja_saiu ? "Concluir registro" : "Liberar envio"}</Botao>} direita={reenviar} />} />;
  }
  if (atrasada) {
    return <Cartao s={s} corpo={<>{pares}<Aviso tom="alerta" linha>{s.dias !== null && s.dias !== undefined
      ? `Atrasada: a última foi gerada há ${s.dias} dias. A cópia deve ser gerada toda semana.`
      : "Nenhuma cópia gerada ainda. A cópia deve ser gerada toda semana."}</Aviso></>}
      pe={<PeCartao esquerda={gerar(true)} direita={reenviar} />} />;
  }
  if (s.estado === "erro") {
    return <Cartao s={s} corpo={<>{pares}<Aviso tom="alerta" linha>{`O último envio falhou: ${s.erro}.`}</Aviso></>}
      pe={<PeCartao esquerda={gerar(false)} direita={reenviar} />} />;
  }
  return <Cartao s={s} corpo={pares} pe={<PeCartao esquerda={gerar(false)} direita={reenviar} />} />;
}

const TIPO_DO_EMAIL: Record<string, string> = { cobranca_certidoes: "certidao", alertas_seguranca: "alerta", copia_dono: "dono" };

function CartaoEmails({ s, ir, eu }: { s: Servico; ir: Ir; eu?: number }) {
  const linhas = s.linhas ?? [];
  const falha = s.nivel === "falha";
  const ha = (...situacoes: string[]) => linhas.some(l => situacoes.includes(l.situacao));
  // "Conectar minha conta" so' para quem e' o remetente: a conta de outra pessoa ela mesma conecta em Minha conta
  const minha = linhas.find(l => (l.situacao === "nao_conectada" || l.situacao === "recusada") && eu !== undefined && l.remetente?.usuario_id === eu);
  return <Cartao s={s} corpo={<>
    {s.redirecionamento && <Aviso tom="ruim" linha>Redirecionamento de teste ativo: todo e-mail do sistema é enviado apenas para o endereço de teste.</Aviso>}
    {falha && ha("nao_conectada") && <Aviso tom="ruim" linha>{`Há e-mail automático sem conta conectada: ele não sai até a conta ser conectada em Minha conta.${linhas.some(l => l.situacao === "nao_conectada" && l.nao_enviados) ? " O que não saiu está em Envios." : ""}`}</Aviso>}
    {falha && ha("recusada") && <Aviso tom="ruim" linha>A Microsoft não aceita mais a conta que envia: os e-mails automáticos dela não saem até a pessoa reconectar em Minha conta.</Aviso>}
    {falha && ha("nao_enviada") && <Aviso tom="ruim" linha>A cobrança de certidões não foi enviada: o motivo está em cada e-mail não enviado.</Aviso>}
    {falha && ha("sem_remetente", "sem_usuario") && <Aviso tom="ruim" linha>Há e-mail automático sem remetente que envie: confira o cadastro geral.</Aviso>}
    {ha("nao_confirmada") && <Aviso tom="alerta" linha>A cobrança de certidões pode não ter saído: confira os Enviados de quem envia. A lista sai de novo no próximo dia útil.</Aviso>}
    {s.alertas_erro && <Aviso tom="alerta" linha>{`Alertas de segurança: ${s.alertas_erro}.`}</Aviso>}
    <ul className="k-lista">
      {linhas.map(l => (
        <li key={l.chave} className="k-lista__item">
          <span className="k-lista__icone"><IconeAd nome="mail" /></span>
          <span className="k-lista__textos ad-lista-textos">
            <span className="k-lista__titulo">{l.nome}</span>
            <span className="k-lista__apoio">{l.remetente ? `pela conta de ${l.remetente.nome}` : "sem remetente"}</span>
            <span className="k-lista__apoio">{l.ultimo_envio
              ? <Link className="k-link" para={{ tela: "admin", aba: "envios" }} busca={{ tipo: TIPO_DO_EMAIL[l.chave] ?? "" }} ir={ir}>Último envio: {hoje(l.ultimo_envio)}</Link>
              : "Nenhum envio ainda"}</span>
            {!!l.nao_enviados && <span className="k-lista__apoio"><Link className="k-link" para={{ tela: "admin", aba: "envios" }} busca={{ tipo: TIPO_DO_EMAIL[l.chave] ?? "" }} ir={ir}>
              {`${l.nao_enviados} ${l.nao_enviados === 1 ? "e-mail não enviado" : "e-mails não enviados"}`}</Link></span>}
          </span>
          <span className="k-lista__acao"><SeloP tom={l.tom}>{l.selo}</SeloP></span>
        </li>
      ))}
    </ul></>}
    pe={<PeCartao esquerda={minha
      ? <Link className="k-botao k-botao--pequeno k-botao--cheio" para={{ tela: "conta" }} ir={ir}>{minha.situacao === "recusada" ? "Reconectar minha conta" : "Conectar minha conta"}</Link>
      : <Nota>Contas Microsoft conectadas: <strong>{s.contas_conectadas ?? 0} de {s.usuarios_ativos ?? 0}</strong> usuários ativos</Nota>}
      direita={<LinkSeta para={{ tela: "admin", aba: "usuarios" }} ir={ir}>Ver usuários</LinkSeta>} />} />;
}

function CartaoSeguranca({ s, ir, m }: { s: Servico; ir: Ir; m: Monitoramento }) {
  const sent = s.sentinela;
  const alertas = s.alertas ?? [];
  const intervalo = sent?.intervalo_min ?? 5;
  const desde = sent?.verificada_em ? diaHora(sent.verificada_em).replace(/^hoje às /, "") : null;
  // minutos entre a ultima verificacao da sentinela e a conferencia (a hora do servidor que montou a resposta)
  const min = sent?.verificada_em ? Math.max(0, Math.floor((new Date(m.conferido_em).getTime() - new Date(sent.verificada_em).getTime()) / 60_000)) : null;
  const itens: { tom: "ruim" | "alerta"; texto: ReactNode; quando: string; extra?: ReactNode }[] = [];
  if (s.cadeia_integra === false) {
    itens.push({ tom: "ruim", texto: "A cadeia da auditoria está quebrada: um registro foi alterado ou apagado fora do sistema.",
                 quando: hoje(s.cadeia_em), extra: <Link className="k-link" para={{ tela: "admin", aba: "auditoria" }} ir={ir}>Abrir a Auditoria</Link> });
  }
  for (const a of alertas) {
    itens.push({ tom: a.nivel === "critico" ? "ruim" : "alerta", texto: a.mensagem,
                 quando: `${hoje(a.ultima)}${a.vezes > 1 ? ` · ${a.vezes} vezes desde ${diaHora(a.primeira).replace(/ às .*/, "")}` : ""}` });
  }
  return <Cartao s={s} larga corpo={<>
    {sent?.roda === false && <Aviso tom="alerta" linha>A sentinela não roda neste servidor: as entradas suspeitas não estão sendo vigiadas.</Aviso>}
    {sent?.roda && sent.parada && <Aviso tom="alerta" linha>{desde
      ? `Sentinela sem verificação desde ${desde}${min !== null ? ` (há ${min} min)` : ""}. Ela verifica as entradas a cada ${intervalo} min; confira a tarefa no servidor.`
      : `A sentinela ainda não registrou verificação. Ela verifica as entradas a cada ${intervalo} min; confira a tarefa no servidor.`}</Aviso>}
    {sent?.roda && <Pares itens={[
      sent.parada ? ["Sentinela", desde ? `última verificação às ${desde}${min !== null ? ` (há ${min} min)` : ""}` : "sem verificação", "ruim"]
        : ["Sentinela", `lê as entradas a cada ${intervalo} min${desde ? ` · última às ${desde}` : ""}`],
      ["Cadeia da auditoria", s.cadeia_integra === false ? "violada" : "íntegra", s.cadeia_integra === false ? "ruim" : undefined]]} />}
    {itens.length ? (
      <ul className="k-lista">
        {itens.map((i, n) => (
          <li key={n} className="k-lista__item">
            <span className={`k-lista__icone ad-icone--${i.tom}`}><IconeKit nome={i.tom === "ruim" ? "octo" : "alerta"} /></span>
            <span className="k-lista__textos ad-lista-textos">
              <span className="k-texto">{i.texto}</span>
              <span className="k-lista__apoio">{i.quando}{i.tom === "ruim" ? " · crítico" : ""}</span>
              {i.extra && <span className="k-lista__apoio">{i.extra}</span>}
            </span>
          </li>
        ))}
      </ul>
    ) : <p className="k-texto">{`Nenhum alerta de segurança nos últimos ${s.periodo_dias ?? 7} dias.`}</p>}
    {(s.alertas_fora ?? 0) > 0 && <Nota>{`E mais ${s.alertas_fora} ${s.alertas_fora === 1 ? "alerta" : "alertas"} na auditoria.`}</Nota>}
    {s.cadeia_integra === false && <Nota>{`Avise ${contatoTecnico(m)}.`}</Nota>}</>}
    pe={<PeCartao esquerda={<Nota>Sem botão: o alerta é encerrado automaticamente ou quando a conferência o resolve.</Nota>}
      direita={<LinkSeta para={{ tela: "admin", aba: "auditoria" }} ir={ir}>Ver a auditoria</LinkSeta>} />} />;
}

function CartaoErro({ s, aoTentar }: { s: Servico; aoTentar: () => void }) {
  return <Cartao s={s} larga={s.chave === "seguranca"} corpo={<Falha variante="compacta" aoTentar={aoTentar}>{`Não foi possível ler ${s.nome.toLowerCase()}.`}</Falha>} />;
}

/* ------------------------------------------------------------------------------------------------ janelas */

function JanelaRodadas({ aoFechar }: { aoFechar: () => void }) {
  const { dados, erro, lendo, recarregar } = useLeitura<{ rodadas: Rodada[] }>("/api/rm/status");
  const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("pt-BR"));
  return (
    <Janela titulo="Rodadas de sincronização com o RM" largura="larga" className="ad-janela--tabela" aoFechar={aoFechar}
      texto="As 10 últimas rodadas, da mais nova para a mais antiga. A sincronização roda de hora em hora."
      pe={<button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Fechar</button>}>
      {erro ? <Falha variante="compacta" aoTentar={() => void recarregar()} tentando={lendo}>{erro}</Falha>
        : !dados ? <Esqueleto forma="longo" />
          : dados.rodadas.length === 0 ? <p className="k-texto">Nenhuma rodada ainda.</p> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta k-tabela--blocos">
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col">Início</th><th scope="col">Disparo</th><th scope="col">Duração</th><th scope="col">Resultado</th>
                  <th scope="col" className="k-tabela__num">Notas</th><th scope="col" className="k-tabela__num">Baixas</th>
                  <th scope="col" className="k-tabela__num">Vinculadas</th><th scope="col" className="k-tabela__num">Ambíguas</th>
                  <th scope="col" className="k-tabela__num">Recebidas</th><th scope="col" className="k-tabela__num">Custos e estoque</th>
                </tr></thead>
                <tbody>{dados.rodadas.map(r => {
                  const falhou = r.estado === "failed";
                  return (
                    <tr key={r.id} className="k-tabela__linha">
                      <td className="k-tabela__curta" data-rotulo="Início">{hoje(r.iniciado_em)}</td>
                      <td data-rotulo="Disparo">{r.disparo === "manual" ? "manual" : "agendada"}</td>
                      <td className="k-tabela__curta" data-rotulo="Duração">{r.terminado_em ? fmtDuracao(r.iniciado_em, r.terminado_em) : "—"}</td>
                      <td data-rotulo="Resultado">{falhou ? <><SeloP tom="ruim">Falha</SeloP>{r.erro && <span className="k-tabela__sub">{r.erro}</span>}</>
                        : r.estado === "running" ? <SeloP tom="info">Em andamento</SeloP> : "OK"}</td>
                      <td className="k-tabela__num" data-rotulo="Notas">{falhou ? "—" : num(r.nfs)}</td>
                      <td className="k-tabela__num" data-rotulo="Baixas">{falhou ? "—" : num(r.baixas)}</td>
                      <td className="k-tabela__num" data-rotulo="Vinculadas">{falhou ? "—" : num(r.alocacoes)}</td>
                      <td className="k-tabela__num" data-rotulo="Ambíguas">{falhou ? "—" : num(r.sugestoes)}</td>
                      <td className="k-tabela__num" data-rotulo="Recebidas">{falhou ? "—" : num(r.recebimentos)}</td>
                      <td className="k-tabela__num" data-rotulo="Custos e estoque">{r.custo_erro || r.custo_tarefas == null
                        ? <><span className="k-num k-num--negativo">não atualizados</span>
                          {r.custo_erro && <span className="k-tabela__sub ad-quebra">{r.custo_erro}</span>}</> : `${num(r.custo_tarefas)} · ${num(r.estoque_baixas)}`}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
    </Janela>
  );
}

function JanelaFontes({ s, aoFechar }: { s: Servico; aoFechar: () => void }) {
  return (
    <Janela titulo="Fontes do radar" largura="larga" className="ad-janela--tabela" aoFechar={aoFechar}
      texto={`Leitura de ${hoje(s.ultima_leitura)}. O radar é um serviço automático externo: o sistema mostra apenas o que ele entregou.`}
      pe={<button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Fechar</button>}>
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--compacta k-tabela--blocos">
          <thead className="k-tabela__cabeca"><tr>
            <th scope="col">Fonte</th><th scope="col">Situação</th><th scope="col" className="k-tabela__num">Lidos</th>
            <th scope="col">Hora</th><th scope="col">Observação</th>
          </tr></thead>
          <tbody>{(s.fontes ?? []).map(f => (
            <tr key={f.fonte} className="k-tabela__linha">
              <td data-rotulo="Fonte">{f.nome}</td>
              <td data-rotulo="Situação"><SeloFonte f={f} /></td>
              <td className="k-tabela__num" data-rotulo="Lidos">{f.lidos ? f.lidos.toLocaleString("pt-BR") : <Traco />}</td>
              <td data-rotulo="Hora">{f.hora ?? <Traco />}</td>
              <td data-rotulo="Observação">{f.problema ?? (f.aguardando ? <span className="k-texto-fraco">{f.aguardando}</span> : <Traco />)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </Janela>
  );
}

function JanelaLiberar({ p, aoFechar, aoLiberar }: { p: ReservaPresa; aoFechar: () => void; aoLiberar: (concluido?: string) => void }) {
  const [motivo, setMotivo] = useState("");
  const [conferi, setConferi] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState("");
  const pronto = !!p.ja_saiu || (motivo.trim().length > 0 && conferi);
  async function liberar(consta = false) {
    setGravando(true); setErro("");
    try {
      const r = await api<Liberacao>("/api/envios/liberar", { method: "POST", body: JSON.stringify({ tabela: p.tabela, id: p.id, justificativa: motivo.trim(), conferi_enviados: conferi,
        ...(consta ? { consta_nos_enviados: true } : {}) }) });
      aoLiberar(r?.concluido);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setGravando(false); }
  }
  const parte = p.partes && p.partes > 1 ? `A parte ${p.parte} de ${p.partes} da cópia` : "A cópia";
  if (p.ja_saiu) return (
    <Janela titulo="Concluir o registro do envio" largura="media" presa={gravando} aoFechar={aoFechar}
      pe={<><button type="button" className="k-botao k-botao--contorno" disabled={gravando} onClick={aoFechar}>Cancelar</button>
        <button type="button" className="k-botao k-botao--cheio" aria-busy={gravando || undefined} aria-disabled={gravando || undefined}
          onClick={() => { if (!gravando) void liberar(); }}>{gravando ? "Concluindo…" : "Concluir registro"}</button></>}>
      <Aviso tom="info" linha>{p.mensagem}</Aviso>
      {erro && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
    </Janela>
  );
  return (
    <Janela titulo="Liberar envio da cópia de segurança por e-mail" largura="media" formulario presa={gravando} aoFechar={aoFechar}
      texto={`${parte} está reservada desde ${hoje(p.reservado_em)}${p.reservado_por_nome ? ` (iniciada por ${p.reservado_por_nome})` : ""}, sem confirmação de que saiu.`}
      pe={<><button type="button" className="k-botao k-botao--contorno" disabled={gravando} onClick={aoFechar}>Cancelar</button>
        <button type="button" className="k-botao k-botao--cheio" aria-busy={gravando || undefined} aria-disabled={gravando || !pronto || undefined}
          onClick={() => { if (!gravando && pronto) void liberar(); }}>{gravando ? "Liberando…" : "Liberar envio"}</button></>}>
      {p.saida === "encerrar" && (
        <Aviso tom="info" acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled={gravando} onClick={() => void liberar(true)}>O e-mail consta nos Enviados: encerrar</button>}>
          Se o e-mail consta nos Enviados, encerre o envio: a cópia conta como enviada e não sai de novo.
        </Aviso>
      )}
      <Aviso tom="alerta" linha>Liberar apenas remove a reserva: nenhum e-mail é enviado. Confira antes se a parte realmente não foi enviada.</Aviso>
      {p.assunto && <p className="k-texto">Procure nos Enviados o assunto “{p.assunto}”{p.assunto_antigo && p.assunto_antigo !== p.assunto
        ? <> ou, se a cópia saiu antes da troca de nome, “{p.assunto_antigo}”</> : null}.</p>}
      {p.liberavel_a_partir_de && <p className="k-apoio k-apoio--pequeno">Só pode ser liberado a partir de {hoje(p.liberavel_a_partir_de)}.</p>}
      <div className="k-campo k-campo--area">
        <label className="k-campo__rotulo" htmlFor="ad-lib-just">Justificativa</label>
        <textarea className="k-campo__entrada" id="ad-lib-just" required maxLength={2000} value={motivo} onChange={ev => setMotivo(ev.target.value)}
          placeholder="Ex.: a caixa de Enviados não tem a parte 2; o servidor reiniciou às 03:06…" />
        <p className="k-campo__ajuda">obrigatória</p>
      </div>
      <label className="k-marcar"><input className="k-marcar__caixa" type="checkbox" checked={conferi} onChange={ev => setConferi(ev.target.checked)} />
        <span className="k-marcar__texto">Conferi a caixa de Enviados</span></label>
      {erro && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
    </Janela>
  );
}

/* ---------------------------------------------------------------------------------------------- a aba */

/** A falha que a propria tela descobre na resposta (a rodada do RM que voltou "failed"): a frase vai inteira ao aviso. */
class FalhaDaAcao extends Error {}

type Acao = "rm" | "siga" | "gerar" | "reenviar";

export default function AdminMonitoramento({ m, erro, lendo, recarregar, ir, eu }: {
  m: Monitoramento | null; erro: string; lendo: boolean; recarregar: () => Promise<void>; ir: Ir; eu?: number;
}) {
  const mostrar = useMensagem();
  const [janela, setJanela] = useState<JanelaAberta>(null);
  // as acoes em curso, e nao so' a ultima: pedir outra nao solta o botao de quem ainda nao terminou
  const [agindo, setAgindo] = useState<ReadonlySet<Acao>>(new Set());
  const [falhaAcao, setFalhaAcao] = useState<{ chave: string; texto: string } | null>(null);
  // a reserva do 409 do Reenviar (#482): a liberacao abre com a linha que o servidor mandou, mesmo antes de o cartao
  // a mostrar na proxima leitura
  const [presa409, setPresa409] = useState<ReservaPresa | null>(null);

  if (erro && !m) {
    return <div className="k-cartao"><Falha variante="corpo" titulo="Não foi possível conferir os serviços." aoTentar={() => void recarregar()} tentando={lendo}>
      {`O servidor respondeu: “${erro}”. As outras abas continuam disponíveis.`}</Falha></div>;
  }
  if (!m) {
    return (
      <div className="k-pilha k-pilha--8">
        <div className="k-aviso k-aviso--linha" role="status" aria-busy="true"><p className="k-aviso__texto">Conferindo os serviços…</p></div>
        {GRUPOS.map(g => (
          <section key={g.id} className="k-pilha k-pilha--3" aria-labelledby={g.id}>
            <h2 className="k-rotulo k-rotulo--versalete" id={g.id}>{g.rotulo}</h2>
            <div className="k-grade k-grade--3">{g.chaves.map(c => (
              <CartaoLendo key={c} nome={NOMES_LENDO.find(n => n[0] === c)![1]} icone={ICONE[c]} larga={c === "seguranca"} />
            ))}</div>
          </section>
        ))}
      </div>
    );
  }

  async function agir(qual: Acao, chave: string, fazer: () => Promise<void>) {
    setAgindo(a => new Set(a).add(qual)); setFalhaAcao(null);
    try { await fazer(); } catch (e) {
      setFalhaAcao({ chave, texto: e instanceof ApiErro || e instanceof FalhaDaAcao ? e.message : mensagemDeErro(e) });
    } finally { setAgindo(a => new Set([...a].filter(q => q !== qual))); void recarregar(); }
  }
  const sincronizar = () => agir("rm", "rm", async () => {
    const r = await api<{ estado: string; erro?: string | null; nfs?: number; baixas?: number; alocacoes?: number; sugestoes?: number; terminado_em?: string | null }>(
      "/api/rm/sincronizar", { method: "POST", limite: LIMITE_RM });
    if (r.estado === "failed") throw new FalhaDaAcao(`A sincronização falhou: ${r.erro ?? "erro desconhecido"}.`);
    mostrar({ titulo: `Sincronização concluída às ${diaHora(r.terminado_em ?? new Date().toISOString()).replace(/^hoje às /, "")}.`,
              texto: `Nesta rodada: ${r.nfs ?? 0} notas e ${r.baixas ?? 0} baixas lidas; ${r.alocacoes ?? 0} vinculadas automaticamente e ${r.sugestoes ?? 0} ambíguas na Conferência.` });
  });
  const pedirSiga = () => agir("siga", "siga", async () => {
    await api("/api/siga/atualizar", { method: "POST", body: JSON.stringify({}), limite: LIMITE_SIGA });
    const atrasado = m.servicos.find(s => s.chave === "siga")?.nivel === "falha";
    mostrar({ titulo: `Leitura do SIGA solicitada às ${diaHora(new Date().toISOString()).replace(/^hoje às /, "")}.`,
              texto: atrasado ? "O cartão continua como Atrasado, na faixa e no sino, até a leitura chegar." : "O botão volta a ficar disponível quando a leitura chegar." });
  });
  const gerar = () => agir("gerar", "copia_email", async () => {
    const r = await api<{ emails?: number; partes?: number | null; completo?: boolean }>("/api/admin/copia-dono", { method: "POST" });
    mostrar({ titulo: r.completo === false ? "Cópia gerada; o envio por e-mail não saiu inteiro." : `Cópia gerada e enviada por e-mail (${r.emails ?? 0} ${r.emails === 1 ? "e-mail" : "e-mails"}).`,
              texto: r.completo === false && r.partes ? `${r.emails ?? 0} de ${r.partes} partes enviadas.` : undefined,
              ...(r.completo === false ? { tom: "alerta" as const, permanente: true } : {}) });
  });
  const reenviar = () => agir("reenviar", "copia_email", async () => {
    let r: { emails: number; partes?: number; resultado_auditado?: boolean };
    try {
      r = await api<typeof r>("/api/admin/copia-dono/reenviar", { method: "POST" });
    } catch (e) {
      if (e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "ENVIO_RESERVADO" && e.corpo?.tabela) {
        setPresa409(e.corpo as ReservaPresa); setJanela("liberar");
        return;
      }
      throw e;
    }
    // #482: o e-mail saiu, mas o resultado nao ficou na auditoria; reenviar mandaria a copia de novo
    if (r.resultado_auditado === false) {
      mostrar({ titulo: "Cópia reenviada por e-mail, mas o resultado não ficou na auditoria.",
                texto: "O banco estava ocupado. Não envie de novo: confira os Enviados.", tom: "alerta", permanente: true });
      return;
    }
    mostrar({ titulo: "Cópia mais recente reenviada por e-mail.", texto: r.partes ? `${r.emails} de ${r.partes} partes enviadas.` : undefined });
  });

  const de = (c: Servico["chave"]) => m.servicos.find(s => s.chave === c)!;
  const cartao = (s: Servico) => {
    if (s.nivel === "erro") return <CartaoErro key={s.chave} s={s} aoTentar={() => void recarregar()} />;
    switch (s.chave) {
      case "rm": return <CartaoRm key="rm" s={s} ir={ir} sincronizando={agindo.has("rm")} aoSincronizar={() => void sincronizar()} aoVerRodadas={() => setJanela("rodadas")} />;
      case "siga": return <CartaoSiga key="siga" s={s} ir={ir} pedindo={agindo.has("siga")} aoPedir={() => void pedirSiga()} />;
      case "radar": return <CartaoRadar key="radar" s={s} ir={ir} aoVerFontes={() => setJanela("fontes")} />;
      case "backup": return <CartaoBackup key="backup" s={s} m={m} />;
      case "externa": return <CartaoExterna key="externa" s={s} m={m} />;
      case "copia_email": return <CartaoCopia key="copia" s={s} falha={falhaAcao?.chave === "copia_email" ? falhaAcao.texto : undefined} gerando={agindo.has("gerar")} reenviando={agindo.has("reenviar")}
        aoGerar={() => void gerar()} aoReenviar={() => void reenviar()} aoLiberar={() => setJanela("liberar")} />;
      case "emails": return <CartaoEmails key="emails" s={s} ir={ir} eu={eu} />;
      case "seguranca": return <CartaoSeguranca key="seguranca" s={s} ir={ir} m={m} />;
    }
  };
  return (
    <div className="k-pilha k-pilha--8">
      <Faixa m={m} ir={ir} lendo={lendo} aoConferir={() => void recarregar()} />
      {/* a falha de uma fonte externa (o RM, o SIGA) leva o "Tentar novamente" (#1007); a da copia fica no cartao dela */}
      {falhaAcao && (falhaAcao.chave === "rm" || falhaAcao.chave === "siga")
        && <Falha variante="compacta" tentando={agindo.has(falhaAcao.chave)} aoTentar={() => void (falhaAcao.chave === "rm" ? sincronizar() : pedirSiga())}>{falhaAcao.texto}</Falha>}
      {GRUPOS.map(g => (
        <section key={g.id} className="k-pilha k-pilha--3" aria-labelledby={g.id}>
          <h2 className="k-rotulo k-rotulo--versalete" id={g.id}>{g.rotulo}</h2>
          <div className="k-grade k-grade--3">{g.chaves.map(c => cartao(de(c)))}</div>
        </section>
      ))}
      {janela === "rodadas" && <JanelaRodadas aoFechar={() => setJanela(null)} />}
      {janela === "fontes" && <JanelaFontes s={de("radar")} aoFechar={() => setJanela(null)} />}
      {janela === "liberar" && (presa409 ?? de("copia_email").presa) && (
        <JanelaLiberar p={(presa409 ?? de("copia_email").presa)!} aoFechar={() => { setJanela(null); setPresa409(null); }}
          aoLiberar={concluido => { setJanela(null); setPresa409(null); mostrar({ titulo: concluido ?? "Reserva removida. Nenhum e-mail foi enviado." }); void recarregar(); }} />
      )}
    </div>
  );
}

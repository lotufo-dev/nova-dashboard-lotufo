import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiErro, baixarArquivo } from "./api";
import { anosAteHoje, chaveDoRecorte, diaEHora, estadoDoFechamento, nomeDoCsvEmAberto, recorteDoEmAberto, type BaixasRm, type Metrica, type RespostaEmAberto, type RespostaFechamento, type Vista } from "./financeiroDados";
import FinanceiroEmAberto, { CarregandoEmAberto } from "./FinanceiroEmAberto";
import FinanceiroFechamento, { CarregandoFechamento } from "./FinanceiroFechamento";
import { Girador, IconeKit } from "./iconesKit";
import type { Usuario } from "./Login";
import { lembrar, useConferindo, useRelendo } from "./memoria";
import { useMensagem } from "./mensagemFlutuante";
import { Abas, CabecaPagina, Dica, Falha, Periodo } from "./pecasKit";
import type { AbaFinanceiro, Busca, Ir } from "./rota";
import "./financeiro.css";

// O Financeiro (docs/adr/0023, prototipo aprovado prototipos/financeiro/final-kit): uma pagina, duas abas. Em aberto
// ("/financeiro", ?contratante= e ?obra=) e Fechamento ("/financeiro/fechamento", ?ano=, ?vista=, ?metrica=, ?mes=).
// Pagina do kit, fora da ilha .ta-legado: cabecalho, abas e o periodo do ano sao as pecas de pecasKit.tsx. Cada aba le
// a sua rota uma vez e guarda a leitura (trocar de aba nao le de novo; o filtro por obra le o recorte da obra). A
// pagina guarda tambem o endereco de cada aba, para a volta cair onde a pessoa estava.

type Leitura<T> = { estado: "lendo" } | { estado: "ok"; dado: T } | { estado: "erro"; erro: unknown };
const rotaDoEmAberto = (obra: string) => `/api/a-receber${obra ? `?obra=${obra}` : ""}`;
/** O que a aba mostra ate' a resposta chegar: a de antes (memoria.ts), se houver, ou o esqueleto. */
const inicial = <T,>(caminho: string): Leitura<T> => {
  const antes = lembrar<T>(caminho);
  return antes ? { estado: "ok", dado: antes } : { estado: "lendo" };
};
/** A resposta que chegou; a mesma de antes deixa o estado como esta' (a tela nao se redesenha). */
const lida = <T,>(l: Leitura<T> | null, dado: T): Leitura<T> => (l?.estado === "ok" && l.dado === dado ? l : { estado: "ok", dado });

const SEM_ACESSO = (e: unknown) => e instanceof ApiErro && e.status === 403;

function Baixas({ b }: { b: BaixasRm | undefined }) {
  if (!b?.lidas_em) return null;
  const [dia, hora] = diaEHora(b.lidas_em);
  if (b.atrasadas) {
    return (
      <span className="k-parada k-parada--alerta" role="status">
        <span className="k-parada__dias">Baixas do RM lidas em {dia} às {hora}</span>
        <span className="k-parada__apoio">o Em aberto pode incluir notas já pagas</span>
      </span>
    );
  }
  return <p className="k-apoio k-apoio--pequeno">Baixas do RM lidas em {dia} às {hora}</p>;
}

function SemAcesso() {
  return (
    <div className="k-cartao">
      <div className="k-sem-permissao">
        <h2 className="k-sem-permissao__titulo">Sem acesso a esta página</h2>
        <p className="k-sem-permissao__texto">O seu perfil não tem a leitura dos painéis. Se precisar dela, solicite à Administração.</p>
      </div>
    </div>
  );
}

/** O botao Exportar CSV: "Exportando…" com o girador enquanto o arquivo sai; com `recorte`, a dica diz o que vai nele.
 *  Desligado enquanto a lista de antes e' conferida: o arquivo sai do servidor, e a tela ainda mostraria outro valor. */
function BotaoCsv({ indo, desligado, recorte, aoClicar }: { indo: boolean; desligado?: boolean; recorte?: string; aoClicar: () => void }) {
  const conferindo = useConferindo();
  const botao = indo
    ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy="true" aria-disabled="true"><Girador />Exportando…</button>
    : <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled={desligado || conferindo} onClick={aoClicar}><IconeKit nome="baixar" />Exportar CSV</button>;
  return recorte ? <Dica texto={recorte} posicao="baixo" alinhar="fim">{botao}</Dica> : botao;
}

export default function Financeiro({ aba, busca, ir, usuario }: { aba: AbaFinanceiro; busca: Busca; ir: Ir; usuario: Usuario }) {
  const [emAbertoLido, setEmAberto] = useState<{ obra: string; leitura: Leitura<RespostaEmAberto> } | null>(null);
  const [fechLido, setFech] = useState<Leitura<RespostaFechamento> | null>(null);
  const [csv, setCsv] = useState<{ indo: AbaFinanceiro | null; erro: AbaFinanceiro | null }>({ indo: null, erro: null });
  const [bloco, vigiar] = useRelendo();
  const mensagem = useMensagem();
  // o endereco de cada aba, para voltar a ela como estava
  const memoria = useRef<Record<AbaFinanceiro, Busca>>({ "em-aberto": {}, fechamento: {} });
  useEffect(() => { memoria.current[aba] = busca; }, [aba, busca]);
  const obra = /^[1-9][0-9]{0,14}$/.test(busca.obra ?? "") ? busca.obra : "";
  // a aba que o efeito ainda vai pedir ja' desenha a resposta de antes, se houver: nem um quadro de esqueleto
  const emAberto = aba === "em-aberto" && emAbertoLido?.obra !== obra
    ? { obra, leitura: inicial<RespostaEmAberto>(rotaDoEmAberto(obra)) } : emAbertoLido;
  const fech = aba === "fechamento" && !fechLido ? inicial<RespostaFechamento>("/api/fechamento") : fechLido;

  const lerEmAberto = useCallback((o: string) => {
    const caminho = rotaDoEmAberto(o);
    const deAntes = inicial<RespostaEmAberto>(caminho);
    setEmAberto({ obra: o, leitura: deAntes });
    const ler = () => api<RespostaEmAberto>(caminho)
      .then(dado => setEmAberto(a => {
        if (a?.obra !== o) return a;
        const l = lida(a.leitura, dado);
        return l === a.leitura ? a : { obra: o, leitura: l };
      }))
      .catch(erro => setEmAberto(a => (a && a.obra === o ? { obra: o, leitura: { estado: "erro", erro } } : a)));
    if (deAntes.estado === "ok") vigiar(ler); else void ler();
  }, [vigiar]);
  const lerFechamento = useCallback(() => {
    const deAntes = inicial<RespostaFechamento>("/api/fechamento");
    setFech(deAntes);
    const ler = () => api<RespostaFechamento>("/api/fechamento").then(dado => setFech(l => lida(l, dado))).catch(erro => setFech({ estado: "erro", erro }));
    if (deAntes.estado === "ok") vigiar(ler); else void ler();
  }, [vigiar]);

  useEffect(() => {
    if (aba === "em-aberto" && emAbertoLido?.obra !== obra) lerEmAberto(obra);
    if (aba === "fechamento" && !fechLido) lerFechamento();
  }, [aba, obra, emAbertoLido, fechLido, lerEmAberto, lerFechamento]);

  const irPara = (a: AbaFinanceiro, b: Busca) => ir(a === "fechamento" ? { tela: "financeiro", aba: "fechamento" } : { tela: "financeiro" }, { busca: b });
  const trocarAba = (a: AbaFinanceiro) => { if (a !== aba) irPara(a, memoria.current[a]); };

  const anos = fech?.estado === "ok" ? fech.dado.anos : [];
  const estado = estadoDoFechamento(busca, anos.length ? anos : anosAteHoje());
  const mudarFechamento = (m: { ano?: string; vista?: Vista; metrica?: Metrica; mes?: string | null }) => {
    const n = { ...estado, ...m };
    const ultimo = anos[anos.length - 1];
    const b: Busca = {};
    if (n.ano !== ultimo) b.ano = n.ano;
    if (n.vista !== "mes") b.vista = n.vista;
    if (n.vista === "comparar" && n.metrica !== "medido") b.metrica = n.metrica;
    if (n.mes) b.mes = n.mes;
    if (busca.ordem) b.ordem = busca.ordem;   // a ordem da tabela por contratante (#1010) fica ao trocar de ano
    irPara("fechamento", b);
  };
  // do Fechamento para o Em aberto: a parte do ano de origem fica destacada (?vindo=)
  const verEmAberto = (contratante: string | null) =>
    irPara("em-aberto", { ...(contratante ? { contratante } : {}), vindo: estado.ano });

  const exportar = (qual: AbaFinanceiro) => {
    setCsv({ indo: qual, erro: null });
    let caminho: string, nome: string, texto: string;
    if (qual === "em-aberto") {
      const r = emAberto?.leitura.estado === "ok" ? emAberto.leitura.dado : null;
      const q = new URLSearchParams();
      const chave = chaveDoRecorte(r?.contratantes ?? [], busca.contratante);
      if (obra) q.set("obra", obra);
      else if (chave) q.set("contratante", chave);
      caminho = `/api/a-receber.csv${q.size ? `?${q}` : ""}`;
      nome = nomeDoCsvEmAberto(r?.hoje ?? "", obra || null, obra ? null : chave);
      texto = r ? recorteDoEmAberto(r, busca) : "uma linha por nota do recorte";
    } else {
      caminho = `/api/fechamento.csv?ano=${estado.ano}`;
      nome = `fechamento-${estado.ano}.csv`;
      texto = "uma linha por medição do ano";
    }
    baixarArquivo(caminho, nome)
      .then(() => { setCsv({ indo: null, erro: null }); mensagem({ titulo: `Baixado: ${nome}`, texto }); })
      .catch(() => setCsv({ indo: null, erro: qual }));
  };
  const erroCsv = (qual: AbaFinanceiro) => csv.erro === qual
    ? <Falha aoTentar={() => exportar(qual)}><strong>Não foi possível gerar o CSV.</strong></Falha> : null;

  const fechOk = fech?.estado === "ok" ? fech.dado : null;
  const aberto = emAberto?.leitura.estado === "ok" ? emAberto.leitura.dado : null;
  const baixas = (aba === "fechamento" ? fechOk?.baixas_rm : aberto?.baixas_rm) ?? aberto?.baixas_rm ?? fechOk?.baixas_rm;
  const ano = Number(estado.ano);
  const periodo = aba === "fechamento" && fechOk ? (
    <Periodo rotulo="Ano" valor={estado.ano}
      anterior={{ rotulo: "Ano anterior", aoIr: anos.includes(String(ano - 1)) ? () => mudarFechamento({ ano: String(ano - 1), mes: null }) : undefined }}
      proximo={{ rotulo: "Próximo ano", aoIr: anos.includes(String(ano + 1)) ? () => mudarFechamento({ ano: String(ano + 1), mes: null }) : undefined }} />
  ) : undefined;

  let painel: ReactNode;
  if (aba === "em-aberto") {
    const l = emAberto?.obra === obra ? emAberto.leitura : { estado: "lendo" as const };
    if (l.estado === "lendo") painel = <CarregandoEmAberto />;
    else if (l.estado === "erro") {
      painel = SEM_ACESSO(l.erro) ? <SemAcesso />
        : l.erro instanceof ApiErro && l.erro.status === 404
          ? <Falha aoTentar={() => irPara("em-aberto", {})}><strong>Obra não encontrada.</strong></Falha>
          : <Falha aoTentar={() => lerEmAberto(obra)}><strong>Não foi possível carregar o Em aberto.</strong></Falha>;
    } else {
      painel = (
        <FinanceiroEmAberto r={l.dado} busca={busca} ir={ir} perfil={usuario.perfil} mudar={b => irPara("em-aberto", b)}
          erroCsv={erroCsv("em-aberto")}
          csv={<BotaoCsv indo={csv.indo === "em-aberto"} recorte={recorteDoEmAberto(l.dado, busca)} aoClicar={() => exportar("em-aberto")} />} />
      );
    }
  } else if (!fech || fech.estado === "lendo") painel = <CarregandoFechamento />;
  else if (fech.estado === "erro") {
    painel = SEM_ACESSO(fech.erro) ? <SemAcesso />
      : <Falha aoTentar={lerFechamento}><strong>Não foi possível carregar o Fechamento.</strong></Falha>;
  } else {
    painel = (
      <FinanceiroFechamento f={fech.dado} {...estado} ir={ir} perfil={usuario.perfil} mudar={mudarFechamento} verEmAberto={verEmAberto}
        erroCsv={erroCsv("fechamento")}
        csv={desligado => <BotaoCsv indo={csv.indo === "fechamento"} desligado={desligado} aoClicar={() => exportar("fechamento")} />} />
    );
  }

  return (
    <>
      <CabecaPagina titulo="Financeiro" apoio="Valores na participação da Lotufo." acoes={<Baixas b={baixas} />} />
      <Abas rotulo="Vistas do Financeiro" atual={aba} aoEscolher={trocarAba} idPainel="fin-painel" lado={periodo}
        abas={[{ chave: "em-aberto", rotulo: "Em aberto" }, { chave: "fechamento", rotulo: "Fechamento" }]} />
      <div className="k-abas__painel k-grade" id="fin-painel" role="tabpanel" aria-label={aba === "fechamento" ? "Fechamento" : "Em aberto"} ref={bloco}>
        {painel}
      </div>
    </>
  );
}

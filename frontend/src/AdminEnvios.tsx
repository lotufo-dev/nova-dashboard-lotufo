import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { diaCurto, diaHora, filtrarEnvios, textoDaObra, type Envio, type FiltroEnvios, type RespostaEnvios } from "./administracao";
import { FalhaDaAba, FalhaDaReleitura, Fraco, LinhasEsqueleto, RodapeTabela, SeloP, Sub, Traco, useLeitura } from "./adminPecas";
import { fmtTamanho } from "./formato";
import { guardandoOFoco } from "./foco";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { Falha, Janela, Pares } from "./pecasKit";
import { usePresoNaTela } from "./pecasKitCampos";
import { trocarBusca, type Busca, type Ir } from "./rota";

// Administracao > Envios (prototipo aprovado de 03/12/2026): tudo o que saiu em nome da empresa, pelo sistema ou
// registrado como envio externo (`GET /api/admin/envios`). Tipo e Meio na coluna (a partir de 1280 px), Conta, Obra e
// Periodo no cabecalho; no celular, Tipo e Obra a' vista e o resto no Filtrar. Os filtros ficam no endereco.

const POR_VEZ = 14;
const PERIODOS: { id: "30" | "7" | "todo"; rotulo: string }[] = [
  { id: "30", rotulo: "Últimos 30 dias" }, { id: "7", rotulo: "Últimos 7 dias" }, { id: "todo", rotulo: "Todo o período" },
];
const PASSO: Record<string, string> = { nota: "passo-5", espelho: "passo-3", planilha: "passo-1", assinados: "passo-2", resposta: "passo-2" };

const quando = (e: Envio) => (e.so_dia ? diaCurto(e.quando) : diaHora(e.quando));
function DataDupla({ e }: { e: Envio }) {
  const t = quando(e);
  const [d, h] = t.split(" às ");
  return <>{d}{h && <Sub>{h}</Sub>}</>;
}

// o link de dentro da linha clicavel leva a' obra ou a' medicao sem abrir tambem a janela de detalhes da linha
const soOLink = (ev: { target: EventTarget; stopPropagation: () => void }) => {
  if (ev.target instanceof Element && ev.target.closest("a")) ev.stopPropagation();
};

function ObraEMedicao({ e, ir }: { e: Envio; ir: Ir }) {
  if (e.tipo === "certidao" && e.rodada) return <>{`Cobrança de certidões: ${e.certidoes ?? 0} ${e.certidoes === 1 ? "certidão" : "certidões"} de ${e.empresas?.length ?? 0} ${e.empresas?.length === 1 ? "empresa" : "empresas"}`}</>;
  if (!e.contrato_id) return <span>{e.assunto ?? <Traco />}</span>;
  const med = e.medicoes;
  return (
    <span className="ad-obra" title={textoDaObra(e)}>
      <Link className="k-link" para={{ tela: "obra", id: e.contrato_id, aba: "medicoes" }} ir={ir}>{e.obra_numero || e.obra || "Obra"}</Link>
      {e.obra_numero && e.obra && <> <span className="k-texto-fraco">· {e.obra}</span></>}
      <span className="k-tabela__sub ad-obra">{med.length > 1 ? `${med.length} medições`
        : med.length === 1 ? <Link className="k-link" para={{ tela: "medicao", obra: med[0].contrato_id, id: med[0].medicao_id }} secao={PASSO[e.tipo]} ir={ir}>{med[0].titulo}</Link> : e.assunto}</span>
    </span>
  );
}

// a que o servico de e-mail nao confirmou pode ter saido: o selo nao diz que nao saiu
const seloDaFalha = (e: Envio) => (e.falha?.incerta ? <SeloP tom="alerta">Não confirmado</SeloP> : <SeloP tom="ruim">Não enviado</SeloP>);

function Para({ e }: { e: Envio }) {
  if (e.meio === "externo") return <span className="k-tabela__curta">{[e.meio_externo, e.numero_protocolo].filter(Boolean).join(" · ") || (e.numero_oficio ? `ofício ${e.numero_oficio}` : "registrado")}</span>;
  if (e.tipo === "certidao" && e.rodada) return <>{`${e.certidoes ?? 0} certidões`}</>;
  if (!e.para.length) return <Traco />;
  return <><span className="ad-corta" title={e.para.join(", ")}>{e.para[0]}</span>{e.para.length > 1 && <Sub>{`e mais ${e.para.length - 1}`}</Sub>}
    {e.teste && <Sub><SeloP tom="alerta">{e.teste}</SeloP></Sub>}</>;
}

function JanelaEnvio({ e, nomeTipo, ir, aoFechar }: { e: Envio; nomeTipo: string; ir: Ir; aoFechar: () => void }) {
  const anexos = e.lista_anexos.length ? <>{e.lista_anexos.map((a, i) => <Fragment key={i}>{i > 0 && <br />}{a.nome}{a.tamanho ? ` · ${fmtTamanho(a.tamanho)}` : ""}</Fragment>)}</>
    : e.anexos ? `${e.anexos}` : "nenhum";
  const obraMed = e.contrato_id ? <>
    <Link className="k-link" para={{ tela: "obra", id: e.contrato_id, aba: "medicoes" }} ir={ir}>{textoDaObra(e)}</Link>
    {e.medicoes.map(m => <Fragment key={m.medicao_id}><br /><Link className="k-link" para={{ tela: "medicao", obra: m.contrato_id, id: m.medicao_id }} secao={PASSO[e.tipo]} ir={ir}>
      {`${m.titulo}${m.contrato_id !== e.contrato_id ? ` (${textoDaObra(m)})` : ""}`}</Link></Fragment>)}
  </> : <Traco />;
  const lista = (l: string[]) => (l.length ? l.join(", ") : "—");
  let itens: [string, ReactNode][];
  if (e.falha) {
    itens = [["Tipo", <>{nomeTipo} {seloDaFalha(e)}</>],
             ["Motivo", e.falha.texto],
             ["Última tentativa", quando(e)], ["Tentativas", String(e.falha.tentativas)], ["Conta", e.conta ?? "—"],
             ["Assunto", e.assunto ?? "—"], ["Obra e medição", obraMed]];
  } else if (e.meio === "externo") {
    itens = [["Tipo", <>{nomeTipo} <SeloP tom="neutro">Externo</SeloP></>], ["Meio", e.meio_externo ?? "Externo"], ["Data informada", quando(e)],
             ["Nº do protocolo", e.numero_protocolo ?? "—"], ["Nº do ofício", e.numero_oficio ?? "—"], ...(e.assunto ? [["Assunto", e.assunto] as [string, ReactNode]] : []), ["Obra e medição", obraMed], ["Observação", e.observacao ?? "—"],
             ["Registrado por", `${e.conta ?? "—"}${e.registrado_em ? `, ${diaHora(e.registrado_em)}` : ""}`],
             [e.tipo === "carta" ? "Carta anexada" : "E-mail anexado", e.arquivo ? "sim" : "não"], ...(e.versao ? [["Versão", String(e.versao)] as [string, ReactNode]] : [])];
  } else if (e.tipo === "certidao" && e.rodada) {
    itens = [["Tipo", nomeTipo], ["Meio", "Pelo sistema"], ["Data e hora", quando(e)], ["Conta", e.conta ?? "—"],
             ["Certidões cobradas", String(e.certidoes ?? 0)],
             ["Empresas", (e.empresas ?? []).length ? <>{(e.empresas ?? []).map((x, i) => <Fragment key={i}>{i > 0 && <br />}<strong className="k-texto--forte">{x.empresa}</strong>: {x.certidoes.join(", ")}</Fragment>)}</> : "—"],
             ["Para", lista(e.para)], ["Assunto", e.assunto ?? "—"]];
  } else {
    itens = [["Tipo", nomeTipo], ["Meio", "Pelo sistema"], ["Data e hora", quando(e)], ["Conta", e.conta ?? "—"],
             ["Para", e.teste ? <>{lista(e.para)} <SeloP tom="alerta">{e.teste}</SeloP></> : lista(e.para)],
             ["Cópia", lista(e.copia)], ["Cco", lista(e.cco)], ["Assunto", e.assunto ?? "—"], ["Anexos", anexos], ["Obra e medição", obraMed]];
    if (e.tipo === "dono" && e.partes) itens.push(["Partes enviadas", `${e.partes_enviadas ?? 0} de ${e.partes}`]);
    if (e.alerta) itens.push(["Alerta", e.alerta]);
  }
  return (
    <Janela titulo="Detalhes do envio" largura="larga" aoFechar={aoFechar} pe={<button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Fechar</button>}>
      <Pares linha pares={itens.map(([rotulo, valor]) => ({ rotulo, valor }))} />
    </Janela>
  );
}

export default function AdminEnvios({ busca, ir }: { busca: Busca; ir: Ir }) {
  const id = useId();
  const periodo = (["30", "7", "todo"] as const).find(p => p === busca.periodo) ?? "30";
  const { dados, erro, lendo, recarregar } = useLeitura<RespostaEnvios>(`/api/admin/envios?periodo=${periodo}`);
  const [mais, setMais] = useState(false);
  const [abertas, setAbertas] = useState<Set<string>>(new Set());
  const [aberto, setAberto] = useState<string | null>(null);
  const [painel, setPainel] = useState(false);
  const raizFiltrar = useRef<HTMLDivElement>(null), painelFiltrar = useRef<HTMLDivElement>(null);
  usePresoNaTela(painel, raizFiltrar, painelFiltrar);

  const f: FiltroEnvios = { tipo: busca.tipo || undefined, meio: busca.meio === "sistema" || busca.meio === "externo" ? busca.meio : undefined,
                            conta: busca.conta || undefined, obra: /^\d+$/.test(busca.obra ?? "") ? busca.obra : undefined };
  const filtrou = !!(f.tipo || f.meio || f.conta || f.obra);
  // como na Auditoria: com filtro ou periodo trocado, a falha fica sob os filtros, para dar para trocar ou limpar
  if (erro && !dados && !filtrou && periodo === "30") return <FalhaDaAba nome="os envios" erro={erro} aoTentar={() => void recarregar()} tentando={lendo} />;
  const base = dados?.envios ?? [];
  const l = filtrarEnvios(base, f);
  const nomeTipo = (t: string) => dados?.tipos.find(x => x.id === t)?.nome ?? t;
  const nTipo = (t?: string) => filtrarEnvios(base, f, "tipo").filter(e => !t || e.tipo === t).length;
  const nMeio = (m: string) => filtrarEnvios(base, f, "meio").filter(e => e.meio === m).length;
  const tiposVis = (dados?.tipos ?? []).filter(t => nTipo(t.id) > 0 || f.tipo === t.id);
  const contas = [...new Set(base.map(e => e.conta).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const obrasMap = new Map<string, string>();
  for (const e of base) if (e.contrato_id) obrasMap.set(String(e.contrato_id), textoDaObra(e));
  const obras = [...obrasMap.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
  const mudar = (k: string, v: string) => { setMais(false); trocarBusca({ [k]: v || null }); };
  const limpar = () => { setMais(false); trocarBusca({ tipo: null, meio: null, conta: null, obra: null, periodo: null }); };
  const alternar = (k: string) => setAbertas(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const rodadas = l.filter(e => e.rodada);
  const sis = l.filter(e => e.meio === "sistema" && !e.rodada && !e.falha).length;
  const naoConfirmados = l.filter(e => e.falha?.incerta).length;
  const naoEnviados = l.filter(e => e.falha).length - naoConfirmados;
  const fora = l.filter(e => e.meio === "externo").length;
  const cob = rodadas.reduce((s, e) => s + (e.certidoes ?? 0), 0);
  const intervalo = dados ? (dados.desde ? `${diaCurto(dados.desde)} a ${diaCurto(dados.ate)}` : `até ${diaCurto(dados.ate)}`) : "";

  // como no prototipo: o rotulo fica visivel so' no painel do Filtrar; nos outros, a primeira opcao ja' diz o que e'
  const sel = (k: string, rotulo: string, valor: string, opcoes: ReactNode, cls?: string, suf = "", visivel = false) => (
    <div className={`k-campo k-campo--lista${cls ? ` ${cls}` : ""}`}>
      <label className={`k-campo__rotulo${visivel ? "" : " k-so-leitor"}`} htmlFor={`${id}-${k}${suf}`}>{rotulo}</label>
      <div className="k-campo__controle"><select className="k-campo__entrada" id={`${id}-${k}${suf}`} value={valor} onChange={ev => mudar(k, ev.target.value)}>{opcoes}</select><IconeKit nome="baixo" className="k-campo__icone" /></div>
    </div>
  );
  const opTipo = <><option value="">{`Todos os tipos (${nTipo()})`}</option>{tiposVis.map(t => <option key={t.id} value={t.id}>{`${t.nome} (${nTipo(t.id)})`}</option>)}</>;
  const opMeio = <><option value="">Pelo sistema e externos</option><option value="sistema">{`Pelo sistema (${nMeio("sistema")})`}</option><option value="externo">{`Externo (${nMeio("externo")})`}</option></>;
  const opConta = <><option value="">Todas as contas</option>{contas.map(c => <option key={c} value={c}>{c}</option>)}</>;
  const opObra = <><option value="">Todas as obras</option>{obras.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</>;
  const opPeriodo = <>{PERIODOS.map(p => <option key={p.id} value={p.id}>{p.rotulo}</option>)}</>;
  const nPainel = (f.meio ? 1 : 0) + (f.conta ? 1 : 0) + (periodo !== "30" ? 1 : 0);

  const escolha = (k: "tipo" | "meio", v: string, nome: string, n: number) => (
    <li key={v || "todos"} className="k-lista__item">
      <button type="button" className="k-lista__escolha" aria-current={(f[k] ?? "") === v ? "true" : undefined} onClick={() => mudar(k, (f[k] ?? "") === v && k === "meio" ? "" : v)}>
        <span className="k-lista__rotulo">{nome}</span><span className="k-contador">{dados ? n : ""}</span>
      </button>
    </li>
  );

  let corpo: ReactNode;
  if (erro && !dados) {
    corpo = <div className="k-cartao__corpo"><Falha variante="compacta" titulo="Não foi possível ler os envios desse período."
      aoTentar={() => void recarregar()} tentando={lendo}>{`O servidor respondeu: “${erro}”.`}</Falha></div>;
  } else if (!dados) corpo = <LinhasEsqueleto linhas={5} colunas={5} />;
  else if (!l.length) {
    corpo = filtrou ? (
      <div className="k-vazio"><h3 className="k-titulo-bloco">{periodo === "todo" ? "Nenhum envio com esses filtros." : `Nenhum envio com esses filtros ${periodo === "7" ? "nos últimos 7 dias" : "nos últimos 30 dias"}.`}</h3>
        {periodo !== "todo" && <p className="k-vazio__texto">Um envio mais antigo pode estar fora do período.</p>}
        <div className="k-vazio__acoes">{periodo !== "todo" && <button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(() => mudar("periodo", "todo"))}>Ver todo o período</button>}
          <button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(limpar)}>Limpar filtros</button></div></div>
    ) : (
      <div className="k-vazio"><h3 className="k-titulo-bloco">{dados.desde ? `Nenhum envio entre ${intervalo.replace(" a ", " e ")}.` : "Nenhum envio registrado."}</h3>
        <p className="k-vazio__texto">Nada foi enviado em nome da empresa neste período, nem registrado como envio externo.</p>
        {periodo !== "todo" && <div className="k-vazio__acoes"><button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(() => mudar("periodo", "todo"))}>Ver todo o período</button></div>}</div>
    );
  } else {
    const mostra = mais ? l : l.slice(0, POR_VEZ);
    corpo = <>
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos ad-tenv">
          <thead className="k-tabela__cabeca"><tr>
            <th scope="col" className="k-tabela__curta">Data e hora</th><th scope="col">Tipo</th><th scope="col">Obra e medição</th>
            <th scope="col">Para</th><th scope="col">Conta</th><th scope="col" className="k-tabela__num">Anexos</th>
          </tr></thead>
          <tbody>{mostra.map(e => {
            if (e.rodada) {
              const ab = abertas.has(e.id);
              return (
                <Fragment key={e.id}>
                  <tr className="k-tabela__linha k-tabela__linha--clicavel" aria-expanded={ab} onClick={() => alternar(e.id)}>
                    <td className="k-tabela__curta" data-rotulo="Data e hora"><DataDupla e={e} /></td>
                    <td data-rotulo="Tipo">{nomeTipo(e.tipo)}</td>
                    <td data-rotulo="Obra e medição"><IconeKit nome={ab ? "baixo" : "direita"} className="k-icone--16 k-tabela__seta" /> <ObraEMedicao e={e} ir={ir} />
                      <Sub><button type="button" className="k-link ad-link-botao" aria-expanded={ab} onClick={ev => { ev.stopPropagation(); alternar(e.id); }}>{ab ? "Fechar a rodada" : "Abrir a rodada"}</button>
                        {" · "}<button type="button" className="k-link ad-link-botao" onClick={ev => { ev.stopPropagation(); setAberto(e.id); }}>Detalhes</button></Sub></td>
                    <td data-rotulo="Para"><Para e={e} /></td>
                    <td data-rotulo="Conta">{e.conta ?? <Traco />}</td>
                    <td className="k-tabela__num" data-rotulo="Anexos"><Traco /></td>
                  </tr>
                  {ab && (e.empresas ?? []).map((x, i) => (
                    <tr key={`${e.id}-${i}`} className="k-tabela__linha k-tabela__linha--sub">
                      <td className="k-tabela__curta" data-rotulo="Data e hora">{quando(e).split(" às ")[0]}</td>
                      <td data-rotulo="Tipo">certidão</td>
                      <td data-rotulo="Obra e medição"><strong className="k-texto--forte">{x.empresa}</strong><Sub>{x.certidoes.join(", ")}</Sub></td>
                      <td data-rotulo="Para"><Traco /></td>
                      <td data-rotulo="Conta">{e.conta ?? <Traco />}</td>
                      <td className="k-tabela__num" data-rotulo="Anexos">0</td>
                    </tr>
                  ))}
                </Fragment>
              );
            }
            return (
              <tr key={e.id} className="k-tabela__linha k-tabela__linha--clicavel" tabIndex={0} aria-label={`${nomeTipo(e.tipo)}, ${quando(e)}: ver os detalhes`}
                onClick={() => setAberto(e.id)} onKeyDown={ev => { if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); setAberto(e.id); } }}>
                <td className="k-tabela__curta" data-rotulo="Data e hora"><DataDupla e={e} /></td>
                <td data-rotulo="Tipo">{nomeTipo(e.tipo)}{e.meio === "externo" && <Sub><SeloP tom="neutro">Externo</SeloP></Sub>}{e.falha && <Sub>{seloDaFalha(e)}</Sub>}</td>
                <td data-rotulo="Obra e medição" onClick={soOLink}><ObraEMedicao e={e} ir={ir} /></td>
                <td data-rotulo="Para"><Para e={e} /></td>
                <td data-rotulo="Conta">{e.meio === "externo" ? <><Fraco>registrado por</Fraco> {e.conta ?? "—"}</> : e.conta ?? <Traco />}</td>
                <td className="k-tabela__num" data-rotulo="Anexos">{e.falha ? <Traco /> : e.anexos}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <RodapeTabela esquerda={<>Mostrando <strong>{mostra.length}</strong> de <strong>{l.length}</strong> · clique na linha para ver os detalhes</>}
        botoes={mostra.length < l.length ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setMais(true)}>Carregar mais</button> : undefined} />
    </>;
  }

  const envioAberto = aberto ? base.find(e => e.id === aberto) : null;
  return (
    <div className="ad-inbox">
      <aside className="k-cartao ad-col k-filtros__largo" aria-label="Tipo e meio">
        <p className="k-rotulo k-rotulo--versalete">Tipo</p>
        <ul className="k-lista k-lista--menu">{escolha("tipo", "", "Todos", nTipo())}{tiposVis.map(t => escolha("tipo", t.id, t.nome, nTipo(t.id)))}</ul>
        <p className="k-rotulo k-rotulo--versalete">Meio</p>
        <ul className="k-lista k-lista--menu">{escolha("meio", "sistema", "Pelo sistema", nMeio("sistema"))}{escolha("meio", "externo", "Externo", nMeio("externo"))}</ul>
        <p className="k-apoio k-apoio--pequeno">Cobranças automáticas contam uma vez por rodada. Tipo sem envio no período não aparece.</p>
      </aside>
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="ad-tenv">
        <div className="k-cartao__cabeca">
          <div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="ad-tenv">Envios</h2>
            <p className="k-apoio">Tudo o que foi enviado em nome da empresa, pelo sistema ou registrado como envio externo.</p></div>
          <div className="k-cartao__acoes ad-filtros-env ad-fora-celular">
            {sel("conta", "Conta", f.conta ?? "", opConta)}{sel("obra", "Obra", f.obra ?? "", opObra, "ad-filtro--obra")}{sel("periodo", "Período", periodo, opPeriodo)}
            {(filtrou || periodo !== "30") && <button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(limpar)}>Limpar filtros</button>}
          </div>
          <div className="k-cartao__linha k-filtros__estreito ad-estreito ad-fora-celular">
            <div className="k-pilha k-pilha--linha ad-filtros">{sel("tipo", "Tipo", f.tipo ?? "", opTipo)}{sel("meio", "Meio", f.meio ?? "", opMeio)}</div>
          </div>
          <div className="k-cartao__linha ad-so-celular">
            <div className="k-pilha k-pilha--linha ad-filtros">
              {sel("tipo", "Tipo", f.tipo ?? "", opTipo, undefined, "-cc")}{sel("obra", "Obra", f.obra ?? "", opObra, undefined, "-cc")}
              <div className="k-filtros" ref={raizFiltrar}>
                <button type="button" className="k-botao k-botao--contorno" aria-haspopup="dialog" aria-expanded={painel} aria-controls={`${id}-painel`} onClick={() => setPainel(p => !p)}>
                  <svg className="k-icone" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M6 12h12M10 18h4" /></svg>Filtrar
                  {nPainel > 0 && <> <span className="k-contador k-contador--ativo">{nPainel}</span></>}</button>
                <div ref={painelFiltrar} className="k-filtros__painel k-filtros__painel--esquerda" id={`${id}-painel`} role="dialog" aria-label="Filtros" hidden={!painel}>
                  <div className="k-filtros__topo"><span className="k-titulo-bloco">Filtros</span>
                    <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label="Fechar" onClick={() => setPainel(false)}><IconeKit nome="x" /></button></div>
                  <div className="k-pilha k-pilha--3">{sel("meio", "Meio", f.meio ?? "", opMeio, undefined, "-cc", true)}{sel("conta", "Conta", f.conta ?? "", opConta, undefined, "-cc", true)}{sel("periodo", "Período", periodo, opPeriodo, undefined, "-cc", true)}</div>
                  <div className="k-filtros__pe"><button type="button" className="k-botao k-botao--texto-marca k-botao--pequeno" disabled={!filtrou && periodo === "30"} onClick={limpar}>Limpar filtros</button></div>
                </div>
              </div>
            </div>
          </div>
          <div className="k-cartao__linha k-filtros__resumo ad-resumo">
            {dados ? <><span className="k-filtros__contagem"><strong>{sis + rodadas.length}</strong> pelo sistema
              {rodadas.length > 0 && ` (${sis} ${sis === 1 ? "e-mail" : "e-mails"} e ${rodadas.length} ${rodadas.length === 1 ? "rodada" : "rodadas"} de cobrança, com ${cob} ${cob === 1 ? "cobrança" : "cobranças"})`}
              {" · "}<strong>{fora}</strong> {fora === 1 ? "envio externo registrado" : "envios externos registrados"}
              {naoEnviados > 0 && <>{" · "}<strong>{naoEnviados}</strong> {naoEnviados === 1 ? "não enviado" : "não enviados"}</>}
              {naoConfirmados > 0 && <>{" · "}<strong>{naoConfirmados}</strong> não confirmado</>}</span><span>{intervalo}</span></>
              : <span className="k-esqueleto k-esqueleto--medio" aria-hidden="true" />}
          </div>
          {erro && dados && <div className="k-cartao__linha"><FalhaDaReleitura erro={erro} aoTentar={() => void recarregar()} tentando={lendo} /></div>}
        </div>
        {corpo}
      </section>
      {envioAberto && <JanelaEnvio e={envioAberto} nomeTipo={nomeTipo(envioAberto.tipo)} ir={ir} aoFechar={() => setAberto(null)} />}
    </div>
  );
}

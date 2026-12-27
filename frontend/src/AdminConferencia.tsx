import { useId, useState, type ReactNode } from "react";
import { api, mensagemDeErro } from "./api";
import {
  diaCurto, diaHora, grupoInicial, gruposVisiveis, linhasDoGrupo, textoDaObra,
  type BaixadaMenor, type Conferencia, type Detectada, type DivergenciaConf, type GrupoConf, type MedicaoSemNota,
  type NotaSemMedicao, type RecebidaSemBaixa, type VinculoDesfeito,
} from "./administracao";
import { FalhaDaAba, Fraco, LinhasEsqueleto, MedicaoLink, ObraCelula, RodapeTabela, SeloP, Sub, Traco } from "./adminPecas";
import { brl } from "./formato";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { tituloMedicao } from "./medicao";
import { useMensagem } from "./mensagemFlutuante";
import { Aviso, Janela, Parada as ParadaKit } from "./pecasKit";
import { trocarBusca, type Busca, type Ir } from "./rota";
import { fmtCompetencia } from "./tempo";

// Administracao > Conferencia com o RM (prototipo aprovado de 03/12/2026): a coluna dos grupos (a partir de 1280 px; abaixo,
// o seletor) e uma tabela por grupo, com o filtro de obra. O grupo e a obra ficam no endereco (?grupo=, ?obra=).

const SECAO_NOTAS = "passo-4";
const SECAO_PAGAMENTO = "passo-6";
const DETECTADAS_POR_VEZ = 12;

type DesfeitaDoRm = { id: number; medicao_id: number; desfeita_em: string; motivo_desfazer: string; numero: string; serie: string | null;
                      numero_medicao: number; tipo_medicao: string | null; estado: string; contrato_id: number };

function Parada({ p }: { p: MedicaoSemNota["parada"] }) {
  if (!p || p.dias_uteis === null) return <Traco />;
  const tom = p.situacao === "critico" ? "ruim" : p.situacao === "breve" ? "alerta" : undefined;
  const dias = p.hoje ? "hoje" : p.dias_uteis < 1 ? "menos de 1 dia útil" : p.dias_uteis === 1 ? "1 dia útil" : `${p.dias_uteis} dias úteis`;
  return <ParadaKit dias={dias} tom={tom} apoio={!p.hoje && p.desde ? `desde ${diaCurto(p.desde)}` : undefined} />;
}

const idade = (dia: string | null, hoje: string) => {
  if (!dia) return null;
  const d = Math.round((new Date(`${hoje}T12:00:00Z`).getTime() - new Date(`${dia.slice(0, 10)}T12:00:00Z`).getTime()) / 86_400_000);
  return d >= 0 ? <Sub>{`há ${d} ${d === 1 ? "dia" : "dias"}`}</Sub> : null;
};

type Coluna = { rotulo: string; num?: boolean; curta?: boolean };
const COLUNAS: Record<GrupoConf, Coluna[]> = {
  notas: [{ rotulo: "Nota", curta: true }, { rotulo: "Empresa", curta: true }, { rotulo: "Obra" }, { rotulo: "Emissão", curta: true },
          { rotulo: "Valor", num: true }, { rotulo: "Campo livre 1 (RM)", curta: true }],
  semnota: [{ rotulo: "Obra" }, { rotulo: "Medição", curta: true }, { rotulo: "Competência" }, { rotulo: "Situação" },
            { rotulo: "Sem movimentação", curta: true }, { rotulo: "Valor", num: true }],
  diverg: [{ rotulo: "Obra" }, { rotulo: "Medição", curta: true }, { rotulo: "Competência" }, { rotulo: "Valor da medição", num: true },
           { rotulo: "Notas vinculadas", num: true }, { rotulo: "Diferença", num: true }],
  vinculos: [{ rotulo: "Obra" }, { rotulo: "Medição", curta: true }, { rotulo: "Nota", curta: true }, { rotulo: "Desfeito em", curta: true },
             { rotulo: "Motivo" }, { rotulo: "Situação da medição" }],
  recebidas: [{ rotulo: "Obra" }, { rotulo: "Medição", curta: true }, { rotulo: "Recebida em", curta: true }, { rotulo: "Nota", curta: true },
              { rotulo: "Recebimento" }, { rotulo: "Em aberto no RM", num: true }],
  baixadas: [{ rotulo: "Obra" }, { rotulo: "Medição", curta: true }, { rotulo: "Nota", curta: true }, { rotulo: "Baixa em", curta: true },
             { rotulo: "Valor do título", num: true }, { rotulo: "Valor baixado", num: true }, { rotulo: "Diferença", num: true }],
  detectadas: [{ rotulo: "Obra" }, { rotulo: "Medição detectada", curta: true }, { rotulo: "Competência" }, { rotulo: "Valor", num: true },
               { rotulo: "Detectada em" }],
};

// "Nota 4847", como no protótipo (a série, quando há, depois do hífen)
const nf = (numero: string, serie: string | null) => `Nota ${numero}${serie ? `-${serie}` : ""}`;

// As celulas de uma linha, na ordem de COLUNAS[g]; a chave vai no <td> que as recebe (o indice da coluna).
/* eslint-disable react/jsx-key */
function Celulas({ g, r, ir, hoje }: { g: GrupoConf; r: unknown; ir: Ir; hoje: string }): ReactNode[] {
  switch (g) {
    case "notas": {
      const x = r as NotaSemMedicao;
      return [<strong className="k-texto--forte">{nf(x.numero, x.serie)}</strong>, x.empresa ?? <Traco />, <ObraCelula o={x} ir={ir} />,
              x.emissao ? diaCurto(x.emissao) : <Traco />, brl(x.valor_centavos), x.campo_livre1 ? <Fraco>{x.campo_livre1}</Fraco> : <Traco />];
    }
    case "semnota": {
      const x = r as MedicaoSemNota;
      return [<ObraCelula o={x} ir={ir} />, <MedicaoLink contrato={x.contrato_id} medicao={x.medicao_id} secao={SECAO_NOTAS} ir={ir}>{x.titulo}</MedicaoLink>,
              fmtCompetencia(x.competencia), <SeloP tom="neutro">{x.rotulo_estado}</SeloP>, <Parada p={x.parada} />,
              x.valor_centavos === null ? <Traco /> : brl(x.valor_centavos)];
    }
    case "diverg": {
      const x = r as DivergenciaConf;
      return [<ObraCelula o={x} ir={ir} />, <MedicaoLink contrato={x.contrato_id} medicao={x.medicao_id} secao={SECAO_NOTAS} ir={ir}>{x.titulo}</MedicaoLink>,
              fmtCompetencia(x.competencia), x.na_cota ? <>{brl(x.valor_centavos)}<Sub>na participação da Lotufo</Sub></> : brl(x.valor_centavos), brl(x.alocado_centavos),
              <span className="k-num k-num--negativo">{brl(x.alocado_centavos - x.valor_centavos)}</span>];
    }
    case "vinculos": {
      const x = r as VinculoDesfeito;
      return [<ObraCelula o={x} ir={ir} />, <MedicaoLink contrato={x.contrato_id} medicao={x.medicao_id} secao={SECAO_NOTAS} ir={ir}>{x.titulo}</MedicaoLink>,
              nf(x.numero, x.serie), diaHora(x.desfeita_em), x.motivo_desfazer || <Traco />,
              x.vinculada_agora === null ? <Traco /> : x.vinculada_agora ? <SeloP tom="bom">Vinculada de novo</SeloP> : <SeloP tom="alerta">Sem nota vinculada</SeloP>];
    }
    case "recebidas": {
      const x = r as RecebidaSemBaixa;
      return [<ObraCelula o={x} ir={ir} />, <MedicaoLink contrato={x.contrato_id} medicao={x.medicao_id} secao={SECAO_PAGAMENTO} ir={ir}>{x.titulo}</MedicaoLink>,
              <>{x.recebida_em ? diaCurto(x.recebida_em) : <Traco />}{idade(x.recebida_em, hoje)}</>, nf(x.numero_nf, x.serie),
              x.a_mao ? <span className="k-prazo k-prazo--texto k-prazo--alerta ad-quebra">Registrado à mão</span> : "Pela baixa do RM",
              brl(x.falta_centavos)];
    }
    case "baixadas": {
      const x = r as BaixadaMenor;
      return [<ObraCelula o={x} ir={ir} />,
              x.medicao_id ? <MedicaoLink contrato={x.contrato_id} medicao={x.medicao_id} secao={SECAO_PAGAMENTO} ir={ir}>{x.titulo ?? "Medição"}</MedicaoLink>
                : <><Traco /><Sub>nota sem medição vinculada</Sub>
                  <Sub><Link className="k-link" para={{ tela: "obra", id: x.contrato_id, aba: "medicoes" }} ir={ir}>Abrir a obra</Link></Sub></>,
              nf(x.numero_nf, x.serie), <>{x.data_baixa ? diaCurto(x.data_baixa) : <Traco />}{idade(x.data_baixa, hoje)}</>,
              brl(x.valor_original_centavos), brl(x.valor_baixado_centavos),
              <span className="k-num k-num--negativo">{brl(x.valor_baixado_centavos - x.valor_original_centavos)}</span>];
    }
    case "detectadas": {
      const x = r as Detectada;
      return [<ObraCelula o={x} ir={ir} />, x.numero ? tituloMedicao({ numero: x.numero, tipo: x.tipo ?? "execucao" }) : <Traco />,
              x.competencia ? fmtCompetencia(x.competencia) : <Traco />, x.valor_centavos === null ? <Traco /> : brl(x.valor_centavos),
              x.detectada_em ? diaCurto(x.detectada_em.slice(0, 10)) : <Traco />];
    }
  }
}

/* eslint-enable react/jsx-key */

function chaveDe(g: GrupoConf, r: unknown, i: number): string {
  const x = r as Record<string, unknown>;
  return `${g}-${String(x.nota_id ?? x.titulo_id ?? x.id ?? x.medicao_id ?? i)}-${i}`;
}

export default function AdminConferencia({ c, erro, lendo, recarregar, busca, ir }: {
  c: Conferencia | null; erro: string; lendo: boolean; recarregar: () => Promise<void>; busca: Busca; ir: Ir;
}) {
  const mostrar = useMensagem();
  const idSelGrupo = useId();
  const idSelObra = useId();
  const [maisDetectadas, setMaisDetectadas] = useState(false);
  const [anteriores, setAnteriores] = useState<VinculoDesfeito[]>([]);
  const [haMaisAnteriores, setHaMaisAnteriores] = useState<boolean | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [arquivar, setArquivar] = useState(false);
  const [arquivando, setArquivando] = useState(false);
  const [erroAcao, setErroAcao] = useState("");

  if (erro && !c) return <FalhaDaAba nome="a Conferência com o RM" erro={erro} aoTentar={() => void recarregar()} tentando={lendo} />;
  if (!c) {
    return <section className="k-cartao k-cartao--sem-recuo" aria-busy="true"><div className="k-cartao__cabeca"><h2 className="k-titulo-cartao">Conferência com o RM</h2></div>
      <LinhasEsqueleto linhas={5} colunas={5} /></section>;
  }

  const g = grupoInicial(c, busca.grupo);
  const grupos = gruposVisiveis(c);
  const info = grupos.find(x => x.id === g)!;
  const obra = /^\d+$/.test(busca.obra ?? "") ? Number(busca.obra) : null;
  const doGrupo = (id: GrupoConf) => {
    const l = linhasDoGrupo(c, id);
    const tudo = id === "vinculos" ? [...l, ...anteriores] : l;
    return obra === null ? tudo : tudo.filter(r => r.contrato_id === obra);
  };
  const linhas = doGrupo(g);
  const todasDoGrupo = linhasDoGrupo(c, g).length + (g === "vinculos" ? anteriores.length : 0);
  const zerada = grupos.every(x => linhasDoGrupo(c, x.id).length === 0);

  // as obras do filtro: as que aparecem em algum grupo, pelo numero do contrato
  const obrasMap = new Map<number, string>();
  for (const x of grupos) for (const r of linhasDoGrupo(c, x.id)) if (r.contrato_id) obrasMap.set(r.contrato_id, textoDaObra(r));
  const obras = [...obrasMap.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));

  const rm = c.rm;
  const semRm = rm.estado === "nao";
  const sinc = (
    <>{semRm ? "O RM não está configurado neste servidor"
      : rm.ultima_boa_em ? `Última sincronização: ${diaHora(rm.ultima_boa_em)}` : "Nenhuma sincronização com o RM ainda"}
      {(rm.nivel === "falha") && <> <SeloP tom="ruim">{rm.selo}</SeloP> <Link className="k-link" para={{ tela: "admin" }} secao="rm" ir={ir}>Ver no Monitoramento</Link></>}</>
  );
  const escolher = (id: GrupoConf) => trocarBusca({ grupo: id });
  const n = (id: GrupoConf) => doGrupo(id).length;

  async function carregarAnteriores() {
    const ultimaLinha = [...c!.alocacoes_desfeitas, ...anteriores].at(-1);
    if (!ultimaLinha) return;
    setCarregandoMais(true); setErroAcao("");
    try {
      const r = await api<{ alocacoes_desfeitas: DesfeitaDoRm[]; ha_mais: { alocacoes_desfeitas: boolean } }>(
        `/api/rm/reconciliacao?desfeitas_apos=${ultimaLinha.id}&desfeitas_desde=${c!.desfeitas_desde}`);
      const novas: VinculoDesfeito[] = r.alocacoes_desfeitas.map(x => ({
        ...x, obra: obrasMap.get(x.contrato_id) ?? null, obra_numero: null, vinculada_agora: null,
        titulo: tituloMedicao({ numero: x.numero_medicao, tipo: x.tipo_medicao ?? "execucao" }),
      }));
      setAnteriores(a => [...a, ...novas.filter(x => !a.some(y => y.id === x.id))]);
      setHaMaisAnteriores(r.ha_mais.alocacoes_desfeitas);
    } catch (e) { setErroAcao(mensagemDeErro(e)); } finally { setCarregandoMais(false); }
  }

  async function confirmarArquivar() {
    setArquivando(true); setErroAcao("");
    try {
      await api("/api/admin/fila-antiga/arquivar", { method: "POST" });
      setArquivar(false);
      trocarBusca({ grupo: null });
      mostrar({ titulo: "Fila antiga arquivada.", texto: "O grupo Detectadas a conferir deixou de aparecer. O registro está na Auditoria." });
      void recarregar();
    } catch (e) { setErroAcao(mensagemDeErro(e)); setArquivar(false); } finally { setArquivando(false); }
  }

  const soma = (l: unknown[], f: (r: never) => number) => l.reduce<number>((s, r) => s + f(r as never), 0);
  let rodape: ReactNode = null;
  if (linhas.length) {
    const mostrando = <>Mostrando <strong>{g === "detectadas" && !maisDetectadas ? Math.min(DETECTADAS_POR_VEZ, linhas.length) : linhas.length}</strong> de <strong>{obra === null ? todasDoGrupo : linhas.length}</strong></>;
    if (g === "vinculos") {
      const haMais = haMaisAnteriores ?? c.ha_mais.alocacoes_desfeitas;
      rodape = <RodapeTabela esquerda={<>Mostrando os últimos 30 dias · <strong>{linhas.length}</strong> {linhas.length === 1 ? "vínculo" : "vínculos"}</>}
        botoes={haMais ? <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-busy={carregandoMais || undefined}
          onClick={() => { if (!carregandoMais) void carregarAnteriores(); }}>Carregar mais</button> : undefined} />;
    } else if (g === "detectadas") {
      rodape = <RodapeTabela esquerda={mostrando} botoes={<>
        {!maisDetectadas && linhas.length > DETECTADAS_POR_VEZ && <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setMaisDetectadas(true)}>Carregar mais</button>}
        <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => setArquivar(true)}>Arquivar a fila antiga</button></>} />;
    } else if (g === "recebidas") {
      rodape = <RodapeTabela esquerda={<><strong>{linhas.length}</strong> {linhas.length === 1 ? "nota" : "notas"} · <strong>{brl(soma(linhas, (r: RecebidaSemBaixa) => r.falta_centavos))}</strong> em aberto no RM · da mais antiga para a mais nova</>}
        direita="A medição abre na seção Pagamento." />;
    } else if (g === "baixadas") {
      const semMed = (linhas as BaixadaMenor[]).some(r => !r.medicao_id);
      rodape = <RodapeTabela esquerda={<><strong>{linhas.length}</strong> {linhas.length === 1 ? "título" : "títulos"} · <strong className="k-num--negativo">{brl(soma(linhas, (r: BaixadaMenor) => r.valor_baixado_centavos - r.valor_original_centavos))}</strong> baixados a menos · da mais antiga para a mais nova</>}
        direita={semMed ? "A medição abre na seção Pagamento. Sem medição: a nota não está vinculada a nenhuma; abra a obra e vincule a nota na seção Notas da medição correta." : "A medição abre na seção Pagamento."} />;
    } else {
      const dica = g === "notas" ? "Para vincular: abra a obra, escolha a medição e anexe o PDF da nota na seção Notas. O Campo livre 1 costuma indicar qual é."
        : g === "semnota" ? "Da que aguarda há mais tempo para a mais nova. Clique na medição para vincular a nota na seção Notas."
          : "Clique na medição para vincular a nota na seção Notas.";
      rodape = <RodapeTabela esquerda={mostrando} direita={dica} />;
    }
  }

  const mostra = g === "detectadas" && !maisDetectadas ? linhas.slice(0, DETECTADAS_POR_VEZ) : linhas;
  const cols = COLUNAS[g];
  let corpo: ReactNode;
  if (zerada && anteriores.length === 0) {
    // sem nenhuma sincronizacao, "nenhuma diferenca" afirmaria o que ninguem conferiu
    // a cabeca do cartao ja' diz a sincronizacao (ou que o RM nao esta' configurado): o vazio nao repete
    corpo = semRm
      ? <div className="k-vazio"><h3 className="k-titulo-bloco">Nada a conferir.</h3><p className="k-vazio__texto">A conferência começa quando o RM for configurado.</p></div>
      : rm.ultima_boa_em
        ? <div className="k-vazio"><h3 className="k-titulo-bloco">Nenhuma diferença com o RM.</h3><p className="k-vazio__texto">Todos os grupos estão zerados.</p></div>
        : <div className="k-vazio"><h3 className="k-titulo-bloco">Nada a conferir ainda.</h3><p className="k-vazio__texto">Os grupos se enchem a partir da primeira sincronização.</p></div>;
  } else if (!linhas.length) {
    corpo = <div className="k-vazio"><h3 className="k-titulo-bloco">{obra !== null ? "Nenhuma linha neste grupo para esta obra." : "Nenhuma linha neste grupo."}</h3>
      {obra !== null && <><p className="k-vazio__texto">{obrasMap.get(obra) ?? ""}</p>
        <div className="k-vazio__acoes"><button type="button" className="k-link ad-link-botao" onClick={() => trocarBusca({ obra: null })}>Ver todas as obras</button></div></>}</div>;
  } else {
    corpo = (
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos ad-tconf">
          <thead className="k-tabela__cabeca"><tr>{cols.map(col => (
            <th key={col.rotulo} scope="col" className={col.num ? "k-tabela__num" : col.curta ? "k-tabela__curta" : undefined}>{col.rotulo}</th>
          ))}</tr></thead>
          <tbody>{mostra.map((r, i) => (
            <tr key={chaveDe(g, r, i)} className="k-tabela__linha">
              {Celulas({ g, r, ir, hoje: c.hoje }).map((cel, k) => (
                <td key={k} className={cols[k].num ? "k-tabela__num" : cols[k].curta ? "k-tabela__curta" : undefined} data-rotulo={cols[k].rotulo}>{cel}</td>
              ))}
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }

  const fila = grupos.find(x => x.id === "detectadas");
  const botaoGrupo = (x: typeof grupos[number]) => (
    <li key={x.id} className="k-lista__item">
      <button type="button" className="k-lista__escolha" aria-current={x.id === g ? "true" : undefined} onClick={() => escolher(x.id)}>
        <span className="k-lista__rotulo">{x.nome}{x.id === "vinculos" && <span className="k-lista__apoio">histórico, não conta na aba</span>}</span>
        <span className="k-contador">{n(x.id)}</span>
      </button>
    </li>
  );
  return (
    <div className="ad-inbox">
      <aside className="k-cartao ad-col k-filtros__largo" aria-label="Grupos">
        <p className="k-rotulo k-rotulo--versalete">Grupos</p>
        <p className="k-apoio k-apoio--pequeno">A contagem da aba soma os grupos que requerem ação; Vínculos desfeitos é histórico e não entra.</p>
        <ul className="k-lista k-lista--menu">{grupos.filter(x => x.id !== "detectadas").map(botaoGrupo)}</ul>
        {fila && <><hr className="k-lista-solta__separador" /><ul className="k-lista k-lista--menu">{botaoGrupo(fila)}</ul>
          <p className="k-apoio k-apoio--pequeno">Deixa de aparecer quando a fila antiga for arquivada.</p></>}
      </aside>
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="ad-tconf">
        <div className="k-cartao__cabeca">
          <div className="k-cartao__titulos"><h2 className="k-titulo-cartao" id="ad-tconf">Conferência com o RM</h2><p className="k-apoio">{sinc}</p></div>
          <div className="k-cartao__acoes k-cartao__acoes--esticar">
            <div className="k-campo k-campo--lista ad-filtro--obra">
              <label className="k-campo__rotulo k-so-leitor" htmlFor={idSelObra}>Obra</label>
              <div className="k-campo__controle"><select className="k-campo__entrada" id={idSelObra} value={obra ?? ""}
                onChange={ev => trocarBusca({ obra: ev.target.value || null })}>
                <option value="">Todas as obras</option>
                {obras.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
              </select><IconeKit nome="baixo" className="k-campo__icone" /></div>
            </div>
          </div>
          <div className="k-cartao__linha k-filtros__estreito ad-estreito">
            <div className="k-campo k-campo--lista">
              <label className="k-campo__rotulo k-so-leitor" htmlFor={idSelGrupo}>Grupo</label>
              <div className="k-campo__controle"><select className="k-campo__entrada" id={idSelGrupo} value={g} onChange={ev => escolher(ev.target.value as GrupoConf)}>
                {grupos.map(x => <option key={x.id} value={x.id}>{`${x.nome} (${n(x.id)})`}</option>)}
              </select><IconeKit nome="baixo" className="k-campo__icone" /></div>
            </div>
          </div>
          {!zerada && <div className="k-cartao__linha k-filtros__resumo"><span><strong className="k-texto--forte">{info.nome}</strong> · {info.desc}</span></div>}
          {erroAcao && <div className="k-cartao__linha"><Aviso tom="ruim" linha papel="alert">{erroAcao}</Aviso></div>}
        </div>
        {corpo}
        {rodape}
      </section>
      {arquivar && (
        <Janela titulo="Arquivar a fila antiga?" largura="media" aoFechar={() => setArquivar(false)}
          pe={<><button type="button" className="k-botao k-botao--contorno" onClick={() => setArquivar(false)}>Cancelar</button>
            <button type="button" className="k-botao k-botao--cheio" aria-busy={arquivando || undefined}
              onClick={() => { if (!arquivando) void confirmarArquivar(); }}>{arquivando ? "Arquivando…" : "Arquivar a fila"}</button></>}>
          <p className="k-texto">{`As ${c.fila_antiga.detectadas.length} medições detectadas${c.fila_antiga.notas ? ` e as ${c.fila_antiga.notas} notas sugeridas` : ""} pela fila antiga vão para o arquivo. Nenhuma medição nem nota é alterada.`}</p>
          <Aviso tom="info" linha>O grupo Detectadas a conferir deixa de aparecer, e o arquivamento fica registrado na Auditoria.</Aviso>
        </Janela>
      )}
    </div>
  );
}

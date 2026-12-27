import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, mensagemDeErro } from "./api";
import {
  acoesPorArea, agruparSequencias, diaHora, mudancaDoUsuario, objetoDaCorrecaoDeNota, objetoDoAcesso, rotaDoObjeto, rotuloAcao, rotuloDoEvento, rotuloObjeto,
  type Evento, type PaginaAuditoria,
} from "./administracao";
import { CarregarMais, FalhaDaAba, FalhaDaReleitura, Fraco, LinhasEsqueleto, RodapeTabela, useLeitura } from "./adminPecas";
import { guardandoOFoco } from "./foco";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { Aviso, Falha, Selo } from "./pecasKit";
import { trocarBusca, type Busca, type Ir } from "./rota";

// Administracao > Auditoria (prototipo aprovado de 03/12/2026): do mais novo ao mais antigo, com os filtros no servidor
// (acao agrupada por area, pessoa, De e Ate, no endereco: ?acao=, ?pessoa=, ?de=, ?ate=), o selo da cadeia e as
// sequencias repetidas (a carga de cadastro no mesmo minuto) numa linha que abre.

const LIMITE = 200;
const DIA = /^\d{4}-\d{2}-\d{2}$/;

function Objeto({ ev, ir }: { ev: Evento; ir: Ir }) {
  const nota = objetoDaCorrecaoDeNota(ev);
  if (nota) return <>{nota}</>;
  const acesso = objetoDoAcesso(ev);
  if (acesso) return <>{acesso}</>;
  const texto = rotuloObjeto(ev);
  const para = rotaDoObjeto(ev);
  const mudou = mudancaDoUsuario(ev)?.detalhe;
  return <>{para ? <Link className="k-link" para={para} ir={ir}>{texto}</Link> : texto}{mudou && ` ${mudou}`}</>;
}

export default function AdminAuditoria({ busca, ir, contatoTecnico }: { busca: Busca; ir: Ir; contatoTecnico: string }) {
  const id = useId();
  const filtros = {
    acao: busca.acao || "", pessoa: /^(sistema|\d+)$/.test(busca.pessoa ?? "") ? busca.pessoa : "",
    de: DIA.test(busca.de ?? "") ? busca.de : "", ate: DIA.test(busca.ate ?? "") ? busca.ate : "",
  };
  const q = new URLSearchParams({ limite: String(LIMITE) });
  for (const [k, v] of Object.entries(filtros)) if (v) q.set(k, v);
  const url = `/api/admin/auditoria?${q.toString()}`;
  const { dados, erro, lendo, recarregar } = useLeitura<PaginaAuditoria>(url);
  // as paginas carregadas a mais, o pedido delas e a falha dele continuam a primeira pagina de que sairam (`de`): lida de novo
  // (outro filtro, ou a volta ao mesmo), ela pode terminar em outro evento, e o que era da anterior nao serve mais
  const [maisDe, setMais] = useState<{ de: PaginaAuditoria; eventos: Evento[]; haMais: boolean } | null>(null);
  const [carregandoDe, setCarregandoDe] = useState<PaginaAuditoria | null>(null);
  const [falhaMais, setFalhaMais] = useState<{ de: PaginaAuditoria; texto: string } | null>(null);
  const primeira = useRef(dados);
  useEffect(() => { primeira.current = dados; });
  // as sequencias abertas valem para os filtros em que foram abertas (`url`)
  const [abertasDe, setAbertas] = useState<{ url: string; chaves: Set<string> }>({ url, chaves: new Set() });
  const mais = maisDe?.de === dados ? maisDe : null;
  const abertas = abertasDe.url === url ? abertasDe.chaves : new Set<string>();

  const filtrou = Object.values(filtros).some(Boolean);
  // com filtro, a falha fica dentro do cartao, sob os filtros, para a pessoa poder trocar ou limpar
  if (erro && !dados && !filtrou) return <FalhaDaAba nome="a auditoria" erro={erro} aoTentar={() => void recarregar()} tentando={lendo} />;
  const eventos = dados ? [...dados.eventos, ...(mais?.eventos ?? [])] : [];
  const haMais = mais ? mais.haMais : !!dados?.ha_mais;
  const linhas = agruparSequencias(eventos);
  const violada = dados?.cadeia_integra === false;

  async function carregarMais() {
    const ultimo = eventos.at(-1);
    if (!dados || !ultimo) return;
    const de = dados;
    setCarregandoDe(de); setFalhaMais(null);
    try {
      const r = await api<PaginaAuditoria>(`${url}&antes_de=${ultimo.id}`);
      if (primeira.current === de) setMais({ de, eventos: [...(mais?.eventos ?? []), ...r.eventos], haMais: r.ha_mais });
    } catch (e) {
      if (primeira.current === de) setFalhaMais({ de, texto: mensagemDeErro(e) });
    } finally { setCarregandoDe(c => c === de ? null : c); }
  }
  const mudar = (k: string, v: string) => trocarBusca({ [k]: v || null });
  const limpar = () => trocarBusca({ acao: null, pessoa: null, de: null, ate: null });
  const quem = (e: Evento) => e.usuario_id === null ? "Sistema" : e.usuario_nome ?? `Usuário ${e.usuario_id}`;
  const alternar = (k: string) => setAbertas(a => {
    const n = new Set(a.url === url ? a.chaves : []);
    if (n.has(k)) n.delete(k); else n.add(k);
    return { url, chaves: n };
  });

  let corpo;
  if (erro && !dados) {
    corpo = <div className="k-cartao__corpo"><Falha variante="compacta" titulo="Não foi possível ler a auditoria com esses filtros."
      aoTentar={() => void recarregar()} tentando={lendo}>{`O servidor respondeu: “${erro}”.`}</Falha></div>;
  } else if (!dados) corpo = <LinhasEsqueleto linhas={5} colunas={4} />;
  else if (!eventos.length) {
    corpo = filtrou
      ? <div className="k-vazio"><h3 className="k-titulo-bloco">Nenhum evento com esses filtros.</h3>
          <div className="k-vazio__acoes"><button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(limpar)}>Limpar filtros</button></div></div>
      : <div className="k-vazio"><h3 className="k-titulo-bloco">Nenhum evento registrado.</h3>
          <p className="k-vazio__texto">A cadeia da auditoria começa no primeiro evento registrado.</p></div>;
  } else {
    corpo = (
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos">
          <thead className="k-tabela__cabeca"><tr>
            <th scope="col" className="k-tabela__curta">Data e hora</th><th scope="col">Quem</th><th scope="col">Ação</th><th scope="col">Objeto</th>
          </tr></thead>
          <tbody>{linhas.map(l => {
            if (l.tipo === "evento") {
              const ev = l.ev;
              return (
                <tr key={ev.id} className="k-tabela__linha">
                  <td className="k-tabela__curta" data-rotulo="Data e hora">{diaHora(ev.criado_em)}</td>
                  <td data-rotulo="Quem">{quem(ev)}</td>
                  <td data-rotulo="Ação">{rotuloDoEvento(ev)}</td>
                  <td className="ad-quebra" data-rotulo="Objeto"><Objeto ev={ev} ir={ir} /></td>
                </tr>
              );
            }
            const aberta = abertas.has(l.chave);
            const primeiro = l.eventos[0];
            return (
              <Fragment key={`s-${l.chave}`}>
                <tr className="k-tabela__linha k-tabela__linha--clicavel" aria-expanded={aberta} onClick={() => alternar(l.chave)}>
                  <td className="k-tabela__curta" data-rotulo="Data e hora">{diaHora(primeiro.criado_em)}</td>
                  <td data-rotulo="Quem">{quem(primeiro)}</td>
                  <td data-rotulo="Ação"><IconeKit nome={aberta ? "baixo" : "direita"} className="k-icone--16 k-tabela__seta" /> <strong className="k-texto--forte">{l.titulo}</strong> · {l.eventos.length} eventos</td>
                  <td data-rotulo="Objeto">{l.resumo && <Fraco>({l.resumo})</Fraco>}{" "}
                    <button type="button" className="k-link ad-link-botao" aria-expanded={aberta} onClick={ev => { ev.stopPropagation(); alternar(l.chave); }}>{aberta ? "Fechar" : "Abrir"}</button></td>
                </tr>
                {aberta && l.eventos.map(ev => (
                  <tr key={ev.id} className="k-tabela__linha k-tabela__linha--sub">
                    <td className="k-tabela__curta" data-rotulo="Data e hora">{diaHora(ev.criado_em)}</td>
                    <td data-rotulo="Quem">{quem(ev)}</td>
                    <td data-rotulo="Ação">{rotuloDoEvento(ev)}</td>
                    <td className="ad-quebra" data-rotulo="Objeto"><Objeto ev={ev} ir={ir} /></td>
                  </tr>
                ))}
              </Fragment>
            );
          })}</tbody>
        </table>
      </div>
    );
  }

  const campoSel = (k: "acao" | "pessoa", rotulo: string, opcoes: ReactNode) => (
    <div className="k-campo k-campo--lista">
      <label className="k-campo__rotulo" htmlFor={`${id}-${k}`}>{rotulo}</label>
      <div className="k-campo__controle"><select className="k-campo__entrada" id={`${id}-${k}`} value={filtros[k]} onChange={ev => mudar(k, ev.target.value)}>{opcoes}</select><IconeKit nome="baixo" className="k-campo__icone" /></div>
    </div>
  );
  const campoData = (k: "de" | "ate", rotulo: string) => (
    <div className="k-campo k-campo--data">
      <label className="k-campo__rotulo" htmlFor={`${id}-${k}`}>{rotulo}</label>
      <div className="k-campo__controle"><input type="date" className="k-campo__entrada" id={`${id}-${k}`} value={filtros[k]} onChange={ev => mudar(k, ev.target.value)} /></div>
    </div>
  );
  const acoes = dados ? acoesPorArea(dados.acoes) : [];
  return (
    <div className="k-pilha k-pilha--6">
      {violada && <Aviso tom="ruim"><strong>A cadeia da auditoria está quebrada:</strong> {`um registro foi alterado ou apagado fora do sistema. Avise ${contatoTecnico}.`}</Aviso>}
      <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="ad-taud">
        <div className="k-cartao__cabeca">
          <div className="k-cartao__titulos"><div className="k-cartao__titulo-linha"><h2 className="k-titulo-cartao" id="ad-taud">Auditoria</h2>
            {dados && dados.cadeia_integra !== null && (violada ? <Selo tom="ruim">Cadeia violada</Selo> : <Selo tom="bom">Cadeia íntegra</Selo>)}</div></div>
          <div className="k-cartao__acoes"><span className="k-texto k-texto-fraco">Do mais novo ao mais antigo</span></div>
          <div className="k-cartao__linha k-pilha k-pilha--linha ad-filtros">
            {campoSel("acao", "Ação", <><option value="">Todas as ações</option>{acoes.map(g => (
              <optgroup key={g.area} label={g.area}>{g.acoes.map(a => <option key={a.acao} value={a.acao}>{a.rotulo}</option>)}</optgroup>
            ))}{filtros.acao && !dados?.acoes.includes(filtros.acao) && <option value={filtros.acao}>{rotuloAcao(filtros.acao)}</option>}</>)}
            {campoSel("pessoa", "Pessoa", <><option value="">Todas as pessoas</option>
              {(dados?.pessoas ?? []).map(p => <option key={p.id} value={String(p.id)}>{p.nome}</option>)}
              {dados?.tem_sistema && <option value="sistema">Sistema</option>}</>)}
            {campoData("de", "De")}{campoData("ate", "Até")}
            {filtrou && <button type="button" className="k-link ad-link-botao" onClick={guardandoOFoco(limpar)}>Limpar filtros</button>}
          </div>
          <div className="k-cartao__linha k-filtros__resumo">
            {dados ? <span className="k-filtros__contagem"><strong>{dados.total.toLocaleString("pt-BR")}</strong> {dados.total === 1 ? "evento" : "eventos"}{filtrou ? " com esses filtros" : ""}</span>
              : <span className="k-esqueleto k-esqueleto--curto" aria-hidden="true" />}
          </div>
          {erro && dados && <div className="k-cartao__linha"><FalhaDaReleitura erro={erro} aoTentar={() => void recarregar()} tentando={lendo} /></div>}
        </div>
        {corpo}
        {dados && eventos.length > 0 && (
          <RodapeTabela esquerda={<>Mostrando <strong>{eventos.length.toLocaleString("pt-BR")}</strong> de <strong>{dados.total.toLocaleString("pt-BR")}</strong> · sequências da mesma pessoa no mesmo minuto ficam numa linha</>}
            botoes={haMais ? <CarregarMais carregando={carregandoDe === dados} aoCarregar={() => void carregarMais()} /> : undefined} falha={falhaMais?.de === dados ? falhaMais.texto : ""} />
        )}
      </section>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { copiarTexto, cnpjBR } from "./documentosDados";
import { AbaGarantias, AbaRegularidade, CabecaDoc, SeloDoc, VazioDoc, type VerGarantias } from "./DocumentosOutras";
import {
  certidoesOrdenadas, chaveLinha, ddmm, EMISSOR, empresasDoFiltro, NOME_CURTO, numeros, papelDe, pendenciasDeGarantias, protocoloProximo, quebraRenovar,
  regularidadesFaltando, seloDoGrupo, situacaoEfetiva, situacaoLinha, textoCobranca, tomarEnderecoAntigo, visivel,
  type Categoria, type EmpresaDoc, type LinhaCertidao, type NumerosCertidoes, type Painel,
} from "./documentosTela";
import { BotaoEmitir, useCopiarAoEmitir } from "./emitirCertidao";
import { IconeKit } from "./iconesKit";
import JanelaAnexo, { type AnexarRef, type Salvo } from "./JanelaAnexo";
import JanelaZip from "./JanelaZip";
import { Link } from "./Link";
import type { Usuario } from "./Login";
import { Abas, CabecaPagina, CartaoNumero, Ficha, MaisAcoes, Numeros, Seletor, VeuSoltar, type ItemMenu } from "./pecasKit";
import { pode } from "./permissoes";
import type { Busca, Ir, PaginaDocumentos } from "./rota";
import "./documentos.css";

/* Documentos (prototipo aprovado de 03/12/2026, docs/adr/0030): uma pagina com tres abas (Certidoes, Regularidade
 * mensal, Garantias). A empresa e' um filtro (?empresa=, o consorcio traz as consorciadas) no lugar da pagina da empresa
 * de antes; os numeros de Certidoes filtram a tabela (?situacao=). Quem grava anexa pelo botao, pela linha ou soltando
 * os PDFs na pagina (a janela do anexo e' a de todo o sistema); a diretoria so' consulta. */

const ABAS: Record<PaginaDocumentos, string> = { certidoes: "Certidões", regularidade: "Regularidade mensal", garantias: "Garantias" };
const GRUPO: Record<string, string> = { lotufo: "Própria", consorcio: "Consórcios", consorciada: "Consorciadas" };
const ID = /^[1-9][0-9]{0,14}$/;

type Leitura = { estado: "lendo" } | { estado: "erro" } | { estado: "ok"; painel: Painel };

export default function Documentos({ pagina, busca, ir, usuario }: { pagina: PaginaDocumentos; busca: Busca; ir: Ir; usuario: Usuario }) {
  const [leitura, setLeitura] = useState<Leitura>({ estado: "lendo" });
  const [recentes, setRecentes] = useState<Set<string>>(() => new Set());
  const [pendentes, setPendentes] = useState(0);
  const [zip, setZip] = useState(false);
  const [anuncio, setAnuncio] = useState("");
  const [antigo] = useState(tomarEnderecoAntigo);
  const anexar = useRef<AnexarRef>(null);
  const painelRef = useRef<Painel | null>(null);
  const grava = pode(usuario, "editar_cadastros");
  const admin = usuario.perfil === "admin";

  const carregar = useCallback(async () => {
    const p = await api<Painel>("/api/documentos");
    painelRef.current = p;
    setLeitura({ estado: "ok", painel: p });
    return p;
  }, []);
  const tentar = useCallback(() => {
    setLeitura({ estado: "lendo" });
    carregar().catch(() => setLeitura({ estado: "erro" }));
  }, [carregar]);
  useEffect(() => { tentar(); }, [tentar]);

  // a marca "Salva agora" vale enquanto a pessoa fica na mesma vista
  const idEmpresa = ID.test(busca.empresa ?? "") ? Number(busca.empresa) : null;
  useEffect(() => { setRecentes(new Set()); }, [pagina, idEmpresa, busca.situacao]);

  const painel = leitura.estado === "ok" ? leitura.painel : null;
  const empresas = painel?.empresas ?? [];
  const empresa = idEmpresa !== null ? empresas.find(e => e.entidade_id === idEmpresa) ?? null : null;
  const inexistente = idEmpresa !== null && !!painel && !empresa;
  const doFiltro = inexistente ? [] : empresasDoFiltro(empresas, empresa);
  const n = numeros(doFiltro);

  const irPara = (p: PaginaDocumentos, b: Busca) => ir(p === "certidoes" ? { tela: "documentos" } : { tela: "documentos", pagina: p }, { busca: b });
  const comEmpresa = (b: Busca = {}): Busca => (idEmpresa !== null ? { empresa: String(idEmpresa), ...b } : b);
  const escolherEmpresa = (id: number | null) => irPara(pagina, id !== null ? { empresa: String(id) } : {});

  // depois de salvar: rele o painel, marca a linha e diz se ela saiu de "A renovar agora"
  const aoGravar = async (s: Salvo): Promise<string | void> => {
    const antes = painelRef.current;
    const depois = await carregar();
    const chave = s.documento === "certidao" ? chaveLinha(s.entidade_id, s.tipo ?? "") : `${s.entidade_id}-${s.competencia}`;
    setRecentes(r => new Set(r).add(chave));
    if (s.documento !== "certidao") return;
    const cat = (p: Painel | null) => {
      const l = p?.empresas.find(e => e.entidade_id === s.entidade_id)?.certidoes.find(x => x.chave === s.tipo);
      return l ? situacaoLinha(l).cat : null;
    };
    if (cat(antes) === "renovar" && cat(depois) !== "renovar") return "Fora de A renovar agora e da cobrança de amanhã.";
  };

  // ------------------------------------------------------------------ cabecalho e abas
  const nomeFiltro = empresa ? empresa.entidade : inexistente ? `Empresa #${idEmpresa}` : null;
  const caminho = nomeFiltro
    ? [{ rotulo: "Documentos", para: { tela: "documentos" as const } },
      { rotulo: ABAS[pagina], para: pagina === "certidoes" ? { tela: "documentos" as const } : { tela: "documentos" as const, pagina } },
      { rotulo: nomeFiltro }]
    : [{ rotulo: "Documentos", para: { tela: "documentos" as const } }, { rotulo: ABAS[pagina] }];
  const botaoAnexar = grava && (
    <button type="button" className="k-botao k-botao--cheio" disabled={leitura.estado !== "ok"} onClick={() => anexar.current?.escolher()}>
      <IconeKit nome="nuvem" /><span>Anexar PDF</span>
      {pendentes > 0 && <span className="k-contador k-contador--ativo">{pendentes} {pendentes > 1 ? "não salvas" : "não salva"}</span>}
    </button>
  );
  const hoje = painel?.hoje ?? "";
  const nReg = painel ? regularidadesFaltando(doFiltro, hoje) : 0;
  const nGar = painel ? pendenciasDeGarantias(painel.contratos ?? [], empresa, empresas, hoje) : 0;
  const ok = !!painel && !inexistente;
  const filtro = nomeFiltro
    ? <Ficha rotulo="Empresa:" valor={empresa ? empresa.entidade : `#${idEmpresa}`} aoRemover={() => escolherEmpresa(null)} />
    : (
      <Seletor rotulo="Empresa" prefixo="Empresa:" valor="todas" busca bloco largo desligado={!painel}
        aoMudar={v => escolherEmpresa(v && v !== "todas" ? Number(v) : null)}
        opcoes={[{ valor: "todas", texto: "Todas" }, ...empresas.map(e => ({
          valor: String(e.entidade_id), texto: e.entidade, grupo: GRUPO[e.papel] ?? "Outras", procura: e.cnpj,
          apoio: e.papel === "consorcio" && (e.consorciadas ?? []).length
            ? `+${e.consorciadas!.length} ${e.consorciadas!.length > 1 ? "consorciadas" : "consorciada"}` : undefined,
        }))]} />
    );

  let corpo: ReactNode;
  if (leitura.estado === "erro") corpo = <ErroDeCarga pagina={pagina} aoTentar={tentar} />;
  else if (inexistente) {
    corpo = (
      <section className="k-cartao">
        <div className="k-nao-encontrado">
          <p className="k-nao-encontrado__texto">Empresa não encontrada ou sem documento exigido.</p>
          <div className="k-nao-encontrado__acoes">
            <button type="button" className="k-botao k-botao--contorno" onClick={() => escolherEmpresa(null)}>Ver todas as empresas</button>
          </div>
        </div>
      </section>
    );
  } else if (!painel) corpo = <Esqueleto pagina={pagina} />;
  else if (pagina === "certidoes") {
    corpo = (
      <AbaCertidoes painel={painel} empresas={doFiltro} empresa={empresa} n={n} situacao={busca.situacao} recentes={recentes}
        grava={grava} admin={admin} ir={ir} anunciar={setAnuncio}
        aoSituacao={s => irPara("certidoes", comEmpresa(s ? { situacao: s } : {}))}
        aoEmpresa={id => escolherEmpresa(id)} aoZip={() => setZip(true)}
        aoAnexar={(chave, eid) => anexar.current?.escolher(chave, eid)} />
    );
  } else if (pagina === "regularidade") {
    corpo = <AbaRegularidade empresas={doFiltro} todas={empresas} empresa={empresa} hoje={hoje} grava={grava} recentes={recentes}
      aoAnexar={eid => anexar.current?.escolher("regularidade", eid)} />;
  } else {
    corpo = <AbaGarantias obras={painel.contratos ?? []} empresa={empresa} empresas={empresas} hoje={hoje} ver={busca.ver} admin={admin} ir={ir}
      aoVer={(v: VerGarantias) => irPara("garantias", comEmpresa({ ver: v }))} />;
  }

  return (
    <>
      <CabecaPagina titulo="Documentos" caminho={caminho} ir={ir} acoes={botaoAnexar || undefined} />
      {antigo && <p className="k-so-leitor">Endereço antigo {antigo} redirecionado.</p>}
      <div className="doc-abas">
        <Abas rotulo="Vistas de Documentos" atual={pagina} idPainel="doc-painel" lado={filtro}
          aoEscolher={p => { if (p !== pagina) irPara(p, idEmpresa !== null ? { empresa: String(idEmpresa) } : {}); }}
          abas={[
            { chave: "certidoes", rotulo: "Certidões", ...(ok && n.renovar ? { contagem: n.renovar, tomContagem: n.grave ? "ruim" : "alerta", rotuloContagem: `${n.renovar} a renovar` } : {}) },
            { chave: "regularidade", rotulo: <>Regularidade<span className="doc-so-largo"> mensal</span></>,
              ...(ok && nReg ? { contagem: nReg, tomContagem: "alerta" as const, rotuloContagem: `${nReg} sem a competência esperada` } : {}) },
            { chave: "garantias", rotulo: "Garantias", ...(ok && nGar ? { contagem: nGar, tomContagem: "alerta" as const, rotuloContagem: `${nGar} com pendência` } : {}) },
          ]} />
        <div className="k-abas__painel" id="doc-painel" role="tabpanel" aria-label={ABAS[pagina]}>{corpo}</div>
      </div>
      <p className="k-so-leitor" role="status" aria-live="polite">{anuncio}</p>
      {grava && painel && (
        <>
          <JanelaAnexo ref={anexar} empresas={empresas} aoGravar={aoGravar} anunciar={setAnuncio} aoMudarPendentes={setPendentes} />
          <VeuSoltar ativo={!zip} titulo="Solte para anexar"
            texto="É possível soltar vários de uma vez; a leitura identifica se é certidão ou folha do DP."
            aoSoltar={a => anexar.current?.receber(a, { voltar: null })} />
        </>
      )}
      {zip && painel && (
        <JanelaZip empresas={empresas} hoje={hoje} filtro={empresa} grava={grava} aoFechar={() => setZip(false)}
          aoAnexarFaltam={() => { setZip(false); anexar.current?.escolher(); }} />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------- carga e falha

const botaoZip = (aoClicar?: () => void) => (
  <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" disabled={!aoClicar} onClick={aoClicar}>
    <IconeKit nome="baixar" />Baixar ZIP
  </button>
);

function ErroDeCarga({ pagina, aoTentar }: { pagina: PaginaDocumentos; aoTentar: () => void }) {
  return (
    <div className="k-pilha k-pilha--6">
      <div className="k-aviso k-aviso--ruim" role="alert">
        <IconeKit nome="erro" className="k-aviso__icone" />
        <h3 className="k-aviso__titulo">Não foi possível carregar os documentos: o servidor não respondeu a tempo.</h3>
        <p className="k-aviso__texto">Nada foi perdido. As certidões, a regularidade e as garantias aparecem quando a carga for concluída.</p>
        <div className="k-aviso__acoes">
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={aoTentar}><IconeKit nome="repetir" />Tentar novamente</button>
        </div>
      </div>
      {pagina === "certidoes" && <section className="k-cartao k-cartao--sem-recuo" aria-label="Certidões"><CabecaDoc titulo="Certidões" acoes={botaoZip()} /></section>}
    </div>
  );
}

function Esqueleto({ pagina }: { pagina: PaginaDocumentos }) {
  const larguras = ["longo", "medio", "longo", "medio", "longo", "medio"];
  const lista = (
    <section className="k-cartao k-cartao--sem-recuo" aria-busy="true" aria-label={ABAS[pagina]}>
      <CabecaDoc titulo={ABAS[pagina]} apoio="Carregando…" acoes={pagina === "certidoes" ? botaoZip() : undefined} />
      <div className="k-cartao__rolagem">
        <table className="k-tabela" aria-busy="true">
          <tbody>
            {larguras.map((l, i) => (
              <tr key={i} className="k-tabela__linha">
                <td><span className={`k-esqueleto k-esqueleto--${l}`} /></td>
                <td><span className="k-esqueleto k-esqueleto--numero" /></td>
                <td><span className="k-esqueleto k-esqueleto--numero" /></td>
                <td><span className="k-esqueleto k-esqueleto--selo" /></td>
                <td className="k-tabela__acao"><span className="k-esqueleto k-esqueleto--botao" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
  if (pagina !== "certidoes") return lista;
  const cel = <div className="k-numero"><span className="k-esqueleto k-esqueleto--rotulo k-esqueleto--medio" /><span className="k-esqueleto k-esqueleto--numero" /></div>;
  return (
    <div className="k-pilha k-pilha--6">
      <section className="k-cartao k-cartao--sem-recuo k-numeros k-numeros--4" data-estado="carregando" aria-busy="true" aria-label="Números das certidões">
        <div className="k-numeros__grade">{cel}{cel}{cel}{cel}</div>
      </section>
      {lista}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------- certidoes

function AbaCertidoes({ painel, empresas, empresa, n, situacao, recentes, grava, admin, ir, anunciar, aoSituacao, aoEmpresa, aoZip, aoAnexar }: {
  painel: Painel; empresas: EmpresaDoc[]; empresa: EmpresaDoc | null; n: NumerosCertidoes; situacao: string | undefined;
  recentes: Set<string>; grava: boolean; admin: boolean; ir: Ir; anunciar: (t: string) => void;
  aoSituacao: (s: Categoria | "todas" | null) => void; aoEmpresa: (id: number) => void; aoZip: () => void;
  aoAnexar: (chave: string, entidadeId: number) => void;
}) {
  const ef = situacaoEfetiva(situacao, !!empresa, n);
  const [copia, setCopia] = useState<{ id: number; ok: boolean } | null>(null);
  const relogio = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ultima = useRef<{ id: number; n: number } | null>(null);
  useEffect(() => () => { if (relogio.current) clearTimeout(relogio.current); }, []);
  const copiar = async (e: EmpresaDoc) => {
    const ok = await copiarTexto(cnpjBR(e.cnpj));
    setCopia({ id: e.entidade_id, ok });
    if (relogio.current) clearTimeout(relogio.current);
    // a regiao viva so' fala quando o texto muda: a segunda copia do mesmo CNPJ alterna a frase
    const n = ultima.current?.id === e.entidade_id ? ultima.current.n + 1 : 1;
    ultima.current = { id: e.entidade_id, n };
    if (ok) {
      anunciar(`CNPJ de ${e.entidade} copiado${n === 1 ? "" : n % 2 === 0 ? " de novo" : " outra vez"}.`);
      relogio.current = setTimeout(() => setCopia(null), 3000);
    } else {
      anunciar(`Não foi possível copiar o CNPJ de ${e.entidade}: selecione o número.`);
      const alvo = document.getElementById(`doc-cnpj-${e.entidade_id}`);
      const sel = window.getSelection?.();
      if (alvo && sel) { const r = document.createRange(); r.selectNodeContents(alvo); sel.removeAllRanges(); sel.addRange(r); }
    }
  };

  const faixa = <FaixaNumeros n={n} ef={ef} empresa={empresa} painel={painel} admin={admin} ir={ir}
    aoSituacao={s => aoSituacao(s === ef ? "todas" : s)} />;
  if (!empresas.some(e => e.certidoes.some(l => l.exigida))) {
    return (
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Certidões">
        <CabecaDoc titulo="Certidões" acoes={botaoZip(aoZip)} />
        <VazioDoc><p className="k-vazio__texto">Nenhuma empresa com certidão exigida. As exigências vêm do cadastro das obras ativas.</p></VazioDoc>
      </section>
    );
  }

  const porEmpresa = empresas.map(e => ({
    e, linhas: certidoesOrdenadas(e).filter(l => visivel(l)
      && (!ef || situacaoLinha(l).cat === ef || recentes.has(chaveLinha(e.entidade_id, l.chave)))),
  }));
  let emTela = porEmpresa.reduce((a, x) => a + x.linhas.length, 0);
  const grupos = porEmpresa.map(({ e, linhas }) => {
    if (!linhas.length) return null;
    const selo = seloDoGrupo(e);
    const c = copia?.id === e.entidade_id ? copia : null;
    return (
      <tbody key={e.entidade_id}>
        <tr className="k-tabela__grupo">
          <th colSpan={5} scope="rowgroup">
            <div className="doc-grupo">
              <span className="k-tabela__grupo-nome">{e.entidade}</span>
              <span className="k-tabela__grupo-nota">{papelDe(e, painel.empresas)}</span>
              <span className="doc-grupo__cnpj">CNPJ <span className="k-num" id={`doc-cnpj-${e.entidade_id}`}>{cnpjBR(e.cnpj)}</span>
                <button type="button" className={`k-botao k-botao--${c?.ok ? "texto" : "contorno"} k-botao--pequeno`}
                  aria-label={c?.ok ? "CNPJ copiado" : `Copiar o CNPJ de ${e.entidade}`} onClick={() => { void copiar(e); }}>
                  <IconeKit nome={c?.ok ? "visto" : "copiar"} className="k-icone--16" />{c?.ok ? "Copiado" : "Copiar"}
                </button>
                {c && !c.ok && (
                  <span className="k-falha k-falha--compacta" role="status">
                    <IconeKit nome="erro" className="k-falha__icone" /><span className="k-falha__texto">Não foi possível copiar: selecione o número</span>
                  </span>
                )}
              </span>
              <span className="doc-grupo__fim"><SeloDoc tom={selo.tom} icone={selo.icone}>{selo.texto}</SeloDoc></span>
            </div>
          </th>
        </tr>
        {linhas.map(l => <LinhaCert key={l.chave} e={e} l={l} hoje={painel.hoje} nova={recentes.has(chaveLinha(e.entidade_id, l.chave))}
          grava={grava} aoAnexar={() => aoAnexar(l.chave, e.entidade_id)} />)}
      </tbody>
    );
  });

  // as linhas que estao na tela so' porque acabaram de ser salvas (ja' sairam do numero escolhido)
  let salvasFora = 0;
  if (ef) {
    for (const e of empresas) for (const l of e.certidoes) {
      if (visivel(l) && recentes.has(chaveLinha(e.entidade_id, l.chave)) && situacaoLinha(l).cat !== ef) salvasFora += 1;
    }
  }
  const pp = (ef === "renovar" || !ef) && !empresa ? protocoloProximo(empresas, painel.hoje) : null;
  let destaque: ReactNode = null;
  if (pp) {
    const nCert = pp.lista.reduce((a, x) => a + x.tipos.length, 0);
    destaque = (
      <div className={`k-aviso k-aviso--${pp.quando === "hoje" ? "ruim" : "alerta"} k-aviso--linha`} role="note">
        <IconeKit nome={pp.quando === "hoje" ? "erro" : "relogio"} className="k-aviso__icone" />
        <p className="k-aviso__texto">
          <b>Protocolo previsto {pp.quando}:</b> {nCert} {nCert > 1 ? "certidões" : "certidão"} a renovar de{" "}
          {pp.lista.map((x, i) => (
            <span key={x.e.entidade_id}>
              {i > 0 && (i === pp.lista.length - 1 ? " e " : ", ")}
              <button type="button" className="k-link" title={`Filtrar por ${x.e.entidade}`} onClick={() => aoEmpresa(x.e.entidade_id)}>{x.e.entidade}</button>
              {" "}<span>({x.tipos.join(", ")})</span>
            </span>
          ))}.
        </p>
      </div>
    );
  }
  const rotEmp = empresa ? ` para ${empresa.entidade}` : "";
  const mostrarTodas = <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => aoSituacao("todas")}>Mostrar todas</button>;
  let corpo: ReactNode;
  if (!emTela) {
    corpo = (
      <VazioDoc acoes={mostrarTodas}>
        <p className="k-vazio__texto">{ef === "renovar" ? `Nada a renovar${rotEmp}.` : ef === "30dias" ? `Nenhuma certidão vence em 30 dias${rotEmp}.` : `Nenhuma certidão em dia${rotEmp}.`}</p>
      </VazioDoc>
    );
  } else if (ef === "renovar" && n.renovar === 0 && recentes.size) {
    emTela = 0;
    corpo = (
      <VazioDoc acoes={mostrarTodas} papel="status">
        <IconeKit nome="feito" className="k-icone--24 doc-icone-bom" />
        <p className="k-vazio__texto"><b>Tudo renovado.</b> Nada a renovar antes do próximo protocolo.</p>
      </VazioDoc>
    );
  } else {
    corpo = (
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos doc-tabela-cert">
          <thead className="k-tabela__cabeca">
            <tr>
              <th scope="col">Certidão</th><th scope="col">Emissão</th><th scope="col">Válida até</th><th scope="col">Situação</th>
              <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ações</span></th>
            </tr>
          </thead>
          {grupos}
        </table>
      </div>
    );
  }
  const contagem = ef
    ? `${Math.max(0, emTela - salvasFora)} de ${n.exigidas}${salvasFora ? ` + ${salvasFora} ${salvasFora > 1 ? "salvas" : "salva"} agora` : ""}`
    : `${n.exigidas} exigidas${n.linhas > n.exigidas ? ` + ${n.linhas - n.exigidas} sem exigência` : ""}`;
  return (
    <div className="k-pilha k-pilha--6">
      {faixa}
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Certidões">
        <CabecaDoc titulo="Certidões" apoio={contagem} linha={emTela ? destaque : null}
          acoes={<>{ef && <button type="button" className="k-link" onClick={() => aoSituacao("todas")}>Mostrar todas</button>}{botaoZip(aoZip)}</>} />
        {corpo}
      </section>
    </div>
  );
}

function FaixaNumeros({ n, ef, empresa, painel, admin, ir, aoSituacao }: {
  n: NumerosCertidoes; ef: Categoria | null; empresa: EmpresaDoc | null; painel: Painel; admin: boolean; ir: Ir;
  aoSituacao: (s: Categoria) => void;
}) {
  const rotulo = (texto: string, id: Categoria) => <><span>{texto}</span>{ef === id && <span className="k-numero__referencia doc-filtrando">filtrando</span>}</>;
  const apoio = (texto: string, sempre = false) => <span className={sempre ? undefined : "doc-so-largo"}>{texto}</span>;
  const cob = empresa ? null : textoCobranca(painel.cobranca, painel.hoje, n.renovar);
  return (
    <Numeros rotulo={`Números das certidões${empresa ? ` de ${empresa.entidade}` : ""}`}>
      <CartaoNumero solto={false} rotulo={rotulo("A renovar agora", "renovar")} valor={n.renovar} ligado={ef === "renovar"}
        tom={n.renovar === 0 ? "bom" : n.grave ? "ruim" : "alerta"} aoClicar={() => aoSituacao("renovar")}
        apoio={apoio(n.renovar ? quebraRenovar(n) : "nada a renovar antes do próximo protocolo", n.renovar > 0)} />
      <CartaoNumero solto={false} rotulo={rotulo("Vencem em 30 dias", "30dias")} valor={n["30dias"]} ligado={ef === "30dias"} tom="alerta"
        aoClicar={() => aoSituacao("30dias")} apoio={apoio("exceto as a renovar agora")} />
      <CartaoNumero solto={false} rotulo={rotulo("Em dia", "emdia")} valor={n.emdia} ligado={ef === "emdia"} tom="bom"
        aoClicar={() => aoSituacao("emdia")} apoio={apoio("válidas por mais de 30 dias")} />
      {cob && (
        <div className={`k-numero k-numero--pequeno${cob.falha ? " doc-cobranca--falha" : ""}`} role={cob.falha ? "status" : undefined}>
          <span className="k-numero__rotulo">Cobrança automática</span>
          <span className={`k-numero__valor${cob.falha ? " k-numero__valor--ruim" : ""}`}>
            {admin
              ? <Link className="k-link k-link--icone" para={{ tela: "admin", aba: cob.falha ? "monitoramento" : "envios" }} ir={ir}
                title={cob.falha ? "Abrir Administração › Monitoramento" : "Abrir Administração › Envios"}>{cob.valor}<IconeKit nome="direita" className="k-icone--16" /></Link>
              : cob.valor}
          </span>
          {cob.falha
            ? <span className="k-numero__apoio k-numero__apoio--ruim"><IconeKit nome="alerta" /><span>{cob.apoio}</span></span>
            : <span className="k-numero__apoio" title={cob.titulo}>{cob.apoio}{cob.leitor && <span className="k-so-leitor">{cob.leitor}</span>}</span>}
        </div>
      )}
    </Numeros>
  );
}

function LinhaCert({ e, l, hoje, nova, grava, aoAnexar }: {
  e: EmpresaDoc; l: LinhaCertidao; hoje: string; nova: boolean; grava: boolean; aoAnexar: () => void;
}) {
  const copiarAoEmitir = useCopiarAoEmitir();
  const s = situacaoLinha(l);
  const nome = NOME_CURTO[l.chave] ?? l.tipo;
  const emissor = EMISSOR[l.chave];
  const nomeCompleto = emissor ? `${nome} (${emissor})` : nome;
  const aRenovar = s.cat === "renovar", em30 = s.cat === "30dias";
  const link = l.link_emissao;
  const semOnline = !link && (aRenovar || em30) && grava;
  const pdf = l.certidao ? `/api/certidoes/${l.certidao.id}/arquivo` : null;
  const podeEmitir = grava && !!link && s.cat !== null;
  const itens: ItemMenu[] = [];
  if (podeEmitir) itens.push({ rotulo: "Emitir no site do emissor", icone: "externo", aoEscolher: () => { window.open(link!, "_blank", "noopener"); void copiarAoEmitir(e.entidade, e.cnpj); } });
  if (pdf) itens.push({ rotulo: "Ver PDF", icone: "arquivo", aoEscolher: () => { window.open(pdf, "_blank", "noopener"); } });
  const temAcao = podeEmitir || semOnline || (grava && (aRenovar || em30)) || !!pdf;
  return (
    <tr className={`k-tabela__linha${s.cat === null && s.texto === "Não exigida" ? " k-tabela__linha--concluida" : ""}${nova ? " doc-linha--gravada" : ""}`}>
      <th scope="row" className="k-tabela__principal">
        <span className="k-tabela__titulo">{nome}{emissor && <> <span className="doc-emissor">({emissor})</span></>}</span>
        {l.certidao?.leitura === "manual" && <span className="k-tabela__sub" title="A leitura do PDF foi corrigida ou não leu todos os dados">dados informados manualmente</span>}
      </th>
      <td data-rotulo="Emissão" className="k-num">{l.certidao ? ddmmaaaa(l.certidao.emissao) : <span className="k-vazio-valor">—</span>}</td>
      <td data-rotulo="Válida até"><span className="k-num">{l.certidao ? ddmmaaaa(l.certidao.validade) : <span className="k-vazio-valor">—</span>}</span></td>
      <td data-rotulo="Situação">
        {nova && <SeloDoc tom="bom" className="doc-selo-antes">Salva agora</SeloDoc>}
        <SeloDoc tom={s.tom} icone={s.icone}>{s.texto}</SeloDoc>
        {aRenovar && l.proximo_protocolo && <span className="k-tabela__sub">protocolo previsto {l.proximo_protocolo === hoje ? "hoje" : ddmm(l.proximo_protocolo)}</span>}
        {nova && !aRenovar && <span className="k-tabela__sub doc-texto-bom">fora da cobrança de amanhã</span>}
        {l.certidao?.natureza === "positiva_efeito_negativa" && <span className="k-tabela__sub">positiva com efeito de negativa</span>}
        {semOnline && <span className="k-tabela__sub k-texto--forte"><span className="doc-so-estreito">sem emissão online: </span>solicitar ao emissor</span>}
      </td>
      <td className="k-tabela__acao">
        {temAcao && (
          <span className="k-tabela__acoes doc-acoes">
            {semOnline && <SeloDoc tom="neutro" icone="ban" className="doc-so-largo doc-acao-1">Sem emissão online</SeloDoc>}
            {podeEmitir && <BotaoEmitir link={link!} empresa={e.entidade} cnpj={e.cnpj} certidao={nomeCompleto} cheio={aRenovar} className="doc-so-largo doc-acao-1" />}
            {grava && (aRenovar || em30) && (
              <button type="button" className="k-botao k-botao--contorno k-botao--pequeno doc-acao-2" aria-label={`Anexar ${nomeCompleto} de ${e.entidade}`} onClick={aoAnexar}>
                <IconeKit nome="clipe" className="k-icone--16" />Anexar
              </button>
            )}
            {pdf && (
              <a className="k-botao k-botao--texto k-botao--pequeno doc-so-largo doc-acao-3" href={pdf} target="_blank" rel="noopener noreferrer"
                aria-label={`Ver o PDF de ${nomeCompleto} de ${e.entidade}`}><IconeKit nome="arquivo" className="k-icone--16" />Ver PDF</a>
            )}
            {itens.length > 0 && <span className="doc-so-estreito doc-acao-4"><MaisAcoes soIcone rotulo={`Mais ações de ${nomeCompleto}`} itens={itens} /></span>}
          </span>
        )}
      </td>
    </tr>
  );
}

const ddmmaaaa = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

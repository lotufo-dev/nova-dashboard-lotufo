import type { ReactNode } from "react";
import { diaHora, pendenciasAgrupadas, porObra, type CapaDiferente, type PendenciasCadastro } from "./administracao";
import { FalhaDaAba, LinhasEsqueleto, LinkSeta, MedicaoLink, ObraCelula, RodapeTabela, Traco } from "./adminPecas";
import { brl } from "./formato";
import { Link } from "./Link";
import { Aviso, CabecaCartao, Contador } from "./pecasKit";
import type { Ir } from "./rota";
import { fmtCompetencia, fmtDataPura } from "./tempo";

// Administracao > Cadastro (prototipo aprovado de 03/12/2026): a ultima aplicacao do cadastro, os documentos que faltam
// (por obra), a capa do boletim diferente do cadastro e os avisos sem data. As certidoes das consorciadas ficam em
// Documentos.

const ABA_DA_PENDENCIA: Record<string, { aba: "reajuste" | "prazos" | "ficha"; rotulo: string }> = {
  reajuste: { aba: "reajuste", rotulo: "Reajuste" }, prazos: { aba: "prazos", rotulo: "Prazos" },
};

const Titulo = ({ texto, n }: { texto: string; n: number }) => <CabecaCartao titulo={texto} contagem={n} />;

function LinhaObra({ nome, n, colunas, direita }: { nome: string; n: number; colunas: number; direita?: ReactNode }) {
  return (
    <tr className="k-tabela__grupo"><th scope="rowgroup" colSpan={colunas}>
      <span className="k-pilha k-pilha--linha ad-grupo-obra"><span><strong className="k-texto--forte">{nome}</strong> <Contador>{n}</Contador></span>{direita}</span>
    </th></tr>
  );
}

function valorDaCapa(c: CapaDiferente, v: string | number | null): ReactNode {
  if (v === null || v === "") return <Traco />;
  if (c.formato === "dinheiro" && typeof v === "number") return brl(v);
  if (c.formato === "data" && typeof v === "string") return fmtDataPura(v);
  return String(v);
}

const desdeTexto = (d: string | null) => (!d ? "—" : d.length === 7 ? fmtCompetencia(d) : fmtDataPura(d));

export default function AdminCadastro({ p, erro, lendo, recarregar, ir }: {
  p: PendenciasCadastro | null; erro: string; lendo: boolean; recarregar: () => Promise<void>; ir: Ir;
}) {
  if (erro && !p) return <FalhaDaAba nome="as pendências do cadastro" erro={erro} aoTentar={() => void recarregar()} tentando={lendo} />;
  const ua = p?.ultima_aplicacao;
  const info = (
    <Aviso tom="info" linha>{ua
      ? <>Cadastro aplicado pela última vez em <strong>{diaHora(ua.aplicado_em)}</strong>{ua.usuario ? `, por ${ua.usuario}` : ""}.{" "}
        <Link para={{ tela: "admin", aba: "auditoria" }} busca={{ acao: "cadastro.aplicar" }} ir={ir}>Ver na auditoria</Link></>
      : "O cadastro ainda não foi aplicado neste servidor."}</Aviso>
  );
  if (!p) {
    return <div className="k-pilha k-pilha--6">{[1, 2, 3].map(i => (
      <section key={i} className="k-cartao k-cartao--sem-recuo" aria-busy="true"><div className="k-cartao__cabeca"><span className="k-esqueleto k-esqueleto--titulo" aria-hidden="true" /></div>
        <LinhasEsqueleto linhas={3} colunas={3} /></section>))}</div>;
  }
  const documentos = porObra(pendenciasAgrupadas(p.documentos));
  const nDoc = documentos.reduce((s, g) => s + g.itens.length, 0);
  const avisos = porObra(p.sem_data);
  const vazio = (t: string) => <div className="k-cartao__corpo"><p className="k-texto">{t}</p></div>;
  return (
    <div className="k-pilha k-pilha--6">
      {info}
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Documentos que faltam no cadastro">
        <Titulo texto="Documentos que faltam no cadastro" n={nDoc} />
        {nDoc === 0 ? vazio("Nenhum documento faltando no cadastro.") : (
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos">
              <thead className="k-tabela__cabeca"><tr><th scope="col">Pendências</th><th scope="col">Desde</th></tr></thead>
              <tbody>{documentos.map(g => {
                const aba = ABA_DA_PENDENCIA[g.itens[0]?.aba ?? ""];
                return [
                  <LinhaObra key={`o-${g.contrato_id}`} nome={g.nome} n={g.itens.length} colunas={2}
                    direita={g.contrato_id ? <LinkSeta para={{ tela: "obra", id: g.contrato_id, aba: aba?.aba ?? "ficha" }} ir={ir}>{`Conferir em ${aba?.rotulo ?? "Ficha"}`}</LinkSeta> : undefined} />,
                  ...g.itens.map((x, i) => (
                    <tr key={`d-${g.contrato_id}-${i}`} className="k-tabela__linha">
                      <td data-rotulo="Pendências">{x.falta}</td>
                      <td className="k-tabela__curta" data-rotulo="Desde">{desdeTexto(x.desde)}</td>
                    </tr>
                  )),
                ];
              })}</tbody>
            </table>
          </div>
        )}
      </section>
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Capa do boletim diferente do cadastro">
        <Titulo texto="Capa do boletim diferente do cadastro" n={p.capa.length} />
        {p.capa.length === 0 ? vazio("Nenhuma capa diferente do cadastro.") : <>
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos ad-tconf">
              <thead className="k-tabela__cabeca"><tr>
                <th scope="col">Obra</th><th scope="col" className="k-tabela__curta">Medição</th><th scope="col">Campo</th>
                <th scope="col" className="k-tabela__num">Na capa</th><th scope="col" className="k-tabela__num">No cadastro</th><th scope="col" className="k-tabela__num">Diferença</th>
              </tr></thead>
              <tbody>{p.capa.map((c, i) => (
                <tr key={`${c.medicao_id}-${c.campo}-${i}`} className="k-tabela__linha">
                  <td data-rotulo="Obra"><ObraCelula o={c} ir={ir} /></td>
                  <td className="k-tabela__curta" data-rotulo="Medição"><MedicaoLink contrato={c.contrato_id} medicao={c.medicao_id} secao="passo-2" ir={ir}>{c.titulo}</MedicaoLink></td>
                  <td data-rotulo="Campo">{c.campo}</td>
                  <td className="k-tabela__num" data-rotulo="Na capa">{valorDaCapa(c, c.na_capa)}</td>
                  <td className="k-tabela__num" data-rotulo="No cadastro">{valorDaCapa(c, c.no_cadastro)}</td>
                  <td className="k-tabela__num" data-rotulo="Diferença">{c.diferenca_centavos ? brl(c.diferenca_centavos) : <Traco />}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <RodapeTabela esquerda="Para corrigir: ajuste o arquivo de cadastro da obra (ou confira a capa na medição) e aplique o cadastro novamente. A linha deixa de aparecer na próxima aplicação." />
        </>}
      </section>
      <section className="k-cartao k-cartao--sem-recuo" aria-label="Avisos sem data">
        <Titulo texto="Avisos sem data" n={p.sem_data.length} />
        {p.sem_data.length === 0 ? vazio("Nenhum aviso sem data.") : (
          <div className="k-cartao__rolagem">
            <table className="k-tabela k-tabela--blocos">
              <thead className="k-tabela__cabeca"><tr><th scope="col">Aviso</th></tr></thead>
              <tbody>{avisos.map(g => [
                <LinhaObra key={`o-${g.contrato_id ?? "sem"}`} nome={g.nome} n={g.itens.length} colunas={1}
                  direita={g.contrato_id ? <LinkSeta para={{ tela: "obra", id: g.contrato_id, aba: "ficha" }} ir={ir}>Conferir na obra</LinkSeta> : undefined} />,
                ...g.itens.map((x, i) => <tr key={`a-${g.contrato_id ?? "sem"}-${i}`} className="k-tabela__linha"><td data-rotulo="Aviso">{x.aviso}</td></tr>),
              ])}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

import type { ReactNode } from "react";
import { Baixar } from "./arquivosKit";
import {
  celulasRegularidade, competenciasRegularidade, dataBR, ddmm, empresasDaRegularidade, grupoDaObra, gruposDeGarantias, obrasDoFiltro, papelDe,
  rotuloMes, situacaoGarantia, type EmpresaDoc, type IconeDoc, type ObraDoc, type TomDoc,
} from "./documentosTela";
import { IconeKit } from "./iconesKit";
import { Link } from "./Link";
import { Segmentos } from "./pecasKit";
import type { Ir } from "./rota";

/* As abas Regularidade mensal e Garantias da tela Documentos (prototipo aprovado de 03/12/2026) e as pecas pequenas
 * que a aba Certidoes tambem usa: o selo com o glifo do prototipo e a cabeca do cartao com a contagem ao lado do titulo. */

const cx = (...p: (string | false | null | undefined)[]) => p.filter(Boolean).join(" ");

/** O selo pequeno do prototipo: o verde sem fundo (visto), os outros com o glifo da situacao (relogio, erro, ban). */
export function SeloDoc({ tom, icone, className, children }: { tom: TomDoc; icone?: IconeDoc | null; className?: string; children: ReactNode }) {
  if (tom === "bom") {
    return <span className={cx("k-selo k-selo--bom k-selo--pequeno k-selo--glifo k-selo--sem-fundo", className)}><IconeKit nome="visto" />{children}</span>;
  }
  return <span className={cx(`k-selo k-selo--${tom} k-selo--pequeno`, icone && "k-selo--glifo", className)}>{icone && <IconeKit nome={icone} />}{children}</span>;
}

/** A cabeca do cartao como no prototipo: o titulo com o apoio na mesma linha, as acoes e a linha de baixo. */
export function CabecaDoc({ titulo, apoio, acoes, linha }: { titulo: string; apoio?: ReactNode; acoes?: ReactNode; linha?: ReactNode }) {
  return (
    <header className="k-cartao__cabeca">
      <div className="k-cartao__titulos">
        <div className="k-cartao__titulo-linha"><h2 className="k-titulo-cartao">{titulo}</h2>{apoio && <span className="k-apoio">{apoio}</span>}</div>
      </div>
      {acoes && <div className="k-cartao__acoes">{acoes}</div>}
      {linha && <div className="k-cartao__linha">{linha}</div>}
    </header>
  );
}

export function VazioDoc({ children, acoes, papel }: { children: ReactNode; acoes?: ReactNode; papel?: "status" }) {
  return (
    <div className="k-vazio k-vazio--tabela" role={papel}>
      {children}
      {acoes && <div className="k-vazio__acoes">{acoes}</div>}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ regularidade

export function AbaRegularidade({ empresas, todas, empresa, hoje, grava, aoAnexar, recentes }: {
  empresas: EmpresaDoc[]; todas: EmpresaDoc[]; empresa: EmpresaDoc | null; hoje: string; grava: boolean;
  aoAnexar: (entidadeId: number) => void; recentes: Set<string>;
}) {
  const linhas = empresasDaRegularidade(empresas, hoje);
  const meses = competenciasRegularidade(hoje);
  let corpo: ReactNode;
  if (!linhas.length) {
    corpo = (
      <VazioDoc>
        <p className="k-vazio__texto">{empresa ? `Regularidade mensal não exigida para ${empresa.entidade}.` : "Nenhuma empresa com regularidade mensal exigida pelas obras ativas."}</p>
        {grava && <p className="k-vazio__texto">A folha do DP continua sendo anexada pelo botão Anexar PDF, no alto da página.</p>}
      </VazioDoc>
    );
  } else {
    corpo = (
      <div className="k-cartao__rolagem">
        <table className="k-tabela k-tabela--blocos">
          <thead className="k-tabela__cabeca">
            <tr>
              <th scope="col">Empresa</th>
              {meses.map(m => <th key={m.competencia} scope="col" className="k-tabela__curta">{rotuloMes(m.competencia)}</th>)}
              <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            {linhas.map(e => (
              <tr key={e.entidade_id} className="k-tabela__linha doc-linha-reg">
                <th scope="row" className="k-tabela__principal">
                  <span className="k-tabela__titulo">{e.entidade}</span>
                  <span className="k-tabela__sub">{papelDe(e, todas)}{e.regularidade_exigida ? "" : " · não exigida"}</span>
                </th>
                {celulasRegularidade(e, hoje).map(({ competencia, celula }) => {
                  const rot = rotuloMes(competencia);
                  let h: ReactNode;
                  if (celula.estado === "anexada") {
                    h = <>
                      {/* o servidor sempre mandou o PDF como anexo: o clique o baixava por uma aba em branco */}
                      <Baixar className="k-selo k-selo--bom k-selo--pequeno k-selo--glifo k-selo--botao" href={`/api/documentos/regularidades/${celula.id}/arquivo`}
                        nome={`regularidade-${competencia}.pdf`} aria-label={`Anexada: baixar o PDF de ${rot}`}><IconeKit nome="visto" />Anexada</Baixar>
                      {recentes.has(`${e.entidade_id}-${competencia}`) && <span className="k-tabela__sub doc-texto-bom">salva agora</span>}
                    </>;
                  } else if (celula.estado === "aguardando") {
                    h = (
                      <span className="k-dica k-dica--baixo">
                        <span className="k-selo k-selo--info k-selo--pequeno k-selo--glifo k-dica__gatilho" tabIndex={0}><IconeKit nome="relogio" />Aguardando o DP</span>
                        <span className="k-dica__texto" role="tooltip">esperada a partir de {ddmm(celula.desde)}</span>
                      </span>
                    );
                  } else if (celula.estado === "faltando") {
                    h = <>
                      <SeloDoc tom="alerta" icone="alerta">Faltando</SeloDoc>
                      {e.proximo_protocolo && <span className="k-tabela__sub doc-sem-quebra">protocolo {ddmm(e.proximo_protocolo)}</span>}
                    </>;
                  } else {
                    h = celula.motivo
                      ? <span className="k-vazio-valor" aria-label={`${rot}: ${celula.motivo}`}>—<span className="k-vazio-valor__nota">{celula.motivo}</span></span>
                      : <span className="k-vazio-valor" aria-label={`${rot}: não exigida`}>—</span>;
                  }
                  return <td key={competencia} className="k-tabela__curta" data-rotulo={rot}>{h}</td>;
                })}
                <td className="k-tabela__acao">
                  {grava && e.regularidade_exigida && (
                    <span className="k-tabela__acoes">
                      <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-label={`Anexar regularidade de ${e.entidade}`}
                        onClick={() => aoAnexar(e.entidade_id)}><IconeKit nome="clipe" className="k-icone--16" />Anexar</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label="Regularidade mensal">
      <CabecaDoc titulo="Regularidade mensal" apoio="últimos seis meses"
        linha={<p className="k-apoio">É cobrada somente a competência que o próximo protocolo requer; as outras aparecem como “não cobrada”. “Antes do 1º PDF”: meses anteriores ao primeiro registro da empresa. Empresa “não exigida”: nenhuma obra ativa cobra; aparece pelo PDF já anexado.</p>} />
      {corpo}
    </section>
  );
}

// --------------------------------------------------------------------------------------------------------- garantias

export type VerGarantias = "pend" | "todas";

export function AbaGarantias({ obras, empresa, empresas, hoje, ver, aoVer, admin, ir }: {
  obras: ObraDoc[]; empresa: EmpresaDoc | null; empresas: EmpresaDoc[]; hoje: string; ver: string | undefined;
  aoVer: (v: VerGarantias) => void; admin: boolean; ir: Ir;
}) {
  const todas = obrasDoFiltro(obras, empresa, empresas);
  const pendentes = todas.filter(x => situacaoGarantia(x.o, hoje).pendente);
  const modo: VerGarantias = ver === "pend" || ver === "todas" ? ver : pendentes.length ? "pend" : "todas";
  const nomeDe = (id?: number) => empresas.find(e => e.entidade_id === id)?.entidade ?? "—";
  let corpo: ReactNode;
  if (!todas.length) {
    corpo = <VazioDoc><p className="k-vazio__texto">{empresa ? `Nenhuma obra ativa contratada por ${empresa.entidade}.` : "Nenhuma obra ativa."}</p></VazioDoc>;
  } else {
    const lista = modo === "pend" ? pendentes : todas;
    if (!lista.length) {
      corpo = (
        <VazioDoc acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => aoVer("todas")}>Ver todas</button>}>
          <p className="k-vazio__texto">Nenhuma obra com pendência de garantia.</p>
        </VazioDoc>
      );
    } else {
      corpo = (
        <div className="k-cartao__rolagem">
          <table className="k-tabela k-tabela--blocos">
            <thead className="k-tabela__cabeca">
              <tr>
                <th scope="col" className="doc-col-obra">Obra</th><th scope="col">Empresa contratada</th><th scope="col">Apólice</th>
                <th scope="col">Válida até</th><th scope="col">Cobre a execução</th><th scope="col">CNO</th>
              </tr>
            </thead>
            {gruposDeGarantias(lista, hoje).map(g => {
              const total = todas.filter(x => grupoDaObra(x.o) === g.nome).length;
              const np = g.itens.filter(x => situacaoGarantia(x.o, hoje).pendente).length;
              return (
                <tbody key={g.nome}>
                  <tr className="k-tabela__grupo">
                    <th colSpan={6} scope="rowgroup">
                      <div className="doc-grupo">
                        <span className="k-tabela__grupo-nome">{g.nome}</span>
                        <span className="k-tabela__grupo-nota">{modo === "pend" ? `${g.itens.length} de ${total} obras` : `${total} ${total > 1 ? "obras" : "obra"}`}</span>
                        {modo === "todas" && np > 0 && <span className="doc-grupo__fim"><SeloDoc tom="alerta" icone="alerta">{`${np} com pendência`}</SeloDoc></span>}
                      </div>
                    </th>
                  </tr>
                  {g.itens.map(({ o, nota }) => <LinhaGarantia key={o.contrato_id} o={o} nota={nota} empresa={nomeDe(o.entidade_id)} hoje={hoje} ir={ir} />)}
                </tbody>
              );
            })}
          </table>
        </div>
      );
    }
  }
  return (
    <section className="k-cartao k-cartao--sem-recuo" aria-label="Garantias">
      <CabecaDoc titulo="Garantias" acoes={todas.length > 0 && (
        <Segmentos rotulo="Quais obras mostrar" atual={modo} aoEscolher={aoVer}
          opcoes={[{ chave: "pend", rotulo: "Com pendência", contagem: pendentes.length }, { chave: "todas", rotulo: "Todas", contagem: todas.length }]} />
      )} />
      {corpo}
      <div className="k-cartao__pe">
        <p className="k-apoio">
          O nome da obra abre Obra › Prazos e reajuste, com o detalhe da apólice. Apólices, endossos e CNO entram pelo{" "}
          {admin
            ? <Link className="k-link" para={{ tela: "admin", aba: "cadastro" }} ir={ir} title="Abrir Administração › Cadastro">cadastro (Administração › Cadastro)</Link>
            : "cadastro (administração)"}.
        </p>
      </div>
    </section>
  );
}

function LinhaGarantia({ o, nota, empresa, hoje, ir }: { o: ObraDoc; nota: string | null; empresa: string; hoje: string; ir: Ir }) {
  const s = situacaoGarantia(o, hoje);
  const g = o.garantia;
  let valida: ReactNode;
  if (s.conferir) {
    valida = <><SeloDoc tom="alerta" icone="alerta">A conferir</SeloDoc><span className="k-tabela__sub">{s.apoio}</span></>;
  } else {
    valida = <>
      {g ? <span className="k-num">{dataBR(g.vigencia_fim)}</span> : <span className="k-vazio-valor">—</span>}
      {g?.origem === "endosso" && <span className="k-tabela__sub"><span className="k-selo k-selo--neutro k-selo--pequeno">endosso</span></span>}
      {s.selo && <span className="k-tabela__sub"><SeloDoc tom={s.selo.tom} icone={s.selo.icone}>{s.selo.texto}</SeloDoc></span>}
    </>;
  }
  return (
    <tr className="k-tabela__linha">
      <th scope="row" className="k-tabela__principal">
        <Link className="k-tabela__titulo" para={{ tela: "obra", id: o.contrato_id, aba: "prazos" }} ir={ir} title="Abrir Obra › Prazos e reajuste">
          {o.obra_numero && <span className="k-tabela__numero">{o.obra_numero} · </span>}{o.obra}
        </Link>
        {nota && <span className="k-tabela__sub">{nota}</span>}
      </th>
      <td data-rotulo="Empresa contratada">{empresa}</td>
      <td data-rotulo="Apólice" className="k-num">
        {s.apolice ? <>
          <span className="k-texto--pequeno">{s.apolice}</span>
          {o.apolice_arquivo && (
            <span className="k-tabela__sub">
              <a className="k-link k-link--icone" href={`/api/documentos/obras/${o.contrato_id}/apolice`} target="_blank" rel="noopener noreferrer"
                aria-label={`Ver a apólice ${s.apolice} de ${o.obra} em outra aba`}><IconeKit nome="arquivo" className="k-icone--16" />Ver apólice</a>
            </span>
          )}
        </> : <SeloDoc tom="ruim" icone="erro">Sem registro</SeloDoc>}
      </td>
      <td data-rotulo="Válida até">{valida}</td>
      <td data-rotulo="Cobre a execução">
        {s.cobre ? <>
          <SeloDoc tom={s.cobre.tom} icone={s.cobre.tom === "bom" ? "visto" : "alerta"}>{s.cobre.texto}</SeloDoc>
          {s.cobre.ate && <span className="k-tabela__sub">endosso necessário até {dataBR(s.cobre.ate)}</span>}
        </> : <span className="k-vazio-valor">—</span>}
      </td>
      <td data-rotulo="CNO" className="k-num">
        {o.cno ? <>
          <span className="k-texto--pequeno">{o.cno}</span>
          {o.cno_arquivo && (
            <span className="k-tabela__sub">
              <a className="k-link k-link--icone" href={`/api/documentos/obras/${o.contrato_id}/cno`} target="_blank" rel="noopener noreferrer"
                aria-label={`Ver o comprovante do CNO ${o.cno} de ${o.obra} em outra aba`}><IconeKit nome="arquivo" className="k-icone--16" />Ver comprovante</a>
            </span>
          )}
        </> : <SeloDoc tom="neutro">Sem registro</SeloDoc>}
      </td>
    </tr>
  );
}

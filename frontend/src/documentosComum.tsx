import { useState, type ReactNode, type RefObject } from "react";
import { IconeEnviarNuvem } from "./icones";
import LegendaCor, { type ItemLegenda } from "./LegendaCor";
import { type CorChip, type EmpresaDoc } from "./matriz";
import Selo, { Glifo } from "./Selo";
import type { Nivel } from "./matriz";
import { cnpjBR } from "./documentosDados";
import JanelaAnexo, { type AnexarRef } from "./JanelaAnexo";
import "./documentos.css";
import { situacaoDoNivel } from "./situacao";
import Falha from "./Falha";

export type { AnexarRef };

/* Pecas comuns das paginas de Documentos (#161, #820): as tres paginas da area (DocumentosCertidoes.tsx,
 * DocumentosRegularidade.tsx, DocumentosGarantias.tsx) e a pagina da empresa (DocumentosEmpresa.tsx). Os dados vem de
 * `documentos.painel` (GET /api/documentos); a regra (o que e' exigido, a situacao de cada certidao) e' do servidor, e
 * a tela so' mostra. */

/** A celula de um documento: o fundo claro da situacao, o glifo e o valor (Certidoes e Garantias). `semRotulo`: a
 *  versao de linha, sem fundo, com o rotulo so' para o leitor de tela (o cabecalho das colunas o diz). */
export function Chip({ cor, rotulo, valor, data, href, titulo, semRotulo }: {
  cor: CorChip; rotulo: string; valor: string; data?: string; href?: string; titulo?: string; semRotulo?: boolean;
}) {
  const corpo = (
    <>
      <span className={semRotulo ? "sr-only" : "doc-chip__rotulo"}>{rotulo}</span>
      <span className="doc-chip__valor">
        {/* a forma da situacao ao lado do valor: a cor nunca vai sozinha */}
        {cor !== "neutro" && <Glifo situacao={cor} />}
        <b>{valor}</b>{data ? <small>{data}</small> : null}
      </span>
    </>
  );
  const classe = `doc-chip doc-chip--${cor}${semRotulo ? " doc-chip--linha" : ""}`;
  return href
    ? <a className={classe} href={href} target="_blank" rel="noreferrer" title={titulo}>{corpo}</a>
    : <div className={classe} title={titulo}>{corpo}</div>;
}

/** A fila de leitura do "Anexar PDF" do alto da pagina: as empresas da digitacao e o que refazer depois de gravar. */
export type AnexarDaPagina = { empresas: EmpresaDoc[]; aoGravar: () => Promise<void> };

/** A moldura das tres paginas de Documentos (#820): a falha, o anuncio, o alto (a regua grossa; o contador do que pede
 *  acao a' esquerda; a legenda da pagina e o "Anexar PDF" a' direita, numa linha so') e o "Carregando". O titulo e o
 *  caminho sao da barra do topo (#814). `anexar`: so' nas paginas de onde se anexa (Certidoes e Regularidade), e so'
 *  para quem edita; `null` enquanto o painel nao chegou, com o botao desligado. `refAnexar`: da pagina, que tambem abre
 *  a escolha (o "Anexar" da linha do "Renovar agora"). */
export function MolduraDocumentos({ classe, erro, carregado, contador, legenda, anexar, refAnexar, children }: {
  classe: string; erro: string; carregado: boolean; contador?: ReactNode; legenda: ItemLegenda[];
  anexar?: AnexarDaPagina | null; refAnexar?: RefObject<AnexarRef>; children: ReactNode;
}) {
  const [anuncio, setAnuncio] = useState("");
  return (
    <div className={`pagina doc ${classe}`}>
      {erro && <Falha>{erro}</Falha>}
      <p className="sr-only" role="status">{anuncio}</p>
      <div className="doc-topo">
        {contador && <p className="doc-topo__conta">{contador}</p>}
        <div className="doc-topo__acoes">
          <LegendaCor itens={legenda} />
          {anexar !== undefined && (
            <button type="button" className="btn btn--primario" disabled={!anexar} onClick={() => refAnexar?.current?.escolher()}>
              <IconeEnviarNuvem className="icone" />Anexar PDF
            </button>
          )}
        </div>
      </div>
      {!carregado && !erro && <p className="campo__nota">Carregando…</p>}
      {carregado && <div className="doc-corpo">{children}</div>}
      {/* a janela do anexo (fica montada para o botao do alto sempre ter onde abrir e a fila nao salva continuar) */}
      {anexar && (
        <JanelaAnexo ref={refAnexar} empresas={anexar.empresas} aoGravar={anexar.aoGravar} anunciar={setAnuncio} />
      )}
    </div>
  );
}

// D15: "em dia" e' o estado normal: o glifo de feito e a palavra, sem fundo; o selo com fundo fica para o que pede
// atencao. A maiuscula inicial do selo vem do CSS; aqui ela sai do texto.
export function EmDia({ texto }: { texto: string }) {
  return (
    <span className="doc-em-dia"><Glifo situacao="feito" />{texto.charAt(0).toUpperCase() + texto.slice(1)}</span>
  );
}

/** A situacao de uma celula: "em dia" sem fundo, o resto no selo do nivel. */
export function SituacaoSelo({ nivel, texto }: { nivel: Nivel; texto: string }) {
  return nivel === "ok" ? <EmDia texto={texto} />
    : <Selo situacao={situacaoDoNivel(nivel)}>{texto}</Selo>;
}

/** A pilula da situacao geral (sempre com fundo): no cartao da empresa e no cabecalho da pagina dela. */
export function Pilula({ nivel, texto }: { nivel: Nivel; texto: string }) {
  return (
    <Selo situacao={situacaoDoNivel(nivel)} className="doc-pilula">{texto}</Selo>
  );
}

/** O sinal de uma certidao na linha da consorciada: o glifo da situacao (forma e cor). O que nao tem situacao (nao
 *  exigida, nao se aplica) leva o traco neutro. Decorativo: o nome e a situacao escrita vem ao lado. */
export function Ponto({ nivel }: { nivel: Nivel }) {
  const situacao = situacaoDoNivel(nivel);
  return situacao ? <Glifo situacao={situacao} /> : <span className="doc-ponto" aria-hidden="true" />;
}

export function CnpjCopiar({ e, copia, aoCopiar }: {
  e: EmpresaDoc; copia: { entidade_id: number; ok: boolean } | null; aoCopiar: () => void;
}) {
  return (
    <div className="doc-cnpj">
      CNPJ <span className="num">{cnpjBR(e.cnpj)}</span>
      <button type="button" onClick={aoCopiar} aria-label={`Copiar o CNPJ de ${e.entidade}`}>Copiar</button>
      {/* retorno visivel da copia: some quando outra empresa e' copiada (o anuncio falado e' o status da pagina) */}
      {copia?.entidade_id === e.entidade_id && (
        <span className="doc-copia" aria-hidden="true">{copia.ok ? "CNPJ copiado" : "Não copiou: selecione o número"}</span>
      )}
    </div>
  );
}

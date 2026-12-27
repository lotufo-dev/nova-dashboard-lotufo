import { useEffect, useRef, useState } from "react";
import { IconeKit } from "./iconesKit";

// Os documentos da Nova medicao (#952, pedido do dono em 05/12/2026): uma linha por documento (a Carta, a Planilha e os
// documentos complementares do cadastro), com "Anexar" e, anexado, o nome do arquivo, "Remover" e "Trocar" na mesma
// linha, de altura fixa. Arrastar o arquivo do computador sobre a linha anexa direto, no efeito do Google Drive: a
// linha fica azul e a pilula embaixo diz onde ele entra (prototipos/abertura-medicao-2026-12-04/components.md). Soltar
// fora de uma linha nao anexa nem deixa o navegador abrir o arquivo (o formulario nao se perde).

export type LinhaDocumento = {
  chave: string; rotulo: string;
  /** as extensoes aceitas, sem o ponto ("pdf", "xlsx") */
  exts: string[];
  exigida?: boolean;
  /** vai dentro do oficio: sem campo, a linha so' diz isso */
  noOficio?: boolean;
  /** #953 (Q10): vai no oficio, mas o sistema monta o PDF da carta e o poe dentro: a linha tem campo, como as outras */
  anexavel?: boolean;
  /** o id do campo de arquivo; o botao "Anexar" leva `${id}-anexar` */
  id: string;
};
export type GrupoDocumentos = { titulo: string; apoio?: string; linhas: LinhaDocumento[] };

const extDe = (nome: string) => (nome.includes(".") ? nome.split(".").pop()!.toLowerCase() : "");
const rotuloExt = (e: string) => (e === "pdf" ? "PDF" : `.${e}`);
const aceitaDe = (exts: string[]) => exts.map(e => (e === "pdf" ? ".pdf,application/pdf" : `.${e}`)).join(",");
const temArquivo = (ev: DragEvent) => Array.from(ev.dataTransfer?.types ?? []).includes("Files");
const OFICIO = "#oficio";
const semCampo = (l: LinhaDocumento) => !!l.noOficio && !l.anexavel;

/** O que diz por que o arquivo nao entrou; nulo quando entra. */
function recusaDoArquivo(linha: LinhaDocumento, arquivos: File[]): string | null {
  if (arquivos.length > 1) return "Um arquivo por documento: solte um de cada vez.";
  const e = extDe(arquivos[0]?.name ?? "");
  if (!linha.exts.includes(e)) {
    const usar = linha.exts.map(rotuloExt);
    const lista = usar.length > 1 ? `${usar.slice(0, -1).join(", ")} ou ${usar[usar.length - 1]}` : usar[0];
    return `Formato não aceito: ${e ? `.${e}` : "arquivo sem extensão"}. Use ${lista}.`;
  }
  return null;
}

export function DocumentosDaAbertura({ grupos, anexos, aoAnexar, erros = {}, desligado, ativo = true }: {
  grupos: GrupoDocumentos[]; anexos: Record<string, File | null | undefined>; aoAnexar: (chave: string, arquivo: File | null) => void;
  /** o erro da validacao do formulario (o documento obrigatorio que falta, o arquivo acima do teto: #1020), por chave */
  erros?: Record<string, string | undefined>; desligado?: boolean;
  /** escondido (a pessoa voltou a' escolha da porta): nao escuta o arrasto */
  ativo?: boolean;
}) {
  const [recusas, setRecusas] = useState<Record<string, string>>({});
  const [arrastando, setArrastando] = useState(false);
  const [sobre, setSobre] = useState("");                  // a chave da linha sob o arquivo, OFICIO, ou ""
  const [anuncio, setAnuncio] = useState("");
  const raiz = useRef<HTMLDivElement>(null);
  const linhas = grupos.flatMap(g => g.linhas);

  function anexar(chave: string, arquivos: File[]) {
    const linha = atual.current.linhas.find(l => l.chave === chave);
    if (!linha || semCampo(linha) || !arquivos.length) return;
    const recusa = recusaDoArquivo(linha, arquivos);
    setRecusas(r => { const n = { ...r }; if (recusa) n[chave] = recusa; else delete n[chave]; return n; });
    if (recusa) { const fica = anexos[chave]; setAnuncio(fica ? `${recusa} Continua anexado: ${fica.name}.` : recusa); return; }
    atual.current.aoAnexar(chave, arquivos[0]);
    setAnuncio(`Anexado: ${arquivos[0].name} em ${linha.rotulo}.`);
  }
  const atual = useRef({ linhas, desligado, aoAnexar, anexar });
  useEffect(() => { atual.current = { linhas, desligado, aoAnexar, anexar }; });

  // o arrasto na pagina inteira: o alvo e' a linha sob o cursor (o dragover diz qual); fora de uma linha, o soltar
  // nao faz nada, mas o navegador tambem nao abre o arquivo
  useEffect(() => {
    if (!ativo) return;
    let dentro = 0;
    const alvo = (ev: DragEvent): string => {
      const el = ev.target instanceof Element ? ev.target.closest<HTMLElement>("[data-nm-alvo],[data-nm-oficio]") : null;
      if (!el || !raiz.current?.contains(el)) return "";
      return el.dataset.nmAlvo ?? OFICIO;
    };
    const zerar = () => { dentro = 0; setArrastando(false); setSobre(""); };
    const entra = (ev: DragEvent) => { if (!temArquivo(ev)) return; ev.preventDefault(); dentro += 1; setArrastando(true); };
    const passa = (ev: DragEvent) => {
      if (!temArquivo(ev)) return;
      ev.preventDefault();
      const a = atual.current.desligado ? "" : alvo(ev);
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = a && a !== OFICIO ? "copy" : "none";
      setArrastando(true);
      setSobre(a);
    };
    const sai = (ev: DragEvent) => { if (!temArquivo(ev)) return; dentro = Math.max(0, dentro - 1); if (!dentro) zerar(); };
    const solta = (ev: DragEvent) => {
      if (!temArquivo(ev)) return;
      ev.preventDefault();
      const a = atual.current.desligado ? "" : alvo(ev);
      zerar();
      if (a && a !== OFICIO) atual.current.anexar(a, Array.from(ev.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", entra);
    window.addEventListener("dragover", passa);
    window.addEventListener("dragleave", sai);
    window.addEventListener("drop", solta);
    window.addEventListener("dragend", zerar);
    return () => {
      window.removeEventListener("dragenter", entra);
      window.removeEventListener("dragover", passa);
      window.removeEventListener("dragleave", sai);
      window.removeEventListener("drop", solta);
      window.removeEventListener("dragend", zerar);
      zerar();
    };
  }, [ativo]);

  const linhaSobre = linhas.find(l => l.chave === sobre && !semCampo(l));
  const frase = linhaSobre ? "Solte o arquivo para anexar em" : sobre === OFICIO ? "Este documento vai no ofício" : "Solte sobre um documento";

  return (
    <div ref={raiz} className="nm-docs">
      {grupos.map(g => (
        <div key={g.titulo} className="k-form__secao">
          <h3 className="k-form__secao-titulo" id={`nm-t-${g.linhas[0]?.id ?? g.titulo}`}>{g.titulo}</h3>
          {g.apoio && <p className="k-form__secao-apoio">{g.apoio}</p>}
          <table className="nm-docs__tabela" aria-labelledby={`nm-t-${g.linhas[0]?.id ?? g.titulo}`}>
            <tbody>
              {g.linhas.map(l => (
                <Linha key={l.chave} linha={l} arquivo={anexos[l.chave] ?? null} erro={recusas[l.chave] ?? erros[l.chave]} recusado={!!recusas[l.chave]}
                  sobre={sobre === l.chave} desligado={desligado}
                  aoEscolher={a => anexar(l.chave, a)}
                  aoRemover={() => {
                    aoAnexar(l.chave, null);
                    setRecusas(r => { const n = { ...r }; delete n[l.chave]; return n; });
                    setAnuncio(`Removido de ${l.rotulo}.`);
                  }} />
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <p className="k-so-leitor" role="status" aria-live="polite">{anuncio}</p>
      {arrastando && (
        <div className="nm-solta" aria-hidden="true">
          <IconeKit nome="nuvem" className="nm-solta__nuvem" />
          <div className="nm-solta__pilula">
            <span>{frase}</span>
            {linhaSobre && <b className="nm-solta__alvo"><IconeKit nome="documento" className="k-icone--14" />{linhaSobre.rotulo}</b>}
          </div>
        </div>
      )}
    </div>
  );
}

function Linha({ linha, arquivo, erro, recusado, sobre, desligado, aoEscolher, aoRemover }: {
  linha: LinhaDocumento; arquivo: File | null; erro?: string; sobre: boolean; desligado?: boolean;
  /** o erro e' do arquivo que nao entrou: o anexado antes continua, e a linha diz qual e' */
  recusado?: boolean;
  aoEscolher: (a: File[]) => void; aoRemover: () => void;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const selos = <>
    {linha.exigida && !semCampo(linha) && <span className="k-selo k-selo--alerta k-selo--pequeno">Exigida</span>}
    {linha.exigida && linha.anexavel && " "}
    {linha.noOficio && <span className="k-selo k-selo--info k-selo--pequeno">Vai no ofício</span>}
  </>;
  if (semCampo(linha)) {
    return (
      <tr className="nm-doc" data-nm-oficio="">
        <th scope="row" className="nm-doc__rotulo"><span className="nm-doc__texto">{linha.rotulo} {selos}</span></th>
        <td className="nm-doc__acoes" />
      </tr>
    );
  }
  const idErro = `${linha.id}-erro`;
  const acao = arquivo ? "Trocar" : "Anexar";
  return (
    <tr className="nm-doc" data-nm-alvo={linha.chave} data-estado={[sobre ? "sobre" : "", erro ? "erro" : ""].filter(Boolean).join(" ") || undefined}>
      <th scope="row" className="nm-doc__rotulo"><span className="nm-doc__texto">{linha.rotulo} {selos}</span></th>
      <td className="nm-doc__acoes">
        <div className="nm-doc__arquivo">
          {erro ? (
            <span className="nm-doc__recusa" id={idErro}>
              <span className="nm-doc__erro" title={erro}><IconeKit nome="erro" className="k-icone--14" />{erro}</span>
              {recusado && arquivo && <span className="nm-doc__nome" title={arquivo.name}>Continua anexado: {arquivo.name}</span>}
            </span>
          ) : arquivo ? <span className="nm-doc__nome" title={arquivo.name}>{arquivo.name}</span> : null}
          {arquivo && (
            <button type="button" className="k-botao k-botao--contorno k-botao--pequeno nm-doc__remover" disabled={desligado} aria-label={`Remover: ${linha.rotulo}`}
              onClick={aoRemover}>Remover</button>
          )}
          <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" id={`${linha.id}-anexar`} disabled={desligado}
            aria-label={`${acao}: ${linha.rotulo}`} aria-describedby={erro ? idErro : undefined} aria-invalid={erro ? true : undefined}
            onClick={() => entrada.current?.click()}>{acao}</button>
          <input ref={entrada} type="file" className="k-so-leitor" id={linha.id} accept={aceitaDe(linha.exts)} disabled={desligado} tabIndex={-1}
            aria-label={`${acao}: ${linha.rotulo}`}
            onChange={ev => { const a = Array.from(ev.currentTarget.files ?? []); ev.currentTarget.value = ""; if (a.length) aoEscolher(a); }} />
        </div>
      </td>
    </tr>
  );
}

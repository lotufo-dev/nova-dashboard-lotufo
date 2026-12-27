import { useEffect, useRef, useState } from "react";
import { api, ApiErro, baixarArquivo, RecusaDaTela } from "./api";
import { ddmm, papelDe, previaZip, resultadoZip, type ConteudoZip, type EmpresaDoc } from "./documentosTela";
import { Girador, IconeKit } from "./iconesKit";
import { Janela } from "./pecasKit";

/* A janela "ZIP das certidões vigentes" (prototipo aprovado de 03/12/2026; decisao 9 do dono): um ZIP so', com uma pasta
 * por empresa marcada. A previa de cada empresa e o resultado vem do servidor (/api/documentos/zip/conteudo), a mesma
 * conta do ZIP: o arquivo que sumiu da pasta de dados ja' aparece antes de baixar. */

type Estado = "form" | "baixando" | "resultado";

export default function JanelaZip({ empresas, hoje, filtro, grava, aoFechar, aoAnexarFaltam }: {
  empresas: EmpresaDoc[]; hoje: string; filtro: EmpresaDoc | null; grava: boolean; aoFechar: () => void; aoAnexarFaltam: () => void;
}) {
  const [data, setData] = useState(hoje);
  const [marcadas, setMarcadas] = useState<Set<number>>(() => new Set(filtro
    ? [filtro.entidade_id, ...(filtro.papel === "consorcio" ? filtro.consorciadas ?? [] : [])] : []));
  const [estado, setEstado] = useState<Estado>("form");
  const [erro, setErro] = useState<string | null>(null);
  // a previa por empresa e data ("3|2026-12-02"): marcar outra empresa nao apaga a das ja' marcadas
  const [previa, setPrevia] = useState<Record<string, ConteudoZip>>({});
  const [resultado, setResultado] = useState<{ conteudo: ConteudoZip[]; data: string } | null>(null);
  const [falhaBaixar, setFalhaBaixar] = useState<string | null>(null);
  const campoData = useRef<HTMLInputElement>(null);
  const resultadoRef = useRef<HTMLDivElement>(null);
  const ordem = empresas.filter(e => marcadas.has(e.entidade_id)).map(e => e.entidade_id);
  const chave = `${ordem.join(",")}|${data}`;
  // pela metade, o campo entrega "" (ou o ano 0002): fica como a pessoa digita, e so' a data inteira vale
  const dataInteira = /^2\d{3}-\d{2}-\d{2}$/.test(data);

  useEffect(() => {
    if (!ordem.length || !dataInteira) return;
    let vivo = true;
    api<{ empresas: ConteudoZip[] }>(`/api/documentos/zip/conteudo?entidades=${ordem.join(",")}&data=${data}`)
      .then(r => { if (vivo) setPrevia(p => ({ ...p, ...Object.fromEntries(r.empresas.map(c => [`${c.entidade_id}|${data}`, c])) })); })
      .catch(() => { /* sem previa: o ZIP ainda baixa e o resultado diz o que entrou */ });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);

  useEffect(() => { if (estado === "resultado") resultadoRef.current?.scrollIntoView?.({ block: "end" }); }, [estado]);

  const mudou = () => { setErro(null); if (estado === "resultado") setEstado("form"); };
  const marcar = (id: number, sim: boolean) => {
    setMarcadas(m => { const n = new Set(m); if (sim) n.add(id); else n.delete(id); return n; });
    mudou();
  };
  const tudo = marcadas.size === empresas.length;
  const baixando = estado === "baixando";

  const baixar = async () => {
    if (baixando) return;
    if (!dataInteira) { setErro("Informe a data inteira, com o ano de quatro números."); campoData.current?.focus(); return; }
    if (!ordem.length) { setErro("Marque ao menos uma empresa."); return; }
    setErro(null); setFalhaBaixar(null); setEstado("baixando");
    const q = `entidades=${ordem.join(",")}&data=${data}`;
    try {
      const { empresas: conteudo } = await api<{ empresas: ConteudoZip[] }>(`/api/documentos/zip/conteudo?${q}`);
      const r = resultadoZip(conteudo, data);
      if (r.arquivo) await baixarArquivo(`/api/documentos/zip?${q}`, r.arquivo);
      setResultado({ conteudo, data });
      setEstado("resultado");
    } catch (e) {
      setFalhaBaixar((e instanceof ApiErro && e.status === 422) || e instanceof RecusaDaTela ? e.message : "Não foi possível gerar o ZIP: o servidor não respondeu. Tente novamente.");
      setEstado("form");
    }
  };

  // o atalho para a data do proximo protocolo da empresa filtrada (o padrao continua sendo hoje)
  let atalho = null;
  const prot = filtro?.proximo_protocolo;
  if (filtro && prot) {
    if (prot === data) atalho = <p className="k-campo__ajuda">Dia do próximo protocolo de {filtro.entidade}.</p>;
    else if (prot > hoje) {
      atalho = (
        <p className="k-campo__ajuda">Próximo protocolo de {filtro.entidade}: {ddmm(prot)}.{" "}
          <button type="button" className="k-link" disabled={baixando} onClick={() => { setData(prot); mudou(); }}>Usar {ddmm(prot)}</button>
        </p>
      );
    }
  }

  const mensagemDeErro = erro && <p className="k-campo__mensagem doc-zip-erro" role="alert"><IconeKit nome="erro" className="k-icone--14" />{erro}</p>;
  const r = estado === "resultado" && resultado ? resultadoZip(resultado.conteudo, resultado.data) : null;
  const pe = <>
    <button type="button" className="k-botao k-botao--contorno" onClick={() => { if (!baixando) aoFechar(); }}>{estado === "resultado" ? "Fechar" : "Cancelar"}</button>
    <button type="button" className="k-botao k-botao--cheio" aria-busy={baixando || undefined} aria-disabled={baixando || undefined} onClick={baixar}>
      {baixando ? <><Girador />Baixando…</> : <><IconeKit nome="baixar" />Baixar ZIP</>}
    </button>
  </>;
  return (
    <Janela titulo="ZIP das certidões vigentes" aoFechar={() => { if (!baixando) aoFechar(); }} largura="media" formulario pe={pe}>
      <div className="k-campo k-campo--data" data-estado={erro && !dataInteira ? "erro" : undefined}>
        <label className="k-campo__rotulo" htmlFor="doc-zip-data">Vigentes em</label>
        <input className="k-campo__entrada" type="date" id="doc-zip-data" ref={campoData} value={data} disabled={baixando}
          onChange={ev => { setData(ev.target.value); mudou(); }} />
        {!dataInteira && mensagemDeErro}
        {atalho}
      </div>
      <div className="k-campo">
        <div className="k-pilha k-pilha--linha k-pilha--separada">
          <span className="k-campo__rotulo">Empresas <span className="k-texto-fraco">· {marcadas.size
            ? `${marcadas.size} ${marcadas.size > 1 ? "marcadas" : "marcada"} de ${empresas.length}` : `nenhuma marcada de ${empresas.length}`}</span></span>
          <button type="button" className="k-link" disabled={baixando}
            onClick={() => { setMarcadas(new Set(tudo ? [] : empresas.map(e => e.entidade_id))); mudou(); }}>{tudo ? "Desmarcar todas" : "Marcar todas"}</button>
        </div>
        <div className="doc-zip-lista">
          {empresas.map(e => {
            const c = marcadas.has(e.entidade_id) ? previa[`${e.entidade_id}|${data}`] : undefined;
            const p = c ? previaZip(c, data) : null;
            return (
              <label key={e.entidade_id} className="k-marcar">
                <input className="k-marcar__caixa" type="checkbox" checked={marcadas.has(e.entidade_id)} disabled={baixando}
                  onChange={ev => marcar(e.entidade_id, ev.target.checked)} />
                <span className="k-marcar__texto">
                  <span>{e.entidade} <span className="k-texto-fraco">· {papelDe(e, empresas)}</span></span>
                  {p && (p.tom
                    ? <span className={`k-marcar__ajuda doc-previa doc-previa--${p.tom}`}>
                      <IconeKit nome={p.tom === "bom" ? "visto" : p.tom === "alerta" ? "alerta" : "erro"} className="k-icone--14" /><span>{p.texto}</span>
                    </span>
                    : <span className="k-marcar__ajuda">{p.texto}</span>)}
                </span>
              </label>
            );
          })}
        </div>
        {dataInteira && mensagemDeErro}
      </div>
      <p className="k-form__nota">Entram a Federal, Estadual, Municipal, FGTS e Trabalhista vigentes na data, entre as exigidas de cada empresa. A Falência não entra no ZIP: se o órgão solicitar, envie o PDF à parte. É gerado um ZIP só, com uma pasta por empresa.</p>
      {falhaBaixar && (
        <div className="k-falha k-falha--compacta" role="alert"><IconeKit nome="selo-ruim" className="k-falha__icone" /><p className="k-falha__texto">{falhaBaixar}</p></div>
      )}
      {r && (
        <div ref={resultadoRef} className={`k-aviso k-aviso--${r.tom} doc-resultado`} role="status">
          <IconeKit nome={r.tom === "bom" ? "feito" : r.tom === "ruim" ? "erro" : "alerta"} className="k-aviso__icone" />
          <p className="k-aviso__titulo">{r.titulo}</p>
          <ul className="k-aviso__texto doc-resultado__lista">
            {r.itens.map((it, i) => (
              <li key={i} className={`doc-resultado__item doc-previa--${it.tom}`}>
                <IconeKit nome={it.tom === "bom" ? "visto" : it.tom === "alerta" ? "alerta" : "erro"} className="k-icone--16" />
                <span><b>{it.titulo}</b>{it.tom === "ruim" ? " " : <br />}{it.texto}</span>
              </li>
            ))}
          </ul>
          {grava && (r.incompletos > 0 || r.semPasta > 0) && (
            <div className="k-aviso__acoes">
              <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={aoAnexarFaltam}>
                <IconeKit nome="clipe" className="k-icone--16" />Anexar as que faltam</button>
            </div>
          )}
        </div>
      )}
    </Janela>
  );
}

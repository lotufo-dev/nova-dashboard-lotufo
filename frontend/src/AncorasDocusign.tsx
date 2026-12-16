import { useState } from "react";
import { apiForm, baixarArquivoForm, mensagemDeErro } from "./api";
import { contar } from "./formato";
import { Girador, IconeKit } from "./iconesKit";
import { Aviso, CabecaCartao, CabecaPagina, Campo, Falha, Marcar, Selo, Soltar } from "./pecasKit";
import { avisosDasAncoras, formulario, PAPEIS, RODAPE, ROTULO_MOTIVO, ROTULO_PAPEL, SEM_NOMES, URL_BASE, type Motivo, type PaginaAncora, type Papel } from "./ancoras";
import "./ta-ancoras.css";

// Ferramenta "Âncoras para o DocuSign" (#626), no kit desde 16/12/2026: a pessoa solta os PDFs do pacote, informa o nome
// de quem assina e baixa um PDF juntado com um texto invisível por signatário em cada ponto de assinatura. No DocuSign, um
// campo de assinatura por signatário com a inserção automática pelo texto da âncora cai sozinho em todas as páginas. Nada
// é gravado: cada pedido leva os PDFs de novo e devolve o resultado.

export type { PaginaAncora };

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

export default function AncorasDocusign() {
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [nomes, setNomes] = useState<Record<Papel, string>>(SEM_NOMES);
  const [mostrar, setMostrar] = useState(false);
  const [paginas, setPaginas] = useState<PaginaAncora[] | null>(null);
  const [marcar, setMarcar] = useState<Set<number>>(new Set());
  const [desmarcar, setDesmarcar] = useState<Set<number>>(new Set());
  const [acao, setAcao] = useState<"analisar" | "baixar" | null>(null);
  const ocupado = acao !== null;
  const [erro, setErro] = useState<string | null>(null);

  // Mudou arquivo ou nome: a leitura das páginas e as marcações perdem o sentido.
  function invalidar() { setPaginas(null); setMarcar(new Set()); setDesmarcar(new Set()); setErro(null); }
  function adicionar(novos: File[]) {
    const pdfs = novos.filter(a => a.type === "application/pdf" || a.name.toLowerCase().endsWith(".pdf"));
    if (pdfs.length === 0) return;
    setArquivos(atual => [...atual, ...pdfs]);
    invalidar();
  }
  function tirar(i: number) { setArquivos(atual => atual.filter((_, k) => k !== i)); invalidar(); }

  async function analisar() {
    setAcao("analisar"); setErro(null);
    try {
      const r = await apiForm<{ paginas: PaginaAncora[] }>(`${URL_BASE}/paginas`, formulario(arquivos, nomes, [], []));
      setPaginas(r.paginas); setMarcar(new Set()); setDesmarcar(new Set());
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setAcao(null); }
  }
  async function baixar() {
    setAcao("baixar"); setErro(null);
    try {
      await baixarArquivoForm(`${URL_BASE}/pdf`, formulario(arquivos, nomes, [...marcar], [...desmarcar], mostrar), "pacote-com-ancoras.pdf");
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setAcao(null); }
  }

  function alternar(conj: Set<number>, set: (s: Set<number>) => void, n: number) {
    const novo = new Set(conj);
    if (!novo.delete(n)) novo.add(n);
    set(novo);
  }

  // O que cada página tem agora: a leitura automática com as marcações da pessoa por cima.
  const atuais = (paginas ?? []).map(p => {
    if (desmarcar.has(p.pagina)) return { ...p, motivo: null, papeis: [] as Papel[] };
    if (marcar.has(p.pagina) && p.motivo === null) return { ...p, motivo: "rodape" as Motivo, papeis: RODAPE };
    return p;
  });
  const com = atuais.filter(p => p.motivo !== null).length;
  const avisos = avisosDasAncoras(atuais, PAPEIS.filter(p => nomes[p.chave].trim()).map(p => p.chave));
  // Uma ação principal por cartão (#1012): antes de ler, o principal é ver as páginas; lidas, é baixar o PDF.
  const lidas = paginas !== null;
  const semPacote = arquivos.length === 0;

  // A tela responde "em que páginas do pacote entra âncora, e para quem" (#768): à esquerda o que a pessoa entrega
  // (os PDFs e os nomes), à direita a resposta (as páginas em ordem, cada uma com a âncora dela) e o PDF.
  return (
    <div className="anc-pagina">
      <CabecaPagina titulo="Âncoras DocuSign" caminho={[{ rotulo: "Sistema" }, { rotulo: "Âncoras DocuSign" }]}
        apoio="Junte os PDFs do pacote num só, com a âncora de assinatura de cada signatário. Nada fica gravado." />
      <section className="anc-grade" aria-label="Âncoras para o DocuSign">
        <div className="k-pilha k-pilha--6">
          <section className="k-cartao" aria-labelledby="anc-pacote">
            <CabecaCartao id="anc-pacote" titulo="Pacote" contagem={arquivos.length || undefined}
              rotuloContagem={contar(arquivos.length, "PDF", "PDFs")} apoio="Os PDFs são juntados na ordem da lista." />
            <div className="k-pilha k-pilha--3">
              <Soltar rotulo="Escolher PDFs" multiplo variante="compacta" titulo="Arraste os PDFs do pacote" texto="ou clique para escolher"
                solte="Solte para juntar ao pacote" tipos="Só PDF" aoEscolher={adicionar} />
              {arquivos.length > 0 && (
                <ol className="k-soltar__lista" aria-label="PDFs do pacote, na ordem em que serão juntados">
                  {arquivos.map((a, i) => (
                    <li key={`${a.name}-${i}`} className="k-anexo-arquivo">
                      <span className="k-anexo-arquivo__icone anc-ordem" aria-hidden="true">{i + 1}</span>
                      <span className="k-anexo-arquivo__texto"><span className="k-anexo-arquivo__nome">{a.name}</span></span>
                      <span className="k-anexo-arquivo__acoes">
                        <button type="button" className="k-link" aria-label={`Tirar ${a.name}`} onClick={() => tirar(i)}>Tirar</button>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>

          <section className="k-cartao" aria-labelledby="anc-quem">
            <CabecaCartao id="anc-quem" titulo="Quem assina" apoio="O nome como está impresso nos documentos. Todos são opcionais." />
            <div className="k-form__grade">
              {PAPEIS.map(p => (
                <Campo key={p.chave} rotulo={p.rotulo} id={`ancoras-${p.chave}`}>
                  <input type="text" maxLength={200} autoComplete="off" value={nomes[p.chave]}
                    onChange={ev => { setNomes({ ...nomes, [p.chave]: ev.target.value }); invalidar(); }} />
                </Campo>
              ))}
            </div>
          </section>
        </div>

        <section className="k-cartao k-cartao--sem-recuo" aria-labelledby="anc-paginas">
          <CabecaCartao id="anc-paginas" titulo="Páginas"
            apoio={lidas ? undefined : "Leia o pacote para ver em que páginas entra âncora, e para quem."}
            acoes={lidas ? <>
              <Selo tom="bom">{contar(com, "com âncora", "com âncora")}</Selo>
              <Selo>{contar(atuais.length - com, "sem âncora", "sem âncora")}</Selo>
            </> : undefined} />
          <div className="k-cartao__corpo k-pilha k-pilha--4">
            {erro && <Falha>{erro}</Falha>}
            {avisos.map(a => <Aviso key={a} tom="alerta">{a}</Aviso>)}
            <div className="k-pilha k-pilha--linha k-pilha--3">
              <button type="button" className={cx("k-botao", lidas ? "k-botao--contorno" : "k-botao--cheio")} disabled={ocupado || semPacote}
                aria-busy={acao === "analisar" || undefined} onClick={analisar}>
                {acao === "analisar" ? <><Girador />Lendo o pacote…</> : lidas ? "Ler de novo" : "Ver as páginas com âncora"}
              </button>
              <button type="button" className={cx("k-botao", lidas ? "k-botao--cheio" : "k-botao--contorno")} disabled={ocupado || semPacote}
                aria-busy={acao === "baixar" || undefined} onClick={baixar}>
                {acao === "baixar" ? <><Girador />Montando o PDF…</> : <><IconeKit nome="baixar" />Baixar PDF com âncoras</>}
              </button>
            </div>
            <Marcar texto="Mostrar âncoras" ajuda="Versão de conferência: o texto das âncoras sai em vermelho." marcado={mostrar} aoMudar={setMostrar} />
          </div>
          {lidas && (atuais.length === 0 ? <p className="k-texto-fraco anc-vazio">Nenhuma página.</p> : (
            <div className="k-cartao__rolagem">
              <table className="k-tabela">
                <caption className="k-so-leitor">Páginas do pacote, em ordem, com a âncora de cada uma</caption>
                <thead className="k-tabela__cabeca"><tr>
                  <th scope="col" className="k-tabela__num">Página</th><th scope="col">Âncora</th><th scope="col">Para quem</th>
                  <th scope="col" className="k-tabela__acao">Pôr âncora</th>
                </tr></thead>
                <tbody>
                  {atuais.map(p => (
                    <tr key={p.pagina} className={cx("k-tabela__linha", p.motivo === null && "k-tabela__linha--concluida")}>
                      <td className="k-tabela__num">{p.pagina}</td>
                      <td>{p.motivo ? ROTULO_MOTIVO[p.motivo] : <span className="k-vazio-valor">—</span>}</td>
                      <td>{p.motivo ? p.papeis.map(x => ROTULO_PAPEL[x]).join(", ") : <span className="k-vazio-valor">—</span>}</td>
                      <td className="k-tabela__acao">
                        {p.motivo !== null ? (
                          <input type="checkbox" className="k-marcar__caixa" checked aria-label={`Manter a âncora da página ${p.pagina}`}
                            onChange={() => p.motivo === "rodape" ? alternar(marcar, setMarcar, p.pagina) : alternar(desmarcar, setDesmarcar, p.pagina)} />
                        ) : (
                          <input type="checkbox" className="k-marcar__caixa" checked={false}
                            aria-label={desmarcar.has(p.pagina) ? `Restaurar a âncora da página ${p.pagina}` : `Pôr âncoras no rodapé da página ${p.pagina}`}
                            onChange={() => desmarcar.has(p.pagina) ? alternar(desmarcar, setDesmarcar, p.pagina) : alternar(marcar, setMarcar, p.pagina)} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      </section>
    </div>
  );
}

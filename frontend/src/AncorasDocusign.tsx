import { useEffect, useRef, useState } from "react";
import { baixarArquivoForm, comPontoFinal, mensagemDeErro } from "./api";
import { BarraDoEnvio, SEM_RESPOSTA_DO_ENVIO, useBaixar, useEnvioDeArquivo } from "./arquivosKit";
import { contar } from "./formato";
import { Botao, Recusa } from "./medicaoKit";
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
  const [foraDoPacote, setForaDoPacote] = useState("");      // os que não são PDF, do último que se soltou
  const [nomes, setNomes] = useState<Record<Papel, string>>(SEM_NOMES);
  const [mostrar, setMostrar] = useState(false);
  const [paginas, setPaginas] = useState<PaginaAncora[] | null>(null);
  const [marcar, setMarcar] = useState<Set<number>>(new Set());
  const [desmarcar, setDesmarcar] = useState<Set<number>>(new Set());
  const leitura = useEnvioDeArquivo({ depois: "Lendo o pacote…" });
  const pdf = useBaixar();
  const [chegando, setChegando] = useState(false);     // o PDF ficou pronto no servidor e começou a chegar
  const [recusa, setRecusa] = useState("");            // a de montar e baixar; a de ler fica em `leitura.erro`
  // Ler não grava nada: na conexão que cai com o pacote entregue, não há o que conferir antes de repetir.
  const erroAoLer = leitura.erro === SEM_RESPOSTA_DO_ENVIO ? "Sem conexão com o servidor." : leitura.erro;
  // Soma quando o pacote muda e quando a página sai: a resposta de um pacote que não é mais o da tela não aparece nela.
  const versao = useRef(0);
  useEffect(() => () => { versao.current += 1; }, []);

  // Mudou arquivo ou nome: a leitura das páginas, as marcações e a recusa perdem o sentido.
  function invalidar() {
    versao.current += 1;
    setPaginas(null); setMarcar(new Set()); setDesmarcar(new Set()); setRecusa(""); leitura.esquecer();
  }
  function adicionar(novos: File[]) {
    const ehPdf = (a: File) => a.type === "application/pdf" || a.name.toLowerCase().endsWith(".pdf");
    const pdfs = novos.filter(ehPdf);
    setForaDoPacote(novos.filter(a => !ehPdf(a)).map(a => a.name).join(", "));
    if (pdfs.length === 0) return;
    setArquivos(atual => [...atual, ...pdfs]);
    invalidar();
  }
  function tirar(i: number) { setArquivos(atual => atual.filter((_, k) => k !== i)); invalidar(); }

  async function analisar() {
    const deste = versao.current;
    setRecusa("");
    let r: { paginas: PaginaAncora[] };
    try {
      r = await leitura.enviar(`${URL_BASE}/paginas`, formulario(arquivos, nomes, [], []));
    } catch { if (deste !== versao.current) leitura.esquecer(); return; }
    if (deste !== versao.current) return;
    setPaginas(r.paginas); setMarcar(new Set()); setDesmarcar(new Set());
  }
  // O pacote grande leva perto de um minuto (#1093): quem sai da página recebe o PDF, ou a recusa, na mensagem.
  function baixar() {
    const deste = versao.current, primeiro = arquivos[0].name;
    const dados = formulario(arquivos, nomes, [...marcar], [...desmarcar], mostrar);
    const nome = `${primeiro.replace(/\.pdf$/i, "")} com âncoras.pdf`;
    setRecusa(""); leitura.esquecer(); setChegando(false);
    void pdf.baixar(p => baixarArquivoForm(`${URL_BASE}/pdf`, dados, nome, x => { setChegando(true); p(x); }), {
      nome, detalhe: arquivos.length > 1 ? `${primeiro} e mais ${arquivos.length - 1}` : primeiro,
      aoFalhar: e => {
        if (deste !== versao.current) return false;
        setRecusa(comPontoFinal(mensagemDeErro(e)));
        return true;
      },
    });
  }
  /** "Tentar novamente": a falha sai da tela, e o foco vai para o botão da ação. */
  function deNovo(idDoBotao: string, agir: () => unknown) { document.getElementById(idDoBotao)?.focus(); agir(); }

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
              {foraDoPacote && <Recusa>Somente PDF: {foraDoPacote}</Recusa>}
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
            {erroAoLer && <Falha aoTentar={() => deNovo("anc-ler", analisar)}>{erroAoLer}</Falha>}
            {recusa && <Falha aoTentar={() => deNovo("anc-baixar", baixar)}><strong>Não foi possível baixar.</strong> {recusa}</Falha>}
            {avisos.map(a => <Aviso key={a} tom="alerta">{a}</Aviso>)}
            <div className="k-pilha k-pilha--linha k-pilha--3">
              <Botao id="anc-ler" tom={lidas ? "contorno" : "cheio"} ocupado={leitura.enviando} gerundio={leitura.texto} disabled={semPacote || pdf.baixando}
                onClick={() => void analisar()}>{lidas ? "Ler de novo" : "Ver as páginas com âncora"}</Botao>
              <Botao id="anc-baixar" tom={lidas ? "cheio" : "contorno"} icone="baixar" ocupado={pdf.baixando} gerundio={chegando ? pdf.texto : "Montando o PDF…"}
                disabled={semPacote || leitura.enviando} onClick={baixar}>Baixar PDF com âncoras</Botao>
            </div>
            {leitura.enviando && <BarraDoEnvio progresso={leitura.progresso} arquivos={leitura.arquivos.length} depois="Lendo o pacote…" />}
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

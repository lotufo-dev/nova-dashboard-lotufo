import { useEffect, useState } from "react";
import { api, ApiErro, baixarArquivo, mensagemDeErro } from "./api";
import { IconeKit } from "./iconesKit";
import { brl } from "./Medicoes";
import { useMensagem } from "./mensagemFlutuante";
import { Aviso, Esqueleto, Falha, Janela } from "./pecasKit";
import { fmtDataPura } from "./tempo";

// A janela do QDOP da lista de Obras (prototipo aprovado de 03/12/2026, decisao 14): a tabela no leiaute do arquivo
// oficial, para conferir antes de baixar, e o "Baixar .xlsx". As linhas sao as do arquivo (`/api/diretoria/qdop`, a
// mesma `qdop.linhas` que gera o .xlsx): todas as obras menos as rescindidas, sem os filtros da tela, na cota.

type Conferencia = { hoje: string; linhas: LinhaQdop[]; versao: string };
type LinhaQdop = {
  seq: number; contrato_id: number; obra: string | null; contratante: string; tipo: string; inicio: string | null; termino: string | null;
  vigencia: string | null; empreita: string; direito: number; pi: number; va: number; pi_va: number; reajuste_recebido: number;
  faturados: number; saldo: number; pct_recebido: number; pct_a_receber: number; status: string; localidade: string; descricao: string;
};

const data = (iso: string | null) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");
const focarAviso = (el: HTMLDivElement | null) => el?.focus();
const pct = (x: number) => `${(x * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
const reais = (c: number) => <span className={c < 0 ? "k-num k-num--negativo" : undefined}>{brl(c)}</span>;
const COLUNAS = ["Seq.", "Obra", "Contratante", "Tipo", "Início", "Término", "Vigência", "Empreita", "Direito", "PI", "VA", "PI+VA",
  "Reajuste faturado", "Faturados", "Saldo do QDOP", "% faturado", "% de saldo", "Status", "Localidade", "Descrição da obra"];
const NUM = new Set([8, 9, 10, 11, 12, 13, 14, 15, 16]);
const TOTAIS = [["pi", "PI"], ["va", "VA"], ["pi_va", "PI+VA"], ["reajuste_recebido", "Reajuste faturado"], ["faturados", "Faturados"], ["saldo", "Saldo do QDOP"]] as const;

function celulasDosTotais(s: Record<typeof TOTAIS[number][0], number>) {
  return TOTAIS.map(([k, r]) => (
    <td key={k} className="k-tabela__num">
      <span className="ob-qdop__rotulo" aria-hidden="true">{r}</span>{reais(s[k])}
    </td>
  ));
}

export default function ObrasQdop({ aoFechar }: { aoFechar: () => void }) {
  const [dados, setDados] = useState<Conferencia | null | undefined>(undefined);
  const [mudou, setMudou] = useState(false);
  const [erro, setErro] = useState("");
  const [tentativa, setTentativa] = useState(0);
  const [baixando, setBaixando] = useState(false);
  const [erroBaixar, setErroBaixar] = useState("");
  const mensagem = useMensagem();

  useEffect(() => {
    let vivo = true;
    api<Conferencia>("/api/diretoria/qdop").then(d => { if (vivo) setDados(d); })
      .catch(e => { if (vivo) { setDados(null); setErro(mensagemDeErro(e)); } });
    return () => { vivo = false; };
  }, [tentativa]);

  const baixar = () => {
    if (!dados?.versao || baixando) return;
    setBaixando(true); setErroBaixar("");
    const nome = `GL.SGI.FRP.DE.250 - QDOP - ${dados.hoje}.xlsx`;
    baixarArquivo(`/api/diretoria/qdop.xlsx?versao=${encodeURIComponent(dados.versao)}`, nome)
      .then(() => { setMudou(false); mensagem({ titulo: `Baixado: ${nome}` }); })
      .catch(e => {
        if (e instanceof ApiErro && e.status === 409) {
          setMudou(true); setDados(undefined); setTentativa(n => n + 1);
        } else setErroBaixar(mensagemDeErro(e));
      })
      .finally(() => setBaixando(false));
  };

  const L = dados?.linhas ?? [];
  const soma = (f: (l: LinhaQdop) => boolean) => Object.fromEntries(TOTAIS.map(([k]) => [k, L.filter(f).reduce((s, l) => s + l[k], 0)])) as Record<typeof TOTAIS[number][0], number>;
  const grupos = [["Própria", soma(l => l.empreita === "PRÓPRIA")], ["Consórcio", soma(l => l.empreita === "CONSÓRCIO")], ["Total", soma(() => true)]] as const;
  const pe = (
    <>
      <button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Fechar</button>
      <button type="button" className="k-botao k-botao--cheio" onClick={baixar} disabled={baixando || !dados?.versao} aria-busy={baixando || undefined}>
        <IconeKit nome="baixar" />{baixando ? "Baixando…" : "Baixar .xlsx"}
      </button>
    </>
  );
  return (
    <Janela titulo="QDOP · Quadro Demonstrativo de Obras e Projetos" largura="tela-cheia" aoFechar={aoFechar} pe={pe} className="ob-qdop"
      texto={`GL.SGI.FRP.DE.250${dados ? ` · posição de ${data(dados.hoje)} · ${L.length} ${L.length === 1 ? "obra" : "obras"}` : ""} · na participação da Lotufo`}>
      <div className="k-pilha k-pilha--4">
        <Aviso tom="info" titulo="O QDOP inclui todas as obras, exceto as rescindidas, e não considera os filtros da tela.">
          O saldo do QDOP desconta do PI+VA apenas a execução e o projeto faturados. O PI+VA inclui os aditivos de reajuste.
          Por isso, pode sobrar saldo mesmo após a execução e o pagamento integrais.
          As colunas de recebimento do Excel indicam faturamento, mesmo sem pagamento.
        </Aviso>
        {mudou && dados && (
          <div tabIndex={-1} ref={focarAviso}>
            <Aviso tom="alerta" papel="alert">O QDOP mudou. Confira os dados atualizados antes de baixar novamente.</Aviso>
          </div>
        )}
        {erroBaixar && <Falha titulo="Não foi possível baixar o .xlsx." aoTentar={baixar}>{erroBaixar}</Falha>}
        {dados === null ? (
          <Falha titulo="Não foi possível gerar a conferência" aoTentar={() => { setDados(undefined); setTentativa(n => n + 1); }}>
            {erro}
          </Falha>
        ) : (
          <>
            {dados && (
              <section className="k-cartao k-cartao--sem-recuo ob-qdop__totais">
                <div className="k-cartao__rolagem">
                  <table className="k-tabela k-tabela--compacta" aria-label="Totais do arquivo">
                    <thead className="k-tabela__cabeca"><tr><th scope="col">Totais</th>{TOTAIS.map(([, r]) => <th key={r} scope="col" className="k-tabela__num">{r}</th>)}</tr></thead>
                    <tbody>{grupos.slice(0, 2).map(([g, s]) => (
                      <tr key={g} className="k-tabela__linha"><th scope="row">{g}</th>{celulasDosTotais(s)}</tr>
                    ))}</tbody>
                    <tfoot className="k-tabela__pe"><tr><th scope="row">Total</th>{celulasDosTotais(grupos[2][1])}</tr></tfoot>
                  </table>
                </div>
              </section>
            )}
            <section className="k-cartao k-cartao--sem-recuo">
              <div className="k-cartao__rolagem k-cartao__rolagem--limite ob-qdop__rolagem" tabIndex={0} aria-label="Linhas do QDOP">
                <table className="k-tabela k-tabela--compacta k-tabela--presa ob-qdop__tabela" aria-busy={dados === undefined || undefined}>
                  <thead className="k-tabela__cabeca"><tr>{COLUNAS.map((c, i) => (
                    <th key={c} scope="col" className={[i === 0 ? "ob-fixa1" : i === 1 ? "ob-fixa2" : "", NUM.has(i) ? "k-tabela__num" : ""].filter(Boolean).join(" ") || undefined}>{c}</th>
                  ))}</tr></thead>
                  <tbody>
                    {dados === undefined && Array.from({ length: 6 }, (_, i) => (
                      <tr key={i} className="k-tabela__linha">{COLUNAS.map((c, j) => <td key={c} className={j === 0 ? "ob-fixa1" : j === 1 ? "ob-fixa2" : undefined}><Esqueleto forma={j === 1 ? "medio" : "curto"} /></td>)}</tr>
                    ))}
                    {L.map(l => (
                      <tr key={l.contrato_id} className="k-tabela__linha">
                        <td className="ob-fixa1 k-num">{l.seq}</td>
                        <td className="ob-fixa2">{l.obra ?? "—"}</td>
                        <td>{l.contratante}</td><td>{l.tipo}</td>
                        <td className="k-num">{data(l.inicio)}</td><td className="k-num">{data(l.termino)}</td><td className="k-num">{data(l.vigencia)}</td>
                        <td>{l.empreita}</td>
                        <td className="k-tabela__num">{pct(l.direito)}</td>
                        <td className="k-tabela__num">{brl(l.pi)}</td><td className="k-tabela__num">{brl(l.va)}</td><td className="k-tabela__num">{brl(l.pi_va)}</td>
                        <td className="k-tabela__num">{brl(l.reajuste_recebido)}</td><td className="k-tabela__num">{brl(l.faturados)}</td>
                        <td className="k-tabela__num">{reais(l.saldo)}</td>
                        <td className="k-tabela__num">{pct(l.pct_recebido)}</td><td className="k-tabela__num">{pct(l.pct_a_receber)}</td>
                        <td>{l.status}</td><td>{l.localidade}</td><td>{l.descricao}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </Janela>
  );
}

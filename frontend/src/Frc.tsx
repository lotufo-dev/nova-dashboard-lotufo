import { useCallback, useEffect, useState } from "react";
import { api, ApiErro, apiForm, mensagemDeErro } from "./api";
import { Baixar } from "./arquivosKit";
import { brl } from "./formato";
import { motivoLeitura } from "./Notas";
import type { AoMudar } from "./MedicaoAtos";
import { fmtDataPura } from "./tempo";
import { useMensagem } from "./mensagemFlutuante";
import { Aviso, Falha, Selo } from "./pecasKit";
import { Arquivo, Bloco, Botao, CaixaForm, Campo, LinhaLista, Nota, Recusa, Soltar, Traco } from "./medicaoKit";

// FRC (Fatura de Recebimento de Consorcio) gerada pela dashboard (2026-10-09), no passo Notas de obra de consorcio, no kit
// (prototipo aprovado em 03/12/2026, final-kit/passos.js pNotasConsorcio): o cartao "Fatura do consórcio" com o que falta
// para ela (as notas das consorciadas, gerada, assinada), as notas das consorciadas lidas do CONTEUDO do PDF e o numero
// para gerar, baixar PDF e planilha. Gera sozinha quando a ultima nota chega; sai sem assinatura: a assinada (DocuSign)
// e' anexada no envio das notas, e aqui so' ganha o marco. As regras moram no servidor.

type Item = {
  chave: string; empresa: string; municipio: string; esperado_centavos: number; situacao: "anexada" | "falta";
  documento_id: number | null; nome: string | null; numero: string | null; problema: string | null;
  valores: { bruto: number; inss: number; irrf: number; iss: number; retencoes: number; liquido: number } | null;
};
export type SituacaoFrc = {
  disponivel: boolean; consorcio: string | null; motivo: string | null; itens?: Item[];
  nao_lidas?: { documento_id: number; nome: string; motivo: string | null }[];
  sobras?: { documento_id: number; nome: string; numero: string; empresa: string; mesma_nota?: boolean }[];
  completa?: boolean; bloqueio?: string | null; ultima?: number; sugerido?: number; assinada?: boolean;
  frc?: { numero: number; data_geracao: string; gerada_em: string; gerada_por: string | null; bruto_centavos: number;
          liquido_centavos: number; desatualizada: boolean } | null;
  /** na resposta do Gerar: nada mudou desde a FRC assinada, que continua valendo */
  mantida?: boolean;
};

const MOTIVO: Record<string, string> = {
  "sem-texto": "o PDF não tem texto", "leiaute-desconhecido": "leiaute de nota não reconhecido",
  "sem-numero": "nota sem número (rascunho?)",
};

export function FrcConsorcio({ medicaoId, podeEditar, versao, aoMudar, aoLer, semSoltar = false }: {
  medicaoId: number; podeEditar: boolean; versao: number; aoMudar: AoMudar;
  aoLer?: (s: SituacaoFrc) => void;
  /** o passo Notas ja' tem a area de soltar das notas (a mesma rota): a da FRC nao se repete */
  semSoltar?: boolean;
}) {
  const mensagem = useMensagem();
  const [s, setS] = useState<SituacaoFrc | null>(null);
  const [numero, setNumero] = useState("");
  const [erroCarga, setErroCarga] = useState("");
  const [recusa, setRecusa] = useState("");
  const [ocupado, setOcupado] = useState<"gerar" | "anexo" | null>(null);
  const [lendo, setLendo] = useState<string[]>([]);

  const carregar = useCallback(async () => {
    const r = await api<SituacaoFrc>(`/api/medicoes/${medicaoId}/frc`);
    setS(r); setNumero(r.sugerido ? String(r.sugerido) : ""); setErroCarga("");
    aoLer?.(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medicaoId]);
  useEffect(() => { carregar().catch(e => setErroCarga(mensagemDeErro(e))); }, [carregar, versao]);

  if (!s) return erroCarga ? <Falha aoTentar={() => void carregar().catch(e => setErroCarga(mensagemDeErro(e)))}>{erroCarga}</Falha> : null;
  if (!s.disponivel) return s.motivo ? <Aviso tom="info" linha>{`FRC do ${s.consorcio}: ${s.motivo}.`}</Aviso> : null;

  const itens = s.itens ?? [];

  async function anexar(arquivos: File[]) {
    const pdfs = arquivos.filter(f => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (pdfs.length === 0 || ocupado) return;
    setOcupado("anexo"); setRecusa(""); setLendo(pdfs.map(f => f.name));
    try {
      let gerada: number | null = null;
      for (const f of pdfs) {
        const fd = new FormData();
        fd.append("arquivo", f);
        fd.append("tipo_doc", "nfs");
        const r = await apiForm<{ frc_gerada: number | null }>(`/api/medicoes/${medicaoId}/notas`, fd);
        gerada = r.frc_gerada ?? gerada;
        setLendo(l => l.slice(1));
      }
      if (gerada) mensagem({ titulo: `FRC nº ${gerada} gerada.`, texto: "Todas as notas das consorciadas chegaram." });
      await carregar();
      aoMudar();
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setOcupado(null); setLendo([]); }
  }

  async function gerar() {
    setOcupado("gerar"); setRecusa("");
    try {
      const r = await api<SituacaoFrc>(`/api/medicoes/${medicaoId}/frc`, { method: "POST", body: JSON.stringify({ numero: Number(numero) }) });
      setS(r); setNumero(String(r.sugerido ?? numero)); aoLer?.(r);
      mensagem(r.mantida ? { titulo: `Nada mudou na FRC nº ${r.frc?.numero}.`, texto: "A assinada continua valendo." }
        : { titulo: `FRC nº ${r.frc?.numero} gerada.` });
      aoMudar();
    } catch (e) { setRecusa(mensagemDeErro(e)); } finally { setOcupado(null); }
  }

  // issue #169: a FRC que mudou depois de a tela carregar (409: as notas; 404: saiu) e' recusada pelo servidor: a mensagem diz
  // o motivo e a tela rele. A rede que cai nao muda a FRC: nada mais se le
  const aoFalharBaixar = (e: unknown) => {
    if (!(e instanceof ApiErro) || (e.status !== 409 && e.status !== 404)) return;
    void carregar().catch(() => undefined);
    aoMudar({ gravou: false });
  };

  const numeroOk = /^\d{1,5}$/.test(numero) && Number(numero) > 0;
  const anexadas = itens.filter(i => i.situacao === "anexada" && !i.problema).length;
  const empresas = new Set(itens.map(i => i.empresa)).size;
  const gerada = !!s.frc && !s.frc.desatualizada;
  const selo = s.frc?.desatualizada ? <Selo pequeno tom="alerta">desatualizada</Selo>
    : s.assinada ? <Selo pequeno tom="bom">assinada</Selo> : s.frc ? <Selo pequeno tom="bom">gerada</Selo> : null;
  const sub = s.frc ? (
    <>FRC nº <span className="k-num">{String(s.frc.numero).padStart(5, "0")}</span> gerada em {fmtDataPura(s.frc.data_geracao)}
      {s.frc.gerada_por ? ` por ${s.frc.gerada_por}` : ""} · bruto <span className="k-num">{brl(s.frc.bruto_centavos)}</span>
      {" "}· líquido <span className="k-num">{brl(s.frc.liquido_centavos)}</span></>
  ) : s.consorcio;
  const arquivo = (formato: "pdf" | "xlsx", rotulo: string) => (
    <Baixar icone href={`/api/medicoes/${medicaoId}/frc/${formato}`} nome={`FRC ${s.frc?.numero}.${formato}`} aoFalhar={aoFalharBaixar}>{rotulo}</Baixar>
  );
  const arquivos = gerada && <>{arquivo("pdf", "Baixar PDF")}{arquivo("xlsx", "Baixar planilha")}</>;

  return (
    <div className="k-pilha k-pilha--4">
      <CaixaForm titulo="Fatura do consórcio" sub={sub} lado={selo}>
        <ul className="k-lista k-lista--compacta k-lista--sem-fio" aria-label="Situação da fatura">
          {itens.length > 0 && (
            <LinhaLista icone={anexadas === itens.length ? "feito" : "relogio"}
              titulo={<>{empresas === 1 ? "Notas da consorciada" : `Notas das ${empresas} consorciadas`} <strong>{anexadas} de {itens.length}</strong></>} />
          )}
          <LinhaLista icone={gerada ? "feito" : "relogio"} titulo={<>FRC gerada<span className="k-so-leitor">{gerada ? ": feito" : ": falta"}</span></>} />
          <LinhaLista icone={s.assinada ? "feito" : "relogio"} titulo={<>FRC assinada<span className="k-so-leitor">{s.assinada ? ": feito" : ": falta"}</span></>} />
        </ul>
        {s.frc?.desatualizada && <Aviso tom="alerta">As notas foram alteradas depois desta FRC: gere novamente.</Aviso>}
        {(itens.length > 0 || (s.nao_lidas ?? []).length > 0 || (s.sobras ?? []).length > 0) && (
          <div className="k-cartao k-cartao--sem-recuo">
            <div className="k-cartao__rolagem">
              <table className="k-tabela k-tabela--compacta k-tabela--blocos" aria-label="Notas das consorciadas">
                <thead className="k-tabela__cabeca">
                  <tr><th scope="col">Consorciada · município</th><th scope="col">Nota</th><th scope="col" className="k-tabela__num">Valor</th>
                    <th scope="col"><span className="k-so-leitor">Situação</span></th></tr>
                </thead>
                <tbody>
                  {itens.map(i => {
                    const ok = i.situacao === "anexada" && !i.problema;
                    return (
                      <tr key={i.chave} className="k-tabela__linha">
                        <th scope="row"><span className="k-tabela__titulo">{i.empresa}</span><span className="k-tabela__sub">{i.municipio}</span></th>
                        <td data-rotulo="Nota">{i.situacao === "anexada" ? `Nota ${i.numero}` : <Traco />}</td>
                        <td className="k-tabela__num" data-rotulo="Valor">{brl(i.valores ? i.valores.bruto : i.esperado_centavos)}</td>
                        <td data-rotulo="Situação">{ok ? null
                          : i.problema ? <Selo pequeno tom="alerta">{i.problema}</Selo> : <Selo pequeno tom="alerta">aguardando</Selo>}</td>
                      </tr>
                    );
                  })}
                  {(s.sobras ?? []).map(d => (
                    <tr key={`s${d.documento_id}`} className="k-tabela__linha k-tabela__linha--cancelada">
                      <th scope="row"><span className="k-tabela__titulo">{d.empresa}</span></th>
                      <td data-rotulo="Nota">Nota {d.numero}</td>
                      <td className="k-tabela__num" data-rotulo="Valor"><Traco /></td>
                      <td data-rotulo="Situação"><Selo pequeno tom="neutro">{d.mesma_nota ? "outra impressão da mesma nota" : "não corresponde a nenhuma nota esperada"}</Selo></td>
                    </tr>
                  ))}
                  {(s.nao_lidas ?? []).map(d => (
                    <tr key={`n${d.documento_id}`} className="k-tabela__linha k-tabela__linha--cancelada">
                      <th scope="row"><span className="k-tabela__titulo">{d.nome}</span></th>
                      <td data-rotulo="Nota"><Traco /></td>
                      <td className="k-tabela__num" data-rotulo="Valor"><Traco /></td>
                      <td data-rotulo="Situação"><Selo pequeno tom="neutro">{`não conta: ${MOTIVO[d.motivo ?? ""] ?? (d.motivo ? motivoLeitura(d.motivo) : "não foi possível ler")}`}</Selo></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {s.bloqueio && <Nota>{s.bloqueio}</Nota>}
        {podeEditar ? (
          <div className="k-pilha k-pilha--linha k-pilha--separada k-pilha--3 medicao-campo-com-botao">
            <Campo rotulo="Número da FRC" id={`frc-numero-${medicaoId}`} ajuda={s.sugerido && numero === String(s.sugerido) ? "sugerido" : undefined}>
              <input id={`frc-numero-${medicaoId}`} name="numero_frc" className="k-campo__entrada k-num" inputMode="numeric" autoComplete="off"
                spellCheck={false} value={numero} disabled={ocupado !== null}
                onChange={ev => setNumero(ev.target.value.replace(/\D/g, "").slice(0, 5))} />
            </Campo>
            <div className="k-botao-lista">
              {arquivos}
              <Botao tom={gerada ? "contorno" : "cheio"} ocupado={ocupado === "gerar"} disabled={!!s.bloqueio || !numeroOk || ocupado === "anexo"}
                onClick={() => void gerar()}>{s.frc ? "Gerar novamente" : "Gerar a FRC"}</Botao>
            </div>
          </div>
        ) : arquivos ? <div className="k-botao-lista">{arquivos}</div> : null}
        {recusa && <Recusa>{recusa}</Recusa>}
      </CaixaForm>
      {podeEditar && !semSoltar && (
        <Bloco>
          <p className="k-texto k-texto-fraco">O RM importa a nota da Lotufo automaticamente. As das consorciadas entram pelo PDF.</p>
          {lendo.length > 0 ? (
            <div className="k-pilha k-pilha--2" role="status">
              {lendo.map((nome, i) => <Arquivo key={`${nome}-${i}`} nome={nome} detalhe={i === 0 ? "Lendo…" : "Na fila"} estado="enviando" />)}
            </div>
          ) : (
            <Soltar texto="Arraste os PDFs das notas" varios aceitar=".pdf,application/pdf" aoEscolher={a => void anexar(a)} />
          )}
        </Bloco>
      )}
    </div>
  );
}

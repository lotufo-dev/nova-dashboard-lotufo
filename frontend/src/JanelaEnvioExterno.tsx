import { useState } from "react";
import { apiForm, mensagemDeErro } from "./api";
import type { Pleito } from "./FluxoOficio";
import { IconeKit } from "./iconesKit";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { Aviso, Campo, Escolha, Janela, Soltar } from "./pecasKit";
import { diaLocal, fmtDataPura } from "./tempo";

export const ROTULO_MEIO: Record<string, string> = { email: "e-mail", protocolo: "protocolo no órgão", siga_sei: "SIGA/SEI" };

/** Registrar envio externo do oficio (decisao 7, docs/adr/0027), nos Pedidos e cartas e no Reajuste: a carta que saiu por
 *  fora do sistema. Nenhum e-mail sai. */
export function JanelaEnvioExterno({ p, hoje, aoFechar, aoGravar }: {
  p: Pleito; hoje: string; aoFechar: () => void; aoGravar: (texto: string) => void;
}) {
  const [dia, setDia] = useState(hoje);
  const [meio, setMeio] = useState<string | null>(null);
  const [protocolo, setProtocolo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [erro, setErro] = useState("");
  const [gravando, setGravando] = useState(false);
  // a carta protocolada antes de existir na dashboard (issue #1082): a data real entra, com a justificativa
  const criado = p.criado_em ? diaLocal(p.criado_em) : null;
  const antes = !!dia && !!criado && dia < criado;
  const justificativaCurta = antes && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const pronto = !!dia && dia <= hoje && !!meio && !justificativaCurta;
  async function gravar() {
    if (!pronto || gravando) return;
    setGravando(true); setErro("");
    const f = new FormData();
    f.append("data", dia); f.append("meio", meio as string);
    if (protocolo.trim()) f.append("protocolo", protocolo.trim());
    if (antes) f.append("justificativa", justificativa.trim());
    if (arquivo) f.append("arquivo", arquivo);
    try {
      await apiForm(`/api/pleitos/${p.id}/envio-externo`, f);
      aoGravar(`Envio externo do ${p.numero_oficio ?? "ofício"} registrado em ${fmtDataPura(dia)} (${ROTULO_MEIO[meio as string]}). Nenhum e-mail saiu do sistema.`);
    } catch (e) { setErro(mensagemDeErro(e)); setGravando(false); }
  }
  return (
    <Janela titulo="Registrar envio externo" largura="media" formulario aoFechar={aoFechar}
      texto={`${p.rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}: a carta já foi enviada por fora do sistema. O pedido passa a enviado e nenhum e-mail sai.`}
      pe={<>
        <button type="button" className="k-botao k-botao--contorno" onClick={aoFechar}>Cancelar</button>
        <button type="button" className="k-botao k-botao--cheio" disabled={!pronto || gravando} aria-busy={gravando || undefined} onClick={() => void gravar()}>Registrar envio</button>
      </>}>
      <div className="k-pilha k-pilha--4">
        {erro && <Aviso tom="ruim" linha papel="alert">{erro}</Aviso>}
        <Campo rotulo="Data do envio" variante="data" erro={dia > hoje ? "A data do envio não pode ser futura." : undefined}>
          <input type="date" max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
        </Campo>
        {antes && criado && (
          <Campo rotulo="Justificativa" variante="area"
            ajuda={`A data é anterior à criação do ofício na dashboard (${fmtDataPura(criado)}). Diga por quê, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`}>
            <textarea name="justificativa" maxLength={500} value={justificativa}
              placeholder="Ex.: carta protocolada no SIGA antes de ser criada na dashboard…" onChange={ev => setJustificativa(ev.target.value)} />
          </Campo>
        )}
        <Escolha legenda="Meio" nome="meio-envio-externo" valor={meio} aoMudar={setMeio} arranjo="fileira"
          opcoes={[{ valor: "email", texto: "E-mail" }, { valor: "protocolo", texto: "Protocolo no órgão" }, { valor: "siga_sei", texto: "SIGA/SEI" }]} />
        <Campo rotulo="Nº do protocolo" opcional ajuda="O número que o órgão deu ao receber, se houver.">
          <input type="text" name="protocolo" autoComplete="off" spellCheck={false} maxLength={80} value={protocolo} onChange={ev => setProtocolo(ev.target.value)} />
        </Campo>
        {arquivo ? (
          <div className="k-anexo-arquivo">
            <span className="k-anexo-arquivo__icone"><IconeKit nome="arquivo" /></span>
            <span className="k-anexo-arquivo__texto"><span className="k-anexo-arquivo__nome">{arquivo.name}</span></span>
            <span className="k-anexo-arquivo__acoes"><button type="button" className="k-link" onClick={() => setArquivo(null)}>Remover</button></span>
          </div>
        ) : <Soltar rotulo="PDF da carta enviada (opcional)" variante="linha" texto="Solte aqui o PDF enviado ou clique para escolher (opcional)" aoEscolher={l => setArquivo(l[0] ?? null)} />}
      </div>
    </Janela>
  );
}

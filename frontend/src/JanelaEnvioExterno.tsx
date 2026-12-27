import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { BarraDoEnvio, useEnvioDeArquivo } from "./arquivosKit";
import type { Pleito } from "./FluxoOficio";
import { IconeKit } from "./iconesKit";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { Botao } from "./medicaoKit";
import type { Mensagem } from "./mensagemFlutuante";
import type { PleitoObra } from "./ObraPrazos";
import { Aviso, Campo, Escolha, Janela, Soltar, Trava } from "./pecasKit";
import { mesmoArquivo, mesmoTexto } from "./pedidoConferido";
import { useRascunho } from "./rascunho";
import { diaLocal, fmtDataPura } from "./tempo";

export const ROTULO_MEIO: Record<string, string> = { email: "e-mail", protocolo: "protocolo no órgão", siga_sei: "SIGA/SEI" };

/** O fim de cada janela: a mensagem do que ficou registrado. `naTela`: a janela ainda esta' aberta. */
export type AoGravar = (feito: Mensagem, naTela: boolean) => void;
/** As frases do botao: "Enviando…" sem arquivo nenhum faria pensar em e-mail, e das janelas de registro nenhum sai. */
export const REGISTRANDO = { antes: "Registrando…", depois: "Registrando…" };

/** A recusa no fim do corpo da janela, junto dos botoes. O corpo rola e quem clicou pode estar no alto dele: ela vem a' vista. */
export function FimDaJanela({ motivo }: { motivo: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (motivo) ref.current?.scrollIntoView?.({ block: "nearest" }); }, [motivo]);
  return motivo ? <div ref={ref}><Aviso tom="ruim" linha papel="alert">{motivo}</Aviso></div> : null;
}

/** Registrar envio externo do oficio (decisao 7, docs/adr/0027), nos Pedidos e cartas e no Reajuste: a carta que saiu por
 *  fora do sistema. Nenhum e-mail sai. */
export function JanelaEnvioExterno({ p, hoje, aoFechar, aoGravar }: {
  p: Pleito; hoje: string; aoFechar: () => void; aoGravar: AoGravar;
}) {
  const [dia, setDia] = useState(hoje);
  const [meio, setMeio] = useState<string | null>(null);
  const [protocolo, setProtocolo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [justificativa, setJustificativa] = useState("");
  useRascunho(!!arquivo);
  const envio = useEnvioDeArquivo({ ...REGISTRANDO, oQue: `o envio externo do ofício${p.numero_oficio ? ` ${p.numero_oficio}` : ""}` });
  // a carta protocolada antes de existir na dashboard (issue #1082): a data real entra, com a justificativa
  const criado = p.criado_em ? diaLocal(p.criado_em) : null;
  const antes = !!dia && !!criado && dia < criado;
  const justificativaCurta = antes && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const pronto = !!dia && dia <= hoje && !!meio && !justificativaCurta;
  async function gravar() {
    if (!pronto) return;
    const f = new FormData();
    f.append("data", dia); f.append("meio", meio as string);
    if (protocolo.trim()) f.append("protocolo", protocolo.trim());
    if (antes) f.append("justificativa", justificativa.trim());
    if (arquivo) f.append("arquivo", arquivo);
    const entrou = async () => {
      const x = await api<PleitoObra>(`/api/pleitos/${p.id}`);
      return x.situacao === "enviado" && x.enviado_em?.slice(0, 10) === dia && x.envio_externo_meio === meio
        && mesmoTexto(protocolo, x.envio_externo_protocolo) && mesmoTexto(antes ? justificativa : "", x.envio_justificativa)
        && await mesmoArquivo(arquivo, { sha256: x.envio_externo_sha256 ?? null }) ? x : null;
    };
    await envio.enviar(`/api/pleitos/${p.id}/envio-externo`, f, entrou, { formulario: true, feito: (_x, naTela) => aoGravar({
      titulo: "Envio externo registrado.",
      texto: `${p.numero_oficio ?? "Ofício sem número"}, em ${fmtDataPura(dia)} (${ROTULO_MEIO[meio as string]}). Nenhum e-mail saiu do sistema.` }, naTela),
    }).catch(() => {});       // o motivo esta' em envio.erro
  }
  return (
    <Janela titulo="Registrar envio externo" largura="media" formulario presa={envio.enviando} aoFechar={aoFechar}
      texto={`${p.rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}: a carta já foi enviada por fora do sistema. O pedido passa a enviado e nenhum e-mail sai.`}
      pe={<>
        <Botao onClick={aoFechar} disabled={envio.enviando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={envio.enviando} gerundio={envio.texto} disabled={!pronto} onClick={() => void gravar()}>Registrar envio</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <Trava fechada={envio.enviando}>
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
        </Trava>
        <BarraDoEnvio envio={envio} depois="Arquivo enviado. Registrando…" />
        <FimDaJanela motivo={envio.erro} />
      </div>
    </Janela>
  );
}

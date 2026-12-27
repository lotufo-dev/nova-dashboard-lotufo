import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiErro } from "./api";
import { BarraDoEnvio, SEM_RESPOSTA_DO_ENVIO, useEnvioDeArquivo } from "./arquivosKit";
import type { Pleito } from "./FluxoOficio";
import { IconeKit } from "./iconesKit";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { Botao } from "./medicaoKit";
import type { Mensagem } from "./mensagemFlutuante";
import { Aviso, Campo, Escolha, Janela, Soltar } from "./pecasKit";
import { anoImpossivel, DATA_MINIMA, diaLocal, fmtDataPura } from "./tempo";

export const ROTULO_MEIO: Record<string, string> = { email: "e-mail", protocolo: "protocolo no órgão", siga_sei: "SIGA/SEI" };

/** As frases do botao: "Enviando…" sem arquivo nenhum faria pensar em e-mail, e das janelas de registro nenhum sai. */
export const REGISTRANDO = { antes: "Registrando…", depois: "Registrando…" };
/** A conexao que cai com tudo entregue: o registro pode ter entrado, e repetir o faria duas vezes. A frase do kit fala do
 *  arquivo; sem arquivo, fala do registro. `onde`: a lista que diz se ele entrou. */
export const semResposta = (e: unknown) => e instanceof ApiErro && e.message === SEM_RESPOSTA_DO_ENVIO;
export const motivoDaRecusa = (erro: string, arquivo: File | null, onde = "Pedidos e cartas") => (erro === SEM_RESPOSTA_DO_ENVIO && !arquivo
  ? `A resposta do servidor não chegou. Confira em ${onde} se o registro entrou antes de repetir.` : erro);

/** O que falta num formulario de registro, pelo `name` do campo, na ordem da tela. */
export type Faltas = Record<string, string | undefined>;
/** O botao de registrar fica ligado (issue #11): o clique leva ao primeiro campo que falta, que pode estar fora da vista, e a
 *  frase aparece nele. Devolve se faltava algo. */
export function irAoQueFalta(faltas: Faltas): boolean {
  const nome = Object.keys(faltas).find(k => faltas[k]);
  if (!nome) return false;
  const campo = document.querySelector<HTMLElement>(`.k-janela__corpo [name="${nome}"]`);
  campo?.focus();
  campo?.scrollIntoView?.({ block: "center" });
  return true;
}
/** O que falta na data de um registro do que ja' aconteceu. A data errada se diz na hora; a vazia, depois do clique. */
export const faltaNaData = (dia: string, hoje: string, vazia: string, futura: string) => (!dia ? vazia : dia > hoje ? futura : anoImpossivel(dia));
export const SEM_MEIO = "Escolha por onde a carta foi enviada.";

/** O fim do corpo da janela, junto dos botoes: a barra do arquivo que sobe (`children`) e a recusa. O corpo rola e quem
 *  clicou pode estar no alto dele: o que aparece aqui vem a' vista. */
export function FimDaJanela({ motivo, children }: { motivo: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const comBarra = !!children;
  useEffect(() => { if (comBarra || motivo) ref.current?.scrollIntoView?.({ block: "nearest" }); }, [comBarra, motivo]);
  if (!comBarra && !motivo) return null;
  return <div ref={ref}>{children}{motivo && <Aviso tom="ruim" linha papel="alert">{motivo}</Aviso>}</div>;
}

/** Registrar envio externo do oficio (decisao 7, docs/adr/0027), nos Pedidos e cartas e no Reajuste: a carta que saiu por
 *  fora do sistema. Nenhum e-mail sai. `aoReler`: a resposta se perdeu no caminho, e so' a lista de tras diz se o registro
 *  entrou. */
export function JanelaEnvioExterno({ p, hoje, aoFechar, aoGravar, aoReler }: {
  p: Pleito; hoje: string; aoFechar: () => void; aoGravar: (feito: Mensagem) => void; aoReler?: () => void;
}) {
  const [dia, setDia] = useState(hoje);
  const [meio, setMeio] = useState<string | null>(null);
  const [protocolo, setProtocolo] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const envio = useEnvioDeArquivo(REGISTRANDO);
  // a carta protocolada antes de existir na dashboard (issue #1082): a data real entra, com a justificativa
  const criado = p.criado_em ? diaLocal(p.criado_em) : null;
  const antes = !!dia && !anoImpossivel(dia) && !!criado && dia < criado;
  const justificativaCurta = antes && justificativa.trim().length < MIN_JUSTIFICATIVA;
  const [tentou, setTentou] = useState(false);
  const faltas = { data: faltaNaData(dia, hoje, "Informe a data do envio.", "A data do envio não pode ser futura."),
    justificativa: justificativaCurta ? `Escreva a justificativa, com pelo menos ${MIN_JUSTIFICATIVA} caracteres.` : undefined,
    "meio-envio-externo": meio ? undefined : SEM_MEIO };
  async function gravar() {
    setTentou(true);
    if (irAoQueFalta(faltas)) return;
    const f = new FormData();
    f.append("data", dia); f.append("meio", meio as string);
    if (protocolo.trim()) f.append("protocolo", protocolo.trim());
    if (antes) f.append("justificativa", justificativa.trim());
    if (arquivo) f.append("arquivo", arquivo);
    try { await envio.enviar(`/api/pleitos/${p.id}/envio-externo`, f); } catch (e) { if (semResposta(e)) aoReler?.(); return; }
    aoGravar({ titulo: "Envio externo registrado.",
      texto: `${p.numero_oficio ?? "Ofício sem número"}, em ${fmtDataPura(dia)} (${ROTULO_MEIO[meio as string]}). Nenhum e-mail saiu do sistema.` });
  }
  return (
    <Janela titulo="Registrar envio externo" largura="media" formulario aoFechar={() => { if (!envio.enviando) aoFechar(); }}
      texto={`${p.rotulo}${p.numero_oficio ? ` · ${p.numero_oficio}` : ""}: a carta já foi enviada por fora do sistema. O pedido passa a enviado e nenhum e-mail sai.`}
      pe={<>
        <Botao onClick={aoFechar} disabled={envio.enviando}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={envio.enviando} gerundio={envio.texto} onClick={() => void gravar()}>Registrar envio</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        <fieldset className="k-form__trava" disabled={envio.enviando}>
          <Campo rotulo="Data do envio" variante="data" erro={tentou || dia ? faltas.data : undefined}>
            <input type="date" name="data" min={DATA_MINIMA} max={hoje} value={dia} onChange={ev => setDia(ev.target.value)} />
          </Campo>
          {antes && criado && (
            <Campo rotulo="Justificativa" variante="area" erro={tentou ? faltas.justificativa : undefined}
              ajuda={`A data é anterior à criação do ofício na dashboard (${fmtDataPura(criado)}). Diga por quê, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`}>
              <textarea name="justificativa" maxLength={500} value={justificativa}
                placeholder="Ex.: carta protocolada no SIGA antes de ser criada na dashboard…" onChange={ev => setJustificativa(ev.target.value)} />
            </Campo>
          )}
          <Escolha legenda="Meio" nome="meio-envio-externo" valor={meio} aoMudar={setMeio} arranjo="fileira" erro={tentou ? faltas["meio-envio-externo"] : undefined}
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
        </fieldset>
        <FimDaJanela motivo={motivoDaRecusa(envio.erro, arquivo, p.tipo === "reajuste" ? "Reajuste" : undefined)}>
          {envio.enviando && arquivo && <BarraDoEnvio progresso={envio.progresso} arquivos={1} depois="Arquivo enviado. Registrando…" />}
        </FimDaJanela>
      </div>
    </Janela>
  );
}

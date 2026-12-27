import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, apiForm, comPontoFinal, mensagemDeErro } from "./api";
import { BarraDoEnvio, SEM_RESPOSTA_DO_ENVIO, useEnvioDeArquivo } from "./arquivosKit";
import CampoValor from "./CampoValor";
import { useFocoNaCaixa } from "./foco";
import { brl, fmtTamanho } from "./formato";
import { Girador, IconeKit } from "./iconesKit";
import { APROVADO_NEGATIVO, descontaNaNota, diferencaDoAprovado, EXCECOES, inicioDoPeriodo, tituloMedicao } from "./medicao";
import { brlCampo, type Agir } from "./MedicaoAtos";
import { JanelaAncoras, type BaseJanela } from "./MedicaoJanelas";
import {
  Arquivo, Botao, BotaoLink, CaixaForm, Campo, CampoRotulo, EsperaLeitura, FeitoEm, Grade, LadoRodape, MensagemCampo, Nota,
  Recusa, Rodape, Soltar, Tirar, TotalVivo, Traco,
} from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { useMensagem } from "./mensagemFlutuante";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Janela, Selo } from "./pecasKit";
import { anoImpossivel, DATA_MINIMA, fmtDataPura, hojeLocal } from "./tempo";
import { coladoRecusado } from "./valorColado";

// O boletim do orgao na pagina da medicao refeita no kit (prototipo aprovado em 03/12/2026, final-kit/passos.js: pAnalise,
// perguntaDif, totalVivo e pAnaliseMtpar; janelas.js: "boletim"). O formulario mora no passo Analise do orgao (caixa
// "Boletim") e, na obra sem esse passo, na janela do Mais acoes; o mesmo formulario serve as duas metades da MT-PAR.
// Regras que vem de antes e continuam: #290 (a capa do SMO lida propoe nº, data e valor, com o selo "Lido da capa"
// enquanto o campo tem o valor lido; a origem `aceito` e' o servidor quem decide), #753 (na MT-PAR o boletim do modelo
// do orgao: as duas leituras do valor, "Usar este valor" na que o servidor marca `pode_usar`, o valor digitado diferente
// de uma leitura avisa sem travar e o boletim de outra medicao volta recusado), #625 (o boletim vai tambem ao par pela
// capa: a confirmacao diz) e #288 (a diferenca abaixo do pedido se aceita com motivo de 10+ caracteres).
// Novo no kit: a pergunta "A diferenca e' aceita?" dentro do formulario. Registrar e' POST /boletim e, com "Sim, aceitar",
// POST /diferenca-aceita em seguida. Se o segundo falhar, o boletim ja' ficou gravado: a recusa diz isso e o botao
// passa a aceitar so' a diferenca (nao registra o boletim duas vezes).

type LeituraDoValor = { fonte: string; valor_centavos: number | null; pode_usar?: boolean };
type Leitura = { lido: boolean; fonte: string | null; avisos: string[];
  campos: { numero_orgao?: string; data?: string; valor_centavos?: number };
  modelo?: string | null; leituras?: LeituraDoValor[]; recusa?: string | null };
type CampoLido = "numero" | "data" | "valor";
type Resposta = "sim" | "nao";

/** Os meios que o servidor aceita (POST /boletim, `meio`). "SIGA" ainda nao existe la' (docs/backlog.md). */
export const MEIOS_BOLETIM: [string, string][] = [
  ["smo", "SMO"], ["oficio", "Ofício"], ["email", "E-mail"], ["carimbo", "Carimbo"], ["ci", "CI"], ["outro", "Outro"]];
export const rotuloMeio = (meio: string | null | undefined) => MEIOS_BOLETIM.find(([v]) => v === meio)?.[1] ?? null;

export const MIN_MOTIVO_DIFERENCA = 10;     // medicoes.MIN_JUSTIFICATIVA_DIFERENCA

/** Conta por caractere (code point), como o len() do servidor. */
const tamanho = (t: string) => [...t.trim()].length;

/** "12.345,67" -> 1234567 (centavos inteiros, sem ponto flutuante), com o sinal do reajuste; vazio -> null. */
function centavos(valor: string): number | null {
  const d = valor.replace(/\D/g, "");
  return d ? (valor.startsWith("-") ? -Number(d) : Number(d)) : null;
}

/** A diferenca em percentual do pedido, para a pergunta: "2,8%"; abaixo de 0,1%, com duas casas ("0,02%"). */
export function percentual(diferenca: number, pedido: number): string {
  const p = pedido === 0 ? 0 : (diferenca / pedido) * 100;
  const casas = p > 0 && p < 0.1 ? 2 : 1;
  return `${p.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
}

/** O boletim vigente com o PDF (o ultimo registrado). */
export const boletimVigente = (m: Medicao) => (m.boletins ?? []).filter(b => b.tem_arquivo).at(-1) ?? null;

export const SemBoletimPorDesconto = () => (
  <Aviso tom="info" linha>Reajuste negativo não recebe boletim, porque é descontado na nota da medição. Gere o espelho com a medição e o reajuste juntos.</Aviso>
);

/** Issue #288/#286: o boletim vigente traz o aprovado abaixo do pedido (ou a capa do SMO diverge do cadastro) e a
 *  diferenca ainda nao foi aceita. Cancelada e desistida nao aceitam nada. */
export function precisaAceite(m: Medicao): boolean {
  const diferenca = diferencaDoAprovado(m);
  if (!boletimVigente(m) || EXCECOES.includes(m.estado) || diferenca === null || m.diferenca_aceita) return false;
  return diferenca < 0 || (m.capa_divergencias ?? []).length > 0;
}

/** Issue #625: o boletim do SMO vai tambem ao par (execucao <-> reajuste) quando a capa aprovada traz o valor dele;
 *  senao o servidor diz por que o par ficou de fora. */
type RespostaBoletim = { par?: { medicao_id: number; tipo: string; numero: number; aprovado_centavos: number }
  | { motivo: string } | null;
  /** a capa e' de outro contrato: a frase do servidor */
  outra_obra?: string | null };

/** O aceite logo depois do registro vale para o boletim que acabou de entrar, e so' para ele. */
function vistoNoRegistro(resposta: unknown) {
  const r = resposta as { id?: number; aprovado_centavos?: number; pedido_centavos?: number | null } | null;
  return typeof r?.id === "number" && typeof r.aprovado_centavos === "number" && typeof r.pedido_centavos === "number"
    ? { visto: { boletim_id: r.id, aprovado_centavos: r.aprovado_centavos, pedido_centavos: r.pedido_centavos } } : {};
}

export function confirmacaoBoletim(m: Medicao, resposta: unknown): string {
  const { par, outra_obra: outraObra } = (resposta as RespostaBoletim | null) ?? {};
  if (par && "medicao_id" in par) {
    const valor = brl(par.aprovado_centavos);
    return m.tipo === "reajuste" ? `Boletim registrado no reajuste e na medição (${valor}).`
      : `Boletim registrado na ${m.numero}ª medição e no reajuste (${valor}).`;
  }
  return ["Boletim registrado", outraObra, par?.motivo].filter(Boolean).map(frase => `${frase}.`).join(" ");
}

/** As leituras do boletim que nao sao o valor do campo, por extenso e juntas quando sao a mesma quantia:
 *  "R$ 1,00 no Visto e no controle financeiro" ou "R$ 1,00 no Visto e R$ 2,00 no controle financeiro". */
function leiturasDiferentes(leituras: LeituraDoValor[], aprovado: number | null): string {
  if (aprovado === null) return "";
  const porValor = new Map<number, string[]>();
  for (const l of leituras) {
    if (l.valor_centavos === null || l.valor_centavos === aprovado) continue;
    const onde = l.fonte === "Visto" ? "no Visto" : `no ${l.fonte.toLowerCase()}`;
    porValor.set(l.valor_centavos, [...(porValor.get(l.valor_centavos) ?? []), onde]);
  }
  return [...porValor].map(([v, onde]) => `${brl(v)} ${onde.join(" e ")}`).join(" e ");
}

/** O `agir` de quem mostra a recusa ali mesmo (o formulario no passo, a janela aberta do passo): grava, mostra a
 *  confirmacao na mensagem flutuante e guarda o erro para a peca mostrar perto do botao. Nao rele a pagina: `depois`
 *  (quando dado) roda depois de gravar; `aoRecusar`, na recusa (a pagina se rele: outra pessoa pode ter agido antes); o formulario do boletim chama a releitura so' no fim da sequencia. */
export function useAgirLocal(depois?: () => void, aoRecusar?: (e: unknown) => void): { agir: Agir; erro: string; ocupado: boolean; limpar: () => void } {
  const mostrar = useMensagem();
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const agir: Agir = async (fn, feito) => {
    setErro(""); setOcupado(true);
    try {
      const r = await fn();
      if (feito) mostrar({ titulo: typeof feito === "function" ? feito(r) : feito });
      depois?.();
      return true;
    } catch (e) {
      setErro(mensagemDeErro(e));
      aoRecusar?.(e);
      return false;
    } finally { setOcupado(false); }
  };
  return { agir, erro, ocupado, limpar: () => setErro("") };
}

// --------------------------------------------------------------------------------------------- o formulario do boletim

type Opcoes = { m: Medicao; agir: Agir; salvando: boolean; erro?: string; aoConcluir: () => void };

/** O estado e as regras do formulario do boletim (a caixa no passo, a janela e o cartao da MT-PAR usam o mesmo). */
function useFormBoletim({ m, agir, salvando, erro, aoConcluir }: Opcoes) {
  const p = useId();
  const mtpar = m.boletim_modelo === "mtpar";
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [lendo, setLendo] = useState(false);
  const [erroLeitura, setErroLeitura] = useState("");
  const [recusaLeitura, setRecusaLeitura] = useState("");
  const [avisos, setAvisos] = useState<string[]>([]);
  const [leituras, setLeituras] = useState<LeituraDoValor[]>([]);
  const [numero, setNumero] = useState("");
  const [data, setData] = useState("");
  const [valor, setValor] = useState("");
  const [meio, setMeio] = useState("");
  // o que a leitura trouxe (gate Sol, rodada 1): o campo e' "lido" enquanto o valor atual for o lido
  const [lido, setLido] = useState<{ numero?: string; data?: string; valor?: number }>({});
  // a leitura que entrou por "Usar este valor": sai com o PDF dela, como os campos lidos (o servidor a grava `manual`)
  const [usado, setUsado] = useState<number | null>(null);
  const [resposta, setResposta] = useState<Resposta | null>(null);
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  // o boletim ja' gravado (o aceite da diferenca falhou depois): guarda a resposta do servidor para a confirmacao
  const [gravado, setGravado] = useState<{ resposta: unknown } | null>(null);
  const envio = useEnvioDeArquivo({ antes: "Registrando…" });
  const leitura = useRef(0);
  const hoje = hojeLocal();

  const pedido = m.valor_protocolado_centavos;
  const aprovado = centavos(valor);
  const lidos = new Set<CampoLido>([
    ...(lido.numero !== undefined && numero.trim() === lido.numero ? ["numero" as const] : []),
    ...(lido.data !== undefined && data === lido.data ? ["data" as const] : []),
    ...(lido.valor !== undefined && aprovado === lido.valor ? ["valor" as const] : []),
  ]);
  // o aprovado negativo nao se pergunta, se recusa (`erros.valor`); a tela o mostra abaixo do pedido do mesmo jeito
  const negativo = aprovado !== null && aprovado < 0;
  const diferenca = diferencaDoAprovado({ valor_protocolado_centavos: pedido, valor_atestado_centavos: aprovado });
  const abaixo = diferenca !== null && diferenca < 0;
  const menos = abaixo && !negativo ? -diferenca : null;
  const aceitar = menos !== null && resposta === "sim";

  async function escolher(f: File | null) {
    if (!f || gravado) return;
    const n = ++leitura.current;
    // o que veio da leitura do PDF anterior sai; o que a pessoa digitou fica (code-review)
    if (lidos.has("numero")) setNumero("");
    if (lidos.has("data")) setData("");
    if (lidos.has("valor") || (usado !== null && aprovado === usado)) setValor("");
    setArquivo(f); setErroLeitura(""); setRecusaLeitura(""); setAvisos([]); setLeituras([]); setLido({}); setUsado(null);
    setLendo(true);
    const fd = new FormData();
    fd.append("arquivo", f);
    try {
      const r = await apiForm<Leitura>(`/api/medicoes/${m.id}/boletim/leitura`, fd);
      if (n !== leitura.current) return;     // outro PDF chegou enquanto este era lido
      // #753: o boletim de outra medicao ou de outra obra nao fica no formulario (o servidor tambem recusa o registro)
      if (r.recusa) { setArquivo(null); setRecusaLeitura(r.recusa); return; }
      const c = r.campos ?? {};
      const novo: typeof lido = {};
      if (c.numero_orgao) { setNumero(c.numero_orgao); novo.numero = c.numero_orgao; }
      if (c.data) { setData(c.data); novo.data = c.data; }
      // aprovado negativo nao se propoe (o servidor tambem nao): o campo fica para digitar
      if (typeof c.valor_centavos === "number" && c.valor_centavos >= 0) {
        setValor(brlCampo(c.valor_centavos)); novo.valor = c.valor_centavos;
      }
      if (Object.keys(novo).length > 0 && !meio && !mtpar) setMeio("smo");
      setLido(novo);
      setAvisos(r.avisos ?? []);
      // as duas leituras ficam guardadas para o aviso do valor diferente; so' aparecem quando o valor nao veio proposto
      setLeituras(r.leituras ?? []);
    } catch (e) {
      if (n === leitura.current) setErroLeitura(mensagemDeErro(e));
    } finally {
      if (n === leitura.current) setLendo(false);
    }
  }
  function tirar() {
    leitura.current++;
    if (lidos.has("numero")) setNumero("");
    if (lidos.has("data")) setData("");
    if (lidos.has("valor") || (usado !== null && aprovado === usado)) setValor("");
    setArquivo(null); setLendo(false); setErroLeitura(""); setAvisos([]); setLeituras([]); setLido({}); setUsado(null);
  }

  const erros = {
    pdf: !arquivo ? "Arraste ou escolha o PDF do boletim." : undefined,
    numero: !numero.trim() ? "Informe o nº do boletim no órgão." : undefined,
    data: !data ? "Informe a data do boletim." : data > hoje ? "A data do boletim não pode ser futura." : anoImpossivel(data),
    valor: aprovado === null ? "Informe o valor aprovado." : negativo ? APROVADO_NEGATIVO : undefined,
    pergunta: menos !== null && !resposta ? "Responda se a diferença é aceita." : undefined,
    motivo: aceitar && tamanho(motivo) < MIN_MOTIVO_DIFERENCA
      ? `Escreva o motivo, com ${MIN_MOTIVO_DIFERENCA} caracteres ou mais.` : undefined,
  };
  const mostra = (k: keyof typeof erros) => (tentou || (k === "valor" && negativo) ? erros[k] : undefined);
  // anterior ao envio da planilha/carta ou ao periodo medido (a obra da MT-PAR nao tem o envio): provavel engano de data, mas
  // avisa e segue (o envio e' que pode estar errado)
  const enviada = m.planilha_enviada_em?.slice(0, 10);
  const [antesDe, oQue] = enviada && data < enviada ? [enviada, "do envio da planilha"] : [inicioDoPeriodo(m), "do início do período"];
  const avisoData = !erros.data && data < antesDe
    ? `Boletim de ${fmtDataPura(data)}, antes ${oQue} em ${fmtDataPura(antesDe)}. Não impede o registro.` : undefined;
  const faltaCampo = !!(erros.pdf || erros.numero || erros.data || erros.valor);
  // o pe' diz o que ainda falta responder antes de registrar
  const faltas = [erros.pergunta ? "se a diferença é aceita" : null, erros.motivo ? "o motivo da diferença aceita" : null]
    .filter((x): x is string => !!x);
  const faltaTxt = faltas.length ? `Para registrar, responda ${faltas.join(" e ")}.` : "";

  function focarPrimeiro() {
    const alvo = erros.pdf ? `${p}-pdf` : erros.numero ? `${p}-numero` : erros.data ? `${p}-data` : erros.valor ? `${p}-valor`
      : erros.pergunta ? `${p}-sim` : erros.motivo ? `${p}-motivo` : null;
    if (!alvo) return;
    const el = document.getElementById(alvo);
    (el?.matches("input, select, textarea, button") ? el : el?.querySelector<HTMLElement>("button, input:not([hidden])"))?.focus();
  }

  async function registrar() {
    setTentou(true);
    if (lendo || salvando) return;
    if (gravado) {
      // so' falta a diferenca: aceitar de novo, ou seguir com ela "nao aceita"
      if (!aceitar) { aoConcluir(); return; }
      if (erros.motivo) { focarPrimeiro(); return; }
      const ok = await agir(() => api(`/api/medicoes/${m.id}/diferenca-aceita`, {
        method: "POST", body: JSON.stringify({ justificativa: motivo.trim(), ...vistoNoRegistro(gravado.resposta) }),
      }), () => `${confirmacaoBoletim(m, gravado.resposta)} Diferença aceita.`);
      if (ok) aoConcluir();
      return;
    }
    if (faltaCampo || erros.pergunta || erros.motivo || !arquivo) { focarPrimeiro(); return; }
    if (coladoRecusado(`${p}-valor`)) return;
    const fd = new FormData();
    fd.append("valor", valor);
    fd.append("data", data);
    fd.append("numero_orgao", numero.trim());
    if (meio) fd.append("meio", meio);
    fd.append("arquivo", arquivo);
    let respostaServidor: unknown = null;
    const naoAceita = menos !== null && resposta === "nao" ? " A diferença ficou \"não aceita\"." : "";
    const ok = await agir(async () => { respostaServidor = await envio.enviar(`/api/medicoes/${m.id}/boletim`, fd); return respostaServidor; },
      aceitar ? undefined : r => `${confirmacaoBoletim(m, r)}${naoAceita}`);
    if (!ok) return;
    if (!aceitar) { aoConcluir(); return; }
    setGravado({ resposta: respostaServidor });
    const ok2 = await agir(() => api(`/api/medicoes/${m.id}/diferenca-aceita`, {
      method: "POST", body: JSON.stringify({ justificativa: motivo.trim(), ...vistoNoRegistro(respostaServidor) }),
    }), () => `${confirmacaoBoletim(m, respostaServidor)} Diferença aceita.`);
    if (ok2) aoConcluir();
  }

  const usar = (l: LeituraDoValor) => { setValor(brlCampo(l.valor_centavos)); setUsado(l.valor_centavos); };
  return {
    p, m, mtpar, arquivo, lendo, erroLeitura, recusaLeitura, avisos, leituras, numero, setNumero, data, setData, valor, setValor,
    meio, setMeio, lido, lidos, usar, resposta, setResposta, motivo, setMotivo, tentou, gravado, pedido, aprovado, abaixo, menos, erros,
    mostra, avisoData, faltaCampo, faltaTxt, escolher, tirar, registrar, salvando, erro, hoje, envio,
    travado: lendo || salvando || !!gravado,
    difereDoLido: leiturasDiferentes(leituras, aprovado),
  };
}
type FormBoletim = ReturnType<typeof useFormBoletim>;

/** O corpo do formulario: o PDF (soltar, lendo, lido, sem leitura), as leituras da MT-PAR, os campos, os avisos da
 *  leitura, o total ao vivo, a pergunta da diferenca e a recusa do servidor. */
function CamposBoletim({ f }: { f: FormBoletim }) {
  const { p, mtpar, arquivo, travado } = f;
  const lidoAlgum = Object.keys(f.lido).length > 0;
  const textoLendo = mtpar ? "Lendo o boletim…" : "Lendo a capa…";
  const pdf = !arquivo ? (
    <CampoRotulo rotulo="PDF do boletim" obrigatorio erro={f.mostra("pdf")}>
      <div id={`${p}-pdf`}>
        <Soltar texto={mtpar ? "Arraste o boletim assinado (PDF)" : "Arraste o PDF do boletim"} aceitar=".pdf,application/pdf"
          sub={mtpar ? undefined : "A leitura da capa propõe nº, data e valor"} erro={!!f.mostra("pdf")} desligado={travado}
          aoEscolher={a => void f.escolher(a[0] ?? null)} />
      </div>
    </CampoRotulo>
  ) : (
    <div className="k-pilha k-pilha--2">
      <Arquivo tipo="pdf" nome={arquivo.name} estado={f.lendo ? "enviando" : f.erroLeitura ? "erro" : undefined}
        detalhe={`PDF · ${fmtTamanho(arquivo.size)}${lidoAlgum ? (mtpar ? " · boletim lido" : " · capa lida") : ""}`}
        acoes={f.lendo
          ? <span className="k-texto k-texto-fraco" role="status"><Girador className="k-girador--marca k-icone--16" /> {textoLendo}</span>
          : !travado && <Tirar rotulo="Remover o PDF" aoTirar={f.tirar} />} />
      {f.erroLeitura && (
        <div className="k-campo" data-estado="erro">
          <MensagemCampo>Não foi possível ler o PDF: {f.erroLeitura.replace(/\.$/, "")}. Digite os campos abaixo; o PDF fica anexado.</MensagemCampo>
        </div>
      )}
    </div>
  );
  // quem usa o teclado: solto o PDF, o foco fica nele; lida a capa, vai ao primeiro campo. Enquanto le, o formulario esta'
  // desligado, e o Tab apertado nesse meio tempo pulava os campos todos
  const caixaPdf = useFocoNaCaixa<HTMLDivElement>();
  const teclado = useRef(false);            // o PDF foi escolhido pelo teclado (no toque, focar o campo abriria o teclado da tela)
  const tabNaLeitura = useRef(false);
  const lia = useRef(false);
  useEffect(() => {
    if (f.lendo) { lia.current = true; return; }
    if (!lia.current) return;
    lia.current = false;
    const quem = document.activeElement;
    const esperando = !quem || quem === document.body || caixaPdf.current?.contains(quem) || (tabNaLeitura.current && !quem.matches("input, select, textarea"));
    const saiu = tabNaLeitura.current;
    tabNaLeitura.current = false;
    if (!teclado.current || !esperando || !arquivo) return;
    const numero = document.getElementById(`${p}-numero`);
    numero?.focus();
    if (saiu) numero?.scrollIntoView?.({ block: "center" });       // a pagina tinha ido atras do Tab
  }, [f.lendo, arquivo, p, caixaPdf]);
  const proposto = f.lido.valor !== undefined;
  return (
    <>
      {f.recusaLeitura && <Recusa><strong>PDF recusado.</strong> {f.recusaLeitura}</Recusa>}
      <div ref={caixaPdf} onPointerDown={() => { teclado.current = false; }}
        onKeyDown={ev => { teclado.current = true; if (ev.key === "Tab" && !ev.shiftKey && f.lendo) tabNaLeitura.current = true; }}>{pdf}</div>
      {f.leituras.length > 0 && !proposto && (
        <div className="k-grade k-grade--2" role="group" aria-label="Leituras do valor">
          {f.leituras.map(l => (
            <div key={l.fonte} className="k-cartao k-numero k-numero--pequeno">
              <span className="k-numero__rotulo">Leitura do {l.fonte}{l.pode_usar && l.valor_centavos !== null && <> <Selo tom="bom" pequeno>confiável</Selo></>}</span>
              <span className="k-numero__valor">{brl(l.valor_centavos)}</span>
              {l.valor_centavos !== null && l.valor_centavos === f.pedido && <span className="k-numero__apoio">igual ao solicitado</span>}
              {l.pode_usar && l.valor_centavos !== null && l.valor_centavos !== f.aprovado && !travado && (
                <div><Botao pequeno onClick={() => f.usar(l)}>Usar este valor</Botao></div>
              )}
            </div>
          ))}
        </div>
      )}
      {/* travado (lendo, gravando ou o boletim ja' gravado): o conjunto inteiro desliga, inclusive o campo de valor */}
      <fieldset disabled={travado} style={{ display: "contents" }}>
      <Grade n={mtpar ? 2 : 4}>
        <Campo rotulo="Nº no órgão" id={`${p}-numero`} obrigatorio lido={f.lidos.has("numero")} erro={f.mostra("numero")}>
          <input id={`${p}-numero`} name="numero_orgao" className="k-campo__entrada" autoComplete="off" spellCheck={false} maxLength={100}
            value={f.numero} onChange={ev => f.setNumero(ev.target.value)}
            aria-invalid={f.mostra("numero") ? true : undefined} aria-describedby={f.mostra("numero") ? `${p}-numero-erro` : undefined} />
        </Campo>
        <Campo rotulo={mtpar ? "Data" : "Data do boletim"} id={`${p}-data`} obrigatorio lido={f.lidos.has("data")} erro={f.mostra("data")} aviso={f.avisoData}
          ajuda="Não aceita data futura">
          <input id={`${p}-data`} name="data" type="date" className="k-campo__entrada" autoComplete="off" min={DATA_MINIMA} max={f.hoje}
            value={f.data} onChange={ev => f.setData(ev.target.value)}
            aria-invalid={f.mostra("data") ? true : undefined} aria-describedby={f.mostra("data") ? `${p}-data-erro` : undefined} />
        </Campo>
        <Campo rotulo="Valor aprovado" id={`${p}-valor`} obrigatorio lido={f.lidos.has("valor")} erro={f.mostra("valor")}>
          <CampoValor id={`${p}-valor`} name="valor" className="k-campo__entrada k-num" value={f.valor} onChange={f.setValor}
            comSinal={f.m.tipo === "reajuste"} />
        </Campo>
        {!mtpar && (
          <Campo rotulo="Meio" id={`${p}-meio`} tipo="lista">
            <select id={`${p}-meio`} name="meio" className="k-campo__entrada" value={f.meio}
              onChange={ev => f.setMeio(ev.target.value)}>
              <option value="">Escolha</option>
              {MEIOS_BOLETIM.map(([v, r]) => <option key={v} value={v}>{r}</option>)}
            </select>
          </Campo>
        )}
      </Grade>
      </fieldset>
      {f.avisos.map(a => <Aviso key={a} tom="alerta" linha>{a}</Aviso>)}
      {/* #753: nao trava; o servidor guarda as leituras e a diferenca na auditoria */}
      {f.difereDoLido && <Aviso tom="alerta" linha>Valor aprovado: o formulário diz {brl(f.aprovado)}, o boletim diz {f.difereDoLido}.</Aviso>}
      <TotalVivo pedido={brl(f.pedido)} aprovado={f.aprovado === null ? <Traco /> : brl(f.aprovado)}
        diferenca={f.pedido === null || f.aprovado === null ? <Traco />
          : `${brl(f.aprovado - f.pedido)}${f.menos !== null && f.pedido ? ` (−${percentual(f.menos, f.pedido)})` : ""}`}
        negativa={f.abaixo} />
      {f.menos !== null && f.pedido !== null && <PerguntaDiferenca f={f} menos={f.menos} pedido={f.pedido} />}
      {f.envio.enviando && <BarraDoEnvio progresso={f.envio.progresso} arquivos={f.envio.arquivos.length} />}
      {f.erro && (
        <Recusa>{f.gravado ? <><strong>O boletim foi registrado, mas a diferença não foi aceita.</strong> {comPontoFinal(f.erro)} Tente aceitar de novo.</>
          : f.erro === SEM_RESPOSTA_DO_ENVIO ? f.erro      // o boletim pode ter entrado: nao se diz que nao registrou
            : <><strong>Não foi possível registrar o boletim.</strong> {comPontoFinal(f.erro)} Os dados informados foram mantidos.</>}</Recusa>
      )}
    </>
  );
}

/** "O órgão aprovou R$ X a menos (Y%). A diferença é aceita?": Sim, aceitar (com o motivo) ou Não aceitar agora. */
function PerguntaDiferenca({ f, menos, pedido }: { f: FormBoletim; menos: number; pedido: number }) {
  const { p } = f;
  const erroPergunta = f.mostra("pergunta");
  const desligado = f.lendo || f.salvando;
  return (
    <div className="k-aviso k-aviso--alerta" id={`${p}-pergunta`}>
      <IconeKit nome="alerta" className="k-aviso__icone" />
      <p className="k-aviso__titulo" id={`${p}-pergunta-titulo`}>O órgão aprovou {brl(menos)} a menos ({percentual(menos, pedido)}). A diferença é aceita?</p>
      <div className="k-aviso__texto k-pilha k-pilha--2">
        <fieldset className="k-form__conjunto" aria-labelledby={`${p}-pergunta-titulo`} data-estado={erroPergunta ? "erro" : undefined}>
          <div className="k-form__opcoes k-form__opcoes--coluna">
            <label className="k-escolha">
              <input className="k-escolha__bola" type="radio" name={`${p}-dif`} value="sim" id={`${p}-sim`} checked={f.resposta === "sim"}
                disabled={desligado} aria-invalid={erroPergunta ? true : undefined} onChange={() => f.setResposta("sim")} />
              <span className="k-escolha__texto">Sim, aceitar</span>
            </label>
            {f.resposta === "sim" && (
              <div className="medicao-recuo">
                <Campo rotulo="Motivo" id={`${p}-motivo`} obrigatorio tipo="area" erro={f.mostra("motivo")} ajuda="10 caracteres ou mais">
                  <textarea id={`${p}-motivo`} name="justificativa" className="k-campo__entrada" rows={2} maxLength={1000} disabled={desligado}
                    placeholder="Ex.: glosa de serviço não executado no período…" value={f.motivo} onChange={ev => f.setMotivo(ev.target.value)}
                    aria-invalid={f.mostra("motivo") ? true : undefined} aria-describedby={f.mostra("motivo") ? `${p}-motivo-erro` : undefined} />
                </Campo>
              </div>
            )}
            <label className="k-escolha">
              <input className="k-escolha__bola" type="radio" name={`${p}-dif`} value="nao" checked={f.resposta === "nao"}
                disabled={desligado} aria-invalid={erroPergunta ? true : undefined} onChange={() => f.setResposta("nao")} />
              <span className="k-escolha__texto">Não aceitar agora<span className="k-escolha__ajuda">O boletim é registrado e a diferença fica marcada como "não aceita".</span></span>
            </label>
          </div>
          {f.resposta ? null : erroPergunta ? <MensagemCampo>Responda para registrar o boletim.</MensagemCampo>
            : <p className="k-campo__ajuda">Responda para registrar o boletim.</p>}
        </fieldset>
      </div>
    </div>
  );
}

/** O lado esquerdo do pe': o que falta (nota antes do clique; erro depois dele). */
function FaltaNoPe({ f }: { f: FormBoletim }) {
  if (f.tentou && f.faltaCampo && !f.gravado) {
    return <div className="k-campo" data-estado="erro" role="alert"><MensagemCampo>Falta preencher os campos marcados.</MensagemCampo></div>;
  }
  if (!f.faltaTxt) return null;
  return f.tentou ? <div className="k-campo" data-estado="erro" role="alert"><MensagemCampo>{f.faltaTxt}</MensagemCampo></div>
    : <p className="k-form__nota">{f.faltaTxt}</p>;
}

function rotuloDoAto(f: FormBoletim): string {
  if (f.salvando) return f.gravado ? "Aceitando…" : f.envio.texto;
  if (f.gravado) return f.resposta === "sim" ? "Aceitar a diferença" : "Concluir";
  return "Registrar boletim";
}

/** Rola ate' a caixa e foca o primeiro controle dela (o #boletim do endereco, vindo da frente do SIGA). */
function useFocar(id: string, focar: boolean | undefined) {
  useEffect(() => {
    if (!focar) return;
    const caixa = document.getElementById(id);
    caixa?.scrollIntoView?.({ block: "start" });
    caixa?.querySelector<HTMLElement>("input:not([hidden]):not([disabled]), select, textarea, button:not([disabled])")?.focus();
  }, [id, focar]);
}

/** A caixa "Boletim" do passo (e o cartao "Boletim · <metade>" da MT-PAR, com `h="h4"` e o selo ao lado). Grava com o
 *  `agir` de quem a usa (no passo, `useAgirLocal`: a recusa aparece dentro dela) e chama `aoConcluir` no fim (a pagina
 *  rele). `aoRevisao` poe "Registrar solicitação de revisão" no pe'; `aoCancelar`, o "Cancelar" (boletim novo). */
export function CaixaBoletim({ m, agir, salvando, erro, aoConcluir, titulo = "Boletim", h = "h3", lado, sub, id, aoRevisao, aoCancelar, focar }: Opcoes & {
  titulo?: string; h?: "h3" | "h4"; lado?: ReactNode; sub?: ReactNode; id?: string; aoRevisao?: () => void; aoCancelar?: () => void; focar?: boolean;
}) {
  const f = useFormBoletim({ m, agir, salvando, erro, aoConcluir });
  const idCaixa = id ?? `${f.p}-caixa`;
  useFocar(idCaixa, focar);
  if (descontaNaNota(m)) {
    return (
      <CaixaForm titulo={titulo} h={h} id={idCaixa}
        pe={aoRevisao || aoCancelar ? <>
          {aoCancelar && <Botao onClick={aoCancelar}>Cancelar</Botao>}
          {aoRevisao && <Botao onClick={aoRevisao}>Registrar solicitação de revisão</Botao>}
        </> : undefined}>
        <SemBoletimPorDesconto />
      </CaixaForm>
    );
  }
  return (
    <CaixaForm titulo={titulo} h={h} lado={lado} sub={sub} id={idCaixa} aoEnviar={() => void f.registrar()}
      pe={<>
        <LadoRodape><FaltaNoPe f={f} /></LadoRodape>
        {aoCancelar && !f.gravado && <Botao onClick={aoCancelar} disabled={f.travado}>Cancelar</Botao>}
        {aoRevisao && !f.gravado && <Botao onClick={aoRevisao} disabled={f.travado}>Registrar solicitação de revisão</Botao>}
        <Botao tom="cheio" type="submit" ocupado={salvando} disabled={f.lendo}>{rotuloDoAto(f)}</Botao>
      </>}>
      <CamposBoletim f={f} />
    </CaixaForm>
  );
}

/** "Registrar boletim" pelo Mais acoes (obra sem o passo Analise do orgao): o mesmo formulario do passo, dentro da
 *  Janela larga do kit, com o `agir` e o `erro` da pagina, como as outras janelas (MedicaoJanelas.tsx). */
export function JanelaBoletim({ m, titulo, obra, salvando, agir, aoFechar, erro }: BaseJanela) {
  const f = useFormBoletim({ m, agir, salvando, erro, aoConcluir: aoFechar });
  const idForm = `${f.p}-form`;
  useNaVista(erro, () => recusaEm(document.getElementById(idForm)));
  return (
    <Janela titulo="Registrar boletim" largura="larga" formulario aoFechar={aoFechar} texto={`${obra} · ${titulo}`}
      pe={<>
        <LadoRodape><FaltaNoPe f={f} /></LadoRodape>
        <Botao onClick={aoFechar}>{f.gravado ? "Fechar" : "Cancelar"}</Botao>
        <Botao tom="cheio" type="submit" form={idForm} ocupado={salvando} disabled={f.lendo}>{rotuloDoAto(f)}</Botao>
      </>}>
      <form id={idForm} className="k-pilha k-pilha--4" noValidate aria-label="Registrar boletim"
        onSubmit={ev => { ev.preventDefault(); void f.registrar(); }}>
        <CamposBoletim f={f} />
      </form>
    </Janela>
  );
}

/** "Aceitar a diferença" do boletim vigente (#288; a capa do SMO divergente do cadastro e' aceita junto, #286), em
 *  janela: pelo Mais acoes (com o `agir` e o `erro` da pagina) ou pelo passo feito (com `useAgirLocal`). */
export function JanelaAceiteDiferenca({ m, titulo, obra, salvando, agir, aoFechar, erro }: Omit<BaseJanela, "titulo" | "obra"> & {
  titulo?: string; obra?: string;
}) {
  const p = useId();
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  const pedido = m.valor_protocolado_centavos, aprovado = m.valor_atestado_centavos;
  const diferenca = diferencaDoAprovado(m);
  const menos = diferenca !== null && diferenca < 0 ? -diferenca : null;
  const divergencias = m.capa_divergencias ?? [];
  const falta = tamanho(motivo) < MIN_MOTIVO_DIFERENCA ? `Escreva o motivo, com ${MIN_MOTIVO_DIFERENCA} caracteres ou mais.` : undefined;
  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${p}-motivo`)?.focus(); return; }
    const b = boletimVigente(m);
    const ok = await agir(() => api(`/api/medicoes/${m.id}/diferenca-aceita`, {
      method: "POST", body: JSON.stringify({ justificativa: motivo.trim(),
        ...(b && pedido !== null && aprovado !== null ? { visto: { boletim_id: b.id, aprovado_centavos: aprovado, pedido_centavos: pedido } } : {}) }),
    }), "Diferença aceita.");
    if (ok) aoFechar();
  }
  return (
    <Janela titulo="Aceitar a diferença" largura="media" formulario aoFechar={aoFechar}
      texto={[obra, titulo].filter(Boolean).join(" · ") || undefined}
      pe={<>
        <Botao onClick={aoFechar}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={`${p}-form`} ocupado={salvando}>Aceitar a diferença</Botao>
      </>}>
      <form id={`${p}-form`} className="k-pilha k-pilha--4" noValidate aria-label="Aceitar a diferença"
        onSubmit={ev => { ev.preventDefault(); void salvar(); }}>
        {menos !== null && pedido !== null && aprovado !== null && (
          <TotalVivo pedido={brl(pedido)} aprovado={brl(aprovado)} negativa
            diferenca={`${brl(aprovado - pedido)} (−${percentual(menos, pedido)})`} />
        )}
        {/* #286 (revisor, rodada 1 da PR #606): o aceite vale para o boletim inteiro; o que a capa diverge e' aceito junto */}
        {divergencias.length > 0 && (
          <div className="k-aviso k-aviso--alerta">
            <IconeKit nome="alerta" className="k-aviso__icone" />
            <p className="k-aviso__titulo">A capa do SMO diverge do cadastro; o aceite leva junto:</p>
            <ul className="k-aviso__texto" aria-label="Divergências da capa do SMO aceitas junto">
              {divergencias.map(frase => <li key={frase}>{frase}</li>)}
            </ul>
          </div>
        )}
        <Campo rotulo="Motivo" id={`${p}-motivo`} obrigatorio tipo="area" erro={tentou ? falta : undefined} ajuda="10 caracteres ou mais">
          <textarea id={`${p}-motivo`} name="justificativa" className="k-campo__entrada" rows={3} maxLength={1000} value={motivo}
            onChange={ev => setMotivo(ev.target.value)} data-foco-inicial=""
            aria-invalid={tentou && falta ? true : undefined} aria-describedby={tentou && falta ? `${p}-motivo-erro` : undefined} />
        </Campo>
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

// --------------------------------------------------------------------------------------- o boletim registrado (leitura)

const dia = (iso: string | null | undefined) => (iso ? fmtDataPura(iso.slice(0, 10)) : "—");

/** A diferenca do aprovado vigente contra o pedido, com o selo "aceita" (e o motivo) ou "não aceita"; nada sem
 *  diferenca abaixo do pedido. `aoAceitar` poe o "Aceitar a diferença" ao lado do "não aceita". */
export function LinhaDiferenca({ m, aoAceitar }: { m: Medicao; aoAceitar?: () => void }) {
  const diferenca = diferencaDoAprovado(m) ?? 0, abaixo = diferenca < 0;
  if (!abaixo && !precisaAceite(m)) return null;
  const aceita = m.diferenca_aceita;
  return (
    <p className="k-texto medicao-selos-quebram">
      Diferença {abaixo && <strong className={aceita ? "k-num" : "k-num k-num--negativo"}>{brl(diferenca)}</strong>}{" "}
      {aceita ? <><Selo>aceita</Selo> <span className="k-texto-fraco">{aceita.justificativa}</span></>
        : <><Selo tom="ruim">não aceita</Selo>{aoAceitar && <> <BotaoLink onClick={aoAceitar}>Aceitar a diferença</BotaoLink></>}</>}
    </p>
  );
}

/** "Boletim nº X · data · valor · meio · Abrir o PDF" do boletim vigente. */
export function LinhaBoletim({ m }: { m: Medicao }) {
  const b = boletimVigente(m);
  if (!b) return <p className="k-texto"><Traco /></p>;
  const meio = rotuloMeio(b.meio);
  return (
    <p className="k-texto">
      Boletim nº <strong>{b.numero_orgao || "—"}</strong> · {dia(b.atestado_em)} · <strong className="k-num">{brl(b.valor_centavos ?? null)}</strong>
      {meio && <> · {meio}</>} · <a className="k-link" href={`/api/medicoes/${m.id}/boletins/${b.id}`} target="_blank" rel="noreferrer">Abrir o PDF</a>
    </p>
  );
}

// ------------------------------------------------------------------------------------------- o passo da MT-PAR (#753)

const nomeMetade = (x: Medicao) => tituloMedicao(x).replace(/Medição/g, "medição");

/** Issue #753: o passo do boletim na MT-PAR ("Análise do órgão", sem planilha/carta enviada ao orgao). Um cartao por
 *  metade da pagina (a medicao e, no par, o reajuste, que tem o PDF proprio): o boletim anexado, com o aprovado, a data,
 *  a diferenca e o PDF, ou o formulario para soltar o boletim assinado (um aberto por vez). O passo nao trava: sem
 *  boletim a medicao segue. A recusa aparece dentro do cartao; gravado, a pagina rele (`aoMudar`). */
export function PassoBoletim({ ms, podeEditar, feito, atual, aoIrAtual, focar, aoFocar, aoMudar, aoRecusar }: {
  ms: Medicao[]; podeEditar: boolean;
  /** o passo ja' foi feito (aberto depois): "Feito em" no alto */
  feito?: boolean; atual?: string | null; aoIrAtual?: () => void;
  /** o endereco veio com #boletim: abre o formulario (o da metade sem boletim, senao o boletim novo) com o foco nele;
   *  `aoFocar` consome a ancora depois (voltar a' aba nao reabre o formulario) */
  focar?: boolean; aoFocar?: () => void;
  /** depois de gravar: a pagina le de novo (a confirmacao ja' saiu na mensagem flutuante) */
  aoMudar: () => void;
  aoRecusar?: (e: unknown) => void;
}) {
  const pode = (x: Medicao) => podeEditar && !EXCECOES.includes(x.estado);
  // o formulario ja' abre na primeira metade sem boletim; um de cada vez
  const [aberta, setAberta] = useState<number | null>(() => {
    const semBoletim = ms.find(x => pode(x) && !boletimVigente(x) && !descontaNaNota(x))?.id ?? null;
    if (focar) return semBoletim ?? ms.find(pode)?.id ?? null;
    return feito ? null : semBoletim;
  });
  const [ancoras, setAncoras] = useState(false);
  // o nº, e nao a medicao do clique: a releitura depois da recusa troca os valores da janela aberta
  const [idAceitando, setIdAceitando] = useState<number | null>(null);
  const aceitando = ms.find(x => x.id === idAceitando) ?? null;
  const local = useAgirLocal(undefined, aoRecusar);
  const abrir = (id: number) => { local.limpar(); setAberta(id); };
  const aceite = useAgirLocal(() => { setIdAceitando(null); aoMudar(); }, aoRecusar);
  const datas = ms.map(x => boletimVigente(x)?.atestado_em).filter((d): d is string => !!d).sort();
  const faltaAlgum = ms.some(x => !boletimVigente(x) && !descontaNaNota(x));
  // a caixa aberta (filha) ja' focou no efeito dela, que roda antes deste
  useEffect(() => { if (focar) aoFocar?.(); }, [focar, aoFocar]);

  return (
    <>
      {/* na MT-PAR a medicao segue sem o boletim: o passo ja' passado com metade sem PDF nao diz "Feito em —" */}
      {feito && !faltaAlgum ? <FeitoEm data={dia(datas.at(-1))} atual={atual} aoIrAtual={aoIrAtual} />
        : !podeEditar && faltaAlgum ? <EsperaLeitura texto="Aguardando o boletim assinado pelo fiscal" /> : null}
      {ms.map(x => {
        const b = boletimVigente(x);
        const nome = ms.length > 1 ? `Boletim · ${nomeMetade(x)}` : "Boletim";
        if (!b && descontaNaNota(x)) return <CaixaForm key={x.id} titulo={nome} h="h4"><SemBoletimPorDesconto /></CaixaForm>;
        const selo = b ? <Selo tom="bom">Anexado</Selo> : <Selo tom="alerta">Não anexado</Selo>;
        if (aberta === x.id && pode(x)) {
          return (
            <CaixaBoletim key={x.id} m={x} agir={local.agir} salvando={local.ocupado} erro={local.erro} titulo={nome} h="h4" lado={selo}
              focar={focar} aoCancelar={b ? () => setAberta(null) : undefined} aoConcluir={() => { setAberta(null); aoMudar(); }} />
          );
        }
        return (
          <CaixaForm key={x.id} titulo={nome} h="h4" lado={selo}>
            {b ? (
              <>
                <p className="k-texto medicao-selos-quebram">
                  Aprovado <strong className="k-num">{brl(b.valor_centavos ?? null)}</strong> · {dia(b.atestado_em)} ·{" "}
                  <a className="k-link" href={`/api/medicoes/${x.id}/boletins/${b.id}`} target="_blank" rel="noreferrer">Abrir o PDF</a>
                </p>
                <LinhaDiferenca m={x} aoAceitar={pode(x) ? () => setIdAceitando(x.id) : undefined} />
                {pode(x) && !descontaNaNota(x) && <div><BotaoLink onClick={() => abrir(x.id)}>Registrar boletim novo</BotaoLink></div>}
              </>
            ) : pode(x) ? (
              <div className="k-botao-lista">
                <Botao pequeno icone="clipe" onClick={() => abrir(x.id)}>Anexar o boletim assinado</Botao>
              </div>
            ) : <Traco />}
          </CaixaForm>
        );
      })}
      {/* a metade do formulario aberto saiu da pagina (cancelada por outra pessoa): a recusa dela fica no lugar */}
      {local.erro && aberta !== null && !ms.some(x => x.id === aberta) && <Recusa>{local.erro}</Recusa>}
      {podeEditar && (!feito || faltaAlgum) && (
        <Rodape lado={<Nota>Para colher a assinatura do fiscal no DocuSign:</Nota>}>
          <BotaoLink onClick={() => setAncoras(true)}>Preparar PDF para assinatura</BotaoLink>
        </Rodape>
      )}
      {ancoras && <JanelaAncoras aoFechar={() => setAncoras(false)} />}
      {aceitando && (
        <JanelaAceiteDiferenca m={aceitando} titulo={nomeMetade(aceitando)} salvando={aceite.ocupado} agir={aceite.agir} erro={aceite.erro}
          aoFechar={() => setIdAceitando(null)} />
      )}
    </>
  );
}

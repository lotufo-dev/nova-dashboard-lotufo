import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { brl } from "./formato";
import { api, ApiErro, mensagemDeErro } from "./api";
import { Baixar, FilaDoEnvio, useFilaDeEnvio } from "./arquivosKit";
import CampoValor from "./CampoValor";
import { guardandoOFoco } from "./foco";
import { inicioDoPeriodo, notaAindaVai, tituloMedicao } from "./medicao";
import type { Medicao } from "./Medicoes";
import { anoImpossivel, DATA_MINIMA, fmtDataPura, hojeLocal } from "./tempo";
import { prazoDoDesfazer, useDesfazer, useMensagem, useRelerAberta } from "./mensagemFlutuante";
import { IconeKit, type NomeIconeKit } from "./iconesKit";
import { Aviso, Carregando, Falha, Janela, MaisAcoes, Selo, Vazio } from "./pecasKit";
import { Botao, BotaoLink, Bloco, CabecaBloco, Campo, Grade, MensagemCampo, Nota, Recusa, Rodape, Soltar, Traco } from "./medicaoKit";

// Notas da medicao (spec §3 passo 3 e §7.1), no passo Notas da pagina da medicao, no kit (prototipo aprovado em
// 03/12/2026, final-kit/passos.js pNotas e janelas.js 'desfazer'): a tabela das notas esperadas (uma por saida do
// espelho), com a nota fiscal, a conferencia com o espelho e a situacao no RM; a pessoa arrasta os PDFs que o
// faturamento devolveu, o sistema le a nota da Lotufo, confere contra a saida do espelho e fecha "nota emitida" quando o
// conjunto esperado esta' completo. O RM confirma depois. Uma instancia por medicao (no par, uma por metade).

type Esperada = {
  chave: string; natureza: string; rotulo?: string | null; emissor: string; municipio: string; valor: number;
  iss: number | null; inss: number | null; irrf: number | null; ibs: number | null; cbs: number | null;
  liquido: number; nota_id: number | null;
};
// `ocupada_por` (#996, segunda revisao): na nota sem saida no espelho (`sem_saida`), a nota que esta' na saida
type Diferenca = { campo: string; espelho: number | string | null; nota: number | string | null; grau: string;
  ocupada_por?: number | string | null;
  /** sem espelho no sistema: `espelho` e' o valor da medicao (com `da_empresa`, a parte dela no consorcio) e `nota`, a soma das notas da empresa */
  sem_espelho?: boolean; da_empresa?: boolean };
type NotaVinculada = {
  alocacao_id: number; nota_id: number; coligada: number; numero: string; serie: string | null; emissao: string | null;
  valor_centavos: number; valor_pdf_centavos: number | null; origem_nota: string; confirmacao: string;
  documento_id: number | null; conferencia: Diferenca[]; justificativa: string | null; leitura: string | null;
  municipio: string | null; regra: string | null; recebido_centavos: number;
  /** #996: confirmada no "Validar"; e se o PDF chegou pela resposta do faturamento ao e-mail do espelho */
  validada_em?: string | null; pela_resposta?: boolean;
  da_lotufo?: boolean;      // em consorcio, false na fatura do consorcio
  /** a impressao diz que ela foi cancelada: segue ligada ate' o RM, mas nao vai ao orgao; e se a que a substitui nao chegou */
  cancelada?: boolean; falta_a_nova?: boolean;
};
/** #996: a nota que espera o "Validar", com o grupo da regra (1 confere, 2 confirma, 3 nao segue) e a conferencia. */
export type NotaAValidar = { nota_id: number; numero: number | string; emissao: string | null; valor_centavos: number;
  grupo: 1 | 2 | 3; pela_resposta: boolean; digitada?: boolean; diferencas: Diferenca[] };
type Dados = { esperadas: Esperada[]; notas: NotaVinculada[]; faltam: number;
  /** `numero`: o que a pessoa digitou, quando a nota com ele esta' com outro PDF (um dos dois numeros esta' errado) */
  documentos_sem_nota?: { documento_id: number; nome: string; numero?: string | null; outra_empresa?: boolean }[];
  /** o PDF lido de empresa que nao e' do contrato: vai no envio ate' alguem tirar */
  documentos_de_fora?: { documento_id: number; nome: string }[]; pode_declarar: boolean; a_validar?: NotaAValidar[];
  anexar_de_novo?: boolean;  // o RM corrigiu o numero da nota: o aviso da medicao pede o PDF de novo, mesmo com tudo anexado
  consorcio?: boolean };     // obra de consorcio: a nota digitada diz quem a emitiu (a da parceira e' so' arquivo)
type Leitura = { ok: boolean; motivo: string | null; leiaute: string | null; numero?: number; avisos?: string[]; cancelada?: boolean };
type Anexado = { documento_id: number; repetido: boolean;
  digitar_de_novo?: boolean;     // arquivo repetido e sem leitura, cujos dados a pessoa informa outra vez (o aviso o pediu de novo)
  pode_corrigir?: boolean;       // arquivo repetido cuja nota foi digitada: o formulario nao se abre sozinho, so' pelo botao
  leitura: Leitura; nota_id: number | null;
  conferencia: Diferenca[]; faltam: number; estado: string;
  // issue #1027: a FRC assinada por fora com outro numero gerou de novo a FRC com o numero dela
  frc_renumerada?: number | null;
  // issue #1072: a medicao do par que recebeu o PDF (a nota vai para a metade a que pertence)
  medicao_id?: number };

/** Quantas notas esperadas ja' chegaram, para o selo "n de N" do passo (no par, somado nas duas metades). */
export type ContagemNotas = { feitas: number; total: number; deNovo?: boolean };     // `deNovo`: ver `anexar_de_novo`

// a situacao no RM (coluna "No RM"), como no prototipo
const NO_RM: Record<string, [string, "neutro" | "bom" | "ruim" | "alerta"]> = {
  aguardando_rm: ["aguardando o RM", "neutro"], confirmada: ["confirmada", "bom"], divergente: ["divergente do RM", "ruim"],
  so_rm: ["somente no RM", "alerta"],
};
const CAMPO: Record<string, string> = {
  valor: "Valor", iss: "ISS", inss: "INSS", irrf: "IRRF", ibs: "IBS", cbs: "CBS", liquido: "Líquido", municipio: "Município", tomador: "Tomador",
  sem_saida: "Sem nota esperada",
};

const numeroNota = (n: { numero: string }) => String(Number(n.numero) || n.numero);
const dataBR = (iso: string | null) => (iso ? fmtDataPura(iso) : "sem data");
/** o motivo do PDF com duas notas (`leitura_nfse.MAIS_DE_UMA`): nenhuma e' lida, para a segunda nao seguir calada */
const MAIS_DE_UMA_NOTA = /^campos-ausentes:.*\b(?:numero|chave_de_acesso)\b/;
export function motivoLeitura(motivo: string | null): string {
  if (motivo === "sem-texto") return "o PDF não tem texto";
  if (motivo === "leiaute-desconhecido") return "o leiaute da nota ainda não é reconhecido";
  if (motivo === "sem-numero") return "a nota está sem número (rascunho?)";
  if (motivo && MAIS_DE_UMA_NOTA.test(motivo)) return "o PDF traz mais de uma nota";
  if (motivo?.startsWith("campos-ausentes")) return "faltaram campos na leitura";
  return motivo ?? "não foi possível ler";
}
const emissorNome = (e: string) => e.charAt(0).toUpperCase() + e.slice(1);
// as esperadas nao trazem o rotulo da saida; o mapa natureza -> rotulo e' o mesmo do espelho (espelho.py)
const NATUREZA: Record<string, string> = { medicao: "Medição", execucao: "Execução", reajuste: "Reajuste", projeto: "Projeto" };
const naturezaNome = (n: string, rotulo?: string | null) => rotulo || NATUREZA[n] || emissorNome(n);
// como a nota entrou: a resposta do faturamento (#996), o PDF lido, o PDF digitado a mao (sem leitura) ou o vinculo
// feito pelo RM
const comoEntrou = (n: NotaVinculada) => n.pela_resposta ? "resposta do faturamento"
  : n.documento_id !== null ? (n.leitura ? "PDF anexado" : "digitada")
  : n.origem_nota === "rm" ? "vinculada pelo RM" : "";
/** #996: o que fazer com a nota do grupo 3 (os textos de `notas.NAO_SEGUE`): na nota emitida o espelho nao se gera
 *  mais, e o texto diz so' o que e' possivel ali (segunda revisao). */
const NAO_SEGUE = "Reemita a nota com o valor, o tomador e o município do espelho, ou gere o espelho de novo, se é ele que está desatualizado.";
const NAO_SEGUE_NOTA_EMITIDA = "Reemita a nota com o valor, o tomador e o município do espelho.";
/** Sem espelho no sistema (feito por fora), o valor se confere com a soma das notas (`notas._diferencas`). */
const semEspelho = (difs: Diferenca[]) => difs.some(d => d.sem_espelho);
/** O valor com que as notas se comparam: o da medicao ou, no consorcio, so' a parte da empresa nela. */
const daMedicao = (difs: Diferenca[]) => (difs.some(d => d.da_empresa) ? "parte da empresa na medição" : "medição");
/** Quanto a soma das notas passa da medicao; 0 quando falta nota. */
const passaEm = (difs: Diferenca[]) => { const d = difs.find(x => x.sem_espelho); return d ? Math.max(0, Number(d.nota) - Number(d.espelho)) : 0; };
const maiuscula = (t: string) => t[0].toUpperCase() + t.slice(1);
const QUE_TRAVAM = ["valor", "tomador", "municipio", "sem_saida"];
/** #996 (segunda revisao): a nota a mais, sem saida no espelho (o texto de `notas.motivo_da_trava`). */
const semSaida = (difs: Diferenca[]) => difs.find(d => d.campo === "sem_saida");
const textoSemSaida = (numero: number | string, d: Diferenca) =>
  `A NF ${numero} não corresponde a nenhuma nota esperada pelo espelho`
  + (d.ocupada_por ? ` (a nota esperada já está com a NF ${d.ocupada_por})` : "")
  + ". Se ela substitui a nota esperada, a substituída tem de ser cancelada no RM (a dashboard a retira na sincronização seguinte) ou, "
  + "se o RM não registrar o cancelamento, desligada e desconsiderada pela correção de cadastro do dono. "
  + "Se ela é de outra medição, a correção de cadastro do dono a desliga desta.";
const valorDe = (v: number | string | null) => (typeof v === "number" ? brl(v) : v ?? "não lido");
const pdf = (f: File) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");

type Linha = { icone: NomeIconeKit; titulo: string; apoio?: string; manual?: number; deNovo?: Manual };
// `medicao_id`: no par, a metade que tem o arquivo
type Manual = { documento_id: number; medicao_id: number; nome: string; numero: string; emissao: string; valor: string; emissor?: "lotufo" | "outra" };
type Acao = "manual" | "validar" | "declarar" | "desfazer" | "tirar";

export function Notas({ medicao, podeEditar, podeDesfazer = false, aoMudar, aoRecusar, aoFechar, rotulo, comFrc = false, forte = false,
  feito = false, faltaNaFrc = false, aoContar, faltaValidar, soltar, comBalao, recarga = 0, nomes, textoSoltar }: {
  medicao: Medicao; podeEditar: boolean; aoMudar: () => void; aoFechar?: () => void;
  aoRecusar?: (e: unknown) => void;     // a recusa do servidor: a pagina se rele
  podeDesfazer?: boolean;   // issue #71: so' o admin desfaz o vinculo de uma nota com a medicao
  rotulo?: string;          // issue #188: o bloco da execucao ou do reajuste na pagina da medicao
  comFrc?: boolean;         // obra de consorcio: a marca "é a fatura do consórcio (FRC)" ao lado da area de soltar
  forte?: boolean;          // espelho sem nota ha' 7 dias uteis ou mais: a area de soltar chama a atencao
  feito?: boolean;          // passo feito: a area de soltar so' volta quando ainda falta nota, ou se pede o PDF de novo
  faltaNaFrc?: boolean;     // obra de consorcio: a FRC ainda espera nota de consorciada (o passo fecha so' com as da Lotufo)
  aoContar?: (c: ContagemNotas) => void;
  faltaValidar?: string;    // issue #1014: no par, a nota da outra metade ainda espera o "Validar" (a pagina fica em Notas)
  // issue #1072 (pedido do dono de 16/12/2026): no par, uma area de envio so'; quem chama diz se este bloco a mostra
  // (`soltar`), se ha' area de envio na pagina (`comBalao`: o "Anexar" de cada linha sai), muda `recarga` quando a
  // outra metade anexou, e da' o nome de cada metade (`nomes`) para o resultado dizer aonde a nota foi
  soltar?: boolean;
  comBalao?: boolean;
  recarga?: number;
  nomes?: Record<number, string>;
  textoSoltar?: string;
}) {
  const mensagem = useMensagem(), trazerDeVolta = useDesfazer();
  const [dados, setDados] = useState<Dados | null>(null);
  const [erroCarga, setErroCarga] = useState("");
  const [tentando, setTentando] = useState(false);
  const [acao, setAcao] = useState<Acao | null>(null);
  const [recusa, setRecusa] = useState<{ onde: Acao | "anexo"; texto: string } | null>(null);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [frc, setFrc] = useState(false);
  // Upload que voltou sem leitura: a pessoa digita numero, data e valor (spec §7.1).
  const [manual, setManual] = useState<Manual | null>(null);
  const [tentouManual, setTentouManual] = useState(false);
  const [validando, setValidando] = useState<2 | 3 | null>(null);     // #996: a janela do grupo 2 ou do grupo 3
  const [declarar, setDeclarar] = useState<string | null>(null);
  const [desfazer, setDesfazer] = useState<{ nota: NotaVinculada; motivo: string } | null>(null);
  const [tentouJanela, setTentouJanela] = useState(false);
  const geracao = useRef(0);
  const anexarLinha = useRef<HTMLInputElement>(null);
  const rotuloBloco = rotulo ?? tituloMedicao(medicao);

  const carregar = async () => {
    const g = geracao.current;
    const d = await api<Dados>(`/api/medicoes/${medicao.id}/notas`);
    if (g === geracao.current) setDados(d);
  };
  const relerAberto = useRelerAberta(`notas-${medicao.id}`, carregar);

  useEffect(() => {
    geracao.current += 1;
    const g = geracao.current;
    setDados(null); setErroCarga(""); setLinhas([]); setManual(null); setDeclarar(null); setDesfazer(null); setRecusa(null);
    setValidando(null);
    carregar().catch(e => { if (g === geracao.current) setErroCarga(mensagemDeErro(e)); });
    return () => { geracao.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medicao.id]);

  // issue #1072: a outra metade do par anexou (a nota pode ter vindo para esta): rele sem perder o resultado
  useEffect(() => {
    if (recarga > 0) carregar().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recarga]);

  // o selo "n de N" do passo mora em quem chama (no par, a soma das duas metades)
  const porId = new Map((dados?.notas ?? []).map(n => [n.nota_id, n]));
  const feitas = dados ? dados.esperadas.filter(e => e.nota_id !== null && !porId.get(e.nota_id)?.falta_a_nova).length : 0;
  const total = dados ? dados.esperadas.length : 0;
  const deNovo = dados?.anexar_de_novo;
  useEffect(() => { if (dados) aoContar?.({ feitas, total, deNovo }); }, [dados, feitas, total, deNovo, aoContar]);

  const tentar = () => {
    setTentando(true);
    carregar().then(() => setErroCarga("")).catch(e => setErroCarga(mensagemDeErro(e))).finally(() => setTentando(false));
  };

  // Toda acao com sucesso recarrega o bloco e avisa a pagina (o estado da medicao pode ter mudado); a recusa fica perto
  // do botao da acao, sem perder o digitado.
  const agir = async (qual: Acao, fn: () => Promise<void>) => {
    setRecusa(null); setAcao(qual);
    try {
      await fn();
      await carregar();
      aoMudar();
    } catch (e) {
      setRecusa({ onde: qual, texto: mensagemDeErro(e) });
      // o servidor recusou porque a medicao ja' e' outra: a lista (e a janela aberta) passa a mostrar a de agora
      if (e instanceof ApiErro && e.status === 409) { carregar().catch(() => {}); aoRecusar?.(e); }
    } finally { setAcao(null); }
  };

  const emBranco = (nome: string, r: Anexado): Manual =>
    ({ documento_id: r.documento_id, medicao_id: r.medicao_id ?? medicao.id, nome, numero: "", emissao: "", valor: "" });
  const descrever = (nome: string, r: Anexado): Linha => {
    if (r.leitura.cancelada) return { icone: "erro", titulo: `Nota ${r.leitura.numero} está cancelada: não conta e não vai ao órgão`, apoio: nome };
    if (r.repetido && !r.digitar_de_novo) {
      return { icone: "info", titulo: "Arquivo já anexado a esta medição", apoio: nome,
        ...(r.pode_corrigir ? { deNovo: emBranco(nome, r), manual: r.documento_id } : {}) };
    }
    if (!r.leitura.ok) {
      return r.nota_id === null && r.leitura.motivo !== "fatura"
        ? { icone: "erro", titulo: `${nome}: ${motivoLeitura(r.leitura.motivo)}: ${
            MAIS_DE_UMA_NOTA.test(r.leitura.motivo ?? "") ? "anexe um PDF para cada uma" : "informe número, data e valor"}`,
            ...(r.digitar_de_novo ? { deNovo: emBranco(nome, r) } : { apoio: "Informar número, data e valor" }), manual: r.documento_id }
        : r.frc_renumerada
          ? { icone: "feito", titulo: `FRC assinada nº ${r.frc_renumerada} anexada; FRC gerada de novo com o nº ${r.frc_renumerada}`, apoio: nome }
          : { icone: "info", titulo: "Anexado como fatura do consórcio", apoio: nome };
    }
    if (r.nota_id === null) return { icone: "info", titulo: `Nota ${r.leitura.numero} lida e guardada (o emissor não é a Lotufo)`, apoio: nome };
    const divergentes = r.conferencia.filter(d => d.grau === "divergente").map(d => CAMPO[d.campo] ?? d.campo);
    const arred = r.conferencia.filter(d => d.grau === "arredondamento").map(d => CAMPO[d.campo] ?? d.campo);
    const outra = r.medicao_id !== undefined && r.medicao_id !== medicao.id ? nomes?.[r.medicao_id] || "à outra medição do par" : null;
    const titulo = `Nota ${r.leitura.numero} lida e vinculada${outra ? ` (${outra})` : ""}; `
      + (divergentes.length ? `diverge ${semEspelho(r.conferencia) ? "da medição" : "do espelho"} em ${divergentes.join(", ")}`
        : arred.length ? `confere com o espelho (arredondamento de 1 centavo em ${arred.join(", ")})` : "confere com o espelho");
    const resto = r.estado === "nota_emitida" ? "notas completas: medição em Nota emitida"
      : r.faltam > 0 ? `falta${r.faltam === 1 ? "" : "m"} ${r.faltam} nota${r.faltam === 1 ? "" : "s"}` : "";
    const apoio = [nome, divergentes.length ? "valide no botão Validar" : "", resto].filter(Boolean).join(" · ");
    return { icone: divergentes.length ? "erro" : "feito", titulo, apoio };
  };

  // `comoFrc`: a marca "é a fatura do consórcio" vale para a area de soltar; o "Anexar" da linha de uma nota esperada
  // sempre manda nota fiscal (code-review)
  const anexarArquivos = (arquivos: File[], comoFrc: boolean) => {
    const recusados: Linha[] = arquivos.filter(f => !pdf(f)).map(f => ({ icone: "erro", titulo: `${f.name}: não é PDF, não foi anexado.` }));
    if (recusados.length > 0) setLinhas(l => [...l, ...recusados]);
    const pdfs = arquivos.filter(pdf);
    if (pdfs.length === 0 || acao !== null) return;
    setRecusa(null);
    fila.juntar(pdfs, comoFrc);
  };

  // Um por vez, na ordem: cada resposta vira uma linha do resultado, e o primeiro que nao le abre o formulario de digitacao.
  // `fatura`: a marca "é a fatura do consórcio" de quando o PDF foi solto
  const fila = useFilaDeEnvio<boolean>({
    frases: { depois: "Lendo…" },
    enviar: async (envio, arquivo, fatura) => {
      const fd = new FormData();
      fd.append("arquivo", arquivo);
      fd.append("tipo_doc", fatura ? "fatura" : "nfs");
      const r = await envio.enviar<Anexado>(`/api/medicoes/${medicao.id}/notas`, fd, undefined, { reenvia: x => ({ ...x, repetido: false }) });
      // o mesmo PDF sem leitura solto outra vez toma o lugar da linha que ja' pede os dados dele: o formulario e' um so'
      const linha = descrever(arquivo.name, r);
      setLinhas(l => (linha.manual !== undefined && l.some(x => x.manual === linha.manual)
        ? l.map(x => (x.manual === linha.manual ? linha : x)) : [...l, linha]));
      if ((!r.repetido || r.digitar_de_novo) && !r.leitura.ok && r.nota_id === null && !fatura && manual === null) {
        setTentouManual(false);
        setManual(m => m ?? emBranco(arquivo.name, r));
      }
    },
    aoAcabar: async ({ entraram }) => {
      if (entraram.length === 0) return;
      await relerAberto().catch(e => setRecusa({ onde: "anexo", texto: mensagemDeErro(e) }));
      aoMudar();
    },
  });
  const ocupado = fila.andando || acao !== null;
  const subindo = <><FilaDoEnvio fila={fila} />{recusa?.onde === "anexo" && <Recusa>{recusa.texto}</Recusa>}</>;

  // no par a nota pode ser da outra metade: sem o periodo desta, quem recusa a data e' o servidor
  const primeiroDia = !medicao.periodo_inicio && nomes ? DATA_MINIMA : inicioDoPeriodo(medicao);
  const erroManual = (m: Manual) => ({
    emissor: dados?.consorcio && !m.emissor ? "Diga quem emitiu a nota." : undefined,
    numero: !/^\d{1,9}$/.test(m.numero) ? "Informe o número da nota, só com algarismos." : undefined,
    emissao: !m.emissao ? "Informe a data de emissão." : m.emissao > hojeLocal() ? "A data de emissão não pode ser futura."
      : anoImpossivel(m.emissao) ?? (m.emissao < primeiroDia
        ? `A data de emissão é anterior ao início do período da medição (${fmtDataPura(primeiroDia)}): confira a data.` : undefined),
    valor: !m.valor ? "Informe o valor bruto." : undefined,
  });
  const enviarManual = async () => {
    if (!manual || manual.emissor === "outra") return;
    const m = manual;
    setTentouManual(true);
    const erros = erroManual(m);
    const valorCampo = document.getElementById(`nota-valor-${medicao.id}`) as HTMLInputElement | null;
    const valorInvalido = !!valorCampo && !valorCampo.checkValidity();
    const primeiro = erros.emissor ? "emissor" : erros.numero ? "numero" : erros.emissao ? "emissao" : erros.valor || valorInvalido ? "valor" : null;
    if (primeiro) { document.getElementById(`nota-${primeiro}-${medicao.id}`)?.focus(); return; }
    await agir("manual", async () => {
      // `trocou`: o PDF que tinha o numero de agora ficou com o que este tinha
      const r = await api<{ nota_id: number; conferencia: Diferenca[]; faltam: number; estado: string; medicao_id?: number;
        trocou?: { nome: string; numero: number } | null }>(
        `/api/medicoes/${m.medicao_id}/notas/manual`,
        { method: "POST", body: JSON.stringify({ documento_id: m.documento_id, numero: Number(m.numero), emissao: m.emissao, valor: m.valor,
          ...(dados?.consorcio ? { emissor: m.emissor } : {}) }) });
      setLinhas(l => [...l.map(x => (x.manual === m.documento_id ? { ...x, manual: undefined } : x)), {
        icone: "feito", titulo: `Nota ${Number(m.numero)} registrada manualmente e vinculada`
          + (r.medicao_id !== undefined && r.medicao_id !== medicao.id ? ` (${nomes?.[r.medicao_id] || "à outra medição do par"})` : "")
          + (r.estado === "nota_emitida" ? "; medição em Nota emitida" : ""), apoio: `${m.nome} · ${dataBR(m.emissao)}` },
        ...(r.trocou ? [{ icone: "alerta" as const, titulo: `${r.trocou.nome} ficou com o número ${r.trocou.numero}`,
          apoio: "Os dois PDFs trocaram de número: confira o dele" }] : [])]);
      setManual(null);
    });
  };

  // obra de consorcio: a nota de outra empresa fica so' como arquivo, e a resposta fica guardada (o PDF para de pedir os dados)
  const guardarDeOutra = (m: Manual) => agir("manual", async () => {
    await api(`/api/medicoes/${m.medicao_id}/notas/de-outra-empresa`, { method: "POST", body: JSON.stringify({ documento_id: m.documento_id }) });
    setLinhas(l => l.filter(x => x.manual !== m.documento_id));
    setManual(null);
    mensagem({ titulo: "Arquivo guardado.", texto: `${m.nome}: nota de outra empresa do consórcio.` });
  });

  // #996: o "Validar". Grupo 1 segue direto; grupo 2 abre a janela de confirmacao (espelho x nota, sem texto); grupo 3
  // abre a janela que nao deixa seguir. O servidor confere o mesmo (409 no grupo 3 e no 2 sem a confirmacao).
  const aValidar = dados?.a_validar ?? [];
  const grupoValidar = aValidar.reduce<number>((g, x) => Math.max(g, x.grupo), 0);
  // a nota que chegou com a janela aberta pode ser das que nao seguem: a janela acompanha a lista
  const janelaValidar = validando !== null && grupoValidar === 3 ? 3 : validando;
  const enviarValidar = async (confirmar: boolean) => {
    await agir("validar", async () => {
      const r = await api<{ estado: string }>(`/api/medicoes/${medicao.id}/notas/validar`,
        { method: "POST", body: JSON.stringify({ confirmar, vistas: aValidar.map(x => ({ nota_id: x.nota_id, diferencas: x.diferencas })) }) });
      setValidando(null);
      mensagem({ titulo: "Notas validadas.", texto: r.estado !== "nota_emitida" ? rotuloBloco
        : faltaValidar ?? "A medição segue para o Envio da nota." });
    });
  };
  const validar = () => {
    setRecusa(null);
    if (grupoValidar >= 2) setValidando(grupoValidar as 2 | 3);
    else void enviarValidar(false);
  };

  const tirar = (d: { documento_id: number; nome: string }) => agir("tirar", async () => {
    await api(`/api/medicoes/${medicao.id}/notas/documentos/${d.documento_id}/tirar`, { method: "POST", body: "{}" });
    mensagem({ titulo: "PDF tirado das notas.", texto: `${d.nome} não vai no envio ao órgão.`, prazoAbsoluto: prazoDoDesfazer(),
      desfazer: () => void devolver(d) });
  });
  // a recusa sai na mensagem: ao desfazer, a pessoa pode ja' estar em outro passo da pagina
  const devolver = async (d: { documento_id: number; nome: string }) => {
    await trazerDeVolta({ chave: `nota-tirada-${d.documento_id}`, nome: d.nome, feito: "PDF de volta às notas.",
      reler: async () => { await relerAberto().catch(() => {}); aoMudar(); },
      trazer: () => api(`/api/medicoes/${medicao.id}/notas/documentos/${d.documento_id}/desfazer-remocao`, { method: "POST", body: "{}" }),
      voltou: async () => !!(await api<Dados>(`/api/medicoes/${medicao.id}/notas`)).documentos_de_fora?.some(x => x.documento_id === d.documento_id) });
  };

  const enviarDesfazer = async () => {
    if (!desfazer) return;
    setTentouJanela(true);
    if (!desfazer.motivo.trim()) { document.getElementById(`nota-desfazer-${medicao.id}`)?.focus(); return; }
    const d = desfazer;
    await agir("desfazer", async () => {
      await api(`/api/medicoes/${medicao.id}/notas/alocacoes/${d.nota.alocacao_id}/desfazer`,
        { method: "POST", body: JSON.stringify({ motivo: d.motivo.trim() }) });
      setDesfazer(null);
      mensagem({ titulo: "Vínculo desfeito.", texto: `A Nota ${numeroNota(d.nota)} volta para a Conferência com o RM.` });
    });
  };

  const enviarDeclaracao = async () => {
    if (declarar === null) return;
    setTentouJanela(true);
    if (!declarar.trim()) { document.getElementById(`nota-declarar-${medicao.id}`)?.focus(); return; }
    const texto = declarar.trim();
    await agir("declarar", async () => {
      await api(`/api/medicoes/${medicao.id}/notas/completa`, { method: "POST", body: JSON.stringify({ justificativa: texto }) });
      setDeclarar(null);
      mensagem({ titulo: "Notas declaradas completas.", texto: "A medição passa a Nota emitida." });
    });
  };

  const mostraSoltar = podeEditar && (soltar ?? (!feito || (dados?.faltam ?? 0) > 0 || feitas < total || faltaNaFrc || deNovo));
  // pedido do dono (16/12/2026): com a area de envio na tela, o "Anexar" de cada linha sai (ela faz o mesmo)
  const anexarNaLinha = podeEditar && !(comBalao ?? mostraSoltar);
  const soltas = (dados?.notas ?? []).filter(n => !(dados?.esperadas ?? []).some(e => e.nota_id === n.nota_id));
  const valorDoCampo = (e: Esperada, campo: string) => (e as unknown as Record<string, number | string | null>)[campo] ?? null;
  // A conferencia e' gravada quando a nota chega; se o espelho mudou de versao depois e hoje bate com a nota, a diferenca
  // nao aparece (nada de "espelho R$ X · nota R$ X").
  const divergencias = (n: NotaVinculada, e?: Esperada) => n.conferencia.filter(d => d.grau === "divergente"
    && (!e || String(d.nota ?? "").toLowerCase() !== String(valorDoCampo(e, d.campo) ?? "").toLowerCase()));

  const menuDaNota = (n: NotaVinculada) => (
    // o PDF anexado na medicao seguiria no envio ao orgao: o servidor recusa, entao o menu nem aparece
    podeDesfazer && n.documento_id === null ? (
      <MaisAcoes soIcone esquerda rotulo={`Mais ações da Nota ${numeroNota(n)}`}
        itens={[{ rotulo: "Desfazer vínculo", aoEscolher: () => { setTentouJanela(false); setRecusa(null); setDesfazer({ nota: n, motivo: "" }); } }]} />
    ) : null
  );

  // a justificativa escrita (antes da #996) fica como historico; a confirmacao do "Validar" e' a "validada"
  const comEspelho = (n: NotaVinculada, div: Diferenca[]) => n.cancelada
    ? <><Selo pequeno tom="ruim">cancelada</Selo>{n.falta_a_nova && <span className="k-tabela__sub">falta a nova</span>}</>
    : div.length === 0 ? <Selo pequeno tom="bom">confere</Selo>
    : n.validada_em && !div.some(d => QUE_TRAVAM.includes(d.campo)) ? <Selo pequeno tom="neutro">validada</Selo>
    : n.justificativa ? <Selo pequeno tom="neutro">justificada</Selo> : <Selo pequeno tom="ruim">diverge</Selo>;
  const noRm = (n: NotaVinculada) => { const t = NO_RM[n.confirmacao]; return t ? <Selo pequeno tom={t[1]}>{t[0]}</Selo> : <Traco />; };

  // a linha de detalhe da divergencia (k-tabela__detalhe): o campo, o espelho e a nota; a justificativa gravada antes
  // da #996 fica como historico
  const detalhe = (n: NotaVinculada, div: Diferenca[], colunas: number) => (
    <tr className="k-tabela__detalhe">
      <td colSpan={colunas}>
        <div className="k-pilha k-pilha--2">
          {div.map(d => d.campo === "sem_saida"
            ? <p key={d.campo} className="k-texto">{textoSemSaida(numeroNota(n), d)}</p>
            : d.sem_espelho ? <p key={d.campo} className="k-texto"><strong>As notas somam</strong> {valorDe(d.nota)} · {daMedicao([d])} {valorDe(d.espelho)}</p>
            : <p key={d.campo} className="k-texto"><strong>{CAMPO[d.campo] ?? d.campo}:</strong> espelho {valorDe(d.espelho)} · nota {valorDe(d.nota)}</p>
          )}
          {n.justificativa && <p className="k-texto"><Selo pequeno tom="neutro">justificada</Selo> “{n.justificativa}”</p>}
        </div>
      </td>
    </tr>
  );

  // #996: espelho x nota, campo a campo, na janela do "Validar"
  const tabelaValidar = (x: NotaAValidar) => (
    <table className="k-tabela k-tabela--compacta" aria-label={`Nota ${x.numero}: ${semEspelho(x.diferencas) ? "medição e soma das notas" : "espelho e nota"}`}>
      <thead className="k-tabela__cabeca">
        <tr><th scope="col">Campo</th>{(semEspelho(x.diferencas) ? [maiuscula(daMedicao(x.diferencas)), "Soma das notas"] : ["Espelho", "Nota"]).map(t => <th key={t} scope="col" className="k-tabela__num">{t}</th>)}</tr>
      </thead>
      <tbody>
        {x.diferencas.map(d => (
          <tr key={d.campo} className={`k-tabela__linha${d.grau === "divergente" ? " k-tabela__linha--ruim" : ""}`}>
            <th scope="row">{CAMPO[d.campo] ?? d.campo}{d.grau === "arredondamento" && <span className="k-tabela__sub">arredondamento</span>}</th>
            <td className="k-tabela__num" data-rotulo="Espelho">{valorDe(d.espelho)}</td>
            <td className="k-tabela__num" data-rotulo="Nota">{valorDe(d.nota)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  // o PDF falta para o envio: depois dele nao e' pendencia, e a linha so' o diz a quem ainda pode anexar
  const ainda = notaAindaVai(medicao.estado);
  const faltaPdf = (n: NotaVinculada) => (ainda || anexarNaLinha) && (
    <span className="k-tabela__sub">
      <Selo pequeno tom={ainda ? "alerta" : "neutro"}>{ainda ? "falta o PDF" : "sem o PDF"}</Selo>
      {anexarNaLinha && <>{" "}
        <Botao pequeno aria-label={`Anexar o PDF da Nota ${numeroNota(n)}`} aria-disabled={ocupado || undefined}
          onClick={() => anexarLinha.current?.click()}>Anexar</Botao></>}
    </span>
  );
  // na medicao sem espelho toda nota ligada cai aqui, e o envio pede o PDF dela; a fatura do consorcio vai pela FRC
  const pedePdf = (n: NotaVinculada) => n.documento_id === null && dados?.esperadas.length === 0 && !(comFrc && n.da_lotufo === false);

  const COLUNAS = 6;
  // com o ⋯ de alguma linha, a tabela vai solta (sem a caixa que rola, que cortaria o menu), como a das notas de fora
  const comMenu = podeDesfazer && (dados?.esperadas ?? []).some(e => e.nota_id !== null && porId.get(e.nota_id)?.documento_id === null);
  const tabela = dados && dados.esperadas.length > 0 && (
    <div className={`k-cartao k-cartao--sem-recuo${comMenu ? " medicao-tabela-solta" : ""}`}>
      {(() => {
        const t = (
          <table className="k-tabela k-tabela--compacta k-tabela--blocos" aria-label={rotulo ? `Notas esperadas: ${rotulo}` : "Notas esperadas da medição"}>
            <thead className="k-tabela__cabeca">
              <tr>
                <th scope="col">Nota esperada</th><th scope="col" className="k-tabela__num">Valor</th><th scope="col">Nota fiscal</th>
                <th scope="col">Com o espelho</th><th scope="col">No RM</th>
                <th scope="col" className="k-tabela__acao"><span className="k-so-leitor">Ação</span></th>
              </tr>
            </thead>
            <tbody>
              {dados.esperadas.map(e => {
                const n = e.nota_id ? porId.get(e.nota_id) : undefined;
                const div = n ? divergencias(n, e) : [];
                const empresa = `${emissorNome(e.emissor)} · ${e.municipio}`;
                return (
                  <Fragment key={e.chave}>
                    <tr className={`k-tabela__linha${div.length && !n?.justificativa && !n?.validada_em ? " k-tabela__linha--ruim" : ""}`}>
                      <th scope="row"><span className="k-tabela__titulo">{naturezaNome(e.natureza, e.rotulo)}</span><span className="k-tabela__sub">{empresa}</span></th>
                      <td className="k-tabela__num" data-rotulo="Valor">{brl(e.valor)}</td>
                      <td data-rotulo="Nota fiscal">{n ? (
                        <>
                          <strong>nº {numeroNota(n)}</strong> · {dataBR(n.emissao)}{comoEntrou(n) && <span className="k-tabela__sub">{comoEntrou(n)}</span>}
                          {/* #996: a nota so' do RM nao tem o PDF que o Envio da nota leva: falta aqui, com o "Anexar" */}
                          {n.documento_id === null && faltaPdf(n)}
                        </>
                      ) : (
                        <>
                          <Selo pequeno tom="alerta">aguardando</Selo>
                          {anexarNaLinha && <>{" "}
                            <Botao pequeno aria-label={`Anexar a nota de ${empresa}`} aria-disabled={ocupado || undefined}
                              onClick={() => anexarLinha.current?.click()}>Anexar</Botao></>}
                        </>
                      )}</td>
                      <td data-rotulo="Com o espelho">{n ? comEspelho(n, div) : <Traco />}</td>
                      <td data-rotulo="No RM">{n ? noRm(n) : <Selo pequeno tom="neutro">aguardando o RM</Selo>}</td>
                      <td className="k-tabela__acao">{n && menuDaNota(n)}</td>
                    </tr>
                    {n && div.length > 0 && detalhe(n, div, COLUNAS)}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        );
        return comMenu ? t : <div className="k-cartao__rolagem">{t}</div>;
      })()}
    </div>
  );

  // as notas que o RM vinculou a' medicao e que nao estao no espelho
  const extras = soltas.length > 0 && (
    <Bloco titulo="Notas vinculadas fora das esperadas">
      {/* issue #1072: o ⋯ so' existe na nota vinculada pelo RM; a do PDF anexado sai pela correcao de cadastro do dono */}
      <Nota>{(soltas.every(n => n.documento_id === null)
        ? `O RM vinculou ${soltas.length === 1 ? "esta nota" : "estas notas"} à medição, mas ${soltas.length === 1 ? "ela não está" : "elas não estão"} no espelho. `
        : `${soltas.length === 1 ? "Esta nota está vinculada" : "Estas notas estão vinculadas"} à medição, mas não ${soltas.length === 1 ? "corresponde" : "correspondem"} a nenhuma nota esperada pelo espelho. `)
        + (soltas.some(n => n.documento_id === null)
          ? (podeDesfazer ? "Se a nota vinculada pelo RM não for desta medição, use ⋯ › Desfazer vínculo." : "Se a nota vinculada pelo RM não for desta medição, a administração desfaz o vínculo.")
          : "")
        + (soltas.some(n => n.documento_id !== null) ? `${soltas.some(n => n.documento_id === null) ? " " : ""}A nota de PDF anexado que não for desta medição sai pela correção de cadastro do dono.` : "")}</Nota>
      <div className="k-cartao k-cartao--sem-recuo medicao-tabela-solta">
        <table className="k-tabela k-tabela--compacta k-tabela--blocos" aria-label="Notas vinculadas fora das esperadas">
          <tbody>
            {soltas.map(n => {
              const div = divergencias(n);
              return (
                <Fragment key={n.nota_id}>
                  <tr className="k-tabela__linha">
                    <th scope="row"><span className="k-tabela__titulo">Nota {numeroNota(n)} · {dataBR(n.emissao)}</span>{n.municipio && <span className="k-tabela__sub">{n.municipio}</span>}</th>
                    <td className="k-tabela__num" data-rotulo="Valor">{brl(n.valor_centavos)}</td>
                    <td data-rotulo="Vínculo">{comoEntrou(n) === "vinculada pelo RM" ? "vinculada pelo RM a esta medição" : comoEntrou(n)}{pedePdf(n) && faltaPdf(n)}
                      {n.cancelada && <span className="k-tabela__sub"><Selo pequeno tom="ruim">cancelada</Selo></span>}</td>
                    <td data-rotulo="No RM">{noRm(n)}</td>
                    <td className="k-tabela__acao">{menuDaNota(n)}</td>
                  </tr>
                  {div.length > 0 && detalhe(n, div, 5)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Bloco>
  );

  const formManual = (m: Manual) => {
    const erros = tentouManual ? erroManual(m) : { emissor: undefined, numero: undefined, emissao: undefined, valor: undefined };
    const deOutra = m.emissor === "outra";
    return (
      <form className="k-form k-pilha k-pilha--3 medicao-lista__mais" noValidate aria-label={`Informar número, data e valor de ${m.nome}`}
        onSubmit={ev => { ev.preventDefault(); void enviarManual(); }}>
        {dados?.consorcio && (
          <fieldset className="k-form__conjunto" data-estado={erros.emissor ? "erro" : undefined}>
            <legend className="k-form__legenda">Quem emitiu a nota <span className="k-campo__obrigatorio">*</span></legend>
            <div className="k-form__opcoes" role="radiogroup" aria-label="Quem emitiu a nota">
              {([["lotufo", "Lotufo"], ["outra", "Outra empresa do consórcio"]] as const).map(([valor, texto], i) => (
                <label key={valor} className="k-escolha">
                  <input id={i === 0 ? `nota-emissor-${medicao.id}` : undefined} className="k-escolha__bola" type="radio"
                    name={`nota-emissor-${medicao.id}`} checked={m.emissor === valor} aria-invalid={erros.emissor ? true : undefined}
                    onChange={() => setManual({ ...m, emissor: valor })} />
                  <span className="k-escolha__texto">{texto}</span>
                </label>
              ))}
            </div>
            {erros.emissor && <MensagemCampo>{erros.emissor}</MensagemCampo>}
          </fieldset>
        )}
        {deOutra ? <p className="k-texto">A nota de outra empresa fica só como arquivo, sem entrar nas notas da Lotufo.</p> : <Grade n={3}>
          <Campo rotulo="Número da nota" id={`nota-numero-${medicao.id}`} obrigatorio erro={erros.numero}>
            <input id={`nota-numero-${medicao.id}`} name="numero" className="k-campo__entrada k-num" autoComplete="off" spellCheck={false}
              inputMode="numeric" placeholder="Ex.: 2324…" value={m.numero} aria-invalid={erros.numero ? true : undefined}
              onChange={ev => setManual({ ...m, numero: ev.target.value })} />
          </Campo>
          <Campo rotulo="Emissão" id={`nota-emissao-${medicao.id}`} obrigatorio erro={erros.emissao}>
            <input id={`nota-emissao-${medicao.id}`} name="emissao" type="date" className="k-campo__entrada" autoComplete="off" min={primeiroDia} max={hojeLocal()}
              value={m.emissao} aria-invalid={erros.emissao ? true : undefined} onChange={ev => setManual({ ...m, emissao: ev.target.value })} />
          </Campo>
          <Campo rotulo="Valor bruto" id={`nota-valor-${medicao.id}`} obrigatorio erro={erros.valor}>
            <CampoValor id={`nota-valor-${medicao.id}`} name="valor" className="k-campo__entrada k-num" placeholder="R$ 0,00…"
              value={m.valor} onChange={v => setManual({ ...m, valor: v })} />
          </Campo>
        </Grade>}
        {recusa?.onde === "manual" && <Recusa>{recusa.texto}</Recusa>}
        <div className="k-botao-lista">
          {!deOutra && <Botao type="submit" pequeno ocupado={acao === "manual"} aria-disabled={ocupado && acao !== "manual" ? true : undefined}>Registrar nota</Botao>}
          {deOutra
            ? <Botao pequeno ocupado={acao === "manual"} aria-disabled={ocupado && acao !== "manual" ? true : undefined}
                onClick={() => void guardarDeOutra(m)}>Manter somente o arquivo</Botao>
            : <BotaoLink onClick={() => { setManual(null); setLinhas(l => l.map(x => (x.manual === m.documento_id ? { ...x, manual: undefined } : x))); }}>
                Manter somente o arquivo</BotaoLink>}
        </div>
      </form>
    );
  };
  const manualNaLista = manual !== null && linhas.some(l => l.manual === manual.documento_id);

  const itemLinha = (l: Linha, i: number, extra?: ReactNode) => (
    <li key={i} className={`k-lista__item${extra ? " medicao-lista__item--quebra" : ""}`}>
      <span className="k-lista__icone"><IconeKit nome={l.icone} /></span>
      <span className="k-lista__textos"><span className="k-lista__titulo">{l.titulo}</span>{l.apoio && <span className="k-lista__apoio">{l.apoio}</span>}</span>
      {extra}
    </li>
  );
  // regiao viva sempre montada: o resultado de cada PDF e' anunciado quando chega
  const resultados = (
    <div role="status">
      {(linhas.length > 0 || (podeEditar && manual && !manualNaLista)) && (
        <ul className="k-lista k-lista--compacta">
          {linhas.map((l, i) => itemLinha(l, i, !podeEditar || l.manual === undefined ? undefined
            : manual && l.manual === manual.documento_id ? formManual(manual)
            // o arquivo de novo nao entra na lista "PDFs sem leitura" enquanto a nota antiga o tem: abre-se por aqui, tambem com
            // outro formulario aberto (a recusa de um numero manda acertar primeiro este)
            : l.deNovo && <span className="k-lista__acao"><BotaoLink disabled={ocupado} onClick={() => { setTentouManual(false); setRecusa(null); setManual(l.deNovo!); }}>
                Informar número, data e valor</BotaoLink></span>))}
          {podeEditar && manual && !manualNaLista && itemLinha({ icone: "erro", titulo: `${manual.nome}: PDF sem leitura`, apoio: "Informar número, data e valor" },
            linhas.length, formManual(manual))}
        </ul>
      )}
    </div>
  );

  const semLeitura = podeEditar && !manual ? (dados?.documentos_sem_nota ?? []) : [];
  const deFora = dados?.documentos_de_fora ?? [];
  const podeDeclarar = podeEditar && !!dados && dados.pode_declarar && dados.faltam > 0 && dados.notas.length > 0;

  return (
    <section className="k-pilha k-pilha--4" aria-label={rotuloBloco}>
      {rotulo && <CabecaBloco titulo={rotulo} />}
      {!dados && !erroCarga && <Carregando rotulo="Carregando as notas…" />}
      {erroCarga && <Falha aoTentar={tentar} tentando={tentando}>{erroCarga}</Falha>}
      {dados && dados.esperadas.length === 0 && soltas.length === 0 && <Vazio>Nenhuma nota esperada.</Vazio>}
      {tabela}
      {extras}
      {/* o "Anexar" de cada linha abre este seletor: um PDF, sempre como nota fiscal (fica fora da area de soltar: a
          nota so' do RM pede o PDF tambem depois que o passo fechou, #996) */}
      {podeEditar && <input ref={anexarLinha} type="file" hidden accept="application/pdf" aria-label={`Anexar a nota: ${rotuloBloco}`}
        onChange={ev => { const a = Array.from(ev.currentTarget.files ?? []); ev.currentTarget.value = ""; anexarArquivos(a.slice(0, 1), false); }} />}

      {podeEditar && aValidar.length > 0 && (
        <div className="k-pilha k-pilha--2">
          <div className="k-botao-lista">
            <Botao tom="cheio" ocupado={acao === "validar"} aria-disabled={ocupado && acao !== "validar" ? true : undefined}
              onClick={validar}>Validar</Botao>
          </div>
          {recusa?.onde === "validar" && validando === null && <Recusa>{recusa.texto}</Recusa>}
        </div>
      )}

      {mostraSoltar && (
        <Bloco>
          {/* pedido do dono (16/12/2026, #1072): sem a frase "O RM importa a nota automaticamente…" */}
          {/* o andamento toma o lugar dela, quando aparece */}
          {!fila.envio.aVista && (
            <Soltar texto={textoSoltar ?? "Arraste os PDFs das notas"} forte={forte} varios aceitar=".pdf,application/pdf"
              sub="Vários PDFs de uma vez; o sistema lê o número, vincula e confere com o espelho e o RM"
              aoEscolher={a => anexarArquivos(a, frc)} />
          )}
          {subindo}
          {comFrc && (
            <label className="k-marcar">
              <input className="k-marcar__caixa" type="checkbox" name="frc" checked={frc} onChange={ev => setFrc(ev.target.checked)} />
              <span className="k-marcar__texto">É a fatura do consórcio (FRC)</span>
            </label>
          )}
          {resultados}
        </Bloco>
      )}
      {!mostraSoltar && <>{podeEditar && subindo}{resultados}</>}

      {semLeitura.length > 0 && (
        <ul className="k-lista k-lista--compacta" aria-label="PDFs sem leitura">
          {semLeitura.map(d => (
            <li key={d.documento_id} className="k-lista__item">
              <span className="k-lista__icone"><IconeKit nome={d.outra_empresa ? "arquivo" : "alerta"} /></span>
              <span className="k-lista__textos">
                <span className="k-lista__titulo"><Baixar href={`/api/medicoes/${medicao.id}/documentos/${d.documento_id}`} nome={d.nome}>{d.nome}</Baixar></span>
                <span className="k-lista__apoio">{d.outra_empresa ? "Nota de outra empresa do consórcio"
                  : d.numero ? `Informado como NF ${d.numero}: confira o número` : "PDF sem leitura"}</span>
              </span>
              <span className="k-lista__acao">
                <BotaoLink disabled={ocupado} onClick={() => { setTentouManual(false); setRecusa(null); setManual({ documento_id: d.documento_id, medicao_id: medicao.id, nome: d.nome, numero: "", emissao: "", valor: "",
                  emissor: d.outra_empresa ? "lotufo" : undefined }); }}>
                  {d.outra_empresa ? "É nota da Lotufo" : "Informar número, data e valor"}</BotaoLink>
              </span>
            </li>
          ))}
        </ul>
      )}

      {deFora.length > 0 && (
        <ul className="k-lista k-lista--compacta" aria-label="Notas de empresa fora do contrato">
          {deFora.map(d => (
            <li key={d.documento_id} className="k-lista__item">
              <span className="k-lista__icone"><IconeKit nome="alerta" /></span>
              <span className="k-lista__textos">
                <span className="k-lista__titulo"><Baixar href={`/api/medicoes/${medicao.id}/documentos/${d.documento_id}`} nome={d.nome}>{d.nome}</Baixar></span>
                <span className="k-lista__apoio">Nota de empresa fora do contrato</span>
              </span>
              {podeEditar && (
                <span className="k-lista__acao">
                  <BotaoLink disabled={ocupado} aria-label={`Tirar ${d.nome} das notas`} onClick={guardandoOFoco(() => void tirar(d))}>Tirar das notas</BotaoLink>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {recusa?.onde === "tirar" && <Recusa>{recusa.texto}</Recusa>}

      {podeDeclarar && (
        <p className="k-texto">
          <BotaoLink disabled={ocupado} onClick={() => { setTentouJanela(false); setRecusa(null); setDeclarar(""); }}>Declarar as notas completas</BotaoLink>
          {" "}<span className="k-texto k-texto--pequeno k-texto-fraco">· com justificativa, quando uma nota esperada não for emitida</span>
        </p>
      )}

      {aoFechar && <Rodape><Botao onClick={aoFechar}>Fechar</Botao></Rodape>}

      {desfazer && (
        <Janela titulo="Desfazer vínculo" largura="media" formulario presa={acao === "desfazer"} aoFechar={() => setDesfazer(null)}
          texto={[`Nota ${numeroNota(desfazer.nota)}`, brl(desfazer.nota.valor_centavos), comoEntrou(desfazer.nota)].filter(Boolean).join(" · ")}
          pe={<>
            <Botao disabled={acao === "desfazer"} onClick={() => setDesfazer(null)}>Cancelar</Botao>
            <Botao tom="cheio" ocupado={acao === "desfazer"} onClick={() => void enviarDesfazer()}>Desfazer vínculo</Botao>
          </>}>
          <div className="k-form k-pilha k-pilha--4">
            <p className="k-texto">A nota deixa de faturar esta medição e volta para a Conferência com o RM.</p>
            <Campo rotulo="Motivo" id={`nota-desfazer-${medicao.id}`} obrigatorio tipo="area"
              erro={tentouJanela && !desfazer.motivo.trim() ? "Informe o motivo." : undefined}>
              <textarea id={`nota-desfazer-${medicao.id}`} name="motivo" className="k-campo__entrada" maxLength={1000} value={desfazer.motivo}
                onChange={ev => setDesfazer({ ...desfazer, motivo: ev.target.value })} />
            </Campo>
            {recusa?.onde === "desfazer" && <Recusa>{recusa.texto}</Recusa>}
          </div>
        </Janela>
      )}

      {janelaValidar === 2 && (
        <Janela titulo="Validar as notas" texto={rotuloBloco} largura="media" presa={acao === "validar"} aoFechar={() => setValidando(null)}
          pe={<>
            <Botao disabled={acao === "validar"} onClick={() => setValidando(null)}>Cancelar</Botao>
            <Botao tom="cheio" ocupado={acao === "validar"} onClick={() => void enviarValidar(true)}>Confirmar</Botao>
          </>}>
          <div className="k-pilha k-pilha--4">
            <p className="k-texto">A nota difere do espelho acima do arredondamento.</p>
            {aValidar.filter(x => x.diferencas.length > 0).map(x => (
              <div key={x.nota_id} className="k-pilha k-pilha--2">
                <p className="k-texto"><strong>Nota {x.numero}</strong> · {dataBR(x.emissao)} · {brl(x.valor_centavos)}</p>
                {tabelaValidar(x)}
              </div>
            ))}
            {recusa?.onde === "validar" && <Recusa>{recusa.texto}</Recusa>}
          </div>
        </Janela>
      )}

      {janelaValidar === 3 && (
        <Janela titulo="A nota não segue" texto={rotuloBloco} largura="media" aoFechar={() => setValidando(null)}
          pe={<Botao onClick={() => setValidando(null)}>Fechar</Botao>}>
          <div className="k-pilha k-pilha--4">
            {aValidar.filter(x => x.grupo === 3 && semEspelho(x.diferencas)).slice(0, 1).map(({ diferencas: difs }) => (passaEm(difs) > 0
              ? <Aviso key="soma" tom="ruim" titulo={`As notas passam da ${daMedicao(difs)} em ${brl(passaEm(difs))}`}>
                  Reemita a que está errada. Se uma delas é de outra medição, a correção de cadastro do dono a desliga desta.</Aviso>
              : <Aviso key="soma" tom="ruim" titulo={`As notas não somam ${difs.some(d => d.da_empresa) ? "a" : "o valor da"} ${daMedicao(difs)}`}>Anexe a nota que falta ou reemita a que está errada.</Aviso>))}
            {aValidar.some(x => x.grupo === 3 && !semSaida(x.diferencas) && !semEspelho(x.diferencas)) && (
              <Aviso tom="ruim" titulo="Valor, tomador ou município diferente do espelho">
                {medicao.estado === "nota_emitida" ? NAO_SEGUE_NOTA_EMITIDA : NAO_SEGUE}
                {aValidar.some(x => x.grupo === 3 && x.digitada) && " Se o valor foi digitado errado, solte o PDF de novo e informe os dados."}
              </Aviso>
            )}
            {aValidar.filter(x => x.grupo === 3).map(x => {
              const sem = semSaida(x.diferencas);
              return (
                <div key={x.nota_id} className="k-pilha k-pilha--2">
                  <p className="k-texto"><strong>Nota {x.numero}</strong> · {dataBR(x.emissao)} · {brl(x.valor_centavos)}</p>
                  {sem ? <Aviso tom="ruim" titulo="Nota sem correspondência no espelho">{textoSemSaida(x.numero, sem)}</Aviso>
                    : tabelaValidar(x)}
                </div>
              );
            })}
          </div>
        </Janela>
      )}

      {declarar !== null && (
        <Janela titulo="Declarar as notas completas" texto={rotuloBloco} largura="media" formulario presa={acao === "declarar"} aoFechar={() => setDeclarar(null)}
          pe={<>
            <Botao disabled={acao === "declarar"} onClick={() => setDeclarar(null)}>Cancelar</Botao>
            <Botao tom="cheio" ocupado={acao === "declarar"} onClick={() => void enviarDeclaracao()}>Declarar completas</Botao>
          </>}>
          <div className="k-form k-pilha k-pilha--4">
            <p className="k-texto">{`Falta${dados?.faltam === 1 ? "" : "m"} ${dados?.faltam ?? 0} nota${dados?.faltam === 1 ? "" : "s"} esperada${dados?.faltam === 1 ? "" : "s"}. A medição passa a Nota emitida com as notas que já chegaram.`}</p>
            <Campo rotulo="Justificativa" id={`nota-declarar-${medicao.id}`} obrigatorio tipo="area"
              erro={tentouJanela && !declarar.trim() ? "Informe a justificativa." : undefined}>
              <textarea id={`nota-declarar-${medicao.id}`} name="declaracao" className="k-campo__entrada" maxLength={1000} value={declarar}
                placeholder="Ex.: a nota do reajuste não será emitida nesta competência…" onChange={ev => setDeclarar(ev.target.value)} />
            </Campo>
            {recusa?.onde === "declarar" && <Recusa>{recusa.texto}</Recusa>}
          </div>
        </Janela>
      )}
    </section>
  );
}


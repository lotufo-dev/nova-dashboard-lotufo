import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, apiForm, ApiErro, baixarArquivoForm, mensagemDeErro } from "./api";
import {
  avisosDasAncoras, formulario, PAPEIS, RODAPE, ROTULO_MOTIVO, ROTULO_PAPEL, SEM_NOMES, URL_BASE as URL_ANCORAS, type Motivo, type PaginaAncora, type Papel,
} from "./ancoras";
import { FalhaAoBaixar, useBaixar } from "./arquivosKit";
import CampoValor from "./CampoValor";
import { brl, contar } from "./formato";
import { acompanhaOArquivo } from "./leituraPlanilha";
import type { Liberacao, Reserva, Saida } from "./LiberarEnvio";
import { brlCampo, valorEditavel, type Agir } from "./MedicaoAtos";
import { APROVADO_NEGATIVO, type Metade } from "./medicao";
import { Arquivo, Botao, BotaoLink, Campo, Grade, MensagemCampo, Recusa, Soltar, Tirar } from "./medicaoKit";
import type { Medicao } from "./Medicoes";
import { recusaEm, useNaVista } from "./naVista";
import { Aviso, Janela } from "./pecasKit";
import { anoImpossivel, DATA_MINIMA, fmtDataPura, fmtMesExtenso, hojeLocal } from "./tempo";
import { coladoRecusado } from "./valorColado";

// As janelas do "Mais ações" e o "Preparar PDF para assinatura" da pagina da medicao refeita no kit (prototipo aprovado
// em 03/12/2026, prototipos/medicao/final-kit, janelas.js): cada uma desenha a Janela do kit inteira (titulo, "<obra> ·
// <medicao>", corpo e o pe' com "Cancelar" e o ato). As chamadas de API, as validacoes e as frases de confirmacao sao as
// dos formularios da identidade antiga (MedicaoAtos.tsx, LiberarEnvio.tsx, AncorasDocusign.tsx), que continuam nas telas
// que ainda os usam. Quem abre passa `agir` (grava, recarrega e diz se a gravacao foi aceita) e o `erro` da ultima
// recusa, que aparece dentro da janela, perto dos botoes, sem perder o digitado.

/** O que toda janela recebe. `titulo` e' o da pagina ("7ª medição e reajuste"); `obra`, "034/2025 · Restauração da MT-246". */
export type BaseJanela = {
  m: Medicao; titulo: string; obra: string; salvando: boolean; agir: Agir; aoFechar: () => void; erro: string;
};

const MIN_TEXTO = 10;          // o servidor recusa menos que isso (recebimento, envio sem a outra, liberacao do envio)
const MIN_MOTIVO_BAIXA = 3;    // POST /api/medicoes/{id}/baixa: "Informe o motivo." abaixo disso

/** Conta por caractere (code point), como o len() do servidor. */
const tamanho = (t: string) => [...t.trim()].length;

/** "7ª medição" e "reajuste da 7ª medição": o nome de UMA metade dentro de uma frase. */
function nomeDaMetade(m: { numero: number; tipo: string }): string {
  if (m.tipo === "reajuste") return `reajuste da ${m.numero}ª medição`;
  return `${m.numero}ª medição${m.tipo === "projeto" ? " de projeto" : ""}`;
}
const artigo = (m: { tipo: string }) => (m.tipo === "reajuste" ? "o" : "a");

/** O pe' padrao: "Cancelar" (contorno) e o ato (cheio, ou vermelho com `perigo`), que envia o formulario do corpo. */
function Pe({ form, ato, salvando, perigo, voltar = "Cancelar", focoNoVoltar, aoFechar }: {
  form: string; ato: ReactNode; salvando: boolean; perigo?: boolean; voltar?: string; focoNoVoltar?: boolean; aoFechar: () => void;
}) {
  return (
    <>
      <Botao tom="contorno" disabled={salvando} onClick={aoFechar} data-foco-inicial={focoNoVoltar ? "" : undefined}>{voltar}</Botao>
      <Botao tom={perigo ? "perigo" : "cheio"} type="submit" form={form} ocupado={salvando}>{ato}</Botao>
    </>
  );
}

/** O formulario do corpo (o botao do pe' o envia pelo atributo `form`), com a recusa do servidor no fim, junto do pe'. */
function Corpo({ id, aoEnviar, erro, children }: { id: string; aoEnviar: () => void; erro?: string; children: ReactNode }) {
  return (
    <form id={id} className="k-pilha k-pilha--4" noValidate onSubmit={(ev: FormEvent) => { ev.preventDefault(); aoEnviar(); }}>
      {children}
      {erro && <Recusa>{erro}</Recusa>}
    </form>
  );
}

const invalido = (erro: string | undefined, id: string) =>
  erro ? { "aria-invalid": true as const, "aria-describedby": `${id}-erro` } : {};

// ------------------------------------------------------------------------------------------------- corrigir o valor

/** Corrigir o valor aprovado (`campo="atestado"`) ou o solicitado (`"protocolado"`). `metades`: o grupo da pagina (no par,
 *  a medicao e o reajuste); so' entram as que aceitam a edicao, e com mais de uma a janela pergunta de qual metade
 *  (.k-segmentos), como no prototipo. Na pagina do par o campo diz de qual metade e' o valor, tambem com uma so' editavel.
 *  Corrigir grava cada metade que mudou. Mesma chamada do FormValor: PUT /api/medicoes/{id}/valor. */
export function JanelaCorrigirValor({ m, titulo, obra, salvando, agir, aoFechar, erro, campo, metades }: BaseJanela & {
  campo: "protocolado" | "atestado"; metades?: Medicao[];
}) {
  const id = useId();
  const opcoes = (metades ?? [m]).filter(x => valorEditavel(x, campo, true));
  const lista = opcoes.length ? opcoes : [m];
  const [qual, setQual] = useState(() => (lista.some(x => x.id === m.id) ? m.id : lista[0].id));
  const alvo = lista.find(x => x.id === qual) ?? lista[0];
  const centavos = (x: Medicao) => (campo === "protocolado" ? x.valor_protocolado_centavos : x.valor_atestado_centavos);
  const [valores, setValores] = useState<Record<number, string>>(() => Object.fromEntries(lista.map(x => [x.id, brlCampo(centavos(x))])));
  const [datas, setDatas] = useState<Record<number, string>>(() => Object.fromEntries(lista.map(x => [x.id, x.atestado_em ?? ""])));
  const [tentou, setTentou] = useState(false);
  const [saiuDaData, setSaiuDaData] = useState<number | null>(null);    // o ano se digita algarismo por algarismo: so' se confere no fim
  const valor = valores[alvo.id] ?? "";
  const aprovado = campo === "atestado";
  const negativo = (x: Medicao) => aprovado && /^-.*\d/.test(valores[x.id] ?? "");
  const erroValor = negativo(alvo) ? APROVADO_NEGATIVO : tentou && !valor ? "Informe o valor." : undefined;
  const faltaNaData = (x: Medicao) => {
    const d = datas[x.id] ?? "";
    return !aprovado ? undefined : d > hojeLocal() ? "A data da aprovação não pode ser futura." : anoImpossivel(d);
  };
  const erroData = tentou || saiuDaData === alvo.id ? faltaNaData(alvo) : undefined;
  const rotulo = aprovado ? "Valor aprovado" : "Valor solicitado";
  const rotuloDe = (x: Medicao) => (metades && metades.length > 1 ? `${rotulo} ${x.tipo === "reajuste" ? "do reajuste" : `da ${nomeDaMetade(x)}`}` : rotulo);

  async function salvar() {
    setTentou(true);
    if (coladoRecusado(`${id}-valor`)) return;
    const mudou = (x: Medicao) => (valores[x.id] ?? "") !== brlCampo(centavos(x)) || (aprovado && (datas[x.id] ?? "") !== (x.atestado_em ?? ""));
    const mudadas = lista.filter(mudou);
    const gravar = mudadas.length ? mudadas : [alvo];
    const semValor = gravar.find(x => !valores[x.id] || negativo(x));
    if (semValor) { setQual(semValor.id); document.getElementById(`${id}-valor`)?.focus(); return; }
    const comDataErrada = gravar.find(faltaNaData);
    if (comDataErrada) { setQual(comDataErrada.id); document.getElementById(`${id}-data`)?.focus(); return; }
    // uma de cada vez, com a pagina relida no meio: se a segunda for recusada, a primeira ja' aparece gravada
    for (const x of gravar) {
      const data = datas[x.id];
      const ok = await agir(() => api(`/api/medicoes/${x.id}/valor`, {
        method: "PUT", body: JSON.stringify({
          campo, valor: valores[x.id],
          // a data so' viaja com o aprovado (o servidor recusa com o solicitado) e so' preenchida: vazia, a anterior fica
          ...(aprovado && data ? { data } : {}),
        }),
      }), `${rotuloDe(x)} corrigido.`);
      if (!ok) { setQual(x.id); return; }
    }
    aoFechar();
  }

  return (
    <Janela titulo={aprovado ? "Corrigir o valor aprovado" : "Corrigir o valor solicitado"} largura="media" formulario presa={salvando} aoFechar={aoFechar}
      texto={`${obra} · ${titulo}${aprovado ? " · aprovado registrado sem o PDF do boletim" : ""}`}
      pe={<Pe form={id} ato="Corrigir" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        {lista.length > 1 && (
          <div className="k-campo">
            <span className="k-campo__rotulo" id={`${id}-metade`}>De qual metade</span>
            <div className="k-segmentos" role="group" aria-labelledby={`${id}-metade`}>
              {lista.map(x => (
                <button key={x.id} type="button" className="k-segmentos__opcao" aria-pressed={x.id === alvo.id}
                  onClick={() => { if (!coladoRecusado(`${id}-valor`)) setQual(x.id); }}>
                  {x.tipo === "reajuste" ? "Reajuste" : `${x.numero}ª medição`}
                </button>
              ))}
            </div>
          </div>
        )}
        <Grade n={aprovado ? 2 : 1}>
          <Campo rotulo={`${rotuloDe(alvo)} (R$)`} id={`${id}-valor`} obrigatorio erro={erroValor}
            ajuda={aprovado ? undefined : "Somente quando o valor não vier da planilha nem do espelho"}>
            {/* o reajuste aceita o sinal: no solicitado ele vale (#589); no aprovado, o campo guarda o menos e a tela diz o que
                fazer com ele. Na medicao o servidor recusa */}
            <CampoValor id={`${id}-valor`} name="valor" className="k-campo__entrada k-num" required value={valor} comSinal={alvo.tipo === "reajuste"}
              onChange={v => setValores(atual => ({ ...atual, [alvo.id]: v }))} />
          </Campo>
          {aprovado && (
            <Campo rotulo="Data da aprovação" id={`${id}-data`} erro={erroData}>
              <input id={`${id}-data`} name="data_atesto" type="date" className="k-campo__entrada" autoComplete="off" min={DATA_MINIMA} max={hojeLocal()}
                value={datas[alvo.id] ?? ""} {...invalido(erroData, `${id}-data`)} onBlur={() => setSaiuDaData(alvo.id)}
                onChange={ev => { const d = ev.target.value; setDatas(atual => ({ ...atual, [alvo.id]: d })); }} />
            </Campo>
          )}
        </Grade>
      </Corpo>
    </Janela>
  );
}

// --------------------------------------------------------------------------------------------------------- recebimento

/** Registrar o recebimento a' mao (so' a administracao, docs/adr/0006): data e motivo de 10 caracteres ou mais. `m` e' a
 *  metade que recebe; `doPar` faz o titulo dizer se e' a medicao ou o reajuste. Pagamento parcial nao entra aqui: vem da
 *  baixa do RM. Mesma chamada do FormRecebimento: POST /api/medicoes/{id}/estado. */
export function JanelaRecebimento({ m, titulo, obra, salvando, agir, aoFechar, erro, doPar }: BaseJanela & { doPar?: boolean }) {
  const id = useId();
  const [data, setData] = useState("");
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  const faltaData = !data ? "Informe a data em que o dinheiro entrou."
    : data > hojeLocal() ? "A data do recebimento não pode ser futura." : anoImpossivel(data);
  const faltaMotivo = tamanho(motivo) < MIN_TEXTO ? `Escreva o motivo, com pelo menos ${MIN_TEXTO} caracteres.` : undefined;
  const reajuste = m.tipo === "reajuste";

  async function salvar() {
    setTentou(true);
    if (faltaData) { document.getElementById(`${id}-data`)?.focus(); return; }
    if (faltaMotivo) { document.getElementById(`${id}-motivo`)?.focus(); return; }
    const ok = await agir(() => api(`/api/medicoes/${m.id}/estado`, {
      method: "POST", body: JSON.stringify({ estado: "recebida", motivo: motivo.trim(), data }),
    }), "Recebimento registrado.", { comemorar: true });
    if (ok) aoFechar();
  }

  const erroData = tentou ? faltaData : undefined;
  const erroMotivo = tentou ? faltaMotivo : undefined;
  return (
    <Janela largura="media" formulario presa={salvando} aoFechar={aoFechar}
      titulo={doPar ? (reajuste ? "Registrar recebimento do reajuste" : "Registrar recebimento da medição") : "Registrar recebimento"}
      texto={`${obra} · ${titulo} · quando o órgão pagou e o RM não registra a baixa`}
      pe={<Pe form={id} ato="Registrar recebimento" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <Aviso tom="info">
          {`O registro marca ${doPar && reajuste ? "o reajuste" : "a medição"} como recebid${doPar && reajuste ? "o" : "a"} integralmente. `
            + "Pagamento parcial aparece automaticamente, pela baixa do RM."}
        </Aviso>
        <Grade n={2}>
          <Campo rotulo="Data do recebimento" id={`${id}-data`} obrigatorio erro={erroData}>
            <input id={`${id}-data`} name="data_baixa" type="date" className="k-campo__entrada" autoComplete="off" min={DATA_MINIMA} max={hojeLocal()}
              value={data} {...invalido(erroData, `${id}-data`)} onChange={ev => setData(ev.target.value)} />
          </Campo>
          <div />
          <Campo rotulo="Motivo" id={`${id}-motivo`} obrigatorio largo tipo="area" erro={erroMotivo} ajuda={`${MIN_TEXTO} caracteres ou mais`}>
            <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" maxLength={1000} value={motivo}
              placeholder="Ex.: crédito no extrato, baixa ainda não lançada no RM…" {...invalido(erroMotivo, `${id}-motivo`)}
              onChange={ev => setMotivo(ev.target.value)} />
          </Campo>
        </Grade>
      </Corpo>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------------- medicao final

/** Marcar a medicao final: a confirmacao do encerramento do contrato. POST /api/medicoes/{id}/final. */
export function JanelaFinal({ m, obra, salvando, agir, aoFechar, erro }: BaseJanela) {
  const id = useId();
  async function salvar() {
    const ok = await agir(() => api(`/api/medicoes/${m.id}/final`, { method: "POST", body: JSON.stringify({}) }),
      "Medição marcada como final: o contrato entrou em encerramento.");
    if (ok) aoFechar();
  }
  return (
    <Janela titulo="Marcar como medição final" texto={obra} largura="media" formulario presa={salvando} aoFechar={aoFechar}
      pe={<Pe form={id} ato="Marcar como medição final" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <p className="k-texto">A {m.numero}ª medição passa a ser a final e o contrato entra em encerramento.</p>
      </Corpo>
    </Janela>
  );
}

/** Desmarcar a medicao final: o motivo e' obrigatorio. POST /api/medicoes/{id}/final/desmarcar. */
export function JanelaDesmarcarFinal({ m, obra, salvando, agir, aoFechar, erro }: BaseJanela) {
  const id = useId();
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  const erroMotivo = tentou && !motivo.trim() ? "Escreva o motivo." : undefined;
  async function salvar() {
    setTentou(true);
    if (!motivo.trim()) { document.getElementById(`${id}-motivo`)?.focus(); return; }
    const ok = await agir(() => api(`/api/medicoes/${m.id}/final/desmarcar`, { method: "POST", body: JSON.stringify({ motivo: motivo.trim() }) }),
      "Marcação de medição final desfeita.");
    if (ok) aoFechar();
  }
  return (
    <Janela titulo="Desmarcar a medição final" texto={obra} largura="media" formulario presa={salvando} aoFechar={aoFechar}
      pe={<Pe form={id} ato="Desmarcar" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <Campo rotulo="Motivo" id={`${id}-motivo`} obrigatorio tipo="area" erro={erroMotivo}>
          <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" maxLength={1000} value={motivo}
            {...invalido(erroMotivo, `${id}-motivo`)} onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
      </Corpo>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------- cancelar ou desistir

/** Cancelar a medicao ou registrar a desistencia (a janela de perigo do kit): o motivo e' opcional. Com a nota ja'
 *  enviada ao orgao, o aviso diz que cancelar a medicao nao cancela as notas no RM nem o protocolo. `m` e' a metade que
 *  muda de estado. Mesma chamada do FormEstado: POST /api/medicoes/{id}/estado. */
export function JanelaCancelarOuDesistir({ m, salvando, agir, aoFechar, erro, estado }: BaseJanela & { estado: "cancelada" | "desistida" }) {
  const id = useId();
  const [motivo, setMotivo] = useState("");
  const cancelar = estado === "cancelada";
  const nome = `${artigo(m)} ${nomeDaMetade(m)}`;
  const enviadaEm = m.protocolos.map(p => p.data).filter(Boolean).sort()[0];
  const notas = (m.notas ?? []).filter(n => (n.situacao ?? "ativa") === "ativa").map(n => n.numero);

  async function salvar() {
    const ok = await agir(() => api(`/api/medicoes/${m.id}/estado`, {
      method: "POST", body: JSON.stringify({ estado, estado_visto: m.estado, ...(motivo.trim() ? { motivo: motivo.trim() } : {}) }),
    }), cancelar ? "Medição cancelada." : "Desistência registrada.");
    if (ok) aoFechar();
  }
  return (
    <Janela perigo simbolo="alerta" presa={salvando} aoFechar={aoFechar}
      titulo={cancelar ? `Cancelar ${nome}?` : `Registrar desistência d${nome}?`}
      texto={cancelar ? "A medição é removida da Fila e a página passa a somente leitura. Os valores ficam no histórico."
        : "A Lotufo desiste de cobrar esta competência. A página passa a somente leitura."}
      pe={<Pe form={id} perigo ato={cancelar ? "Cancelar a medição" : "Registrar desistência"} salvando={salvando} aoFechar={aoFechar}
        voltar={cancelar ? "Voltar" : "Cancelar"} focoNoVoltar />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        {cancelar && enviadaEm && (
          <Aviso tom="ruim">
            <strong>A nota desta medição já foi enviada ao órgão</strong>
            {` (${notas.length ? `${notas.length > 1 ? "Notas" : "Nota"} ${juntar(notas)}, ` : ""}enviada${notas.length > 1 ? "s" : ""} em ${fmtDataPura(enviadaEm)}). `}
            Cancelar a medição não cancela as notas no RM nem o protocolo no órgão: esses procedimentos são feitos fora do sistema.
          </Aviso>
        )}
        <Campo rotulo="Motivo (opcional)" id={`${id}-motivo`} tipo="area">
          <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" maxLength={1000} value={motivo}
            placeholder="Aparece na dica do selo da faixa…" onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
      </Corpo>
    </Janela>
  );
}

/** "2322", "2322 e 2323", "2322, 2323 e 2324". */
function juntar(itens: string[]): string {
  return itens.length <= 1 ? (itens[0] ?? "") : `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}`;
}

// ---------------------------------------------------------------------------------------------------------- dar baixa

/** Dar baixa na medicao prevista (so' a administracao): ela deixa a Fila de Medicoes e a Inicio e fica no historico da
 *  obra como baixada, com o motivo e quem deu a baixa. POST /api/medicoes/{id}/baixa {motivo} (403/422 com a frase). */
export function JanelaDarBaixa({ m, obra, salvando, agir, aoFechar, erro }: BaseJanela) {
  const id = useId();
  const [motivo, setMotivo] = useState("");
  const [tentou, setTentou] = useState(false);
  const falta = tamanho(motivo) < MIN_MOTIVO_BAIXA ? "Informe o motivo." : undefined;
  const erroMotivo = tentou ? falta : undefined;
  const mes = /^\d{4}-\d{2}/.test(m.competencia) ? fmtMesExtenso(m.competencia) : "";
  const competencia = mes ? `${mes} de ${m.competencia.slice(0, 4)}` : m.competencia;

  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${id}-motivo`)?.focus(); return; }
    const ok = await agir(() => api(`/api/medicoes/${m.id}/baixa`, { method: "POST", body: JSON.stringify({ motivo: motivo.trim() }) }),
      `Baixa registrada: a ${m.numero}ª medição deixou a Fila de Medições e a Início.`);
    if (ok) aoFechar();
  }
  return (
    <Janela titulo={`Dar baixa na ${m.numero}ª medição prevista`} texto={`${obra} · prevista para ${competencia}`} largura="media" formulario
      presa={salvando} aoFechar={aoFechar} pe={<Pe form={id} ato="Dar baixa" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <Aviso tom="info">
          {`A ${m.numero}ª medição deixa a Fila de Medições e a Início e fica no histórico da obra como baixada, com o motivo e quem deu a baixa.`}
        </Aviso>
        <Campo rotulo="Motivo" id={`${id}-motivo`} obrigatorio tipo="area" erro={erroMotivo} ajuda="Aparece na dica do selo da faixa">
          <textarea id={`${id}-motivo`} name="motivo" className="k-campo__entrada" maxLength={1000} value={motivo}
            placeholder={`Ex.: sem serviço executado${mes ? ` em ${mes}` : ""}; nada a medir na competência`}
            {...invalido(erroMotivo, `${id}-motivo`)} onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
      </Corpo>
    </Janela>
  );
}

// --------------------------------------------------------------------------------------------- envio sem a outra metade

/** Onde o orgao junta medicao e reajuste no mesmo e-mail, a metade pronta segue sozinha com justificativa (10 caracteres
 *  ou mais, fica na linha do tempo); a outra vai num envio proprio. Mesma chamada do FormSemAOutra:
 *  POST /api/medicoes/{id}/envio-sem-a-outra. */
export function JanelaSemAOutra({ pronta, titulo, obra, salvando, agir, aoFechar, erro }: Omit<BaseJanela, "m"> & { pronta: Metade }) {
  const id = useId();
  const [texto, setTexto] = useState("");
  const [tentou, setTentou] = useState(false);
  const execucao = pronta.tipo !== "reajuste";     // a principal: execucao ou projeto (09/12/2026)
  const falta = tamanho(texto) < MIN_TEXTO ? `Escreva a justificativa, com ${MIN_TEXTO} caracteres ou mais.` : undefined;
  const erroTexto = tentou ? falta : undefined;
  async function salvar() {
    setTentou(true);
    if (falta) { document.getElementById(`${id}-texto`)?.focus(); return; }
    const ok = await agir(() => api(`/api/medicoes/${pronta.medicao_id}/envio-sem-a-outra`, {
      method: "POST", body: JSON.stringify({ justificativa: texto.trim() }),
    }), execucao ? "Envio liberado: a medição segue sem o reajuste. O reajuste vai num envio próprio quando as notas chegarem."
      : "Envio liberado: o reajuste segue sem a medição. A medição vai num envio próprio quando as notas chegarem.");
    if (ok) aoFechar();
  }
  return (
    <Janela titulo={execucao ? "Enviar a medição sem o reajuste" : "Enviar o reajuste sem a medição"} texto={`${obra} · ${titulo}`}
      largura="media" formulario presa={salvando} aoFechar={aoFechar}
      pe={<Pe form={id} ato={execucao ? "Liberar o envio somente da medição" : "Liberar o envio somente do reajuste"} salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <p className="k-texto">{execucao ? "O reajuste segue aguardando a nota do faturamento e terá um envio próprio."
          : "A medição segue aguardando a nota do faturamento e terá um envio próprio."}</p>
        <Campo rotulo="Justificativa" id={`${id}-texto`} obrigatorio tipo="area" erro={erroTexto} ajuda={`${MIN_TEXTO} caracteres ou mais`}>
          <textarea id={`${id}-texto`} name="justificativa" className="k-campo__entrada" maxLength={2000} value={texto}
            placeholder={execucao ? "Motivo para enviar a medição antes do reajuste" : "Motivo para enviar o reajuste antes da medição"}
            {...invalido(erroTexto, `${id}-texto`)} onChange={ev => setTexto(ev.target.value)} />
        </Campo>
      </Corpo>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------- liberar o envio

/** As tabelas cujo envio pode ficar retido (as mesmas de LiberarEnvio). */
export type TabelaReserva = "protocolos" | "espelhos" | "pleitos" | "medicao_planilha_envios" | "medicao_assinados_envios" | "copia_dono_envios"
  | "medicao_complemento_envios" | "medicao_resposta_pedido_envios";
/** Um envio retido: a tabela e o id da reserva; `reserva` (o detalhe do 409) quando a tela o tem; `descricao` distingue
 *  dois envios retidos da mesma medicao. */
export type EnvioRetido = { tabela: TabelaReserva; id: number; reserva?: Reserva | null; descricao?: string;
  /** Quem iniciou o envio, quando a tela sabe sem a reserva: e' nos Enviados dele que se confere. */
  quem?: string | null;
  /** O sistema sabe que o e-mail saiu (a frase diz quando e por qual conta): em vez de liberar, conclui-se o registro. */
  jaSaiu?: string | null;
  /** O que faz quem acha o e-mail nos Enviados; sem ela, o registro do envio externo (o envio da nota sempre o tem). */
  saida?: Saida };

const hora = (iso: string | null | undefined) => (iso ? iso.slice(11, 16) : "—");     // ISO local: "2026-10-10T10:05:00-04:00"

/** Liberar o envio retido (a reserva que o servidor nao toma sozinho, porque nao sabe se o e-mail saiu): o motivo e a
 *  declaracao de que a caixa de Enviados foi conferida. O servidor recusa antes de 15 minutos. Mesma chamada de
 *  LiberarEnvio: POST /api/envios/liberar. O e-mail que o sistema sabe que saiu so' tem o registro a concluir; o que a
 *  pessoa achou nos Enviados, num envio sem registro externo, se encerra daqui (`saida`). */
export function JanelaLiberarEnvio({ titulo, obra, salvando, agir, aoFechar, erro, envios, textoLiberado }: Omit<BaseJanela, "m"> & {
  envios: EnvioRetido[]; textoLiberado?: string;
}) {
  const id = useId();
  const [qual, setQual] = useState(0);
  const [motivo, setMotivo] = useState("");
  const [conferi, setConferi] = useState(false);
  const [tentou, setTentou] = useState(false);
  const alvo = envios[qual] ?? envios[0];
  const faltaMotivo = tamanho(motivo) < MIN_TEXTO ? `Escreva o motivo, com ${MIN_TEXTO} caracteres ou mais.` : undefined;
  const r = alvo?.reserva ?? null;
  const jaSaiu = alvo?.jaSaiu ?? (r?.ja_saiu ? r.mensagem : null);
  const caixa = `a caixa de Enviados de ${r?.reservado_por_nome ?? alvo?.quem ?? "quem iniciou o envio"} no Outlook`;
  const saida = alvo?.saida !== undefined ? alvo.saida : r?.saida !== undefined ? r.saida : "por_fora";
  const faltaConferi = !conferi ? `Confira ${caixa} e marque a declaração.${saida === "por_fora" ? " Se o e-mail consta, registre o envio externo."
    : saida === "encerrar" ? " Se o e-mail consta, encerre o envio." : ""}` : undefined;
  const erroMotivo = tentou ? faltaMotivo : undefined;
  const erroConferi = tentou ? faltaConferi : undefined;

  async function salvar(consta = false) {
    if (!alvo) return;
    if (!consta) {
      setTentou(true);
      if (!jaSaiu && faltaMotivo) { document.getElementById(`${id}-motivo`)?.focus(); return; }
      if (!jaSaiu && faltaConferi) { document.getElementById(`${id}-conferi`)?.focus(); return; }
    }
    const ok = await agir(() => api<Liberacao>("/api/envios/liberar", {
      method: "POST", body: JSON.stringify({ tabela: alvo.tabela, id: alvo.id, justificativa: motivo.trim(), conferi_enviados: conferi,
        ...(consta ? { consta_nos_enviados: true } : {}) }),
    }), x => (x as Liberacao | null)?.concluido ?? textoLiberado ?? "Trava removida. Confira os dados e envie novamente.");
    if (ok) aoFechar();
  }
  return (
    <Janela titulo={jaSaiu ? "Concluir o registro do envio" : "Liberar o envio retido"} texto={`${obra} · ${titulo}`} largura="media" formulario presa={salvando} aoFechar={aoFechar}
      pe={<Pe form={id} ato={jaSaiu ? "Concluir registro" : "Liberar envio"} salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        {envios.length > 1 && (
          <fieldset className="k-form__conjunto">
            <legend className="k-form__legenda">Envio retido</legend>
            <div className="k-form__opcoes k-form__opcoes--coluna">
              {envios.map((e, i) => (
                <label key={`${e.tabela}-${e.id}`} className="k-escolha">
                  <input className="k-escolha__bola" type="radio" name={`${id}-qual`} checked={i === qual} onChange={() => setQual(i)} />
                  <span className="k-escolha__texto">{e.descricao ?? `Envio ${i + 1}`}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {jaSaiu ? <Aviso tom="info">{jaSaiu}</Aviso> : (<>
        {r && (
          <Aviso tom="alerta">
            {`Iniciado às ${hora(r.reservado_em)}${r.reservado_por_nome ? ` por ${r.reservado_por_nome}` : ""}; pode ser liberado a partir das ${hora(r.liberavel_a_partir_de)}.`}
            {r.partes && r.partes > 1 ? ` Parte ${r.parte} de ${r.partes} retida.` : ""}
            {r.assunto ? ` Procure nos Enviados o assunto “${r.assunto}”.` : ""}
          </Aviso>
        )}
        {saida === "encerrar" && (
          <Aviso tom="info" acoes={<Botao pequeno disabled={salvando} onClick={() => void salvar(true)}>O e-mail consta nos Enviados: encerrar</Botao>}>
            {`Confira ${caixa}. Se o e-mail consta, encerre o envio: ele conta como enviado e não sai de novo.`}
          </Aviso>
        )}
        <Campo rotulo="Motivo da liberação" id={`${id}-motivo`} obrigatorio tipo="area" erro={erroMotivo}>
          <textarea id={`${id}-motivo`} name="justificativa" className="k-campo__entrada" maxLength={2000} value={motivo}
            placeholder="Descreva a ocorrência com o envio…" {...invalido(erroMotivo, `${id}-motivo`)} onChange={ev => setMotivo(ev.target.value)} />
        </Campo>
        <div className="k-campo" data-estado={erroConferi ? "erro" : undefined}>
          <label className="k-marcar">
            <input id={`${id}-conferi`} className="k-marcar__caixa" type="checkbox" checked={conferi} {...invalido(erroConferi, `${id}-conferi`)}
              onChange={ev => setConferi(ev.target.checked)} />
            <span className="k-marcar__texto"><span>{`Conferi ${caixa} e este e-mail não consta `}
              <span className="k-campo__obrigatorio" aria-hidden="true">*</span></span></span>
          </label>
          {erroConferi && <MensagemCampo id={`${id}-conferi-erro`}>{erroConferi}</MensagemCampo>}
        </div>
        </>)}
      </Corpo>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------ preparar PDF para assinatura

type LeituraPdf = { chave: string; paginas?: PaginaAncora[]; erro?: string };
type PdfDaJanela = { arquivo: File; n: number };

const PAUSA_DE_QUEM_ESCREVE_MS = 700;    // cada nome escrito refaz a leitura de todos os PDFs
const PAUSA_DO_PDF_NOVO_MS = 400;
// O codigo da recusa de fila (api_ancoras_docusign.py): o servidor le um pacote por vez e recusa quem espera 10 s. As
// tentativas passam dos 120 s da leitura mais longa que pode estar na frente.
const LEITURA_OCUPADA = "LEITURA_OCUPADA";
const PAUSA_DA_FILA_MS = 1500;
const TENTATIVAS_NA_FILA = 12;

/** "Preparar PDF para assinatura" (a ferramenta Ancoras para o DocuSign, #626, dentro da janela de tela cheia): a pessoa
 *  solta os PDFs, marca quem assina (com o nome como esta' impresso) e baixa o PDF juntado com as ancoras. Cada PDF e'
 *  lido sozinho (POST /api/ancoras-docusign/paginas) para dizer quantas paginas e ancoras tem; as marcacoes da pessoa
 *  ("Pôr âncora" numa pagina) usam a numeracao do pacote juntado, como na pagina da ferramenta. Nada e' gravado. */
export function JanelaAncoras({ aoFechar }: { aoFechar: () => void }) {
  const id = useId();
  const seq = useRef(0);
  const [pdfs, setPdfs] = useState<PdfDaJanela[]>([]);
  const [marcados, setMarcados] = useState<Record<Papel, boolean>>({ fiscal: false, supervisor: false, executora: false, executora2: false, superior: false });
  const [nomes, setNomes] = useState<Record<Papel, string>>(SEM_NOMES);
  const [mostrar, setMostrar] = useState(false);
  const [leituras, setLeituras] = useState<Record<number, LeituraPdf>>({});
  const [abertos, setAbertos] = useState<Set<number>>(new Set());
  const [marcar, setMarcar] = useState<Set<number>>(new Set());
  const [desmarcar, setDesmarcar] = useState<Set<number>>(new Set());
  const [erro, setErro] = useState("");
  const pdf = useBaixar();
  const miolo = useRef<HTMLDivElement>(null);
  useNaVista(erro || pdf.falha, () => recusaEm(miolo.current));

  // so' os papeis marcados e com nome entram no pedido (o servidor ignora o nome vazio)
  const efetivos = Object.fromEntries(PAPEIS.map(p => [p.chave, marcados[p.chave] ? nomes[p.chave] : ""])) as Record<Papel, string>;
  const chave = JSON.stringify(efetivos);

  // mudou um PDF ou um nome: as marcacoes da pessoa perdem o sentido (a numeracao e as ancoras mudam)
  const invalidar = () => { setMarcar(new Set()); setDesmarcar(new Set()); setErro(""); };

  // Cada PDF ainda sem leitura para os nomes de agora e' lido, um por vez e na ordem da lista: o servidor so' le um de cada
  // vez, e os oito mandados juntos se recusavam uns aos outros. O nome que muda no meio para a fila depois do PDF em curso
  // (o servidor ja' o esta' lendo), e a fila nova espera por ele. A recusa de fila nao e' do arquivo: tenta de novo sozinha.
  const lidas = useRef(leituras);
  const emCurso = useRef(Promise.resolve());
  const chaveVista = useRef(chave);
  useEffect(() => {
    const escrevendo = chaveVista.current !== chave;
    chaveVista.current = chave;
    const falta = (p: PdfDaJanela) => lidas.current[p.n]?.chave !== chave;
    if (!pdfs.some(falta)) return;
    let vivo = true;
    const nomesDoPedido = JSON.parse(chave) as Record<Papel, string>;
    async function ler(p: PdfDaJanela) {
      let lida: LeituraPdf | null = null;
      for (let vez = 1; vivo && !lida; vez++) {
        try {
          const r = await apiForm<{ paginas: PaginaAncora[] }>(`${URL_ANCORAS}/paginas`, formulario([p.arquivo], nomesDoPedido, [], []));
          lida = { chave, paginas: r.paginas };
        } catch (e) {
          const naFila = e instanceof ApiErro && e.corpo?.codigo === LEITURA_OCUPADA;
          if (naFila && vez < TENTATIVAS_NA_FILA) await new Promise(ok => setTimeout(ok, PAUSA_DA_FILA_MS));
          else lida = { chave, erro: mensagemDeErro(e) };
        }
      }
      // o nome mudou, ou voltou ao que ja' estava lido, com este PDF no servidor: a resposta velha nao entra no lugar da boa
      if (!lida || chaveVista.current !== chave) return;
      lidas.current = { ...lidas.current, [p.n]: lida };
      setLeituras(lidas.current);
    }
    const t = setTimeout(() => {
      const anterior = emCurso.current;
      emCurso.current = (async () => {
        await anterior;
        for (const p of pdfs) if (vivo && falta(p)) await ler(p);
      })();
    }, escrevendo ? PAUSA_DE_QUEM_ESCREVE_MS : PAUSA_DO_PDF_NOVO_MS);
    return () => { vivo = false; clearTimeout(t); };
  }, [pdfs, chave]);

  function adicionar(novos: File[]) {
    const so = novos.filter(a => a.type === "application/pdf" || a.name.toLowerCase().endsWith(".pdf"));
    if (so.length) {
      setPdfs(atual => [...atual, ...so.map(arquivo => ({ arquivo, n: ++seq.current }))]);
      invalidar();
    }
    const fora = novos.filter(a => !so.includes(a)).map(a => a.name);
    if (fora.length) setErro(`Somente PDF: ${fora.join(", ")}`);
  }
  function tirar(n: number) {
    setPdfs(atual => atual.filter(p => p.n !== n));
    setAbertos(a => { const novo = new Set(a); novo.delete(n); return novo; });
    invalidar();
  }
  function alternar(conj: Set<number>, set: (s: Set<number>) => void, pagina: number) {
    const novo = new Set(conj);
    if (!novo.delete(pagina)) novo.add(pagina);
    set(novo);
  }

  // o deslocamento de cada PDF no pacote juntado: so' se sabe com todos os anteriores lidos
  const atuais = pdfs.map(p => (leituras[p.n]?.chave === chave ? leituras[p.n] : undefined));
  const inicios = atuais.map((_, i) => atuais.slice(0, i).reduce<number | null>((soma, l) => (soma !== null && l?.paginas ? soma + l.paginas.length : null), 0));
  const linhas = pdfs.map((p, i) => {
    const atual = atuais[i];
    const inicio = inicios[i];
    const paginas = inicio === null || !atual?.paginas ? null : atual.paginas.map(pg => {
      const n = inicio + pg.pagina;
      if (desmarcar.has(n)) return { ...pg, n, motivo: null as Motivo | null, papeis: [] as Papel[] };
      if (marcar.has(n) && pg.motivo === null) return { ...pg, n, motivo: "rodape" as Motivo, papeis: RODAPE };
      return { ...pg, n };
    });
    return { p, atual, paginas };
  });
  // os avisos (#1024) olham o pacote inteiro: so' com todos os PDFs lidos
  const avisos = linhas.length && linhas.every(l => l.paginas)
    ? avisosDasAncoras(linhas.flatMap(l => l.paginas!), PAPEIS.filter(p => efetivos[p.chave].trim()).map(p => p.chave)) : [];

  // o "Tentar novamente" leva os PDFs, os nomes e as marcacoes que estao na janela agora
  const pacote = () => formulario(pdfs.map(p => p.arquivo), efetivos, [...marcar], [...desmarcar], mostrar);
  const pacoteDeAgora = useRef(pacote);
  useEffect(() => { pacoteDeAgora.current = pacote; });
  function baixar() {
    setErro("");
    void pdf.baixar(p => baixarArquivoForm(`${URL_ANCORAS}/pdf`, pacoteDeAgora.current(), "pacote-com-ancoras.pdf", p), { nome: "pacote-com-ancoras.pdf" });
  }

  return (
    <Janela titulo="Preparar PDF para assinatura" texto="Insere as âncoras do DocuSign nos PDFs. Nada é salvo no sistema."
      largura="tela-cheia" formulario aoFechar={aoFechar}
      pe={<>
        <Botao tom="contorno" onClick={aoFechar}>Fechar</Botao>
        <Botao tom="cheio" icone="baixar" ocupado={pdf.baixando} gerundio={pdf.texto} disabled={!pdfs.length} onClick={baixar}>Baixar PDF com âncoras</Botao>
      </>}>
      <div className="k-grade k-grade--principal">
        <div className="k-grade__principal k-pilha k-pilha--3" ref={miolo}>
          <Soltar texto="Arraste os PDFs a assinar" aceitar=".pdf,application/pdf" varios aoEscolher={adicionar} />
          {linhas.length > 0 && (
            <div className="k-pilha k-pilha--2" role="list" aria-label="PDFs do pacote, na ordem em que serão juntados">
              {linhas.map(({ p, atual, paginas }) => {
                // depois de um PDF que nao se le a numeracao do pacote fica sem conta, mas a leitura deste ja' terminou
                const lidasAqui = paginas ?? atual?.paginas;
                const com = lidasAqui ? lidasAqui.filter(pg => pg.motivo !== null).length : 0;
                const aberto = abertos.has(p.n) && !!paginas;
                return (
                  <div key={p.n} className="k-pilha k-pilha--2" role="listitem">
                    <Arquivo tipo="pdf" nome={p.arquivo.name} estado={atual?.erro ? "erro" : !atual ? "enviando" : undefined}
                      detalhe={atual?.erro ? atual.erro : !lidasAqui ? "Lendo…"
                        : `${contar(lidasAqui.length, "página", "páginas")} · ${contar(com, "âncora encontrada", "âncoras encontradas")}`}
                      acoes={<>
                        {paginas && (
                          <BotaoLink aria-expanded={aberto} aria-controls={`${id}-paginas-${p.n}`}
                            onClick={() => setAbertos(a => { const novo = new Set(a); if (!novo.delete(p.n)) novo.add(p.n); return novo; })}>
                            {aberto ? "Ocultar as páginas" : "Ver as páginas com âncora"}
                          </BotaoLink>
                        )}
                        <Tirar rotulo={`Remover ${p.arquivo.name}`} aoTirar={() => tirar(p.n)} />
                      </>} />
                    {aberto && paginas && (
                      <div className="k-cartao k-cartao--sem-recuo" id={`${id}-paginas-${p.n}`}>
                        <div className="k-cartao__rolagem">
                          <table className="k-tabela k-tabela--compacta">
                            <caption className="k-so-leitor">Páginas de {p.arquivo.name}, com a âncora de cada uma</caption>
                            <thead className="k-tabela__cabeca"><tr>
                              <th scope="col" className="k-tabela__num">Página</th><th scope="col">Âncora</th>
                              <th scope="col">Para quem</th><th scope="col">Pôr âncora</th>
                            </tr></thead>
                            <tbody>
                              {paginas.map(pg => (
                                <tr key={pg.n}>
                                  <td className="k-tabela__num">{pg.pagina}</td>
                                  <td>{pg.motivo ? ROTULO_MOTIVO[pg.motivo] : "—"}</td>
                                  <td>{pg.motivo ? pg.papeis.map(x => ROTULO_PAPEL[x]).join(", ") : "—"}</td>
                                  <td>
                                    {pg.motivo !== null ? (
                                      <input className="k-marcar__caixa" type="checkbox" checked aria-label={`Manter a âncora da página ${pg.pagina}`}
                                        onChange={() => (pg.motivo === "rodape" && marcar.has(pg.n) ? alternar(marcar, setMarcar, pg.n) : alternar(desmarcar, setDesmarcar, pg.n))} />
                                    ) : (
                                      <input className="k-marcar__caixa" type="checkbox" checked={false}
                                        aria-label={desmarcar.has(pg.n) ? `Restaurar a âncora da página ${pg.pagina}` : `Pôr âncoras no rodapé da página ${pg.pagina}`}
                                        onChange={() => (desmarcar.has(pg.n) ? alternar(desmarcar, setDesmarcar, pg.n) : alternar(marcar, setMarcar, pg.n))} />
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {avisos.map(a => <Aviso key={a} tom="alerta" linha>{a}</Aviso>)}
          <FalhaAoBaixar controle={pdf} />
          {erro && <Recusa>{erro}</Recusa>}
        </div>
        <div className="k-grade__lado k-pilha k-pilha--3">
          <fieldset className="k-form__conjunto">
            <legend className="k-form__legenda">Quem assina</legend>
            <div className="k-form__opcoes k-form__opcoes--coluna">
              {PAPEIS.map(p => (
                <div key={p.chave} className="k-pilha k-pilha--2">
                  <label className="k-marcar">
                    <input className="k-marcar__caixa" type="checkbox" checked={marcados[p.chave]}
                      onChange={ev => { setMarcados({ ...marcados, [p.chave]: ev.target.checked }); invalidar(); }} />
                    <span className="k-marcar__texto">{p.rotulo}</span>
                  </label>
                  {marcados[p.chave] && (
                    <Campo rotulo="Nome como está impresso" id={`${id}-nome-${p.chave}`}>
                      <input id={`${id}-nome-${p.chave}`} type="text" className="k-campo__entrada" maxLength={200} autoComplete="off"
                        value={nomes[p.chave]} onChange={ev => { setNomes({ ...nomes, [p.chave]: ev.target.value }); invalidar(); }} />
                    </Campo>
                  )}
                </div>
              ))}
            </div>
          </fieldset>
          <label className="k-marcar">
            <input className="k-marcar__caixa" type="checkbox" checked={mostrar} onChange={ev => setMostrar(ev.target.checked)} />
            <span className="k-marcar__texto">Mostrar âncoras (versão de conferência)</span>
          </label>
        </div>
      </div>
    </Janela>
  );
}

// ------------------------------------------------------------------------------------------------- reajuste atrasado

type BaseSugerida = { data_base_mes: string; valor_centavos: number | null; origem_texto: string | null; aviso: string | null };
type SugestaoReajuste = { bases: BaseSugerida[]; data_base_mes: string | null };

/** #1073: o reajuste de uma medicao que ja' andou, na obra sem o passo "Planilha e carta" (MT-PAR: a carta e' a da nota).
 *  O valor e a data-base vem sugeridos pelo cadastro (GET /api/contratos/{id}/reajuste/sugestao, a mesma leitura do campo
 *  Reajuste da Nova medicao); com mais de uma data-base, a pessoa escolhe. POST /api/medicoes/{id}/reajuste-atrasado sem
 *  planilha: a medicao de reajuste prevista forma o par com esta e segue o boletim, o espelho, a nota e o protocolo. */
export function JanelaReajusteAtrasado({ m, contratoId, obra, salvando, agir, aoFechar, erro }: BaseJanela & { contratoId: number }) {
  const id = useId();
  const [sug, setSug] = useState<SugestaoReajuste | null>(null);
  const [base, setBase] = useState("");
  const [valor, setValor] = useState("");
  const [tentou, setTentou] = useState(false);
  // o previsto da data-base so' ocupa o campo que a pessoa nao digitou: chegar depois, ou trocar a data-base, nao apaga o digitado
  const posto = useRef("");
  const sugerir = (centavos: number | null | undefined) => {
    const antes = posto.current, novo = centavos == null ? "" : brlCampo(centavos);
    posto.current = novo;
    setValor(v => (acompanhaOArquivo(v, antes) ? novo : v));
  };
  useEffect(() => {
    let vivo = true;
    const q = new URLSearchParams({ competencia: m.competencia, numero: String(m.numero), tipo: m.tipo });
    api<SugestaoReajuste>(`/api/contratos/${contratoId}/reajuste/sugestao?${q}`).then(s => {
      if (!vivo) return;
      setSug(s);
      const escolhida = s.bases.find(b => b.data_base_mes === s.data_base_mes) ?? (s.bases.length === 1 ? s.bases[0] : undefined);
      if (escolhida) {
        setBase(escolhida.data_base_mes);
        sugerir(escolhida.valor_centavos);
      }
    }).catch(() => { if (vivo) setSug({ bases: [], data_base_mes: null }); });
    return () => { vivo = false; };
  }, [contratoId, m.competencia, m.numero, m.tipo]);
  const atual = sug?.bases.find(b => b.data_base_mes === base);
  const erroValor = tentou && !valor ? "Informe o valor do reajuste." : undefined;
  const previsto = atual?.valor_centavos != null && valor !== brlCampo(atual.valor_centavos) ? `${brl(atual.valor_centavos)}, ` : "";
  const erroBase = tentou && (sug?.bases.length ?? 0) > 1 && !base ? "Escolha a data-base." : undefined;

  function escolher(mes: string) {
    setBase(mes);
    sugerir(sug?.bases.find(x => x.data_base_mes === mes)?.valor_centavos);
  }
  async function salvar() {
    setTentou(true);
    if (!valor) { document.getElementById(`${id}-valor`)?.focus(); return; }
    if (coladoRecusado(`${id}-valor`)) return;
    if ((sug?.bases.length ?? 0) > 1 && !base) { document.getElementById(`${id}-base`)?.focus(); return; }
    const fd = new FormData();
    fd.append("valor", valor);
    if (base) fd.append("data_base_mes", base);
    const ok = await agir(() => apiForm(`/api/medicoes/${m.id}/reajuste-atrasado`, fd),
      `Reajuste da ${m.numero}ª medição registrado: ele segue com a medição nos próximos passos.`);
    if (ok) aoFechar();
  }
  return (
    <Janela titulo="Registrar reajuste" texto={obra} largura="media" formulario presa={salvando} aoFechar={aoFechar}
      pe={<Pe form={id} ato="Registrar reajuste" salvando={salvando} aoFechar={aoFechar} />}>
      <Corpo id={id} aoEnviar={() => void salvar()} erro={erro}>
        <p className="k-texto">O reajuste da {m.numero}ª medição entra como a medição de reajuste dela, com o pedido abaixo, e segue o boletim, o espelho, a nota e o protocolo.</p>
        <Grade n={2}>
          {(sug?.bases.length ?? 0) > 1 && (
            <Campo rotulo="Data-base" id={`${id}-base`} obrigatorio erro={erroBase}>
              <select id={`${id}-base`} name="data_base_mes" className="k-campo__entrada" value={base}
                {...invalido(erroBase, `${id}-base`)} onChange={ev => escolher(ev.target.value)}>
                <option value="">Escolha…</option>
                {sug!.bases.map(b => <option key={b.data_base_mes} value={b.data_base_mes}>{fmtMesExtenso(b.data_base_mes)} de {b.data_base_mes.slice(0, 4)}</option>)}
              </select>
            </Campo>
          )}
          <Campo rotulo="Valor do reajuste" id={`${id}-valor`} obrigatorio erro={erroValor}
            ajuda={atual?.origem_texto ? `Sugerido: ${previsto}${atual.origem_texto}` : undefined}>
            <CampoValor id={`${id}-valor`} name="valor" className="k-campo__entrada k-num" required autoFocus value={valor} onChange={setValor} />
          </Campo>
        </Grade>
        {atual?.aviso && <Aviso tom="alerta" linha>{atual.aviso}</Aviso>}
      </Corpo>
    </Janela>
  );
}

import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { api, apiForm, ApiErro, RecusaDaTela, semResposta } from "./api";
import { IconeKit } from "./iconesKit";
import { MIN_JUSTIFICATIVA } from "./JustificativaEnvio";
import { FINAIS, tituloMedicao } from "./medicao";
import { Arquivo, Botao, Campo, CampoRotulo, Grade, MensagemCampo, Recusa, Soltar, Tirar } from "./medicaoKit";
import { recusaEm, useNaVista } from "./naVista";
import type { Medicao } from "./Medicoes";
import { useMensagem } from "./mensagemFlutuante";
import { mensagem, type Envio } from "./NotasAEnviar";
import { brl } from "./formato";
import { Carregando, Falha, Janela, Trava } from "./pecasKit";
import { usePedidoConferido } from "./pedidoConferido";
import { esquecerRascunho, rascunhoDaNota, useRascunho } from "./rascunho";
import { anoImpossivel, DATA_MINIMA, hojeLocal } from "./tempo";

// "Registrar envio externo" da nota (prototipo aprovado em 03/12/2026, final-kit/janelas.js, nota-fora): a janela unica
// para o que ja' saiu por fora (e-mail pelo Outlook, protocolo no balcao do orgao) e para o reprotocolo da medicao ja'
// protocolada. Data, oficio, UM campo "Processo ou link do SIGA" e o e-mail (.eml) opcionais; "Como e para quem a nota
// foi enviada" e' obrigatorio sem nenhum deles ou no reajuste sem apostilamento. As pendencias do envio (documento que falta, certidao vencida) nao
// travam o registro: "Registrar apesar das pendências" confirma a lista, que o servidor grava. Issue #956 (docs/adr/0002,
// emenda de 07/12/2026): no envio da nota nenhum motivo e' pedido por isso, nem pela certidao vencida; o reprotocolo
// (protocolo manual pelo checklist) segue com a justificativa.
//
// O envio da nota: POST /api/notas/envio-externo (congela o valor protocolado, descarta o rascunho do envio, guarda o
// .eml e grava o nº do processo, `numero_processo`). O servidor confere o que falta de novo: com a lista diferente da
// confirmada responde 422 CONFIRMAR_PENDENCIAS com a lista de agora, que toma o lugar na janela.
// O reprotocolo (a medicao ja' protocolada, passo feito): POST /api/medicoes/{id}/protocolo, com o checklist do contrato
// e a nota que espera o "Validar" (#996) como pendencias. Depois de registrar, a mensagem flutuante diz "Envio registrado.".

type Checklist = { itens: { entidade_id: number; entidade: string | null; tipo: string; situacao: string }[] };

const JUSTIFICATIVA_CURTA = `Escreva a justificativa, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`;
const SEM_COMO = "Informe como e para quem a nota foi enviada, ou preencha o ofício, o processo ou anexe o e-mail enviado.";
const SEM_APOSTILAMENTO = `Reajuste sem apostilamento: escreva como e para quem a nota foi enviada, com ${MIN_JUSTIFICATIVA} caracteres ou mais.`;
const ehLink = (t: string) => /^https?:\/\//i.test(t.trim());
const invalido = (erro: string | undefined, id: string) =>
  erro ? { "aria-invalid": true as const, "aria-describedby": `${id}-erro` } : {};

type Pendencia = { codigo: string; mensagem: string };
type Consulta = { campos: string[]; tentativa: number };
type Previa = { consulta: Consulta; porEnvio: Record<string, Pendencia[]>; falha?: string };

// #1090: cada e-mail marcado gera um registro. A consulta e o formulario levam os mesmos ids e a mesma data.
function conteudo(e: Envio, irmasFora: number[], data: string) {
  const campos = new URLSearchParams();
  for (const mid of e.medicao_ids) campos.append("medicao_ids", String(mid));
  for (const i of e.irmas ?? []) if (!irmasFora.includes(i.medicao_id)) campos.append("irma_ids", String(i.medicao_id));
  campos.append("enviado_em", data);
  return campos.toString();
}

function usePendencias(chave: string) {
  const [tentativa, setTentativa] = useState(0);
  // Mesmo que se volte à data anterior, a resposta e a marca de confirmação têm de ser desta consulta.
  const consulta = useMemo(() => ({ campos: chave ? chave.split("\n") : [], tentativa }), [chave, tentativa]);
  const [previa, setPrevia] = useState<Previa>();
  useEffect(() => {
    if (!consulta.campos.length) return;
    const controle = new AbortController();
    const { signal } = controle;
    void Promise.all(consulta.campos.map(async campos => {
      const r = await api<{ itens: Pendencia[] }>(`/api/notas/envio-externo/pendencias?${campos}`, { signal });
      return [campos, r.itens] as const;
    })).then(linhas => {
      if (signal.aborted) return;
      setPrevia({ consulta, porEnvio: Object.fromEntries(linhas) });
    }).catch(x => {
      if (!signal.aborted) setPrevia({ consulta, porEnvio: {}, falha: mensagem(x) });
    });
    return () => controle.abort();
  }, [consulta]);

  // Nunca deixa confirmar a lista anterior enquanto chega a resposta de outra data ou de outro conjunto.
  const atual = previa?.consulta === consulta ? previa : undefined;
  const esperando = !!chave && !atual;
  function atualizar(campos: string, itens: Pendencia[]) {
    if (atual) setPrevia({ consulta, porEnvio: { ...atual.porEnvio, [campos]: itens } });
  }
  return { atual, esperando, atualizar, tentar: () => setTentativa(n => n + 1) };
}

/** #1080: cada item da lista do servidor esta' na lista que a pessoa viu, sem olhar a pontuacao e a caixa ("FGTS ·
 *  vencida" e "FGTS: vencida") */
function contida(servidor: string[], vista: string[]): boolean {
  const norma = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const vistos = new Set(vista.map(norma));
  return servidor.every(t => vistos.has(norma(t)));
}
const notasCurto = (e: Envio) => {
  const nums = e.notas.filter(n => n.numero).map(n => n.numero as string);
  return nums.length === 0 ? "" : nums.length === 1 ? `Nota ${nums[0]}` : `Notas ${nums.slice(0, -1).join(", ")} e ${nums.at(-1)}`;
};

export default function RegistrarFora({ envios = [], medicaoId, pendencias, reprotocolo, comSiga = false, oficioInicial = "", aoFechar, aoFeito, aoRecarregar }: {
  /** #1080: o nº do ofício ja' informado no passo (ou o da carta montada) vem preenchido */
  oficioInicial?: string;
  /** o envio da nota: os envios registraveis da pagina (so' o da medicao comeca marcado) */
  envios?: Envio[];
  medicaoId?: number;
  /** do e-mail aberto so' vem o aviso de que a medicao ja' foi protocolada, para o subtitulo */
  pendencias?: Record<string, string[]>;
  /** o reprotocolo da medicao ja' protocolada (passo feito): a obra e as medicoes da pagina */
  reprotocolo?: { contratoId: number; medicoes: Medicao[]; medicaoId: number };
  /** a obra acompanha o processo pelo SIGA: o campo e' "Processo ou link do SIGA" */
  comSiga?: boolean;
  aoFechar: () => void;
  /** registrado: a pagina le de novo. `aviso` vem vazio: a mensagem flutuante ja' disse "Envio registrado." */
  aoFeito: (aviso: string) => void;
  /** falha no meio, com algo ja' gravado: a pagina le de novo ao fechar */
  aoRecarregar: () => void;
}) {
  const id = useId();
  const mostrar = useMensagem();
  const modoNota = !reprotocolo;
  const [data, setData] = useState(hojeLocal());
  const [oficio, setOficio] = useState(oficioInicial);
  const [processo, setProcesso] = useState("");
  const [obs, setObs] = useState("");
  const [eml, setEml] = useState<File | null>(null);
  useRascunho(!!eml);
  const [marcada, setMarcada] = useState<Previa | boolean>(false);
  const [justificativa, setJustificativa] = useState("");
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [parcial, setParcial] = useState(false);
  const [irmasFora, setIrmasFora] = useState<number[]>([]);
  // o que sai neste envio: no envio da nota, os envios (chave); no reprotocolo, as medicoes (id)
  // so' o que ja' foi ao orgao se reenvia: a outra metade do par, ainda sem nota, passaria a contar como enviada e a receber
  const medicoesRepro = (reprotocolo?.medicoes ?? []).filter(m => !FINAIS.includes(m.estado) && (m.protocolos.length > 0 || m.estado === "protocolada"));
  const dela = envios.filter(e => medicaoId !== undefined && e.medicao_ids.includes(medicaoId));
  const [marcados, setMarcados] = useState<string[]>(() => modoNota
    ? (dela.length > 0 ? dela : envios.slice(0, 1)).map(e => e.chave)
    : medicoesRepro.map(m => String(m.id)));

  // reprotocolo: o checklist do contrato (por natureza) e a nota que espera o "Validar"
  const [checklist, setChecklist] = useState<Record<string, Checklist | null>>({});
  const naturezas = [...new Set(medicoesRepro.filter(m => marcados.includes(String(m.id))).map(m => m.tipo))].sort().join(",");
  useEffect(() => {
    if (!reprotocolo) return;
    let vivo = true;
    for (const nat of naturezas.split(",").filter(Boolean)) {
      api<Checklist>(`/api/contratos/${reprotocolo.contratoId}/checklist-protocolo?natureza=${nat}`)
        .then(c => { if (vivo) setChecklist(x => ({ ...x, [nat]: c })); })
        .catch(() => { if (vivo) setChecklist(x => ({ ...x, [nat]: null })); });
    }
    return () => { vivo = false; };
  }, [reprotocolo, naturezas]);

  const escolhidos = envios.filter(e => marcados.includes(e.chave));
  const medicoesEscolhidas = medicoesRepro.filter(m => marcados.includes(String(m.id)));

  const erroData = !data ? "Informe a data do envio." : data > hojeLocal() ? "A data do envio não pode ser futura." : anoImpossivel(data);
  const conteudos = escolhidos.map(e => conteudo(e, irmasFora, data));
  const chave = modoNota && !erroData ? conteudos.join("\n") : "";
  const { atual, esperando, atualizar, tentar } = usePendencias(chave);
  const porEnvio = atual?.porEnvio ?? {};
  const apesar = modoNota ? !!atual && marcada === atual : marcada === true;
  const itens = conteudos.flatMap(c => porEnvio[c] ?? []);
  const semApostilamento = itens.some(i => i.codigo === "sem_apostilamento");
  const listaPendencias = modoNota ? itens.map(i => i.mensagem) : [
    ...[...new Set(medicoesEscolhidas.map(m => m.tipo))].flatMap(nat => {
      const faltam = (checklist[nat]?.itens ?? []).filter(i => i.situacao === "pendente");
      const varias = new Set(faltam.map(i => i.entidade_id)).size > 1;
      return faltam.map(i => `${i.tipo}${varias && i.entidade ? ` · ${i.entidade}` : ""}`);
    }).filter((p, i, l) => l.indexOf(p) === i),
    ...medicoesEscolhidas.flatMap(m => m.notas_a_validar_mensagens ?? []),
  ];
  const comPendencia = listaPendencias.length > 0;
  const um = marcados.length === 1;
  const exigeObs = modoNota && (semApostilamento || (!eml && !(um && (oficio.trim() || processo.trim()))));
  const rotuloProcesso = comSiga ? "Processo ou link do SIGA" : "Nº do processo no órgão";

  // O botao nao fica apagado esperando o formulario valer (issue #11): o clique diz o que falta, junto do campo.
  const faltas = {
    data: erroData,
    obs: semApostilamento && obs.trim().length < MIN_JUSTIFICATIVA ? SEM_APOSTILAMENTO
      : exigeObs && !obs.trim() ? SEM_COMO : undefined,
    apesar: comPendencia && !apesar ? "Marque para registrar o envio com as pendências." : undefined,
    justificativa: !modoNota && comPendencia && justificativa.trim().length < MIN_JUSTIFICATIVA ? JUSTIFICATIVA_CURTA : undefined,
  };
  type Chave = keyof typeof faltas;
  const erroDe = (c: Chave) => (tentou ? faltas[c] : undefined);
  const ids: Record<Chave, string> = { data: `${id}-data`, obs: `${id}-obs`, apesar: `${id}-apesar`, justificativa: `${id}-just` };

  // o que explica o clique parado nasce embaixo da parte visivel do corpo da janela: vem para a vista, a cada clique
  const [parou, setParou] = useState<{ campo: string } | null>(null);
  useNaVista(parou, () => parou && document.getElementById(`${parou.campo}-erro`));
  useNaVista(erro, () => recusaEm(document.getElementById(id)));

  const fechar = () => { if (parcial) aoRecarregar(); aoFechar(); };

  function registrar() {
    if (ocupado || esperando || atual?.falha) return;
    setTentou(true);
    const primeira = (Object.keys(faltas) as Chave[]).find(c => faltas[c]);
    if (primeira) { document.getElementById(ids[primeira])?.focus(); setParou({ campo: ids[primeira] }); return; }
    if (marcados.length === 0) { setErro("Marque o conteúdo deste envio."); return; }
    void (modoNota ? registrarNota() : registrarReprotocolo());
  }

  // o registro de um envio por vez; os ja' gravados saem da lista e ficam ditos se o seguinte for recusado
  function depoisDaFalha(x: unknown, feitos: string[], nomes: (c: string) => string) {
    const ja = feitos.length > 0 ? ` Já registrados: ${feitos.map(nomes).join(", ")}.` : "";
    if (feitos.length > 0) { setMarcados(m => m.filter(c => !feitos.includes(c))); setParcial(true); }
    // so' a resposta do servidor e' recusa dele: a rede que cai nao diz se gravou, e o .eml que mudou no computador nem saiu
    const motivo = mensagem(x).replace(/\.?$/, ".");
    const oQue = motivo.startsWith("Não foi possível confirmar") ? "" : semResposta(x) ? "Não foi possível confirmar se o envio foi registrado: "
      : x instanceof RecusaDaTela ? "O registro não foi enviado: " : "O servidor recusou o registro: ";
    setErro(`${oQue}${motivo}${ja} Os dados informados foram mantidos.`);
  }
  // a resposta que se perde nao diz que o servidor recusou: quem diz se o envio entrou e' a medicao dele. Sabendo so' depois, o
  // ultimo que faltava termina o ato; faltando outro (`resto`), ele fica dito, como na recusa
  const conferir = usePedidoConferido();
  function registrarUm(chave: string, medicoes: number[], onde: string, leva: string | FormData, pedido: () => Promise<unknown>, nome: string, resto: string[]) {
    let naHora = true;
    const entrou = async () => {
      const x = await api<Medicao>(`/api/medicoes/${medicoes[0]}`), antes = medicoesRepro.find(m => m.id === medicoes[0])?.protocolos ?? [];
      return x.estado === "protocolada" && x.protocolos.some(p => !antes.some(y => y.id === p.id) && p.data.slice(0, 10) === data);
    };
    return conferir<unknown>(pedido, entrou, { ato: chave, leva, formulario: true, dizer: setErro,
      recado: () => ({ naoDeu: "O envio externo não foi registrado", se: "se o envio externo foi registrado", onde }),
      feito: () => {
        esquecerRascunho(rascunhoDaNota(medicoes));           // o e-mail destas ja' foi; o das outras continua guardado
        if (naHora) return;
        if (resto.length === 0) { registrado(); return; }
        setMarcados(resto); setParcial(true); setErro(`Já registrados: ${nome}.`);
      } }).finally(() => { naHora = false; });
  }
  function registrado() {
    const varias = escolhidos.length > 1 || escolhidos.some(e => e.medicao_ids.length > 1) || parcial;
    mostrar({ titulo: "Envio registrado.", texto: !modoNota ? undefined
      : varias ? "As notas foram para Aguardando pagamento." : "A nota foi para Aguardando pagamento." });
    aoFeito("");
  }

  const nomeDe = (c: string) => envios.find(e => e.chave === c)?.descricao ?? c;
  async function registrarNota() {
    setOcupado(true); setErro("");
    const feitos: string[] = [];
    try {
      for (const [i, e] of escolhidos.entries()) {
        const campos = new URLSearchParams(conteudos[i]);
        const juntas = campos.getAll("irma_ids").map(Number);
        const lista = porEnvio[conteudos[i]].map(p => p.mensagem);
        const fd = new FormData();
        for (const [k, v] of campos) fd.append(k, v);
        fd.append("observacao", obs.trim());
        // cada envio tem o seu oficio e o seu processo: so' vao com um envio marcado
        if (oficio.trim() && escolhidos.length === 1) fd.append("numero_oficio", oficio.trim());
        if (processo.trim() && escolhidos.length === 1) fd.append("numero_processo", processo.trim());
        if (eml) fd.append("eml", eml);
        if (apesar) for (const p of lista) fd.append("confirmadas", p);
        try {
          await registrarUm(e.chave, [...e.medicao_ids, ...juntas], `${e.obra}, ${e.descricao}`, fd, async () => { try {
            await apiForm("/api/notas/envio-externo", fd);
          } catch (x) {
            // #1080 e #1090 (item 6): a pessoa ja' marcou "apesar" sobre uma lista que cobre a do servidor (a mesma, so'
            // com outra pontuacao, ou com itens que o servidor nao cobra): grava neste clique com a lista dele. Item
            // novo do servidor (que a pessoa nao viu) ainda pede a conferencia
            const agora: string[] = x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "CONFIRMAR_PENDENCIAS"
              ? x.corpo.pendencias ?? [] : [];
            const novosCodigos = ((x instanceof ApiErro ? x.corpo?.itens : null) ?? []) as { codigo: string }[];
            // o reajuste sem apostilamento pede a observacao escrita: so' segue se ela ja' esta' la'
            const pedeObs = novosCodigos.some(i => i.codigo === "sem_apostilamento") && obs.trim().length < MIN_JUSTIFICATIVA;
            if (!(apesar && agora.length > 0 && !pedeObs && contida(agora, lista))) throw x;
            const deNovo = new FormData();
            for (const [k, v] of fd.entries()) if (k !== "confirmadas") deNovo.append(k, v);
            for (const p of agora) deNovo.append("confirmadas", p);
            await apiForm("/api/notas/envio-externo", deNovo);
          } }, e.descricao, escolhidos.slice(i + 1).map(x => x.chave));
        } catch (x) {
          if (x instanceof ApiErro && x.status === 422 && x.corpo?.codigo === "CONFIRMAR_PENDENCIAS") {
            // A lista mudou entre a consulta e a gravacao. So' o registro que mudou precisa de outra lista.
            const agora: string[] = x.corpo.pendencias ?? [];
            const novos = agora.map((mensagem, j) => ({ mensagem, codigo: x.corpo.itens?.[j]?.codigo ?? "" }));
            atualizar(conteudos[i], novos);
            if (feitos.length > 0) { setMarcados(m => m.filter(c => !feitos.includes(c))); setParcial(true); }
            setErro(`${apesar ? "O que falta mudou: confira as pendências e registre novamente."
              : "Confira as pendências deste envio, como o servidor as registra, e clique em Registrar novamente."}${feitos.length > 0
              ? ` Já registrados: ${feitos.map(c => envios.find(x2 => x2.chave === c)?.descricao ?? c).join(", ")}.` : ""}`);
            setOcupado(false);
            return;
          }
          throw x;
        }
        feitos.push(e.chave);
      }
    } catch (x) {
      depoisDaFalha(x, feitos, nomeDe);
      setOcupado(false);
      return;
    }
    setOcupado(false);
    registrado();
  }

  const tituloDe = (c: string) => { const m = medicoesRepro.find(y => String(y.id) === c); return m ? tituloMedicao(m) : c; };
  async function registrarReprotocolo() {
    setOcupado(true); setErro("");
    const feitos: string[] = [];
    try {
      for (const [i, m] of medicoesEscolhidas.entries()) {
        const p = processo.trim(), leva = JSON.stringify({
          data, numero_oficio: (um && oficio.trim()) || null,
          numero_processo: um && p && !ehLink(p) ? p : null,
          ...(um && p && ehLink(p) ? { link_siga: p } : {}),
          // so' quando a pessoa assumiu a pendencia: sem isso o servidor trava com certidao pendente (422)
          ...(comPendencia && apesar ? { apesar_das_pendencias: true, justificativa: justificativa.trim() } : {}),
        });
        await registrarUm(String(m.id), [m.id], tituloMedicao(m), leva, () => api(`/api/medicoes/${m.id}/protocolo`, { method: "POST", body: leva }), tituloMedicao(m),
          medicoesEscolhidas.slice(i + 1).map(x => String(x.id)));
        feitos.push(String(m.id));
      }
    } catch (x) {
      depoisDaFalha(x, feitos, tituloDe);
      setOcupado(false);
      return;
    }
    setOcupado(false);
    registrado();
  }

  const marcar = (chave: string, sim: boolean) => {
    const novo = sim ? [...marcados, chave] : marcados.filter(c => c !== chave);
    setMarcados(novo);
  };
  // #1080: "também para reprotocolo" so' quando a medicao ja' foi protocolada (o servidor avisa "já está protocolada")
  const jaProtocolada = escolhidos.some(e => (pendencias?.[e.chave] ?? [])
    .some(t => /já está protocolada/i.test(t)));
  const sub = modoNota
    ? `${escolhidos.map(e => e.descricao).join(" e ") || "Envio da nota"}${escolhidos.length === 1 && notasCurto(escolhidos[0]) ? ` · ${notasCurto(escolhidos[0])}` : ""}${jaProtocolada ? " · também para reprotocolo" : ""}`
    : `${medicoesEscolhidas.map(tituloMedicao).join(" e ") || "Medição"} · reprotocolo`;

  return (
    <Janela titulo="Registrar envio externo" texto={sub} largura="larga" formulario presa={ocupado} aoFechar={fechar}
      pe={<>
        <Botao tom="contorno" disabled={ocupado} onClick={fechar}>Cancelar</Botao>
        <Botao tom="cheio" type="submit" form={id} ocupado={ocupado} disabled={esperando || !!atual?.falha}>Registrar</Botao>
      </>}>
      <form id={id} className="k-pilha k-pilha--4" noValidate onSubmit={(ev: FormEvent) => { ev.preventDefault(); registrar(); }}>
        <Trava fechada={ocupado}>
        <Grade n={2}>
          <Campo rotulo="Data do envio" id={ids.data} obrigatorio ajuda="Não aceita data futura" erro={erroDe("data")}>
            <input id={ids.data} name="enviado_em" type="date" className="k-campo__entrada" autoComplete="off" min={DATA_MINIMA} max={hojeLocal()} value={data}
              {...invalido(erroDe("data"), ids.data)} onChange={ev => setData(ev.target.value)} />
          </Campo>
          <Campo rotulo="Nº do ofício" id={`${id}-oficio`} ajuda={!um ? "Marque um envio só para informar ofício e processo." : undefined}>
            <input id={`${id}-oficio`} name="numero_oficio" className="k-campo__entrada" autoComplete="off" spellCheck={false}
              maxLength={modoNota ? 40 : 100} value={oficio} disabled={!um} onChange={ev => setOficio(ev.target.value)} />
          </Campo>
          <Campo rotulo={rotuloProcesso} id={`${id}-processo`} largo
            ajuda={comSiga ? "O nº do processo ou o link de acompanhamento do SIGA" : undefined}>
            <input id={`${id}-processo`} name="numero_processo" className="k-campo__entrada" autoComplete="off" spellCheck={false}
              maxLength={300} value={processo} disabled={!um}
              placeholder={comSiga ? "0041872-33.2026 ou https://…" : "nº atribuído pelo órgão ao protocolo…"}
              onChange={ev => setProcesso(ev.target.value)} />
          </Campo>
          {modoNota && (
            <CampoRotulo rotulo="E-mail enviado (.eml, opcional)" largo>
              {eml ? <Arquivo tipo="eml" nome={eml.name} detalhe={`.eml · ${Math.max(1, Math.round(eml.size / 1024))} KB`}
                acoes={<Tirar rotulo="Remover o e-mail" aoTirar={() => setEml(null)} />} />
                : <Soltar texto="Arraste o .eml" linha aceitar=".eml,message/rfc822" aoEscolher={a => setEml(a[0] ?? null)} desligado={ocupado} />}
            </CampoRotulo>
          )}
          {modoNota && (
            <Campo rotulo="Como e para quem a nota foi enviada" id={ids.obs} largo tipo="area" erro={erroDe("obs")} obrigatorio={exigeObs}
              ajuda={semApostilamento ? `Sem apostilamento, escreva pelo menos ${MIN_JUSTIFICATIVA} caracteres, mesmo com ofício, processo ou e-mail.`
                : "Obrigatório quando não há ofício, processo ou e-mail anexado."}>
              <textarea aria-required={exigeObs} id={ids.obs} name="observacao" className="k-campo__entrada" maxLength={2000} value={obs}
                placeholder="Ex.: protocolada no balcão do órgão, com as certidões impressas…" {...invalido(erroDe("obs"), ids.obs)}
                onChange={ev => setObs(ev.target.value)} />
            </Campo>
          )}
        </Grade>

        <fieldset className="k-form__conjunto">
          <legend className="k-form__legenda">Conteúdo deste envio</legend>
          <div className="k-form__opcoes k-form__opcoes--coluna">
            {modoNota ? envios.map(e => (
              <div key={e.chave} className="k-pilha k-pilha--2">
                <Marcar marcado={marcados.includes(e.chave)} aoMudar={sim => marcar(e.chave, sim)}>
                  {[e.descricao, notasCurto(e), brl(e.valor_centavos)].filter(Boolean).join(" · ")}
                </Marcar>
                {(e.irmas ?? []).map(i => (
                  <Marcar key={i.medicao_id} marcado={!irmasFora.includes(i.medicao_id)}
                    aoMudar={sim => {
                      setIrmasFora(sim ? irmasFora.filter(x => x !== i.medicao_id) : [...irmasFora, i.medicao_id]);
                    }}>
                    Incluir também {i.tipo === "reajuste" ? "o" : "a"} {i.titulo}
                  </Marcar>
                ))}
              </div>
            )) : medicoesRepro.map(m => (
              <Marcar key={m.id} marcado={marcados.includes(String(m.id))} aoMudar={sim => marcar(String(m.id), sim)}>
                {tituloMedicao(m)}
              </Marcar>
            ))}
          </div>
        </fieldset>

        {esperando && <Carregando rotulo="Conferindo as pendências do envio…" linhas={2} />}
        {atual?.falha && <Falha variante="compacta" titulo="Não foi possível conferir as pendências." aoTentar={tentar}>
          {atual.falha}
        </Falha>}
        {comPendencia && (
          <div className="k-aviso k-aviso--alerta">
            <IconeKit nome="alerta" className="k-aviso__icone" />
            <p className="k-aviso__titulo">Pendências deste envio</p>
            <div className="k-aviso__texto k-pilha k-pilha--3">
              <ul className="k-lista k-lista--compacta k-lista--sem-fio k-lista--frases">
                {listaPendencias.map((p, i) => (
                  <li key={i} className="k-lista__item"><span className="k-lista__textos"><span className="k-lista__titulo">{p}</span></span></li>
                ))}
              </ul>
              <div className="k-campo" data-estado={erroDe("apesar") ? "erro" : undefined}>
                <label className="k-marcar">
                  <input id={ids.apesar} className="k-marcar__caixa" type="checkbox" checked={apesar} {...invalido(erroDe("apesar"), ids.apesar)}
                    onChange={ev => setMarcada(ev.target.checked && (atual ?? true))} />
                  <span className="k-marcar__texto">Registrar apesar das pendências</span>
                </label>
                {erroDe("apesar") && <MensagemCampo id={`${ids.apesar}-erro`}>{erroDe("apesar")}</MensagemCampo>}
              </div>
              {!modoNota && (
                <Campo rotulo="Justificativa" id={ids.justificativa} obrigatorio tipo="area" ajuda={`${MIN_JUSTIFICATIVA} caracteres ou mais`}
                  erro={erroDe("justificativa")}>
                  <textarea id={ids.justificativa} name="justificativa" className="k-campo__entrada" maxLength={500}
                    value={justificativa} placeholder="Motivo para registrar o envio com a pendência…"
                    {...invalido(erroDe("justificativa"), ids.justificativa)} onChange={ev => setJustificativa(ev.target.value)} />
                </Campo>
              )}
            </div>
          </div>
        )}
        </Trava>
        {erro && <Recusa>{erro}</Recusa>}
      </form>
    </Janela>
  );
}

function Marcar({ marcado, aoMudar, children }: { marcado: boolean; aoMudar: (sim: boolean) => void; children: ReactNode }) {
  return (
    <label className="k-marcar">
      <input className="k-marcar__caixa" type="checkbox" checked={marcado} onChange={ev => aoMudar(ev.target.checked)} />
      <span className="k-marcar__texto">{children}</span>
    </label>
  );
}

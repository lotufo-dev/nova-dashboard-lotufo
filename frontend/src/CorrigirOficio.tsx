import { useEffect, useRef, useState } from "react";
import { api, ApiErro, mensagemDeErro, semResposta } from "./api";
import { contar } from "./formato";
import { FimDaJanela } from "./JanelaEnvioExterno";
import { Botao } from "./medicaoKit";
import { useMensagem } from "./mensagemFlutuante";
import { Aviso, Campo, Janela, Trava } from "./pecasKit";
import { mesmoOficio, mesmoTexto, usePedidoConferido } from "./pedidoConferido";
import { useRascunho } from "./rascunho";

// O nº do oficio, os dias e a justificativa: os campos do pedido novo (FluxoOficio) e a janela que os corrige ate' o envio,
// sem descartar o oficio nem os anexos. A regra mora em `pleitos.corrigir`.

/** O teto do pedido na API (`api_pleitos.CriarIn.dias`). */
export const DIAS_FORA = "Informe de 1 a 3.650 dias.";
export const diasValidos = (dias: string) => Number(dias) >= 1 && Number(dias) <= 3650;
export const soAlgarismos = (v: string) => v.replace(/\D/g, "");

type NumeroUsado = { na_carta: string; usos: string[] };

/** Onde o numero digitado ja' foi usado, enquanto a pessoa digita: aviso, que nao trava. `parado`: o formulario ja' grava. */
export function AvisoNumeroUsado({ contratoId, numero, pleitoId, parado }: { contratoId?: number; numero: string; pleitoId?: number; parado?: boolean }) {
  const [usado, setUsado] = useState<NumeroUsado | null>(null);
  const digitado = numero.trim();
  useEffect(() => {
    if (!contratoId || !digitado) { setUsado(null); return; }
    if (parado) return;
    let vivo = true;
    const t = setTimeout(() => {
      api<NumeroUsado>(`/api/contratos/${contratoId}/numero-oficio?numero=${encodeURIComponent(digitado)}${pleitoId ? `&pleito=${pleitoId}` : ""}`)
        .then(x => { if (vivo) setUsado(Array.isArray(x?.usos) && x.usos.length > 0 ? x : null); })
        .catch(() => { if (vivo) setUsado(null); });
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [contratoId, digitado, pleitoId, parado]);
  return usado && <Aviso tom="alerta" papel="status" titulo={`Nº ${usado.na_carta} já usado`}>{usado.usos.join("; ")}</Aviso>;
}

type Pedido = { id: number; contrato_id?: number; tipo: string; numero_oficio: string | null; dias: number | null; justificativa: string | null;
  nome_documento: string | null; assinado_arquivo: string | null; montado_sha256?: string | null; assinado_sha256?: string | null };

/** Outra pessoa (ou outra aba) corrigiu o pedido, montou a carta ou anexou a assinada depois que esta tela os leu
 *  (`pleitos.CartaMudou`). */
export const cartaMudou = (e: unknown): e is ApiErro => e instanceof ApiErro && e.status === 409 && e.corpo?.codigo === "CARTA_MUDOU";

/** O que uma tentativa mandou, e se e' o que o oficio tem agora. */
type Corrigido = { numero_oficio: string; dias?: number; justificativa?: string };
const ficou = (c: Corrigido, x: Pedido) => mesmoOficio(c.numero_oficio, x.numero_oficio)
  && (c.dias === undefined || (x.dias === c.dias && mesmoTexto(c.justificativa ?? "", x.justificativa)));

const doPedido = (p: Pedido) => ({ numero: p.numero_oficio ?? "", dias: p.dias ? String(p.dias) : "", justificativa: p.justificativa ?? "" });

/** `aoGravar`: corrigido; `naTela`, esta janela ainda esta' aberta. `aoReler`: outra pessoa mudou o oficio depois que esta pagina o
 *  leu; a janela fica, com o que se digitou. */
export function JanelaCorrigirOficio({ p, aoFechar, aoGravar, aoReler }: {
  p: Pedido; aoFechar: () => void; aoGravar: (naTela: boolean) => unknown; aoReler: () => unknown;
}) {
  const agora = doPedido(p);
  const [campos, setCampos] = useState(agora);
  const { numero, dias, justificativa } = campos;
  const mudar = (campo: keyof typeof campos, valor: string) => setCampos(x => ({ ...x, [campo]: valor }));
  // a pagina se releu com a janela aberta: o campo em que a pessoa nao mexeu passa ao valor de agora; o que ela digitou fica
  const abriu = useRef(agora), lido = useRef(agora);
  useEffect(() => {
    const antes = lido.current, novo = doPedido(p);
    lido.current = novo;
    setCampos(x => ({ numero: x.numero === antes.numero ? novo.numero : x.numero, dias: x.dias === antes.dias ? novo.dias : x.dias,
      justificativa: x.justificativa === antes.justificativa ? novo.justificativa : x.justificativa }));
  }, [p]);
  /** Os dois mexeram no mesmo campo: o da pessoa fica na caixa, e o de agora aparece ao lado. */
  const outro = (campo: keyof typeof campos) => (agora[campo] !== abriu.current[campo] && agora[campo] !== campos[campo] ? agora[campo] : "");
  const [tentou, setTentou] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [recusa, setRecusa] = useState("");
  const avisar = useMensagem(), conferir = usePedidoConferido();
  const semVolta = useRef<Corrigido[]>([]);          // as tentativas cuja resposta se perdeu
  const prazo = p.tipo === "prazo";
  const erros = { numero: numero.trim() ? undefined : "Informe o nº do ofício.", dias: !prazo || diasValidos(dias) ? undefined : DIAS_FORA,
    justificativa: !prazo || justificativa.trim() ? undefined : "Escreva a justificativa do pedido." };
  const id = (campo: string) => `corrigir-${p.id}-${campo}`;
  const mexeu = numero !== agora.numero || (prazo && (dias !== agora.dias || justificativa !== agora.justificativa));
  useRascunho(mexeu);

  async function gravar() {
    setTentou(true);
    const falta = (Object.keys(erros) as (keyof typeof erros)[]).find(k => erros[k]);
    if (falta) { document.getElementById(id(falta))?.focus(); return; }
    if (!mexeu) { aoFechar(); return; }
    const corrigido: Corrigido = { numero_oficio: numero.trim(), ...(prazo ? { dias: Number(dias), justificativa: justificativa.trim() } : {}) };
    const rota = `/api/pleitos/${p.id}`, oficio = `o ofício${p.numero_oficio ? ` ${p.numero_oficio}` : ""}`;
    const pedir = (v: Pedido) => api<Pedido>(`${rota}/corrigir`, { method: "POST", body: JSON.stringify({ ...corrigido,
      visto: { numero_oficio: v.numero_oficio, dias: v.dias ?? null, justificativa: v.justificativa ?? null,
        montado_sha256: v.montado_sha256 ?? null, assinado_sha256: v.assinado_sha256 ?? null } }) })
      .catch((e: unknown) => { if (semResposta(e)) semVolta.current.push(corrigido); throw e; });
    setGravando(true); setRecusa("");
    try {
      await conferir(() => pedir(p).catch(async (e: unknown) => {
        // o pedido que "mudou" pode ser o da tentativa de antes, cuja resposta se perdeu: esta entra por cima dela, que nao deixou carta
        const x = cartaMudou(e) && semVolta.current.length > 0 ? await api<Pedido>(rota).catch(() => null) : null;
        if (x && semVolta.current.some(c => ficou(c, x))) return pedir({ ...x, montado_sha256: null, assinado_sha256: null });
        throw e;
      }), async () => { const x = await api<Pedido>(rota); return ficou(corrigido, x) ? x : null; }, {
        leva: JSON.stringify(corrigido), formulario: true, dizer: setRecusa,
        feito: (_x, naTela) => { avisar({ titulo: "Ofício corrigido.", texto: p.nome_documento ? "Monte a carta de novo." : undefined }); return aoGravar(naTela); },
        recado: () => ({ naoDeu: `Não foi possível corrigir ${oficio}`, se: `se ${oficio} foi corrigido` }),
      });
    } catch (e) { setRecusa(mensagemDeErro(e)); if (cartaMudou(e)) void aoReler(); } finally { setGravando(false); }
  }

  return (
    <Janela titulo="Corrigir o ofício" largura="media" formulario presa={gravando} aoFechar={aoFechar}
      pe={<>
        <Botao disabled={gravando} onClick={aoFechar}>Cancelar</Botao>
        <Botao tom="cheio" ocupado={gravando} gerundio="Salvando…" onClick={() => void gravar()}>Salvar</Botao>
      </>}>
      <div className="k-pilha k-pilha--4">
        {p.nome_documento && <Aviso tom="alerta">{p.assinado_arquivo ? "A carta montada e a assinada deixam de valer: monte e assine de novo."
          : "A carta montada deixa de valer: monte de novo."}</Aviso>}
        <Trava fechada={gravando}>
          <Campo rotulo="Nº do ofício (CT)" id={id("numero")} erro={tentou ? erros.numero : undefined} ajuda={outro("numero") && `Agora: ${outro("numero")}`}>
            <input name="numero_oficio" autoComplete="off" spellCheck={false} maxLength={40} value={numero} onChange={ev => mudar("numero", ev.target.value)} />
          </Campo>
          <AvisoNumeroUsado contratoId={p.contrato_id} numero={numero} pleitoId={p.id} parado={gravando} />
          {prazo && (<>
            <Campo rotulo="Dias de prorrogação" id={id("dias")} erro={tentou ? erros.dias : undefined} ajuda={outro("dias") && `Agora: ${contar(p.dias!, "dia", "dias")}`}>
              <input name="dias" autoComplete="off" spellCheck={false} inputMode="numeric" maxLength={4} value={dias} onChange={ev => mudar("dias", soAlgarismos(ev.target.value))} />
            </Campo>
            <Campo rotulo="Justificativa" id={id("justificativa")} variante="area" erro={tentou ? erros.justificativa : undefined}>
              <textarea name="justificativa" autoComplete="off" rows={5} maxLength={20000} value={justificativa} onChange={ev => mudar("justificativa", ev.target.value)} />
            </Campo>
            {outro("justificativa") && <details className="ob-recolhe" open><summary>Justificativa de agora</summary><p className="k-texto" style={{ whiteSpace: "pre-wrap" }}>{outro("justificativa")}</p></details>}
          </>)}
        </Trava>
        <FimDaJanela motivo={recusa} />
      </div>
    </Janela>
  );
}

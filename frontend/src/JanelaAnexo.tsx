import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ApiErro, apiForm, mensagemDeErro, SESSAO_RENOVADA } from "./api";
import {
  cnpjBR, NATUREZA, ROTULO_TIPO, TIPOS, type Lida, type LidaRegularidade, type LidosCertidao, type LidosRegularidade, type RespostaLer, type SalvoComo,
} from "./documentosDados";
import { Girador, IconeKit } from "./iconesKit";
import { type EmpresaDoc } from "./documentosTela";
import { fraseSaiuDe, type SaiuDe } from "./matriz";
import { Aviso, Campo, Janela, Selo, type TomSelo } from "./pecasKit";
import { useRascunho } from "./rascunho";
// emissao/validade sao DATAS PURAS do papel que o orgao emitiu: fmtDataPura nao passa por fuso.
import { fmtCompetencia, fmtDataPura } from "./tempo";
import "./janelaAnexo.css";

/* A janela do anexo (03/12/2026, prototipo aprovado de Documentos): o "Anexar PDF" de todo o sistema. A pessoa escolhe
 * ou arrasta os PDFs; cada um vira uma ficha que o servidor le, um por vez (a leitura roda em subprocesso, com vagas
 * limitadas), e a pessoa confere e salva. A ficha diz o estado num selo: Na fila, Lendo…, Confira, Digite os dados,
 * Recusado, Já cadastrada, Salvando…, Salva. Corrigir (decisao 7 do dono) poe o que foi lido em campos: o digitado vai
 * com corrigido=1 e a certidao fica marcada como informada manualmente, com o lido e o corrigido na auditoria (04/12/2026:
 * tambem a digitacao que abriu com o que a leitura achou, e a folha do DP com a empresa escolhida no lugar da leitura,
 * entre as que o cabecalho cita). Na certidao lida do texto do PDF o tipo fica travado (o servidor confere tipo e datas
 * com o texto); "Regularidade mensal" so' aparece quando a leitura disse folha ou o PDF nao tem texto.
 * `empresaPadrao` e `tipoPedido` (Obra, Inicio, Envio da nota, pagina da empresa) abrem a janela ja' com a empresa e o
 * documento; a leitura de outra empresa vem com aviso. Fechar guarda o que falta salvar, e o que for
 * recusado depois de fechada espera a pessoa ver o motivo: em Documentos o botao Anexar PDF
 * reabre a fila; na Obra e no Envio da nota, que nao o tem, o aviso FilaPorSalvar.
 * Apolice e endosso nao entram aqui: sao do cadastro (Administracao). */

type EstadoFicha = "fila" | "lendo" | "confira" | "digite" | "recusado" | "jacad" | "gravando" | "gravada";

type Campos = {
  entidade_id: string; documento: string; emissao: string; validade: string; natureza: string; competencia: string; numero: string;
};

/** O que a recusa de repetida deixa responder com um botao: a frase do servidor diz "use <rotulo>" e o campo vai com 1.
 *  O PDF ja' salvo em outra empresa ou tipo, que traz mesmo as duas certidoes; e a mesma certidao ja' salva com outro
 *  arquivo (o PDF errado), que este substitui. */
type Resposta = "nas_duas" | "trocar_pdf";
const RESPOSTAS: { campo: Resposta; rotulo: string }[] = [
  { campo: "nas_duas", rotulo: "Salvar nas duas" }, { campo: "trocar_pdf", rotulo: "Trocar o PDF" }];

type Ficha = {
  id: number; arquivo: File; url: string | null; estado: EstadoFicha;
  /** A empresa e o documento da linha em que ESTE arquivo foi anexado. A janela pode ja' estar aberta para outra linha
   *  quando a leitura termina. */
  pedido: { tipo?: string; empresa?: EmpresaDoc };
  leitura?: Lida; regularidade?: LidaRegularidade;
  campos?: Campos;
  /** Corrigir: o que a leitura propos, para o "Desfazer correção". */
  lido?: { leitura?: Lida; regularidade?: LidaRegularidade };
  motivo?: string; rede?: boolean; erro?: string; mensagem?: string; aviso?: string;
  /** O codigo da recusa digitavel ("sem-texto", "sem-validade", "regularidade-sem-empresa"...). */
  codigo?: string;
  /** A digitacao abriu com o que a leitura da certidao achou (`lidos`): salvar e' correcao (corrigido=1). */
  deLidos?: boolean;
  /** Salva, mas a que vale continua sendo outra: a frase do servidor (`vale_outra`). */
  valeOutra?: string;
  /** A escolha da pessoa numa recusa de "Já cadastrada" (`RESPOSTAS`): vai no envio seguinte da ficha. */
  respostas?: Resposta[];
  /** As empresas que a folha cita: a escolha da empresa fica entre elas. */
  candidatas?: number[];
  salvoComo?: SalvoComo;
  /** Estava por salvar quando a janela fechou: se terminar recusada, a pessoa ainda nao viu o motivo (`naoVista`). */
  ficou?: boolean;
};

/** De onde a janela foi aberta: o documento pedido (chave da certidao ou "regularidade") e a empresa. `voltar`: para
 *  onde o foco vai ao fechar quando ninguem tinha o foco (os PDFs arrastados para a pagina). */
export type OrigemAnexo = { tipo?: string; entidade_id?: number; voltar?: HTMLElement | null };

export type AnexarRef = {
  /** O botao "Anexar": com fila pendente e sem pedido, reabre a janela; senao, abre a escolha de arquivos. */
  escolher: (tipo?: string, entidadeId?: number) => void;
  /** Arquivos que chegaram por fora (a area de arrastar da pagina). */
  receber: (arquivos: File[], origem?: OrigemAnexo) => void;
};

const SELO_FICHA: Record<EstadoFicha, [TomSelo, string]> = {
  fila: ["neutro", "Na fila"], lendo: ["info", "Lendo…"], confira: ["info", "Confira"], digite: ["alerta", "Digite os dados"],
  recusado: ["ruim", "Recusado"], jacad: ["neutro", "Já cadastrada"], gravando: ["info", "Salvando…"], gravada: ["bom", "Salva"],
};
const PENDENTES: EstadoFicha[] = ["fila", "lendo", "confira", "digite", "gravando"];
/** Terminou recusada com a janela fechada. Continua na fila ate' a janela abrir e fechar de novo. */
const naoVista = (x: Ficha) => !!x.ficou && (x.estado === "recusado" || x.estado === "jacad");
const volta = (x: Ficha) => PENDENTES.includes(x.estado) || naoVista(x);
const MOTIVO_CORRIGIR = "Corrija o que a leitura errou e salve. A certidão fica marcada como informada manualmente.";
const MOTIVO_CORRIGIR_DIGITADA = "Corrija os dados e salve. A certidão já salva com este PDF é substituída por esta.";
/** A certidao ja' esta' salva igual e o PDF tambem vale em outro lugar ("Este PDF também vale como…"). */
const MOTIVO_TIRAR_DE_LA = "Salve sem mudar os dados para tirar este PDF do outro lugar. Mudar os dados corrige só esta certidão.";
const MOTIVO_CORRIGIR_FOLHA = "Escolha a empresa certa e salve. A troca fica registrada com o que foi lido.";

type RespostaSalvar = {
  documento?: string; entidade_id?: number; entidade?: string; tipo?: string; validade?: string; competencia?: string; leitura?: string;
  /** Corrigir a certidao: as empresas e tipos de onde o PDF saiu ("Beta (municipal)"). */
  tirada_de?: string[];
  /** A certidao entrou, mas a que vale e' outra: a frase do servidor diz qual e, se for o caso, "use Trocar o PDF". */
  vale_outra?: string | null;
  /** O PDF desta certidao tinha sumido da pasta e voltou para ela: os dados da resposta sao os que ja' estavam salvos. */
  arquivo_de_volta?: boolean;
  /** A folha do DP: o mes (e a empresa) em que o arquivo estava anexado, e de onde saiu. */
  saiu_de?: SaiuDe | null;
};
/** O que foi salvo, para a pagina reler e marcar a linha ("Salva agora"). A pagina pode devolver um complemento da
 *  mensagem da ficha (Documentos: "Fora de A renovar agora e da cobrança de amanhã."). */
export type Salvo = { documento: "certidao" | "regularidade"; entidade_id: number; tipo?: string; competencia?: string };

const ehPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const tamanho = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const urlDe = (f: File) => (typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : null);
const soltarUrl = (u: string | null) => { if (u && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(u); };
/** A falha passageira, que se tenta de novo com o mesmo arquivo: a rede, o servidor e a sessao que venceu ou se renovou em outra aba. */
const rede = (e: unknown) => !(e instanceof ApiErro) || e.status === 0 || e.status === 401 || e.status >= 500 || e.message === SESSAO_RENOVADA;
const nomeDocumento = (chave: string) => (chave === "regularidade" ? "Regularidade mensal" : ROTULO_TIPO[chave] ?? chave);
/** O teto da competencia (aaaa-mm), como no servidor: a folha do DP de um mes que ainda nao acabou nao existe. O mes
 *  corrente so' quando a leitura o achou no cabecalho da folha. */
const tetoDoMes = (lida: boolean) => {
  const d = new Date();
  if (!lida) d.setMonth(d.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
/** A competencia do nome `MMAAAA - ...pdf` que o DP usa, quando o cabecalho da folha nao foi lido (docs/runbook.md). */
const competenciaDoNome = (nome: string) => {
  const m = /^(0[1-9]|1[0-2])(20\d{2})(?!\d)/.exec(nome);
  return m && `${m[2]}-${m[1]}` <= tetoDoMes(false) ? `${m[2]}-${m[1]}` : "";
};
/** "válida até dd/mm/aaaa" da recusa de repetida, para o selo "Já cadastrada · válida até …" (como no prototipo). */
const validadeDaRepetida = (mensagem?: string) => /válida até (\d{2}\/\d{2}\/\d{4})/.exec(mensagem ?? "")?.[1];

/** O aviso da pagina que abre a janela pela linha do documento e nao tem o botao Anexar PDF: o que ficou por salvar e a volta
 *  a' fila. `n`: o de `aoFicarNaFila`. */
export function FilaPorSalvar({ n, aoReabrir }: { n: number; aoReabrir: () => void }) {
  if (!n) return null;
  return (
    <Aviso tom="alerta" papel="status" acoes={<button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={aoReabrir}>Reabrir a fila</button>}>
      {n === 1 ? "Ficou 1 arquivo não salvo." : `Ficaram ${n} arquivos não salvos.`}
    </Aviso>
  );
}

const JanelaAnexo = forwardRef<AnexarRef, {
  empresas: EmpresaDoc[]; empresaPadrao?: EmpresaDoc; tipoPedido?: string;
  aoGravar: (salvo: Salvo) => Promise<string | void> | string | void;
  /** O anuncio da pagina (fora da janela): o que ficou na fila quando a janela fecha. */
  anunciar?: (t: string) => void;
  /** Quantos arquivos ficaram por salvar com a janela fechada (zero com ela aberta): o `FilaPorSalvar` da pagina. */
  aoFicarNaFila?: (n: number) => void;
  /** Quantos arquivos lidos esperam a pessoa salvar (Confira, Digite) ou foram recusados com a janela fechada: o contador "N não salvas" do botao da pagina. */
  aoMudarPendentes?: (n: number) => void;
}>(function JanelaAnexo({ empresas, empresaPadrao, tipoPedido, aoGravar, anunciar, aoFicarNaFila, aoMudarPendentes }, ref) {
  const id = useId();
  const [fila, setFila] = useState<Ficha[]>([]);
  const [aberta, setAberta] = useState(false);
  const [origem, setOrigem] = useState<OrigemAnexo>({});
  const [falado, setFalado] = useState("");
  const [arrastando, setArrastando] = useState(false);
  const [voltaLeitura, setVoltaLeitura] = useState(0);
  const [salvandoLote, setSalvandoLote] = useState(false);
  const voltar = useRef<HTMLElement | null>(null);
  const seq = useRef(0);
  const lendo = useRef(false);
  const entrada = useRef<HTMLInputElement>(null);
  const pedidoDaEscolha = useRef<OrigemAnexo | null>(null);
  const filaRef = useRef(fila);
  filaRef.current = fila;

  const tipoAtual = origem.tipo ?? tipoPedido;
  const empresaDe = (o: OrigemAnexo) => (o.entidade_id !== undefined ? empresas.find(e => e.entidade_id === o.entidade_id) : undefined) ?? empresaPadrao;
  const empresaAtual = empresaDe(origem);

  const atualizar = (fid: number, mudanca: Partial<Ficha>) => setFila(f => f.map(x => (x.id === fid ? { ...x, ...mudanca } : x)));
  const falar = (t: string) => setFalado(t);
  const domFicha = (fid: number) => document.getElementById(`${id}-ficha-${fid}`);
  const focarDepois = (achar: () => HTMLElement | null) => setTimeout(() => {
    const el = achar();
    if (!el) return;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
  }, 0);

  /** A pessoa esta' num campo de outra ficha: levar o foco dali cortaria a data no meio. */
  const digitaEmOutra = (fid?: number) => {
    const onde = document.activeElement;
    return !!onde?.matches("input, select, textarea") && !(fid !== undefined && domFicha(fid)?.contains(onde));
  };

  const porSalvar = fila.filter(x => x.estado === "confira" || x.estado === "digite" || (!aberta && naoVista(x))).length;
  useEffect(() => { aoMudarPendentes?.(porSalvar); }, [porSalvar, aoMudarPendentes]);
  useRascunho(porSalvar > 0, "pagina");
  const naFila = aberta ? 0 : fila.filter(volta).length;
  useEffect(() => { aoFicarNaFila?.(naFila); }, [naFila, aoFicarNaFila]);

  // as URLs do "Ver PDF" saem com a janela (a pagina que a usa pode sair com fila pendente)
  useEffect(() => () => { filaRef.current.forEach(x => soltarUrl(x.url)); }, []);

  const receber = (arquivos: File[], nova?: OrigemAnexo) => {
    if (!arquivos.length) return;
    let desta = origem;
    if (nova) {
      const { voltar: alvo, ...pedido } = nova;
      if (alvo !== undefined) voltar.current = alvo;
      // so' o `voltar` (arrasto na pagina) nao troca o pedido; a escolha pelo botao sempre traz tipo e empresa
      if ("tipo" in pedido || "entidade_id" in pedido) { desta = pedido; setOrigem(pedido); }
    }
    const pedidoDaFicha = { tipo: desta.tipo ?? tipoPedido, empresa: empresaDe(desta) };
    const fichas: Ficha[] = arquivos.map(arquivo => ({
      id: ++seq.current, arquivo, url: ehPdf(arquivo) ? urlDe(arquivo) : null, estado: ehPdf(arquivo) ? "fila" : "recusado", pedido: pedidoDaFicha,
      ...(ehPdf(arquivo) ? {} : { motivo: "Somente PDF." }),
    }));
    setFila(f => {
      // a janela fechada e reaberta com arquivos novos so' guarda o que falta salvar ou ver
      const fica = aberta ? f : f.filter(x => { const sai = !volta(x); if (sai) soltarUrl(x.url); return !sai; });
      return [...fica, ...fichas];
    });
    setAberta(true);
  };

  useImperativeHandle(ref, () => ({
    escolher: (tipo?: string, entidadeId?: number) => {
      if (tipo === undefined && entidadeId === undefined && filaRef.current.some(volta)) { setAberta(true); return; }
      pedidoDaEscolha.current = { tipo, entidade_id: entidadeId };
      entrada.current?.click();
    },
    receber,
  }));

  // ------------------------------------------------------------------ leitura, um por vez, com a janela aberta
  useEffect(() => {
    if (!aberta || lendo.current) return;
    const prox = fila.find(x => x.estado === "fila");
    if (!prox) return;
    lendo.current = true;
    atualizar(prox.id, { estado: "lendo" });
    void ler(prox).finally(() => { lendo.current = false; setVoltaLeitura(n => n + 1); });
  }, [fila, aberta, voltaLeitura]);

  // So' a outra empresa e' engano provavel. Outro documento da mesma empresa (o CRF e a municipal escolhidos juntos) e'
  // o uso normal da janela: a ficha ja' diz qual documento foi lido, sem aviso (#1103).
  const avisoDaLeitura = ({ pedido: { empresa } }: Ficha, entidadeId: number, entidade: string): string | undefined => {
    return empresa && entidadeId !== empresa.entidade_id ? `Este PDF é de ${entidade}, não de ${empresa.entidade}.` : undefined;
  };

  async function ler(f: Ficha) {
    const fd = new FormData();
    fd.append("arquivo", f.arquivo);
    try {
      const r = await apiForm<RespostaLer>("/api/documentos/anexar/ler", fd);
      if (r.ok && "documento" in r.leitura && r.leitura.documento === "regularidade") {
        const l = r.leitura;
        atualizar(f.id, { estado: "confira", regularidade: l, candidatas: l.candidatas, aviso: avisoDaLeitura(f, l.entidade_id, l.entidade) });
        falar(`${f.arquivo.name}: Confira.`);
      } else if (r.ok) {
        const l = r.leitura as Lida;
        atualizar(f.id, { estado: "confira", leitura: l, salvoComo: r.salvo_como, aviso: avisoDaLeitura(f, l.entidade_id, l.entidade) });
        falar(`${f.arquivo.name}: Confira.`);
      } else if (r.digitavel) {
        const { tipo, empresa } = f.pedido;
        const base: Campos = {
          entidade_id: empresa ? String(empresa.entidade_id) : "", documento: tipo ?? "", emissao: "", validade: "",
          natureza: "negativa", competencia: competenciaDoNome(f.arquivo.name), numero: "",
        };
        const lidos = r.lidos;
        const folha = lidos && "documento" in lidos ? lidos as LidosRegularidade : undefined;
        const candidatas = folha?.candidatas?.length ? folha.candidatas : undefined;
        if (folha && candidatas && !candidatas.includes(Number(base.entidade_id))) base.entidade_id = candidatas.length === 1 ? String(candidatas[0]) : "";
        const cert = lidos && !folha ? lidos as LidosCertidao : undefined;
        const campos: Campos = folha ? { ...base, documento: "regularidade", competencia: folha.competencia ?? base.competencia }
          : cert ? { ...base, entidade_id: String(cert.entidade_id), documento: cert.tipo, emissao: cert.emissao, validade: cert.validade, natureza: cert.natureza }
          : base;
        atualizar(f.id, { estado: "digite", campos, motivo: r.mensagem, codigo: r.motivo, deLidos: !!lidos && !folha, candidatas, salvoComo: r.salvo_como });
        falar(`${f.arquivo.name}: Digite os dados.`);
      } else {
        atualizar(f.id, { estado: "recusado", motivo: r.mensagem, rede: false });
        falar(`${f.arquivo.name}: Recusado. ${r.mensagem}`);
      }
    } catch (e) {
      atualizar(f.id, { estado: "recusado", motivo: mensagemDeErro(e), rede: rede(e) });
      falar(`${f.arquivo.name}: Recusado. ${mensagemDeErro(e)}`);
    }
  }

  // ------------------------------------------------------------------ salvar
  const validar = (c: Campos): string | null => {
    if (!c.entidade_id) return "Escolha a empresa.";
    if (!c.documento) return "Escolha o documento.";
    if (c.documento === "regularidade") return c.competencia ? null : "Informe a competência (mm/aaaa).";
    if (!c.emissao) return "Informe a emissão.";
    if (!c.validade && c.documento !== "falencia") return "Informe a validade.";
    return null;
  };

  async function salvar(f: Ficha, focarProxima = true): Promise<boolean> {
    const fd = new FormData();
    fd.append("arquivo", f.arquivo);
    let rota = "/api/documentos/anexar";
    const c = f.estado === "digite" ? f.campos : undefined;
    for (const campo of f.respostas ?? []) fd.append(campo, "1");
    if (c) {
      const erro = validar(c);
      if (erro) { atualizar(f.id, { erro }); return false; }
      if (c.documento === "regularidade") {
        rota = "/api/documentos/regularidades";
        fd.append("entidade_id", c.entidade_id);
        fd.append("competencia", c.competencia);
        // a empresa escolhida no lugar da leitura (Corrigir, ou a folha sem empresa reconhecida): o servidor confere com o
        // cabecalho e audita a correcao, como na certidao
        if (f.lido || f.codigo === "regularidade-sem-empresa") fd.append("corrigido", "1");
      } else {
        const envio: Record<string, string> = { entidade_id: c.entidade_id, tipo: c.documento, emissao: c.emissao, validade: c.validade,
          natureza: c.natureza, numero: c.numero };
        for (const [k, v] of Object.entries(envio)) if (v) fd.append(k, v);
        // Corrigir, ou a digitacao que abriu com o que a leitura achou: o lido e o digitado vao para a auditoria
        if (f.lido || f.deLidos) fd.append("corrigido", "1");
      }
    }
    atualizar(f.id, { estado: "gravando", erro: undefined });
    try {
      const r = await apiForm<RespostaSalvar>(rota, fd);
      let mensagem: string;
      const salvo: Salvo = rota.endsWith("/regularidades")
        ? { documento: "regularidade", entidade_id: Number(c!.entidade_id), competencia: c!.competencia }
        : r.documento === "regularidade"
          ? { documento: "regularidade", entidade_id: r.entidade_id ?? 0, competencia: r.competencia }
          : { documento: "certidao", entidade_id: r.entidade_id ?? 0, tipo: r.tipo };
      if (rota.endsWith("/regularidades")) {
        const nome = empresas.find(e => String(e.entidade_id) === c!.entidade_id)?.entidade ?? "";
        mensagem = `Salva: ${nome} · regularidade mensal de ${fmtCompetencia(c!.competencia)}`;
      } else if (r.documento === "regularidade") {
        mensagem = `Salva: ${r.entidade} · regularidade mensal de ${fmtCompetencia(r.competencia)}`;
      } else {
        mensagem = `Salva: ${r.entidade} · ${ROTULO_TIPO[r.tipo ?? ""] ?? r.tipo} · válida até ${fmtDataPura(r.validade ?? "")}`
          + (r.leitura === "manual" ? " · informada manualmente" : "")
          + (r.tirada_de?.length ? `. Este PDF saiu de ${r.tirada_de.join(" e de ")}` : "")
          + (r.arquivo_de_volta ? ". O arquivo voltou para a certidão que já estava salva, e os dados dela não mudaram" : "");
      }
      if (r.saiu_de) mensagem += `. ${fraseSaiuDe(r.saiu_de)}`;
      const valeOutra = r.vale_outra ? `${r.vale_outra}.` : undefined;
      atualizar(f.id, { estado: "gravada", mensagem, valeOutra });
      falar(valeOutra ? `${mensagem}. ${valeOutra}` : mensagem);
      if (focarProxima && !digitaEmOutra(f.id)) {
        focarDepois(() => {
          const prox = filaRef.current.find(x => x.id !== f.id && (x.estado === "confira" || x.estado === "digite"));
          return prox ? domFicha(prox.id) : null;
        });
      }
      try {
        const mais = await aoGravar(salvo);
        if (mais) { atualizar(f.id, { mensagem: `${mensagem}. ${mais}` }); falar(`${mensagem}. ${mais}`); }
      } catch { /* a pagina relê depois; a certidao ja' esta' salva */ }
      return true;
    } catch (e) {
      const status = e instanceof ApiErro ? e.status : 0;
      if (status === 409) atualizar(f.id, { estado: "jacad", mensagem: mensagemDeErro(e), respostas: f.respostas });
      else if (f.estado === "confira" && !rede(e)) atualizar(f.id, { estado: "recusado", motivo: mensagemDeErro(e), rede: false });
      else atualizar(f.id, { estado: f.estado, erro: mensagemDeErro(e) });
      falar(`${f.arquivo.name}: ${mensagemDeErro(e)}`);
      return false;
    }
  }

  const salvarLidas = async () => {
    if (salvandoLote) return;
    setSalvandoLote(true);
    try {
      const ids = filaRef.current.filter(x => x.estado === "confira").map(x => x.id);
      for (const fid of ids) {
        // relida a cada volta: a ficha que a pessoa corrigiu ou descartou no meio do lote nao vai com o que foi lido
        const atual = filaRef.current.find(x => x.id === fid);
        if (atual?.estado === "confira") await salvar(atual, false);
      }
    } finally {
      setSalvandoLote(false);
    }
    irPendente();
  };

  /** A resposta a' recusa de repetida: a ficha volta ao que era (lida ou digitada) e se salva de novo com a escolha. */
  const responder = (f: Ficha, campo: Resposta) =>
    void salvar({ ...f, estado: f.campos ? "digite" : "confira", respostas: [...(f.respostas ?? []), campo] });

  const corrigir = (f: Ficha) => {
    const l = f.leitura, reg = f.regularidade;
    const tirar = f.mensagem?.includes("Este PDF também vale como") ? MOTIVO_TIRAR_DE_LA : null;
    if (!l && !reg && f.campos) {
      // o mesmo PDF digitado antes (sem texto, ou digitado errado): os campos voltam como estavam e salvar e' correcao --
      // o servidor revoga a certidao anterior deste PDF e audita (reconferencia de 04/12/2026)
      atualizar(f.id, { estado: "digite", deLidos: true, motivo: tirar ?? MOTIVO_CORRIGIR_DIGITADA, erro: undefined, mensagem: undefined, respostas: undefined });
      focarDepois(() => document.getElementById(`${id}-f${f.id}-validade`));
      return;
    }
    const campos: Campos = l
      ? { entidade_id: String(l.entidade_id), documento: l.tipo, emissao: l.emissao, validade: l.validade, natureza: l.natureza,
          competencia: "", numero: l.numero ?? "" }
      : { entidade_id: String(reg!.entidade_id), documento: "regularidade", emissao: "", validade: "", natureza: "negativa",
          competencia: reg!.competencia, numero: "" };
    atualizar(f.id, { estado: "digite", campos, lido: { leitura: l, regularidade: reg }, leitura: undefined, regularidade: undefined,
      motivo: l ? tirar ?? MOTIVO_CORRIGIR : MOTIVO_CORRIGIR_FOLHA, erro: undefined, mensagem: undefined, respostas: undefined });
    // a folha: o que se corrige e' a empresa (a competencia vem do cabecalho e o servidor confere)
    focarDepois(() => document.getElementById(`${id}-f${f.id}-${l ? "validade" : "entidade_id"}`));
  };

  const desfazerCorrecao = (f: Ficha) => {
    atualizar(f.id, { estado: "confira", leitura: f.lido?.leitura, regularidade: f.lido?.regularidade, lido: undefined, campos: undefined,
      respostas: undefined, motivo: undefined, erro: undefined });
    focarDepois(() => domFicha(f.id));
  };

  const descartar = (f: Ficha) => {
    const lista = filaRef.current;
    const i = lista.findIndex(x => x.id === f.id);
    const vizinha = lista[i + 1] ?? lista[i - 1];
    soltarUrl(f.url);
    setFila(l => l.filter(x => x.id !== f.id));
    falar(`${f.arquivo.name} descartado.`);
    focarDepois(() => (vizinha ? domFicha(vizinha.id) : document.getElementById(`${id}-soltar`)));
  };

  const tentarDeNovo = (f: Ficha) => atualizar(f.id, { estado: "fila", rede: false, motivo: undefined });

  function irPendente() {
    const lista = filaRef.current;
    const x = lista.find(f => f.estado === "digite") ?? lista.find(f => f.estado === "confira");
    if (x && !digitaEmOutra()) focarDepois(() => domFicha(x.id));
    const n = lista.filter(f => f.estado === "digite").length;
    if (n) falar(`${n === 1 ? "Falta 1 arquivo" : `Faltam ${n} arquivos`} com dados a digitar.`);
  }

  const fechar = () => {
    const fica = filaRef.current.filter(x => PENDENTES.includes(x.estado)).map(x => ({ ...x, ficou: true }));
    filaRef.current.filter(x => !PENDENTES.includes(x.estado)).forEach(x => soltarUrl(x.url));
    setFila(fica);
    setAberta(false);
    // o pedido (empresa e documento) era desta abertura: a proxima, pelo Anexar da pagina, nao herda o aviso nem o subtitulo
    setOrigem({});
    const n = fica.filter(x => x.estado === "confira" || x.estado === "digite").length;
    if (n && anunciar) anunciar(`${n === 1 ? "Ficou 1 arquivo não salvo" : `Ficaram ${n} arquivos não salvos`}. O botão Anexar PDF reabre a fila.`);
  };

  const escolherMais = () => { pedidoDaEscolha.current = null; entrada.current?.click(); };

  const soltar = (ev: DragEvent<HTMLElement>) => {
    ev.preventDefault();
    setArrastando(false);
    receber(Array.from(ev.dataTransfer?.files ?? []));
  };

  // ------------------------------------------------------------------ desenho
  const iLendo = fila.findIndex(x => x.estado === "lendo");
  const lidas = fila.filter(x => x.estado === "confira").length;
  const pendentesDeDados = fila.filter(x => x.estado === "digite").length;
  const pendentes = fila.filter(x => PENDENTES.includes(x.estado)).length;
  const subtitulo = tipoAtual && empresaAtual ? `${nomeDocumento(tipoAtual)} · ${empresaAtual.entidade}` : undefined;

  const mudarCampo = (f: Ficha, campo: keyof Campos, valor: string) =>
    atualizar(f.id, { campos: { ...f.campos!, [campo]: valor }, respostas: undefined, erro: undefined });

  /** Um botao para cada "use <rotulo>" que a frase do servidor diz. */
  const botoesResposta = (f: Ficha, frase?: string) => RESPOSTAS.filter(r => frase?.includes(`use ${r.rotulo}`)).map(r => (
    <button key={r.campo} type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => responder(f, r.campo)}>{r.rotulo}</button>
  ));

  const botoesFicha = (f: Ficha, comSalvar = true) => (
    <div className="k-botao-lista">
      {comSalvar && <button type="button" className="k-botao k-botao--cheio k-botao--pequeno" onClick={() => void salvar(f)}>Salvar</button>}
      {(f.estado === "confira" || (f.estado === "jacad" && (f.leitura || f.regularidade || f.campos) && /use Corrigir/.test(f.mensagem ?? ""))) && (
        <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-label={`Corrigir os dados lidos de ${f.arquivo.name}`}
          onClick={() => corrigir(f)}>
          <IconeKit nome="lapis" className="k-icone--16" />Corrigir
        </button>
      )}
      {f.estado === "jacad" && botoesResposta(f, f.mensagem)}
      {f.estado === "digite" && botoesResposta(f, saiComACorrecao(f) ?? undefined)}
      {f.lido && f.estado === "digite" && (
        <button type="button" className="k-botao k-botao--texto k-botao--pequeno" onClick={() => desfazerCorrecao(f)}>Desfazer correção</button>
      )}
      <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => descartar(f)}>Descartar</button>
    </div>
  );

  /** Antes de salvar a correcao: a certidao que este PDF ja' guarda e que vai sair (a mesma conta de `documentos.conferir_repetida`). */
  function saiComACorrecao(f: Ficha): string | null {
    const c = f.campos, salvo = f.salvoComo ?? [];
    if (!c || !(f.lido || f.deLidos) || !salvo.length || salvo.some(x => String(x.entidade_id) === c.entidade_id && x.tipo === c.documento)) return null;
    return `Este PDF já está salvo como ${salvo.map(x => x.nome).join(" e ")}, que deixa de valer ao salvar. Se ele traz as duas certidões, use Salvar nas duas.`;
  }

  const erroDaFicha = (f: Ficha) => f.erro && (
    <div className="k-campo" data-estado="erro">
      <p className="k-campo__mensagem" role="alert"><IconeKit nome="erro" className="k-icone--14" />{f.erro}</p>
    </div>
  );

  const avisoAlerta = (texto: ReactNode) => (
    <div className="k-aviso k-aviso--alerta k-aviso--linha">
      <IconeKit nome="alerta" className="k-aviso__icone" />
      <p className="k-aviso__texto">{texto}</p>
    </div>
  );

  const idDe = (f: Ficha, nome: keyof Campos) => `${id}-f${f.id}-${nome}`;

  const corpoDaFicha = (f: Ficha): ReactNode => {
    if (f.estado === "lendo" || f.estado === "gravando") {
      return <span className="k-texto anexo-trabalhando"><Girador className="k-icone--16 k-girador--marca" />{f.estado === "lendo" ? "Lendo…" : "Salvando…"}</span>;
    }
    if (f.estado === "confira" && f.regularidade) {
      return (
        <>
          <p className="k-texto"><b>{f.regularidade.entidade}</b> · regularidade mensal de {fmtCompetencia(f.regularidade.competencia)}</p>
          {f.aviso && avisoAlerta(`${f.aviso} É possível salvar o que foi lido.`)}
          {erroDaFicha(f)}
          {botoesFicha(f)}
        </>
      );
    }
    if (f.estado === "confira" && f.leitura) {
      const l = f.leitura;
      const cnpj = empresas.find(e => e.entidade_id === l.entidade_id)?.cnpj;
      return (
        <>
          {l.ocr && avisoAlerta(<><Selo tom="neutro" pequeno className="anexo-selo-antes">lido por OCR</Selo>{" "}O PDF não tinha texto: confira empresa e datas com o PDF.</>)}
          {f.aviso && avisoAlerta(`${f.aviso} É possível salvar o que foi lido.`)}
          {l.outras?.length ? avisoAlerta(`Este PDF traz também a certidão ${l.outras.join(" e a ")}. Confira se as datas são desta. Para registrar a outra, anexe um PDF só com ela.`) : null}
          <dl className="k-pares k-pares--2 anexo-pares">
            <div className="k-pares__par"><dt className="k-pares__rotulo">Empresa</dt>
              <dd className="k-pares__valor">{l.entidade}{cnpj && <> <span className="k-texto-fraco k-num anexo-sem-quebra">{cnpjBR(cnpj)}</span></>}</dd></div>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Documento</dt><dd className="k-pares__valor">{ROTULO_TIPO[l.tipo] ?? l.tipo_nome}</dd></div>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Natureza</dt><dd className="k-pares__valor">{NATUREZA[l.natureza] ?? l.natureza}</dd></div>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Nº</dt>
              <dd className="k-pares__valor k-num">{l.numero || <span className="k-vazio-valor">—</span>}</dd></div>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Emissão</dt><dd className="k-pares__valor k-num">{fmtDataPura(l.emissao)}</dd></div>
            <div className="k-pares__par"><dt className="k-pares__rotulo">Validade</dt>
              <dd className="k-pares__valor k-num">{fmtDataPura(l.validade)}{l.validade_calculada && <> <span className="k-texto-fraco">(30 dias úteis)</span></>}</dd></div>
          </dl>
          {erroDaFicha(f)}
          {botoesFicha(f)}
        </>
      );
    }
    if (f.estado === "digite" && f.campos) {
      const c = f.campos;
      const ehReg = c.documento === "regularidade";
      const sai = saiComACorrecao(f);
      // o tipo de uma certidao lida do texto do PDF nao muda na correcao: o servidor confere o tipo com o texto
      const tipoTravado = !!f.lido?.leitura && !f.lido.leitura.ocr;
      // "Regularidade mensal" so' quando a leitura disse folha do DP ou o PDF nao tem texto (o servidor recusa certidao como folha)
      const ofereceFolha = ehReg || !!f.lido?.regularidade || f.codigo === "sem-texto" || f.codigo === "regularidade-sem-empresa";
      // a folha que cita empresas do cadastro: a escolha fica entre elas
      const opcoesEmpresa = ehReg && f.candidatas?.length ? empresas.filter(e => f.candidatas!.includes(e.entidade_id)) : empresas;
      return (
        <>
          {f.motivo && <p className="k-texto">{f.motivo}</p>}
          <div className="k-form__grade k-form__grade--2">
            <Campo rotulo="Empresa" variante="lista" id={idDe(f, "entidade_id")}
              ajuda={ehReg && f.candidatas && f.candidatas.length > 1 ? "Só as empresas que a folha cita." : undefined}>
              <select value={c.entidade_id} onChange={ev => mudarCampo(f, "entidade_id", ev.target.value)}>
                {!c.entidade_id && <option value="">Escolha a empresa</option>}
                {opcoesEmpresa.map(e => <option key={e.entidade_id} value={e.entidade_id}>{e.entidade}</option>)}
              </select>
            </Campo>
            <Campo rotulo="Documento" variante="lista" id={idDe(f, "documento")} ajuda={tipoTravado ? "O tipo vem do texto do PDF." : undefined}>
              <select value={c.documento} disabled={tipoTravado} onChange={ev => mudarCampo(f, "documento", ev.target.value)}>
                {!c.documento && <option value="">Escolha o documento</option>}
                {TIPOS.map(t => <option key={t.chave} value={t.chave}>{t.rotulo}</option>)}
                {ofereceFolha && <option value="regularidade">Regularidade mensal</option>}
              </select>
            </Campo>
            {ehReg ? (
              <Campo rotulo="Competência" variante="competencia" id={idDe(f, "competencia")}>
                <input type="month" max={tetoDoMes(!!f.lido || f.codigo === "regularidade-sem-empresa")} value={c.competencia} onChange={ev => mudarCampo(f, "competencia", ev.target.value)} />
              </Campo>
            ) : (
              <>
                <Campo rotulo="Emissão" variante="data" id={idDe(f, "emissao")}>
                  <input type="date" value={c.emissao} onChange={ev => mudarCampo(f, "emissao", ev.target.value)} />
                </Campo>
                <Campo rotulo="Validade" variante="data" id={idDe(f, "validade")} ajuda={c.documento === "falencia" ? "vazia: 30 dias úteis" : undefined}>
                  <input type="date" value={c.validade} onChange={ev => mudarCampo(f, "validade", ev.target.value)} />
                </Campo>
                <Campo rotulo="Natureza" variante="lista" id={idDe(f, "natureza")}>
                  <select value={c.natureza} onChange={ev => mudarCampo(f, "natureza", ev.target.value)}>
                    <option value="negativa">negativa</option>
                    <option value="positiva_efeito_negativa">positiva com efeito de negativa</option>
                  </select>
                </Campo>
              </>
            )}
          </div>
          {sai && avisoAlerta(sai)}
          {erroDaFicha(f)}
          {botoesFicha(f)}
        </>
      );
    }
    if (f.estado === "recusado") {
      return (
        <>
          <div className="k-falha k-falha--compacta">
            <IconeKit nome="erro" className="k-falha__icone" />
            <p className="k-falha__texto">{f.motivo}</p>
          </div>
          <div className="k-botao-lista">
            {f.rede && (
              <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => tentarDeNovo(f)}>
                <IconeKit nome="repetir" className="k-icone--16" />Tentar novamente
              </button>
            )}
            <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => descartar(f)}>Descartar</button>
          </div>
        </>
      );
    }
    if (f.estado === "jacad") {
      return <><p className="k-texto">{f.mensagem}</p>{botoesFicha(f, false)}</>;
    }
    if (f.estado === "gravada") {
      return (
        <>
          <div className="k-aviso k-aviso--bom k-aviso--linha">
            <IconeKit nome="feito" className="k-aviso__icone" />
            <p className="k-aviso__texto">{f.mensagem}</p>
          </div>
          {f.valeOutra && avisoAlerta(f.valeOutra)}
          {f.valeOutra?.includes("use ") && <div className="k-botao-lista">{botoesResposta(f, f.valeOutra)}</div>}
        </>
      );
    }
    return null;
  };

  const ficha = (f: Ficha) => {
    const validaAte = f.estado === "jacad" ? validadeDaRepetida(f.mensagem) : undefined;
    const [tom, rotulo] = f.lido && f.estado === "digite" ? ["alerta" as const, "Correção manual"]
      : validaAte ? ["neutro" as const, `Já cadastrada · válida até ${validaAte}`] : SELO_FICHA[f.estado];
    const classe = f.estado === "gravada" ? " anexo-ficha--gravada" : f.estado === "confira" || f.estado === "digite" ? " anexo-ficha--acao" : "";
    const corpo = corpoDaFicha(f);
    return (
      <article key={f.id} className={`k-anexo-arquivo anexo-ficha${classe}`} data-estado={f.estado === "recusado" ? "erro" : undefined}
        id={`${id}-ficha-${f.id}`} tabIndex={-1} aria-label={f.arquivo.name}>
        <span className="k-anexo-arquivo__icone anexo-ficha__tipo" aria-hidden="true">{/\.pdf$/i.test(f.arquivo.name) ? "PDF" : "?"}</span>
        <span className="k-anexo-arquivo__texto">
          <span className="k-anexo-arquivo__nome" title={f.arquivo.name}>{f.arquivo.name}</span>
          <span className="k-anexo-arquivo__detalhe">{tamanho(f.arquivo.size)}</span>
        </span>
        <span className="k-anexo-arquivo__acoes">
          <Selo tom={tom} pequeno glifo={false}>{rotulo}</Selo>
          {f.url && (
            <a className="k-link k-link--icone" href={f.url} target="_blank" rel="noopener noreferrer" aria-label={`Ver ${f.arquivo.name} em outra aba`}>
              <IconeKit nome="arquivo" className="k-icone--16" />Ver PDF
            </a>
          )}
        </span>
        {corpo && <div className="anexo-ficha__corpo">{corpo}</div>}
      </article>
    );
  };

  return (
    <>
      <input ref={entrada} type="file" accept="application/pdf" multiple hidden aria-label="Escolher PDFs para anexar"
        onChange={ev => {
          const input = ev.currentTarget;
          const arquivos = Array.from(input.files ?? []);
          input.value = "";
          const pedido = pedidoDaEscolha.current;
          pedidoDaEscolha.current = null;
          receber(arquivos, pedido ?? undefined);
        }} />
      <Janela aberta={aberta} guarda aoFechar={fechar} largura="larga" formulario focoInicial="janela" className="anexo-janela"
        focoAoFechar={() => voltar.current}
        titulo="Anexar PDF"
        aoLadoDoTitulo={iLendo >= 0 && <Selo tom="info" pequeno glifo={false} className="anexo-selo-titulo">Lendo {iLendo + 1} de {fila.length}</Selo>}
        texto={subtitulo}
        pe={(
          <>
            <button type="button" className="k-botao k-botao--contorno k-botao-lista__lado" onClick={escolherMais}>
              <IconeKit nome="clipe" />Anexar mais PDFs
            </button>
            {pendentesDeDados > 0 && (
              <button type="button" className="k-link k-link--icone anexo-faltam" aria-label="Ir ao arquivo com dados pendentes" onClick={irPendente}>
                {pendentesDeDados} com dados pendentes<IconeKit nome="baixo" className="k-icone--16" />
              </button>
            )}
            <button type="button" className={`k-botao ${pendentes ? "k-botao--contorno" : "k-botao--cheio"}`} onClick={fechar}>Fechar</button>
            {(lidas >= 2 || salvandoLote) && (
              <button type="button" className="k-botao k-botao--cheio" disabled={salvandoLote} aria-busy={salvandoLote || undefined}
                onClick={() => void salvarLidas()}>
                {salvandoLote ? <><Girador className="k-icone--16" />Salvando as lidas…</> : <>Salvar as {lidas} lidas</>}
              </button>
            )}
          </>
        )}>
        <p className="k-so-leitor" role="status">{falado}</p>
        {fila.map(ficha)}
        <button type="button" className="k-soltar k-soltar--linha" id={`${id}-soltar`} data-estado={arrastando ? "arrastando" : undefined}
          onClick={escolherMais}
          onDragEnter={ev => { ev.preventDefault(); setArrastando(true); }}
          onDragOver={ev => { ev.preventDefault(); setArrastando(true); }}
          onDragLeave={ev => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setArrastando(false); }}
          onDrop={soltar}>
          <span className="k-soltar__icone"><IconeKit nome="nuvem" /></span>
          <span className="k-soltar__miolo">
            <span className="k-soltar__pede"><span className="k-soltar__texto">Arraste mais PDFs aqui ou <span className="k-link">escolha</span></span></span>
            <span className="k-soltar__solte k-soltar__texto">Solte para anexar</span>
          </span>
        </button>
        <p className="k-form__nota">Entram aqui as certidões e a folha do DP. Apólice e endosso não entram por esta janela: são registrados no cadastro (Administração).</p>
      </Janela>
    </>
  );
});

export default JanelaAnexo;

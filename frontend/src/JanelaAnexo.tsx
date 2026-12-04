import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ApiErro, apiForm, mensagemDeErro } from "./api";
import {
  cnpjBR, NATUREZA, ROTULO_TIPO, TIPOS, type Lida, type LidaRegularidade, type LidosRegularidade, type RespostaLer,
} from "./documentosDados";
import { Girador, IconeKit } from "./iconesKit";
import { NOME_CURTO, type EmpresaDoc } from "./matriz";
import { Janela, Selo, type TomSelo } from "./pecasKit";
// emissao/validade sao DATAS PURAS do papel que o orgao emitiu: fmtDataPura nao passa por fuso.
import { fmtCompetencia, fmtDataPura } from "./tempo";
import "./janelaAnexo.css";

/* A janela do anexo (03/12/2026, prototipo aprovado de Documentos): o "Anexar PDF" de todo o sistema. A pessoa escolhe
 * ou arrasta os PDFs; cada um vira uma ficha que o servidor le, um por vez (a leitura roda em subprocesso, com vagas
 * limitadas), e a pessoa confere e salva. A ficha diz o estado num selo: Na fila, Lendo…, Confira, Digite os dados,
 * Recusado, Já cadastrada, Salvando…, Salva. Corrigir (decisao 7 do dono) poe o que foi lido em campos: o digitado vai
 * com corrigido=1 e a certidao fica marcada como informada manualmente, com o lido e o corrigido na auditoria.
 * `empresaPadrao` e `tipoPedido` (Obra, Inicio, Envio da nota, pagina da empresa) abrem a janela ja' com a empresa e o
 * documento; a leitura que discorda vem com aviso. Fechar guarda o que falta salvar: o botao Anexar PDF reabre a fila.
 * Apolice e endosso nao entram aqui: sao do cadastro (Administracao). */

type EstadoFicha = "fila" | "lendo" | "confira" | "digite" | "recusado" | "jacad" | "gravando" | "gravada";

type Campos = {
  entidade_id: string; documento: string; emissao: string; validade: string; natureza: string; competencia: string; numero: string;
};

type Ficha = {
  id: number; arquivo: File; url: string | null; estado: EstadoFicha;
  leitura?: Lida; regularidade?: LidaRegularidade;
  campos?: Campos;
  /** Corrigir: o que a leitura propos, para o "Desfazer correção". */
  lido?: { leitura?: Lida; regularidade?: LidaRegularidade };
  motivo?: string; rede?: boolean; erro?: string; mensagem?: string; aviso?: string;
};

/** De onde a janela foi aberta: o documento pedido (chave da certidao ou "regularidade") e a empresa. */
export type OrigemAnexo = { tipo?: string; entidade_id?: number };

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
const MOTIVO_CORRIGIR = "Corrija o que a leitura errou e salve. A certidão fica marcada como informada manualmente.";

type RespostaSalvar = { documento?: string; entidade?: string; tipo?: string; validade?: string; competencia?: string; leitura?: string };

const ehPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const tamanho = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const urlDe = (f: File) => (typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : null);
const soltarUrl = (u: string | null) => { if (u && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(u); };
const rede = (e: unknown) => !(e instanceof ApiErro) || e.status === 0 || e.status >= 500;
const nomeDocumento = (chave: string) => (chave === "regularidade" ? "Regularidade mensal" : ROTULO_TIPO[chave] ?? chave);

const JanelaAnexo = forwardRef<AnexarRef, {
  empresas: EmpresaDoc[]; empresaPadrao?: EmpresaDoc; tipoPedido?: string;
  aoGravar: () => Promise<void> | void;
  /** O anuncio da pagina (fora da janela): o que ficou na fila quando a janela fecha. */
  anunciar?: (t: string) => void;
}>(function JanelaAnexo({ empresas, empresaPadrao, tipoPedido, aoGravar, anunciar }, ref) {
  const id = useId();
  const [fila, setFila] = useState<Ficha[]>([]);
  const [aberta, setAberta] = useState(false);
  const [origem, setOrigem] = useState<OrigemAnexo>({});
  const [falado, setFalado] = useState("");
  const [arrastando, setArrastando] = useState(false);
  const [voltaLeitura, setVoltaLeitura] = useState(0);
  const seq = useRef(0);
  const lendo = useRef(false);
  const entrada = useRef<HTMLInputElement>(null);
  const pedidoDaEscolha = useRef<OrigemAnexo | null>(null);
  const filaRef = useRef(fila);
  filaRef.current = fila;

  const tipoAtual = origem.tipo ?? tipoPedido;
  const empresaAtual = (origem.entidade_id !== undefined ? empresas.find(e => e.entidade_id === origem.entidade_id) : undefined) ?? empresaPadrao;
  const contexto = useRef({ tipo: tipoAtual, empresa: empresaAtual });
  contexto.current = { tipo: tipoAtual, empresa: empresaAtual };

  const atualizar = (fid: number, mudanca: Partial<Ficha>) => setFila(f => f.map(x => (x.id === fid ? { ...x, ...mudanca } : x)));
  const falar = (t: string) => setFalado(t);
  const domFicha = (fid: number) => document.getElementById(`${id}-ficha-${fid}`);
  const focarDepois = (achar: () => HTMLElement | null) => setTimeout(() => {
    const el = achar();
    if (!el) return;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
  }, 0);

  // as URLs do "Ver PDF" saem com a janela (a pagina que a usa pode sair com fila pendente)
  useEffect(() => () => { filaRef.current.forEach(x => soltarUrl(x.url)); }, []);

  const receber = (arquivos: File[], nova?: OrigemAnexo) => {
    if (!arquivos.length) return;
    if (nova) setOrigem(nova);
    const fichas: Ficha[] = arquivos.map(arquivo => ({
      id: ++seq.current, arquivo, url: ehPdf(arquivo) ? urlDe(arquivo) : null, estado: ehPdf(arquivo) ? "fila" : "recusado",
      ...(ehPdf(arquivo) ? {} : { motivo: "Somente PDF." }),
    }));
    setFila(f => {
      // a janela fechada e reaberta com arquivos novos so' guarda o que falta salvar
      const fica = aberta ? f : f.filter(x => { const sai = !PENDENTES.includes(x.estado); if (sai) soltarUrl(x.url); return !sai; });
      return [...fica, ...fichas];
    });
    setAberta(true);
  };

  useImperativeHandle(ref, () => ({
    escolher: (tipo?: string, entidadeId?: number) => {
      if (tipo === undefined && entidadeId === undefined && filaRef.current.some(x => PENDENTES.includes(x.estado))) { setAberta(true); return; }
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
  }, [fila, aberta, voltaLeitura]);   // ler usa o contexto do momento pelo ref

  const avisoDaLeitura = (entidadeId: number, entidade: string, tipoLido: string): string | undefined => {
    const { tipo, empresa } = contexto.current;
    const avisos: string[] = [];
    if (empresa && entidadeId !== empresa.entidade_id) avisos.push(`Este PDF é de ${entidade}, não de ${empresa.entidade}.`);
    if (tipo && tipo !== tipoLido) {
      const lido = tipoLido === "regularidade" ? "a folha do DP" : NOME_CURTO[tipoLido] ?? tipoLido;
      const pedido = tipo === "regularidade" ? "a folha do DP" : NOME_CURTO[tipo] ?? tipo;
      avisos.push(`O PDF é ${lido}, não ${pedido}.`);
    }
    return avisos.length ? avisos.join(" ") : undefined;
  };

  async function ler(f: Ficha) {
    const fd = new FormData();
    fd.append("arquivo", f.arquivo);
    try {
      const r = await apiForm<RespostaLer>("/api/documentos/anexar/ler", fd);
      if (r.ok && "documento" in r.leitura && r.leitura.documento === "regularidade") {
        const l = r.leitura;
        atualizar(f.id, { estado: "confira", regularidade: l, aviso: avisoDaLeitura(l.entidade_id, l.entidade, "regularidade") });
        falar(`${f.arquivo.name}: Confira.`);
      } else if (r.ok) {
        const l = r.leitura as Lida;
        atualizar(f.id, { estado: "confira", leitura: l, aviso: avisoDaLeitura(l.entidade_id, l.entidade, l.tipo) });
        falar(`${f.arquivo.name}: Confira.`);
      } else if (r.digitavel) {
        const { tipo, empresa } = contexto.current;
        const base: Campos = {
          entidade_id: empresa ? String(empresa.entidade_id) : "", documento: tipo ?? "", emissao: "", validade: "",
          natureza: "negativa", competencia: "", numero: "",
        };
        const lidos = r.lidos;
        const campos: Campos = !lidos ? base
          : "documento" in lidos ? { ...base, documento: "regularidade", competencia: (lidos as LidosRegularidade).competencia }
          : { ...base, entidade_id: String(lidos.entidade_id), documento: lidos.tipo, emissao: lidos.emissao, validade: lidos.validade, natureza: lidos.natureza };
        atualizar(f.id, { estado: "digite", campos, motivo: r.mensagem });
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
    if (c) {
      const erro = validar(c);
      if (erro) { atualizar(f.id, { erro }); return false; }
      if (c.documento === "regularidade") {
        rota = "/api/documentos/regularidades";
        fd.append("entidade_id", c.entidade_id);
        fd.append("competencia", c.competencia);
      } else {
        const envio: Record<string, string> = { entidade_id: c.entidade_id, tipo: c.documento, emissao: c.emissao, validade: c.validade,
          natureza: c.natureza, numero: c.numero };
        for (const [k, v] of Object.entries(envio)) if (v) fd.append(k, v);
        if (f.lido) fd.append("corrigido", "1");
      }
    }
    atualizar(f.id, { estado: "gravando", erro: undefined });
    try {
      const r = await apiForm<RespostaSalvar>(rota, fd);
      let mensagem: string;
      if (rota.endsWith("/regularidades")) {
        const nome = empresas.find(e => String(e.entidade_id) === c!.entidade_id)?.entidade ?? "";
        mensagem = `Salva: ${nome} · regularidade mensal de ${fmtCompetencia(c!.competencia)}`;
      } else if (r.documento === "regularidade") {
        mensagem = `Salva: ${r.entidade} · regularidade mensal de ${fmtCompetencia(r.competencia)}`;
      } else {
        mensagem = `Salva: ${r.entidade} · ${ROTULO_TIPO[r.tipo ?? ""] ?? r.tipo} · válida até ${fmtDataPura(r.validade ?? "")}`
          + (r.leitura === "manual" ? " · informada manualmente" : "");
      }
      atualizar(f.id, { estado: "gravada", mensagem });
      falar(mensagem);
      if (focarProxima) {
        focarDepois(() => {
          const prox = filaRef.current.find(x => x.id !== f.id && (x.estado === "confira" || x.estado === "digite"));
          return prox ? domFicha(prox.id) : null;
        });
      }
      try { await aoGravar(); } catch { /* a pagina relê depois; a certidao ja' esta' salva */ }
      return true;
    } catch (e) {
      const status = e instanceof ApiErro ? e.status : 0;
      if (status === 409) atualizar(f.id, { estado: "jacad", mensagem: mensagemDeErro(e) });
      else if (f.estado === "confira" && !rede(e)) atualizar(f.id, { estado: "recusado", motivo: mensagemDeErro(e), rede: false });
      else atualizar(f.id, { estado: f.estado, erro: mensagemDeErro(e) });
      falar(`${f.arquivo.name}: ${mensagemDeErro(e)}`);
      return false;
    }
  }

  const salvarLidas = async () => {
    const lidas = filaRef.current.filter(x => x.estado === "confira");
    for (const x of lidas) await salvar(x, false);
    irPendente();
  };

  const corrigir = (f: Ficha) => {
    const l = f.leitura, reg = f.regularidade;
    const campos: Campos = l
      ? { entidade_id: String(l.entidade_id), documento: l.tipo, emissao: l.emissao, validade: l.validade, natureza: l.natureza,
          competencia: "", numero: l.numero ?? "" }
      : { entidade_id: String(reg!.entidade_id), documento: "regularidade", emissao: "", validade: "", natureza: "negativa",
          competencia: reg!.competencia, numero: "" };
    atualizar(f.id, { estado: "digite", campos, lido: { leitura: l, regularidade: reg }, leitura: undefined, regularidade: undefined,
      motivo: l ? MOTIVO_CORRIGIR : "Corrija o que a leitura errou e salve.", erro: undefined });
    focarDepois(() => document.getElementById(`${id}-f${f.id}-${l ? "validade" : "competencia"}`));
  };

  const desfazerCorrecao = (f: Ficha) => {
    atualizar(f.id, { estado: "confira", leitura: f.lido?.leitura, regularidade: f.lido?.regularidade, lido: undefined, campos: undefined,
      motivo: undefined, erro: undefined });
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
    if (x) focarDepois(() => domFicha(x.id));
    const n = lista.filter(f => f.estado === "digite").length;
    if (n) falar(`${n === 1 ? "Falta 1 arquivo" : `Faltam ${n} arquivos`} com dados a digitar.`);
  }

  const fechar = () => {
    const fica = filaRef.current.filter(x => PENDENTES.includes(x.estado));
    filaRef.current.filter(x => !PENDENTES.includes(x.estado)).forEach(x => soltarUrl(x.url));
    setFila(fica);
    setAberta(false);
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
    atualizar(f.id, { campos: { ...f.campos!, [campo]: valor }, erro: undefined });

  const botoesFicha = (f: Ficha, comSalvar = true) => (
    <div className="k-botao-lista">
      {comSalvar && <button type="button" className="k-botao k-botao--cheio k-botao--pequeno" onClick={() => void salvar(f)}>Salvar</button>}
      {f.estado === "confira" && (
        <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" aria-label={`Corrigir os dados lidos de ${f.arquivo.name}`}
          onClick={() => corrigir(f)}>
          <IconeKit nome="lapis" className="k-icone--16" />Corrigir
        </button>
      )}
      {f.lido && f.estado === "digite" && (
        <button type="button" className="k-botao k-botao--texto k-botao--pequeno" onClick={() => desfazerCorrecao(f)}>Desfazer correção</button>
      )}
      <button type="button" className="k-botao k-botao--contorno k-botao--pequeno" onClick={() => descartar(f)}>Descartar</button>
    </div>
  );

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

  const campo = (f: Ficha, nome: keyof Campos, rotulo: string, controle: (idCampo: string) => ReactNode, lista = false, ajuda?: string) => {
    const idCampo = `${id}-f${f.id}-${nome}`;
    return (
      <div className={`k-campo${lista ? " k-campo--lista" : ""}`}>
        <label className="k-campo__rotulo" htmlFor={idCampo}>{rotulo}</label>
        {lista
          ? <div className="k-campo__controle">{controle(idCampo)}<IconeKit nome="baixo" className="k-campo__icone" /></div>
          : controle(idCampo)}
        {ajuda && <p className="k-campo__ajuda">{ajuda}</p>}
      </div>
    );
  };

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
          {l.ocr && avisoAlerta(<><Selo tom="neutro" pequeno className="anexo-selo-antes">lido por OCR</Selo>O PDF não tinha texto: confira empresa e datas com o PDF.</>)}
          {f.aviso && avisoAlerta(`${f.aviso} É possível salvar o que foi lido.`)}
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
      return (
        <>
          {f.motivo && <p className="k-texto">{f.motivo}</p>}
          <div className="k-form__grade k-form__grade--2">
            {campo(f, "entidade_id", "Empresa", i => (
              <select className="k-campo__entrada" id={i} value={c.entidade_id} onChange={ev => mudarCampo(f, "entidade_id", ev.target.value)}>
                {!c.entidade_id && <option value="">Escolha a empresa</option>}
                {empresas.map(e => <option key={e.entidade_id} value={e.entidade_id}>{e.entidade}</option>)}
              </select>
            ), true)}
            {campo(f, "documento", "Documento", i => (
              <select className="k-campo__entrada" id={i} value={c.documento} onChange={ev => mudarCampo(f, "documento", ev.target.value)}>
                {!c.documento && <option value="">Escolha o documento</option>}
                {TIPOS.map(t => <option key={t.chave} value={t.chave}>{t.rotulo}</option>)}
                <option value="regularidade">Regularidade mensal</option>
              </select>
            ), true)}
            {ehReg ? campo(f, "competencia", "Competência", i => (
              <input className="k-campo__entrada" type="month" id={i} value={c.competencia} onChange={ev => mudarCampo(f, "competencia", ev.target.value)} />
            )) : (
              <>
                {campo(f, "emissao", "Emissão", i => (
                  <input className="k-campo__entrada" type="date" id={i} value={c.emissao} onChange={ev => mudarCampo(f, "emissao", ev.target.value)} />
                ))}
                {campo(f, "validade", "Validade", i => (
                  <input className="k-campo__entrada" type="date" id={i} value={c.validade} onChange={ev => mudarCampo(f, "validade", ev.target.value)} />
                ), false, c.documento === "falencia" ? "vazia: 30 dias úteis" : undefined)}
                {campo(f, "natureza", "Natureza", i => (
                  <select className="k-campo__entrada" id={i} value={c.natureza} onChange={ev => mudarCampo(f, "natureza", ev.target.value)}>
                    <option value="negativa">negativa</option>
                    <option value="positiva_efeito_negativa">positiva com efeito de negativa</option>
                  </select>
                ), true)}
              </>
            )}
          </div>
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
        <div className="k-aviso k-aviso--bom k-aviso--linha">
          <IconeKit nome="feito" className="k-aviso__icone" />
          <p className="k-aviso__texto">{f.mensagem}</p>
        </div>
      );
    }
    return null;
  };

  const ficha = (f: Ficha) => {
    const [tom, rotulo] = f.lido && f.estado === "digite" ? ["alerta" as const, "Correção manual"] : SELO_FICHA[f.estado];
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
      <Janela aberta={aberta} aoFechar={fechar} largura="larga" formulario focoInicial="janela" className="anexo-janela"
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
            {lidas >= 2 && <button type="button" className="k-botao k-botao--cheio" onClick={() => void salvarLidas()}>Salvar as {lidas} lidas</button>}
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

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { ApiErro, apiForm, ARQUIVO_MUDOU, ArquivoEsperaClique, baixarArquivo, comPontoFinal, mensagemDeErro, RecusaDaTela, semResposta, type ProgressoAoBaixar, type ProgressoDoEnvio } from "./api";
import { fmtTamanho } from "./formato";
import { Girador, IconeKit } from "./iconesKit";
import { useAvisarQuemSaiu, useMensagem, useRetirarMensagem, type Mensagem } from "./mensagemFlutuante";
import { useNaVista } from "./naVista";
import { Falha } from "./pecasKit";
import { conteudo, usePedidoConferido, type Entrou, type FimDoPedido } from "./pedidoConferido";
import { segurarRecarga } from "./rascunho";
import { cliqueSimples } from "./rota";

// As pecas de arquivo do kit: baixar e enviar com retorno (pedido do dono, 25/12/2026: "quando eu clicar em baixar,
// aparecer um retorno de que algo está baixando"). O link simples para a rota do arquivo nao dizia nada enquanto baixava
// e, na recusa, trocava o sistema pelo texto tecnico do servidor; o formulario com arquivo so' girava. Aqui o clique
// responde na hora, e o fim e a falha tem lugar certo. "Baixa" fica para o pagamento no RM (GLOSSARY.md): aqui e' sempre
// "baixar". "Envio" sem mais nada e' o e-mail (AndamentoEnvio.tsx): aqui e' o envio de arquivo.

const cx = (...partes: (string | false | null | undefined)[]) => partes.filter(Boolean).join(" ");

// ------------------------------------------------------------------------------------------------------------- baixar

/** O "Baixando…" fica na tela ao menos isto: na rede local o arquivo chega em dezenas de milissegundos e o texto
 *  piscaria. So' o texto espera; o arquivo ja' foi salvo. */
export const MS_MINIMO_BAIXANDO = 300;
/** A porcentagem so' entra no arquivo que passou disto: no rapido, o numero piscaria no botao. */
export const MS_SEM_PORCENTAGEM = 1000;

/** Quem pede o arquivo: `baixarArquivo`, `baixarArquivoForm` ou `baixarArquivoJson` (api.ts), que devolvem o nome que o
 *  servidor deu. */
export type PedirArquivo = (aoProgresso: (p: ProgressoAoBaixar) => void) => Promise<string | void>;

export type OpcoesAoBaixar = {
  /** O nome do arquivo enquanto o servidor nao diz o dele: a falha o usa ("Não foi possível baixar FRC.pdf"). */
  nome: string;
  /** A segunda linha do "Baixado: …" (o recorte do CSV). */
  detalhe?: string;
  /** A recusa que a tela resolve do jeito dela (o quadro que mudou, a FRC desatualizada): `true`, e a falha nao aparece. */
  aoFalhar?: (erro: unknown) => boolean | void;
  /** Para onde o foco volta em "Tentar novamente"; sem ele, quem tinha o foco no clique. */
  origem?: HTMLElement | null;
};

export type ControleDeBaixar = {
  baixando: boolean;
  /** "Baixando…" ou "Baixando… 40%". */
  texto: string;
  falha: { motivo: string; aoTentar: () => void } | null;
  /** Baixa e mostra o retorno; devolve se deu certo. Com um pedido em curso, nao pede outro. */
  baixar: (pedir: PedirArquivo, op: OpcoesAoBaixar) => Promise<boolean>;
  /** De `FalhaAoBaixar`: diz que a tela tem lugar para a falha; devolve a retirada. */
  darLugar: () => () => void;
};

type EstadoAoBaixar = Pick<ControleDeBaixar, "baixando" | "falha"> & { pct: number | null };
const PARADO: EstadoAoBaixar = { baixando: false, pct: null, falha: null };

/** O retorno de baixar para a tela que tem o proprio botao (o arquivo que nasce de um POST) ou que da' lugar a' falha. O
 *  fim vai na mensagem flutuante, "Baixado: <nome>". A falha vai em <FalhaAoBaixar>, se a tela tiver uma montada; sem
 *  ela, ou com a pagina ja' trocada, na mensagem flutuante, que fica ate' ser lida. Sair da pagina nao cancela: a pessoa
 *  pediu o arquivo, e ele chega. `endereco`: num botao so' que troca de arquivo (o mes e o filtro do CSV), cada um tem o seu
 *  andamento e a sua falha; o de antes segue sozinho, e o botao fica livre para o de agora. */
export function useBaixar(endereco = ""): ControleDeBaixar {
  const mostrar = useMensagem();
  const id = useId(), chave = id + endereco;
  const [estados, setEstados] = useState<Record<string, EstadoAoBaixar>>({});
  const estado = estados[endereco] ?? PARADO;
  const emCurso = useRef(new Set<string>());
  const lugares = useRef(0), naTela = useRef(endereco);
  useEffect(() => { naTela.current = endereco; });
  const darLugar = useCallback(() => { lugares.current += 1; return () => { lugares.current -= 1; }; }, []);

  const baixar = useCallback(async function baixar(pedir: PedirArquivo, op: OpcoesAoBaixar): Promise<boolean> {
    if (emCurso.current.has(endereco)) return false;
    emCurso.current.add(endereco);
    const setEstado = (e: EstadoAoBaixar) => setEstados(todos => ({ ...todos, [endereco]: e }));
    const inicio = Date.now();
    const minimo = new Promise<void>(ok => { setTimeout(ok, MS_MINIMO_BAIXANDO); });
    const origem = op.origem ?? (document.activeElement as HTMLElement | null);
    const deNovo = () => { if (origem?.isConnected) origem.focus(); void baixar(pedir, { ...op, origem }); };
    let fim = PARADO, visto: number | null = null;
    setEstado({ baixando: true, pct: null, falha: null });
    try {
      const nome = await pedir(({ recebidos, total }) => {
        if (Date.now() - inicio < MS_SEM_PORCENTAGEM) return;
        const pct = Math.min(100, Math.floor((recebidos / total) * 100));
        if (pct !== visto) { visto = pct; setEstado({ baixando: true, pct, falha: null }); }
      });
      await minimo;
      mostrar({ titulo: `Baixado: ${nome || op.nome}`, texto: op.detalhe, chave });
      return true;
    } catch (e) {
      await minimo;
      if (e instanceof ArquivoEsperaClique) {
        mostrar({ titulo: `${e.nome} chegou`, texto: "O navegador só salva um arquivo por clique.", tom: "info", icone: "baixar", permanente: true, chave,
          acao: { rotulo: "Salvar", aoClicar: () => { e.salvar(); mostrar({ titulo: `Baixado: ${e.nome}`, texto: op.detalhe, chave }); } } });
        return false;
      }
      if (op.aoFalhar?.(e) === true) return false;
      const motivo = comPontoFinal(mensagemDeErro(e));
      if (lugares.current > 0 && naTela.current === endereco) fim = { ...PARADO, falha: { motivo, aoTentar: deNovo } };
      else {
        mostrar({
          titulo: `Não foi possível baixar ${op.nome}`, texto: motivo, tom: "alerta", permanente: true, chave,
          junta: { com: `baixar: ${motivo}`, titulo: quantos => `Não foi possível baixar ${quantos} arquivos` },
          // o link pode estar longe do canto, ou ja' ter saido da tela: a resposta aparece onde a pessoa clicou
          acao: { rotulo: "Tentar novamente", aoClicar: () => { mostrar({ titulo: `Baixando ${op.nome}…`, tom: "info", icone: "baixar", chave }); deNovo(); } },
        });
      }
      return false;
    } finally {
      emCurso.current.delete(endereco);
      setEstado(fim);
    }
  }, [mostrar, chave, endereco]);

  return { baixando: estado.baixando, falha: estado.falha, texto: estado.pct === null ? "Baixando…" : `Baixando… ${estado.pct}%`, baixar, darLugar };
}

/** O lugar da falha na tela (acima do cartao, no corpo da janela): fica sempre montada, sem desenhar nada, e com ela a
 *  falha de `controle` aparece aqui, com o motivo e "Tentar novamente", e nao na mensagem flutuante. */
export function FalhaAoBaixar({ controle }: { controle: ControleDeBaixar }) {
  const { darLugar, falha } = controle;
  useLayoutEffect(darLugar, [darLugar]);      // sai junto com a pagina: a falha que chega depois vai na mensagem
  return falha && <Falha aoTentar={falha.aoTentar}><strong>Não foi possível baixar.</strong> {falha.motivo}</Falha>;
}

type PropsDeBaixar = Omit<OpcoesAoBaixar, "origem"> & {
  /** A rota do arquivo (GET). O que nasce de um POST nao tem endereco: use `useBaixar` com o botao da tela. */
  href: string;
  /** "link" (.k-link, o padrao), "botao" (.k-botao, com o icone de baixar) ou "icone" (so' o icone, na linha de tabela). */
  cara?: "link" | "botao" | "icone";
  /** Do botao. */
  tom?: "contorno" | "cheio" | "texto"; pequeno?: boolean;
  /** Poe o icone de baixar tambem no link. */
  icone?: boolean;
  /** Do `useBaixar` da tela, quando ela da' lugar a' falha com <FalhaAoBaixar>. */
  controle?: ControleDeBaixar;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick" | "children" | "download">
  & ({ cara: "icone"; "aria-label": string; children?: undefined } | { cara?: "link" | "botao"; children: ReactNode });

/** Todo arquivo que a pessoa baixa: o clique vira "Baixando…" na hora, com o girador, e o segundo e' ignorado; no fim,
 *  "Baixado: <nome que o servidor deu>"; na falha, o motivo e "Tentar novamente", sem sair da pagina. Continua sendo um
 *  link de verdade: abrir em outra aba, copiar o endereco e o leitor de tela ("link") funcionam como antes. */
export function Baixar({
  href, nome, detalhe, aoFalhar, cara = "link", tom = cara === "icone" ? "texto" : "contorno", pequeno = cara === "icone", icone = cara !== "link",
  controle: daTela, className, style, children, "aria-label": rotulo, ...resto
}: PropsDeBaixar) {
  const proprio = useBaixar();
  const { baixando, texto, baixar } = daTela ?? proprio;
  // a largura do clique ("auto" no link em texto corrido): "Baixando…" e' mais curto que "Exportar CSV", e os vizinhos andariam
  const [largura, setLargura] = useState<string>();
  // onde ele nao cabe ("Baixar", no celular), empurraria o "Trocar" e o X do lado e, no arquivo rapido, os traria de volta em
  // 0,3 s: enquanto nao demora, so' o girador, no lugar do que estava ali
  const ancora = useRef<HTMLAnchorElement>(null);
  const [soGira, setSoGira] = useState(false);
  useLayoutEffect(() => {
    if (!baixando || !largura || !(ancora.current!.offsetWidth > Math.ceil(parseFloat(largura)))) return;
    setSoGira(true);
    const espera = setTimeout(() => setSoGira(false), MS_MINIMO_BAIXANDO);
    return () => { clearTimeout(espera); setSoGira(false); };
  }, [baixando, largura]);
  const classes = cara === "link" ? cx("k-link", icone && "k-link--icone")
    : cx("k-botao", `k-botao--${tom}`, pequeno && "k-botao--pequeno", cara === "icone" && "k-botao--icone");
  return (
    <>
      <a {...resto} ref={ancora} href={href} className={cx(classes, className)} style={baixando ? { ...style, minWidth: largura } : style}
        aria-busy={baixando || undefined} aria-disabled={baixando || undefined}
        // o nome acompanha o que se ve ("Baixando… 40%") e continua dizendo qual arquivo
        aria-label={baixando && rotulo ? `${texto}: ${rotulo}` : rotulo}
        onClick={ev => {
          if (!cliqueSimples(ev)) return;          // Ctrl, ⌘, Shift, botao do meio: o navegador abre a rota
          ev.preventDefault();
          if (ev.detail > 1) return;               // o segundo clique de um clique duplo, com o arquivo ja' entregue
          if (!baixando) setLargura(getComputedStyle(ev.currentTarget).width);
          void baixar(p => baixarArquivo(href, nome, p), { nome, detalhe, aoFalhar, origem: ev.currentTarget });
        }}>
        {baixando ? <><Girador className={icone ? undefined : "k-icone--16"} />{cara !== "icone" && (soGira ? <span className="k-so-leitor">{texto}</span> : texto)}</>
          : <>{icone && <IconeKit nome="baixar" />}{children}</>}
      </a>
      {/* a regiao viva existe antes do clique (o leitor de tela so' anuncia a mudanca do que ja' estava la'); o fim e a
          falha sao anunciados pela mensagem */}
      <span className="k-so-leitor" aria-live="polite">{baixando ? "Baixando o arquivo." : ""}</span>
    </>
  );
}

// ------------------------------------------------------------------------------------------------------------- enviar

/** `antes`: enquanto nenhum byte foi contado; `depois`: com tudo entregue, o que o servidor ainda faz com os arquivos; `oQue`: o
 *  que o formulario registra ("o envio externo da planilha"), que e' o nome dele na mensagem quando vai sem arquivo. */
export type FrasesDoEnvio = { antes?: string; depois?: string; oQue?: string };

const porcento = (p: ProgressoDoEnvio) => Math.min(100, Math.floor((p.enviados / p.total) * 100));
const entregue = (p: ProgressoDoEnvio | null) => !!p && p.total > 0 && p.enviados >= p.total;

/** O texto do botao enquanto o formulario envia (#1078): a porcentagem dos arquivos que ja' subiram; depois, a espera. */
export function textoDoProgresso(p: ProgressoDoEnvio | null, { antes = "Enviando…", depois = "Conferindo…" }: FrasesDoEnvio = {}): string {
  if (!p || p.total <= 0) return antes;
  return entregue(p) ? depois : `Enviando… ${porcento(p)}%`;
}

/** O andamento espera isto para aparecer, como o "Carregando" da casca: no arquivo pequeno em rede boa, a barra ou a ficha
 *  surgia e sumia em 0,1 s, e o que estava embaixo descia e voltava. O clique ja' responde no botao. */
export const MS_ATE_MOSTRAR = 300;
/** Uma vez na tela, fica ao menos isto: aparecer e sumir na mesma hora tambem pisca. */
export const MS_A_VISTA = 300;

/** O que mostrar de `agora` (o mesmo objeto enquanto nada muda): nada no que acaba antes de MS_ATE_MOSTRAR e, depois dele, o
 *  ultimo que houve ate' completar MS_A_VISTA. */
export function useSemPiscar<T extends object>(agora: T | null): T | null {
  const [desde, setDesde] = useState<number | null>(null);        // quando apareceu
  const [ultimo, setUltimo] = useState(agora);
  if (agora !== null && agora !== ultimo) setUltimo(agora);
  const tem = agora !== null;
  useEffect(() => {
    if (tem === (desde !== null)) return;
    const espera = setTimeout(() => setDesde(tem ? Date.now() : null), desde === null ? MS_ATE_MOSTRAR : Math.max(0, desde + MS_A_VISTA - Date.now()));
    return () => clearTimeout(espera);
  }, [tem, desde]);
  return desde === null ? null : agora ?? ultimo;
}

/** O que a barra e a ficha mostram de um envio que demora. */
export type AndamentoDoArquivo = { arquivos: File[]; progresso: ProgressoDoEnvio | null; texto: string };

/** #1078: o envio pesado (dois PDFs de ~18 MB levavam ~50 s) mostra quanto ja' subiu, no corpo do formulario, junto do botao. Fica
 *  sempre montada: sem envio, ou no que nao demora, nao desenha nada. */
export function BarraDoEnvio({ envio: { aVista }, depois }: {
  envio: { aVista: { arquivos: { length: number }; progresso: ProgressoDoEnvio | null } | null }; depois?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // no fim do corpo de uma janela, que rola, a barra nasceria abaixo do que se ve
  useNaVista(aVista !== null, () => ref.current);
  const progresso = aVista?.progresso ?? null, n = aVista?.arquivos.length ?? 0;
  const pct = progresso && progresso.total > 0 ? porcento(progresso) : 0;
  const qtos = `${n} ${n === 1 ? "arquivo" : "arquivos"}`;
  const espera = depois ?? `${n === 1 ? "Arquivo enviado" : "Arquivos enviados"}. Conferindo…`;
  return (
    <>
      {aVista && (
        <div ref={ref} className="k-progresso" role="progressbar" aria-label="Envio dos arquivos" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span className="k-progresso__cabeca"><span>
            {!progresso ? `Enviando ${qtos}…` : pct >= 100 ? espera : `Enviando ${qtos}, ${fmtTamanho(progresso.total)}: ${pct}%`}
          </span></span>
          <span className="k-progresso__trilho"><span className="k-progresso__barra" style={{ "--k-progresso": `${pct}%` } as CSSProperties} /></span>
        </div>
      )}
      {/* o leitor de tela ouve o comeco e a espera, nao cada porcentagem */}
      <span className="k-so-leitor" aria-live="polite">{!aVista ? "" : pct >= 100 ? espera : `Enviando ${qtos}.`}</span>
    </>
  );
}

/** A conexao que cai com tudo entregue: o servidor pode ter gravado sem conseguir responder, e repetir gravaria de novo. */
export const SEM_RESPOSTA_DO_ENVIO = "O arquivo foi enviado, mas a resposta do servidor não chegou. Confira se ele entrou antes de enviar novamente.";
/** O mesmo no formulario que foi sem arquivo: nao ha' arquivo para procurar. */
export const SEM_RESPOSTA_DO_REGISTRO = "A resposta do servidor não chegou. Confira se o registro entrou antes de repetir.";

/** O fim do envio, com a resposta na hora ou quando o servidor voltar (`usePedidoConferido`). `reenvia`: o servidor reconhece o arquivo
 *  que ja' tem, e perguntar por ele e' manda'-lo de novo, no lugar de `entrou`, quando ele chegou a subir inteiro; a resposta passa por ela, e quem desiste no X para isso. */
export type FimDoEnvio<T> = Pick<FimDoPedido<T>, "feito" | "dizer" | "formulario"> & { reenvia?: (r: T) => T };

export type EnvioDeArquivo = {
  enviando: boolean;
  progresso: ProgressoDoEnvio | null;
  /** Do botao (`gerundio`): "Enviando…", "Enviando… 40%" e, com tudo entregue, "Conferindo…". */
  texto: string;
  /** Por que o ultimo envio nao entrou, em palavras da pessoa; "" sem recusa. */
  erro: string;
  /** Os arquivos do envio em curso e, na recusa, os mesmos: tentar de novo nao pede para escolher outra vez. */
  arquivos: File[];
  /** O andamento que a barra e a ficha mostram; nulo sem arquivo, na recusa e enquanto ele nao demora. */
  aVista: AndamentoDoArquivo | null;
  /** Igual a `apiForm`, com o retorno: devolve a resposta e rejeita na recusa, com `erro` ja' preenchido. Com um envio em
   *  curso, o segundo pedido e' ignorado: nao sai, e o que vem depois dele em quem chamou nao roda. `entrou` pergunta ao servidor
   *  pela resposta que se perde; sem ele, a ficha so' pede para conferir. */
  enviar: <T = unknown>(caminho: string, dados: FormData, entrou?: Entrou<T>, fim?: FimDoEnvio<T>) => Promise<T>;
  /** Tira a recusa da tela (quem desistiu do arquivo; na fila, deste). */
  esquecer: (arquivo?: File) => void;
  /** Devolve o foco a quem escolheu o arquivo: o botao da ficha que se aperta sai da tela com ela. */
  voltarOFoco: () => void;
};

type EstadoDoEnvio = Pick<EnvioDeArquivo, "enviando" | "progresso" | "erro" | "arquivos">;
const SEM_ENVIO: EstadoDoEnvio = { enviando: false, progresso: null, erro: "", arquivos: [] };

/** Quem escolheu o arquivo, para o foco voltar a ele: o botao da ficha que se aperta sai da tela com ela. */
function useQuemEscolheu() {
  const quem = useRef<Element | null>(null);
  const lembrar = useCallback(() => { if (document.activeElement !== document.body) quem.current = document.activeElement; }, []);
  const voltarOFoco = useCallback(() => { if (quem.current instanceof HTMLElement) quem.current.focus(); }, []);
  return { lembrar, voltarOFoco };
}

/** O envio de qualquer formulario com arquivo: o andamento, a trava do botao e a recusa com o motivo. O arquivo escolhido
 *  e' da tela e fica como esta' na recusa: so' se limpa quando o envio da' certo. Quem ja' saiu da pagina fica sabendo da
 *  recusa pela mensagem flutuante (sem `avisa`, quem conta e' a fila, ou nada se grava). */
export function useEnvioDeArquivo(frases?: FrasesDoEnvio, avisa = true): EnvioDeArquivo {
  const [estado, setEstado] = useState<EstadoDoEnvio>(SEM_ENVIO);
  const emCurso = useRef(false), daTela = useRef<unknown>(null);          // o envio de quem e' o `estado`
  const reenvios = useRef(new Map<File, AbortController>());
  const conferir = usePedidoConferido();
  const { lembrar, voltarOFoco } = useQuemEscolheu();
  const oQue = frases?.oQue ?? "o formulário";
  const subindo = useSemPiscar(estado.enviando && estado.arquivos.length > 0 ? estado : null);
  const aVista = subindo && !estado.erro ? { arquivos: subindo.arquivos, progresso: subindo.progresso, texto: textoDoProgresso(subindo.progresso, frases) } : null;

  const enviar = useCallback(<T,>(caminho: string, dados: FormData, entrou?: Entrou<T>, { reenvia, ...fim }: FimDoEnvio<T> = {}): Promise<T> => {
    if (emCurso.current) return new Promise<T>(() => {});
    const arquivos = [...dados.values()].filter((v): v is File => v instanceof File);
    const nome = arquivos[0]?.name;
    const reenvio = reenvia ? reenvios.current.get(arquivos[0]) ?? new AbortController() : null;
    if (reenvio) reenvios.current.set(arquivos[0], reenvio);
    let subiu = false;
    // a resposta que chega tarde nao mexe no andamento de outro arquivo, que subiu depois
    const mudar = (e: EstadoDoEnvio | ((antes: EstadoDoEnvio) => EstadoDoEnvio)) => { if (daTela.current === dados) setEstado(e); };
    const acabar = (erro = "") => { if (daTela.current === dados) emCurso.current = false; mudar({ ...SEM_ENVIO, erro, arquivos: erro ? arquivos : [] }); };
    emCurso.current = true; daTela.current = dados;
    lembrar();
    mudar({ ...SEM_ENVIO, enviando: true, arquivos });
    const mandar = () => {
      const soltar = segurarRecarga();
      return apiForm<T>(caminho, dados, progresso => {
        subiu = entregue(progresso);
        mudar(e => ({ ...e, progresso }));
      }).catch((e: unknown) => { throw subiu && semResposta(e) ? new ApiErro(0, nome ? SEM_RESPOSTA_DO_ENVIO : SEM_RESPOSTA_DO_REGISTRO, { entregue: true }) : e; }).finally(soltar);
    };
    // perguntar e' mandar de novo, e o que nem subiu inteiro nao deixou duvida: quem o manda outra vez e' a pessoa
    const primeiro = () => (reenvia ? mandar().catch((e: unknown) => { throw !subiu && semResposta(e) ? new RecusaDaTela(mensagemDeErro(e)) : e; }) : mandar());
    const envio = conferir(primeiro, reenvia ? async () => reenvia(await mandar()) : entrou, {
      ...fim, leva: dados, desistiu: reenvio?.signal,
      // fora de um formulario, outro arquivo na mesma rota e' outro envio, e nao a correcao do primeiro
      ato: fim.formulario ? caminho : `${caminho} ${conteudo(dados)}`,
      feito: (r, naTela) => { acabar(); return fim.feito?.(r, naTela); },
      // quem ja' desistiu dele no X nao ve a recusa voltar
      dizer: erro => { mudar(e => (e.erro ? { ...SEM_ENVIO, erro, arquivos: erro ? arquivos : [] } : e)); fim.dizer?.(erro); },
      recado: avisa ? () => ({ naoDeu: nome ? `Não foi possível enviar ${nome}` : `Não foi possível registrar ${oQue}`, se: subiu ? `se ${nome ?? oQue} entrou` : undefined }) : undefined,
    });
    envio.catch((e: unknown) => acabar(mensagemDeErro(e)));       // a recusa ja' esta' em `erro`: quem so' a mostra nao segura a promessa
    return envio;
  }, [avisa, conferir, lembrar, oQue]);

  const esquecer = useCallback((arquivo?: File) => {
    for (const [f, reenvio] of reenvios.current) if (!arquivo || f === arquivo) { reenvio.abort(); reenvios.current.delete(f); }
    setEstado(e => (e.enviando ? e : SEM_ENVIO));
  }, []);

  return { ...estado, texto: textoDoProgresso(estado.progresso, frases), aVista, enviar, esquecer, voltarOFoco };
}

/** O que o leitor de tela ouve do arquivo que sobe: o comeco e a espera, com a frase da tela ("Lendo…"), e nao cada
 *  porcentagem. A recusa e' o alerta da ficha. */
function VozDoEnvio({ aVista }: Pick<EnvioDeArquivo, "aVista">) {
  const nome = aVista?.arquivos[0]?.name;
  return <span className="k-so-leitor" aria-live="polite">{!nome ? "" : entregue(aVista!.progresso) ? `${nome} enviado. ${aVista!.texto}` : `Enviando ${nome}.`}</span>;
}

/** O "Anexar" que envia assim que se escolhe: o botao do kit por cima do campo de arquivo. Enviando, o girador, o andamento e
 *  a mesma largura; o campo continua com o foco, e outro arquivo nao entra no meio. `desligado`: outro ato da tela esta' em
 *  curso. Embaixo dele vai a `FichaDoEnvio`, `calada`: quem fala ao leitor de tela e' ele, que ja' estava la' antes de o
 *  arquivo subir. */
export function AnexarNaHora({ envio, rotulo, aoEscolher, aceitar = "application/pdf", desligado, children }: {
  envio: EnvioDeArquivo; rotulo: string; aoEscolher: (arquivo: File) => void; aceitar?: string; desligado?: boolean; children: ReactNode;
}) {
  const parado = envio.enviando || !!desligado;
  const botao = useRef<HTMLSpanElement>(null);
  const [largura, setLargura] = useState<string>();
  return (
    <>
      <label className="k-anexo k-anexo--botao">
        <span ref={botao} className="k-botao k-botao--contorno k-botao--pequeno" style={envio.enviando ? { minWidth: largura } : undefined}
          aria-busy={envio.enviando || undefined} aria-disabled={parado || undefined}>
          {envio.enviando ? <><Girador />{envio.texto}</> : children}
        </span>
        <input type="file" accept={aceitar} className="k-so-leitor" aria-label={rotulo} aria-disabled={parado || undefined}
          onClick={ev => { if (parado) ev.preventDefault(); }}
          onChange={ev => {
            const f = ev.currentTarget.files?.[0];
            ev.currentTarget.value = "";                 // escolher o mesmo arquivo outra vez tem de valer
            if (!f || parado) return;
            setLargura(getComputedStyle(botao.current!).width);
            aoEscolher(f);
          }} />
      </label>
      <VozDoEnvio aVista={envio.aVista} />
    </>
  );
}

/** A ficha do arquivo que sobe assim que se escolhe: o nome, "Enviando… 40%" com a barra e "Conferindo…"; na recusa, o motivo,
 *  "Tentar novamente" com o mesmo arquivo (menos o que mudou no disco: so' escolhendo de novo) e o X que desiste dele, e o foco volta a quem o escolheu. Fica sempre montada: sem
 *  envio, nao desenha nada. `calada`: ao lado do `AnexarNaHora`, que ja' fala ao leitor de tela. `desligado`: outro ato da tela esta'
 *  em curso, e tentar de novo espera por ele. */
export function FichaDoEnvio({ envio, aoTentar, calada, desligado }: { envio: EnvioDeArquivo; aoTentar: (arquivo: File) => void; calada?: boolean; desligado?: boolean }) {
  const { aVista, erro, esquecer, voltarOFoco, arquivos: [recusado] } = envio;
  const subindo = aVista?.arquivos[0], progresso = aVista?.progresso ?? null;
  return (
    <>
      {aVista && subindo && (
        <div className="k-anexo-arquivo" data-estado="enviando">
          <span className="k-anexo-arquivo__icone"><Girador /></span>
          <span className="k-anexo-arquivo__texto">
            <span className="k-anexo-arquivo__nome">{subindo.name}</span>
            <span className="k-anexo-arquivo__detalhe">{progresso && !entregue(progresso) ? `${aVista.texto} de ${fmtTamanho(progresso.total)}` : aVista.texto}</span>
          </span>
          <progress className="k-anexo-arquivo__barra" aria-label={`Envio de ${subindo.name}`} max={100} value={progresso ? porcento(progresso) : 0} />
        </div>
      )}
      {recusado && erro && (
        <div className="k-anexo-arquivo" data-estado="erro" role="alert">
          <span className="k-anexo-arquivo__icone"><IconeKit nome="erro" /></span>
          <span className="k-anexo-arquivo__texto">
            <span className="k-anexo-arquivo__nome">{recusado.name}</span>
            <span className="k-anexo-arquivo__detalhe">{erro}</span>
          </span>
          <span className="k-anexo-arquivo__acoes">
            {erro !== ARQUIVO_MUDOU && <button type="button" className="k-link" disabled={desligado} onClick={() => { voltarOFoco(); aoTentar(recusado); }}>Tentar novamente</button>}
            <button type="button" className="k-botao k-botao--texto k-botao--pequeno k-botao--icone" aria-label={`Desistir de ${recusado.name}`}
              onClick={() => { voltarOFoco(); esquecer(); }}>
              <IconeKit nome="x" />
            </button>
          </span>
        </div>
      )}
      {!calada && <VozDoEnvio aVista={aVista} />}
    </>
  );
}

type NaFila<D> = { arquivo: File; dados: D; motivo?: string; quando?: number };
/** A recusa mais nova que isto ainda nao foi lida. */
const MS_DE_LER = 10_000;
/** `entraram` desde a ultima vez, e `restam`, os recusados que continuam na tela. */
export type FimDaFila = { entraram: File[]; restam: number };
export type FilaDeEnvio<D = undefined> = {
  /** o envio do arquivo da vez */
  envio: EnvioDeArquivo;
  itens: NaFila<D>[];
  /** do primeiro arquivo ate' `aoAcabar` terminar */
  andando: boolean;
  juntar: (arquivos: File[], dados: D) => void;
  desistir: (arquivo: File) => void;
  voltarOFoco: () => void;
};

/** Os recusados da fila, numa mensagem so', para quem ja' saiu da pagina: uma por arquivo encheria a pilha. */
function recadoDosRecusados(recusados: NaFila<unknown>[], chave: string): Mensagem {
  const porMotivo = new Map<string, string[]>();
  for (const { arquivo, motivo = "" } of recusados) porMotivo.set(motivo, [...(porMotivo.get(motivo) ?? []), arquivo.name]);
  const varios = recusados.length > 1, semResposta = porMotivo.has(SEM_RESPOSTA_DO_ENVIO), nome = recusados[0].arquivo.name;
  return {
    titulo: semResposta ? (varios ? `Confira o envio de ${recusados.length} arquivos` : `Confira se ${nome} entrou`)
      : `Não foi possível enviar ${varios ? `${recusados.length} arquivos` : nome}`,
    texto: [...porMotivo].map(([motivo, nomes]) => `${varios ? `${nomes.join(", ")}: ` : ""}${comPontoFinal(motivo)}`).join(" "),
    tom: "alerta", permanente: true, chave,
  };
}

/** Os arquivos soltos juntos sobem um atras do outro, e os que chegam no meio vao para o fim da fila. O recusado fica na ficha dele,
 *  com o motivo, e nao segura os outros. `enviar` manda um (e trata a resposta dele); `dados` e' o que a tela sabia dele ao ser solto.
 *  `aoAcabar` roda com a fila vazia, quando se desiste de um recusado com ela parada, e quando o servidor diz depois que um deles
 *  entrou: e' a hora de ler a tela de novo. `dizOFim`: a mensagem do `aoAcabar` ja' conta o que entrou, tambem a quem saiu. Quem sai
 *  da pagina nao para a fila. */
export function useFilaDeEnvio<D = undefined>(o: {
  frases?: FrasesDoEnvio; enviar: (envio: EnvioDeArquivo, arquivo: File, dados: D) => Promise<unknown>;
  aoRecusar?: (erro: unknown) => void; aoAcabar: (fim: FimDaFila) => Promise<unknown> | void; dizOFim?: boolean;
}): FilaDeEnvio<D> {
  const envio = useEnvioDeArquivo(o.frases, false);
  const mostrar = useMensagem(), avisarQuemSaiu = useAvisarQuemSaiu(), retirar = useRetirarMensagem(), chave = useId();
  const [itens, setItens] = useState<NaFila<D>[]>([]);
  const [andando, setAndando] = useState(false);
  const { lembrar, voltarOFoco } = useQuemEscolheu();
  // a volta que ja' corre le a lista e as funcoes de agora, e nao as de quando comecou
  const lista = useRef(itens), agora = useRef({ ...o, envio }), subindo = useRef(false);
  useEffect(() => { agora.current = { ...o, envio }; });
  const soltar = useRef<(() => void) | null>(null);                 // enquanto algum espera a vez, recarregar pergunta
  const guardar = (l: NaFila<D>[]) => {
    lista.current = l; setItens(l);
    if (daVez()) soltar.current ??= segurarRecarga(); else { soltar.current?.(); soltar.current = null; }
    const recusados = l.filter(x => x.motivo !== undefined);
    if (recusados.length > 0) avisarQuemSaiu(null, () => recadoDosRecusados(recusados, chave)); else retirar(chave);
  };
  const sem = (arquivo: File) => lista.current.filter(x => x.arquivo !== arquivo);
  const daVez = () => lista.current.find(x => x.motivo === undefined);
  const recusar = (arquivo: File, motivo: string) => guardar(lista.current.map(x => (x.arquivo === arquivo ? { ...x, motivo, quando: Date.now() } : x)));
  // com as notas completas, a pagina troca de passo sozinha: a recusa que veio junto vai com a pessoa
  useEffect(() => () => {
    const novas = lista.current.filter(x => x.quando !== undefined && Date.now() - x.quando < MS_DE_LER);
    if (novas.length > 0) mostrar(recadoDosRecusados(novas, chave));
  }, [mostrar, chave]);

  /** O servidor disse depois que este entrou: a tela trata a resposta dele como se tivesse chegado agora. */
  async function chegou({ arquivo, dados }: NaFila<D>, r: unknown) {
    guardar(sem(arquivo));
    if (!agora.current.dizOFim) avisarQuemSaiu(null, () => ({ titulo: "Documento anexado.", texto: arquivo.name }));
    await agora.current.enviar({ ...agora.current.envio, enviar: async <T,>() => r as T }, arquivo, dados);
    await agora.current.aoAcabar({ entraram: [arquivo], restam: lista.current.length });
  }
  async function mandar(x: NaFila<D>) {
    const { enviar, envio: e } = agora.current;
    let naHora = true;
    try {
      await enviar({ ...e, enviar: (rota, corpo, entrou, fim) => e.enviar(rota, corpo, entrou, { ...fim, feito: r => (naHora ? undefined : chegou(x, r)),
        dizer: motivo => { if (!naHora && motivo) recusar(x.arquivo, motivo); } }) }, x.arquivo, x.dados);
    } finally { naHora = false; }
  }

  async function subir() {
    subindo.current = true; setAndando(true);
    do {
      const entraram: File[] = [];
      for (let x = daVez(); x; x = daVez()) {
        const { arquivo } = x;
        try { await mandar(x); entraram.push(arquivo); guardar(sem(arquivo)); } catch (e) { recusar(arquivo, mensagemDeErro(e)); agora.current.aoRecusar?.(e); }
      }
      await agora.current.aoAcabar({ entraram, restam: lista.current.length });
    } while (daVez());                             // o que chegou durante a releitura
    subindo.current = false; setAndando(false);
  }

  return {
    envio, itens, andando, voltarOFoco,
    juntar(arquivos, dados) {
      lembrar();
      // o que mudou no disco e foi escolhido de novo e' outro `File`, com o mesmo nome
      const deNovo = (x: NaFila<D>) => arquivos.some(f => f === x.arquivo || (x.motivo === ARQUIVO_MUDOU && f.name === x.arquivo.name));
      guardar([...lista.current.filter(x => !deNovo(x)), ...arquivos.map(arquivo => ({ arquivo, dados }))]);
      if (!subindo.current) void subir();
    },
    desistir(arquivo) {
      envio.esquecer(arquivo);
      guardar(sem(arquivo));
      if (!subindo.current) void agora.current.aoAcabar({ entraram: [], restam: lista.current.length });
    },
  };
}

/** As fichas da fila: a do arquivo da vez, a de cada recusado (o motivo, "Tentar novamente" e o X) e os que esperam, que so'
 *  aparecem com o andamento a' vista. */
export function FilaDoEnvio<D>({ fila: { envio, itens, juntar, desistir, voltarOFoco } }: { fila: FilaDeEnvio<D> }) {
  const daVez = envio.enviando ? envio.arquivos[0] : undefined;
  return (
    <>
      <FichaDoEnvio envio={{ ...envio, erro: "" }} aoTentar={() => {}} />
      {itens.map((x, i) => (x.motivo !== undefined
        ? <FichaDoEnvio key={i} calada envio={{ ...envio, aVista: null, erro: x.motivo, arquivos: [x.arquivo], esquecer: () => desistir(x.arquivo), voltarOFoco }}
            aoTentar={() => juntar([x.arquivo], x.dados)} />
        : envio.aVista && x.arquivo !== daVez && (
          <div key={i} className="k-anexo-arquivo">
            <span className="k-anexo-arquivo__icone"><IconeKit nome="documento" /></span>
            <span className="k-anexo-arquivo__texto">
              <span className="k-anexo-arquivo__nome">{x.arquivo.name}</span><span className="k-anexo-arquivo__detalhe">Na fila</span>
            </span>
          </div>
        )))}
    </>
  );
}

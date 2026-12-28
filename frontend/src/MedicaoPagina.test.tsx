import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import type { AoMudar } from "./MedicaoAtos";
import MedicaoPagina, { FaixaDosPassos } from "./MedicaoPagina";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { MS_PERGUNTA } from "./pedidoConferido";
import { esquecerRascunho, guardarRascunho, rascunhoGuardado, useRascunho } from "./rascunho";
import { ir, irHref } from "./rota";
import { EVENTO_RESPOSTAS_LIDAS } from "./respostasOrgao";
import { pedidoAcabou, pedidoComecou, zerarPedidos } from "./velocidade";

// A pagina da medicao no kit (prototipo final-kit, 03/12/2026): a faixa da situacao, os avisos, as abas dos passos com o
// painel aberto e a coluna com o Resumo e a Linha do tempo. Os passos tem teste proprio (PassoAnalise, PassoNotas,
// PassoEnvio, PassoPagamento, PassoPlanilha, Boletim, EnvioNotaTa, MedicaoJanelas); aqui importa o que a PAGINA decide:
// o passo da vez, o passo que abre, as ancoras, a fila, o selo, os avisos e o Mais acoes.

const { api, apiForm, baixarArquivo, frc } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn(), frc: { deVerdade: false } }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));
// Cada cartao tem fluxo proprio; aqui so' importa onde ele aparece, o que recebe e que, ao avisar a pagina, ela releia.
vi.mock("./Espelho", () => ({
  default: ({ abrirForm, referencias, aoMudar }: { abrirForm?: boolean; referencias?: Record<number, unknown>; aoMudar: AoMudar }) =>
    <div data-espelho="" data-abre-form={String(!!abrirForm)} data-referencias={referencias ? JSON.stringify(referencias) : undefined}>
      <button type="button" onClick={() => aoMudar({ gravou: false })}>Registro recusado (teste)</button>
    </div>,
}));
// o passo Planilha e carta (PassoPlanilha.test.tsx); aqui, os avisos que ele manda a' pagina
vi.mock("./PassoPlanilha", () => ({
  PassoPlanilha: ({ m, podeEditar, atual, aoIrAtual, aoRevisaoPendente, aoEnvioReservado }: { m: { id: number }; podeEditar: boolean;
    atual?: string | null; aoIrAtual?: () => void; aoRevisaoPendente?: (p: boolean | null) => void; aoEnvioReservado?: (r: boolean) => void }) =>
    <div data-passo-planilha={m.id} data-pode-editar={String(podeEditar)}>
      {atual && aoIrAtual && <button type="button" onClick={aoIrAtual}>Ir ao passo atual ({atual})</button>}
      <button type="button" onClick={() => aoEnvioReservado?.(false)}>Sem reserva (teste)</button>
      <button type="button" onClick={() => aoEnvioReservado?.(true)}>Envio reservado (teste)</button>
      <button type="button" onClick={() => aoRevisaoPendente?.(false)}>Sem revisão (teste)</button>
      <button type="button" onClick={() => aoRevisaoPendente?.(null)}>Falha ao conferir (teste)</button>
      <button type="button" onClick={() => aoRevisaoPendente?.(true)}>Revisão pendente (teste)</button>
    </div>,
}));
// as notas e a FRC dizem ao passo que leram: ele se mostra inteiro de uma vez (PassoNotas.test.tsx)
vi.mock("./Frc", async (original) => {
  const { FrcConsorcio: DeVerdade } = await original<typeof import("./Frc")>();
  const DeMentira = ({ medicaoId, aoLer }: ComponentProps<typeof DeVerdade>) => {
    useEffect(() => { aoLer?.({ disponivel: false, consorcio: null, motivo: null }); }, []);
    return <div data-frc={medicaoId} />;
  };
  return { FrcConsorcio: (p: ComponentProps<typeof DeVerdade>) => (frc.deVerdade ? <DeVerdade {...p} /> : <DeMentira {...p} />) };
});
const JA_VALIDADA = "A nota 170 já foi validada, por Outra Pessoa";
vi.mock("./Notas", async () => {
  const { useState } = await import("react");
  return {
    motivoLeitura: (m: string) => m,
    Notas: ({ aoMudar, aoContar, aoRecusar, rotulo, medicao, podeDesfazer, podeEditar }: { aoMudar: () => void; aoContar?: (c: { feitas: number; total: number }) => void;
      aoRecusar?: (e: unknown) => void; rotulo?: string; medicao: { id: number }; podeDesfazer?: boolean; podeEditar?: boolean }) => {
      const [recusa, setRecusa] = useState("");
      useEffect(() => { aoContar?.({ feitas: 0, total: 0 }); }, []);
      return (
        <div data-medicao={medicao.id} data-desfazer={String(!!podeDesfazer)} data-editar={String(!!podeEditar)}>{rotulo}
          <button type="button" onClick={aoMudar}>Anexar nota (teste)</button>
          <button type="button" onClick={() => { setRecusa(JA_VALIDADA); aoRecusar?.(new ApiErro(409, JA_VALIDADA)); }}>Validar (teste)</button>
          {recusa && <p role="alert">{recusa}</p>}
        </div>
      );
    },
  };
});

const usuario = { id: 1, nome: "Admin Exemplo", email: "admin@exemplo.com.br", perfil: "admin" } as Usuario;
const MEDICAO = { id: 5, numero: 23, tipo: "execucao", competencia: "2026-09", estado: "protocolada",
  valor_protocolado_centavos: 1000000, valor_protocolado_origem: null, valor_atestado_centavos: null,
  valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [], notas: [], documentos: [] };
const LISTA = { familia: "ses", etapas: [], pecas: [], medicoes: [], protocolos: [] };
const ATIVA = { espelhos: [], regra: { situacao: "ativa" } };
// o envio da nota ja' comecado (protocolo montado), em Notas a enviar
const ENVIO_COMECADO = { chave: "m5", contrato_id: 1, medicao_ids: [5], protocolo_id: 3, notas: [], itens: [], situacao: "pronto",
  descricao: "23ª medição", valor_centavos: 1, familia: "sinfra", aviso: null };
// #508: o detalhe da medicao que a pagina le para conferir a revisao da planilha/carta (passos 1 e 2)
const V1 = { id: 31, versao: 1, periodo_inicio: "2026-09-01", periodo_fim: "2026-09-30", valor_pedido_centavos: 1000000,
  acumulado_anterior_centavos: 0, motivo: null, criado_em: "2026-10-01 12:00:00", usuario: "Operação" };
const detalhePlanilha = (estado: string, extra: Record<string, unknown> = {}) => ({ id: 5, contrato_id: 1, numero: 23,
  tipo: "execucao", competencia: "2026-09", estado, planilha_enviada_em: estado === "planilha_gerada" ? null : "2026-11-05",
  planilha_envio_origem: "externo", planilhas: [V1], planilha_siga: null,
  envio_planilha: { disponivel: false, motivo: null, envios: [], reserva: null, pecas: [], pecas_do_orgao: [] }, ...extra });
// a medicao com a planilha/carta enviada ao orgao (obra com os seis passos)
const enviadaEm = (estado: string, extra: Record<string, unknown> = {}) =>
  [{ ...MEDICAO, estado, planilha_enviada_em: "2026-11-05", com_envio_planilha: true, ...extra }];

const leituras = (caminho: string) => api.mock.calls.filter(c => c[0] === caminho && !c[1]);
const irPara = (secao: string, id = 5) => window.history.replaceState(null, "", `/obras/1/medicoes/${id}#${secao}`);
const pagina = (perfil: Usuario["perfil"] = "admin", id = 5) =>
  render(<MedicaoPagina contratoId={1} medicaoId={id} usuario={{ ...usuario, perfil }} origem={null} />);
/** Com a pilha da mensagem flutuante, que mora na moldura. */
const paginaComMensagens = () =>
  render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
const flutuante = () => document.querySelector(".k-toast-pilha")?.textContent ?? "";

// as pecas da pagina, pelo papel
const abas = () => screen.getByRole("tablist", { name: "Passos da medição" });
const aba = (nome: string | RegExp) => within(abas()).getByRole("tab", { name: nome });
const nomesDasAbas = () => within(abas()).getAllByRole("tab").map(b => b.textContent);
const daVez = () => abas().querySelector("[aria-current='step']")?.textContent ?? null;
const painel = (nome: string) => screen.findByRole("tabpanel", { name: nome });
const faixa = () => screen.getByRole("region", { name: "Situação da medição" });
const selo = () => faixa().querySelector(".k-etapa .k-selo") as HTMLElement | null;
const avisos = () => screen.queryByRole("region", { name: "Avisos da medição" });
const textosDosAvisos = () => [...(avisos()?.querySelectorAll(".k-aviso__texto") ?? [])].map(x => x.textContent ?? "");
const avisoCom = (texto: RegExp) => [...(avisos()?.querySelectorAll<HTMLElement>(".k-aviso") ?? [])].find(x => texto.test(x.textContent ?? ""))!;
const abrirMenu = async () => fireEvent.click(await screen.findByRole("button", { name: "Mais ações" }));
const itensDoMenu = () => within(screen.getByRole("menu", { name: "Mais ações" })).getAllByRole("menuitem").map(x => x.textContent);

function responder(extra: Record<string, unknown> = {}) {
  api.mockImplementation(async (url: string) => {
    if (url in extra) return extra[url];
    if (url.endsWith("/cabecalho")) return { obra: "Hospital", orgao: "SES", instrumento: "CT 1/2026", percentual_lotufo_bp: 10000 };
    if (url === "/api/contratos/1/medicoes") return [MEDICAO];
    if (url.startsWith("/api/contratos/1/protocolos?medicao=")) return LISTA;
    if (url.startsWith("/api/medicoes/andamento")) return [];
    if (url === "/api/contratos/1/espelho") return { espelhos: [] };
    if (url === "/api/notas/a-enviar") return { envios: [], contadores: {} };
    return {};
  });
}
// a mesma resposta, com uma rota trocada por uma funcao (a leitura que falha ou que espera)
function trocar(url: string, fn: () => unknown) {
  const base = api.getMockImplementation()!;
  api.mockImplementation(async (u: string, o?: RequestInit) => (u === url ? fn() : base(u, o)));
}

describe("Página da medição: as respostas por e-mail do órgão", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });
  const resposta = (id: number, trecho: string, extra: object = {}) => ({ id, medicao_id: 5, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: "Fiscal",
    recebida_em: `2026-12-${10 + id}T14:00:00Z`, assunto: "RES: Nota", trecho, anexos: [], envio_tipo: "protocolo", ...extra });
  const FALTA = "A nota veio sem a certidão municipal.";
  const PEDIDO = resposta(1, FALTA, { classificacao: "pediu_documento", pedido_aberto: true, responde_pelo_sistema: true });
  const recados = async (nome: string) => within(within(await painel(nome)).getByRole("list", { name: "Respostas por e-mail" })).getAllByRole("listitem").map(x => x.textContent ?? "");

  it.each([
    ["obra sem o passo da Análise (SES, prefeitura): no Pagamento", { passos: [3, 4, 5, 6] }, "Pagamento"],
    ["MT-PAR: no passo do boletim", { passos: [2, 3, 4, 5, 6], boletim_modelo: "mtpar" }, "Análise do órgão"],
  ])("%s, com os atos do pedido; quem só consulta lê", async (_caso, extra, passo) => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, ...extra }], "/api/medicoes/5/respostas-orgao": [PEDIDO] });
    irPara("respostas");
    const { unmount } = pagina();
    const corpo = await painel(passo);
    expect(await within(corpo).findByText(FALTA)).toBeTruthy();
    expect(within(corpo).getByRole("button", { name: "Responder com documento" })).toBeTruthy();
    unmount();
    pagina("diretoria");
    expect(await within(await painel(passo)).findByText(FALTA)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Responder com documento" })).toBeNull();
  });

  it("sem o passo da Análise, também no Envio da nota da vez e no já feito", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", nota_emitida_em: "2026-10-02", passos: [3, 4, 5, 6] }], "/api/medicoes/5/respostas-orgao": [PEDIDO] });
    const { unmount } = pagina();
    expect(await within(await painel("Envio da nota")).findByText(FALTA)).toBeTruthy();
    fireEvent.click(aba(/^Notas/));
    await painel("Notas");
    expect(screen.queryByText(FALTA)).toBeNull();
    unmount();
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, passos: [3, 4, 5, 6] }], "/api/medicoes/5/respostas-orgao": [PEDIDO] });
    pagina();
    await painel("Pagamento");
    fireEvent.click(aba(/^Envio da nota/));
    expect(await within(await painel("Envio da nota")).findByText(FALTA)).toBeTruthy();
  });

  it("com a revisão por enviar, que fecha a Análise, o pedido que a motivou fica na Planilha e carta", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/contratos/1/espelho": ATIVA, "/api/medicoes/5/respostas-orgao": [resposta(1, "Inclua a ART.", { envio_tipo: "planilha" })],
      "/api/medicoes/5": detalhePlanilha("planilha_enviada", { planilhas: [V1, { ...V1, id: 32, versao: 2 }],
        envio_planilha: { disponivel: true, motivo: null, reserva: null, pecas: [], pecas_do_orgao: [], envios: [{ planilha_id: 31, versao: 1, enviado_em: "2026-11-05", origem: "externo", numero_oficio: null, usuario: null }] } }) });
    irPara("respostas");
    pagina();
    expect(await within(await painel("Planilha e carta")).findByText("Inclua a ART.")).toBeTruthy();
    expect(aba("Análise do órgão").getAttribute("aria-disabled")).toBe("true");
  });

  it("resposta que ninguém classificou: o alto da página diz o dia e leva a ela, e a aba onde ela está fica marcada", async () => {
    const passos = [1, 2, 3, 4, 5, 6];
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, passos, orgao_respondeu_em: "2026-12-26T14:00:00Z" }], "/api/medicoes/5/respostas-orgao": [resposta(1, "Falta a certidão.")] });
    pagina();
    await painel("Pagamento");
    expect(textosDosAvisos()).toEqual(["O órgão respondeu em 26/12/2026."]);
    const marcadas = within(abas()).getAllByRole("tab").filter(a => a.getAttribute("aria-description") === "Resposta do órgão por classificar");
    expect(marcadas.map(a => a.textContent)).toEqual(["Análise do órgão"]);
    fireEvent.click(screen.getByRole("link", { name: "Ver a resposta" }));
    expect(await within(await painel("Análise do órgão")).findByText("Falta a certidão.")).toBeTruthy();
  });

  it("a resposta que chega com a página aberta aparece nela e no alto, sem fechar o passo nem o formulário aberto", async () => {
    const passos = [1, 2, 3, 4, 5, 6], antes = resposta(1, "Recebido.", { envio_tipo: "planilha" });
    let chegou = false;
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    api.mockImplementation(((base) => async (u: string, o?: RequestInit) => (
      u === "/api/contratos/1/medicoes" ? [{ ...enviadaEm("planilha_enviada")[0], passos, orgao_respondeu_em: chegou ? "2026-12-12T14:00:00Z" : "2026-12-11T14:00:00Z" }]
        : u === "/api/medicoes/5/respostas-orgao" ? (chegou ? [resposta(2, "Falta a ART.", { envio_tipo: "planilha" }), antes] : [antes])
          : base(u, o)))(api.getMockImplementation()!));
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(await within(corpo).findByText("Recebido.")).toBeTruthy();
    expect(textosDosAvisos()).toEqual(["O órgão respondeu em 11/12/2026."]);
    const campo = within(corpo).getByLabelText("Processo ou link do SIGA") as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "2026/123" } });
    chegou = true;
    act(() => { window.dispatchEvent(new Event(EVENTO_RESPOSTAS_LIDAS)); });
    expect(await within(corpo).findByText("Falta a ART.")).toBeTruthy();
    await waitFor(() => expect(textosDosAvisos()).toEqual(["O órgão respondeu em 12/12/2026."]));
    expect((within(corpo).getByLabelText("Processo ou link do SIGA") as HTMLInputElement).value).toBe("2026/123");
  });

  it("a mensagem da consorciada em cópia: o alto diz o nome de quem escreveu, e a aba não fala em resposta do órgão", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, passos: [1, 2, 3, 4, 5, 6], terceiro_escreveu: { quem: "Beta Engenharia", em: "2026-12-26T14:00:00Z" } }],
      "/api/medicoes/5/respostas-orgao": [resposta(1, "Segue a nossa parte.")] });
    pagina();
    await painel("Pagamento");
    expect(textosDosAvisos()).toEqual(["Beta Engenharia escreveu na conversa com o órgão em 26/12/2026."]);
    expect(within(abas()).getAllByRole("tab").some(a => a.hasAttribute("aria-description"))).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Ver a mensagem" }));
    expect(await within(await painel("Análise do órgão")).findByText("Segue a nossa parte.")).toBeTruthy();
  });

  it("Registrar boletim com a revisão por enviar diz logo o que impede e leva à Planilha e carta, sem abrir o formulário", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/contratos/1/espelho": ATIVA,
      "/api/medicoes/5": detalhePlanilha("planilha_enviada", { planilhas: [V1, { ...V1, id: 32, versao: 2 }],
        envio_planilha: { disponivel: true, motivo: null, reserva: null, pecas: [], pecas_do_orgao: [], envios: [{ planilha_id: 31, versao: 1, enviado_em: "2026-11-05", origem: "externo", numero_oficio: null, usuario: null }] } }) });
    pagina();
    await painel("Planilha e carta");
    await waitFor(() => expect(aba("Análise do órgão").getAttribute("aria-disabled")).toBe("true"));
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Registrar boletim/ }));
    const janela = within(await screen.findByRole("dialog", { name: "Registrar boletim" }));
    expect(janela.getByText("A versão 2 da planilha foi registrada e não foi ao órgão. Envie-a ou, se foi engano, volte à versão enviada.")).toBeTruthy();
    expect(janela.queryByLabelText(/PDF do boletim/)).toBeNull();
    fireEvent.click(janela.getByRole("button", { name: "Ir à Planilha e carta" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await painel("Planilha e carta")).toBeTruthy();
  });

  it("outro link do SIGA que o órgão mandou depois: a página diz e a pessoa troca ou mantém", async () => {
    const link = "https://siga.exemplo.com.br/acompanhar?n=ZzYy";
    let lista = [{ ...MEDICAO, passos: [1, 2, 3, 4, 5, 6], siga_outro_link: { link, em: "2026-11-11T09:00:00Z", resposta_id: 2 } as object | null }];
    const posts: unknown[] = [];
    responder();
    api.mockImplementation(((base) => async (u: string, o?: RequestInit) => {
      if (o?.method === "POST") { posts.push([u, JSON.parse(o.body as string)]); lista = [{ ...lista[0], siga_outro_link: null }]; return {}; }
      return u === "/api/contratos/1/medicoes" ? lista : base(u, o);
    })(api.getMockImplementation()!));
    pagina("diretoria");
    await screen.findByText("O órgão mandou outro link do SIGA em 11/11/2026. Continua valendo o processo de antes.");
    expect(screen.queryByRole("button", { name: "Trocar pelo novo" })).toBeNull();
    cleanup();
    pagina();
    expect((await screen.findByRole("link", { name: "Abrir o novo" })).getAttribute("href")).toBe(link);
    expect(screen.getByRole("button", { name: "Manter o de antes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trocar pelo novo" }));
    await waitFor(() => expect(screen.queryByText(/outro link do SIGA/)).toBeNull());
    expect(posts).toEqual([["/api/siga/medicoes/5/link", { link }]]);
  });

  it("no par, mostra a resposta das duas metades, e o pedido no reajuste deixa a página com a Lotufo", async () => {
    const passos = [1, 2, 3, 4, 5, 6], doReajuste = resposta(2, "Falta a memória do índice.", { medicao_id: 6, classificacao: "pediu_documento", pedido_aberto: true });
    const dosDois = resposta(1, "Recebido.");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, passos }, { ...MEDICAO, id: 6, tipo: "reajuste", passos }],
      "/api/medicoes/5/respostas-orgao": [dosDois], "/api/medicoes/6/respostas-orgao": [doReajuste, dosDois],
      "/api/medicoes/andamento?contrato_id=1": [{ id: 5, com_quem: "orgao", parada: { dias_uteis: 12, desde: "2026-12-01" } },
        { id: 6, com_quem: "lotufo", acao: "atender_pedido", parada: { dias_uteis: 2, desde: "2026-12-12" } }] });
    irPara("respostas");
    pagina();
    await within(await painel("Análise do órgão")).findByText("Falta a memória do índice.");
    const vistos = await recados("Análise do órgão");
    expect(vistos.map(t => [t.includes("Falta a memória do índice."), t.includes("reajuste")])).toEqual([[true, true], [false, false]]);
    expect(selo()!.textContent).toContain("Aguardando a Lotufo há 2 dias úteis");
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/medicoes/6/respostas-orgao/2/respondi-por-fora")).toBe(true));
  });

  it("trocar de passo na página tira a âncora: o link do sino para o mesmo lugar volta a abrir as respostas", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/contratos/1/espelho": ATIVA, "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    irPara("respostas");
    pagina();
    await painel("Análise do órgão");
    const antes = window.history.length;
    fireEvent.click(aba(/^Planilha e carta/));
    await painel("Planilha e carta");
    expect([window.location.hash, window.location.href.includes("#"), window.history.length]).toEqual(["", false, antes]);
    act(() => irHref("/obras/1/medicoes/5#respostas"));       // o clique no sino
    expect(await painel("Análise do órgão")).toBeTruthy();
  });
});

describe("Página da medição: as abas, o painel aberto e o Mais ações", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  it("abre só o passo da vez; o passo feito abre no lugar dele; o futuro fica fechado", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", nota_emitida_em: "2026-10-02" }] });
    pagina();
    await painel("Envio da nota");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(daVez()).toBe("Envio da nota");
    expect(aba("Envio da nota").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(aba("Notas, feito em 02/10/2026"));
    expect(await painel("Notas")).toBeTruthy();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    // #1072: sem o aviso "Feito em … Ir ao passo atual"; a aba do passo da vez volta
    expect(screen.queryByText("Feito em 02/10/2026")).toBeNull();
    fireEvent.click(aba("Envio da nota"));
    expect(await painel("Envio da nota")).toBeTruthy();
    // #925: o passo que ainda não começou não abre; o Pagamento é o último, só para leitura
    const pagamento = aba("Pagamento");
    expect(pagamento.getAttribute("aria-disabled")).toBe("true");
    expect(pagamento.closest("li")!.className).toContain("k-passos__item--leitura");
    expect(pagamento.closest(".k-dica")!.textContent).toContain("Disponível após Envio da nota");
    fireEvent.click(pagamento);
    expect(screen.getByRole("tabpanel", { name: "Envio da nota" })).toBeTruthy();
  });

  it("trocar de passo com o boletim preenchido pergunta; recusar fica nele, com o que se digitou", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    pagina();
    const numero = () => screen.getByLabelText(/^Nº no órgão/) as HTMLInputElement;
    await screen.findByLabelText(/^Nº no órgão/);
    const planilha = within(abas()).getAllByRole("tab")[0];
    fireEvent.click(planilha);
    fireEvent.click(within(abas()).getAllByRole("tab")[1]);
    expect(confirmar).not.toHaveBeenCalled();
    await screen.findByLabelText(/^Nº no órgão/);
    fireEvent.change(numero(), { target: { value: "12/2026" } });
    fireEvent.click(planilha);
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(numero().value).toBe("12/2026");
    confirmar.mockReturnValue(true);
    fireEvent.click(planilha);
    expect(screen.queryByLabelText(/^Nº no órgão/)).toBeNull();
    confirmar.mockRestore();
  });

  it("o link para o passo que já está aberto (a resposta no sino) não pergunta; o de outro passo, sim", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    irPara("");
    pagina();
    const numero = () => screen.getByLabelText(/^Nº no órgão/) as HTMLInputElement;
    await screen.findByLabelText(/^Nº no órgão/);
    fireEvent.change(numero(), { target: { value: "12/2026" } });
    act(() => ir({ tela: "medicao", obra: 1, id: 5 }, { secao: "passo-2" }));
    expect([confirmar.mock.calls.length, numero().value]).toEqual([0, "12/2026"]);
    act(() => ir({ tela: "medicao", obra: 1, id: 5 }, { secao: "passo-1" }));
    expect([confirmar.mock.calls.length, numero().value]).toEqual([1, "12/2026"]);
    confirmar.mockRestore();
  });

  it("a resposta no sino, na obra sem a Análise, aparece no passo aberto: com algo preenchido nele, o link também não pergunta", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, passos: [3, 4, 5, 6] }] });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    irPara("");
    const Preenchido = () => { useRascunho(true); return null; };
    render(<><Preenchido /><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></>);
    await painel("Pagamento");
    act(() => ir({ tela: "medicao", obra: 1, id: 5 }, { secao: "respostas" }));
    expect(confirmar).not.toHaveBeenCalled();
    await painel("Pagamento");
    confirmar.mockRestore();
  });

  it("a medição que já foi ao órgão não guarda mais o e-mail da nota (concluído o envio retido, enviado por um colega)", async () => {
    for (const estado of ["nota_emitida", "protocolada"]) {
      guardarRascunho("nota:5", { m: {} });
      responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado }] });
      irPara("");
      pagina();
      await waitFor(() => abas());
      expect(rascunhoGuardado("nota:5") !== undefined, estado).toBe(estado === "nota_emitida");
      esquecerRascunho("nota:5");
      cleanup();
    }
  });

  it("#passo-N abre o passo; as âncoras antigas (#etapa-N, #notas) abrem onde a coisa mora hoje", async () => {
    responder();
    for (const [secao, passo] of [["passo-4", "Notas"], ["etapa-2", "Espelhos"], ["notas", "Notas"], ["etapa-4", "Envio da nota"]]) {
      irPara(secao);
      pagina();
      expect(await painel(passo)).toBeTruthy();
      expect(document.getElementById(`passo-${["", "", "", "Espelhos", "Notas", "Envio da nota"].indexOf(passo)}`)).not.toBeNull();
      cleanup();
    }
  });

  it("o passo Espelhos diz por que o reajuste negativo do par não tem boletim, até o espelho ser gerado", async () => {
    const reajuste = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "prevista", valor_protocolado_centavos: -100001 };
    const par = [{ ...MEDICAO, estado: "boletim_recebido" }, reajuste];
    responder({ "/api/contratos/1/medicoes": par });
    pagina();
    await painel("Espelhos");
    expect(screen.getByText(/Reajuste negativo não recebe boletim, porque é descontado na nota da medição/)).toBeTruthy();
    cleanup();
    responder({ "/api/contratos/1/medicoes": [par[0], { ...reajuste, valor_protocolado_centavos: 100001 }] });
    pagina();
    await painel("Espelhos");
    expect(screen.queryByText(/não recebe boletim/)).toBeNull();
  });

  it("#passo-2 abre a Análise do órgão já feita", async () => {
    irPara("passo-2");
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("espelho_gerado") });
    pagina();
    expect(await painel("Análise do órgão")).toBeTruthy();
  });

  // O caminho é da barra do topo (#814): aqui ele entra ao lado da página, como a casca o desenha, e a página diz os
  // nomes que carregou (a obra, o contratante dela e a medição).
  it("#925: o caminho no alto é Obras › contratante › obra, e o nome da obra leva às medições dela", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }],
      "/api/contratos/1/cabecalho": { obra: "082/2025 · Hospital", obra_numero: "082/2025", orgao: "SES", instrumento: "CT 1/2026",
        percentual_lotufo_bp: 10000, contratante: "SES-MT", contratante_chave: "ses-mt" } });
    render(<MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={{ tela: "medicoes", href: "/medicoes" }} />);
    // o esqueleto tem o seu caminho (so' "Obras"); o da pagina vem com o titulo
    await screen.findByRole("heading", { name: /· competência/, level: 1 });
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    await waitFor(() => expect(within(caminho).getByRole("link", { name: "082/2025 · Hospital" })).toBeTruthy());
    expect(within(caminho).getAllByRole("listitem").map(li => li.textContent)).toEqual(["Obras", "SES-MT", "082/2025 · Hospital"]);
    expect(within(caminho).getByRole("link", { name: "082/2025 · Hospital" }).getAttribute("href")).toBe("/obras/1/medicoes");
    expect(within(caminho).getByRole("link", { name: "SES-MT" }).getAttribute("href")).toBe("/obras/contratante/ses-mt");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("23ª medição · competência setembro de 2026");
  });

  it("a medição que tem outro nº no órgão mostra os dois no alto, também na página do reajuste dela", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", numero_orgao: null, valor_protocolado_centavos: 50000 };
    responder({ "/api/contratos/1/medicoes": [{ ...REAJ, id: 5 }, { ...MEDICAO, id: 6, numero_orgao: 50 }] });
    pagina();
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
      .toBe("23ª medição e reajuste · 50ª no órgão · competência setembro de 2026");
  });

  it("#925: no par, o título é “Nª medição e reajuste” e a faixa soma o solicitado; Resumo e Linha do tempo ao lado", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", valor_protocolado_centavos: 50000 };
    responder({ "/api/contratos/1/medicoes": [MEDICAO, REAJ] });
    pagina();
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
      .toBe("23ª medição e reajuste · competência setembro de 2026");
    const solicitado = within(faixa()).getByText("Solicitado").closest(".k-total__linha")!;
    expect(solicitado.textContent).toMatch(/10\.500,00/);
    expect(solicitado.textContent).toContain("medição + reajuste");
    // a dica diz quanto e' de cada metade
    expect(solicitado.querySelector(".k-dica")!.textContent).toMatch(/medição R\$\s10\.000,00 · reajuste R\$\s500,00/);
    const resumo = screen.getByRole("region", { name: "Resumo" });
    expect([...resumo.querySelectorAll("dt")].map(d => d.textContent)).toEqual(["Período"]);
    expect(screen.getByRole("region", { name: "Linha do tempo" })).toBeTruthy();
  });

  // o reajuste que desconta nao tem boletim: o servidor diz o que o espelho descontou, com o sinal
  it.each([["pedido negativo", -1001, null, "pedido"], ["o órgão aprovou negativo um pedido positivo", 1001, null, "aprovado"],
    ["aprovado gravado antes, sem o sinal", -1001, 1001, "pedido"]] as const)(
    "o Aprovado da página e a conferência do espelho usam o que o reajuste descontou: %s", async (_, pedido, gravado, fonte) => {
      const boletins = [{ id: 9, valor_centavos: 100001, atestado_em: "2026-10-01", tem_arquivo: true }];
      const reajuste = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_gerado", valor_protocolado_centavos: pedido,
        valor_atestado_centavos: gravado, aprovado_com_sinal_centavos: -1001 };
      const com = (pedidoDaMedicao: number) => responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado",
        valor_protocolado_centavos: pedidoDaMedicao, valor_atestado_centavos: 100001, aprovado_com_sinal_centavos: 100001, boletins }, reajuste] });
      const aprovado = async () => {
        pagina();
        await painel("Espelhos");
        return within(faixa()).getByText("Aprovado").closest<HTMLElement>(".k-total__linha")!;
      };
      com(100001);
      const linha = await aprovado();
      expect(linha.querySelector(".k-moeda")!.textContent).toMatch(/^R\$\s990,00$/);
      expect(linha.querySelector(".k-dica")!.textContent).toMatch(/medição R\$\s1\.000,01 · reajuste [-−]R\$\s10,01/);
      // o desconto nao espera o "Aceitar a diferença": nao ha' boletim dele a aceitar
      expect(within(linha).queryByText("não aceita")).toBeNull();
      expect(linha.querySelector(".k-total__diferenca--ruim")).toBeNull();
      expect(JSON.parse(document.querySelector<HTMLElement>("[data-espelho]")!.dataset.referencias!)[6]).toEqual({ valor: -1001, fonte });
      cleanup();
      com(120001);        // a medicao aprovada abaixo do pedido continua esperando o aceite
      expect(within(await aprovado()).getByText("não aceita")).toBeTruthy();
    });

  it("09/12/2026: sem execução de mesmo nº e competência, o projeto forma o par com o reajuste, aberto por qualquer dos dois", async () => {
    const PROJ = { ...MEDICAO, tipo: "projeto", estado: "nota_emitida" };
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "nota_emitida", valor_protocolado_centavos: 32147 };
    const OUTRA = { ...REAJ, id: 7, competencia: "2026-08" };      // mesmo nº, outra competencia: nao e' a deste projeto
    const metade = (id: number, tipo: string) => ({ medicao_id: id, tipo, titulo: "x", estado: "nota_emitida", faltam: 0,
      esperadas: [], completa: true, espera: null, liberacao: null });
    const PAR = { junta: true, orgao: "SINFRA", metades: [metade(5, "projeto"), metade(6, "reajuste")] };
    for (const id of [5, 6]) {
      responder({ "/api/contratos/1/medicoes": [PROJ, OUTRA, REAJ], [`/api/medicoes/${id}/par`]: PAR });
      const { container } = pagina("admin", id);
      expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
        .toBe("23ª medição de projeto e reajuste · competência setembro de 2026");
      const solicitado = within(faixa()).getByText("Solicitado").closest(".k-total__linha")!;
      expect(solicitado.textContent).toMatch(/10\.321,47/);
      expect(solicitado.textContent).toContain("projeto + reajuste");
      expect(solicitado.querySelector(".k-dica")!.textContent).toMatch(/projeto R\$\s10\.000,00 · reajuste R\$\s321,47/);
      // o Resumo nao repete o reajuste num link: ele e' a outra metade da pagina
      expect([...screen.getByRole("region", { name: "Resumo" }).querySelectorAll("dt")].map(d => d.textContent)).toEqual(["Período"]);
      // o passo Notas mostra as notas das duas metades
      fireEvent.click(aba(/^Notas/));
      await waitFor(() => expect(container.querySelector("[data-medicao='6']")).not.toBeNull());
      expect(container.querySelector("[data-medicao='5']")).not.toBeNull();
      expect(container.querySelector("[data-medicao='7']")).toBeNull();
      cleanup();
    }
    // o reajuste previsto sem pedido nao forma par com o projeto: o projeto fica sozinho, com o reajuste no Resumo
    const PREVISTO = { ...REAJ, estado: "prevista", valor_protocolado_centavos: null, data_base_mes: "2025-02" };
    responder({ "/api/contratos/1/medicoes": [PROJ, PREVISTO] });
    pagina();
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
      .toBe("23ª medição de Projeto · competência setembro de 2026");
    const resumo = screen.getByRole("region", { name: "Resumo" });
    expect([...resumo.querySelectorAll("dt")].map(d => d.textContent)).toEqual(["Período", "Reajuste"]);
    const link = within(resumo).getByRole("link", { name: "23ª de reajuste" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/6");
    expect(link.closest("dd")!.textContent).toMatch(/· data-base 02\/2025$/);
    cleanup();
    // previsto COM pedido forma o par
    responder({ "/api/contratos/1/medicoes": [PROJ, { ...PREVISTO, valor_protocolado_centavos: 32147 }] });
    pagina();
    await screen.findByRole("heading", { name: /de projeto e reajuste · competência/, level: 1 });
    cleanup();
    // com execucao de mesmo nº e competencia, o reajuste e' o par dela: o projeto fica sozinho
    responder({ "/api/contratos/1/medicoes": [PROJ, { ...MEDICAO, id: 8 }, REAJ] });
    pagina();
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
      .toBe("23ª medição de Projeto · competência setembro de 2026");
    expect([...screen.getByRole("region", { name: "Resumo" }).querySelectorAll("dt")].map(d => d.textContent)).toEqual(["Período"]);
    cleanup();
    // e, aberta pelo reajuste, a pagina e' a da execucao com ele
    responder({ "/api/contratos/1/medicoes": [PROJ, { ...MEDICAO, id: 8 }, REAJ] });
    pagina("admin", 6);
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent)
      .toBe("23ª medição e reajuste · competência setembro de 2026");
    cleanup();
    // o reajuste de mesmo nº e OUTRA competencia nao forma o par com a execucao (o servidor exige a competencia)
    responder({ "/api/contratos/1/medicoes": [MEDICAO, { ...REAJ, competencia: "2026-11" }] });
    pagina();
    expect((await screen.findByRole("heading", { name: /· competência/, level: 1 })).textContent).not.toContain("e reajuste");
  });

  it("#925: as janelas dos atos são as do kit; no par, corrigir o solicitado pergunta de qual metade", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "prevista", valor_protocolado_centavos: 50000 };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista" }, REAJ] });
    pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Corrigir o valor solicitado" }));
    const janela = screen.getByRole("dialog", { name: "Corrigir o valor solicitado" });
    expect(within(janela).getAllByRole("button", { pressed: false }).concat(within(janela).getAllByRole("button", { pressed: true }))
      .map(b => b.textContent).sort()).toEqual(["23ª medição", "Reajuste"]);
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar" }));
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar a medição" }));
    expect(screen.getByRole("dialog", { name: /^Cancelar .*23ª medição\?$/ })).toBeTruthy();
  });

  it("#925: no par com a medição recebida, o admin ainda recebe o reajuste em “Mais ações”; a base vai no Resumo em consórcio", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "protocolada", valor_protocolado_centavos: 50000 };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "recebida", recebida_em: "2026-11-20" }, REAJ],
      "/api/contratos/1/cabecalho": { obra: "Hospital", orgao: "SES", instrumento: "CT 1/2026", percentual_lotufo_bp: 4000 } });
    pagina();
    await abrirMenu();
    expect(itensDoMenu()).toContain("Registrar recebimento do reajuste");
    expect(itensDoMenu()).not.toContain("Registrar recebimento da medição");
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Resumo" })).getByText("Valores integrais do consórcio")).toBeTruthy());
  });

  it("#1023: com o boletim registrado (nota já protocolada), “Mais ações” abre a janela das âncoras do DocuSign", async () => {
    responder({ "/api/contratos/1/medicoes": [MEDICAO] });
    pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Preparar PDF para assinatura (DocuSign)" }));
    expect(await screen.findByRole("dialog", { name: "Preparar PDF para assinatura" })).toBeTruthy();
  });

  it("#925: “Mais ações” só tem as exceções, na ordem do protótipo; “Cancelar a medição” em vermelho, no fim", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista" }] });
    pagina();
    await abrirMenu();
    // a obra sem o passo Análise do órgão (esta) acha o boletim aqui; a baixa da prevista mora no cartão dela (passo 1)
    expect(itensDoMenu()).toEqual(["Corrigir o valor solicitado", "Registrar boletim", "Preparar PDF para assinatura (DocuSign)", "Marcar como medição final",
      "Registrar desistência", "Cancelar a medição"]);
    const cancelar = screen.getByRole("menuitem", { name: "Cancelar a medição" });
    expect(cancelar.className).toContain("k-lista-solta__item--perigo");
    expect(within(screen.getByRole("menu")).getByRole("separator")).toBeTruthy();
    fireEvent.click(cancelar);
    expect(screen.getByRole("dialog", { name: /^Cancelar .*23ª medição\?$/ })).toBeTruthy();
  });

  it("a prevista da obra com o passo Planilha e carta começa pela Nova medição: o boletim não está em “Mais ações”", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista", passos: [1, 2, 3, 4, 5, 6] }] });
    pagina();
    await abrirMenu();
    expect(itensDoMenu()).not.toContain("Registrar boletim");
    expect(itensDoMenu()).not.toContain("Dar baixa");
  });

  it("“Dar baixa” não está em “Mais ações”; com a baixa, a faixa diz a data e o motivo fica na dica", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista", baixa_em: "2026-11-10", baixa_motivo: "obra paralisada",
      baixa_por_nome: "Admin Exemplo" }] });
    pagina();
    await abrirMenu();
    expect(itensDoMenu()).not.toContain("Dar baixa");
    expect(selo()!.textContent).toBe("Baixa em 10/11/2026");
    expect(selo()!.closest(".k-dica")!.textContent).toContain("Motivo: obra paralisada");
    expect(faixa().querySelector(".k-apoio")!.textContent)
      .toBe("Baixa registrada em 10/11/2026 por Admin Exemplo · fora da Fila de Medições e da Início");
  });

  it("#925: sem o passo Análise do órgão, o boletim fica em “Mais ações” e abre a janela do boletim", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_enviada", com_envio_planilha: false }] });
    pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Registrar boletim" }));
    const janela = screen.getByRole("dialog", { name: "Registrar boletim" });
    expect(within(janela).getByText("Hospital · 23ª medição")).toBeTruthy();
    expect(within(janela).getByRole("form", { name: "Registrar boletim" })).toBeTruthy();
  });

  it("#660: a barra só tem os passos que o servidor diz que a obra tem, e o passo ausente não é o da vez", async () => {
    // obra com `passos_medicao: [espelhos, notas, pagamento]` no cadastro; a nota emitida já está no pagamento
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", nota_emitida_em: "2026-10-02", passos: [3, 4, 6] }] });
    pagina();
    await painel("Pagamento");
    expect(nomesDasAbas()).toEqual(["Espelhos", "Notas", "Pagamento"]);
    expect(daVez()).toBe("Pagamento");
    expect(document.getElementById("passo-6")).not.toBeNull();
    expect(document.getElementById("passo-5")).toBeNull();
  });

  it("#660: os passos do servidor valem mesmo onde a conta antiga da tela daria outros", async () => {
    // execução com a planilha enviada num órgão que a recebe: a tela sozinha mostraria os seis passos
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado", planilha_enviada_em: "2026-11-05",
      com_envio_planilha: true, passos: [3, 4, 5, 6] }] });
    pagina();
    await screen.findByRole("tablist", { name: "Passos da medição" });
    expect(nomesDasAbas()).toEqual(["Espelhos", "Notas", "Envio da nota", "Pagamento"]);
  });

  it("quem só consulta não vê “Mais ações”", async () => {
    responder();
    pagina("diretoria");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull();
  });

  it("o envio só começado, sem reserva, não é envio retido", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }],
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_COMECADO, envio_reservado_em: null }], contadores: {} } });
    pagina();
    await abrirMenu();
    await waitFor(() => expect(leituras("/api/notas/a-enviar").length).toBeGreaterThan(0));
    expect(screen.queryByRole("menuitem", { name: "Liberar o envio retido" })).toBeNull();
    expect(avisos()).toBeNull();
  });

  it("o envio retido avisa no alto e se libera pelo aviso ou por “Mais ações”, na janela de liberação", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }],
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_COMECADO, envio_reservado_em: "2026-10-16 14:05:00" }], contadores: {} } });
    pagina();
    const aviso = await waitFor(() => { const a = avisoCom(/foi iniciado/); expect(a).toBeTruthy(); return a; });
    expect(aviso.getAttribute("role")).toBe("alert");
    expect(aviso.textContent).toContain("O envio do e-mail ao órgão foi iniciado às 10:05 e não foi concluído.");
    fireEvent.click(within(aviso).getByRole("button", { name: "Liberar o envio" }));
    const janela = screen.getByRole("dialog", { name: "Liberar o envio retido" });
    expect(within(janela).getByRole("button", { name: "Liberar envio" })).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar" }));
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Liberar o envio retido" }));
    expect(screen.getByRole("dialog", { name: "Liberar o envio retido" })).toBeTruthy();
  });

  it("o e-mail da nota que saiu e ficou sem o registro final se conclui pelo aviso ou por “Mais ações”", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }],
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_COMECADO, envio_reservado_em: "2026-10-16 14:05:00", envio_ja_saiu: "Este e-mail já saiu em 12/11 às 10:05, pela conta engenharia@exemplo.com.br, com o assunto “Nota fiscal”. Não envie de novo: conclua o registro do envio." }], contadores: {} } });
    pagina();
    const aviso = await waitFor(() => { const a = avisoCom(/Este e-mail já saiu/); expect(a).toBeTruthy(); return a; });
    fireEvent.click(within(aviso).getByRole("button", { name: "Concluir registro" }));
    const janela = screen.getByRole("dialog", { name: "Concluir o registro do envio" });
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar" }));
    await abrirMenu();
    expect(screen.queryByRole("menuitem", { name: "Liberar o envio retido" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Concluir o registro do envio" })).toBeTruthy();
  });
});

// O servidor e' um processo so': o que o desenho nao usa espera o primeiro desenho, e nada se pede em dobro.
describe("Página da medição: a ordem das leituras na abertura", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); zerarPedidos(); });
  const pedidas = () => api.mock.calls.map(c => c[0] as string).sort();
  const DO_DESENHO = ["/api/contratos/1/cabecalho", "/api/contratos/1/espelho", "/api/contratos/1/medicoes", "/api/medicoes/5",
    "/api/medicoes/5/par", "/api/medicoes/andamento?contrato_id=1", "/api/notas/a-enviar"];
  const RESPOSTAS = "/api/medicoes/5/respostas-orgao";                 // na obra sem a Analise, elas ficam no passo aberto
  const DEPOIS = ["/api/contratos/1/protocolos?medicao=5", "/api/inicio", "/api/medicoes/lista", "/api/siga?obra=1"];
  /** chegam a sair exatamente estes, e nenhum em dobro logo depois */
  async function saemSo(urls: string[]) {
    await waitFor(() => expect(pedidas()).toEqual([...urls].sort()));
    await new Promise(r => setTimeout(r, 30));
    expect(pedidas()).toEqual([...urls].sort());
  }

  it("no primeiro instante, antes de qualquer resposta, sai exatamente o que o desenho usa", async () => {
    api.mockImplementation(() => new Promise(() => {}));
    pagina();
    expect(pedidas()).toEqual(DO_DESENHO);
    // o navegador abre seis conexoes por vez: o setimo espera, e tem de ser o que o desenho dispensa
    expect(api.mock.lastCall![0]).toBe("/api/contratos/1/cabecalho");
  });

  it("enquanto a lista da obra não chega, nada mais sai, mesmo com o resto respondido", async () => {
    responder();
    trocar("/api/contratos/1/medicoes", () => new Promise(() => {}));
    pagina();
    await new Promise(r => setTimeout(r, 30));
    expect(pedidas()).toEqual(DO_DESENHO);
  });

  it("depois do primeiro desenho saem os envios da obra, a Fila, os avisos e o SIGA, uma vez cada", async () => {
    responder();
    pagina();
    await painel("Pagamento");
    await saemSo([...DO_DESENHO, ...DEPOIS, RESPOSTAS]);
  });

  it("o que só completa a página espera o passo aberto acabar de ler o dele, e no máximo meio segundo", async () => {
    responder();
    pedidoComecou();                                                   // a leitura do passo, no ar
    const { unmount } = pagina();
    await painel("Pagamento");
    await new Promise(r => setTimeout(r, 60));
    expect(pedidas()).toEqual([...DO_DESENHO, RESPOSTAS].sort());
    pedidoAcabou();
    await saemSo([...DO_DESENHO, ...DEPOIS, RESPOSTAS]);
    unmount();
    api.mockClear();
    pedidoComecou();                                                   // e a que nao volta nao segura a pagina
    const antes = performance.now();
    pagina();
    await waitFor(() => expect(leituras("/api/medicoes/lista")).toHaveLength(1), { timeout: 2000 });
    expect(performance.now() - antes).toBeGreaterThan(400);
  });

  it("na Análise, a página e o passo dividem a leitura do SIGA e a do detalhe, já no desenho", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    pagina();
    pedidoComecou();
    await painel("Análise do órgão");
    await saemSo([...DO_DESENHO, "/api/medicoes/5/respostas-orgao", "/api/siga?obra=1"]);
    pedidoAcabou();
    await saemSo([...DO_DESENHO, ...DEPOIS, "/api/medicoes/5/respostas-orgao"]);
  });

  it("o SIGA que não responde aparece como falha na Análise; a quem não vê o SIGA, nada aparece", async () => {
    const naAnalise = { "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/medicoes/5": detalhePlanilha("planilha_enviada") };
    responder(naAnalise);
    trocar("/api/siga?obra=1", () => { throw new ApiErro(500, "Servidor indisponível"); });
    pagina();
    expect(await within(await painel("Análise do órgão")).findByText("Não foi possível ler o SIGA agora.")).toBeTruthy();
    cleanup();
    responder(naAnalise);
    trocar("/api/siga?obra=1", () => { throw new ApiErro(403, "Permissão necessária: ver_siga"); });
    pagina();
    const corpo = await painel("Análise do órgão");
    await within(corpo).findByRole("button", { name: "Registrar boletim" });
    expect(within(corpo).queryByText("Localização do processo")).toBeNull();
  });

  it("o Envio da nota já feito, aberto pelo endereço, lê os envios da obra com o desenho; o nº gravado aparece ao chegar", async () => {
    irPara("passo-5");
    const registro = { id: 9, data: "2026-10-19", numero_oficio: "CT-301", numero_processo: null, origem: "sistema", protocolo_id: 9 };
    const enviado = { id: 9, etapa: "unico", etapa_rotulo: "Protocolo", situacao: "enviado", criado_em: "2026-10-18 10:00:00",
      enviado_em: "2026-10-19 10:00:00", enviado_por: "Engenharia", medicoes: [{ id: 5, titulo: "23ª Medição" }], pendencias: [],
      numero_orgao: "2026.10.004512", siga: null };
    let chegar = (_: unknown) => {};
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [registro] }] });
    trocar("/api/contratos/1/protocolos?medicao=5", () => new Promise(r => { chegar = r; }));
    pedidoComecou();                                                   // sem esperar a vez do que so' completa a pagina
    pagina();
    const corpo = await painel("Envio da nota");
    await saemSo([...DO_DESENHO, "/api/contratos/1/protocolos?medicao=5", RESPOSTAS, "/api/siga?obra=1"]);
    expect(within(corpo).getByPlaceholderText("Lendo…")).toBeTruthy();
    chegar({ ...LISTA, protocolos: [enviado] });
    await waitFor(() => expect(within(corpo).queryByDisplayValue("2026.10.004512") ?? within(corpo).queryByText("2026.10.004512")).not.toBeNull());
  });

  it("se a leitura dos envios da obra falha, o passo diz, e o campo do processo não se abre por cima do que ninguém viu", async () => {
    irPara("passo-5");
    const registro = { id: 9, data: "2026-10-19", numero_oficio: "CT-301", numero_processo: null, origem: "sistema", protocolo_id: 9 };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [registro] }] });
    trocar("/api/contratos/1/protocolos?medicao=5", () => Promise.reject(new ApiErro(500, "Falha simulada")));
    pagina();
    const corpo = await painel("Envio da nota");
    expect(await within(corpo).findByText("Não foi possível ler o envio e o processo no órgão.")).toBeTruthy();
    expect(within(corpo).queryByLabelText("Nº do processo no órgão")).toBeNull();
  });

  it("se a abertura falha, “Tentar novamente” relê também o envio da nota, e o passo dele abre", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", nota_emitida_em: "2026-10-02" }] });
    const servidor = api.getMockImplementation()!;
    api.mockImplementation(async () => { throw new ApiErro(401, "Sessão expirada: entre novamente para continuar."); });
    pagina();
    const tentar = await screen.findByRole("button", { name: "Tentar novamente" });
    api.mockImplementation(servidor);
    fireEvent.click(tentar);
    const corpo = await painel("Envio da nota");
    await new Promise(r => setTimeout(r, 30));
    expect(within(corpo).queryByText("Não foi possível ler o envio da nota.")).toBeNull();
    expect(within(corpo).queryByText(/Sessão expirada/)).toBeNull();
  });

  it("depois de um ato, o detalhe e o SIGA são lidos de novo, e não os da abertura", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"), "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    pagina();
    await painel("Análise do órgão");
    await waitFor(() => expect(leituras("/api/siga?obra=1")).toHaveLength(1));
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Marcar como medição final" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Marcar como medição final" }));
    await waitFor(() => expect(leituras("/api/medicoes/5")).toHaveLength(2));
    await waitFor(() => expect(leituras("/api/siga?obra=1")).toHaveLength(2));
  });
});

// Gravou, a pessoa segue: a janela fecha na confirmacao do servidor, e a pagina se rele por tras
describe("Página da medição: depois de gravar", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); frc.deVerdade = false; });
  const maisAcoes = () => screen.getByRole("button", { name: "Mais ações" });
  /** as leituras de `url` depois da primeira ficam presas; devolve quem as solta, na ordem em que sairam */
  function segurar(url: string) {
    const presas: { ok: (v: unknown) => void; nao: (e: Error) => void }[] = [];
    let n = 0;
    const base = api.getMockImplementation()!;
    api.mockImplementation(async (u: string, o?: RequestInit) => (u === url && !o && ++n > 1
      ? new Promise((ok, nao) => { presas.push({ ok, nao }); }) : base(u, o)));
    return presas;
  }
  async function marcarFinal() {
    await abrirMenu();
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menuitem"));      // o menu ja' com o foco
    fireEvent.click(screen.getByRole("menuitem", { name: "Marcar como medição final" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Marcar como medição final" }));
  }

  it("a janela fecha com a releitura ainda no ar, e os botões que gravam só voltam quando ela acaba", async () => {
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    await marcarFinal();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(presas).toHaveLength(1);
    // no lugar, com o foco de volta, sem abrir
    expect(maisAcoes().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(maisAcoes());
    fireEvent.click(maisAcoes());
    expect(screen.queryByRole("menu")).toBeNull();
    presas[0].ok([{ ...MEDICAO, final: 1 }]);
    expect(await screen.findByText("Medição final", { selector: "dt" })).toBeTruthy();
    await waitFor(() => expect(maisAcoes().getAttribute("aria-disabled")).toBeNull());
  });

  // o passo aberto seguia agindo sobre o valor de antes, que a janela, na frente, cobria ate' a releitura
  it("até o estado novo chegar, o passo aberto fica desligado e o valor de antes, marcado; o que completa a página não segura o passo", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes"), inicio = segurar("/api/inicio");
    pagina();
    const anexar = await screen.findByRole("button", { name: "Anexar nota (teste)" });
    const desligado = () => anexar.closest("fieldset[disabled]") !== null;
    const valores = () => faixa().querySelector(".k-total")!;
    await waitFor(() => expect(leituras("/api/inicio")).toHaveLength(1));
    expect(desligado()).toBe(false);
    await marcarFinal();
    await waitFor(() => expect(presas).toHaveLength(1));
    expect(desligado()).toBe(true);
    expect(valores().getAttribute("data-estado")).toBe("relendo");
    expect(valores().getAttribute("aria-busy")).toBe("true");
    expect(aba("Pagamento").closest("fieldset")).toBeNull();              // trocar de passo continua livre
    presas[0].ok([{ ...MEDICAO, valor_protocolado_centavos: 2000000 }]);
    await waitFor(() => expect(faixa().textContent).toMatch(/20\.000,00/));
    await waitFor(() => expect(desligado()).toBe(false));
    expect(valores().getAttribute("data-estado")).toBeNull();
    expect(inicio).toHaveLength(1);                                       // os avisos ainda no ar
  });

  it("o ato do próprio passo marca o valor de antes sem desligar o passo: dá para anexar a nota seguinte", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    const anexar = await screen.findByRole("button", { name: "Anexar nota (teste)" });
    fireEvent.click(anexar);
    await waitFor(() => expect(presas).toHaveLength(1));
    expect(faixa().querySelector(".k-total")!.getAttribute("data-estado")).toBe("relendo");
    expect(anexar.closest("fieldset[disabled]")).toBeNull();
    presas[0].ok([MEDICAO]);
    await waitFor(() => expect(faixa().querySelector(".k-total")!.getAttribute("data-estado")).toBeNull());
  });

  it("a releitura que falha religa o passo, com o aviso no alto", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    const anexar = await screen.findByRole("button", { name: "Anexar nota (teste)" });
    await marcarFinal();
    await waitFor(() => expect(anexar.closest("fieldset[disabled]")).not.toBeNull());
    presas[0].nao(new Error("caiu"));
    expect(await screen.findByText("Salvo, mas a página não foi recarregada.")).toBeTruthy();
    expect(anexar.closest("fieldset[disabled]")).toBeNull();
  });

  it("relê primeiro a medição, que diz o estado novo, e em seguida o que completa a página", async () => {
    const COMPLETA = ["/api/contratos/1/protocolos?medicao=5", "/api/inicio", "/api/medicoes/lista", "/api/siga?obra=1"];
    const vezes = (urls: string[]) => urls.map(u => leituras(u).length);
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    await waitFor(() => expect(vezes(COMPLETA)).toEqual([1, 1, 1, 1]));
    await marcarFinal();
    await waitFor(() => expect(presas).toHaveLength(1));
    await new Promise(r => setTimeout(r, 20));
    expect(vezes(["/api/medicoes/andamento?contrato_id=1", "/api/contratos/1/espelho", "/api/medicoes/5/par", "/api/notas/a-enviar"])).toEqual([2, 2, 2, 2]);
    expect(vezes(COMPLETA)).toEqual([1, 1, 1, 1]);
    presas[0].ok([MEDICAO]);
    await waitFor(() => expect(vezes(COMPLETA)).toEqual([2, 2, 2, 2]));
  });

  it("gravação recusada: a janela continua aberta, com o motivo, e a página passa a mostrar a medição de agora", async () => {
    responder();
    trocar("/api/medicoes/5/final", () => { throw new ApiErro(409, "A medição já é a final."); });
    pagina();
    await marcarFinal();
    const janela = await screen.findByRole("dialog");
    expect(await within(janela).findByText("A medição já é a final.")).toBeTruthy();
    await waitFor(() => expect(within(janela).getByRole("button", { name: "Marcar como medição final" }).getAttribute("aria-disabled")).toBeNull());
    await waitFor(() => expect(leituras("/api/contratos/1/medicoes")).toHaveLength(2));      // outra pessoa pode ter agido antes
    expect(within(janela).getByText("A medição já é a final.")).toBeTruthy();
  });

  it("a releitura que falha não reabre a janela: o alto avisa que a página não foi recarregada, e os botões voltam", async () => {
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    await marcarFinal();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Salvo, mas a página não foi recarregada.")).toBeNull();
    presas[0].nao(new Error("caiu"));
    expect(await screen.findByText("Salvo, mas a página não foi recarregada.")).toBeTruthy();
    await waitFor(() => expect(maisAcoes().getAttribute("aria-disabled")).toBeNull());
  });

  it("baixar a fatura do consórcio sem rede diz só que não há conexão: nada foi salvo", async () => {
    irPara("passo-4");
    frc.deVerdade = true;
    responder({ "/api/medicoes/5/frc": { disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, itens: [], sugerido: 3,
      frc: { numero: 3, data_geracao: "2026-10-09", gerada_em: "", gerada_por: null, bruto_centavos: 100, liquido_centavos: 90, desatualizada: false } } });
    render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={{ ...usuario, perfil: "diretoria" }} origem={null} /></ProvedorMensagens>);
    const baixar = await screen.findByRole("link", { name: "Baixar PDF" });
    const semRede = () => { throw new ApiErro(0, "Sem conexão com o servidor."); };
    api.mockImplementation(async () => semRede());
    baixarArquivo.mockImplementation(async () => semRede());
    fireEvent.click(baixar);
    expect((await screen.findByRole("alert")).textContent).toContain("Sem conexão com o servidor.");
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByText(/Salvo/)).toBeNull();
    expect(screen.queryByText(/não foi recarregada/)).toBeNull();
  });

  const NAO_RELEU = "A página não foi recarregada.";
  const flutuante = () => document.querySelector<HTMLElement>(".k-toast--alerta");
  it("a recusa que relê a página não gravou nada: se a releitura falha, o aviso não diz “Salvo”, nem depois de tentar de novo", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado" }] });
    const presas = segurar("/api/contratos/1/medicoes");
    render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
    await painel("Espelhos");
    fireEvent.click(await screen.findByRole("button", { name: "Registro recusado (teste)" }));
    await waitFor(() => expect(presas).toHaveLength(1));
    presas[0].nao(new Error("caiu"));
    await waitFor(() => expect(flutuante()?.textContent).toContain(NAO_RELEU));
    expect(screen.getAllByText(NAO_RELEU)).toHaveLength(2);                          // no alto e na mensagem flutuante
    fireEvent.click(within(flutuante()!).getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(presas).toHaveLength(2));
    presas[1].nao(new Error("caiu"));
    await waitFor(() => expect(screen.getAllByText(NAO_RELEU)).toHaveLength(2));
    fireEvent.click(within(document.querySelector<HTMLElement>(".k-aviso--alerta")!).getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(presas).toHaveLength(3));
    presas[2].nao(new Error("caiu"));
    await waitFor(() => expect(screen.getAllByText(NAO_RELEU)).toHaveLength(2));
    expect(screen.queryByText(/Salvo/)).toBeNull();
  });

  it("o ato que o servidor recusa numa janela também relê a página pelo mesmo caminho: se a releitura falha, o aviso não diz “Salvo”", async () => {
    responder();
    trocar("/api/medicoes/5/final", () => { throw new ApiErro(409, "A medição já é a final."); });
    const presas = segurar("/api/contratos/1/medicoes");
    paginaComMensagens();
    await marcarFinal();
    const janela = await screen.findByRole("dialog");
    await waitFor(() => expect(presas).toHaveLength(1));
    presas[0].nao(new Error("caiu"));
    await waitFor(() => expect(document.querySelector(".k-toast--alerta")?.textContent).toContain(NAO_RELEU));
    expect(within(janela).getByText("A medição já é a final.")).toBeTruthy();
    expect(screen.queryByText(/Salvo/)).toBeNull();
  });

  it("a resposta do faturamento que chega relê a página: se a releitura falha, o aviso não diz “Salvo”", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    await screen.findByRole("button", { name: "Anexar nota (teste)" });
    await waitFor(() => expect(leituras("/api/medicoes/5/respostas-orgao")).toHaveLength(1));
    window.dispatchEvent(new Event(EVENTO_RESPOSTAS_LIDAS));
    await waitFor(() => expect(presas).toHaveLength(2));       // a dos avisos do alto, que falha calada, e a da pagina
    for (const x of presas) x.nao(new Error("caiu"));
    expect(await screen.findByText(NAO_RELEU)).toBeTruthy();
    expect(screen.queryByText(/Salvo/)).toBeNull();
  });

  it("recarregada pelo aviso do alto, a mensagem do canto também sai: nenhum lugar diz que a página não foi recarregada", async () => {
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    paginaComMensagens();
    await marcarFinal();
    await waitFor(() => expect(presas).toHaveLength(1));
    presas[0].nao(new Error("caiu"));
    await waitFor(() => expect(screen.getAllByText(/não foi recarregada/)).toHaveLength(2));
    fireEvent.click(within(document.querySelector<HTMLElement>(".k-aviso--alerta")!).getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(presas).toHaveLength(2));
    presas[1].ok([MEDICAO]);
    await waitFor(() => expect(screen.queryByText(/não foi recarregada/)).toBeNull());
  });

  it("o aviso de página não recarregada fica quando o ato seguinte cai com a rede, ao lado do motivo dele", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    await waitFor(() => expect(presas).toHaveLength(1));
    presas[0].nao(new Error("caiu"));
    const AVISO = "Salvo, mas a página não foi recarregada.";
    expect(await screen.findByText(AVISO)).toBeTruthy();
    trocar("/api/medicoes/5/final", () => { throw new ApiErro(0, "Sem conexão com o servidor."); });
    await marcarFinal();
    expect(await within(screen.getByRole("dialog")).findByText("Sem conexão com o servidor.")).toBeTruthy();
    expect(screen.getByText(AVISO)).toBeTruthy();                       // a tela segue com o de antes
  });

  it("a releitura velha que chega depois da nova não desfaz a nova", async () => {
    irPara("passo-4");
    responder();
    const presas = segurar("/api/contratos/1/medicoes");
    pagina();
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    await waitFor(() => expect(presas).toHaveLength(1));
    await marcarFinal();                                                                      // outro ato, com a primeira no ar
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(presas).toHaveLength(2));
    presas[1].ok([{ ...MEDICAO, valor_protocolado_centavos: 2000000 }]);
    await waitFor(() => expect(faixa().textContent).toMatch(/20\.000,00/));
    presas[0].ok([{ ...MEDICAO, valor_protocolado_centavos: 1000000 }]);
    await new Promise(r => setTimeout(r, 20));
    expect(faixa().textContent).toMatch(/20\.000,00/);
  });

  // Boletim.tsx: registrar com "Sim, aceitar" grava o boletim e, em seguida, o aceite da diferenca
  it("o boletim com a diferença aceita grava duas vezes seguidas: vale a releitura da segunda, e só ela solta os botões", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista", valor_protocolado_centavos: 1234567 }] });
    const presas = segurar("/api/contratos/1/medicoes");
    apiForm.mockImplementation(async (url: string) => url.endsWith("/boletim/leitura")
      ? { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 1200001 } } : { id: 9 });
    pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Registrar boletim" }));
    const janela = screen.getByRole("dialog", { name: "Registrar boletim" });
    fireEvent.change(janela.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF-1.4"], "b.pdf", { type: "application/pdf" })] } });
    fireEvent.click(await within(janela).findByLabelText("Sim, aceitar"));
    fireEvent.change(within(janela).getByLabelText(/Motivo/), { target: { value: "Glosa do item 3.2 aceita" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api).toHaveBeenCalledWith("/api/medicoes/5/diferenca-aceita", expect.objectContaining({ method: "POST" }));
    await waitFor(() => expect(presas).toHaveLength(2));
    const lida = (aceita: boolean) => [{ ...MEDICAO, estado: "boletim_recebido", valor_protocolado_centavos: 1234567, valor_atestado_centavos: 1200001,
      boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1200001, atestado_em: "2026-08-10" }],
      diferenca_aceita: aceita ? { justificativa: "Glosa do item 3.2 aceita", em: "2026-08-10", por: "Admin" } : null }];
    presas[0].ok(lida(false));                       // a do boletim, de antes do aceite: nao vale, e nao solta os botoes
    await new Promise(r => setTimeout(r, 20));
    expect(maisAcoes().getAttribute("aria-disabled")).toBe("true");
    expect(faixa().textContent).not.toContain("não aceita");
    presas[1].ok(lida(true));
    await waitFor(() => expect(within(faixa()).getByText("aceita")).toBeTruthy());
    await waitFor(() => expect(maisAcoes().getAttribute("aria-disabled")).toBeNull());
  });
});

describe("Página da medição: a fila de origem", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  const linha = (contrato: number, id: number | null, medicao: string, ids: number[] = id ? [id] : []) => ({ contrato_id: contrato,
    obra: "Hospital", obra_numero: "082/2025", contratante: "SES", medicao_id: id, medicao_ids: ids, medicao, competencia: "2026-09" });
  const LISTA_MEDICOES = { limites: { dias_alerta: 10, dias_ruim: 20 }, grupos: [
    { com_quem: "lotufo", linhas: [linha(1, 4, "22ª medição"), linha(1, null, "prevista sem medição")] },
    { com_quem: "orgao", linhas: [linha(1, 5, "23ª medição e reajuste", [5, 6]), linha(2, 9, "3ª medição")] }] };

  it("“N de M · Fila” com a anterior e a próxima da lista de Medições, cada seta com o endereço dela", async () => {
    responder({ "/api/medicoes/lista": LISTA_MEDICOES });
    pagina();
    const fila = await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 3" });
    expect(fila.textContent).toContain("2 de 3 · Fila");
    expect(within(fila).getByRole("link", { name: "Anterior: 082/2025 · Hospital · 22ª medição" }).getAttribute("href")).toBe("/obras/1/medicoes/4");
    expect(within(fila).getByRole("link", { name: "Próxima: 082/2025 · Hospital · 3ª medição" }).getAttribute("href")).toBe("/obras/2/medicoes/9");
  });

  it("a página do reajuste acha a linha do par; na última da fila, a seta da próxima não leva a nada", async () => {
    irPara("passo-4", 9);
    responder({ "/api/medicoes/lista": LISTA_MEDICOES, "/api/contratos/1/medicoes": [{ ...MEDICAO, id: 9, numero: 3 }] });
    pagina("admin", 9);
    const fila = await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 3 de 3" });
    const proxima = within(fila).getByRole("button", { name: "Próxima: não há" });
    expect(proxima.getAttribute("aria-disabled")).toBe("true");
    expect(proxima.closest(".k-dica")!.textContent).toContain("Última da fila");
    cleanup();
    responder({ "/api/medicoes/lista": LISTA_MEDICOES,
      "/api/contratos/1/medicoes": [MEDICAO, { ...MEDICAO, id: 6, tipo: "reajuste" }] });
    pagina("admin", 6);
    expect(await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 3" })).toBeTruthy();
  });

  it("no par em que só o reajuste ficou na fila, a página aberta pela medição acha a linha do reajuste", async () => {
    const SO_REAJUSTE = { ...LISTA_MEDICOES, grupos: [LISTA_MEDICOES.grupos[0],
      { com_quem: "orgao", linhas: [linha(1, 6, "Reajuste da 23ª medição"), linha(2, 9, "3ª medição")] }] };
    responder({ "/api/medicoes/lista": SO_REAJUSTE,
      "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada" }, { ...MEDICAO, id: 6, tipo: "reajuste" }] });
    pagina();
    expect(await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 3" })).toBeTruthy();
  });

  it("o par em duas linhas da fila: a página aberta pela linha 2 diz “2 de N” e as setas pulam a outra metade", async () => {
    const DUAS = { ...LISTA_MEDICOES, grupos: [
      { com_quem: "lotufo", linhas: [linha(1, 4, "22ª medição"), linha(1, 5, "23ª medição")] },
      { com_quem: "orgao", linhas: [linha(1, 6, "Reajuste da 23ª medição"), linha(2, 9, "3ª medição")] }] };
    window.history.replaceState(null, "", "/obras/1/medicoes/6");
    responder({ "/api/medicoes/lista": DUAS, "/api/contratos/1/medicoes": [MEDICAO, { ...MEDICAO, id: 6, tipo: "reajuste" }] });
    pagina("admin", 6);
    const fila = await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 3 de 4" });
    expect(within(fila).getByRole("link", { name: "Anterior: 082/2025 · Hospital · 22ª medição" }).getAttribute("href")).toBe("/obras/1/medicoes/4");
    expect(within(fila).getByRole("link", { name: "Próxima: 082/2025 · Hospital · 3ª medição" }).getAttribute("href")).toBe("/obras/2/medicoes/9");
    cleanup();
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    responder({ "/api/medicoes/lista": DUAS, "/api/contratos/1/medicoes": [MEDICAO, { ...MEDICAO, id: 6, tipo: "reajuste" }] });
    pagina();
    const daMedicao = await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 4" });
    expect(within(daMedicao).getByRole("link", { name: "Próxima: 082/2025 · Hospital · 3ª medição" })).toBeTruthy();
  });

  it("depois de um ato a fila é lida de novo: a posição e as setas seguem a medição que mudou de grupo", async () => {
    let lista: unknown = LISTA_MEDICOES;
    const foraDeOrdem = { tipo: "medicao_fora_de_ordem", nivel: "atencao", publico: ["operacao"], contrato_id: 1, obra: "Hospital",
      dias: null, valor_centavos: null, mensagem: "23ª Medição: o período se sobrepõe ao da 22ª medição, que vai até 05/09/2026",
      destino: { tela: "contrato", id: 1, aba: "medicoes" }, data: null, sentido: null, medicao_id: 5 };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_gerada" }],
      "/api/medicoes/5": detalhePlanilha("planilha_gerada"), "/api/inicio": { avisos: [foraDeOrdem] } });
    trocar("/api/medicoes/lista", () => lista);
    pagina();
    await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 3" });
    lista = { ...LISTA_MEDICOES, grupos: [
      { com_quem: "lotufo", linhas: [linha(1, 5, "23ª medição e reajuste", [5, 6]), linha(1, 4, "22ª medição")] },
      { com_quem: "orgao", linhas: [linha(2, 9, "3ª medição")] }] };
    const caixa = (await screen.findByRole("link", { name: "Corrigir o período" })).closest(".k-aviso") as HTMLElement;
    fireEvent.click(within(caixa).getByRole("button", { name: "Confirmar período" }));
    const fila = await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 1 de 3" });
    expect(within(fila).getByRole("link", { name: "Próxima: 082/2025 · Hospital · 22ª medição" })).toBeTruthy();
  });

  it("fora da lista, ou com a leitura dela falhando, não há fila", async () => {
    responder({ "/api/medicoes/lista": { ...LISTA_MEDICOES, grupos: [LISTA_MEDICOES.grupos[0]] } });
    pagina();
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(leituras("/api/medicoes/lista").length).toBeGreaterThan(0));
    expect(screen.queryByRole("group", { name: /Fila de origem/ })).toBeNull();
    cleanup();
    responder();
    trocar("/api/medicoes/lista", () => { throw new Error("caiu"); });
    pagina();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("group", { name: /Fila de origem/ })).toBeNull();
  });

  // as setas chegam depois do desenho e, ate' 1366 px, abriam mais uma linha e empurravam a pagina 68 px
  const lugar = () => document.querySelector<HTMLElement>(".k-anterior-proxima[aria-hidden='true']");
  const aberta = (proximo_passo: string, com_quem = "orgao", id = 5) =>
    ({ "/api/medicoes/andamento?contrato_id=1": [{ id, proximo_passo, desde: "2026-11-05", com_quem, parada: null }] });

  it("o lugar das setas nasce guardado com a página, invisível, e elas entram nele quando a Fila chega", async () => {
    let chegar = (_: unknown) => {};
    responder(aberta("Espelhos", "lotufo"));
    trocar("/api/medicoes/lista", () => new Promise(r => { chegar = r; }));
    pagina();
    await screen.findByRole("region", { name: "Situação da medição" });
    expect(lugar()!.style.visibility).toBe("hidden");
    expect(lugar()!.querySelectorAll("a, button")).toHaveLength(0);
    await waitFor(() => expect(leituras("/api/medicoes/lista")).toHaveLength(1));
    chegar(LISTA_MEDICOES);
    expect(await screen.findByRole("group", { name: "Fila de origem: Medições › Fila, 2 de 3" })).toBeTruthy();
    expect(lugar()).toBeNull();
  });

  // o nome comprido, chegando com o cabecalho depois do desenho, abria outra linha no caminho e empurrava a pagina 26 px
  it("o nome da obra já está no caminho no primeiro desenho, sem esperar o cabeçalho", async () => {
    responder({ "/api/medicoes/andamento?contrato_id=1": [{ id: 5, obra: "082/2025 · Hospital", proximo_passo: "Notas", desde: "2026-11-05" }] });
    trocar("/api/contratos/1/cabecalho", () => new Promise(() => {}));
    pagina();
    await screen.findByRole("region", { name: "Situação da medição" });
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(caminho).getByRole("link", { name: "082/2025 · Hospital" }).getAttribute("href")).toBe("/obras/1/medicoes");
  });

  it("se a leitura da Fila falha, ou a medição não está nela, o lugar some", async () => {
    for (const falha of [true, false]) {
      let acabar = () => {};
      responder(aberta("Espelhos", "lotufo"));
      trocar("/api/medicoes/lista", () => new Promise((ok, nao) => {
        acabar = () => (falha ? nao(new Error("caiu")) : ok({ ...LISTA_MEDICOES, grupos: [LISTA_MEDICOES.grupos[0]] }));
      }));
      pagina();
      await waitFor(() => expect(leituras("/api/medicoes/lista")).toHaveLength(1));
      expect(lugar()).not.toBeNull();
      acabar();
      await waitFor(() => expect(lugar()).toBeNull());
      expect(screen.queryByRole("group", { name: /Fila de origem/ })).toBeNull();
      cleanup();
      api.mockReset();
    }
  });

  it("só guarda o lugar de quem está na Fila: a que espera o pagamento não, salvo com pedido do órgão; a outra metade do par conta", async () => {
    const guarda = async (extra: Record<string, unknown>) => {
      responder(extra);
      trocar("/api/medicoes/lista", () => new Promise(() => {}));
      pagina();
      await screen.findByRole("region", { name: "Situação da medição" });
      const sim = lugar() !== null;
      cleanup();
      return sim;
    };
    expect(await guarda({})).toBe(false);                                 // recebida, cancelada ou prevista: fora do andamento
    expect(await guarda(aberta("Pagamento"))).toBe(false);
    expect(await guarda(aberta("Pagamento", "lotufo"))).toBe(true);
    expect(await guarda(aberta("Notas", "faturamento", 6))).toBe(false);  // outra medicao da obra
    expect(await guarda({ ...aberta("Notas", "faturamento", 6),
      "/api/contratos/1/medicoes": [MEDICAO, { ...MEDICAO, id: 6, tipo: "reajuste" }] })).toBe(true);
  });
});

describe("Página da medição: a faixa da situação", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  const andamento = (dias: number | null, com_quem = "orgao", hoje = false) =>
    ({ "/api/medicoes/andamento?contrato_id=1": [{ id: 5, proximo_passo: "x", desde: "2026-11-05", com_quem, parada: { dias_uteis: dias, desde: "2026-11-05", hoje } }] });
  const ENVIADA = { "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"),
    "/api/medicoes/5": detalhePlanilha("planilha_enviada") };

  it("#925: a faixa diz o passo, com quem e há quanto tempo, desde quando, a posição e o próximo passo", async () => {
    responder({ ...ENVIADA, ...andamento(12) });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando o órgão há 12 dias úteis, atenção: de 10 a 19 dias úteis"));
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Análise do órgão");
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Desde 05/11/2026 (o envio da planilha ao órgão) · Passo 2 de 5 · próximo: Espelhos");
    expect(selo()!.closest(".k-dica")!.textContent).toContain("Conta em dias úteis desde o envio da planilha ao órgão.");
    // a decisão do boletim fica no painel do passo, não na faixa
    expect(within(faixa()).queryByRole("button", { name: /boletim/ })).toBeNull();
  });

  it("o selo segue a lista de Medições: sem cor até 9 dias úteis, âmbar de 10 a 19, vermelho de 20 em diante; “desde hoje” só no dia do evento", async () => {
    const casos: [number, string, string, boolean?][] = [[9, "neutro", "Aguardando o órgão há 9 dias úteis"],
      [10, "alerta", "Aguardando o órgão há 10 dias úteis, atenção: de 10 a 19 dias úteis"],
      [20, "ruim", "Aguardando o órgão há 20 dias úteis, atrasada: 20 dias úteis ou mais"],
      [0, "neutro", "Aguardando o órgão desde hoje", true],
      [0, "neutro", "Aguardando o órgão há menos de 1 dia útil"]];       // o evento do sabado, lido na segunda
    for (const [dias, tom, texto, hoje] of casos) {
      responder({ ...ENVIADA, ...andamento(dias, "orgao", hoje) });
      pagina();
      await waitFor(() => expect(selo()?.textContent).toBe(texto));
      expect(selo()!.className).toContain(`k-selo--${tom}`);
      expect(faixa().textContent!.includes("Desde 05/11/2026")).toBe(!hoje);
      cleanup();
    }
  });

  it.each([
    ["na medição", [[1000000, 999998]], null],
    ["em cada metade da medição + reajuste", [[1000000, 999995], [200000, 200004]], null],
    ["com seis centavos já é diferença", [[1000000, 999994]], "−R$ 0,06"],
    ["com uma metade cortada, só o corte dela", [[1000000, 999998], [200000, 190000]], "−R$ 100,00"],
  ])("até 5 centavos por medição é arredondamento do órgão e não vira diferença: %s", async (_, valores, diferenca) => {
    const medicoes = (valores as number[][]).map(([pedido, aprovado], i) => ({ ...MEDICAO, id: i ? 555 : 5, tipo: i ? "reajuste" : "execucao",
      estado: "boletim_recebido", valor_protocolado_centavos: pedido, valor_atestado_centavos: aprovado,
      boletins: [{ id: 90 + i, tem_arquivo: true, valor_centavos: aprovado, atestado_em: "2026-11-05" }] }));
    responder({ ...andamento(3, "lotufo"), "/api/contratos/1/medicoes": medicoes });
    pagina();
    await waitFor(() => expect(faixa().querySelector(".k-total")!.textContent).toContain("Aprovado"));
    const linha = faixa().querySelector(".k-total__diferenca")?.textContent?.replace(/\s/g, " ") ?? null;
    if (diferenca === null) expect(linha).toBeNull();
    else expect(linha).toContain(diferenca);
    expect(document.body.textContent!.includes("não aceita")).toBe(diferenca !== null);
  });

  it.each([["até 5 centavos", -1003, null], ["com 6 centavos", -1007, "−R$ 0,06"]] as const)(
    "o arredondamento vale para o desconto do reajuste, lido com o sinal, e não pelo aprovado gravado sem ele: %s", async (_, descontado, diferenca) => {
      const dela = { ...MEDICAO, estado: "espelho_gerado", valor_protocolado_centavos: 100001, valor_atestado_centavos: 100003, aprovado_com_sinal_centavos: 100003,
        boletins: [{ id: 9, valor_centavos: 100003, atestado_em: "2026-10-01", tem_arquivo: true }] };
      responder({ ...andamento(3, "lotufo"), "/api/contratos/1/medicoes": [dela, { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_gerado",
        valor_protocolado_centavos: -1001, valor_atestado_centavos: 1001, aprovado_com_sinal_centavos: descontado }] });
      pagina();
      await waitFor(() => expect(faixa().querySelector(".k-total")!.textContent).toContain("Aprovado"));
      const linha = faixa().querySelector(".k-total__diferenca")?.textContent?.replace(/\s/g, " ") ?? null;
      if (diferenca === null) expect(linha).toBeNull();
      else expect(linha).toContain(diferenca);
      expect(within(faixa()).queryByText("não aceita")).toBeNull();      // o desconto nao tem boletim a aceitar
    });

  it("os limites do selo vêm do servidor, com a lista de Medições", async () => {
    responder({ ...ENVIADA, ...andamento(6), "/api/medicoes/lista": { limites: { dias_alerta: 5, dias_ruim: 8 }, grupos: [] } });
    pagina();
    await waitFor(() => expect(selo()?.className).toContain("k-selo--alerta"));
    expect(selo()!.textContent).toBe("Aguardando o órgão há 6 dias úteis, atenção: de 5 a 7 dias úteis");
  });

  it("no Pagamento o selo fica sem cor, e a faixa diz quando a nota foi enviada", async () => {
    responder({ ...andamento(25), "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [{ id: 9, data: "2026-10-10", numero_oficio: null,
      numero_processo: null, origem: "manual", protocolo_id: null }] }] });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando o órgão há 25 dias úteis"));
    expect(selo()!.className).toContain("k-selo--neutro");
    expect(selo()!.closest(".k-dica")!.textContent).toContain("No Pagamento, o selo fica sem cor.");
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Pagamento");
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Nota enviada em 10/10/2026");
  });

  it("com a Lotufo e com o faturamento, o selo diz com quem", async () => {
    responder({ ...andamento(3, "lotufo"), "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado" }] });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando a Lotufo há 3 dias úteis"));
    cleanup();
    responder({ ...andamento(1, "faturamento"), "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado" }] });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando o faturamento há 1 dia útil"));
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Desde 05/11/2026 (o envio do espelho ao faturamento) · Passo 2 de 3 · próximo: Envio da nota");
  });

  // #1079 (A26): o espelho feito (pelo sistema, "sem boletim" ou por fora) e' o marco, e nao o boletim que nem existe
  it("com a Lotufo e o espelho já gerado, o “desde” nomeia o espelho, e não o registro do boletim", async () => {
    responder({ ...andamento(3, "lotufo"), "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado" }] });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando a Lotufo há 3 dias úteis"));
    expect(faixa().querySelector(".k-apoio")!.textContent).toContain("Desde 05/11/2026 (o espelho gerado)");
    expect(faixa().querySelector(".k-apoio")!.textContent).not.toContain("boletim");
  });

  it.each([
    ["na planilha por enviar, o registro dela", "planilha_gerada", [1, 2, 3, 4, 5, 6], "lotufo", "o registro da planilha"],
    ["no boletim da obra sem planilha a enviar, o registro da planilha", "planilha_gerada", [2, 3, 4, 5, 6], "lotufo", "o registro da planilha"],
    ["com o pedido do órgão aberto na análise, o envio ao órgão", "planilha_enviada", [1, 2, 3, 4, 5, 6], "lotufo", "o envio da planilha ao órgão"],
    ["na obra que não envia a nota, a emissão dela", "nota_emitida", [3, 4, 6], "orgao", "a emissão da nota"],
  ])("o “desde” diz o evento de onde os dias contam: %s", async (_, estado, passos, quem, evento) => {
    responder({ ...andamento(3, quem as string), "/api/contratos/1/espelho": ATIVA, "/api/medicoes/5": detalhePlanilha(estado as string),
      "/api/contratos/1/medicoes": [{ ...MEDICAO, estado, passos }] });
    pagina();
    await waitFor(() => expect(selo()?.closest(".k-dica")?.textContent).toContain(`Conta em dias úteis desde ${evento}.`));
  });

  it("a revisão registrada e não enviada: o “desde” é o registro da revisão, na faixa e na dica do selo", async () => {
    const d = detalhePlanilha("planilha_enviada");
    responder({ ...ENVIADA, ...andamento(4, "lotufo"), "/api/medicoes/5": { ...d, planilhas: [...d.planilhas, { ...d.planilhas[0], versao: 2 }] } });
    pagina();
    await waitFor(() => expect(faixa().querySelector(".k-apoio")!.textContent).toContain("Desde 05/11/2026 (o registro da revisão)"));
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Planilha e carta");
    expect(selo()!.closest(".k-dica")!.textContent).toContain("Conta em dias úteis desde o registro da revisão.");
  });

  it("o reajuste com planilha própria e revisão por enviar abre no passo Planilha e carta, como na Fila", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/medicoes/5": detalhePlanilha("planilha_enviada"),
      "/api/contratos/1/medicoes": [{ ...MEDICAO, tipo: "reajuste", estado: "planilha_enviada", passos: [1, 2, 3, 4, 5, 6] }],
      "/api/medicoes/andamento?contrato_id=1": [{ id: 5, proximo_passo: "Planilha e carta", passo: { numero: 1, nome: "Planilha e carta" },
        desde: "2026-11-05", com_quem: "lotufo", parada: { dias_uteis: 4, desde: "2026-11-05" } }] });
    pagina();
    await waitFor(() => expect(selo()?.textContent).toBe("Aguardando a Lotufo há 4 dias úteis"));
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Planilha e carta");
    expect(faixa().querySelector(".k-apoio")!.textContent).toContain("(o registro da revisão)");
  });

  it("a nota que espera o “Validar”: o “desde” é a chegada dela; sem nota por validar, o do estado", async () => {
    const comNota = (nota_a_validar: boolean) => ({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", notas_a_validar: nota_a_validar ? 1 : 0 }],
      "/api/medicoes/andamento?contrato_id=1": [{ id: 5, proximo_passo: "x", desde: "2026-11-05", com_quem: "lotufo", nota_a_validar,
        parada: { dias_uteis: 4, desde: "2026-11-05" } }] });
    responder(comNota(true));
    pagina();
    await waitFor(() => expect(faixa().querySelector(".k-apoio")!.textContent).toContain("Desde 05/11/2026 (a chegada da nota)"));
    expect(selo()!.closest(".k-dica")!.textContent).toContain("Conta em dias úteis desde a chegada da nota.");
    cleanup();
    responder(comNota(false));      // com a Lotufo por outro motivo (o pedido do órgão aberto)
    pagina();
    await waitFor(() => expect(faixa().querySelector(".k-apoio")!.textContent).toContain("Desde 05/11/2026 (o espelho enviado ao faturamento)"));
  });

  it.each([false, true])("distingue aprovação zero de pagamento, com reajuste previsto de zero: %s", async comPar => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "recebida", encerrada_por_zero: true,
      valor_atestado_centavos: 0, recebida_em: "2026-11-20", passos: [2, 3, 4, 5, 6] },
      ...(comPar ? [{ ...MEDICAO, id: 555, tipo: "reajuste", estado: "prevista", valor_protocolado_centavos: 0 }] : [])] });
    pagina();
    const pagamento = await painel("Pagamento");
    expect(faixa().textContent).toContain("Encerrada sem valor");
    expect(faixa().textContent).not.toContain("Recebida");
    expect(pagamento.textContent).toContain("sem cobrança");
    expect(screen.queryByText("Recebida")).toBeNull();
    for (const nome of ["Espelhos", "Notas", "Envio da nota", "Pagamento"]) {
      const aba = screen.getByRole("tab", { name: `${nome}, não se aplica` });
      expect(aba.querySelector(".k-passos__visto")).toBeNull();
    }
  });

  it("a recebida diz “Recebida” e o dia; a cancelada, o selo do estado", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "recebida", recebida_em: "2026-11-20" }] });
    pagina();
    await painel("Pagamento");
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Recebida");
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Recebida em 20/11/2026");
    cleanup();
    // a cancelada: o passo onde parou (o primeiro sem data), o selo e "Cancelada no passo X" (protótipo)
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "cancelada", passos: [2, 3, 4, 5, 6], atestado_em: "2026-10-01" }] });
    pagina();
    await screen.findByRole("tablist", { name: "Passos da medição" });
    expect(selo()!.textContent).toBe("Cancelada");
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Espelhos");
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Cancelada no passo Espelhos");
    cleanup();
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "desistida", passos: [2, 3, 4, 5, 6] }] });
    pagina();
    await screen.findByRole("tablist", { name: "Passos da medição" });
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Análise do órgão");
    expect(faixa().querySelector(".k-apoio")!.textContent).toBe("Desistida no passo Análise do órgão");
  });
});

describe("Página da medição: os avisos", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  it("#359: o aprovado mudou depois do espelho avisa, sem dizer glosa, e leva ao espelho", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", espelho_desatualizado: "aprovado_mudou" }] });
    const { container } = pagina();
    const link = await screen.findByRole("link", { name: "Gerar o espelho de novo" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-3");
    expect(textosDosAvisos()).toEqual(["O aprovado mudou depois do espelho."]);
    expect(container.textContent).not.toMatch(/glosa/i);
  });

  it("#359: o link do aviso abre o espelho mesmo com a âncora #espelho já na página", async () => {
    irPara("espelho");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", espelho_desatualizado: "aprovado_mudou" }] });
    pagina();
    await painel("Espelhos");
    fireEvent.click(aba("Notas"));
    await painel("Notas");
    fireEvent.click(screen.getByRole("link", { name: "Gerar o espelho de novo" }));
    expect(await painel("Espelhos")).toBeTruthy();
  });

  it("#359: na nota emitida o aviso fica e leva às notas, sem pedir o espelho", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", espelho_desatualizado: "nota_emitida" }] });
    pagina();
    const link = await screen.findByRole("link", { name: "Ver as notas" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-4");
    expect(textosDosAvisos()).toEqual(["O aprovado mudou depois do espelho e a nota já foi emitida."]);
    expect(screen.queryByRole("link", { name: "Gerar o espelho de novo" })).toBeNull();
  });

  it("#359: o espelho antigo que não se confere não diz que o aprovado mudou", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", espelho_desatualizado: "nao_conferido" }] });
    pagina();
    await screen.findByRole("link", { name: "Gerar o espelho de novo" });
    expect(textosDosAvisos()).toEqual(["Não foi possível conferir o valor do espelho antigo."]);
  });

  it("#359: no par, um aviso por medição: a nota emitida da execução não esconde o “gerar de novo” do reajuste", async () => {
    const EXE = { ...MEDICAO, estado: "nota_emitida", espelho_desatualizado: "nota_emitida" };
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_enviado", espelho_desatualizado: "aprovado_mudou" };
    responder({ "/api/contratos/1/medicoes": [EXE, REAJ] });
    pagina();
    await screen.findByRole("link", { name: "Gerar o espelho de novo" });
    expect(textosDosAvisos()).toEqual(["23ª Medição: o aprovado mudou depois do espelho e a nota já foi emitida.",
      "Reajuste da 23ª Medição: o aprovado mudou depois do espelho."]);
    expect(within(avisoCom(/^Reajuste/)).getByRole("link", { name: "Gerar o espelho de novo" })).toBeTruthy();
    expect(within(avisoCom(/^23ª/)).getByRole("link", { name: "Ver as notas" })).toBeTruthy();
  });

  it("#286: no par, a mesma frase da capa do SMO aparece uma vez só; a de uma medição leva o título dela", async () => {
    const comum = "Fim da execução: capa do SMO diz 31/03/2028, cadastro diz 31/12/2027";
    const so = "Acumulado do reajustamento até a 23ª medição: capa do SMO diz R$ 1,00, soma das medições diz R$ 2,00";
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, capa_divergencias: [comum] },
      { ...MEDICAO, id: 6, tipo: "reajuste", capa_divergencias: [comum, so] }] });
    pagina();
    await waitFor(() => expect(textosDosAvisos()).toEqual([comum, `Reajuste da 23ª Medição: ${so}`]));
  });

  // #712 (docs/adr/0008): a pendencia sem data da medicao aparece aqui, e nao so' na lista do administrador
  const pendencia = (tipo: string, mensagem: string, extra: Record<string, unknown> = {}) => ({ tipo, nivel: "acao",
    publico: ["operacao"], contrato_id: 1, obra: "Hospital", dias: null, valor_centavos: null, mensagem,
    destino: { tela: "contrato", id: 1, aba: "notas" }, data: null, sentido: null, medicao_id: 5, ...extra });

  it("#712: a nota excluída no RM avisa na página da medição e leva ao passo Notas, para anexar a nota nova", async () => {
    responder({ "/api/inicio": { avisos: [pendencia("nota_cancelada_rm", "nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada")] } });
    pagina();
    const link = await screen.findByRole("link", { name: "Anexar o PDF da nota nova" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-4");
    expect(textosDosAvisos()).toEqual(["Nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada."]);
    fireEvent.click(link);
    expect(await painel("Notas")).toBeTruthy();
  });

  it("#712: a nota maior que a medição avisa como crítico depois do protocolo", async () => {
    responder({ "/api/inicio": { avisos: [pendencia("nota_acima_da_medicao", "nota 102 de R$ 20,00 é maior que a medição (R$ 10,00)",
      { nivel: "critico" })] } });
    pagina();
    const link = await screen.findByRole("link", { name: "Ver as notas" });
    const caixa = link.closest(".k-aviso")!;
    expect(caixa.className).toContain("k-aviso--ruim");
    expect(caixa.getAttribute("role")).toBe("alert");
    expect(textosDosAvisos()).toEqual(["Nota 102 de R$ 20,00 é maior que a medição (R$ 10,00)."]);
  });

  it("as notas pagas que não cobrem a medição avisam como crítico e levam a anexar a nota que falta", async () => {
    responder({ "/api/inicio": { avisos: [pendencia("notas_pagas_nao_cobrem", "notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00)",
      { nivel: "critico" })] } });
    pagina();
    const link = await screen.findByRole("link", { name: "Anexar o PDF da nota que falta" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-4");
    expect(link.closest(".k-aviso")!.className).toContain("k-aviso--ruim");
    expect(textosDosAvisos()).toEqual(["Notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00)."]);
  });

  it("a nota do PDF que está no RM ligada a outra medição avisa onde ela está e leva às notas", async () => {
    responder({ "/api/inicio": { avisos: [pendencia("nota_fora_da_medicao", "nota 101 já está no RM, ligada à 6ª Medição: "
      + "se é desta medição, o administrador desfaz o vínculo lá", { nivel: "critico" })] } });
    pagina();
    const link = await screen.findByRole("link", { name: "Ver as notas" });
    expect(link.closest(".k-aviso")!.className).toContain("k-aviso--ruim");
    expect(textosDosAvisos()).toEqual(["Nota 101 já está no RM, ligada à 6ª Medição: se é desta medição, o administrador desfaz o vínculo lá."]);
  });

  it("a diretoria lê os avisos de nota e de espelho com “Ver as notas” e “Ver o passo”, sem anexar nem gerar", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, espelho_desatualizado: "aprovado_mudou" }],
      "/api/inicio": { avisos: [pendencia("nota_cancelada_rm", "nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada"),
        pendencia("notas_pagas_nao_cobrem", "notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00)")] } });
    pagina("diretoria");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Ver as notas" })).toHaveLength(2));
    expect(screen.getByRole("link", { name: "Ver o passo" }).getAttribute("href")).toBe("/obras/1/medicoes/5#passo-3");
    expect(screen.queryByRole("link", { name: /Anexar o PDF|Gerar o espelho/ })).toBeNull();
  });

  const ACIMA = pendencia("nota_acima_da_medicao", "nota 102 de R$ 20,00 é maior que a medição (R$ 10,00)", { nivel: "critico" });
  const acimaDe = (medicaoId: number) => ({ medicao_id: medicaoId, nota_id: 7, numero: 102, alocado_centavos: 2000, medicao_centavos: 1000 });
  // a caixa dos avisos do alto e a da conferencia do passo Envio da nota
  const caixasAcima = () => [...document.querySelectorAll(".k-aviso__texto")].filter(x => /é maior que a medição/.test(x.textContent ?? ""));

  it("#712: com o passo Envio da nota mostrando a nota maior que a medição, o aviso do alto não se repete", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }], "/api/inicio": { avisos: [ACIMA] },
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_COMECADO, envio_reservado_em: null, acima_da_medicao: [acimaDe(5)] }], contadores: {} } });
    pagina();
    await waitFor(() => expect(caixasAcima()).toHaveLength(1));
    await waitFor(() => expect(leituras("/api/inicio").length).toBeGreaterThan(0));
    await new Promise(r => setTimeout(r, 0));
    expect(caixasAcima()).toHaveLength(1);
    expect(avisos()).toBeNull();
  });

  it("#712: com o passo Envio da nota aberto e a medição fora dos envios (obra sem órgão), o aviso do alto aparece", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }], "/api/inicio": { avisos: [ACIMA] } });
    pagina();
    await painel("Envio da nota");
    await screen.findByRole("link", { name: "Ver as notas" });
    expect(textosDosAvisos()).toEqual(["Nota 102 de R$ 20,00 é maior que a medição (R$ 10,00)."]);
  });

  it("#712: com a leitura dos envios falhando, o aviso do alto aparece", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }], "/api/inicio": { avisos: [ACIMA] } });
    trocar("/api/notas/a-enviar", () => { throw new Error("falhou"); });
    pagina();
    expect(await screen.findByRole("link", { name: "Ver as notas" })).toBeTruthy();
    expect(caixasAcima()).toHaveLength(1);
  });

  it("#712: no par, a nota maior que a medição da metade fora dos envios aparece no alto, com o título dela", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_enviado" };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }, REAJ],
      "/api/inicio": { avisos: [ACIMA, { ...ACIMA, medicao_id: 6, mensagem: "nota 103 de R$ 30,00 é maior que a medição (R$ 10,00)" }] },
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_COMECADO, envio_reservado_em: null, acima_da_medicao: [acimaDe(5)] }], contadores: {} } });
    pagina();
    await screen.findByRole("link", { name: "Ver as notas" });
    // a da execucao, que o passo Envio da nota ja' mostra, nao se repete
    await waitFor(() => expect(textosDosAvisos()).toEqual(["Reajuste da 23ª Medição: Nota 103 de R$ 30,00 é maior que a medição (R$ 10,00)."]));
    expect(within(avisos()!).getAllByRole("link", { name: "Ver as notas" })).toHaveLength(1);
  });

  it("#712: a resposta atrasada de uma recarga anterior não traz de volta o aviso resolvido", async () => {
    irPara("passo-4");
    responder();
    let soltarPrimeira: (v: unknown) => void = () => {};
    let chamadas = 0;
    trocar("/api/inicio", () => {
      chamadas += 1;
      return chamadas === 1 ? new Promise(r => { soltarPrimeira = r; }) : { avisos: [] };
    });
    pagina();
    await waitFor(() => expect(chamadas).toBe(1));
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    await waitFor(() => expect(chamadas).toBe(2));
    soltarPrimeira({ avisos: [pendencia("nota_cancelada_rm", "nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada")] });
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByText(/foi cancelada no RM/)).toBeNull();
  });

  it("#925: o período fora de ordem avisa com os atos: corrigir o período (no passo 1) ou confirmar que está certo", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_gerada" }],
      "/api/medicoes/5": detalhePlanilha("planilha_gerada"),
      "/api/inicio": { avisos: [pendencia("medicao_fora_de_ordem",
        "23ª Medição: o período se sobrepõe ao da 22ª medição, que vai até 05/09/2026", { nivel: "atencao" })] } });
    pagina();
    const link = await screen.findByRole("link", { name: "Corrigir o período" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-1");
    // o titulo da medicao, que o alto ja' diz, sai da frase
    expect(textosDosAvisos()).toEqual(["O período se sobrepõe ao da 22ª medição, que vai até 05/09/2026."]);
    const caixa = link.closest(".k-aviso") as HTMLElement;
    expect(caixa.className).toContain("k-aviso--alerta");
    fireEvent.click(within(caixa).getByRole("button", { name: "Confirmar período" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/periodo-confirmado", { method: "POST" }));
  });

  it("#925: quem só consulta vê o aviso do período sem os atos", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_gerada" }],
      "/api/inicio": { avisos: [pendencia("medicao_fora_de_ordem", "23ª Medição: o período pula dias", { nivel: "atencao" })] } });
    pagina("diretoria");
    await waitFor(() => expect(textosDosAvisos()).toEqual(["O período pula dias."]));
    expect(within(avisos()!).queryAllByRole("button")).toHaveLength(0);
    expect(within(avisos()!).queryAllByRole("link")).toHaveLength(0);
  });

  it("#712: só a pendência sem data desta medição, dos tipos que nenhum passo mostra", async () => {
    responder({ "/api/inicio": { avisos: [
      pendencia("nota_cancelada_rm", "nota 103 foi cancelada no RM e nenhuma nota nova foi vinculada", { medicao_id: 9 }),
      pendencia("nota_cancelada_rm", "nota 104 foi cancelada no RM e nenhuma nota nova foi vinculada", { data: "2026-11-01" }),
      pendencia("nota_divergente", "nota 105 diverge do espelho: valor", { nivel: "critico" }),
    ] } });
    pagina();
    await screen.findByRole("heading", { name: /· competência/, level: 1 });
    await waitFor(() => expect(leituras("/api/inicio").length).toBeGreaterThan(0));
    expect(screen.queryByText(/nota 10[345]/i)).toBeNull();
  });

  it("#359: sem o aprovado mudado, nada de aviso do espelho", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", espelho_desatualizado: null }] });
    pagina();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText(/O aprovado mudou depois do espelho/)).toBeNull();
  });

  it("mais de três avisos: os críticos primeiro, três à vista e “Ver todos (N)” com o que falta", async () => {
    const capa = ["Fim da execução: capa do SMO diz 31/03/2028, cadastro diz 31/12/2027", "Valor: capa do SMO diz R$ 1,00, cadastro diz R$ 2,00"];
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado", espelho_desatualizado: "aprovado_mudou", capa_divergencias: capa }],
      "/api/inicio": { avisos: [
        pendencia("nota_cancelada_rm", "nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada", { nivel: "critico" }),
        pendencia("notas_pagas_nao_cobrem", "notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00)", { nivel: "critico" })] } });
    pagina();
    const todos = await screen.findByRole("button", { name: "Ver todos (5)" });
    expect(textosDosAvisos()).toEqual(["Nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada.",
      "Notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00).", "O aprovado mudou depois do espelho."]);
    expect(todos.closest("p")!.textContent).toContain("· mais 2 de atenção: capa do boletim diferente do cadastro e capa do boletim diferente do cadastro");
    fireEvent.click(todos);
    expect(textosDosAvisos()).toEqual(["Nota 101 foi cancelada no RM e nenhuma nota nova foi vinculada.",
      "Notas pagas somam R$ 9,99 e não cobrem a medição (R$ 10,00).", "O aprovado mudou depois do espelho.", ...capa]);
    expect(screen.queryByRole("button", { name: /Ver todos/ })).toBeNull();
  });

  it("a conversa que ninguém lê avisa quem opera, com o motivo; quem só consulta não vê", async () => {
    const parada = (motivo: string, de = "orgao") => ({ nome: "Engenheira da obra", motivo, de });
    const lista = (...paradas: ReturnType<typeof parada>[]) => ({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada",
      respostas_sem_leitura: paradas }] });
    responder(lista(parada("desativada"), parada("desativada", "faturamento")));
    const { unmount } = pagina();
    await screen.findByText(/não estão entrando no sistema/);
    // a do orgao e a do faturamento sao conversas diferentes: cada aviso diz qual parou
    expect(textosDosAvisos()).toEqual(["As respostas do órgão por e-mail não estão", "A resposta do faturamento ao espelho não está"].map(inicio =>
      `${inicio} entrando no sistema: a conta de Engenheira da obra, que enviou o e-mail, foi desativada. Confira no Outlook de quem está em cópia.`));
    unmount();
    responder(lista(parada("recusada")));
    const outra = pagina();
    expect(await screen.findByText(/peça que a conta seja reconectada em Minha conta/)).toBeTruthy();
    outra.unmount();
    responder(lista(parada("desativada")));
    pagina("diretoria");
    await screen.findByRole("tablist", { name: "Passos da medição" });
    expect(screen.queryByText(/não estão entrando no sistema/)).toBeNull();
  });

  it("a nota devolvida fica no alto da página, com a mensagem e o registro do novo envio; o par que foi junto diz uma vez", async () => {
    const nota_devolvida = { envio_id: 9, para: "antigo@exemplo.com.br", parcial: false };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada", passos: [1, 2, 3, 4, 5, 6], nota_devolvida }] });
    const { unmount } = pagina();
    expect((await screen.findByRole("link", { name: "Ver a mensagem" })).getAttribute("href")).toBe("/obras/1/medicoes/5#respostas");
    expect(screen.getByRole("button", { name: "Registrar novo envio" })).toBeTruthy();
    expect(textosDosAvisos()).toEqual(["O e-mail da nota para antigo@exemplo.com.br voltou sem entrega."]);
    unmount();
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada", passos: [3, 4, 5, 6], nota_devolvida: { envio_id: 9, para: null, parcial: true } }] });
    pagina("diretoria");
    await screen.findByText("O e-mail da nota voltou sem entrega para ao menos um destinatário.");
    expect(screen.getByRole("link", { name: "Ver a mensagem" })).toBeTruthy();       // sem o passo 2, as mensagens ficam no passo da vez
    expect(screen.queryByRole("button", { name: "Registrar novo envio" })).toBeNull();
  });

  it("a planilha devolvida por um dos endereços fica no alto da página, com a mensagem e o que fazer", async () => {
    const com = (planilha_devolvida: object) => responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_enviada", passos: [1, 2, 3, 4, 5, 6], planilha_devolvida }] });
    com({ envio_id: 9, para: "antigo@exemplo.com.br", parcial: true });
    const { unmount } = pagina();
    expect((await screen.findByRole("link", { name: "Ver a mensagem" })).getAttribute("href")).toBe("/obras/1/medicoes/5#respostas");
    expect(textosDosAvisos()).toEqual(["O e-mail da planilha para antigo@exemplo.com.br voltou sem entrega. Encaminhe-o pelo Outlook a quem não recebeu."]);
    unmount();
    com({ envio_id: 9, para: null, parcial: true });
    pagina("diretoria");
    expect(await screen.findByText("O e-mail da planilha voltou sem entrega para ao menos um destinatário.")).toBeTruthy();
  });

  // onde a medicao e o reajuste vao em dois e-mails (MT-PAR)
  const parEmDois = (principal: object, reajuste: object) => [
    { ...MEDICAO, estado: "protocolada", boletim_modelo: "mtpar", passos: [2, 3, 4, 5, 6], ...principal },
    { ...MEDICAO, id: 6, tipo: "reajuste", estado: "protocolada", boletim_modelo: "mtpar", passos: [2, 3, 4, 5, 6], ...reajuste }];
  const voltou = (envio_id: number) => ({ nota_devolvida: { envio_id, para: "antigo@exemplo.com.br", parcial: false } });

  it("Registrar novo envio abre a janela só com as medições do e-mail que voltou, sem a metade que ainda não saiu", async () => {
    responder({ "/api/contratos/1/medicoes": parEmDois(voltou(9), { estado: "nota_emitida" }) });
    api.mockImplementation(((base) => async (u: string, o?: RequestInit) =>
      u.startsWith("/api/contratos/1/checklist-protocolo") ? { itens: [] } : base(u, o))(api.getMockImplementation()!));
    pagina();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar novo envio" }));
    const janela = await screen.findByRole("dialog", { name: "Registrar envio externo" });
    expect(within(janela).getAllByRole("checkbox").map(c => c.closest("label")!.textContent)).toEqual(["23ª Medição"]);
    fireEvent.click(within(janela).getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Registrar envio externo" })).toBeNull());
    expect(api.mock.calls.filter(c => c[1]?.method === "POST").map(c => c[0])).toEqual(["/api/medicoes/5/protocolo"]);
  });

  it("o par em dois e-mails diz qual nota voltou, cada um com o Ver a mensagem", async () => {
    responder({ "/api/contratos/1/medicoes": parEmDois(voltou(9), voltou(10)) });
    const { unmount } = pagina();
    await screen.findAllByRole("button", { name: "Registrar novo envio" });
    expect(textosDosAvisos()).toEqual(["da 23ª Medição", "do reajuste da 23ª Medição"].map(de =>
      `O e-mail da nota ${de} para antigo@exemplo.com.br voltou sem entrega.`));
    expect(screen.getAllByRole("link", { name: "Ver a mensagem" })).toHaveLength(2);
    unmount();
    responder({ "/api/contratos/1/medicoes": parEmDois(voltou(9), voltou(9)) });       // o mesmo e-mail: um aviso so'
    pagina();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar novo envio" }));
    expect(textosDosAvisos()).toEqual(["O e-mail da nota para antigo@exemplo.com.br voltou sem entrega."]);
    expect(within(await screen.findByRole("dialog", { name: "Registrar envio externo" })).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("#841: o processo do SIGA arquivado ou juntado avisa, com o link para o passo; sem ele, nada", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada", siga_protocolo_novo: true }] });
    const { unmount } = pagina();
    const link = await screen.findByRole("link", { name: "Informar o protocolo novo" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-5");
    expect(textosDosAvisos()).toEqual(["O processo do SIGA foi arquivado ou juntado."]);
    unmount();
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada", siga_protocolo_novo: false }] });
    pagina();
    await screen.findByRole("tablist", { name: "Passos da medição" });
    expect(screen.queryByText(/processo do SIGA foi arquivado/)).toBeNull();
  });
});

describe("Página da medição: os passos se atualizam entre si", () => {
  beforeEach(() => irPara("passo-4"));
  afterEach(() => { cleanup(); api.mockReset(); });

  // issue #71 (revisor na PR #202): desfazer o vinculo da nota so' para o admin. docs/adr/0006 (17/11/2026): na
  // medicao recebida o admin ainda desfaz o vinculo e anexa o PDF da nota; cancelada e desistida seguem fechadas
  it.each([["protocolada", "true"], ["recebida", "true"], ["cancelada", "false"], ["desistida", "false"]])(
    "medição %s: desfazer vínculo e anexar a nota, para o admin = %s", async (estado, esperado) => {
      responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado }] });
      const { container } = pagina();
      await waitFor(() => expect(container.querySelector("[data-medicao='5']")).not.toBeNull());
      expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-desfazer")).toBe(esperado);
      expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-editar")).toBe(esperado);
    });

  // o destino de "Vincular à medição" e de "Anexar PDF da nota" do Financeiro (revisao do codigo, 04/12/2026): o
  // endereco /obras/<obra>/medicoes/<medicao>#passo-4 abre o passo Notas, e la' a administracao e a engenharia anexam
  // o PDF da nota (o anexo e' o que vincula a nota a' medicao)
  it.each(["admin", "engenharia"] as const)("o endereço #passo-4 do Financeiro abre as Notas, e %s anexa a nota ali", async (perfil) => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada" }] });
    window.history.replaceState(null, "", "/obras/1/medicoes/5#passo-4");
    const { container } = pagina(perfil);
    // na pagina no kit o passo aberto e' o painel da aba (role tabpanel), nao mais um titulo h2
    expect(await painel("Notas")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("[data-medicao='5']")).not.toBeNull());
    expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-editar")).toBe("true");
  });

  it("engenharia não anexa nota nem desfaz vínculo na medição recebida", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "recebida" }] });
    const { container } = pagina("engenharia");
    await waitFor(() => expect(container.querySelector("[data-medicao='5']")).not.toBeNull());
    expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-desfazer")).toBe("false");
    expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-editar")).toBe("false");
  });

  it("engenharia não desfaz vínculo de nota", async () => {
    responder();
    const { container } = pagina("engenharia");
    await waitFor(() => expect(container.querySelector("[data-medicao='5']")).not.toBeNull());
    expect(container.querySelector("[data-medicao='5']")!.getAttribute("data-desfazer")).toBe("false");
  });

  it("depois de anexar ou vincular nota, os protocolos, os envios e a medição são lidos de novo", async () => {
    responder();
    pagina();
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    await waitFor(() => expect(leituras("/api/contratos/1/protocolos?medicao=5")).toHaveLength(2));
    await waitFor(() => expect(leituras("/api/contratos/1/medicoes")).toHaveLength(2));
    await waitFor(() => expect(leituras("/api/notas/a-enviar")).toHaveLength(2));
  });

  it("a FRC é de cada medição: uma por bloco quando o órgão tem medição e reajuste", async () => {
    const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste" };
    const metade = (id: number, tipo: string) => ({ medicao_id: id, tipo, titulo: "x", estado: "protocolada", faltam: 0, esperadas: [],
      completa: true, espera: null, liberacao: null });
    responder({ "/api/contratos/1/medicoes": [MEDICAO, REAJ],
      "/api/medicoes/5/par": { junta: false, orgao: "MTPAR", metades: [metade(5, "execucao"), metade(6, "reajuste")] } });
    const { container } = pagina();
    await waitFor(() => expect(container.querySelector("[data-frc='6']")).not.toBeNull());
    expect(container.querySelector("[data-frc='5']")).not.toBeNull();
  });

  // issue #208: o espelho misto que ficou vigente para outra medicao (superado para esta) nao e' o espelho dela
  it("o passo Espelhos leva o dia do envio da versão mais nova da medição, não o do misto superado", async () => {
    const esp = (id: number, versao: number, superado: boolean) => ({ id, numero: 23, versao, situacao: "vigente",
      criado_em: `2026-10-1${versao + 3} 16:00:00`, criado_por_nome: null, envio: { enviado_em: `2026-10-1${versao + 3}`, remetente: "x" },
      medicoes: [{ id: 5, tipo: "execucao", superado }] });
    responder({ "/api/contratos/1/espelho": { espelhos: [esp(7, 1, true), esp(8, 2, false)] } });
    pagina();
    expect(await waitFor(() => aba("Espelhos, feito em 15/10/2026"))).toBeTruthy();
    expect(within(abas()).queryByRole("tab", { name: /14\/10/ })).toBeNull();
  });

  it("as âncoras antigas do espelho e do faturamento (#etapa-1 e #etapa-2) abrem o mesmo passo Espelhos", async () => {
    for (const secao of ["etapa-1", "etapa-2"]) {
      irPara(secao);
      responder();
      pagina();
      const corpo = await painel("Espelhos");
      expect(corpo.querySelectorAll("[data-espelho]")).toHaveLength(1);
      cleanup();
    }
  });

  const REGISTRADO = { id: 9, data: "2026-10-10", numero_oficio: "360/2026", numero_processo: null, origem: "manual", protocolo_id: null };

  it("Envio da nota feito: salvar o processo no órgão grava e a página lê a medição de novo", async () => {
    irPara("passo-5");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [REGISTRADO] }] });
    pagina();
    const corpo = await painel("Envio da nota");
    fireEvent.change(within(corpo).getByLabelText("Nº do processo no órgão"), { target: { value: "2026.10.004512" } });
    fireEvent.click(within(corpo).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/notas/5/numero-orgao", { method: "POST", body: JSON.stringify({ numero: "2026.10.004512" }) }));
    await waitFor(() => expect(leituras("/api/contratos/1/medicoes")).toHaveLength(2));
  });

  it.each(["número", "link"])("o Resumo mostra o %s salvo no Envio da nota sem recarregar a página", async modo => {
    irPara("passo-5");
    const numero = "PROC-EXEMPLO";
    const codigo = "AbCdEf1234";
    const link = `https://siga.exemplo.com.br/p?codigo=${codigo}`;
    const enviado = { id: 9, etapa: "unico", situacao: "enviado", criado_em: "2026-10-18 10:00:00",
      enviado_em: "2026-10-19 10:00:00", medicoes: [{ id: 5 }], pendencias: [] };
    const anterior = { id: 1, contrato_id: 1, medicao_id: 5, numero: "PLANILHA", dias_uteis: null };
    let salvo = false;
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [{ ...REGISTRADO, protocolo_id: 9 }] }] });
    trocar("/api/notas/5/numero-orgao", () => { salvo = true; return { ok: true }; });
    trocar("/api/contratos/1/protocolos?medicao=5", () => ({ ...LISTA, protocolos: [{ ...enviado,
      numero_orgao: salvo && modo === "número" ? numero : null, siga: salvo && modo === "link" ? { codigo, link } : null }] }));
    trocar("/api/siga?obra=1", () => ({ processos: salvo && modo === "link"
      ? [anterior, { ...anterior, id: 2, numero: null, medicao_id: null, protocolo_id: 9, codigo, link }] : [anterior] }));
    pagina();
    const corpo = within(await painel("Envio da nota"));
    fireEvent.change(await corpo.findByLabelText("Processo ou link do SIGA"), { target: { value: modo === "link" ? link : numero } });
    fireEvent.click(corpo.getByRole("button", { name: "Salvar" }));
    expect(await corpo.findByRole("button", { name: "Trocar o processo" })).toBeTruthy();
    const resumo = within(screen.getByRole("region", { name: "Resumo" }));
    if (modo === "link") expect((await resumo.findByRole("link", { name: codigo })).getAttribute("href")).toBe("/siga?processo=2");
    else expect(await resumo.findByText(numero)).toBeTruthy();
  });

  it("o link do envio externo reaparece no Resumo e no Trocar depois de abrir de novo", async () => {
    irPara("passo-5");
    const link = "https://siga.exemplo.com.br/p?codigo=AbCdEf1234";
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [REGISTRADO], siga_registrado_em: "2026-10-21 12:00:00" }],
      "/api/siga?obra=1": { processos: [{ id: 2, contrato_id: 1, medicao_id: 5, codigo: "AbCdEf1234", link, dias_uteis: null }] } });
    pagina();
    const corpo = within(await painel("Envio da nota"));
    expect((await corpo.findByRole("link", { name: "Abrir no SIGA" })).getAttribute("href")).toBe(link);
    expect(within(screen.getByRole("region", { name: "Resumo" })).getByRole("link", { name: "AbCdEf1234" })).toBeTruthy();
    fireEvent.click(corpo.getByRole("button", { name: "Trocar o processo" }));
    expect((corpo.getByRole("textbox") as HTMLInputElement).value).toBe(link);
    expect(corpo.queryByRole("button", { name: "Salvar" })).toBeNull();
  });

  it("quem só consulta lê o Envio da nota feito, sem campo e sem registrar outro envio", async () => {
    irPara("passo-5");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [REGISTRADO] }] });
    pagina("diretoria");
    const corpo = await painel("Envio da nota");
    expect(within(corpo).queryByRole("textbox")).toBeNull();
    expect(within(corpo).queryByRole("button", { name: "Registrar novo envio externo" })).toBeNull();
  });

  it("a linha do tempo mostra “Processo no SIGA registrado”, do protocolo enviado e do registro por fora", async () => {
    const ENVIADO = { id: 9, etapa: "unico", etapa_rotulo: "Protocolo", numero_oficio: "CT-301", situacao: "enviado",
      criado_em: "2026-10-18 10:00:00", enviado_em: "2026-10-19 10:00:00", enviado_por: "Engenharia",
      medicoes: [{ id: 5, titulo: "23ª Medição" }], pendencias: [], numero_orgao: null,
      siga: { codigo: "AbCdEf1234", link: null, setor: null, com_quem: null, dias_uteis: null, lido_em: null, registrado_em: "2026-10-20 12:00:00" } };
    responder({ "/api/contratos/1/protocolos?medicao=5": { ...LISTA, protocolos: [ENVIADO] } });
    pagina();
    const lateral = await screen.findByRole("region", { name: "Linha do tempo" });
    await waitFor(() => expect(within(lateral).getByText("Processo no SIGA registrado")).toBeTruthy());
    cleanup();
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, protocolos: [REGISTRADO], siga_registrado_em: "2026-10-21 12:00:00" }] });
    pagina();
    expect(within(await screen.findByRole("region", { name: "Linha do tempo" })).getByText("Processo no SIGA registrado")).toBeTruthy();
  });

  // #1079 (A19): a observacao do envio do espelho por fora vai na linha de baixo, sem repetir o evento entre parenteses
  it("a observação do registro por fora fica na linha de baixo do evento", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, edicoes_valor: [{ data: "2026-12-14",
      texto: "Espelho enviado ao faturamento por fora em 14/12/2026, registrado por Admin", detalhe: "Lançamento retroativo" }] }] });
    pagina();
    const lateral = await screen.findByRole("region", { name: "Linha do tempo" });
    const evento = await within(lateral).findByText("Espelho enviado ao faturamento por fora em 14/12/2026, registrado por Admin");
    expect(evento.closest(".k-linha-tempo__texto")!.querySelector(".k-linha-tempo__detalhe")!.textContent).toBe("“Lançamento retroativo”");
  });

  it("com quem está e há quantos dias: a leitura que falhou é tentada de novo, sem segurar a página", async () => {
    let tentativas = 0;
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada") });
    trocar("/api/medicoes/andamento?contrato_id=1", () => {
      tentativas += 1;
      if (tentativas === 1) throw new Error("falhou");
      return [{ id: 5, proximo_passo: "x", desde: "2026-11-05", com_quem: "orgao", parada: { dias_uteis: 12, desde: "2026-11-05" } }];
    });
    pagina();
    await screen.findByRole("region", { name: "Situação da medição" });
    expect(selo()?.textContent ?? "").not.toContain("12 dias");
    await waitFor(() => expect(selo()!.textContent).toContain("12 dias úteis"), { timeout: 4000 });
    expect(tentativas).toBe(2);
  });

  // #1079 (A-8): sem o cabecalho da obra, o caminho nao diz "Obra"; a leitura que falha e' tentada de novo
  it("o caminho espera o nome da obra e tenta a leitura do cabeçalho de novo antes de desistir", async () => {
    let tentativas = 0;
    responder();
    trocar("/api/contratos/1/cabecalho", () => {
      tentativas += 1;
      if (tentativas === 1) throw new Error("falhou");
      return { obra: "Hospital", orgao: "SES", instrumento: "CT 1/2026", percentual_lotufo_bp: 10000 };
    });
    pagina();
    expect(within(await screen.findByRole("navigation", { name: "Caminho" })).queryByText("Obra")).toBeNull();
    await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Caminho" })).getByText("Hospital")).toBeTruthy(),
      { timeout: 4000 });
    expect(tentativas).toBe(2);
  });
});

// issue #188: a execucao e o reajuste da mesma competencia na mesma pagina; onde o orgao junta os dois no mesmo
// e-mail, a metade pronta espera a outra (opcao A: a espera fica na tela e no envio, nao no estado)
describe("Página da medição: medição e reajuste", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  const REAJ = { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_enviado", valor_protocolado_centavos: 50000 };
  const metade = (id: number, tipo: string, extra: Record<string, unknown> = {}) => ({
    medicao_id: id, tipo, titulo: tipo === "execucao" ? "23ª Medição" : "Reajuste da 23ª Medição", estado: "nota_emitida",
    faltam: 0, esperadas: [], completa: true, espera: null, liberacao: null, ...extra });
  const ESPERA = { medicao_id: 6, titulo: "Reajuste da 23ª Medição", tipo: "reajuste", texto: "esperando as notas do reajuste" };
  const ENVIO_ESPERANDO = { chave: "m5-m6", contrato_id: 1, medicao_ids: [5, 6], protocolo_id: null, notas: [], itens: [], situacao: "esperando",
    descricao: "23ª medição + reajuste", valor_centavos: 1, familia: "sinfra", aviso: "esperando as notas do reajuste", irmas: [] };

  function comPar(par: unknown, extra: Record<string, unknown> = {}) {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }, REAJ], "/api/medicoes/5/par": par,
      "/api/notas/a-enviar": { envios: [ENVIO_ESPERANDO], contadores: {} }, ...extra });
  }
  const SINFRA = { junta: true, orgao: "SINFRA", metades: [metade(5, "execucao", { espera: ESPERA }),
    metade(6, "reajuste", { estado: "espelho_enviado", completa: false, faltam: 2 })] };

  it("órgão que junta: dois blocos no passo Notas, cada um com o título da metade", async () => {
    irPara("passo-4");
    comPar(SINFRA);
    const { container } = pagina();
    const corpo = await painel("Notas");
    expect(within(corpo).getByText("Execução · 23ª Medição")).toBeTruthy();
    expect(within(corpo).getByText("Reajuste da 23ª Medição")).toBeTruthy();
    expect(container.querySelector("[data-medicao='6']")).toBeTruthy();       // a nota do reajuste vai para o reajuste
    // a espera ja' esta' na aba e na faixa: o passo nao explica a regra do orgao nem resume o par
    expect(container.textContent).not.toContain("faltam 2 notas");
    expect(container.textContent).not.toContain("vão no mesmo e-mail");
  });

  it("órgão que junta, esperando o reajuste: fica em Notas, em espera (#1072), e a saída de emergência está no envio", async () => {
    comPar(SINFRA);
    pagina();
    // #1072 (pedido do dono): a metade com as notas completas nao pula para o Envio enquanto falta a nota do reajuste
    expect((await screen.findByRole("tab", { name: "Notas: aguardando a outra metade" })).getAttribute("aria-current")).toBeNull();
    expect(daVez()).toBeNull();
    fireEvent.click(aba(/Envio da nota/));
    const botao = await screen.findByRole("button", { name: "Enviar a medição sem o reajuste…" });
    // #925: a faixa do alto diz a espera no lugar do proximo passo
    expect(faixa().querySelector(".k-apoio")!.textContent).toContain("esperando as notas do reajuste");
    fireEvent.click(botao);
    const janela = screen.getByRole("dialog", { name: "Enviar a medição sem o reajuste" });
    fireEvent.change(within(janela).getByLabelText(/Justificativa/), { target: { value: "notas do reajuste presas no faturamento" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Liberar o envio somente da medição" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/5/envio-sem-a-outra",
      { method: "POST", body: JSON.stringify({ justificativa: "notas do reajuste presas no faturamento" }) }));
  });

  it.each(["faturamento", "lotufo"])("na metade pronta que espera a outra, a diretoria lê em Notas o responsável da outra: %s", async quem => {
    const da = (id: number, com_quem: string) => ({ id, proximo_passo: "x", desde: "2026-11-05", com_quem, parada: { dias_uteis: 4, desde: "2026-11-05" } });
    comPar(SINFRA, { "/api/medicoes/andamento?contrato_id=1": [da(5, "lotufo"), da(6, quem)] });
    pagina("diretoria");
    const corpo = await painel("Notas");
    expect(await within(corpo).findByText(quem === "lotufo" ? "Responsável: Lotufo" : "Responsável: faturamento")).toBeTruthy();
  });

  it("09/12/2026: o projeto sem execução esperando o reajuste tem a mesma espera e a mesma saída da medição", async () => {
    const par = { ...SINFRA, metades: [metade(5, "projeto", { espera: ESPERA }), SINFRA.metades[1]] };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, tipo: "projeto", estado: "nota_emitida" }, REAJ], "/api/medicoes/5/par": par,
      "/api/notas/a-enviar": { envios: [{ ...ENVIO_ESPERANDO, descricao: "23ª medição de projeto + reajuste" }], contadores: {} } });
    pagina();
    fireEvent.click(await screen.findByRole("tab", { name: /Envio da nota/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a medição sem o reajuste…" }));
    const janela = screen.getByRole("dialog", { name: "Enviar a medição sem o reajuste" });
    expect(within(janela).getByRole("button", { name: "Liberar o envio somente da medição" })).toBeTruthy();
  });

  it("na página do reajuste que falta: o passo da vez é Notas, e o Envio da nota abre com a saída de emergência", async () => {
    irPara("etapa-4", 6);
    comPar(SINFRA, { "/api/medicoes/6/par": SINFRA });
    pagina("admin", 6);
    expect(await screen.findByRole("button", { name: "Enviar a medição sem o reajuste…" })).toBeTruthy();
    expect(within(abas()).queryByRole("tab", { name: /aguardando a outra metade/ })).toBeNull();
    expect(daVez()).toBe("Notas");
  });

  it("a justificativa da liberação aparece na linha do tempo e some a saída de emergência", async () => {
    comPar({ ...SINFRA, metades: [metade(5, "execucao", { liberacao: { justificativa: "notas presas no faturamento",
      em: "2026-10-15 13:00:00", por: "Engenharia" } }), SINFRA.metades[1]] }, { "/api/notas/a-enviar": { envios: [], contadores: {} } });
    pagina();
    expect(await screen.findByText(/Envio liberado sem o reajuste por Engenharia\. Justificativa: “notas presas no faturamento”/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar a medição sem o reajuste…" })).toBeNull();
  });

  // issue #1014: a nota da outra metade que espera o "Validar" segura a pagina no passo Notas, nas duas paginas do par
  it("a nota do reajuste espera o Validar: a página fica no passo Notas, com a medição já validada", async () => {
    const SEM_ESPERA = { junta: true, orgao: "SINFRA", metades: [metade(5, "execucao"), metade(6, "reajuste")] };
    for (const id of [5, 6]) {
      responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 0 },
        { ...REAJ, estado: "nota_emitida", notas_a_validar: 1 }], [`/api/medicoes/${id}/par`]: SEM_ESPERA });
      pagina("admin", id);
      await painel("Notas");
      expect(daVez()).toBe("Notas");
      expect(aba("Envio da nota").getAttribute("aria-disabled")).toBe("true");
      cleanup();
    }
    // validadas as duas, o Envio da nota e' o da vez
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 0 },
      { ...REAJ, estado: "nota_emitida", notas_a_validar: 0 }], "/api/medicoes/5/par": SEM_ESPERA });
    pagina();
    await painel("Envio da nota");
    expect(daVez()).toBe("Envio da nota");
  });

  // #1090 (item 5): o par saiu em dois e-mails; registrada so' a medicao, o e-mail do reajuste continua na pagina do par
  it("par com só a medição enviada: o Envio da nota segue o da vez, com o e-mail do reajuste", async () => {
    const SO_REAJ = { chave: "m6", contrato_id: 1, medicao_ids: [6], protocolo_id: null, notas: [], itens: [], situacao: "pronto",
      descricao: "Reajuste da 23ª medição", valor_centavos: 1, familia: "mtpar", aviso: null, irmas: [] };
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "protocolada", protocolos: [{ id: 9, data: "2026-12-10",
      numero_oficio: null, numero_processo: null, origem: "manual", protocolo_id: null }] }, { ...REAJ, estado: "nota_emitida" }],
      "/api/medicoes/5/par": { junta: false, orgao: "MTPAR", metades: [metade(5, "execucao", { estado: "protocolada" }), metade(6, "reajuste")] },
      "/api/notas/a-enviar": { envios: [SO_REAJ], contadores: {} } });
    pagina();
    await painel("Envio da nota");
    expect(daVez()).toBe("Envio da nota");
    await waitFor(() => expect(leituras("/api/notas/a-enviar").length).toBeGreaterThan(0));
  });

  it("órgão que separa: sem espera e sem saída de emergência", async () => {
    comPar({ junta: false, orgao: "MTPAR", metades: [metade(5, "execucao"),
      metade(6, "reajuste", { estado: "espelho_enviado", completa: false, faltam: 1 })] }, { "/api/notas/a-enviar": { envios: [
        { ...ENVIO_ESPERANDO, chave: "m5", medicao_ids: [5], protocolo_id: 3, situacao: "pronto", aviso: null, descricao: "23ª medição", familia: "mtpar" }], contadores: {} } });
    pagina();
    await painel("Envio da nota");
    await waitFor(() => expect(leituras("/api/notas/a-enviar").length).toBeGreaterThan(0));
    expect(daVez()).toBe("Envio da nota");
    expect(within(abas()).queryByRole("tab", { name: /aguardando a outra metade/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /sem o reajuste/ })).toBeNull();
  });

  it("medição sem reajuste: um bloco só e o título da medição", async () => {
    irPara("passo-4");
    responder({ "/api/medicoes/5/par": { junta: true, orgao: "SINFRA", metades: [] } });
    const { container } = pagina();
    expect(await screen.findByRole("heading", { name: /· competência/, level: 1 })).toBeTruthy();
    await waitFor(() => expect(container.querySelectorAll("[data-medicao]")).toHaveLength(1));
    expect(screen.queryByText("Execução · 23ª Medição")).toBeNull();
  });
});

// issue #53 (decisao do dono, 15/10/2026): o recebimento a mao e' so' do admin; a engenharia espera o RM
describe("Página da medição: o Pagamento", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  it("#925: o Pagamento é só leitura; o admin registra o recebimento em “Mais ações”, que abre a janela", async () => {
    responder();
    pagina();
    const corpo = await painel("Pagamento");
    expect(within(corpo).queryByRole("button", { name: /Registrar recebimento/ })).toBeNull();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Registrar recebimento" }));
    const janela = screen.getByRole("dialog", { name: "Registrar recebimento" });
    expect(within(janela).getByLabelText(/Data do recebimento/)).toBeTruthy();
    expect(within(janela).getByLabelText(/Motivo/)).toBeTruthy();
  });

  it("a engenharia não registra o recebimento", async () => {
    responder();
    pagina("engenharia");
    await painel("Pagamento");
    await abrirMenu();
    expect(itensDoMenu()).not.toContain("Registrar recebimento");
  });

  it("par com o reajuste cancelado: o grupo é só a medição, recebida, com o total dela", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "recebida", recebida_em: "2026-11-20" },
      { ...MEDICAO, id: 6, tipo: "reajuste", estado: "cancelada", valor_protocolado_centavos: 50001 }] });
    pagina();
    await painel("Pagamento");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("23ª medição · competência setembro de 2026");
    const solicitado = within(faixa()).getByText("Solicitado").closest(".k-total__linha")!;
    expect(solicitado.textContent).toMatch(/10\.000,00/);
    expect(solicitado.textContent).not.toContain("medição + reajuste");
    expect(faixa().querySelector(".k-etapa__passo")!.textContent).toBe("Recebida");
  });
});

// issue #289: a planilha/carta e' o 1o passo na obra que gera a medicao pelo espelho; o espelho vem depois do boletim
describe("Página da medição: a planilha/carta", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  it("medição prevista de execução abre o passo Planilha e carta, sem o espelho", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista" }] });
    const { container } = pagina();
    const corpo = await painel("Planilha e carta");
    expect(corpo.querySelector("[data-passo-planilha='5']")).not.toBeNull();
    expect(container.querySelector("[data-espelho]")).toBeNull();
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
  });

  // gate Sol (PR #528): na obra sem os passos 1 e 2, a planilha/carta mora no alto dos Espelhos
  const SEM_PASSOS_1_2 = { "/api/contratos/1/espelho": ATIVA,
    "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_gerada", com_envio_planilha: false }] };

  it("planilha/carta só gerada (#460): no alto dos Espelhos, e o espelho espera o passo dizer que não há envio saindo", async () => {
    responder(SEM_PASSOS_1_2);
    const { container } = pagina();
    const corpo = await painel("Espelhos");
    expect(corpo.querySelector("[data-passo-planilha='5']")).not.toBeNull();
    expect(container.querySelector("[data-espelho]")).toBeNull();
    expect(within(corpo).getByText("O espelho espera o envio da planilha e carta ao órgão.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sem reserva (teste)" }));
    expect(container.querySelector("[data-espelho]")!.getAttribute("data-abre-form")).toBe("true");
    // #925: sai o aviso "Envio da planilha/carta não registrado."
    expect(screen.queryByText(/Envio da planilha\/carta não registrado/)).toBeNull();
  });

  it("planilha/carta só gerada com o envio saindo pelo sistema: sem o espelho (gate Sol, PR #528)", async () => {
    responder(SEM_PASSOS_1_2);
    const { container } = pagina();
    await painel("Espelhos");
    fireEvent.click(screen.getByRole("button", { name: "Envio reservado (teste)" }));
    expect(container.querySelector("[data-espelho]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sem reserva (teste)" }));
    expect(container.querySelector("[data-espelho]")).not.toBeNull();
    // releitura que falha depois de uma certa: o espelho some (o passo da planilha diz a falha)
    fireEvent.click(screen.getByRole("button", { name: "Falha ao conferir (teste)" }));
    expect(container.querySelector("[data-espelho]")).toBeNull();
  });

  const ENVIADA = { "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"),
    "/api/medicoes/5": detalhePlanilha("planilha_enviada") };

  it("planilha/carta enviada: a Análise do órgão é a da vez e a Planilha e carta fica feita, com o dia do envio", async () => {
    responder(ENVIADA);
    pagina();
    await painel("Análise do órgão");
    expect(daVez()).toBe("Análise do órgão");
    expect(aba("Planilha e carta, feito em 05/11/2026")).toBeTruthy();
    expect(nomesDasAbas()).toEqual(["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento"]);
  });

  it("#955: a medição do espelho direto mostra Planilha e carta e Análise do órgão sem o visto, como não feitos pelo sistema", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado" }],
      "/api/medicoes/5": { ...detalhePlanilha("espelho_gerado"), planilha_enviada_em: null, planilhas: [], passos_nao_feitos: [1, 2] } });
    pagina();
    await painel("Espelhos");
    expect(aba("Planilha e carta, não feito pelo sistema")).toBeTruthy();
    expect(aba("Análise do órgão, não feito pelo sistema")).toBeTruthy();
    expect(abas().querySelectorAll(".k-passos__visto")).toHaveLength(0);
  });

  it("#925: com a planilha/carta enviada, a aba Espelhos abre antes do boletim para quem grava; depois do boletim, é a da vez", async () => {
    responder(ENVIADA);
    const { container } = pagina();
    await painel("Análise do órgão");
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
    expect(screen.queryByRole("button", { name: "Gerar o espelho sem o boletim" })).toBeNull();
    fireEvent.click(aba("Espelhos"));
    await painel("Espelhos");
    expect(container.querySelector("[data-espelho]")!.getAttribute("data-abre-form")).toBe("true");
    cleanup();
    responder({ ...ENVIADA, "/api/contratos/1/medicoes": enviadaEm("boletim_recebido"), "/api/medicoes/5": detalhePlanilha("boletim_recebido") });
    const segundo = pagina();
    await painel("Espelhos");
    await waitFor(() => expect(segundo.container.querySelector("[data-espelho]")).not.toBeNull());
    expect(segundo.container.querySelector("[data-espelho]")!.getAttribute("data-abre-form")).toBe("true");
    expect(segundo.container.querySelector("[data-passo-planilha]")).toBeNull();
  });

  it("com revisão registrada e não enviada, a vez volta à Planilha e carta e o espelho não abre (rodada extra, PR #382)", async () => {
    const pendente = detalhePlanilha("planilha_enviada", { planilhas: [V1, { ...V1, id: 32, versao: 2, motivo: "Rev01" }],
      envio_planilha: { ...detalhePlanilha("planilha_enviada").envio_planilha,
        envios: [{ planilha_id: 31, versao: 1, numero_oficio: null, enviado_em: "2026-11-05", usuario: "Operação", origem: "externo" }] } });
    responder({ ...ENVIADA, "/api/medicoes/5": pendente });
    const { container } = pagina();
    const corpo = await painel("Planilha e carta");
    expect(corpo.querySelector("[data-passo-planilha='5']")).not.toBeNull();
    expect(daVez()).toBe("Planilha e carta");
    expect(container.querySelector("[data-espelho]")).toBeNull();
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
    expect(aba("Análise do órgão").getAttribute("aria-disabled")).toBe("true");
    // o orgao pode aprovar a versao que recebeu: sem o passo 2 aberto, o boletim volta a Mais acoes (revisor, PR #553)
    await abrirMenu();
    expect(itensDoMenu()).toContain("Registrar boletim");
  });

  it("na Análise do órgão (sem revisão pendente) o boletim mora no painel do passo, não em Mais ações", async () => {
    responder(ENVIADA);
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).getByRole("region", { name: "Boletim" })).toBeTruthy();
    expect(within(corpo).getByRole("button", { name: "Registrar boletim" })).toBeTruthy();
    await abrirMenu();
    expect(itensDoMenu()).not.toContain("Registrar boletim");
  });

  it("planilha/carta enviada: a aba Espelhos não abre antes de a página conferir a revisão (issue #384)", async () => {
    responder({ ...ENVIADA, "/api/medicoes/5": new Promise(() => {}) });
    pagina();
    await painel("Análise do órgão");
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
  });

  it("planilha/carta enviada: se não consegue conferir, a Análise avisa e a aba Espelhos fica fechada; Tentar novamente confere de novo (issue #384)", async () => {
    let falha = true;
    responder(ENVIADA);
    trocar("/api/medicoes/5", () => { if (falha) throw new Error("caiu"); return detalhePlanilha("planilha_enviada"); });
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(await within(corpo).findByText("Não foi possível conferir a planilha/carta.")).toBeTruthy();
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
    falha = false;
    fireEvent.click(within(corpo).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
    expect(screen.queryByText("Não foi possível conferir a planilha/carta.")).toBeNull();
  });

  it("reajuste em planilha_enviada não tem planilha/carta: o espelho não espera conferência (issue #384)", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, tipo: "reajuste", estado: "planilha_enviada" }] });
    const { container } = pagina();
    await waitFor(() => expect(container.querySelector("[data-espelho]")).not.toBeNull());
    expect(container.querySelector("[data-passo-planilha]")).toBeNull();
  });

  it("trocar de medição reinicia a conferência: a aba Espelhos fecha até a nova responder (issue #384)", async () => {
    responder({ ...ENVIADA, "/api/contratos/1/medicoes": [...enviadaEm("planilha_enviada"), { ...enviadaEm("planilha_enviada")[0], id: 6, numero: 24 }],
      "/api/medicoes/6": new Promise(() => {}) });
    const { rerender } = pagina();
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
    rerender(<MedicaoPagina contratoId={1} medicaoId={6} usuario={usuario} origem={null} />);
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true"));
  });

  // #1076: a revisao so' fica pendente antes do boletim; depois dele o espelho nao espera a leitura da planilha/carta
  it("depois do boletim, o espelho não espera a conferência da planilha/carta (#1076)", async () => {
    responder({ ...ENVIADA, "/api/contratos/1/medicoes": enviadaEm("boletim_recebido"), "/api/medicoes/5": new Promise(() => {}) });
    const { container } = pagina();
    const corpo = await painel("Espelhos");
    expect(container.querySelector("[data-espelho]")).not.toBeNull();
    expect(within(corpo).queryByText("O espelho espera o envio da planilha e carta ao órgão.")).toBeNull();
  });

  it("medição antiga, sem planilha/carta registrada, com o boletim: os Espelhos oferecem o espelho (#1076)", async () => {
    responder({ ...ENVIADA, "/api/contratos/1/medicoes": enviadaEm("boletim_recebido", { planilha_enviada_em: null }),
      "/api/medicoes/5": detalhePlanilha("boletim_recebido", { planilhas: [], planilha_enviada_em: null }) });
    const { container } = pagina();
    const corpo = await painel("Espelhos");
    await waitFor(() => expect(container.querySelector("[data-espelho]")).not.toBeNull());
    expect(within(corpo).queryByText("O espelho espera o envio da planilha e carta ao órgão.")).toBeNull();
  });

  it("depois do boletim, a falha da leitura da planilha/carta não segura os Espelhos (#1076)", async () => {
    responder({ ...ENVIADA, "/api/contratos/1/medicoes": enviadaEm("boletim_recebido") });
    trocar("/api/medicoes/5", () => { throw new Error("caiu"); });
    const { container } = pagina();
    const corpo = await painel("Espelhos");
    await waitFor(() => expect(container.querySelector("[data-espelho]")).not.toBeNull());
    expect(within(corpo).queryByText("Não foi possível conferir a planilha/carta.")).toBeNull();
  });

  it("planilha enviada: o passo da planilha, quando diz que não há revisão, libera o espelho", async () => {
    irPara("passo-1");
    responder({ ...ENVIADA, "/api/medicoes/5": new Promise(() => {}) });
    pagina();
    await painel("Planilha e carta");
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Sem revisão (teste)" }));
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
  });

  it("planilha enviada sem planilha/carta registrada no detalhe: nada a conferir, o espelho segue (#1076)", async () => {
    responder({ ...ENVIADA, "/api/medicoes/5": { id: 5, estado: "planilha_enviada" } });
    pagina();
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
  });

  it("a conferência da revisão que chega depois devolve a página ao passo da vez: o passo futuro não abre (#925)", async () => {
    irPara("passo-2");
    let soltar: (v: unknown) => void = () => {};
    const pendente = detalhePlanilha("planilha_enviada", { planilhas: [V1, { ...V1, id: 32, versao: 2, motivo: "Rev01" }] });
    responder({ ...ENVIADA, "/api/medicoes/5": new Promise(r => { soltar = r; }) });
    pagina();
    await painel("Análise do órgão");
    soltar(pendente);
    // a vez passa ao passo 1 (revisao a enviar); #925: o passo futuro nao abre, entao a pagina vai ao passo da vez
    await waitFor(() => expect(daVez()).toBe("Planilha e carta"));
    expect(await painel("Planilha e carta")).toBeTruthy();
    expect(screen.queryByRole("tabpanel", { name: "Análise do órgão" })).toBeNull();
    expect(aba("Análise do órgão").getAttribute("aria-disabled")).toBe("true");
  });

  it("obra fora do fluxo do espelho: a prevista segue pelo espelho, sem a planilha/carta (gate Sol, PR #382)", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista" }] });
    const { container } = pagina();
    await painel("Espelhos");
    await waitFor(() => expect(container.querySelector("[data-espelho]")).not.toBeNull());
    expect(container.querySelector("[data-passo-planilha]")).toBeNull();
    expect(nomesDasAbas()).toEqual(["Espelhos", "Notas", "Envio da nota", "Pagamento"]);
  });

  it("reajuste previsto segue pelo espelho", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, tipo: "reajuste", estado: "prevista" }] });
    const { container } = pagina();
    await waitFor(() => expect(container.querySelector("[data-espelho]")).not.toBeNull());
    expect(container.querySelector("[data-passo-planilha]")).toBeNull();
  });

  it("diretoria: a planilha/carta só para ler; na Análise, a espera do órgão sem boletim; os Espelhos não abrem antes", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista" }] });
    pagina("diretoria");
    expect((await painel("Planilha e carta")).querySelector("[data-passo-planilha='5']")!.getAttribute("data-pode-editar")).toBe("false");
    cleanup();
    responder(ENVIADA);
    pagina("diretoria");
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).getByText("Responsável: órgão")).toBeTruthy();
    expect(within(corpo).queryByRole("button", { name: "Registrar boletim" })).toBeNull();
    await waitFor(() => expect(leituras("/api/medicoes/5").length).toBeGreaterThan(0));
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(aba(/^Planilha e carta/));
    expect((await painel("Planilha e carta")).querySelector("[data-passo-planilha='5']")!.getAttribute("data-pode-editar")).toBe("false");
    cleanup();
    // gate Sol (PR #528): na planilha/carta so' gerada a diretoria ve o espelho para ler, sem o formulario aberto
    responder(SEM_PASSOS_1_2);
    const terceiro = pagina("diretoria");
    await painel("Espelhos");
    fireEvent.click(screen.getByRole("button", { name: "Sem reserva (teste)" }));
    expect(terceiro.container.querySelector("[data-espelho]")!.getAttribute("data-abre-form")).toBe("false");
  });
});

describe("Página da medição: o boletim do órgão (issue #290)", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  const COM_BOLETIM = { ...MEDICAO, estado: "boletim_recebido", valor_protocolado_centavos: 1234567,
    valor_atestado_centavos: 1200001, atestado_em: "2026-08-10",
    boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1200001, atestado_em: "2026-08-10", meio: "smo", numero_orgao: "7" }],
    edicoes_valor: [
      { data: "2026-08-03T10:00:00", texto: "Planilha/carta enviada por fora em 03/08/2026 (E-mail ao protocolo) por Admin" },
      { data: "2026-08-11T09:00:00", boletim_id: 9,
        texto: "Boletim nº 7 (SMO) de 10/08/2026: aprovado R$ 12.000,01, pedido R$ 12.345,67, diferença -R$ 345,66 por Admin" },
      { data: "2026-08-12", texto: "Boletim assinado no DocuSign em 12/08/2026 por Admin" },
    ] };

  it("a planilha enviada tem o boletim na Análise do órgão: a capa lida preenche, registrar grava e a página lê de novo", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada", { valor_protocolado_centavos: 1234567 }),
      "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    apiForm.mockImplementation(async (url: string) => url.endsWith("/boletim/leitura")
      ? { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 1234567 } }
      : { id: 9 });
    pagina();
    const caixa = await within(await painel("Análise do órgão")).findByRole("region", { name: "Boletim" });
    fireEvent.change(caixa.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF-1.4"], "boletim.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect((within(caixa).getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("7"));
    expect((within(caixa).getByLabelText(/Data do boletim/) as HTMLInputElement).value).toBe("2026-08-10");
    expect((within(caixa).getByLabelText(/Valor aprovado/) as HTMLInputElement).value).toBe("12.345,67");
    const antes = leituras("/api/contratos/1/medicoes").length;
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(apiForm.mock.calls.some(c => c[0] === "/api/medicoes/5/boletim")).toBe(true));
    const fd = apiForm.mock.calls.find(c => c[0] === "/api/medicoes/5/boletim")![1] as FormData;
    expect([fd.get("numero_orgao"), fd.get("data"), fd.get("valor")]).toEqual(["7", "2026-08-10", "12.345,67"]);
    await waitFor(() => expect(leituras("/api/contratos/1/medicoes").length).toBeGreaterThan(antes));
  });

  it("Tentar novamente, na abertura que falhou, traz a página inteira: o nome da obra, a base dos valores e o passo do endereço também", async () => {
    irPara("passo-4");
    responder({ "/api/contratos/1/cabecalho": { obra: "Hospital", orgao: "SES", instrumento: "CT 1/2026", percentual_lotufo_bp: 5000 } });
    const inteira = api.getMockImplementation()!;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
      pagina();
      expect(await screen.findByText("Não foi possível abrir a medição")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(2000);        // a segunda tentativa do cabecalho tambem caiu
      api.mockImplementation(inteira);
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      expect(await screen.findByRole("link", { name: "Hospital" })).toBeTruthy();
      expect(await screen.findByText("Valores integrais do consórcio")).toBeTruthy();
      expect(document.title).toContain("Hospital · 23ª Medição");
      await waitFor(() => expect(leituras("/api/contratos/1/protocolos?medicao=5")).toHaveLength(1));
      expect(aba(/^Notas/).getAttribute("aria-selected")).toBe("true");
    } finally { vi.useRealTimers(); }
  });

  it("ir para outra medição por um endereço com passo abre o passo, mesmo com o da vez diferente nas duas", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }, { ...MEDICAO, id: 6, numero: 24 }] });
    irPara("passo-4");
    const { rerender } = pagina();
    await waitFor(() => expect(aba(/^Notas/).getAttribute("aria-selected")).toBe("true"));
    rerender(<MedicaoPagina contratoId={1} medicaoId={6} usuario={usuario} origem={null} />);
    await screen.findByRole("heading", { level: 1, name: /24ª medição/ });
    await waitFor(() => expect(aba(/^Notas/).getAttribute("aria-selected")).toBe("true"));
  });

  it("a rede que cai logo depois de um passo gravar: o aviso diz que salvou e que a página é a de antes, e recarregar o tira", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado" }] });
    pagina();
    const anexar = await screen.findByRole("button", { name: "Anexar nota (teste)" });
    let fora = true;
    trocar("/api/contratos/1/medicoes", () => {
      if (fora) throw new TypeError("Failed to fetch");
      return [{ ...MEDICAO, estado: "nota_emitida" }];
    });
    fireEvent.click(anexar);                 // o passo gravou e pede a releitura
    expect(await screen.findByText("Salvo, mas a página não foi recarregada.")).toBeTruthy();
    expect(daVez()).toBe("Notas");
    fora = false;
    fireEvent.click(screen.getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(daVez()).toBe("Envio da nota"));
    expect(screen.queryByText("Salvo, mas a página não foi recarregada.")).toBeNull();
  });

  it("a recusa de quem chegou depois do colega relê a medição; com o passo fora da tela, a frase vai para a mensagem flutuante", async () => {
    const JA = "Medição 23 de execução está cancelada: não recebe boletim";
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada", { valor_protocolado_centavos: 1234567 }),
      "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/boletim/leitura")) return { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 1234567 } };
      throw new ApiErro(422, JA);
    });
    paginaComMensagens();
    const caixa = within(await painel("Análise do órgão")).getByRole("region", { name: "Boletim" });
    fireEvent.change(caixa.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF-1.4"], "boletim.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect((within(caixa).getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("7"));
    trocar("/api/contratos/1/medicoes", () => enviadaEm("cancelada", { valor_protocolado_centavos: 1234567 }));
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(selo()?.textContent).toBe("Cancelada"));
    expect(screen.queryByRole("button", { name: "Registrar boletim" })).toBeNull();
    await waitFor(() => expect(flutuante()).toContain(JA));
    expect(screen.getAllByText(new RegExp(JA))).toHaveLength(1);
  });

  it("validar depois do colega: a página vai para o Envio da nota, e a frase vai junto, sem sumir sozinha", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 1 }] });
    paginaComMensagens();
    const validar = await screen.findByRole("button", { name: "Validar (teste)" });
    fireEvent.click(validar);                // nada mudou: a frase fica onde a pessoa clicou, uma vez so'
    expect(screen.getByRole("alert").textContent).toBe(JA_VALIDADA);
    await act(() => new Promise(ok => setTimeout(ok, 1200)));
    expect(flutuante()).toBe("");
    trocar("/api/contratos/1/medicoes", () => [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 0 }]);     // o estado e' o mesmo
    fireEvent.click(validar);
    await waitFor(() => expect(daVez()).toBe("Envio da nota"));
    await waitFor(() => expect(flutuante()).toContain(JA_VALIDADA));
    expect(screen.getAllByText(new RegExp(JA_VALIDADA))).toHaveLength(1);
  });

  it("boletim do reajuste que o colega cancelou: a recusa fica no passo, e o formulário da medição não se abre no lugar", async () => {
    const JA = "Medição 23 de reajuste está cancelada: não recebe boletim";
    const x = { ...MEDICAO, estado: "planilha_gerada", boletim_modelo: "mtpar", passos: [2, 3, 4, 5, 6], com_envio_planilha: false };
    const reajuste = { ...x, id: 6, tipo: "reajuste", valor_protocolado_centavos: 100001 };
    responder({ "/api/contratos/1/medicoes": [x, reajuste], "/api/medicoes/5": detalhePlanilha("planilha_gerada") });
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/boletim/leitura")) return { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 100001 } };
      throw new ApiErro(422, JA);
    });
    paginaComMensagens();
    const passo = within(await painel("Análise do órgão"));
    fireEvent.click(passo.getByRole("button", { name: "Anexar o boletim assinado" }));
    const caixa = passo.getByRole("region", { name: /Boletim · .*[Rr]eajuste/ });
    fireEvent.change(caixa.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF-1.4"], "boletim.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect((within(caixa).getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("7"));
    trocar("/api/contratos/1/medicoes", () => [x, { ...reajuste, estado: "cancelada" }]);
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Boletim · / })).toBeNull());
    expect(screen.getAllByText(new RegExp(JA))).toHaveLength(1);
    expect(screen.queryByLabelText(/Valor aprovado/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Anexar o boletim assinado" }));       // o da medicao, limpo
    expect(screen.queryByText(new RegExp(JA))).toBeNull();
  });

  it("liberar o envio que o colega já liberou: a janela fecha com a frase na mensagem flutuante, e não volta sozinha", async () => {
    const JA = "Este envio não está reservado";
    const comEnvio = (reservado: string | null) => ({ envios: [{ ...ENVIO_COMECADO, envio_reservado_em: reservado }], contadores: {} });
    const PRESO = comEnvio("2026-10-16T10:05:00-04:00");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida" }], "/api/notas/a-enviar": PRESO });
    paginaComMensagens();
    fireEvent.click(await screen.findByRole("button", { name: "Liberar o envio" }));
    const janela = screen.getByRole("dialog", { name: "Liberar o envio retido" });
    fireEvent.click(within(janela).getByRole("checkbox"));
    fireEvent.change(within(janela).getByRole("textbox"), { target: { value: "conferi os enviados e não saiu" } });
    trocar("/api/notas/a-enviar", () => comEnvio(null));
    trocar("/api/envios/liberar", () => { throw new ApiErro(422, JA); });
    fireEvent.click(within(janela).getByRole("button", { name: "Liberar envio" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(flutuante()).toContain(JA));
    // outro envio fica retido depois: o aviso do alto volta, a janela nao
    trocar("/api/notas/a-enviar", () => PRESO);
    fireEvent.click(aba(/^Notas/));
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    expect(await screen.findByRole("button", { name: "Liberar o envio" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a recusa que não muda o passo aparece uma vez só, na caixa, e a página também se relê", async () => {
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada", { valor_protocolado_centavos: 1234567 }),
      "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/boletim/leitura")) return { lido: true, fonte: "texto", avisos: [], campos: { numero_orgao: "7", data: "2026-08-10", valor_centavos: 1234567 } };
      throw new ApiErro(422, "Este boletim já está registrado");
    });
    pagina();
    const caixa = within(await painel("Análise do órgão")).getByRole("region", { name: "Boletim" });
    fireEvent.change(caixa.querySelector("input[type=file]")!, { target: { files: [new File(["%PDF-1.4"], "boletim.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect((within(caixa).getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("7"));
    const antes = leituras("/api/contratos/1/medicoes").length;
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar boletim" }));
    await waitFor(() => expect(leituras("/api/contratos/1/medicoes").length).toBe(antes + 1));
    expect(screen.getAllByText(/Este boletim já está registrado/)).toHaveLength(1);
    expect((within(caixa).getByLabelText(/Nº no órgão/) as HTMLInputElement).value).toBe("7");       // o digitado fica
  });

  it("cancelar depois do colega: a janela diz quem cancelou, e a página atrás dela já é a de agora", async () => {
    const JA = "Esta medição já está cancelada, por Outra Pessoa, em 26/12/2026 às 13:29";
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada") });
    pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar a medição" }));
    const janela = await screen.findByRole("dialog");
    trocar("/api/contratos/1/medicoes", () => enviadaEm("cancelada"));
    trocar("/api/medicoes/5/estado", () => { throw new ApiErro(422, JA); });
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar a medição" }));
    expect(await within(janela).findByText(JA)).toBeTruthy();
    await waitFor(() => expect(selo()?.textContent).toBe("Cancelada"));
  });

  it("recusado o aceite, o segundo clique que dá certo logo em seguida não deixa a recusa no canto", async () => {
    const MUDOU = "O boletim desta medição mudou enquanto esta página estava aberta. Confira a diferença e aceite de novo";
    const com = (id: number, aprovado: number, aceita: object | null = null) => [{ ...MEDICAO, estado: "boletim_recebido", boletim_modelo: "mtpar",
      passos: [2, 3, 4, 5, 6], com_envio_planilha: false, valor_protocolado_centavos: 30000001, valor_atestado_centavos: aprovado, diferenca_aceita: aceita,
      boletins: [{ id, tem_arquivo: true, valor_centavos: aprovado, atestado_em: "2026-08-01" }] }];
    responder({ "/api/contratos/1/medicoes": com(9, 29000001), "/api/medicoes/5": detalhePlanilha("boletim_recebido") });
    paginaComMensagens();
    fireEvent.click(await screen.findByRole("tab", { name: /^Análise do órgão/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Aceitar a diferença" }));
    const janela = screen.getByRole("dialog", { name: "Aceitar a diferença" });
    fireEvent.change(within(janela).getByLabelText(/^Motivo/), { target: { value: "glosa conferida com a obra" } });
    let vezes = 0;
    trocar("/api/contratos/1/medicoes", () => com(10, 28000001, vezes > 1 ? { justificativa: "glosa conferida com a obra", pedido_centavos: 30000001 } : null));
    trocar("/api/medicoes/5/diferenca-aceita", () => { vezes += 1; if (vezes === 1) throw new ApiErro(409, MUDOU); return { id: 1 }; });
    const aceitar = () => fireEvent.click(within(janela).getByRole("button", { name: "Aceitar a diferença" }));
    aceitar();
    expect(await within(janela).findByText(new RegExp(MUDOU))).toBeTruthy();
    await waitFor(() => expect(janela.textContent).toMatch(/280\.000,01/));
    aceitar();                                 // antes de 1 s da releitura
    await waitFor(() => expect(flutuante()).toContain("Diferença aceita."));
    await act(() => new Promise(ok => setTimeout(ok, 1300)));
    expect(screen.queryByText(new RegExp(MUDOU))).toBeNull();
    expect(vezes).toBe(2);
  });

  it("a janela recusada que a própria pessoa fecha não repete a frase no canto", async () => {
    const JA = "Esta medição já está cancelada, por Outra Pessoa, em 26/12/2026 às 13:29";
    responder({ "/api/contratos/1/medicoes": enviadaEm("planilha_enviada") });
    paginaComMensagens();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar a medição" }));
    const janela = await screen.findByRole("dialog");
    trocar("/api/medicoes/5/estado", () => { throw new ApiErro(422, JA); });
    fireEvent.click(within(janela).getByRole("button", { name: "Cancelar a medição" }));
    expect(await within(janela).findByText(JA)).toBeTruthy();
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    await act(() => new Promise(ok => setTimeout(ok, 1300)));
    expect(screen.queryByText(new RegExp(JA))).toBeNull();
  });

  it("o ato que dá certo tira do canto a recusa de antes", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 1 }] });
    paginaComMensagens();
    const validar = await screen.findByRole("button", { name: "Validar (teste)" });
    trocar("/api/contratos/1/medicoes", () => [{ ...MEDICAO, estado: "nota_emitida", notas_a_validar: 0 }]);
    fireEvent.click(validar);
    await waitFor(() => expect(flutuante()).toContain(JA_VALIDADA));
    fireEvent.click(aba(/^Notas/));
    fireEvent.click(await screen.findByRole("button", { name: "Anexar nota (teste)" }));
    await waitFor(() => expect(flutuante()).not.toContain(JA_VALIDADA));
  });

  it("#boletim abre a Análise do órgão com o foco no formulário do boletim", async () => {
    irPara("boletim");
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada"),
      "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    pagina();
    await painel("Análise do órgão");
    await waitFor(() => expect(document.getElementById("form-boletim")!.contains(document.activeElement)).toBe(true));
  });

  // O SIGA chega antes do detalhe da medição. Só liberamos a planilha depois de a Análise aparecer.
  async function abrirBoletimComConsultaLenta(tipo = "execucao") {
    irPara("boletim");
    let responderDetalhe!: (d: ReturnType<typeof detalhePlanilha>) => void;
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada", { tipo, passos: [1, 2, 3, 4, 5, 6] }),
      "/api/medicoes/5": new Promise(r => { responderDetalhe = r; }) });
    await act(async () => { pagina(); });
    await painel("Análise do órgão");
    return responderDetalhe;
  }

  it("#boletim aguarda a consulta lenta e só então foca o formulário se não há revisão por enviar", async () => {
    const responderDetalhe = await abrirBoletimComConsultaLenta();
    expect(document.getElementById("form-boletim")).toBeNull();
    responderDetalhe(detalhePlanilha("planilha_enviada"));
    const formulario = await screen.findByRole("region", { name: "Boletim" });
    await waitFor(() => expect(formulario.contains(document.activeElement)).toBe(true));
    expect(leituras("/api/medicoes/5")).toHaveLength(1);
    expect(leituras("/api/siga?obra=1")).toHaveLength(1);
  });

  it.each(["execucao", "reajuste"])("#boletim de %s com consulta lenta e revisão pendente abre só o aviso e leva à Planilha e carta", async tipo => {
    const responderDetalhe = await abrirBoletimComConsultaLenta(tipo);
    expect(document.getElementById("form-boletim")).toBeNull();
    responderDetalhe(detalhePlanilha("planilha_enviada", { tipo, planilhas: [V1, { ...V1, id: 32, versao: 2 }] }));
    const aviso = within(await screen.findByRole("dialog", { name: "Registrar boletim" }));
    expect(aviso.getByText(/A versão 2 da planilha foi registrada e não foi ao órgão/)).toBeTruthy();
    expect(aviso.queryByLabelText(/PDF do boletim/)).toBeNull();
    expect(document.getElementById("form-boletim")).toBeNull();
    fireEvent.click(aviso.getByRole("button", { name: "Ir à Planilha e carta" }));
    await painel("Planilha e carta");
    expect(daVez()).toBe("Planilha e carta");
    expect(aba("Análise do órgão").getAttribute("aria-disabled")).toBe("true");
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("#boletim aguarda nova tentativa quando a conferência falha", async () => {
    irPara("boletim");
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("planilha_enviada") });
    trocar("/api/medicoes/5", () => { throw new Error("falha de consulta"); });
    pagina();
    const corpo = await painel("Análise do órgão");
    const tentar = await within(corpo).findByRole("button", { name: "Tentar novamente" });
    expect(document.getElementById("form-boletim")).toBeNull();
    trocar("/api/medicoes/5", () => detalhePlanilha("planilha_enviada"));
    fireEvent.click(tentar);
    const formulario = await screen.findByRole("region", { name: "Boletim" });
    await waitFor(() => expect(formulario.contains(document.activeElement)).toBe(true));
  });

  it("#boletim com o boletim já recebido abre o “Boletim novo” com o foco; na obra sem o passo 2, a janela do Mais ações", async () => {
    irPara("boletim");
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": enviadaEm("boletim_recebido", {
      atestado_em: "2026-11-10", valor_atestado_centavos: 1234567,
      boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 1234567, atestado_em: "2026-11-10" }] }),
      "/api/medicoes/5": detalhePlanilha("boletim_recebido") });
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).getByRole("region", { name: "Boletim novo" })).toBeTruthy();
    await waitFor(() => expect(document.getElementById("form-boletim")!.contains(document.activeElement)).toBe(true));
    // a ancora vale uma vez: voltar a' aba nao reabre o formulario
    fireEvent.click(aba("Espelhos"));
    await painel("Espelhos");
    fireEvent.click(aba(/^Análise do órgão/));
    const deNovo = await painel("Análise do órgão");
    expect(within(deNovo).queryByRole("region", { name: "Boletim novo" })).toBeNull();
    expect(within(deNovo).getByRole("button", { name: "Registrar boletim novo" })).toBeTruthy();
    cleanup();
    irPara("boletim");
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "planilha_enviada", com_envio_planilha: false }] });
    pagina();
    expect(await screen.findByRole("dialog", { name: "Registrar boletim" })).toBeTruthy();
    // fechada, a ancora nao a reabre
    fireEvent.click(within(screen.getByRole("dialog", { name: "Registrar boletim" })).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Registrar boletim" })).toBeNull());
  });

  it("a medição que não existe nesta obra: com o cabeçalho, o nome da obra; sem ele, “esta obra” (nunca “Obra”)", async () => {
    responder({ "/api/contratos/1/medicoes": [] });
    pagina();
    expect(await screen.findByText(/não pertence a Hospital\./)).toBeTruthy();
    cleanup();
    responder({ "/api/contratos/1/medicoes": [] });
    trocar("/api/contratos/1/cabecalho", () => { throw new Error("falhou"); });
    pagina();
    expect(await screen.findByText(/não pertence a esta obra\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver as medições da obra" }).getAttribute("href")).toBe("/obras/1/medicoes");
    expect(screen.queryByText(/não pertence a Obra/)).toBeNull();
  });

  it("a linha do tempo mostra Planilha/carta, Boletim (pedido, aprovado, diferença e o PDF) e Assinatura", async () => {
    responder({ "/api/contratos/1/medicoes": [COM_BOLETIM] });
    pagina();
    const tempo = await screen.findByRole("region", { name: "Linha do tempo" });
    await waitFor(() => expect(tempo.textContent).toContain("Boletim nº 7"));
    const itens = [...tempo.querySelectorAll("li")].map(li => li.textContent ?? "").reverse();
    expect(itens.findIndex(t => t.includes("Planilha/carta enviada"))).toBeLessThan(itens.findIndex(t => t.includes("Boletim nº 7")));
    expect(itens.findIndex(t => t.includes("Boletim nº 7"))).toBeLessThan(itens.findIndex(t => t.includes("assinado no DocuSign")));
    const boletim = itens.find(t => t.includes("Boletim nº 7"))!;
    // o R$ não se separa do valor na quebra de linha
    expect(boletim).toContain("aprovado R$ 12.000,01");
    expect(boletim).toContain("pedido R$ 12.345,67");
    expect(boletim).toContain("diferença -R$ 345,66");
    expect(within(tempo).getByRole("link", { name: "Ver o boletim" }).getAttribute("href")).toBe("/api/medicoes/5/boletins/9");
  });

  it("#925: o boletim novo mora na Análise do órgão feita; “Mais ações” não tem assinatura nem envio dos assinados", async () => {
    responder({ "/api/contratos/1/medicoes": [COM_BOLETIM], "/api/medicoes/5": { envio_assinados: { disponivel: true, motivo: null,
      reajuste: null, limite: 1, limite_recusa: "x", envios: [], reserva: null } } });
    pagina();
    await painel("Espelhos");
    fireEvent.click(aba(/^Análise do órgão, feito/));
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).getByRole("button", { name: "Registrar boletim novo" })).toBeTruthy();
    expect(within(corpo).queryByRole("button", { name: /assinad/ })).toBeNull();
    await abrirMenu();
    for (const fora of ["Registrar assinatura", "Enviar documentos assinados", "Registrar envio dos assinados por fora", "Registrar boletim novo"]) {
      expect(itensDoMenu()).not.toContain(fora);
    }
  });

  it("sem o passo Análise do órgão, “Aceitar a diferença” fica em Mais ações até a diferença ser aceita (issue #288)", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...COM_BOLETIM, com_envio_planilha: false }] });
    const p = pagina();
    await abrirMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Aceitar a diferença" }));
    expect(within(screen.getByRole("dialog", { name: "Aceitar a diferença" })).getByRole("form", { name: "Aceitar a diferença" })).toBeTruthy();
    p.unmount();
    responder({ "/api/contratos/1/medicoes": [{ ...COM_BOLETIM, com_envio_planilha: false, diferenca_aceita: { atesto_id: 9,
      justificativa: "glosa de itens", usuario: "Eng", criado_em: "2026-11-08 10:00:00", diferenca_centavos: -34566 } }] });
    pagina();
    await abrirMenu();
    expect(itensDoMenu()).not.toContain("Aceitar a diferença");
    // a diferença aceita leva o selo na faixa
    expect(within(faixa()).getByText("aceita")).toBeTruthy();
  });

  // dizia "Sem conexão com o servidor", com a diferença aceita
  it("“Aceitar a diferença” com a resposta perdida: com o servidor de volta, a janela fecha e a página relê", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
      let fora = false;
      const extra: Record<string, unknown> = { "/api/contratos/1/medicoes": [{ ...COM_BOLETIM, com_envio_planilha: false }], "/api/medicoes/5": { diferenca_aceita: null } };
      responder(extra);
      const base = api.getMockImplementation()!;
      api.mockImplementation(async (url: string, op?: RequestInit) => {
        if (fora) throw QUEDA;
        if (!url.endsWith("/diferenca-aceita")) return base(url, op);
        extra["/api/medicoes/5"] = { diferenca_aceita: { atesto_id: 9, ...JSON.parse(op!.body as string) } };
        fora = true;
        throw QUEDA;
      });
      render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
      await abrirMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Aceitar a diferença" }));
      const janela = within(screen.getByRole("dialog", { name: "Aceitar a diferença" }));
      fireEvent.change(janela.getByLabelText(/^Motivo/), { target: { value: "glosa de itens não executados" } });
      await act(async () => { fireEvent.click(janela.getByRole("button", { name: "Aceitar a diferença" })); });
      expect(janela.getByRole("alert").textContent).toBe("Não foi possível confirmar se a diferença foi aceita. Sem conexão com o servidor.");
      const antes = leituras("/api/contratos/1/medicoes").length;
      fora = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(MS_PERGUNTA); });
      expect(await screen.findByText("Diferença aceita.")).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(leituras("/api/contratos/1/medicoes").length).toBeGreaterThan(antes);
    } finally { vi.useRealTimers(); }
  });

  it("a capa do SMO divergente do cadastro avisa no alto e se aceita em Mais ações (issue #286)", async () => {
    const frase = "Acumulado a preços iniciais até a 7ª medição: capa do SMO diz R$ 10.001,01, soma das medições diz R$ 10.001,00";
    responder({ "/api/contratos/1/medicoes": [{ ...COM_BOLETIM, com_envio_planilha: false, valor_atestado_centavos: 1234567,
      capa_divergencias: [frase] }] });
    const p = pagina();
    await waitFor(() => expect(textosDosAvisos()).toEqual([frase]));
    await abrirMenu();
    expect(itensDoMenu()).toContain("Aceitar a diferença");
    p.unmount();
    responder({ "/api/contratos/1/medicoes": [{ ...COM_BOLETIM, com_envio_planilha: false, valor_atestado_centavos: 1234567,
      capa_divergencias: [] }] });
    pagina();
    await abrirMenu();
    expect(screen.queryByText(frase)).toBeNull();
    expect(itensDoMenu()).not.toContain("Aceitar a diferença");
  });
});

describe("Página da medição: o boletim de outra obra", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  it("diz de que contrato é a capa, numa linha, sem nada a aceitar", async () => {
    const frase = "A capa deste boletim é do contrato 82/2025, e o desta obra é o 1/2026";
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "boletim_recebido", com_envio_planilha: false,
      valor_protocolado_centavos: 1234567, valor_atestado_centavos: 1234567, capa_divergencias: [], capa_outra_obra: frase }] });
    pagina();
    await waitFor(() => expect(textosDosAvisos().filter(t => t?.includes("82/2025"))).toHaveLength(1));
    expect(textosDosAvisos().join(" ")).toContain(`${frase}.`);
  });
});

// issue #508: as abas dos passos
describe("Página da medição: as abas dos passos (issue #508)", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const SINFRA = { ...MEDICAO, com_envio_planilha: true, planilha_enviada_em: "2026-11-05" };

  it("a aba da vez segue o estado da medição, com os seis passos onde a planilha/carta vai ao órgão", async () => {
    const casos: [string, string][] = [["planilha_gerada", "Planilha e carta"], ["planilha_enviada", "Análise do órgão"],
      ["boletim_recebido", "Espelhos"], ["espelho_gerado", "Espelhos"], ["espelho_enviado", "Notas"],
      ["nota_emitida", "Envio da nota"], ["protocolada", "Pagamento"]];
    for (const [estado, passo] of casos) {
      responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...SINFRA, estado }],
        "/api/medicoes/5": detalhePlanilha(estado) });
      pagina();
      await waitFor(() => expect(daVez()).toBe(passo));
      expect(await painel(passo)).toBeTruthy();
      expect(nomesDasAbas()).toEqual(["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento"]);
      cleanup();
    }
  });

  it("a aba feita leva o visto e a data; a futura fica fechada, sem data", async () => {
    responder({ "/api/contratos/1/espelho": { espelhos: [{ id: 3, numero: 1, versao: 1, situacao: "vigente", criado_em: "2026-11-10 12:00:00",
      criado_por_nome: null, medicoes: [{ id: 5, tipo: "execucao" }], envio: { enviado_em: "2026-11-11", remetente: "x" } }], regra: { situacao: "ativa" } },
      "/api/contratos/1/medicoes": [{ ...SINFRA, estado: "espelho_enviado", atestado_em: "2026-11-09",
        boletins: [{ id: 9, tem_arquivo: true, atestado_em: "2026-11-09" }] }] });
    pagina();
    await waitFor(() => expect(aba("Planilha e carta, feito em 05/11/2026")).toBeTruthy());
    expect(aba("Análise do órgão, feito em 09/11/2026")).toBeTruthy();
    const espelhos = aba("Espelhos, feito em 11/11/2026");
    expect(espelhos.querySelector(".k-passos__visto")).not.toBeNull();
    expect(aba("Notas").getAttribute("aria-current")).toBe("step");
    const pagamento = aba("Pagamento");
    expect(pagamento.getAttribute("aria-disabled")).toBe("true");
    expect(pagamento.querySelector(".k-passos__visto")).toBeNull();
  });

  // issue #798: o espelho que foi ao faturamento por fora tem o dia informado no registro, sem e-mail do sistema
  const POR_FORA = { "/api/contratos/1/espelho": { espelhos: [{ id: 3, numero: 1, versao: 1, situacao: "vigente", criado_em: "2026-11-12 12:00:00",
    criado_por_nome: null, medicoes: [{ id: 5, tipo: "execucao" }], envio: null,
    envio_externo: { enviado_em: "2026-11-10", observacao: null, registrado_em: "2026-11-12 13:00:00", registrado_por_nome: "Operação" } }],
    regra: { situacao: "ativa" } } };

  it("a aba Espelhos leva o dia do envio feito por fora (#798)", async () => {
    responder({ ...POR_FORA, "/api/contratos/1/medicoes": [{ ...SINFRA, estado: "espelho_enviado", atestado_em: "2026-11-09",
      boletins: [{ id: 9, tem_arquivo: true, atestado_em: "2026-11-09" }] }] });
    pagina();
    await waitFor(() => expect(aba("Espelhos, feito em 10/11/2026")).toBeTruthy());
    expect(aba("Notas").getAttribute("aria-current")).toBe("step");
  });

  it("medição cancelada depois do registro por fora: a aba Espelhos continua feita, com a data (#798)", async () => {
    responder({ ...POR_FORA, "/api/contratos/1/medicoes": [{ ...SINFRA, estado: "cancelada", atestado_em: "2026-11-09",
      boletins: [{ id: 9, tem_arquivo: true, atestado_em: "2026-11-09" }] }] });
    pagina();
    const espelhos = await waitFor(() => aba("Espelhos, feito em 10/11/2026"));
    expect(espelhos.querySelector(".k-passos__visto")).not.toBeNull();
    // o que nao aconteceu fica sem o visto
    expect(aba("Notas").querySelector(".k-passos__visto")).toBeNull();
    expect(daVez()).toBeNull();
  });

  it("na obra sem planilha/carta ao órgão, as abas começam em Espelhos, com quatro passos", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "prevista", com_envio_planilha: false }] });
    const { container } = pagina();
    await painel("Espelhos");
    expect(nomesDasAbas()).toEqual(["Espelhos", "Notas", "Envio da nota", "Pagamento"]);
    expect(daVez()).toBe("Espelhos");
    // a prevista segue pelo formulário do espelho (o "Iniciar esta medição" é do passo Planilha e carta)
    expect(container.querySelector("[data-espelho]")!.getAttribute("data-abre-form")).toBe("true");
    expect(container.querySelector("[data-passo-planilha]")).toBeNull();
  });

  it("clicar na aba feita mostra o passo no lugar do atual; “Ir ao passo atual” volta", async () => {
    responder({ "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [{ ...SINFRA, estado: "planilha_enviada" }],
      "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    const { container } = pagina();
    await painel("Análise do órgão");
    fireEvent.click(aba(/^Planilha e carta, feito/));
    expect(await painel("Planilha e carta")).toBeTruthy();
    expect(container.querySelector("[data-passo-planilha='5']")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ir ao passo atual (Análise do órgão)" }));
    expect(await painel("Análise do órgão")).toBeTruthy();
  });
});

describe("Página da medição: Análise do órgão, Espelhos e Notas", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });
  const ENVIADA = { ...MEDICAO, estado: "planilha_enviada", com_envio_planilha: true, planilha_enviada_em: "2026-11-05",
    valor_protocolado_centavos: 200000000 };
  const PROC = { id: 4, codigo: "c", link: "https://siga.exemplo.com.br/p/4", numero: "PRO-2026/0001", nome: null, contrato_id: 1,
    obra: "Hospital", medicao_id: 5, medicao_titulo: "23ª Medição", protocolo_id: null, situacao: null, setor: "Fiscalização",
    caixa_entrada: false, com_quem: "fiscal do contrato", desde: "2026-11-06T13:20:00Z", dias_uteis: 1, hoje: 0, ultima: null, protocolado_em: null,
    movimentacoes: [{ data: "2026-11-05T19:53:00Z", evento: "Protocolo recebido", cad_lotacao: "PROT/ORGAO", cad_pessoa: "", at_lotacao: "PROT/ORGAO", at_pessoa: "" }] };
  const SIGA = { lido_em: "2026-11-07T18:17:00Z", atrasado: false, processos: [{ ...PROC, id: 3, medicao_id: 99, numero: "OUTRO" }, PROC],
    pode_atualizar: true, robo: { estado: "parado", rodada: null, pedidos: [], avisos: [] } };
  const BASE = { "/api/contratos/1/espelho": ATIVA, "/api/contratos/1/medicoes": [ENVIADA], "/api/siga?obra=1": SIGA };

  it("#925: a Análise mostra onde está o processo, e o Resumo leva ao histórico dele na tela SIGA", async () => {
    responder({ ...BASE, "/api/medicoes/5": detalhePlanilha("planilha_enviada", { planilha_siga: { data: "2026-11-05", numero: "PRO-2026/0001" } }) });
    pagina();
    const corpo = await painel("Análise do órgão");
    await waitFor(() => expect(within(corpo).getByRole("link", { name: /Abrir no SIGA/ }).getAttribute("href")).toBe(PROC.link));
    const resumo = screen.getByRole("region", { name: "Resumo" });
    await waitFor(() => expect(within(resumo).getByRole("link", { name: PROC.numero }).getAttribute("href")).toBe(`/siga?processo=${PROC.id}`));
    expect(within(resumo).getByText("Processo no SIGA")).toBeTruthy();
  });

  it("o SIGA que não respondeu diz a falha na Análise (antes o bloco sumia), e Tentar novamente traz o processo", async () => {
    responder({ ...BASE, "/api/medicoes/5": detalhePlanilha("planilha_enviada", { planilha_siga: { data: "2026-11-05", numero: "PRO-2026/0001" } }) });
    trocar("/api/siga?obra=1", () => { throw new Error("fora do ar"); });
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(await within(corpo).findByText("Não foi possível ler o SIGA agora.")).toBeTruthy();
    trocar("/api/siga?obra=1", () => SIGA);
    fireEvent.click(within(corpo).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(within(corpo).getByRole("link", { name: /Abrir no SIGA/ }).getAttribute("href")).toBe(PROC.link));
  });

  it("revisão enviada: “Enviada em” e a data da Planilha e carta são as do envio mais recente (gate Sol, PR #553)", async () => {
    responder({ ...BASE, "/api/contratos/1/medicoes": [{ ...ENVIADA, planilha_enviada_em: "2026-10-01", planilha_ultimo_envio_em: "2026-11-05" }],
      "/api/medicoes/5": detalhePlanilha("planilha_enviada", { planilha_enviada_em: "2026-10-01" }) });
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).getByText("Enviada em").nextElementSibling!.textContent).toBe("05/11/2026");
    expect(aba("Planilha e carta, feito em 05/11/2026")).toBeTruthy();
  });

  // o formulário "Solicitação de revisão" (PassoAnalise): motivo, ofício e planilha
  async function registrarRevisao(corpo: HTMLElement) {
    fireEvent.click(await within(corpo).findByRole("button", { name: "Registrar solicitação de revisão" }));
    const caixa = within(corpo).getByRole("region", { name: "Solicitação de revisão" });
    fireEvent.change(within(caixa).getByLabelText(/Motivo/), { target: { value: "Fiscal pediu ajuste" } });
    const arquivos = caixa.querySelectorAll("input[type=file]");
    fireEvent.change(arquivos[0], { target: { files: [new File(["%PDF-1.4"], "o.pdf", { type: "application/pdf" })] } });
    fireEvent.change(arquivos[1], { target: { files: [new File(["PK"], "p.pdf")] } });
    fireEvent.click(within(caixa).getByRole("button", { name: "Registrar revisão" }));
  }

  it("a solicitação de revisão grava a nova versão da planilha e a página confere a planilha/carta de novo", async () => {
    responder({ ...BASE, "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    apiForm.mockResolvedValue({ ok: true });
    pagina();
    await registrarRevisao(await painel("Análise do órgão"));
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    const [url, fd] = apiForm.mock.calls[0] as [string, FormData];
    expect(url).toBe("/api/medicoes/5/planilhas");
    expect(fd.get("motivo")).toBe("Fiscal pediu ajuste");
    await waitFor(() => expect(leituras("/api/medicoes/5").length).toBeGreaterThanOrEqual(2));
  });

  it("depois de gravar a revisão, nada se oferece até o detalhe novo chegar (gate Sol, PR #553)", async () => {
    let lidas = 0;
    responder(BASE);
    trocar("/api/medicoes/5", () => (++lidas === 1 ? detalhePlanilha("planilha_enviada") : new Promise(() => {})));
    apiForm.mockResolvedValue({ ok: true });
    pagina();
    const corpo = await painel("Análise do órgão");
    await waitFor(() => expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull());
    await registrarRevisao(corpo);
    await waitFor(() => expect(lidas).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Registrar solicitação de revisão" })).toBeNull());
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBe("true");
  });

  it("a revisão relê a página duas vezes seguidas: se só a segunda falha, o alto avisa, e recarregar tira o aviso", async () => {
    let lidas = 0;
    responder({ ...BASE, "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    trocar("/api/contratos/1/medicoes", () => { if (++lidas === 3) throw new ApiErro(503, "Servidor indisponível"); return [ENVIADA]; });
    apiForm.mockResolvedValue({ ok: true });
    pagina();
    await registrarRevisao(await painel("Análise do órgão"));
    await waitFor(() => expect(lidas).toBe(3));
    expect(await screen.findByText("Salvo, mas a página não foi recarregada.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(lidas).toBe(4));
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByText("Salvo, mas a página não foi recarregada.")).toBeNull();
  });

  // quem age no meio ou no pe' do passo nao ve o alto da pagina: so' lia "Versão 2 registrada", com o formulario de antes
  it("a releitura que falha avisa também na mensagem flutuante, com o botão que relê", async () => {
    let lidas = 0;
    responder({ ...BASE, "/api/medicoes/5": detalhePlanilha("planilha_enviada") });
    trocar("/api/contratos/1/medicoes", () => { if (++lidas === 3) throw new ApiErro(503, "Servidor indisponível"); return [ENVIADA]; });
    apiForm.mockResolvedValue({ ok: true });
    render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
    await registrarRevisao(await painel("Análise do órgão"));
    const flutuante = await waitFor(() => { const x = document.querySelector<HTMLElement>(".k-toast--alerta"); expect(x).not.toBeNull(); return x!; });
    expect(flutuante.textContent).toContain("Salvo, mas a página não foi recarregada.");
    fireEvent.click(within(flutuante).getByRole("button", { name: "Recarregar a página" }));
    await waitFor(() => expect(lidas).toBe(4));
    await waitFor(() => expect(screen.queryByText("Salvo, mas a página não foi recarregada.")).toBeNull());
  });

  it("Espelhos: o total se confere com o aprovado de cada medição (senão o pedido)", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_gerado", valor_atestado_centavos: 999999 },
      { ...MEDICAO, id: 6, tipo: "reajuste", estado: "espelho_gerado", valor_protocolado_centavos: 50001 }] });
    pagina();
    const corpo = await painel("Espelhos");
    const refs = JSON.parse(corpo.querySelector("[data-espelho]")!.getAttribute("data-referencias")!);
    expect(refs).toEqual({ 5: { valor: 999999, fonte: "aprovado" }, 6: { valor: 50001, fonte: "pedido" } });
  });

  it("Notas: as notas fiscais e a fatura do consórcio da medição", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "espelho_enviado" }] });
    pagina();
    const corpo = await painel("Notas");
    expect(await within(corpo).findByRole("heading", { name: "Notas fiscais" })).toBeTruthy();
    expect(corpo.querySelector("[data-medicao='5']")).not.toBeNull();
    expect(corpo.querySelector("[data-frc='5']")).not.toBeNull();
  });
});

describe("MT-PAR: o passo do boletim antes do espelho (issue #753)", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });
  const MT = { ...MEDICAO, numero: 7, estado: "prevista", passos: [2, 3, 4, 5, 6], boletim_modelo: "mtpar",
    boletim_pendente: false, boletins: [] };

  it("as abas começam em Análise do órgão, com o boletim para anexar; os Espelhos abrem a pedido, antes do boletim", async () => {
    responder({ "/api/contratos/1/medicoes": [MT] });
    const { container } = pagina();
    const corpo = await painel("Análise do órgão");
    expect(nomesDasAbas()).toEqual(["Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento"]);
    expect(daVez()).toBe("Análise do órgão");
    const cartao = within(corpo).getByRole("region", { name: "Boletim" });
    expect(cartao.closest("form")!.textContent).toContain("Não anexado");
    // o espelho não aparece sozinho antes do boletim: o passo não trava, segue a pedido
    expect(container.querySelector("[data-espelho]")).toBeNull();
    expect(aba("Espelhos").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(aba("Espelhos"));
    await painel("Espelhos");
    expect(container.querySelector("[data-espelho]")).not.toBeNull();
    // o boletim mora no passo dele: "Mais ações" não repete o ato, e não há aviso com o passo existindo
    await abrirMenu();
    expect(itensDoMenu().some(x => /boletim/.test(x ?? ""))).toBe(false);
    expect(screen.queryByText(/Boletim não anexado/)).toBeNull();
  });

  it("com o boletim, a vez é do espelho; o passo do boletim fica feito, com o valor e o PDF", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MT, estado: "boletim_recebido", valor_atestado_centavos: 12345679,
      atestado_em: "2026-10-01", boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 12345679, atestado_em: "2026-10-01" }] }] });
    pagina();
    await painel("Espelhos");
    expect(daVez()).toBe("Espelhos");
    fireEvent.click(aba("Análise do órgão, feito em 01/10/2026"));
    const corpo = await painel("Análise do órgão");
    expect(corpo.textContent).toContain("123.456,79");
    expect(within(corpo).getByRole("link", { name: "Abrir o PDF" }).getAttribute("href")).toBe("/api/medicoes/5/boletins/9");
    expect(within(corpo).getByRole("button", { name: "Registrar boletim novo" })).toBeTruthy();
  });

  it("#boletim passa o foco ao formulário do passo do boletim; com o boletim já anexado, abre o boletim novo", async () => {
    irPara("boletim");
    responder({ "/api/contratos/1/medicoes": [MT] });
    pagina();
    const cartao = within(await painel("Análise do órgão")).getByRole("region", { name: "Boletim" });
    await waitFor(() => expect(cartao.closest("form")!.contains(document.activeElement)).toBe(true));
    cleanup();
    irPara("boletim");
    responder({ "/api/contratos/1/medicoes": [{ ...MT, estado: "boletim_recebido", valor_atestado_centavos: 12345679,
      atestado_em: "2026-10-01", boletins: [{ id: 9, tem_arquivo: true, valor_centavos: 12345679, atestado_em: "2026-10-01" }] }] });
    pagina();
    const corpo = await painel("Análise do órgão");
    expect(within(corpo).queryByRole("button", { name: "Registrar boletim novo" })).toBeNull();
    await waitFor(() => expect(within(corpo).getByRole("region", { name: "Boletim" }).closest("form")!
      .contains(document.activeElement)).toBe(true));
    // a ancora vale uma vez: voltar a' aba nao reabre o formulario da metade
    fireEvent.click(aba("Espelhos"));
    await painel("Espelhos");
    fireEvent.click(aba(/^Análise do órgão/));
    expect(within(await painel("Análise do órgão")).getByRole("button", { name: "Registrar boletim novo" })).toBeTruthy();
  });

  it("a medição que seguiu sem o boletim avisa, com o link para o passo; com o passo aberto, o aviso sai", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MT, estado: "nota_emitida", nota_emitida_em: "2026-10-02", boletim_pendente: true }] });
    pagina();
    await painel("Envio da nota");
    expect(textosDosAvisos()).toEqual(["Boletim não anexado."]);
    const link = within(avisos()!).getByRole("link", { name: "Anexar o boletim" });
    expect(link.getAttribute("href")).toBe("/obras/1/medicoes/5#passo-2");
    fireEvent.click(link);
    expect(within(await painel("Análise do órgão")).getByRole("region", { name: "Boletim" })).toBeTruthy();
    expect(screen.queryByText("Boletim não anexado.")).toBeNull();
  });

  it("#1090: no par, o aviso diz \"Boletim da 26ª Medição\" e \"Boletim do Reajuste\"", async () => {
    const MED = { ...MT, estado: "nota_emitida", nota_emitida_em: "2026-10-02", boletim_pendente: true };
    const REAJ = { ...MED, id: 6, tipo: "reajuste", valor_protocolado_centavos: 50000 };
    const metade = (id: number, tipo: string) => ({ medicao_id: id, tipo, titulo: "x", estado: "nota_emitida", faltam: 0,
      esperadas: [], completa: true, espera: null, liberacao: null });
    responder({ "/api/contratos/1/medicoes": [MED, REAJ],
      "/api/medicoes/5/par": { junta: false, orgao: "MT-PAR", metades: [metade(5, "execucao"), metade(6, "reajuste")] } });
    pagina();
    await painel("Envio da nota");
    await waitFor(() => expect(textosDosAvisos()).toEqual(["Boletim da 7ª Medição não anexado.",
      "Boletim do reajuste da 7ª Medição não anexado."]));
  });

  it("nos outros órgãos nada muda: sem o modelo da MT-PAR não há passo do boletim nem aviso", async () => {
    responder({ "/api/contratos/1/medicoes": [{ ...MEDICAO, estado: "nota_emitida", nota_emitida_em: "2026-10-02",
      passos: [3, 4, 5, 6], boletim_modelo: null, boletim_pendente: false }] });
    pagina();
    await painel("Envio da nota");
    expect(screen.queryByText(/Boletim não anexado/)).toBeNull();
    await abrirMenu();
    expect(itensDoMenu()).toContain("Registrar boletim");
  });
});

// 06/12/2026: a fileira dos passos era sempre caixa de rolagem; por causa da dica do Pagamento (abre por baixo) ela rolava
// tambem para cima, e a roda do mouse escondia os nomes. Agora so' rola (de lado) quando os passos nao cabem.
describe("Página da medição: a fileira dos passos só rola quando não cabe", () => {
  afterEach(cleanup);
  function faixaCom(larguraDaFaixa: number, bordaDoUltimo: number) {
    const rect = (right: number) => ({ left: 0, right, top: 0, bottom: 48, width: right, height: 48, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const clientWidth = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("k-passos") ? larguraDaFaixa : 0;
    });
    const caixa = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return rect(this.tagName === "LI" ? bordaDoUltimo : larguraDaFaixa);
    });
    const { container } = render(<FaixaDosPassos><ol><li>Planilha e carta</li><li>Pagamento</li></ol></FaixaDosPassos>);
    clientWidth.mockRestore(); caixa.mockRestore();
    return container.querySelector(".k-passos")!;
  }

  it("cabendo, a fileira não é caixa de rolagem", () => {
    expect(faixaCom(677, 620).getAttribute("data-estado")).toBeNull();
  });

  it("sem caber, rola de lado", () => {
    expect(faixaCom(400, 620).getAttribute("data-estado")).toBe("rola");
  });

  it("um passo que alarga depois de montado (visto de feito, fonte) liga a rolagem no desenho seguinte", () => {
    let borda = 620;
    const rect = (right: number) => ({ left: 0, right, top: 0, bottom: 48, width: right, height: 48, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const clientWidth = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("k-passos") ? 677 : 0;
    });
    const caixa = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return rect(this.tagName === "LI" ? borda : 677);
    });
    const passos = (feito: boolean) => <FaixaDosPassos><ol><li>Planilha e carta</li><li>{feito ? "✓ " : ""}Pagamento</li></ol></FaixaDosPassos>;
    const { container, rerender } = render(passos(false));
    expect(container.querySelector(".k-passos")!.getAttribute("data-estado")).toBeNull();
    borda = 700;
    rerender(passos(true));
    clientWidth.mockRestore(); caixa.mockRestore();
    expect(container.querySelector(".k-passos")!.getAttribute("data-estado")).toBe("rola");
  });
});

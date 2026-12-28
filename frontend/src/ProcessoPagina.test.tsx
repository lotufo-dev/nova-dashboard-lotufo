import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { ProvedorMensagens } from "./mensagemFlutuante";
import ProcessoPagina from "./ProcessoPagina";
import { guardarBuscaDaLista, type DetalheProcesso, type MedicaoDoProcesso, type Movimentacao, type ProcessoDetalhe, type Robo, type TipoMovimentacao } from "./siga";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// A pagina do processo do SIGA (04/12/2026, prototipo processo/final-kit). Hoje e' quinta, 03/12/2026, 11h30 em
// Cuiaba. Obras, pessoas e processos ficticios.
const AGORA = new Date("2026-12-03T15:30:00Z");
const tipoDe = (evento: string): TipoMovimentacao => {
  const e = evento.toLowerCase();
  return e.startsWith("transfer") ? "transferencia" : e.startsWith("recebimento") ? "recebimento"
    : e.startsWith("juntada") ? "juntada" : e.startsWith("marca") ? "marcacao" : "outras";
};
const mov = (data: string, evento: string, extra: Partial<Movimentacao> = {}): Movimentacao => ({
  data, evento, tipo: tipoDe(evento), cad_lotacao: "COFIN/ORGAO", cad_pessoa: "Fulano", at_lotacao: "", at_pessoa: "", ...extra });
const medicao = (extra: Partial<MedicaoDoProcesso> = {}): MedicaoDoProcesso => ({
  id: 32, contrato_id: 8, titulo: "2ª Medição", estado: "boletim_recebido", competencia: "2026-10", passo: 3, passo_nome: "Espelho",
  com_quem: "lotufo", acao: "gerar_espelho", outros_processos: [], ...extra });
const MOVS = [
  mov("2026-11-14T09:00:00-04:00", "Juntada | documento ORGAO-DIC-2026/00001"),
  mov("2026-11-16T15:00:00-04:00", "Transferência", { at_lotacao: "GABIN/ORGAO" }),
  mov("2026-11-17T10:00:00-04:00", "Recebimento", { cad_lotacao: "GABIN/ORGAO", cad_pessoa: "Sicrano" }),
  mov("2026-12-02T10:00:00-04:00", "Marcação", { cad_lotacao: "GABIN/ORGAO", cad_pessoa: "Beltrano", nova: true }),
];
const processo = (extra: Partial<ProcessoDetalhe> = {}): ProcessoDetalhe => ({
  id: 2, codigo: "BETA00002", link: "https://siga.exemplo.com.br/acompanhar?n=BETA00002", numero: "SINFRA-PRO-2026/00002",
  nome: "MEDICAO 2 OBRA BETA CONSTRUTORA ALFA LTDA", contrato_id: 8, obra: "Obra Beta", contratante: "SINFRA", orgao_sub: "SUEF III",
  categoria: "medicoes", categoria_a_conferir: null, complemento: null, o_que_e: "2ª Medição", medicao_id: 32, medicao_titulo: "2ª Medição",
  protocolo_id: null, situacao: "2º Volume - Aguardando Andamento [GABIN, [X]]", encerrado: null, setor: "GABIN", caixa_entrada: false,
  com_quem: "Fulano", desde: "2026-11-17T10:00:00-04:00", dias_uteis: 12, dias_sem_movimentacao: 12, hoje: 0, situacao_tempo: "critico",
  ultima: MOVS[2], protocolado_em: "2026-11-02T09:00:00-04:00", movimentacoes: MOVS, lido_em: "2026-12-03T15:00:00+00:00",
  vinculo: { por: "Engenharia de Exemplo", em: "2026-11-01T10:00:00-04:00" },
  medicoes: [medicao()], novas: 1, protocolo_novo_pendente: false, ...extra });
const PARADO: Robo = { estado: "parado", rodada: null, pedidos: [], avisos: [] };
const detalhe = (p: ProcessoDetalhe, extra: Partial<DetalheProcesso> = {}): DetalheProcesso => ({
  processo: p, lido_em: "2026-12-03T15:00:00+00:00", atrasado: false, robo: PARADO, pode_atualizar: false,
  limites: { dias_atencao: 5, dias_critico: 10 }, ...extra });
const OBRAS = [
  { id: 9, orgao: "SEDUC", numero_instrumento: "IC 9/2026", obra: "Obra Gama", estado: "ativo" },
  { id: 7, orgao: "SINFRA - SUEF II", numero_instrumento: "IC 7/2026", obra: "Obra Alfa", estado: "ativo" },
  { id: 8, orgao: "SINFRA - SUEF III", numero_instrumento: "IC 8/2026", obra: "Obra Beta", estado: "ativo" },
];

const ir = vi.fn();
let atual: DetalheProcesso;
let respostas: Record<string, unknown> = {};
function servir(d: DetalheProcesso, mais: Record<string, unknown> = {}) {
  atual = d;
  respostas = mais;
  api.mockImplementation(async (caminho: string) => {
    if (caminho === `/api/siga/processos/${atual.processo.id}`) return atual;
    if (caminho in respostas) {
      const r = respostas[caminho];
      if (r instanceof Error) throw r;
      return typeof r === "function" ? (r as () => unknown)() : r;
    }
    throw new Error(`sem resposta para ${caminho}`);
  });
}
const mostrar = async (d: DetalheProcesso, opcoes: { podeEditar?: boolean; perfil?: string; mais?: Record<string, unknown> } = {}) => {
  servir(d, opcoes.mais);
  render(<ProvedorMensagens><ProcessoPagina id={d.processo.id} ir={ir} podeEditar={opcoes.podeEditar ?? true} perfil={opcoes.perfil ?? "engenharia"} /></ProvedorMensagens>);
  await screen.findByRole("region", { name: "Localização do processo" });
};
const faixa = () => screen.getByRole("region", { name: "Localização do processo" });
const cartao = () => screen.getByRole("region", { name: "Processo" });
const movimentacoes = () => screen.getByRole("region", { name: "Movimentações" });
const valorDoPar = (rotulo: string) => [...cartao().querySelectorAll(".k-pares__par")].find(p => p.querySelector("dt")?.textContent === rotulo)?.querySelector("dd");
const itensDaLinha = () => [...movimentacoes().querySelectorAll(".k-linha-tempo__item")];
const dias = () => [...movimentacoes().querySelectorAll(".k-linha-tempo__dia")].map(d => d.textContent);
const postado = (caminho: string) => api.mock.calls.filter(c => c[0] === caminho).map(c => JSON.parse(c[1].body));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  guardarBuscaDaLista({});
});
afterEach(() => { cleanup(); api.mockReset(); ir.mockReset(); vi.useRealTimers(); });

describe("ProcessoPagina: cabeçalho e faixa", () => {
  it("título obra · o que é, com o nº e o copiar; o trecho SIGA volta à lista com os filtros de onde se veio", async () => {
    guardarBuscaDaLista({ categoria: "medicoes" });
    await mostrar(detalhe(processo()));
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Obra Beta · 2ª Medição · nº SINFRA-PRO-2026/00002");
    // sem `navigator.clipboard` (o sistema aberto por http), a copia vai pelo caminho antigo; o jsdom nao tem nenhum dos dois
    const copiar = () => fireEvent.click(within(h1).getByRole("button", { name: "Copiar o nº SINFRA-PRO-2026/00002" }));
    copiar();
    expect((await within(h1).findByRole("status")).textContent).toBe("Não foi possível copiar: selecione o número");
    let copiado = "";
    document.execCommand = () => { copiado = document.querySelector("textarea")!.value; return true; };
    try {
      copiar();
      await waitFor(() => expect(within(h1).getByRole("status").textContent).toBe("Copiado"));
      expect(copiado).toBe("SINFRA-PRO-2026/00002");
    } finally { delete (document as { execCommand?: unknown }).execCommand; }
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(caminho).getByRole("link", { name: "SIGA" }).getAttribute("href")).toBe("/siga?categoria=medicoes");
    expect(within(caminho).getByRole("tooltip").textContent).toBe("Volta à lista com Medições · todos os contratantes · todas as obras");
  });

  it("onde está, há quanto tempo sem movimentação (com o critério na dica), desde quando e a marcação que não conta", async () => {
    await mostrar(detalhe(processo()));
    expect(faixa().querySelector(".k-titulo-bloco")?.textContent).toBe("GABIN (2º Volume) · com Fulano");
    const selo = within(faixa()).getByText("Sem movimentação há 12 dias úteis");
    expect(selo.classList.contains("k-selo--ruim")).toBe(true);
    expect(within(faixa()).getByRole("tooltip").textContent)
      .toBe("5 dias úteis sem movimentação: atenção · 10: crítico · marcações e anotações não entram na contagem");
    expect(within(faixa()).getByText("no setor desde 17/11/2026 · a marcação de 02/12 não entra na contagem de dias")).toBeTruthy();
  });

  it("parado para quem edita: a cobrança é fora do sistema, e antes dela a ação pendente da Lotufo; a diretoria não vê", async () => {
    await mostrar(detalhe(processo()));
    expect(within(faixa()).getByText("A cobrança ao órgão é feita fora do sistema. Antes da cobrança, há uma ação pendente da Lotufo na 2ª Medição: Gerar espelho.")).toBeTruthy();
    cleanup();
    await mostrar(detalhe(processo()), { podeEditar: false });
    expect(within(faixa()).queryByText(/A cobrança ao órgão/)).toBeNull();
  });

  it("um só botão azul: Abrir no SIGA, quando não há o que decidir; Registrar boletim desta medição na medição que espera o boletim", async () => {
    await mostrar(detalhe(processo()));
    const siga = within(faixa()).getByRole("link", { name: "Abrir no SIGA" });
    expect(siga.getAttribute("href")).toBe("https://siga.exemplo.com.br/acompanhar?n=BETA00002");
    expect(siga.classList.contains("k-botao--cheio")).toBe(true);
    cleanup();
    await mostrar(detalhe(processo({ medicoes: [medicao({ estado: "planilha_enviada", passo: 2, passo_nome: "Análise do órgão", com_quem: "orgao", acao: "registrar_boletim" })] })));
    const boletim = within(faixa()).getByRole("link", { name: "Registrar boletim desta medição" });
    expect(boletim.getAttribute("href")).toBe("/obras/8/medicoes/32#passo-2");
    expect(boletim.classList.contains("k-botao--cheio")).toBe(true);
    // a dica diz o que o destino faz: abre o passo, sem prometer o formulario ja' aberto
    expect(within(faixa()).getAllByRole("tooltip", { hidden: true }).map(t => t.textContent))
      .toContain("A 2ª Medição está em Análise do órgão, aguardando o boletim. Abre a medição nesse passo, onde o boletim é registrado.");
    expect(faixa().textContent).not.toContain("formulário pronto");
    expect(within(faixa()).getByRole("link", { name: "Abrir no SIGA" }).classList.contains("k-botao--cheio")).toBe(false);
  });

  it("a revisão por enviar: a página pede o envio, sem dizer que aguarda o boletim nem oferecer o registro dele", async () => {
    await mostrar(detalhe(processo({ medicoes: [medicao({ estado: "planilha_enviada", passo: 1, passo_nome: "Planilha e carta", acao: "enviar_revisao" })] })));
    const med = valorDoPar("Medição")!;
    expect(within(med).getByRole("link", { name: "2ª Medição" }).getAttribute("href")).toBe("/obras/8/medicoes/32#passo-1");
    expect(within(med).getByText("Planilha e carta")).toBeTruthy();
    expect(within(med).getByText("Ação pendente: Enviar revisão")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/aguardando o boletim|Registrar boletim/);
    expect(within(faixa()).getByRole("link", { name: "Abrir no SIGA" }).classList.contains("k-botao--cheio")).toBe(true);
  });

  it("movimentado hoje: o selo verde e o que aconteceu hoje", async () => {
    const hoje = mov("2026-12-03T09:30:00-04:00", "Transferência", { at_lotacao: "COFIN/ORGAO" });
    await mostrar(detalhe(processo({ hoje: 1, situacao_tempo: "feito", dias_sem_movimentacao: 0, ultima: hoje, movimentacoes: [...MOVS, hoje] })));
    expect(within(faixa()).getByText("Movimentado hoje").classList.contains("k-selo--bom")).toBe(true);
    expect(within(faixa()).getByText("transferência hoje às 09:30 · no GABIN desde 17/11/2026 · 12 dias úteis")).toBeTruthy();
  });
});

describe("ProcessoPagina: o cartão Processo", () => {
  it("categoria, obra, contratante, a medição com competência, passo, ação pendente e o vínculo; protocolado e nome no SIGA", async () => {
    await mostrar(detalhe(processo()));
    expect(valorDoPar("Categoria")?.textContent).toBe("Medições");
    expect(within(valorDoPar("Obra")!).getByRole("link", { name: "Obra Beta" }).getAttribute("href")).toBe("/obras/8");
    expect(valorDoPar("Contratante")?.textContent).toBe("SINFRA · SUEF III");
    const med = valorDoPar("Medição")!;
    expect(within(med).getByRole("link", { name: "2ª Medição" }).getAttribute("href")).toBe("/obras/8/medicoes/32#passo-3");
    expect(med.textContent).toBe("2ª Medição" + "competência out/2026" + "Espelho · boletim registrado" + "Ação pendente: Gerar espelho"
      + "vinculada por Engenharia de Exemplo em 01/11/2026");
    expect(valorDoPar("Protocolado em")?.textContent).toBe("02/11/2026");
    const nome = within(valorDoPar("Nome no SIGA")!).getByRole("button");
    expect(nome.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(nome);
    expect(nome.getAttribute("aria-expanded")).toBe("true");
    expect(within(cartao()).getByRole("button", { name: "Corrigir" })).toBeTruthy();
  });

  it("o vínculo do par registrado por fora só pode mudar no envio da nota", async () => {
    const [principal] = processo().medicoes;
    await mostrar(detalhe(processo({ medicoes: [principal, { ...principal, id: 33, titulo: "Reajuste" }] })));
    expect(within(cartao()).queryByRole("button", { name: "Corrigir" })).toBeNull();
    expect(valorDoPar("Medições")?.textContent).toContain("Reajuste");
  });

  it("o processo do protocolo do sistema não tem o que corrigir e diz de onde veio o vínculo; a diretoria não corrige", async () => {
    await mostrar(detalhe(processo({ protocolo_id: 5 })));
    expect(within(cartao()).queryByRole("button", { name: "Corrigir" })).toBeNull();
    expect(valorDoPar("Medição")?.textContent).toContain("pelo protocolo enviado pelo sistema");
    cleanup();
    await mostrar(detalhe(processo()), { podeEditar: false });
    expect(within(cartao()).queryByRole("button", { name: "Corrigir" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull();
  });
});

describe("ProcessoPagina: o que falta decidir", () => {
  const PROPOSTA = processo({
    id: 5, contrato_id: 7, obra: "Obra Alfa", orgao_sub: "SUEF II", medicao_id: null, medicao_titulo: null, o_que_e: "Medição a vincular",
    medicao_proposta: { id: 33, contrato_id: 7, titulo: "8ª Medição", obra: "Obra Alfa", estado: "planilha_enviada", competencia: "2026-11" },
    medicoes: [], vinculo: null, situacao_tempo: "andamento", dias_sem_movimentacao: 2 });
  const DA_OBRA = [
    { id: 33, titulo: "8ª Medição", competencia: "2026-11", estado: "planilha_enviada", processos: [] },
    { id: 41, titulo: "9ª Medição", competencia: "2026-12", estado: "prevista", processos: [{ id: 9, numero: "SINFRA-PRO-2026/00009" }] },
  ];

  it("medição proposta: o título não a afirma; Vincular a esta medição grava o vínculo e confirma", async () => {
    await mostrar(detalhe(PROPOSTA), { mais: { "/api/siga/processos/5/vinculo": { ok: true } } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^Obra Alfa · 8ª Medição \(proposta\)/);
    expect(screen.getByText("Medição proposta")).toBeTruthy();
    expect(screen.getByText(/O nome deste processo indica a medição/).textContent)
      .toBe("O nome deste processo indica a medição Obra Alfa · 8ª Medição, competência nov/2026. Planilha/carta enviada");
    const vincular = screen.getByRole("button", { name: "Vincular a esta medição" });
    expect(vincular.classList.contains("k-botao--cheio")).toBe(true);
    fireEvent.click(vincular);
    await waitFor(() => expect(postado("/api/siga/processos/5/vinculo")).toEqual([{ medicao_id: 33 }]));
    expect(await screen.findByText("Vinculado à 8ª Medição.")).toBeTruthy();
  });

  it("Escolher outra: as medições da obra com a competência; a que já tem outro processo pede a confirmação", async () => {
    await mostrar(detalhe(PROPOSTA), { mais: { "/api/contratos": OBRAS, "/api/siga/obras/7/medicoes?processo=5": DA_OBRA, "/api/siga/processos/5/classificacao": { ok: true } } });
    fireEvent.click(screen.getByRole("button", { name: "Escolher outra" }));
    const j = screen.getByRole("dialog", { name: "Vincular à medição" });
    const sel = await within(j).findByRole("combobox", { name: /Medição/ });
    await waitFor(() => expect((sel as HTMLSelectElement).options).toHaveLength(3));
    expect([...(sel as HTMLSelectElement).options].map(o => o.textContent))
      .toEqual(["Escolha a medição", "8ª Medição · nov/2026 (proposta)", "9ª Medição · dez/2026 · já vinculada ao SINFRA-PRO-2026/00009"]);
    fireEvent.change(sel, { target: { value: "41" } });
    expect(within(j).getByText(/já está vinculada ao processo/).textContent)
      .toBe("A 9ª Medição já está vinculada ao processo SINFRA-PRO-2026/00009. Ao salvar, ela fica vinculada aos dois processos.");
    fireEvent.click(within(j).getByRole("button", { name: "Salvar" }));
    expect(within(j).getByText("Marque a confirmação para vincular uma medição que já tem outro processo.")).toBeTruthy();
    expect(postado("/api/siga/processos/5/classificacao")).toEqual([]);
    fireEvent.click(within(j).getByRole("checkbox", { name: "Conferido: este processo também pertence à 9ª Medição" }));
    expect(within(j).getByText("Obra Alfa · 9ª Medição")).toBeTruthy();
    fireEvent.click(within(j).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(postado("/api/siga/processos/5/classificacao")).toEqual([{ categoria: "medicoes", contrato_id: 7, medicao_id: 41, complemento: null }]));
    expect(await screen.findByText("Vinculado à 9ª Medição.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("categoria sugerida: Confirmar categoria abre a janela com o que o nome indicou; sem obra, não salva", async () => {
    const sugerida = processo({ id: 3, contrato_id: 9, obra: "Obra Gama", contratante: "SEDUC", orgao_sub: null, categoria: "aditivos", categoria_sugerida: true,
      o_que_e: "Aditivo de prazo", complemento: "de prazo", medicao_id: null, medicao_titulo: null, medicoes: [], vinculo: null, situacao_tempo: "andamento" });
    await mostrar(detalhe(sugerida), { mais: { "/api/contratos": OBRAS, "/api/siga/processos/3/classificacao": { ok: true } } });
    expect(screen.getByText("Categoria sugerida")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar categoria" }));
    const j = screen.getByRole("dialog", { name: "Confirmar categoria" });
    expect((within(j).getByRole("combobox", { name: "Categoria" }) as HTMLSelectElement).value).toBe("aditivos");
    const obra = within(j).getByRole("combobox", { name: /Obra/ }) as HTMLSelectElement;
    await waitFor(() => expect(obra.options.length).toBe(4));
    expect(obra.value).toBe("9");
    fireEvent.change(obra, { target: { value: "" } });
    fireEvent.click(within(j).getByRole("button", { name: "Salvar" }));
    expect(within(j).getByText("Escolha a obra (obrigatória fora de Outros).")).toBeTruthy();
    fireEvent.change(obra, { target: { value: "9" } });
    fireEvent.click(within(j).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(postado("/api/siga/processos/3/classificacao")).toEqual([{ categoria: "aditivos", contrato_id: 9, medicao_id: null, complemento: "de prazo" }]));
    expect(await screen.findByText("Categoria salva.")).toBeTruthy();
  });

  it("categoria a conferir: o nome indica outra categoria e Corrigir categoria abre nela", async () => {
    const conferir = processo({ id: 3, categoria: "aditivos", categoria_a_conferir: "medicoes", o_que_e: "Aditivo de prazo", medicao_id: null, medicoes: [], vinculo: null });
    await mostrar(detalhe(conferir), { mais: { "/api/contratos": OBRAS, "/api/siga/obras/8/medicoes?processo=3": [] } });
    expect(screen.getByText("Categoria a conferir")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Corrigir categoria" }));
    const j = screen.getByRole("dialog", { name: "Corrigir categoria" });
    expect((within(j).getByRole("combobox", { name: "Categoria" }) as HTMLSelectElement).value).toBe("medicoes");
  });

  it("Medições sem medição e sem proposta: o aviso com Vincular à medição; a diretoria não vê o que decidir", async () => {
    const sem = processo({ medicao_id: null, medicoes: [], vinculo: null, medicao_proposta: null });
    await mostrar(detalhe(sem));
    expect(screen.getByText("Processo de Medições sem medição vinculada.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vincular à medição" }).classList.contains("k-botao--cheio")).toBe(true);
    cleanup();
    await mostrar(detalhe(sem), { podeEditar: false });
    expect(screen.queryByText("Processo de Medições sem medição vinculada.")).toBeNull();
  });
});

describe("ProcessoPagina: encerrar, desfazer e reabrir", () => {
  it("Encerrar processo pede o motivo e grava; o erro do servidor fica na janela", async () => {
    let falhar = true;
    await mostrar(detalhe(processo()), { mais: { "/api/siga/processos/2/encerrar": () => {
      if (falhar) throw new ApiErro(400, "O motivo é obrigatório.");
      return { ok: true };
    } } });
    fireEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Encerrar processo…/ }));
    const j = screen.getByRole("dialog", { name: "Encerrar processo" });
    const botao = within(j).getByRole("button", { name: "Encerrar processo" }) as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    fireEvent.change(within(j).getByRole("textbox", { name: /Motivo/ }), { target: { value: "aditivo publicado" } });
    fireEvent.click(botao);
    expect(await within(j).findByText("O motivo é obrigatório.")).toBeTruthy();
    falhar = false;
    fireEvent.click(within(j).getByRole("button", { name: "Encerrar processo" }));
    await waitFor(() => expect(postado("/api/siga/processos/2/encerrar")).toEqual([{ motivo: "aditivo publicado" }, { motivo: "aditivo publicado" }]));
    expect(await screen.findByText("Processo encerrado.")).toBeTruthy();
  });

  it("enquanto grava, a janela fica presa: sem o X, e o Esc não pergunta por uma perda que não existe", async () => {
    await mostrar(detalhe(processo()), { mais: { "/api/siga/processos/2/encerrar": () => new Promise(() => {}) } });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Encerrar processo…/ }));
    const j = screen.getByRole("dialog", { name: "Encerrar processo" });
    fireEvent.change(within(j).getByRole("textbox", { name: /Motivo/ }), { target: { value: "aditivo publicado" } });
    fireEvent.click(within(j).getByRole("button", { name: "Encerrar processo" }));
    await waitFor(() => expect(within(j).queryByRole("button", { name: "Fechar" })).toBeNull());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect([confirmar.mock.calls.length, screen.queryByRole("dialog", { name: "Encerrar processo" }) !== null]).toEqual([0, true]);
    confirmar.mockRestore();
  });

  it("Desfazer vínculo pergunta e grava", async () => {
    await mostrar(detalhe(processo()), { mais: { "/api/siga/processos/2/vinculo/desfazer": { ok: true } } });
    fireEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Desfazer vínculo…/ }));
    const j = screen.getByRole("dialog", { name: "Desfazer o vínculo com a 2ª Medição?" });
    fireEvent.click(within(j).getByRole("button", { name: "Desfazer vínculo" }));
    await waitFor(() => expect(postado("/api/siga/processos/2/vinculo/desfazer")).toEqual([{}]));
    expect(await screen.findByText("Vínculo desfeito.")).toBeTruthy();
  });

  it("encerrado manualmente: o motivo, quem e quando, a leitura que continua e Reabrir", async () => {
    const manual = processo({ encerrado: "manual", situacao_tempo: null, encerramento: { motivo: "pedido respondido", por: "Engenharia de Exemplo", em: "2026-11-20T10:00:00-04:00" } });
    await mostrar(detalhe(manual), { mais: { "/api/siga/processos/2/reabrir": { ok: true } } });
    expect(within(faixa()).getByText("Encerrado manualmente")).toBeTruthy();
    expect(within(faixa()).getByText("Motivo: pedido respondido · por Engenharia de Exemplo em 20/11/2026")).toBeTruthy();
    expect(within(faixa()).getByText("A leitura automática continua; se houver movimentação, o processo volta ao quadro automaticamente.")).toBeTruthy();
    fireEvent.click(within(faixa()).getByRole("button", { name: "Reabrir" }));
    await waitFor(() => expect(postado("/api/siga/processos/2/reabrir")).toEqual([{}]));
    expect(await screen.findByText("Processo reaberto.")).toBeTruthy();
  });

  it("arquivado sem a medição recebida: o último setor lido e o aviso do novo protocolo, que abre a medição", async () => {
    const fim = mov("2026-12-02T15:00:00-04:00", "Arquivamento | processo arquivado por conclusão");
    const arquivado = processo({ encerrado: "arquivado", situacao_tempo: null, setor: "COFIN", situacao: null, protocolo_novo_pendente: true,
      movimentacoes: [...MOVS, fim], ultima: fim, medicoes: [medicao({ id: 30, titulo: "1ª Medição", estado: "planilha_enviada", passo: 2 })] });
    await mostrar(detalhe(arquivado));
    expect(faixa().querySelector(".k-titulo-bloco")?.textContent).toBe("Último setor lido: COFIN · com Fulano");
    expect(within(faixa()).getByText("Encerrado · arquivado")).toBeTruthy();
    expect(within(faixa()).getByText("removido do quadro porque o processo foi arquivado no SIGA")).toBeTruthy();
    expect(screen.getByText("Processo arquivado e a 1ª Medição não foi recebida.")).toBeTruthy();
    expect(screen.getByText(/^No SIGA:/).textContent)
      .toBe("No SIGA: Processo arquivado por conclusão. A 1ª Medição não tem outro processo em andamento. Informe o link do novo protocolo na medição.");
    expect(screen.getByRole("link", { name: "Abrir a medição ›" }).getAttribute("href")).toBe("/obras/8/medicoes/30#passo-2");
    // encerrado: nada a encerrar nem a desfazer
    expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull();
  });
});

describe("ProcessoPagina: movimentações", () => {
  it("por dia, a mais recente primeiro; Nova, Entrada no setor atual e a marcação que não conta; o documento da juntada", async () => {
    await mostrar(detalhe(processo()));
    expect(within(movimentacoes()).getByText("14/11/2026 a 02/12/2026")).toBeTruthy();
    expect(within(movimentacoes()).getByText("Lido hoje às 11:00")).toBeTruthy();
    expect(dias()).toEqual(["Ontem", "17/11/2026 · terça", "16/11/2026 · segunda", "14/11/2026 · sábado"]);
    const [marcacao, recebimento, transferencia, juntada] = itensDaLinha();
    expect(marcacao.classList.contains("k-linha-tempo__item--claro")).toBe(true);
    expect(within(marcacao as HTMLElement).getByText("não entra na contagem de dias")).toBeTruthy();
    expect(within(marcacao as HTMLElement).getByText("Nova")).toBeTruthy();
    expect(recebimento.classList.contains("k-linha-tempo__item--destaque")).toBe(true);
    expect(within(recebimento as HTMLElement).getByText("Entrada no setor atual")).toBeTruthy();
    expect(transferencia.querySelector(".k-linha-tempo__rota")?.textContent).toBe("COFIN · Fulano para GABIN");
    expect(juntada.querySelector(".k-linha-tempo__detalhe")?.textContent).toBe("documento ORGAO-DIC-2026/00001");
  });

  it("chips por tipo contam sobre a busca e filtram; a busca acha setor, pessoa e documento; sem resultado, Limpar filtros", async () => {
    await mostrar(detalhe(processo()));
    const chips = () => within(within(movimentacoes()).getByRole("group", { name: "Filtrar por tipo" })).getAllByRole("button");
    expect(chips().map(c => c.textContent)).toEqual(["Todas4", "Transferências1", "Recebimentos1", "Juntadas1", "Marcações1", "Outras0"]);
    fireEvent.click(chips()[3]);
    expect(itensDaLinha()).toHaveLength(1);
    fireEvent.click(chips()[0]);
    const busca = within(movimentacoes()).getByRole("searchbox", { name: "Buscar setor, pessoa ou documento" });
    fireEvent.change(busca, { target: { value: "fulano" } });
    expect(itensDaLinha()).toHaveLength(2);
    expect(chips().map(c => c.textContent)).toEqual(["Todas2", "Transferências1", "Recebimentos0", "Juntadas1", "Marcações0", "Outras0"]);
    fireEvent.change(busca, { target: { value: "dic-2026" } });
    expect(itensDaLinha()).toHaveLength(1);
    fireEvent.change(busca, { target: { value: "boletim" } });
    expect(within(movimentacoes()).getByText("Nenhuma movimentação encontrada.")).toBeTruthy();
    expect(within(movimentacoes()).getByText("Sem movimentações com “boletim”.")).toBeTruthy();
    fireEvent.click(within(movimentacoes()).getByRole("button", { name: "Limpar filtros" }));
    expect(itensDaLinha()).toHaveLength(4);
  });

  it("15 por vez; Carregar mais traz as próximas 30", async () => {
    const muitas = Array.from({ length: 50 }, (_, i) => mov(new Date(Date.UTC(2026, 9, 1, 12 + (i % 8), i)).toISOString(), i % 2 ? "Transferência" : "Recebimento"));
    await mostrar(detalhe(processo({ movimentacoes: muitas })));
    expect(itensDaLinha()).toHaveLength(15);
    expect(within(movimentacoes()).getByText(/^Mostrando 15 de 50/)).toBeTruthy();
    fireEvent.click(within(movimentacoes()).getByRole("button", { name: "Carregar mais" }));
    expect(itensDaLinha()).toHaveLength(45);
    fireEvent.click(within(movimentacoes()).getByRole("button", { name: "Carregar mais" }));
    expect(itensDaLinha()).toHaveLength(50);
    expect(within(movimentacoes()).queryByRole("button", { name: "Carregar mais" })).toBeNull();
  });

  it("sem movimentações ainda: a frase e o selo da faixa", async () => {
    await mostrar(detalhe(processo({ movimentacoes: [], ultima: null, desde: null, dias_uteis: null, dias_sem_movimentacao: null, situacao_tempo: null })));
    expect(within(movimentacoes()).getByText("Nenhuma movimentação ainda")).toBeTruthy();
    expect(within(faixa()).getByText("Ainda sem movimentações")).toBeTruthy();
  });
});

describe("ProcessoPagina: leitura", () => {
  it("Solicitar leitura pede só este processo, acompanha o robô e, no fim, diz quantas movimentações chegaram", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(AGORA);
    const naFila: Robo = { ...PARADO, estado: "na_fila", pedidos: [{ id: 1, processo_id: 2, usuario: "x", pedido_em: "2026-12-03T15:30:00Z", travado: false }] };
    servir(detalhe(processo(), { pode_atualizar: true }), { "/api/siga/atualizar": () => { atual = detalhe(processo(), { pode_atualizar: true, robo: naFila }); return { ok: true }; } });
    render(<ProvedorMensagens><ProcessoPagina id={2} ir={ir} podeEditar perfil="engenharia" /></ProvedorMensagens>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(within(movimentacoes()).getByRole("button", { name: "Solicitar leitura" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(postado("/api/siga/atualizar")).toEqual([{ processo_id: 2 }]);
    expect(within(movimentacoes()).getByRole("button", { name: "Na fila…" })).toBeTruthy();
    atual = detalhe(processo({ lido_em: "2026-12-03T15:31:00Z", novas: 2 }), { pode_atualizar: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Lido às 11:31: 2 movimentações novas.")).toBeTruthy();
    expect(screen.getByText("A movimentação está destacada na linha do tempo.")).toBeTruthy();
  });

  it.each([
    ["o robô não abriu o processo", { ultima: { id: 7, iniciada_em: "2026-12-03T15:30:10Z", falha: null, nao_lidos: [{ processo_id: 2, motivo: "a página do SIGA não abriu" }] } }, "a página do SIGA não abriu"],
    ["o robô caiu", { ultima: { id: 7, iniciada_em: "2026-12-03T15:30:10Z", falha: "o navegador do robô fechou", nao_lidos: [] } }, "o navegador do robô fechou"],
    ["o robô nem começou", { pedidos: [{ id: 1, processo_id: 2, usuario: "x", pedido_em: "2026-12-03T15:30:00Z", travado: true }],
      avisos: [{ tipo: "sem_inicio", processo_id: null, texto: "O robô não começou." }] }, "a leitura automática não foi iniciada"],
    ["sem motivo do servidor", {}, null],
  ])("leitura pedida que não chega (%s): a página não diz que leu", async (_caso, robo, motivo) => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(AGORA);
    const lido = "2026-12-02T20:40:00Z";
    const naFila: Robo = { ...PARADO, estado: "na_fila", pedidos: [{ id: 1, processo_id: 2, usuario: "x", pedido_em: "2026-12-03T15:30:00Z", travado: false }] };
    servir(detalhe(processo({ lido_em: lido, novas: 2 }), { pode_atualizar: true }), { "/api/siga/atualizar": () => {
      atual = detalhe(processo({ lido_em: lido, novas: 2 }), { pode_atualizar: true, robo: naFila }); return { ok: true }; } });
    render(<ProvedorMensagens><ProcessoPagina id={2} ir={ir} podeEditar perfil="engenharia" /></ProvedorMensagens>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(within(movimentacoes()).getByRole("button", { name: "Solicitar leitura" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    atual = detalhe(processo({ lido_em: lido, novas: 2 }), { pode_atualizar: true, robo: { ...PARADO, ...robo } as Robo });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.queryByText(/^Lido às/)).toBeNull();
    const falha = screen.getByText(/^A leitura solicitada não foi concluída/);
    expect(falha.textContent).toBe(`A leitura solicitada não foi concluída${motivo ? `: ${motivo}` : ""}. Os dados são de 02/12 às 16:40.`);
  });

  it("não lido na última leitura: o aviso com o motivo e Solicitar leitura nele (só nele)", async () => {
    const robo: Robo = { ...PARADO, avisos: [{ tipo: "nao_lido", processo_id: 2, texto: "não lido às 11:00: a página não abriu" }] };
    await mostrar(detalhe(processo({ lido_em: "2026-12-03T14:00:00+00:00" }), { robo, pode_atualizar: true }));
    expect(screen.getByText("Falha na leitura das 11:00: a página não abriu.")).toBeTruthy();
    expect(screen.getByText("Os dados são da última leitura válida, das 10:00.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Solicitar leitura" })).toHaveLength(1);
    expect(within(movimentacoes()).queryByRole("button", { name: "Solicitar leitura" })).toBeNull();
  });

  it("leitura atrasada: o aviso com desde quando; o caminho para o monitoramento só para a administração", async () => {
    await mostrar(detalhe(processo(), { atrasado: true, lido_em: "2026-12-02T13:00:00+00:00" }));
    expect(screen.getByText("Sem leitura automática do SIGA desde 02/12 às 09:00.")).toBeTruthy();
    expect(screen.getByText("Os dados desta página podem estar desatualizados.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Monitoramento/ })).toBeNull();
    cleanup();
    await mostrar(detalhe(processo(), { atrasado: true, lido_em: "2026-12-02T13:00:00+00:00" }), { perfil: "admin" });
    expect(screen.getByRole("link", { name: "Ver em Administração › Monitoramento ›" }).getAttribute("href")).toBe("/admin");
  });

  it("sem o robô configurado, nenhum Solicitar leitura", async () => {
    await mostrar(detalhe(processo()));
    expect(screen.queryByRole("button", { name: "Solicitar leitura" })).toBeNull();
  });
});

describe("ProcessoPagina: estados", () => {
  it("carregando: o esqueleto", () => {
    api.mockImplementation(() => new Promise(() => {}));
    render(<ProcessoPagina id={2} ir={ir} />);
    expect(screen.getByText("Carregando o processo…")).toBeTruthy();
  });

  it("processo que não está entre os acompanhados: diz quantos a lista tem e volta a ela", async () => {
    guardarBuscaDaLista({ categoria: "aditivos" });
    api.mockRejectedValue(new ApiErro(404, "Processo não encontrado.", { mensagem: "Processo não encontrado.", acompanhados: 12 }));
    render(<ProcessoPagina id={99} ir={ir} />);
    expect(await screen.findByText("Este processo não está entre os acompanhados.")).toBeTruthy();
    expect(screen.getByText("O endereço pode estar errado, ou o processo deixou de ser acompanhado. Os 12 processos acompanhados estão na lista do SIGA.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voltar ao SIGA" }).getAttribute("href")).toBe("/siga?categoria=aditivos");
  });

  it("falha ao abrir: o motivo em português e Tentar novamente", async () => {
    let falhar = true;
    api.mockImplementation(async () => {
      if (falhar) throw new ApiErro(500, "O servidor não respondeu.");
      return detalhe(processo());
    });
    render(<ProcessoPagina id={2} ir={ir} />);
    expect(await screen.findByText("Não foi possível abrir o processo: O servidor não respondeu.")).toBeTruthy();
    expect(screen.getByText("Os outros processos do SIGA não foram afetados.")).toBeTruthy();
    falhar = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("region", { name: "Localização do processo" })).toBeTruthy();
  });
});

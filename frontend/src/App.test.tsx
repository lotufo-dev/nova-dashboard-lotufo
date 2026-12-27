import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { ApiErro, avisarSessaoExpirada } from "./api";
import { emAberto, fechamento } from "./financeiroTeste";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// o sino, a faixa e a conta esperam os dados da tela: com a maquina cheia passa do 1 s que a biblioteca espera
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

// as permissoes que /api/auth/eu informa para cada perfil (backend/app/permissoes.py); desde a #829 os tres tem
// `ver_siga`; desde a #908 so' o administrador tem `ver_licitacoes`
const PERMISSOES: Record<string, string[]> = {
  admin: ["administrar", "editar_cadastros", "editar_config_fiscal", "ver_licitacoes", "ver_paineis", "ver_siga"],
  engenharia: ["editar_cadastros", "ver_paineis", "ver_siga"],
  diretoria: ["ver_paineis", "ver_siga"],
};
const permissoesDe = (perfil: string) => PERMISSOES[perfil] ?? [];
// nomes ficticios, pelo papel
const NOMES: Record<string, string> = { admin: "Administração de Exemplo", engenharia: "Engenharia de Exemplo", diretoria: "Diretoria de Exemplo" };
const eu = (perfil: string, permissoes = permissoesDe(perfil)) =>
  ({ id: 1, nome: NOMES[perfil] ?? "Pessoa de Exemplo", email: "exemplo@exemplo.invalid", perfil, permissoes, csrf: "x" });

// A moldura (Moldura.tsx, 03/12/2026) pede o sino e o estado da conta Microsoft a quem envia: o servidor de mentira de
// cada teste responde a esses dois antes do resto. O estado tem o corpo inteiro de GET /api/correio/status, que a Minha
// conta tambem le.
const DA_MOLDURA: Record<string, unknown> = {
  "/api/sino": { itens: [] },
  "/api/correio/status": { configurado: true, conectado: true, login: { estado: "nenhum", user_code: null, verification_uri: null }, assinatura: false },
};
function servir(resto: (caminho: string) => unknown) {
  api.mockImplementation(async (caminho: string) => {
    if (caminho in DA_MOLDURA) return DA_MOLDURA[caminho];
    const r = await resto(caminho);
    // o "[]" de sobra dos testes, nas leituras da Inicio que esperam um objeto: a lista e os avisos vazios
    return Array.isArray(r) && r.length === 0 && caminho in VAZIOS_DA_INICIO ? VAZIOS_DA_INICIO[caminho] : r;
  });
}

// o menu da moldura: oito itens sem subitens; o item aceso vale para a area toda
const menu = () => within(screen.getByRole("navigation", { name: "Páginas" }));
const aceso = () => menu().getAllByRole("link").filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent);
// o aviso azul do endereco fora do perfil, no alto do main
const avisoAzul = () => document.querySelector<HTMLElement>("main#conteudo > .k-aviso.k-aviso--info[role=status]");

// a faixa de numeros e os limites do tempo parado que GET /api/siga manda sempre (#805)
const SIGA_SEM_PROCESSO = { numeros: { acompanhados: 0, parados: 0, andaram_hoje: 0, nao_lidos: 0 }, limites: { dias_atencao: 5, dias_critico: 10 } };
const SIGA_VAZIO = { lido_em: null, atrasado: false, processos: [], pode_atualizar: false,
  robo: { estado: "parado", rodada: null, pedidos: [], avisos: [] }, ...SIGA_SEM_PROCESSO };

const OBRA = { id: 7, orgao: "SINFRA - SUEF II", contratante: "SINFRA", numero_instrumento: "IC 7/2026", nome_curto: "Granito",
  estado: "ativo", entidade_id: 1, valor_vigente_centavos: 1000_00, medido_centavos: 250_00, saldo_centavos: 750_00,
  execucao_fim_vigente: "2027-03-31", vigencia_fim_vigente: "2027-06-30", dias_execucao: 100, dias_vigencia: 200 };
const AVISO = { tipo: "execucao_vencendo", nivel: "critico", publico: ["operacao"], contrato_id: 7, obra: "Granito", dias: 5,
  valor_centavos: null, mensagem: "Granito: execução termina em 5 dias (04/11/2026)", destino: { tela: "contrato", id: 7, aba: "prazos" },
  data: "2026-11-04", sentido: "prazo" };

const PAINEL_MINIMO = {
  hoje: "2026-10-28", competencia: "2026-09",
  medido: { valor_centavos: 0, anterior: null },
  protocolado: { valor_centavos: 0, anterior: null },
  por_contratante: [],
  obras: { protocoladas: 0, ativas: 0, percentual_por_mil: null },
  etapas: { em_analise_centavos: 0, boletim_centavos: 0, protocolado_centavos: 0 },
  meses: Array.from({ length: 12 }, (_, i) => ({ competencia: `${i < 3 ? 2025 : 2026}-${String((i + 9) % 12 + 1).padStart(2, "0")}`,
    medido_centavos: 0, protocolado_centavos: 0 })),
};
// os vencimentos vem com os avisos da Inicio (GET /api/inicio?vencimentos=1, issue #947)
const AVISOS_DA_INICIO = "/api/inicio?vencimentos=1";
const VENCIMENTOS_VAZIOS = { itens: [], total: 0, na_tela: 6, grupos: ["reajuste", "prazo", "certidao", "garantia"].map(id => ({ id, rotulo: id, quantidade: 0 })),
  limites: { critico_ate_dias: 15, breve_ate_dias: 45 } };

// a lista de Medições sem nada em aberto (GET /api/medicoes/lista, issue #925)
const LISTA_VAZIA = { hoje: "2026-11-07", em_trabalho: "2026-10", obras: [], limites: { dias_alerta: 10, dias_ruim: 20 },
  numeros: { abertas: 0, com: { lotufo: 0, faturamento: 0, orgao: 0 }, concluidas: 0 }, grupos: [], concluidas: [] };
const VAZIOS_DA_INICIO: Record<string, unknown> = { "/api/medicoes/lista": LISTA_VAZIA, "/api/inicio": { avisos: [] },
  [AVISOS_DA_INICIO]: { avisos: [], vencimentos: VENCIMENTOS_VAZIOS } };
const SEM = { quantidade: 0, criticas: 0, breves: 0, alem_do_prazo: 0 };
// o Mês de Medições sem obra na competência (GET /api/medicoes/mes, issue #925)
const FAIXA_VAZIA = { etapas: [], total_centavos: 0, obras: 0, obras_enviaram: 0 };
const mesVazio = (competencia = "2026-10") => ({ hoje: "2026-11-07", em_trabalho: "2026-10", competencia, primeira: "2025-01", rm_lido_em: null,
  limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 }, faixas: { todos: FAIXA_VAZIA, por_contratante: {} }, grupos: [], encerramento: [] });
// o quadro do mês sem medição (GET /api/medicoes/fila)
const filaVazia = (mes: string) => ({ hoje: "2026-11-07", mes, obras: [], limites: { dias_atencao: 5, dias_critico: 10, diferenca_critica_por_mil: 5 },
  numeros: { com: { lotufo: SEM, faturamento: SEM, orgao: SEM }, concluidas: 0, sem_medicao: 0, pedido_centavos: null, aprovado_centavos: null,
    aprovado_com_pedido_centavos: null, pedido_do_aprovado_centavos: null, abaixo_do_pedido_centavos: null },
  grupos: [], concluidas: [], sem_medicao: [], quadro: [],
  anteriores: { linhas: [], esperam_pagamento: 0, antes_do_ano_inicial: 0, ano_inicial: "2025" } });

describe("App: os Avisos têm página própria (#805)", () => {
  const entrar = (perfil: string) => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil);
    if (caminho === "/api/contratos") return [{ ...OBRA, contratante_chave: "sinfra" }];
    if (caminho === "/api/inicio") return { avisos: [AVISO] };
    if (caminho === AVISOS_DA_INICIO) return { avisos: [AVISO], vencimentos: VENCIMENTOS_VAZIOS };
    return [];
  });
  beforeEach(() => { entrar("admin"); });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("/avisos abre a página Avisos: o título do caminho e o da aba do navegador dizem Avisos; fora do menu, nenhum item acende", async () => {
    window.history.replaceState(null, "", "/avisos");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Avisos" })).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 2, name: "Agenda" })).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe("/avisos");
    expect(document.title).toBe("Avisos · grupolotufo");
    // o mapa de 02/12/2026 tirou os Avisos do menu: o endereço continua abrindo, sem item aceso
    expect(menu().queryByRole("link", { name: "Avisos" })).toBeNull();
    expect(aceso()).toEqual([]);
    // não é mais a lista de Obras com os avisos em cima
    expect(screen.queryByRole("heading", { name: /^Obras/ })).toBeNull();
    expect(screen.queryByRole("table", { name: "Obras, posição financeira" })).toBeNull();
  });

  it("o endereço de antes (/obras?avisos=1, com os filtros) leva para /avisos com os filtros equivalentes", async () => {
    window.history.replaceState(null, "", "/obras?c=todas&avisos=1&obra=7&familia=prazos&nivel=critico");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "Avisos · Granito" })).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe("/avisos?familia=prazos&obra=7");
    expect(screen.getByRole("heading", { level: 1, name: "Avisos" })).toBeTruthy();
    expect(aceso()).toEqual([]);
  });

  it("quem só consulta (diretoria) abre a mesma página", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/avisos");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "Agenda" })).toBeTruthy();
    expect(window.location.pathname).toBe("/avisos");
    expect(aceso()).toEqual([]);
  });

  it("/obras sem ?avisos=1 continua sendo a lista de Obras, com Obras aceso", async () => {
    window.history.replaceState(null, "", "/obras?c=SINFRA");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /^Obras/ })).toBeTruthy();
    // O filtro de antes (?c=, o nome do contratante) vira a chave dele quando a lista chega (a lista de Obras no kit)
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/obras?contratante=sinfra"));
    expect(screen.getByRole("heading", { level: 1, name: /^Obras/ })).toBeTruthy();
    expect(aceso()).toEqual(["Obras"]);
  });
});

describe("App: a tela SIGA", () => {
  const entrar = (perfil: string, permissoes = permissoesDe(perfil)) => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil, permissoes);
    if (caminho === "/api/siga") return SIGA_VAZIO;
    if (caminho.startsWith("/api/siga/processos/")) throw new ApiErro(404, "Processo não encontrado.", { mensagem: "Processo não encontrado.", acompanhados: 0 });
    // o Inicio (a entrada) le este painel: sem o corpo minimo ele quebra
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    return [];
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("a engenharia vê o item SIGA em Operação, entre Obras e Documentos, e /siga abre a tela com o título SIGA no caminho", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/siga");
    render(<App />);
    expect(await screen.findByText("Nenhum processo acompanhado ainda.")).toBeTruthy();
    expect(within(menu().getByRole("list", { name: "Operação" })).getAllByRole("link").map(l => l.textContent))
      .toEqual(["Medições", "Obras", "SIGA", "Documentos"]);
    expect(aceso()).toEqual(["SIGA"]);
    expect(screen.getByRole("heading", { level: 1, name: "SIGA" })).toBeTruthy();
    expect(window.location.pathname).toBe("/siga");
  });

  it("a diretoria tem o item e abre a tela, sem botão de escrita (#829: só leitura)", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/siga");
    render(<App />);
    expect(await screen.findByText("Nenhum processo acompanhado ainda.")).toBeTruthy();
    expect(aceso()).toEqual(["SIGA"]);
    expect(window.location.pathname).toBe("/siga");
    expect(screen.queryByRole("button", { name: /Acompanhar processo/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Solicitar leitura/ })).toBeNull();
  });

  it("/siga?processo=N vira a página do processo, /siga/processos/N, com o SIGA aceso (04/12/2026)", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/siga?processo=3");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/siga/processos/3"));
    expect(window.location.search).toBe("");
    // o processo que nao existe: a pagina diz que ele nao esta' entre os acompanhados
    expect(await screen.findByText("Este processo não está entre os acompanhados.")).toBeTruthy();
    expect(aceso()).toEqual(["SIGA"]);
    // lixo no lugar do numero: fica na lista
    cleanup();
    window.history.replaceState(null, "", "/siga?processo=abc");
    render(<App />);
    expect(await screen.findByText("Nenhum processo acompanhado ainda.")).toBeTruthy();
    expect(window.location.pathname).toBe("/siga");
  });

  it("quem não tem `ver_siga` não tem o item e /siga cai na entrada, qualquer que seja o perfil (#829)", async () => {
    entrar("engenharia", ["editar_cadastros", "ver_paineis"]);
    window.history.replaceState(null, "", "/siga");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });      // o Início carregou
    expect(menu().queryByRole("link", { name: "SIGA" })).toBeNull();
    expect(within(menu().getByRole("list", { name: "Operação" })).getAllByRole("link").map(l => l.textContent))
      .toEqual(["Medições", "Obras", "Documentos"]);
    expect(window.location.pathname).toBe("/inicio");
    expect(api).not.toHaveBeenCalledWith("/api/siga");
  });
});

// Issue #908: a área Licitações é de quem tem `ver_licitacoes` (o servidor a dá só ao administrador, decisão do dono de
// 24/11/2026). Desde 04/12/2026 ela é uma página do kit com quatro abas (docs/adr/0030), cada uma no próprio endereço;
// as Fontes de antes moram na Administração › Monitoramento.
describe("App: a área Licitações (#908, ADR 0030)", () => {
  const LEITURA = { lido_em: "2026-12-04T10:00:00", atrasada: false, fontes_com_problema: 0 };
  const PODER = { decisoes: "dashboard", pode_decidir: true };
  const entrar = (perfil: string, permissoes: string[], leitura: Record<string, unknown> = LEITURA) => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil, permissoes);
    if (caminho === "/api/licitacoes/resumo") return { leitura, recomendadas: 0, favoritas: 0 };
    if (caminho === "/api/licitacoes/triagem") return { ...PODER, leitura, favoritas: [], recomendadas: [], motivos_descarte: [],
      contagens: { recomendadas: 0, favoritas: 0, novas: 0, novas_desde: null, por_orgao: [] } };
    if (caminho === "/api/licitacoes/fontes") return { ...PODER, leitura, fontes: [], alertas: [], respostas: [], pares: [], conferidos: [] };
    if (caminho === "/api/licitacoes/favoritas") return { ...PODER, leitura,
      etapas: [{ etapa: "acompanhando", rotulo: "Acompanhando", final: false }], favoritas: [] };
    if (caminho.startsWith("/api/licitacoes/calendario")) return { ...PODER, leitura, mes: "2026-12", anterior: "2026-11", proximo: "2027-01",
      mes_atual: false, prazos: 0, semanas: [] };
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho.startsWith("/api/admin/")) return new Promise(() => {});   // a Administração fica carregando
    return [];
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  const caminho = () => screen.getByRole("navigation", { name: "Caminho" });
  const trechos = () => [...caminho().querySelectorAll("li")].map(li => li.textContent);
  const abasDaPagina = () => within(screen.getByRole("navigation", { name: "Abas de Licitações" }));
  const abaDaPaginaAcesa = () => abasDaPagina().getAllByRole("link").filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent);

  it("o administrador vê o item em Gestão, depois de Financeiro, e /licitacoes abre a Triagem com as quatro abas", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes");
    render(<App />);
    expect(await screen.findByText("Nenhuma decisão pendente.")).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/licitacoes/triagem");
    expect(within(menu().getByRole("list", { name: "Gestão" })).getAllByRole("link").map(l => l.textContent)).toEqual(["Financeiro", "Licitações"]);
    expect(aceso()).toEqual(["Licitações"]);
    // as abas são da própria página, no kit; as provisórias da moldura saíram, e a de Fontes também
    expect(abasDaPagina().getAllByRole("link").map(l => l.textContent)).toEqual(["Triagem", "Favoritas", "Todas", "Resultados"]);
    expect(abaDaPaginaAcesa()).toEqual(["Triagem"]);
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
    expect(trechos()).toEqual(["Licitações", "Triagem"]);
    expect(screen.getByRole("heading", { level: 1, name: "Licitações" })).toBeTruthy();
    expect(window.location.pathname).toBe("/licitacoes");
  });

  it("/licitacoes/favoritas abre as Favoritas; a aba Triagem e a porta das favoritas levam de uma à outra", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/favoritas");
    render(<App />);
    expect(await screen.findByText("Nenhuma favorita.")).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/licitacoes/favoritas");
    expect(aceso()).toEqual(["Licitações"]);
    expect(abaDaPaginaAcesa()).toEqual(["Favoritas"]);
    expect(trechos()).toEqual(["Licitações", "Favoritas"]);
    await act(async () => { fireEvent.click(abasDaPagina().getByRole("link", { name: "Triagem" })); });
    expect(window.location.pathname).toBe("/licitacoes");
    expect(await screen.findByText("Nenhuma decisão pendente.")).toBeTruthy();
    expect(abaDaPaginaAcesa()).toEqual(["Triagem"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^0 Favoritas em aberto\./ })); });
    expect(window.location.pathname).toBe("/licitacoes/favoritas");
    expect(await screen.findByText("Nenhuma favorita.")).toBeTruthy();
  });

  it("a página padrão por extenso (/licitacoes/triagem) abre a Triagem no endereço canônico", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/triagem");
    render(<App />);
    expect(await screen.findByText("Nenhuma decisão pendente.")).toBeTruthy();
    expect(window.location.pathname).toBe("/licitacoes");
  });

  it("/licitacoes/favoritas/quadro abre o quadro com a aba Favoritas acesa, e o segmento Lista volta à vista padrão", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/favoritas/quadro");
    render(<App />);
    expect(await screen.findByText("Nenhuma favorita em aberto.")).toBeTruthy();
    expect(abaDaPaginaAcesa()).toEqual(["Favoritas"]);
    expect(window.location.pathname).toBe("/licitacoes/favoritas/quadro");
    const vista = within(screen.getByRole("group", { name: "Vista" }));
    expect(vista.getByRole("button", { name: "Quadro" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => { fireEvent.click(vista.getByRole("button", { name: "Lista" })); });
    expect(window.location.pathname).toBe("/licitacoes/favoritas");
    expect(await screen.findByText("Nenhuma favorita.")).toBeTruthy();
  });

  it("/licitacoes/favoritas/calendario abre o calendário no mês da busca, e o próximo mês troca só a busca", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/favoritas/calendario?mes=2026-12");
    render(<App />);
    expect(await screen.findByText("Nenhum prazo das favoritas em dezembro de 2026.")).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/licitacoes/calendario?mes=2026-12");
    expect(abaDaPaginaAcesa()).toEqual(["Favoritas"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Próximo mês" })); });
    expect(window.location.pathname + window.location.search).toBe("/licitacoes/favoritas/calendario?mes=2027-01");
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/licitacoes/calendario?mes=2027-01"));
  });

  it("a lista por extenso (/licitacoes/favoritas/lista) abre as Favoritas no endereço canônico", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/favoritas/lista");
    render(<App />);
    expect(await screen.findByText("Nenhuma favorita.")).toBeTruthy();
    expect(window.location.pathname).toBe("/licitacoes/favoritas");
  });

  it("antes da primeira leitura do radar, a página diz que fica disponível depois dela", async () => {
    entrar("admin", permissoesDe("admin"), { lido_em: null, atrasada: true, fontes_com_problema: 0 });
    window.history.replaceState(null, "", "/licitacoes");
    render(<App />);
    expect(await screen.findByText(/Licitações fica disponível após a primeira leitura do radar\./)).toBeTruthy();
    expect(screen.queryByText("Nenhuma decisão pendente.")).toBeNull();
  });

  it("o endereço antigo das Fontes leva o administrador ao Monitoramento", async () => {
    entrar("admin", permissoesDe("admin"));
    window.history.replaceState(null, "", "/licitacoes/fontes");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/admin"));
    expect(api.mock.calls.some(c => String(c[0]).startsWith("/api/licitacoes/fontes"))).toBe(false);
  });

  it.each([["/licitacoes"], ["/licitacoes/favoritas"], ["/licitacoes/todas"], ["/licitacoes/resultados"], ["/licitacoes/favoritas/calendario?mes=2026-12"]])(
    "quem não tem `ver_licitacoes` (a engenharia) não tem o item, e %s aberto à mão cai na entrada do perfil", async (url) => {
    entrar("engenharia", permissoesDe("engenharia"));
    window.history.replaceState(null, "", url);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });      // o Início carregou
    expect(window.location.pathname).toBe("/inicio");
    expect(menu().queryByRole("link", { name: "Licitações" })).toBeNull();
    expect(api.mock.calls.some(c => String(c[0]).startsWith("/api/licitacoes"))).toBe(false);
  });

  it("a diretoria, que também não tem a permissão, cai na entrada", async () => {
    entrar("diretoria", permissoesDe("diretoria"));
    window.history.replaceState(null, "", "/licitacoes");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(window.location.pathname).toBe("/inicio");
    expect(menu().queryByRole("link", { name: "Licitações" })).toBeNull();
    expect(api.mock.calls.some(c => String(c[0]).startsWith("/api/licitacoes"))).toBe(false);
  });
});

// Issue #417: fora do servidor oficial a dashboard sobe em modo copia; o health diz isso e toda tela mostra a faixa: a
// do kit na moldura, a antiga no login (que ainda nao foi refeito no kit).
describe("App: instalação não autorizada", () => {
  const FAIXA = "Instalação não autorizada: envio de e-mail e sincronização com o RM desligados.";
  const FAIXA_LOGIN = "Instalação não autorizada da Dashboard Lotufo. Envio de e-mail e sincronização com o RM estão desligados.";
  const subir = (instalacao: string, logado = true) => servir(caminho => {
    if (caminho === "/api/health") {
      return { status: "ok", banco: "ok", instalacao, instalacao_motivo: instalacao === "nao-autorizada" ? "ausente" : null };
    }
    if (caminho === "/api/auth/eu") {
      if (!logado) throw new ApiErro(401, "sem sessão");
      return eu("admin");
    }
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    // Minha conta confere a conta Microsoft ao abrir (docs/adr/0029)
    if (caminho === "/api/correio/conferir") return { ...DA_MOLDURA["/api/correio/status"] as object, conferencia: "ok", conta: "exemplo@exemplo.invalid" };
    return [];
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it.each([["/inicio"], ["/conta"]])("mostra a faixa vermelha do kit na moldura quando o health diz nao-autorizada: %s", async (url) => {
    subir("nao-autorizada");
    window.history.replaceState(null, "", url);
    render(<App />);
    const faixa = await screen.findByText(FAIXA);
    expect(faixa.getAttribute("role")).toBe("alert");
    expect(faixa.classList.contains("k-faixa-instalacao")).toBe(true);
    expect(document.querySelector(".k-casca")!.contains(faixa)).toBe(true);
    expect(screen.queryByText(FAIXA_LOGIN)).toBeNull();
  });

  it("mostra a faixa do kit na tela Entrar (refeita no kit, fora da moldura)", async () => {
    subir("nao-autorizada", false);
    render(<App />);
    const faixa = await screen.findByText(FAIXA_LOGIN);
    expect(faixa.classList.contains("k-faixa-instalacao")).toBe(true);
    expect(faixa.getAttribute("role")).toBe("status");
    expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
    expect(document.querySelector(".k-casca")).toBeNull();
  });

  it("relê o health: a leitura que falhou na abertura não esconde a faixa para sempre", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let falhar = true;
      servir(caminho => {
        if (caminho === "/api/health") {
          if (falhar) throw new Error("servidor reiniciando");
          return { status: "ok", banco: "ok", instalacao: "nao-autorizada", instalacao_motivo: "ausente" };
        }
        if (caminho === "/api/auth/eu") return eu("admin");
        if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
        return [];
      });
      window.history.replaceState(null, "", "/inicio");
      render(<App />);
      await screen.findByRole("heading", { level: 1, name: "Início" });
      expect(screen.queryByText(FAIXA)).toBeNull();
      falhar = false;
      await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
      expect((await screen.findByText(FAIXA)).getAttribute("role")).toBe("alert");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sem faixa quando a instalação está autorizada (e no dev)", async () => {
    for (const instalacao of ["autorizada", "dev"]) {
      subir(instalacao);
      window.history.replaceState(null, "", "/inicio");
      render(<App />);
      await screen.findByRole("heading", { level: 1, name: "Início" });
      await waitFor(() => expect(api).toHaveBeenCalledWith("/api/health"));
      expect(screen.queryByText(FAIXA)).toBeNull();
      expect(document.querySelector(".k-faixa-instalacao")).toBeNull();
      cleanup(); api.mockReset();
    }
  });
});

// A moldura do kit (03/12/2026) em toda rota logada. O comportamento do menu (recolher, gaveta, dica) e' de
// Moldura.test.tsx; aqui, so' que o App a monta em cada rota e como a pagina antiga entra nela.
describe("App: a moldura em toda rota logada", () => {
  const LEGADO = ["/avisos"];
  // as tres vistas de Medicoes (#925), Obras, a pagina da medicao, o Financeiro (docs/adr/0023), o SIGA, Documentos
  // (docs/adr/0028) e Minha conta (docs/adr/0029) sao do kit, como o Inicio
  const TA = ["/inicio", "/obras", "/medicoes", "/medicoes/mes", "/medicoes/12-meses", "/obras/1/medicoes/5", "/siga", "/financeiro",
    "/financeiro/fechamento", "/documentos", "/documentos/garantias", "/conta"];
  const entrar = (perfil = "engenharia") => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho === "/api/siga") return SIGA_VAZIO;
    if (caminho === "/api/medicoes/lista") return LISTA_VAZIA;
    if (caminho.startsWith("/api/medicoes/fila")) return filaVazia("2026-11");
    // o que a página pedir além disso falha: ela mostra a falha de leitura dela, e a moldura continua de pé
    throw new Error("sem dado neste teste");
  });
  beforeEach(() => { try { localStorage.clear(); } catch { /* sem armazenamento */ } });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it.each([...TA, ...LEGADO].map(u => [u]))("%s abre dentro da moldura: uma raiz .ta, o menu, um main#conteudo só", async (url) => {
    entrar();
    window.history.replaceState(null, "", url);
    const { container } = render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Páginas" });
    const raizes = container.querySelectorAll(".k-pagina.k-casca.ta[data-identidade='ta']");
    expect(raizes).toHaveLength(1);
    expect(raizes[0].contains(nav)).toBe(true);
    const principal = screen.getByRole("main");
    expect(principal.id).toBe("conteudo");
    expect(principal.classList.contains("k-conteudo")).toBe(true);
    expect(container.querySelectorAll("main")).toHaveLength(1);
    // a casca antiga saiu
    expect(container.querySelector("header.topo, .casca, main.principal")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Navegação principal" })).toBeNull();
    expect(screen.getByRole("link", { name: "Pular para o conteúdo" })).toBeTruthy();
    // o topo do kit: o sino (quem envia) e o avatar
    expect(await screen.findByRole("button", { name: "Sem notificações" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Engenharia de Exemplo, Engenharia: abrir o menu da conta/ })).toBeTruthy();
  });

  it.each(LEGADO.map(u => [u]))("a página antiga %s entra na ilha .ta-legado, com o caminho de hoje no alto", async (url) => {
    entrar();
    window.history.replaceState(null, "", url);
    const { container } = render(<App />);
    const caminho = await screen.findByRole("navigation", { name: "Você está em" });
    const topo = container.querySelector("main#conteudo > .moldura-legado__topo")!;
    expect(topo).not.toBeNull();
    expect(caminho.closest(".ta-legado")!.parentElement).toBe(topo);
    // a página vem depois do topo, na ilha dela
    const ilha = topo.nextElementSibling!;
    expect(ilha.classList.contains("ta-legado")).toBe(true);
    expect(ilha.parentElement!.id).toBe("conteudo");
    expect(screen.getAllByRole("navigation", { name: "Você está em" })).toHaveLength(1);
  });

  it.each(TA.map(u => [u]))("a tela já refeita na TA (%s) entra direto na moldura, sem o caminho da casca antiga", async (url) => {
    entrar();
    window.history.replaceState(null, "", url);
    const { container } = render(<App />);
    await screen.findByRole("navigation", { name: "Páginas" });
    await act(async () => {});
    expect(container.querySelector(".moldura-legado__topo")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Você está em" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
  });

  it("o Início fica aceso no Início, e a busca abre pela lupa na janela estreita", async () => {
    entrar();
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(aceso()).toEqual(["Início"]);
    // sem matchMedia o jsdom conta como janela estreita: a busca fica atrás da lupa
    expect(screen.getByRole("button", { name: "Abrir a busca" })).toBeTruthy();
  });
});

describe("App: as abas provisórias da área na página antiga (menuMoldura.abasDe)", () => {
  const entrar = () => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu("engenharia");
    if (caminho === "/api/medicoes/lista") return LISTA_VAZIA;
    if (caminho.startsWith("/api/medicoes/mes")) return mesVazio();
    throw new Error("sem dado neste teste");
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("o Financeiro (docs/adr/0023) não tem a fileira provisória: as abas Em aberto e Fechamento são da página", async () => {
    entrar();
    window.history.replaceState(null, "", "/fechamento");
    render(<App />);
    await screen.findByRole("tablist", { name: "Vistas do Financeiro" });
    expect(window.location.pathname).toBe("/financeiro/fechamento");
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
    expect(aceso()).toEqual(["Financeiro"]);
  });

  it("Medições é uma página só no kit: as três vistas são abas dela, e a moldura não põe abas provisórias (#925)", async () => {
    entrar();
    window.history.replaceState(null, "", "/medicoes/mes");
    render(<App />);
    const vistas = within(await screen.findByRole("navigation", { name: "Vistas de Medições" }));
    // a aba Mês diz a competência que abre (a do endereço, ou a anterior ao mês corrente)
    expect(vistas.getAllByRole("link").map(l => l.textContent?.replace(/ · .*/, " · mês"))).toEqual(["Fila", "Mês · mês", "12 meses"]);
    expect(vistas.getAllByRole("link").filter(l => l.getAttribute("aria-current") === "page").map(l => l.textContent)).toEqual([expect.stringMatching(/^Mês · [a-z]{3}\/\d{2}$/)]);
    expect(aceso()).toEqual(["Medições"]);
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
  });

  it("a área de uma página só (SIGA) não tem abas", async () => {
    servir(caminho => {
      if (caminho === "/api/auth/eu") return eu("engenharia");
      if (caminho === "/api/siga") return SIGA_VAZIO;
      throw new Error("sem dado neste teste");
    });
    window.history.replaceState(null, "", "/siga");
    render(<App />);
    expect(await screen.findByText("Nenhum processo acompanhado ainda.")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
  });
});

describe("App: Medições no kit, com três vistas, cada uma com o seu endereço (#643, #805, #923, #925)", () => {
  const entrar = (perfil = "engenharia") => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho === "/api/medicoes/lista") return LISTA_VAZIA;
    if (caminho.startsWith("/api/medicoes/mes")) return mesVazio(new URLSearchParams(caminho.split("?")[1] ?? "").get("competencia") ?? "2026-10");
    if (caminho === "/api/medicoes/12-meses") return { hoje: "2026-11-07", em_trabalho: "2026-10", competencias: [], limites: { dias_alerta: 10, dias_ruim: 20 }, grupos: [] };
    return [];
  });
  beforeEach(() => entrar());
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });
  const vistas = () => within(screen.getByRole("navigation", { name: "Vistas de Medições" }));

  it("as abas levam às três vistas, sem a ilha antiga; /medicoes/anteriores abre a Fila", async () => {
    window.history.replaceState(null, "", "/medicoes");
    render(<App />);
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
    expect(document.querySelector(".ta-legado")).toBeNull();
    await act(async () => { fireEvent.click(vistas().getByRole("link", { name: /Mês/ })); });
    expect(window.location.pathname).toBe("/medicoes/mes");
    expect(await screen.findByText(/^Nenhuma obra ativa em /)).toBeTruthy();
    await act(async () => { fireEvent.click(vistas().getByRole("link", { name: "12 meses" })); });
    expect(window.location.pathname).toBe("/medicoes/12-meses");
    expect(await screen.findByText("Nenhuma obra ativa nas últimas 12 competências.")).toBeTruthy();
    await act(async () => { fireEvent.click(vistas().getByRole("link", { name: "Fila" })); });
    expect(window.location.pathname).toBe("/medicoes");
    cleanup();
    window.history.replaceState(null, "", "/medicoes/anteriores");
    render(<App />);
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
    expect(window.location.pathname).toBe("/medicoes");
  });

  it.each(["/medicoes/quadro", "/resumo-medicoes"])("o endereço antigo %s abre o Mês", async (antigo) => {
    window.history.replaceState(null, "", antigo);
    render(<App />);
    expect(await screen.findByText(/^Nenhuma obra ativa em /)).toBeTruthy();
    expect(window.location.pathname).toBe("/medicoes/mes");
    expect(aceso()).toEqual(["Medições"]);
  });

  it("o endereço antigo /resumo-medicoes?aba=12-meses abre os 12 meses", async () => {
    window.history.replaceState(null, "", "/resumo-medicoes?aba=12-meses");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/medicoes/12-meses"));
    expect(window.location.search).toBe("");
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/12-meses"));
  });

  it("o ?mes= antigo vira ?competencia= no Mês, e a competência pedida vai ao servidor", async () => {
    window.history.replaceState(null, "", "/medicoes/mes?mes=2026-08");
    render(<App />);
    await waitFor(() => expect(window.location.search).toBe("?competencia=2026-08"));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/medicoes/mes?competencia=2026-08"));
  });

  it("a diretoria tem Medições no menu, que abre no Mês, sem o botão Nova medição", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    const item = await waitFor(() => menu().getByRole("link", { name: "Medições" }));
    expect(item.getAttribute("href")).toBe("/medicoes/mes");
    await act(async () => { fireEvent.click(item); });
    expect(await screen.findByText(/^Nenhuma obra ativa em /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Nova medição" })).toBeNull();
  });

  it.each(["/medicoes/em-andamento", "/medicoes/iniciar", "/notas"])("o endereço antigo %s leva à lista, com Medições aceso", async (antigo) => {
    window.history.replaceState(null, "", antigo);
    render(<App />);
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
    expect(window.location.pathname).toBe("/medicoes");
    expect(aceso()).toEqual(["Medições"]);
    expect(menu().queryByRole("link", { name: /Iniciar medição/ })).toBeNull();
    expect(menu().queryByRole("link", { name: /Em andamento/ })).toBeNull();
    expect(document.title).toBe("Medições · grupolotufo");
  });
});

// O aviso flutuante de resposta do orgao (#654) saiu com a casca antiga: quem envia tem o sino da moldura; quem so'
// consulta (diretoria) nao tem sino nem dispara leitura das respostas.
describe("App: o sino de quem envia (no lugar do aviso de resposta do órgão)", () => {
  const entrar = (perfil: string) => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho === "/api/siga") return SIGA_VAZIO;
    if (caminho === "/api/correio/respostas/ler") return { novas: [] };
    return [];
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("quem envia tem o sino, que lê GET /api/sino, e as respostas são lidas ao entrar", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/siga");
    render(<App />);
    expect(await screen.findByRole("button", { name: "Sem notificações" })).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/sino");
    await waitFor(() => expect(api.mock.calls.some(c => c[0] === "/api/correio/respostas/ler")).toBe(true));
    // não pede mais a lista do aviso flutuante
    expect(api).not.toHaveBeenCalledWith("/api/correio/respostas/nao-vistas");
    expect(document.querySelector(".aviso-respostas")).toBeNull();
  });

  it("a diretoria não tem sino e não pede o sino, as respostas nem a conta Microsoft", async () => {
    entrar("diretoria");
    render(<App />);
    await screen.findByRole("navigation", { name: "Páginas" });
    await act(async () => {});
    expect(document.querySelector(".k-sino")).toBeNull();
    expect(screen.queryByRole("button", { name: /notificações/i })).toBeNull();
    expect(api).not.toHaveBeenCalledWith("/api/sino");
    expect(api.mock.calls.some(c => String(c[0]).startsWith("/api/correio/"))).toBe(false);
  });
});

// Endereço fora do perfil: o App leva à entrada (Início) e a moldura mostra o aviso azul no alto do main.
describe("App: o aviso azul do endereço fora do perfil", () => {
  const RESTRITO = "Acesso restrito à Administração.";
  const FORA = "Essa página não está liberada para o seu perfil.";
  const entrar = (perfil: string, permissoes = permissoesDe(perfil)) => servir(caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil, permissoes);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho === "/api/contratos") return [OBRA];
    if (caminho === "/api/siga") return SIGA_VAZIO;
    return [];
  });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it.each([
    // a Administracao, desde o prototipo aprovado de 03/12/2026 (docs/adr/0021), com a frase das outras paginas
    ["/admin", "engenharia", permissoesDe("engenharia"), FORA],
    ["/admin/usuarios", "diretoria", permissoesDe("diretoria"), FORA],
    ["/licitacoes", "engenharia", permissoesDe("engenharia"), RESTRITO],
    ["/siga", "engenharia", ["editar_cadastros", "ver_paineis"], FORA],
    ["/ancoras-docusign", "diretoria", permissoesDe("diretoria"), FORA],
  ])("%s aberto pela %s leva ao Início com o aviso", async (url, perfil, permissoes, texto) => {
    entrar(perfil, permissoes);
    window.history.replaceState(null, "", url);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(window.location.pathname).toBe("/inicio");
    await waitFor(() => expect(avisoAzul()).not.toBeNull());
    expect(avisoAzul()!.textContent).toBe(texto);
    // no alto do main, antes da página
    expect(document.getElementById("conteudo")!.firstElementChild).toBe(avisoAzul());
    expect(aceso()).toEqual(["Início"]);
  });

  it("a Administração recusada diz onde ver o que a aba mostrava: Envios e Conferência levam às Medições ou à obra do link", async () => {
    const dica = () => document.querySelector<HTMLElement>("main#conteudo > .k-aviso.k-aviso--info:not([role=status])");
    entrar("engenharia");
    window.history.replaceState(null, "", "/admin/envios");
    render(<App />);
    await waitFor(() => expect(dica()).not.toBeNull());
    expect(dica()!.textContent).toContain("Os envios de uma medição aparecem na página dela");
    expect(within(dica()!).getByRole("link", { name: "Abrir Medições" }).getAttribute("href")).toBe("/medicoes");
    cleanup();
    window.history.replaceState(null, "", "/admin/conferencia?obra=7");
    render(<App />);
    await waitFor(() => expect(dica()).not.toBeNull());
    expect(dica()!.textContent).toContain("As notas do RM de uma medição ficam na página dela");
    expect(within(dica()!).getByRole("link", { name: "Abrir a obra" }).getAttribute("href")).toBe("/obras/7/medicoes");
    cleanup();
    // as outras abas so' tem a frase
    window.history.replaceState(null, "", "/admin/usuarios");
    render(<App />);
    await waitFor(() => expect(avisoAzul()).not.toBeNull());
    expect(dica()).toBeNull();
  });

  it("o aviso fecha no X", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/admin");
    render(<App />);
    await waitFor(() => expect(avisoAzul()).not.toBeNull());
    await act(async () => { fireEvent.click(within(avisoAzul()!).getByRole("button", { name: "Fechar o aviso" })); });
    expect(avisoAzul()).toBeNull();
    expect(window.location.pathname).toBe("/inicio");
  });

  it("o aviso sai ao ir para outra tela, e não volta ao voltar para o Início", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/admin");
    render(<App />);
    await waitFor(() => expect(avisoAzul()).not.toBeNull());
    await act(async () => { fireEvent.click(menu().getByRole("link", { name: "Obras" })); });
    expect(window.location.pathname).toBe("/obras");
    expect(avisoAzul()).toBeNull();
    await act(async () => { fireEvent.click(menu().getByRole("link", { name: "Início" })); });
    expect(window.location.pathname).toBe("/inicio");
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(avisoAzul()).toBeNull();
  });

  it("o aviso não volta depois de passar por uma tela que o perfil vê, ainda que seja do tipo das recusadas", async () => {
    // a diretoria e' recusada nas Ancoras, mas ve o SIGA: ir ao SIGA e voltar ao Inicio nao traz o aviso de volta
    entrar("diretoria");
    window.history.replaceState(null, "", "/ancoras-docusign");
    render(<App />);
    await waitFor(() => expect(avisoAzul()).not.toBeNull());
    await act(async () => { fireEvent.click(menu().getByRole("link", { name: "SIGA" })); });
    expect(window.location.pathname).toBe("/siga");
    await act(async () => { fireEvent.click(menu().getByRole("link", { name: "Início" })); });
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(avisoAzul()).toBeNull();
  });

  it("o endereço do próprio perfil abre sem aviso", async () => {
    entrar("admin");
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    await act(async () => {});
    expect(avisoAzul()).toBeNull();
  });
});

// #814 (decisão do dono de 18/11/2026, #805): o caminho no alto de toda página antiga, as rotas das páginas e os
// endereços de antes. Na moldura, o caminho fica no topo da página antiga (.moldura-legado__topo).
describe("App: o caminho no alto e as páginas da moldura (#814)", () => {
  const entrar = (perfil: string, permissoes = permissoesDe(perfil)) => servir(async caminho => {
    if (caminho === "/api/auth/eu") return eu(perfil, permissoes);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    if (caminho === "/api/inicio") return { avisos: [] };
    if (caminho === AVISOS_DA_INICIO) return { avisos: [], vencimentos: VENCIMENTOS_VAZIOS };
    if (caminho === "/api/contratos") return [{ ...OBRA, contratante_chave: "sinfra" }];
    if (caminho === "/api/documentos") return (await import("./documentosTeste")).PAINEL;
    if (caminho === "/api/siga") return SIGA_VAZIO;
    if (caminho === "/api/medicoes/lista") return LISTA_VAZIA;
    if (caminho.startsWith("/api/medicoes/fila")) return filaVazia("2026-11");
    if (caminho === "/api/health" || caminho.startsWith("/api/correio/respostas")) return [];
    // o Financeiro (docs/adr/0023), com os dados inventados de financeiroTeste.ts
    if (caminho === "/api/a-receber") return emAberto();
    if (caminho === "/api/fechamento") return fechamento();
    // o que a página pedir além disso falha: ela mostra a falha de leitura dela, e a moldura continua de pé
    throw new Error("sem dado neste teste");
  });
  beforeEach(() => { try { localStorage.clear(); } catch { /* sem armazenamento */ } });
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  // o topo da página antiga (as páginas de detalhe têm o próprio <header>, que não é ele)
  const topo = () => document.querySelector<HTMLElement>(".moldura-legado__topo")!;
  const caminho = () => within(topo()).getByRole("navigation", { name: "Você está em" });
  const trechos = () => [...caminho().querySelectorAll("li")].map(li => li.textContent);
  const endereco = () => window.location.pathname + window.location.search;

  it("/a-receber abre o Financeiro na aba Em aberto: o endereço vira /financeiro, com o título e o item Financeiro aceso", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/a-receber");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Financeiro" })).toBeTruthy();
    await waitFor(() => expect(endereco()).toBe("/financeiro"));
    expect(screen.getByRole("tab", { name: "Em aberto" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("region", { name: "Notas em aberto" })).toBeTruthy();
    expect(aceso()).toEqual(["Financeiro"]);
    expect(document.title).toBe("Financeiro · grupolotufo");
    // a página do kit não tem o topo da página antiga
    expect(document.querySelector(".moldura-legado__topo")).toBeNull();
  });

  it.each([
    ["/a-receber?contratante=sinfra", "/financeiro?contratante=sinfra"],
    ["/obras/contratante/sinfra/a-receber", "/financeiro?contratante=sinfra"],
    ["/fechamento", "/financeiro/fechamento"],
    ["/fechamento/meses?ano=2025", "/financeiro/fechamento?ano=2025"],
    ["/fechamento/comparacao?ano=2025", "/financeiro/fechamento?ano=2025&vista=comparar"],
    ["/fechamento/contratantes", "/financeiro/fechamento?vista=contratantes"],
    ["/financeiro?aba=fechamento", "/financeiro/fechamento"],
    ["/financeiro/em-aberto?contratante=sinfra", "/financeiro?contratante=sinfra"],
    ["/carteira/producao", "/financeiro/fechamento"],
  ])("o endereço de antes %s abre o Financeiro em %s", async (de, para) => {
    entrar("engenharia");
    window.history.replaceState(null, "", de);
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Financeiro" });
    await waitFor(() => expect(endereco()).toBe(para));
    await act(async () => {});
    expect(endereco()).toBe(para);
    expect(aceso()).toEqual(["Financeiro"]);
  });

  it("o Fechamento entra no título; a vista fica na busca", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/financeiro/fechamento?vista=comparar");
    render(<App />);
    await screen.findByRole("region", { name: "Números de 2026" });
    expect(document.title).toBe("Financeiro · Fechamento · grupolotufo");
    expect(screen.getByRole("tab", { name: "Fechamento" }).getAttribute("aria-selected")).toBe("true");
  });

  // Documentos no kit (prototipo aprovado de 03/12/2026, docs/adr/0028): tres abas na propria pagina, a empresa como filtro
  const abaDocumentos = () => within(screen.getByRole("tablist", { name: "Vistas de Documentos" })).getAllByRole("tab")
    .filter(t => t.getAttribute("aria-selected") === "true").map(t => t.textContent?.replace(/\d.*$/, ""));

  it("Documentos tem três endereços, cada um com a aba acesa e o título dele; o item Documentos fica aceso", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/documentos/garantias");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Documentos" })).toBeTruthy();
    expect(aceso()).toEqual(["Documentos"]);
    expect(abaDocumentos()).toEqual(["Garantias"]);
    expect(document.title).toBe("Garantias · Documentos · grupolotufo");
    // a pagina do kit nao tem o topo da pagina antiga nem as abas provisorias
    expect(document.querySelector(".moldura-legado__topo")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Vistas" })).toBeNull();
    await screen.findByRole("link", { name: /Ver a apólice AP-0001/ });
    // pela aba, a Regularidade mensal: outro endereco, outra aba acesa, o mesmo item
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /Regularidade/ })); });
    expect(endereco()).toBe("/documentos/regularidade");
    expect(abaDocumentos()).toEqual(["Regularidade mensal"]);
    expect(document.title).toBe("Regularidade mensal · Documentos · grupolotufo");
    // e pelo item do menu, a primeira aba da area
    await act(async () => { fireEvent.click(menu().getByRole("link", { name: "Documentos" })); });
    expect(endereco()).toBe("/documentos");
    expect(abaDocumentos()).toEqual(["Certidões"]);
  });

  it("o link salvo /documentos?empresa=N fica no filtro da empresa; o número que não é de empresa é ignorado", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/documentos?empresa=3#emp-3");
    render(<App />);
    expect(await screen.findByRole("button", { name: "Remover o filtro Empresa: Beta Construções Ltda" })).toBeTruthy();
    expect(endereco()).toBe("/documentos?empresa=3");
    expect(aceso()).toEqual(["Documentos"]);
    cleanup();
    window.history.replaceState(null, "", "/documentos?empresa=abc");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Documentos" })).toBeTruthy();
    expect(window.location.pathname).toBe("/documentos");
    expect(screen.queryByRole("button", { name: /Remover o filtro Empresa/ })).toBeNull();
  });

  it.each([
    ["/documentos/3", "/documentos?empresa=3", "Certidões"],
    ["/documentos/3/certidoes", "/documentos?empresa=3", "Certidões"],
    ["/documentos/3/regularidade", "/documentos/regularidade?empresa=3", "Regularidade mensal"],
    ["/documentos/3/garantia", "/documentos/garantias?empresa=3", "Garantias"],
  ])("a página da empresa de antes %s vira o filtro: %s", async (antigo, novo, aba) => {
    entrar("engenharia");
    window.history.replaceState(null, "", antigo);
    render(<App />);
    await waitFor(() => expect(endereco()).toBe(novo));
    expect(await screen.findByRole("button", { name: "Remover o filtro Empresa: Beta Construções Ltda" })).toBeTruthy();
    expect(abaDocumentos()).toEqual([aba]);
    expect(aceso()).toEqual(["Documentos"]);
    expect(screen.getByText(`Endereço antigo ${new URL(antigo, "http://x").pathname} redirecionado.`)).toBeTruthy();
  });

  it.each([
    ["/documentos?aba=regularidade", "/documentos/regularidade", "Regularidade mensal"],
    ["/documentos?aba=garantias", "/documentos/garantias", "Garantias"],
    ["/documentos?aba=certidoes", "/documentos", "Certidões"],
    ["/documentos/certidoes", "/documentos", "Certidões"],
    ["/certidoes", "/documentos", "Certidões"],
  ])("o endereço de antes %s abre %s", async (antigo, novo, aba) => {
    entrar("engenharia");
    window.history.replaceState(null, "", antigo);
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Documentos" })).toBeTruthy();
    await waitFor(() => expect(endereco()).toBe(novo));
    expect(aceso()).toEqual(["Documentos"]);
    expect(abaDocumentos()).toEqual([aba]);
  });

  // A lista de Obras no kit (protótipo aprovado de 03/12/2026) tomou o lugar da página do contratante: o endereço de
  // antes, de qualquer aba, abre a lista no chip dele
  it("a página do contratante de antes abre a lista de Obras no chip dele, com o caminho do kit", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/obras/contratante/sinfra?situacao=todas");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Obras" });
    await waitFor(() => expect(endereco()).toBe("/obras?situacao=todas&contratante=sinfra"));
    const nav = await screen.findByRole("navigation", { name: "Caminho" });
    await waitFor(() => expect([...nav.querySelectorAll("li")].map(li => li.textContent)).toEqual(["Obras", "SINFRA"]));
    expect(document.querySelector(".moldura-legado__topo")).toBeNull();
    expect(aceso()).toEqual(["Obras"]);
  });

  it.each([
    ["medicoes", "engenharia", "/obras?contratante=sinfra"],
    ["siga", "engenharia", "/obras?contratante=sinfra"],
    ["avisos", "engenharia", "/obras?contratante=sinfra"],
    ["obras", "engenharia", "/obras?contratante=sinfra"],
  ])("a aba %s do contratante de antes abre a lista de Obras no chip dele (%s)", async (aba, perfil, destino) => {
    entrar(perfil);
    window.history.replaceState(null, "", `/obras/contratante/sinfra/${aba}`);
    render(<App />);
    await waitFor(() => expect(endereco()).toBe(destino));
    await act(async () => {});
    expect(endereco()).toBe(destino);
  });

  it("a aba do SIGA do contratante segue a tela SIGA: quem não tem `ver_siga` cai na lista de Obras do contratante (#829)", async () => {
    entrar("diretoria", ["ver_paineis"]);
    window.history.replaceState(null, "", "/obras/contratante/sinfra/siga");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Obras" });
    await waitFor(() => expect(endereco()).toBe("/obras?contratante=sinfra"));
    expect(api.mock.calls.some(c => String(c[0]).includes("/siga"))).toBe(false);
  });

  it("a vista entra no título da aba do navegador; a página do kit não tem o topo da página antiga", async () => {
    entrar("engenharia");
    window.history.replaceState(null, "", "/medicoes/12-meses");
    render(<App />);
    await waitFor(() => expect(document.title).toBe("Medições · 12 meses · grupolotufo"));
    // a aba Fila leva à vista padrão, que não entra no título
    await act(async () => { fireEvent.click(within(screen.getByRole("navigation", { name: "Vistas de Medições" })).getByRole("link", { name: "Fila" })); });
    expect(endereco()).toBe("/medicoes");
    expect(await screen.findByRole("table", { name: "Medições em aberto" })).toBeTruthy();
    expect(document.querySelector(".moldura-legado__topo")).toBeNull();
    expect(document.title).toBe("Medições · grupolotufo");
  });

  it.each([
    ["/avisos", ["Avisos"], []],
  ])("toda página antiga tem o caminho no alto: %s", async (url, esperado, itemAceso) => {
    entrar("admin");
    window.history.replaceState(null, "", url);
    render(<App />);
    await screen.findByRole("navigation", { name: "Páginas" });
    await waitFor(() => expect(trechos()).toEqual(esperado));
    expect(screen.getAllByRole("navigation", { name: "Você está em" })).toHaveLength(1);
    expect(aceso()).toEqual(itemAceso);
    // o trecho da página é o título (o h1)
    const titulo = topo().querySelector(".caminho__trecho--titulo");
    expect(titulo!.textContent).toBe(esperado[esperado.length - 1]);
    expect(titulo!.querySelector("h1")).not.toBeNull();
  });

  // a Administracao no kit (prototipo aprovado de 03/12/2026): o caminho e o h1 sao os da pagina (CabecaPagina), sem o
  // caminho antigo no alto
  it.each([
    ["/admin", ["Sistema", "Administração"]],
    ["/admin/usuarios", ["Sistema", "Administração", "Usuários"]],
  ])("a Administração tem o caminho do kit: %s", async (url, esperado) => {
    entrar("admin");
    window.history.replaceState(null, "", url);
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Caminho" });
    expect([...nav.querySelectorAll("li")].map(li => li.textContent)).toEqual(esperado);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Administração");
    expect(screen.queryByRole("navigation", { name: "Você está em" })).toBeNull();
    expect(aceso()).toEqual(["Administração"]);
  });

  it("as Âncoras DocuSign têm o caminho do kit, sem o caminho antigo no alto", async () => {
    entrar("admin");
    window.history.replaceState(null, "", "/ancoras-docusign");
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Caminho" });
    expect([...nav.querySelectorAll("li")].map(li => li.textContent)).toEqual(["Sistema", "Âncoras DocuSign"]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Âncoras DocuSign");
    expect(screen.queryByRole("navigation", { name: "Você está em" })).toBeNull();
    expect(document.querySelector(".ta-legado .anc-pagina")).toBeNull();
  });

  it("a Minha conta abre pelo menu do avatar; fora do menu lateral, nenhum item acende", async () => {
    entrar("diretoria");
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    expect(menu().queryByRole("link", { name: "Minha conta" })).toBeNull();
    // a diretoria vê os seis itens de todos, sem Licitações nem Administração
    expect(menu().getAllByRole("link").map(l => l.textContent)).toEqual(["Início", "Medições", "Obras", "SIGA", "Documentos", "Financeiro"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Diretoria de Exemplo, Diretoria: abrir o menu da conta/ })); });
    const conta = screen.getByRole("menu", { name: "Conta" });
    await act(async () => { fireEvent.click(within(conta).getByRole("menuitem", { name: "Minha conta" })); });
    expect(endereco()).toBe("/conta");
    expect(await screen.findByRole("heading", { level: 1, name: "Minha conta" })).toBeTruthy();
    expect(aceso()).toEqual([]);
    expect(document.title).toBe("Minha conta · grupolotufo");
    // no kit (docs/adr/0029): sem caminho no alto, nem o antigo nem o do cabecalho
    expect(screen.queryByRole("navigation", { name: "Você está em" })).toBeNull();
    expect(document.querySelector(".moldura-legado__topo")).toBeNull();
  });
});

// A janela "Sessao expirada" (tela Entrar aprovada em 03/12/2026; docs/adr/0022): o 401 unico de api.ts avisa o App, que a
// abre por cima da moldura sem desmontar a pagina. Aqui `api` e' substituida: o aviso vem de `avisarSessaoExpirada`, o
// mesmo que api.ts chama no 401 (api.test.ts).
describe("App: a janela Sessão expirada", () => {
  const entrar = (perfil = "engenharia") => servir(caminho => {
    if (caminho === "/api/auth/login") return { nome: NOMES[perfil], perfil, csrf: "ficha-nova" };
    if (caminho === "/api/auth/eu") return eu(perfil);
    if (caminho === "/api/inicio/painel") return PAINEL_MINIMO;
    throw new Error("sem dado neste teste");
  });
  const janelas = () => document.querySelectorAll<HTMLDialogElement>("dialog.k-janela--presa");
  afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

  it("um 401 abre a janela por cima da tela, sem desmontá-la; dois 401 juntos abrem uma só; entrar fecha e o digitado continua", async () => {
    entrar();
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    const titulo = await screen.findByRole("heading", { level: 1, name: "Início" });
    fireEvent.click(screen.getByRole("button", { name: "Abrir a busca" }));
    const busca = document.querySelector<HTMLInputElement>(".k-busca__campo")!;
    fireEvent.change(busca, { target: { value: "MT-251" } });

    act(() => { avisarSessaoExpirada(); avisarSessaoExpirada(); });
    expect(janelas()).toHaveLength(1);
    expect(janelas()[0].open).toBe(true);
    expect(document.querySelector(".k-casca")!.contains(janelas()[0])).toBe(true);
    expect(document.contains(titulo)).toBe(true);
    expect(document.title).toBe("Sessão expirada · grupolotufo");
    expect((within(janelas()[0]).getByLabelText("E-mail") as HTMLInputElement).value).toBe("exemplo@exemplo.invalid");

    fireEvent.change(within(janelas()[0]).getByLabelText("Senha"), { target: { value: "senha-de-teste" } });
    fireEvent.click(within(janelas()[0]).getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(janelas()).toHaveLength(0));
    expect(document.contains(titulo)).toBe(true);
    expect(document.contains(busca)).toBe(true);
    expect(busca.value).toBe("MT-251");
    expect(document.title).toBe("Início · grupolotufo");
    expect(window.location.pathname).toBe("/inicio");
  });

  it("Entrar com outra conta: a tela Entrar inteira, vazia, no mesmo endereço; depois de entrar, o endereço continua", async () => {
    entrar();
    window.history.replaceState(null, "", "/inicio");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Início" });
    act(() => { avisarSessaoExpirada(); });
    fireEvent.click(screen.getByRole("button", { name: "Entrar com outra conta" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Entrar" })).toBeTruthy();
    expect(document.querySelector(".k-casca")).toBeNull();
    expect((screen.getByLabelText("E-mail") as HTMLInputElement).value).toBe("");
    expect(window.location.pathname).toBe("/inicio");
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "administracao@exemplo.com.br" } });
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "senha-de-teste" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Início" })).toBeTruthy();
    expect(window.location.pathname).toBe("/inicio");
  });

  it("na tela Entrar (sem sessão), o aviso não abre janela nenhuma", async () => {
    servir(() => { throw new ApiErro(401, "sem sessão"); });
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Entrar" });
    act(() => { avisarSessaoExpirada(); });
    expect(janelas()).toHaveLength(0);
  });
});

// a abertura com a rede ou o servidor fora: so' o 401 diz que nao ha' sessao, e so' ele leva a' tela Entrar
describe("App: a pergunta de quem está logado sem resposta", () => {
  let resposta: () => unknown = () => null;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    window.history.replaceState(null, "", "/obras");
    servir(caminho => (caminho === "/api/auth/eu" ? resposta() : []));
  });
  afterEach(() => { cleanup(); api.mockReset(); vi.useRealTimers(); window.history.replaceState(null, "", "/"); });
  const passar = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const recusar = (status: number, mensagem: string) => () => { throw new ApiErro(status, mensagem); };
  const perguntas = () => api.mock.calls.filter(c => c[0] === "/api/auth/eu").length;

  it.each([["a rede caiu", 0, "Sem conexão com o servidor."], ["o servidor falhou", 500, "Servidor indisponível — tente novamente em instantes."]])(
    "%s: diz o motivo sem pedir a senha, e Tentar novamente abre a tela com a sessão que já valia", async (_, status, motivo) => {
      resposta = recusar(status, motivo);
      render(<App />);
      await passar();
      expect(screen.getByRole("alert").textContent).toContain(motivo);
      expect(screen.queryByLabelText("Senha")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      await passar();
      expect(screen.getByRole("alert").textContent).toContain(motivo);
      expect(perguntas()).toBe(2);
      resposta = () => eu("diretoria");
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      await passar();
      expect(menu()).toBeTruthy();
      expect(window.location.pathname).toBe("/obras");
    });

  it("tenta sozinha a cada 5 s, e para quando a tela abre", async () => {
    resposta = recusar(0, "Sem conexão com o servidor.");
    render(<App />);
    await passar();                                  // a falha na tela: daqui contam os 5 s
    await passar(4_999);
    expect(perguntas()).toBe(1);
    await passar(1);
    expect(perguntas()).toBe(2);
    await passar(5_000);
    expect(perguntas()).toBe(3);
    resposta = () => eu("diretoria");
    await passar(5_000);
    expect(menu()).toBeTruthy();
    await passar(20_000);
    expect(perguntas()).toBe(4);
  });

  it("a sessão acabou enquanto o servidor estava fora: aí sim, a tela Entrar", async () => {
    resposta = recusar(0, "Sem conexão com o servidor.");
    render(<App />);
    await passar();
    resposta = recusar(401, "Sessão inválida ou expirada");
    await passar(5_000);
    expect(screen.getByLabelText("Senha")).toBeTruthy();
    expect(screen.queryByText("Sem conexão com o servidor.")).toBeNull();
  });
});

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Aviso } from "./Alertas";
import Inicio, { type PainelInicio, type VencimentoDoPainel, type VencimentosDaInicio } from "./Inicio";
import type { AtoDaLista, LinhaDaLista, ListaMedicoes } from "./listaMedicoes";
import type { ComQuem } from "./filaMedicoes";
import type { Usuario } from "./Login";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { fmtMesExtenso, mesAtualLocal } from "./tempo";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

// Obras, medicoes, valores e datas inventados. As quatro leituras da Inicio: o painel (os numeros), a lista de
// Medicoes, os avisos com os vencimentos (uma leitura so' da fila no servidor, #947) e os processos do SIGA sem medicao.
const OPERA = { id: 1, nome: "Pessoa da Engenharia", email: "eng@exemplo.com.br", perfil: "admin", permissoes: ["ver_siga"] } as unknown as Usuario;
const DIRETORIA = { ...OPERA, perfil: "diretoria" } as unknown as Usuario;

const venc = (extra: Partial<VencimentoDoPainel>): VencimentoDoPainel => ({
  tipo: "execucao_vencendo", grupo: "prazo", providencia: "Pedir prorrogação", detalhe: "Fim da execução", contrato_id: 5,
  obra: "Estações BRT", contratante: "SINFRA", entidade_id: null, empresa: null, data: "2026-12-20", dias: 20, situacao: "breve",
  destino: { tela: "contrato", id: 5, aba: "prazos" }, data_base_mes: null, ...extra,
});
const ITENS: VencimentoDoPainel[] = [
  venc({ tipo: "reajuste_pleito", grupo: "reajuste", providencia: "Pedir reajuste", detalhe: "Data-base 12/2025", contrato_id: 3, obra: "MT-388",
    data: "2026-12-05", dias: 5, situacao: "critico", destino: { tela: "contrato", id: 3, aba: "reajuste" }, data_base_mes: "2025-12" }),
  venc({}),
  venc({ tipo: "documentos_empresa", grupo: "certidao", providencia: "Renovar certidão", detalhe: "CND federal", contrato_id: null, obra: null,
    contratante: null, entidade_id: 1, empresa: "Construtora Alfa Ltda", data: "2026-11-28", dias: -2, situacao: "critico", destino: { tela: "documentos" } }),
  venc({ tipo: "vigencia_vencendo", detalhe: "Fim da vigência", contrato_id: 6, obra: "Terminais BRT", contratante: "MT-PAR",
    data: "2027-01-28", dias: 59, situacao: "neutro", destino: { tela: "contrato", id: 6, aba: "prazos" } }),
];
const painel = (): PainelInicio => ({
  hoje: "2026-11-30", competencia: "2026-10",
  medido: { valor_centavos: 841_265_000, anterior: { competencia: "2026-09", valor_centavos: 757_900_000 } },
  protocolado: { valor_centavos: 692_730_000, anterior: { competencia: "2026-09", ate: "2026-10-30", valor_centavos: 700_000_000 } },
  obras: { protocoladas: 14, ativas: 22, percentual_por_mil: 636 },
});
const VENCIMENTOS: VencimentosDaInicio = { itens: ITENS, total: 4, na_tela: 6, limites: { critico_ate_dias: 15, breve_ate_dias: 45 },
  grupos: [{ id: "reajuste", rotulo: "Reajuste", quantidade: 1 }, { id: "prazo", rotulo: "Prazo", quantidade: 2 },
    { id: "certidao", rotulo: "Certidão", quantidade: 1 }] };
const AVISOS_DA_INICIO = "/api/inicio?vencimentos=1";

const NOMES = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota"];
const QUEM: (ComQuem | null)[] = ["lotufo", "lotufo", "orgao", "lotufo", "faturamento", "lotufo"];
const ATO: (AtoDaLista | null)[] = ["iniciar_medicao", "enviar_planilha", "registrar_boletim", "gerar_espelho", null, "enviar_nota"];
/** `passo`: 0 = nao iniciada; 1 a 5 = o passo da vez. */
function linha(id: number, obra: string, passo: number, dias: number | null, extra: Partial<LinhaDaLista> = {}): LinhaDaLista {
  return {
    contrato_id: id, obra, obra_numero: null, contratante: "SINFRA", medicao_id: passo === 0 ? null : id * 10, medicao_ids: passo === 0 ? [] : [id * 10],
    medicao: passo === 0 ? null : `${id}ª medição`, competencia: "2026-11", com_quem: QUEM[passo],
    passo: { numero: passo, nome: passo >= 1 ? NOMES[passo - 1] : null, posicao: passo >= 1 ? passo : null, total: 5 },
    passos: NOMES.map((nome, i) => ({ numero: i + 1, nome, situacao: i + 1 < passo ? "feito" : i + 1 === passo ? "atual" : "futuro" })),
    parada: passo === 0 ? null : { dias_uteis: dias, desde: dias === null ? null : "2026-11-20", hoje: false, tom: dias !== null && dias >= 20 ? "ruim" : "neutro" },
    acao: ATO[passo], nota_enviada_em: null, siga: null,
    pedido_centavos: null, aprovado_centavos: null, aprovado_com_pedido_centavos: null, pedido_do_aprovado_centavos: null,
    abaixo_do_pedido_centavos: null, acima_do_pedido_centavos: null,
    ...extra,
  };
}
const LISTA: ListaMedicoes = {
  // duas obras a mais em `obras` do que na conta das planilhas: a em encerramento e a sem fluxo de medicao
  hoje: "2026-11-30", em_trabalho: "2026-11", obras: Array.from({ length: 7 }, () => ({})) as ListaMedicoes["obras"],
  planilhas: { obras: 5, obras_enviaram: 2 },
  limites: { dias_alerta: 10, dias_ruim: 20, dias_anexar_nota: 7 },
  numeros: { abertas: 6, com: { lotufo: 4, faturamento: 2, orgao: 1 }, concluidas: 0 },
  grupos: [
    { com_quem: "lotufo", linhas: [
      linha(41, "Corredor Iota", 3, 22, { competencia: "2026-10" }),
      linha(4, "Maternidade Beta", 1, 6),
      linha(1, "Sede Alfa", 0, null),
    ] },
    { com_quem: "faturamento", linhas: [linha(6, "Estações Épsilon", 4, 9, { acao: "anexar_nota" }), linha(7, "Ponte Mu", 4, 3)] },
    { com_quem: "orgao", linhas: [linha(12, "Rodovia Gama", 2, 48, { competencia: "2026-10" })] },
  ],
  concluidas: [],
};
const aviso = (extra: Partial<Aviso> & { quem_age?: "lotufo" | "orgao" }): Aviso =>
  ({ tipo: "pedido_sem_resposta", nivel: "atencao", mensagem: "Pedido de prorrogação sem resposta há 30 dias", contrato_id: 9,
    obra: "Escola Teta", publico: [], valor_centavos: null, quem_age: "orgao", ...extra }) as unknown as Aviso;
const AVISOS = [aviso({}), aviso({ tipo: "planilha_nao_enviada", quem_age: "lotufo", mensagem: "Planilha não enviada" }),
  aviso({ tipo: "cadastro_incompleto", quem_age: "lotufo", mensagem: "Cadastro da obra incompleto", obra: "Escola Teta" })];
const PROCESSOS = [{ id: 77, numero: "SIGA-2026/0123", nome: null, contrato_id: 12, obra: "Rodovia Gama", o_que_e: null,
  medicao_proposta: { id: 120, titulo: "12ª medição" }, dias_sem_movimentacao: 3 }];

async function abrir(usuario: Usuario = OPERA, falha: Record<string, Error> = {}, lista = LISTA, avisos = AVISOS, numeros = painel(), vencimentos = VENCIMENTOS) {
  const pedidos: string[] = [];
  api.mockImplementation(async (caminho: string) => {
    pedidos.push(caminho);
    if (falha[caminho]) throw falha[caminho];
    if (caminho === "/api/inicio/painel") return numeros;
    if (caminho === "/api/medicoes/lista") return lista;
    if (caminho === AVISOS_DA_INICIO) return { avisos, vencimentos };
    if (caminho === "/api/siga/a-conferir") return PROCESSOS;
    throw new Error(`rota inesperada: ${caminho}`);
  });
  const ir = vi.fn();
  render(<Inicio ir={ir} usuario={usuario} />);
  if (!falha[AVISOS_DA_INICIO]) await screen.findByRole("region", { name: /^Vencimentos/ });
  else await screen.findByText("Não foi possível ler os avisos.");
  if (!falha["/api/medicoes/lista"]) await screen.findByRole("region", { name: /^Medições/ });
  return { ir, pedidos };
}

const limpo = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");
const regiao = (nome: RegExp) => screen.getByRole("region", { name: nome });

afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

describe("Início no kit", () => {
  it("abre com o h1 escondido e o carregando; a falha de uma leitura não derruba as outras", async () => {
    api.mockImplementation(() => new Promise(() => {}));
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(screen.getByRole("heading", { level: 1, name: "Início" }).className).toContain("k-so-leitor");
    // a forma da tela no lugar do texto (#1007): os tres numeros e as duas tabelas, com o cabecalho de verdade
    expect(screen.getAllByRole("status").map(e => e.textContent)).toContain("Carregando o início…");
    expect(document.querySelectorAll(".k-numero[data-estado='carregando']").length).toBe(3);
    expect(screen.getAllByRole("columnheader", { name: "Sem movimentação" }).length).toBe(2);
    expect(screen.queryByRole("region", { name: /^Medições/ })).toBeNull();
    cleanup();
    const { ApiErro } = await import("./api");
    await abrir(OPERA, { "/api/medicoes/lista": new ApiErro(500, "Servidor indisponível") });
    expect(screen.getByText("Não foi possível ler as medições.")).toBeTruthy();
    expect(regiao(/^Vencimentos/)).toBeTruthy();
  });

  it("lê a fila de avisos uma vez: os vencimentos vêm com os avisos, e os números pintam antes deles (#947)", async () => {
    const { pedidos } = await abrir();
    // uma chamada so' para a fila (avisos e vencimentos juntos); nenhuma para /api/inicio sem os vencimentos
    expect(pedidos.filter(c => c.startsWith("/api/inicio")).sort()).toEqual(["/api/inicio/painel", AVISOS_DA_INICIO].sort());
    cleanup();
    // a fila ainda lendo: os numeros ja' estao na tela, e os vencimentos mostram que estao carregando
    let soltar: (v: unknown) => void = () => {};
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/inicio/painel") return painel();
      if (caminho === "/api/medicoes/lista") return LISTA;
      if (caminho === AVISOS_DA_INICIO) return new Promise(r => { soltar = r; });
      return PROCESSOS;
    });
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(await screen.findByRole("link", { name: /Medido de outubro/ })).toBeTruthy();
    expect(screen.getByText("Carregando os vencimentos…")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Vencimentos/ })).toBeNull();
    await act(async () => { soltar({ avisos: AVISOS, vencimentos: VENCIMENTOS }); });
    expect(await screen.findByRole("region", { name: /^Vencimentos/ })).toBeTruthy();
    expect(screen.queryByText("Carregando os vencimentos…")).toBeNull();
    cleanup();
    // a fila falhou: os numeros ficam, e a falha aparece nos dois blocos que ela alimenta (os avisos e os vencimentos),
    // cada um com o "Tentar novamente"; os vencimentos nao ficam "carregando" para sempre
    const { ApiErro } = await import("./api");
    await abrir(OPERA, { [AVISOS_DA_INICIO]: new ApiErro(500, "Servidor indisponível") });
    expect(screen.getByRole("link", { name: /Medido de outubro/ })).toBeTruthy();
    expect(screen.queryByText("Carregando os vencimentos…")).toBeNull();
    expect(screen.queryByRole("region", { name: /^Vencimentos/ })).toBeNull();
    expect(screen.getByText("Não foi possível ler os avisos.")).toBeTruthy();
    expect(screen.getByText("Não foi possível ler os vencimentos.")).toBeTruthy();
    cleanup();
    // a tela nova diante do servidor antigo (os segundos do deploy): a resposta vem sem os vencimentos e a tela nao quebra
    api.mockImplementation(async (caminho: string) => {
      if (caminho === "/api/inicio/painel") return painel();
      if (caminho === "/api/medicoes/lista") return LISTA;
      if (caminho === AVISOS_DA_INICIO) return { avisos: AVISOS };
      return PROCESSOS;
    });
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(await screen.findByRole("region", { name: /^Medições/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Vencimentos/ })).toBeNull();
    expect(screen.queryByText("Carregando os vencimentos…")).toBeNull();
  });

  it("a fileira dos números já nasce na forma final: o que vem embaixo não desce quando eles chegam", async () => {
    // cada celula, linha por linha: a altura vem delas
    const linhas = () => [...document.querySelectorAll(".k-numeros .k-numero")].map(c => [...c.children].map(e => e.className));
    const rotulos = () => [...document.querySelectorAll(".k-numeros .k-numero__rotulo")].map(limpo);
    let soltar: (v: unknown) => void = () => {};
    api.mockImplementation((caminho: string) => new Promise(r => { if (caminho === "/api/inicio/painel") soltar = r; }));
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    const antes = linhas(), nomes = rotulos();
    expect(antes).toEqual(Array(3).fill(["k-numero__rotulo", "k-numero__valor", "k-numero__apoio"]));
    // a competencia em trabalho e' o mes anterior ao de hoje: o rotulo nao muda (nem quebra diferente) com a resposta
    const mes = fmtMesExtenso(mesAtualLocal(), 1);
    expect(nomes).toEqual([`Medido de ${mes}`, `Protocolado de ${mes}`, `Obras com a medição de ${mes} protocolada`]);
    // sem referencia (os primeiros dias do mes), a linha da variacao fica em branco no lugar, e nao some
    const p = painel();
    p.protocolado.anterior = null;
    await act(async () => { soltar(p); });
    expect(screen.getByRole("link", { name: /Protocolado de outubro/ })).toBeTruthy();
    expect(linhas()).toEqual(antes);
    expect([...document.querySelectorAll<HTMLElement>(".k-numero__apoio .k-selo--pequeno")].filter(e => e.style.visibility === "hidden").length).toBe(1);
  });

  it("os três números levam o mês da competência e abrem a página que os explica", async () => {
    const { ir } = await abrir();
    const numeros = screen.getByRole("link", { name: /Medido de outubro/ });
    expect(limpo(numeros)).toContain("R$ 8.412.650,00");
    expect(limpo(screen.getByRole("link", { name: /Protocolado de outubro/ }))).toContain("sobre setembro até 30/10");
    const obras = screen.getByRole("link", { name: /Obras com a medição de outubro protocolada/ });
    expect(limpo(obras)).toContain("14 de 22 obras");
    // a base dos valores vai escrita uma vez, no alto dos números
    expect(limpo(regiao(/^Números de outubro/))).toContain("Valores na participação da Lotufo");
    // os dois valores abrem o Fechamento do mês, na mesma participação; o Mês das medições é no valor integral, e nele a
    // medição já recebida sai do Protocolado. As obras abrem o Mês, e o apoio diz que as recebidas contam
    expect(screen.getByRole("link", { name: /Protocolado de outubro/ }).getAttribute("href")).toBe("/financeiro/fechamento?mes=2026-10");
    expect(obras.getAttribute("href")).toBe("/medicoes/mes?competencia=2026-10");
    expect(limpo(obras)).toContain("de 22 ativas · conta as já recebidas");
    expect(numeros.getAttribute("href")).toBe("/financeiro/fechamento?mes=2026-10");
    fireEvent.click(numeros);
    expect(ir.mock.calls[0][0]).toEqual({ tela: "financeiro", aba: "fechamento" });
  });

  it("o Protocolado diz o que o Financeiro soma a mais, da obra sem envio da nota", async () => {
    await abrir(OPERA, {}, LISTA, AVISOS, { ...painel(), protocolado: { valor_centavos: 0, anterior: null, sem_envio_centavos: 56_789_013 } });
    expect(limpo(screen.getByRole("link", { name: /Protocolado de outubro/ })))
      .toBe("Protocolado de outubroR$ 0,00no Financeiro, mais R$ 567.890,13 de obra sem envio da nota");
  });

  it("o medido do mês que ainda se mede diz que é parcial, sem subiu nem caiu", async () => {
    await abrir(OPERA, {}, LISTA, AVISOS, { ...painel(), medido: { valor_centavos: 0, anterior: null, parcial: true } });
    expect(limpo(screen.getByRole("link", { name: /Medido de outubro/ }))).toBe("Medido de outubroR$ 0,00parcial · falta obra a medir");
  });

  it("Ações pendentes: as medições com a Lotufo, sem as não iniciadas e sem a da planilha; o ato leva ao passo", async () => {
    const { ir } = await abrir();
    const med = within(regiao(/^Medições/));
    const linhas = med.getAllByRole("row").slice(1).map(r => limpo(r.querySelector("th")));
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toContain("Corredor Iota");
    const ato = med.getByRole("link", { name: /Gerar espelho: 41ª medição de Corredor Iota/ });
    expect(ato.getAttribute("href")).toContain("/obras/41/medicoes/410");
    fireEvent.click(ato);
    expect(ir.mock.calls[0][0]).toEqual({ tela: "medicao", obra: 41, id: 410 });
  });

  it("planilha devolvida conta uma vez como pendente e mantém a ação no mês", async () => {
    const lista = structuredClone(LISTA);
    lista.grupos[0].linhas[1].acao = "corrigir_reenviar";
    await abrir(OPERA, {}, lista);
    const pl = regiao(/^Planilhas e cartas de novembro/);
    expect(limpo(pl)).toContain("2 de 5 obras enviaram");
    expect(within(pl).getByText("Não entregue")).toBeTruthy();
    expect(screen.getAllByText("Corrigir e reenviar")).toHaveLength(1);
  });

  it("Planilhas e cartas do mês em trabalho: a não iniciada e a da planilha, com quantas obras já enviaram", async () => {
    await abrir();
    const pl = regiao(/^Planilhas e cartas de novembro/);
    // o número é o do servidor (o mesmo do Mês), e não o total menos as linhas que faltam
    expect(limpo(pl)).toContain("2 de 5 obras enviaram");
    expect(within(pl).getByRole("progressbar", { name: "Planilhas enviadas" }).getAttribute("aria-valuemax")).toBe("5");
    const nomes = within(pl).getAllByRole("row").slice(1).map(r => limpo(r.querySelector("th")));
    expect(nomes[0]).toContain("Maternidade Beta");
    expect(nomes[1]).toContain("Sede Alfa");
    expect(within(pl).getByText("Não iniciada")).toBeTruthy();
    expect(within(pl).getByText("Registrada, não enviada")).toBeTruthy();
  });

  it("Planilhas e cartas: sem linha a enviar, a tela não diz que todas enviaram quando a conta diz outra coisa", async () => {
    const lista = structuredClone(LISTA);
    lista.grupos[0].linhas = lista.grupos[0].linhas.slice(0, 1);
    lista.planilhas = { obras: 5, obras_enviaram: 4, esperam: [{ passo: 2, obras: 1 }] };       // a quinta não tem o passo da planilha
    await abrir(OPERA, {}, lista);
    expect(limpo(regiao(/^Planilhas e cartas de novembro/)))
      .toBe("Planilhas e cartas de novembro4 de 5 obras enviaram · 1 espera o boletimNenhuma obra por enviar.");
    cleanup();
    // cada obra pelo passo da vez dela: só a que tem o passo do boletim espera o boletim
    lista.planilhas = { obras: 9, obras_enviaram: 1, esperam: [{ passo: 2, obras: 2 }, { passo: 3, obras: 3 }, { passo: 4, obras: 1 }, { passo: 5, obras: 1 }, { passo: 6, obras: 1 }] };
    await abrir(OPERA, {}, lista);
    expect(limpo(regiao(/^Planilhas e cartas de novembro/))).toContain(
      "1 de 9 obras enviaram · 2 esperam o boletim · 3 com espelho por gerar · 1 com nota por emitir · 1 com nota por enviar · 1 à espera do pagamentoNenhuma");
    cleanup();
    // os segundos do deploy: o servidor antigo ainda não manda a conta, e a tela a deixa fora em vez de inventar
    delete lista.planilhas;
    await abrir(OPERA, {}, lista);
    expect(limpo(regiao(/^Planilhas e cartas de novembro/))).toBe("Planilhas e cartas de novembroNenhuma obra por enviar.");
  });

  it("a revisão por enviar fica em Medições, e o cartão das planilhas não diz que não há planilha a enviar", async () => {
    const lista = structuredClone(LISTA);
    lista.grupos[0].linhas = [{ ...lista.grupos[0].linhas[0], competencia: lista.em_trabalho, com_quem: "lotufo", acao: "enviar_revisao" }];
    lista.planilhas = { obras: 5, obras_enviaram: 5, esperam: [] };
    await abrir(OPERA, {}, lista);
    expect(limpo(regiao(/^Medições/))).toContain("Enviar revisão");
    expect(limpo(regiao(/^Planilhas e cartas de novembro/))).toBe("Planilhas e cartas de novembro5 de 5 obras enviaramNenhuma obra por enviar.");
  });

  it("A conferir: o processo do SIGA sem medição e o aviso da Lotufo que não tem lugar na página", async () => {
    await abrir();
    const c = regiao(/^A conferir/);
    expect(limpo(c)).toContain("SIGA-2026/0123");
    expect(within(c).getByRole("link", { name: "Vincular à medição" })).toBeTruthy();
    expect(limpo(c)).toContain("Cadastro da obra incompleto");
    expect(limpo(c)).not.toContain("Planilha não enviada");
  });

  it("A conferir: o processo arquivado ou juntado no SIGA pede o protocolo novo, e o aviso leva à medição", async () => {
    await abrir(OPERA, {}, LISTA, [...AVISOS,
      aviso({ tipo: "siga_protocolo_novo", quem_age: "lotufo", contrato_id: 8, obra: "Ponte Delta", medicao_id: 82,
        mensagem: "2ª Medição: processo do SIGA arquivado, falta o protocolo novo", destino: { tela: "contrato", id: 8, aba: "medicao" } }),
      aviso({ tipo: "siga_sem_leitura", quem_age: "lotufo", contrato_id: null, obra: null, mensagem: "monitor do SIGA sem leitura" })]);
    const c = regiao(/^A conferir/);
    expect(within(c).getByRole("link", { name: "2ª Medição: processo do SIGA arquivado, falta o protocolo novo" }).getAttribute("href"))
      .toBe("/obras/8/medicoes/82");
    expect(limpo(c)).toContain("Ponte Delta");
    // o monitor parado continua fora da lista: não é pendência de uma obra
    expect(limpo(c)).not.toContain("monitor do SIGA");
    // conta uma vez, em Ações pendentes, e não na espera do órgão
    expect(limpo(screen.getByRole("heading", { level: 2, name: /^Ações pendentes/ }))).toBe("Ações pendentes 6");
    expect(limpo(regiao(/^Do órgão/))).not.toContain("protocolo novo");
  });

  it("Aguardando terceiros: o órgão (em análise e pedidos) e o faturamento só com o espelho que espera a nota", async () => {
    await abrir();
    const org = regiao(/^Do órgão/);
    expect(limpo(org)).toContain("12ª medição · Rodovia Gama");
    expect(limpo(org)).toContain("enviada há 48 dias úteis");
    expect(within(org).getByRole("link", { name: "Registrar boletim" })).toBeTruthy();
    expect(limpo(org)).toContain("Pedido de prorrogação sem resposta há 30 dias");
    const fat = regiao(/^Do faturamento/);
    expect(limpo(fat)).toContain("Estações Épsilon");
    expect(limpo(fat)).not.toContain("Ponte Mu");
  });

  it("Outros processos: o processo parado de uma medição fica quando outra medição da mesma obra está em análise", async () => {
    const parado = (medicao_id: number, contrato_id: number, processo: number) => aviso({ tipo: "siga_parado", contrato_id, medicao_id,
      obra: "Rodovia Gama", mensagem: `processo ${processo} sem movimentação há 36 dias úteis`, destino: { tela: "siga", processo } });
    // a obra 12 tem a medição 120 em análise no órgão (a linha de cima já mostra o processo dela) e a 118 esperando pagamento
    await abrir(OPERA, {}, LISTA, [parado(120, 12, 501), parado(118, 12, 502), parado(90, 9, 503)]);
    const org = regiao(/^Do órgão/);
    expect(limpo(org)).toContain("Outros processos sem movimentação 2");
    expect(within(org).getByRole("link", { name: /^processo 502 / }).getAttribute("href")).toBe("/siga/processos/502");
    expect(within(org).getByRole("link", { name: /^processo 503 / })).toBeTruthy();
    expect(limpo(org)).not.toContain("processo 501");
  });

  it("o mesmo processo aparece uma vez: a medição e o reajuste do mesmo protocolo não viram duas linhas", async () => {
    const parado = (medicao_id: number, processo: number) => aviso({ tipo: "siga_parado", contrato_id: 12, medicao_id, obra: "Rodovia Gama",
      mensagem: `processo ${processo} sem movimentação há 29 dias úteis`, destino: { tela: "siga", processo } });
    const novo = (medicao_id: number, medicao: string, processos: number[]) => aviso({ tipo: "siga_protocolo_novo", quem_age: "lotufo",
      contrato_id: 8, obra: "Ponte Delta", medicao_id, medicao, processos, destino: { tela: "contrato", id: 8, aba: "medicao" },
      mensagem: `${medicao}: processo do SIGA juntado a outro processo, falta o protocolo novo` } as Partial<Aviso>);
    const lista = structuredClone(LISTA);
    lista.grupos[2].linhas[0].siga = { sem_processo: false, processo_id: 501, setor: "SEC/FISC", link: null, dias_sem_movimentacao: 13,
      sobrestado: false, lido_em: "2026-11-30T12:00:00Z", situacao_tempo: "critico" } as unknown as LinhaDaLista["siga"];
    await abrir(OPERA, {}, lista, [parado(118, 502), parado(119, 502), parado(117, 501),
      novo(82, "7ª Medição", [700]), novo(83, "Reajuste da 7ª Medição", [700]), novo(84, "6ª Medição", [701])]);
    const org = regiao(/^Do órgão/);
    // 502 uma vez; 501 já está na linha da medição em análise
    expect(limpo(org)).toContain("Outros processos sem movimentação 1");
    expect(within(org).getAllByRole("link", { name: /^processo / })).toHaveLength(1);
    // o da análise, o processo parado e o espelho sem nota
    expect(limpo(screen.getByRole("heading", { level: 2, name: /^Aguardando terceiros/ }))).toBe("Aguardando terceiros 3");
    const c = regiao(/^A conferir/);
    expect(within(c).getByRole("link", { name: "7ª Medição e Reajuste da 7ª Medição: processo do SIGA juntado a outro processo, falta o protocolo novo" })
      .getAttribute("href")).toBe("/obras/8/medicoes/82");
    expect(within(c).getAllByRole("link", { name: /falta o protocolo novo$/ })).toHaveLength(2);
    // uma medição com a Lotufo, duas planilhas, o processo sem medição e as duas linhas do protocolo novo
    expect(limpo(screen.getByRole("heading", { level: 2, name: /^Ações pendentes/ }))).toBe("Ações pendentes 6");
  });

  it("a leitura do SIGA que falha diz que falhou, e Tentar novamente traz os processos de volta a A conferir", async () => {
    const falha: Record<string, Error> = { "/api/siga/a-conferir": new Error("Falha de conexão.") };
    const { pedidos } = await abrir(OPERA, falha);
    const aviso = (await screen.findByText("Não foi possível ler os processos do SIGA.")).closest<HTMLElement>(".k-falha")!;
    expect(screen.queryByText(/SIGA-2026\/0123/)).toBeNull();
    delete falha["/api/siga/a-conferir"];
    await act(async () => { fireEvent.click(within(aviso).getByRole("button", { name: "Tentar novamente" })); });
    expect(await screen.findByText(/SIGA-2026\/0123/)).toBeTruthy();
    expect(screen.queryByText("Não foi possível ler os processos do SIGA.")).toBeNull();
    expect(pedidos.filter(p => p === "/api/siga/a-conferir")).toHaveLength(2);
  });

  it("a diretoria lê o próximo ato em vez do botão e não pede os processos do SIGA", async () => {
    const { pedidos } = await abrir(DIRETORIA);
    expect(within(regiao(/^Medições/)).queryByRole("link", { name: /Gerar espelho/ })).toBeNull();
    expect(limpo(regiao(/^Medições/))).toContain("Próximo: Gerar espelho");
    expect(pedidos).not.toContain("/api/siga/a-conferir");
    expect(within(regiao(/^Vencimentos/)).getAllByRole("link", { name: "Abrir" }).length).toBeGreaterThan(0);
  });

  it("Vencimentos: três abas com a contagem, a aba no endereço e o ato do grupo leva à página de destino", async () => {
    await abrir();
    const v = regiao(/^Vencimentos/);
    const abas = within(within(v).getByRole("group", { name: "Vencimentos" })).getAllByRole("button");
    expect(abas.map(limpo)).toEqual(["Próximos 30 dias2", "Vencidos1", "31 a 90 dias1"]);
    expect(within(v).getAllByRole("row")).toHaveLength(3);
    expect(within(v).getByRole("link", { name: /Enviar pleito: Data-base 12\/2025/ }).getAttribute("href")).toBe("/obras/3/reajuste#db-2025-12");
    await act(async () => { fireEvent.click(abas[1]); });
    expect(new URLSearchParams(window.location.search).get("aba")).toBe("vencidos");
    const vencidos = within(regiao(/^Vencimentos/));
    expect(limpo(vencidos.getAllByRole("row")[1])).toContain("Construtora Alfa Ltda");
    expect(limpo(vencidos.getAllByRole("row")[1])).toContain("há 2 dias");
  });

  it("Vencimentos: o prazo com a prorrogação pedida diz em que pé está e não oferece solicitar outra", async () => {
    const pedido = venc({ data: "2026-12-04", dias: 4, situacao: "critico", providencia: "Prorrogação pedida em 19/10/2026, sem resposta", pedido_em_curso: true });
    await abrir(OPERA, {}, LISTA, AVISOS, painel(), { ...VENCIMENTOS, itens: [pedido, ...ITENS] });
    const [, com, sem] = within(regiao(/^Vencimentos/)).getAllByRole("row");
    expect(limpo(com)).toContain("Prorrogação pedida em 19/10/2026, sem resposta");
    expect(within(com).getAllByRole("link").map(l => [limpo(l), l.getAttribute("href")])).toEqual([["Abrir", "/obras/5/prazos"]]);
    expect(within(com).queryByText("Solicitar prorrogação")).toBeNull();
    expect(limpo(sem)).toContain("Data-base 12/2025");
  });

  it("Vencimentos: o corte das linhas nunca esconde o prazo da obra, e Ver todas só aparece se sobra linha escondida", async () => {
    const certidoes = (quantas: number, dias: number) => Array.from({ length: quantas }, (_, n) => venc({ tipo: "documentos_empresa", grupo: "certidao",
      providencia: "Renovar certidão", detalhe: `Certidão ${n + 1}`, contrato_id: null, obra: null, contratante: null, entidade_id: 1,
      empresa: "Construtora Alfa Ltda", dias, destino: { tela: "documentos" } }));
    const com = (itens: VencimentoDoPainel[]) => abrir(DIRETORIA, {}, LISTA, AVISOS, painel(), { ...VENCIMENTOS, itens });
    const titulos = () => within(regiao(/^Vencimentos/)).getAllByRole("rowheader").map(limpo);
    // quatorze linhas para doze lugares: a obra e' a ultima pela data
    await com([...certidoes(13, 10), venc({ dias: 30 })]);
    expect(titulos()).toHaveLength(13);
    expect(titulos().at(-1)).toContain("Fim da execução");
    await act(async () => { fireEvent.click(within(regiao(/^Vencimentos/)).getByRole("button", { name: "Ver todas (14)" })); });
    expect(titulos()).toHaveLength(14);
    expect(within(regiao(/^Vencimentos/)).getByRole("button", { name: "Ver menos" })).toBeTruthy();
    cleanup();
    // o que passa do corte e' so' prazo de obra: ja' esta' tudo a' vista, e nao ha' o que abrir
    await com([...certidoes(12, 10), venc({ dias: 29 }), venc({ dias: 30, detalhe: "Fim da vigência" })]);
    expect(titulos()).toHaveLength(14);
    expect(within(regiao(/^Vencimentos/)).queryByRole("button", { name: /^Ver/ })).toBeNull();
    cleanup();
    // a mesma regra na aba Vencidos
    window.history.replaceState(null, "", "/inicio?aba=vencidos");
    await com([...certidoes(13, -10), venc({ dias: -3 })]);
    expect(titulos()).toHaveLength(13);
    expect(titulos().at(-1)).toContain("Fim da execução");
  });

  it("Vencimentos: o assunto vindo no endereço filtra as linhas e as contagens das abas", async () => {
    window.history.replaceState(null, "", "/inicio?assunto=reajuste");
    await abrir();
    const v = regiao(/^Vencimentos/);
    const abas = within(within(v).getByRole("group", { name: "Vencimentos" })).getAllByRole("button");
    expect(abas.map(limpo)).toEqual(["Próximos 30 dias1", "Vencidos0", "31 a 90 dias0"]);
    expect(within(v).getAllByRole("row")).toHaveLength(2);
  });
});

describe("Início com a resposta de antes (memoria.ts)", () => {
  afterEach(() => esquecer());

  it("volta com os quatro blocos na tela antes de o servidor responder, e faz as mesmas perguntas", async () => {
    const { pedidos } = await abrir();
    cleanup();
    await jaLidas({ "/api/inicio/painel": painel(), "/api/medicoes/lista": LISTA, "/api/siga/a-conferir": PROCESSOS,
      [AVISOS_DA_INICIO]: { avisos: AVISOS, vencimentos: VENCIMENTOS } });
    api.mockClear();
    api.mockImplementation(calado);
    expect(piscouEsqueleto(() => render(<Inicio ir={vi.fn()} usuario={OPERA} />))).toBe(false);
    expect(screen.getByRole("link", { name: /Medido de outubro/ })).toBeTruthy();
    expect(regiao(/^Medições/)).toBeTruthy();
    expect(regiao(/^Vencimentos/)).toBeTruthy();
    expect(screen.getByText("SIGA-2026/0123")).toBeTruthy();
    expect(api.mock.calls.map(c => c[0])).toEqual(pedidos);
  });

  it("a conferência de um bloco que falha aparece no bloco, no lugar do que ele mostrava", async () => {
    await jaLidas({ "/api/inicio/painel": painel(), "/api/medicoes/lista": LISTA });
    api.mockImplementation((c: string) => (c === "/api/medicoes/lista" ? Promise.reject(new Error("falhou")) : calado()));
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(await screen.findByText("Não foi possível ler as medições.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Medições/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Medido de outubro/ })).toBeTruthy();
  });

  it.each([
    ["/api/inicio/painel", "Não foi possível ler os números."],
    [AVISOS_DA_INICIO, "Não foi possível ler os vencimentos."],
  ])("a conferência de %s que falha aparece", async (caminho, frase) => {
    await jaLidas({ "/api/inicio/painel": painel(), "/api/medicoes/lista": LISTA, "/api/siga/a-conferir": PROCESSOS,
      [AVISOS_DA_INICIO]: { avisos: AVISOS, vencimentos: VENCIMENTOS } });
    api.mockImplementation((c: string) => (c === caminho ? Promise.reject(new Error("falhou")) : calado()));
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(await screen.findByText(frase)).toBeTruthy();
  });

  it("a conferência do SIGA que falha aparece, no lugar dos processos de antes, e tentar de novo os traz", async () => {
    await jaLidas({ "/api/inicio/painel": painel(), "/api/medicoes/lista": LISTA, "/api/siga/a-conferir": PROCESSOS });
    let cair: (e: Error) => void = () => {};
    api.mockImplementation((c: string) => (c === "/api/siga/a-conferir" ? new Promise((_ok, falha) => { cair = falha; }) : calado()));
    render(<Inicio ir={vi.fn()} usuario={OPERA} />);
    expect(screen.getByText("SIGA-2026/0123")).toBeTruthy();
    await act(async () => { cair(new Error("falhou")); });
    expect(screen.queryByText("SIGA-2026/0123")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível ler os processos do SIGA.");
    api.mockImplementation(async () => PROCESSOS);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
    expect(screen.getByText("SIGA-2026/0123")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Busca from "./Busca";
import { ESPERA_MS, type RespostaBusca } from "./buscaDados";
import { ApiErro } from "./api";

// Busca unica do topo (#819; moldura do kit, 03/12/2026). Obras, orgaos, notas e entidades ficticios ou publicos; o
// servidor aplica o recorte do perfil, a peca desenha o que vier.
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

const CHEIA: RespostaBusca = {
  obras: { itens: [{ id: 7, nome: "Obra Exemplo", contratante: "SINFRA", orgao_sub: "SUEF II" }], total: 1 },
  medicoes: { itens: [
    { id: 70, contrato_id: 7, titulo: "15ª Medição", competencia: "2026-10", obra: "Obra Exemplo", contratante: "SINFRA" },
    { id: 71, contrato_id: 8, titulo: "15ª Medição", competencia: "2026-09", obra: "Obra Beta", contratante: "MTPAR", estado: "cancelada" },
  ], total: 12 },
  processos: { itens: [{ id: 3, numero: "ORGAO-PRO-2026/00001", assunto: "Obra Exemplo · 15ª Medição" }], total: 1 },
  notas: { itens: [{ id: 5, numero: "15", medicao_id: 70, contrato_id: 7, medicao: "15ª Medição", obra: "Obra Exemplo", emissao: "2026-11-18" }], total: 1 },
  entidades: { itens: [{ id: 2, nome: "Consórcio Exemplo 15", cnpj: "00.000.000/0001-00", papel: "consorcio" }], total: 1 },
};
const VAZIA: RespostaBusca = { obras: { itens: [], total: 0 }, medicoes: { itens: [], total: 0 }, processos: { itens: [], total: 0 },
  notas: { itens: [], total: 0 }, entidades: { itens: [], total: 0 } };

const ROTULO = "Buscar obra, medição, processo, nota ou entidade";
const campo = () => screen.getByRole("combobox", { name: ROTULO });
const lista = () => screen.getByRole("listbox", { name: "Resultados da busca", hidden: true });

function montar(extra: { aoEsc?: () => void; permitida?: (r: import("./rota").Rota) => boolean } = {}) {
  const ir = vi.fn();
  render(<><button>antes</button><Busca variante="topo" ir={ir} {...extra} /></>);
  return ir;
}

async function digitar(texto: string) {
  fireEvent.focus(campo());
  fireEvent.change(campo(), { target: { value: texto } });
  await waitFor(() => expect(api).toHaveBeenCalled());
}

describe("Busca", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("pergunta ao servidor depois de a pessoa parar de digitar, uma vez so'", async () => {
    api.mockResolvedValue(CHEIA);
    montar();
    fireEvent.focus(campo());
    fireEvent.change(campo(), { target: { value: "1" } });
    fireEvent.change(campo(), { target: { value: "15" } });
    fireEvent.change(campo(), { target: { value: "15ª" } });
    expect(api).not.toHaveBeenCalled();
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1), { timeout: ESPERA_MS * 4 });
    expect(api.mock.calls[0][0]).toBe(`/api/busca?q=${encodeURIComponent("15ª")}`);
    expect(api.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("cancela a pergunta anterior quando o texto muda; enquanto le, o girador toma o lugar do atalho", async () => {
    let primeiro: AbortSignal | undefined;
    api.mockImplementation((_u: string, o: { signal: AbortSignal }) => { primeiro ??= o.signal; return new Promise(() => {}); });
    montar();
    await digitar("obra");
    expect(screen.getByRole("search").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector(".k-girador")).not.toBeNull();
    expect(document.querySelector(".k-busca__atalho")).toBeNull();
    fireEvent.change(campo(), { target: { value: "obra e" } });
    expect(primeiro?.aborted).toBe(true);
  });

  it("agrupa em Obras, Medições, Processos, Notas e Entidades, cada item com o endereço dele", async () => {
    api.mockResolvedValue(CHEIA);
    montar();
    await digitar("15");
    const grupos = await within(lista()).findAllByRole("group");
    expect(grupos.map(g => g.getAttribute("aria-label"))).toEqual(["Obras", "Medições", "Processos", "Notas", "Entidades"]);
    const opcoes = within(lista()).getAllByRole("option");
    expect(opcoes.map(o => o.textContent!.replace("Enter ↵", ""))).toEqual([
      "Obra ExemploSINFRA · SUEF II",
      "15ª Medição · Obra Exemplocompetência out/2026 · SINFRA",
      "15ª Medição · Obra Betacompetência set/2026 · MTPAR · cancelada",   // a medição que não anda diz o estado na linha
      "Obra Exemplo · 15ª MediçãoORGAO-PRO-2026/00001",
      "Nota 15 · 15ª MediçãoObra Exemplo · emitida em 18/11/2026",
      "Consórcio Exemplo 1500.000.000/0001-00 · consórcio",
    ]);
    expect(opcoes.map(o => o.getAttribute("href"))).toEqual(
      ["/obras/7", "/obras/7/medicoes/70", "/obras/8/medicoes/71", "/siga/processos/3", "/obras/7/medicoes/70#notas", "/documentos?empresa=2"]);
    // a contagem do grupo cortado diz quantos ha' ao todo; o realce marca a palavra achada
    expect(within(grupos[1]).getByText("2 de 12")).toBeTruthy();
    expect([...opcoes[1].querySelectorAll("mark")].map(m => m.textContent)).toEqual(["15"]);
    expect(screen.getByText("6 resultados.")).toBeTruthy();
  });

  it("grupo que o servidor nao manda (perfil sem SIGA) nao aparece", async () => {
    const { processos: _p, ...semSiga } = CHEIA;
    api.mockResolvedValue(semSiga);
    montar();
    await digitar("15");
    await within(lista()).findAllByRole("option");
    expect(within(lista()).getAllByRole("group").map(g => g.getAttribute("aria-label"))).toEqual(["Obras", "Medições", "Notas", "Entidades"]);
  });

  it("grupo com mais de 8 diz que ha' mais e pede para estreitar", async () => {
    const itens = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, nome: `Obra ${i + 1}`, contratante: "SINFRA", orgao_sub: null }));
    api.mockResolvedValue({ ...VAZIA, obras: { itens, total: 20 } });
    montar();
    await digitar("obra");
    expect(await screen.findByText("Mostrando 8 de 20. Escreva mais para estreitar.")).toBeTruthy();
  });

  it("#1023: acha a ferramenta Âncoras DocuSign por \"âncoras\", \"DocuSign\" e \"assinatura\", no grupo Ferramentas", async () => {
    api.mockResolvedValue(VAZIA);
    const ir = montar({ permitida: () => true });
    for (const q of ["âncoras", "docusign", "pdf para assinatura"]) {
      api.mockClear();
      await digitar(q);
      const grupo = await within(lista()).findByRole("group", { name: "Ferramentas" });
      const [opcao] = within(grupo).getAllByRole("option");
      expect(opcao.textContent!.replace("Enter ↵", "")).toBe("Âncoras DocuSignPreparar PDF para assinatura");
      expect(opcao.getAttribute("href")).toBe("/ancoras-docusign");
    }
    fireEvent.keyDown(campo(), { key: "Enter" });
    expect(ir).toHaveBeenCalledWith({ tela: "ancoras-docusign" }, undefined);
  });

  it("#1023: a ferramenta nao aparece para quem nao abre a pagina, nem para pergunta que nao casa", async () => {
    api.mockResolvedValue(VAZIA);
    montar({ permitida: r => r.tela !== "ancoras-docusign" });
    await digitar("docusign");
    await within(lista()).findByText(/Nenhuma obra/);
    expect(within(lista()).queryByRole("group", { name: "Ferramentas" })).toBeNull();
    cleanup();
    api.mockClear();
    montar({ permitida: () => true });
    await digitar("obra");
    await within(lista()).findByText(/Nenhuma obra/);
    expect(within(lista()).queryByRole("group", { name: "Ferramentas" })).toBeNull();
  });

  it("sem resultado, a frase diz o que foi buscado e por onde buscar", async () => {
    api.mockResolvedValue(VAZIA);
    montar();
    await digitar("xyzw");
    const vazio = await within(lista()).findByText(/Nenhuma obra, medição, processo, nota ou entidade com/);
    expect(vazio.textContent).toBe("Nenhuma obra, medição, processo, nota ou entidade com “xyzw”. Busque pelo nome da obra, pelo nº da "
      + "medição, do processo ou da nota, ou pelo nome ou CNPJ da entidade.");
    expect(within(lista()).queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Nada encontrado.")).toBeTruthy();       // o aviso do leitor de tela
  });

  it("falha do servidor vira a frase em portugues, com Tentar novamente que pergunta de novo", async () => {
    api.mockRejectedValueOnce(new ApiErro(0, "Sem conexão com o servidor.")).mockResolvedValue(CHEIA);
    montar();
    await digitar("obra");
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível buscar agora.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2), { timeout: ESPERA_MS * 4 });
    expect(await within(lista()).findAllByRole("option")).toHaveLength(6);
  });

  it("a primeira linha ja' vem pronta para o Enter; setas andam e Enter abre a escolhida", async () => {
    api.mockResolvedValue(CHEIA);
    const ir = montar();
    await digitar("15");
    const opcoes = await within(lista()).findAllByRole("option");
    expect(opcoes[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(campo(), { key: "ArrowDown" });
    expect(opcoes[1].getAttribute("aria-selected")).toBe("true");
    expect(campo().getAttribute("aria-activedescendant")).toBe(opcoes[1].id);
    fireEvent.keyDown(campo(), { key: "ArrowUp" });
    fireEvent.keyDown(campo(), { key: "ArrowUp" });          // do primeiro volta ao ultimo
    expect(opcoes[5].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(campo(), { key: "ArrowUp" });
    fireEvent.keyDown(campo(), { key: "Enter" });
    expect(ir).toHaveBeenCalledWith({ tela: "medicao", obra: 7, id: 70 }, { busca: undefined, secao: "notas" });
    expect((campo() as HTMLInputElement).value).toBe("");
    expect(campo().getAttribute("aria-expanded")).toBe("false");
  });

  it("Enter nao abre a lista da pergunta anterior: so' a resposta da pergunta que esta' no campo", async () => {
    api.mockResolvedValue(CHEIA);
    const ir = montar();
    await digitar("15");
    await within(lista()).findAllByRole("option");
    // a pessoa completa a pergunta e aperta Enter antes de a resposta nova chegar: a lista antiga segue na tela
    api.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(campo(), { target: { value: "158" } });
    expect(within(lista()).getAllByRole("option")).toHaveLength(6);
    fireEvent.keyDown(campo(), { key: "Enter" });
    expect(ir).not.toHaveBeenCalled();
    expect((campo() as HTMLInputElement).value).toBe("158");
  });

  it("clique no item abre a pagina dele", async () => {
    api.mockResolvedValue(CHEIA);
    const ir = montar();
    await digitar("15");
    fireEvent.click((await within(lista()).findAllByRole("option"))[3], { button: 0 });
    expect(ir).toHaveBeenCalledWith({ tela: "siga-processo", id: 3 }, undefined);
  });

  it("Esc fecha a lista; com a lista fechada, o Esc vai para a moldura", async () => {
    api.mockResolvedValue(CHEIA);
    const aoEsc = vi.fn();
    montar({ aoEsc });
    await digitar("15");
    await within(lista()).findAllByRole("option");
    fireEvent.keyDown(campo(), { key: "Escape" });
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    expect(aoEsc).not.toHaveBeenCalled();
    fireEvent.keyDown(campo(), { key: "Escape" });
    expect(aoEsc).toHaveBeenCalledTimes(1);
  });

  it("sair do campo com Tab fecha a lista; o clique num item nao tira o foco do campo", async () => {
    api.mockResolvedValue(CHEIA);
    montar();
    await digitar("15");
    const opcoes = await within(lista()).findAllByRole("option");
    // o clique comeca com mousedown: o painel o segura para o campo nao perder o foco
    expect(fireEvent.mouseDown(opcoes[0])).toBe(false);
    expect(campo().getAttribute("aria-expanded")).toBe("true");
    fireEvent.blur(campo(), { relatedTarget: screen.getByRole("button", { name: "antes" }) });
    expect(campo().getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".k-busca__painel")!.hasAttribute("hidden")).toBe(true);
  });

  it("no Mac o atalho mostrado e' Cmd K; nos outros, Ctrl K", () => {
    const plataforma = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    try {
      montar();
      expect(document.querySelector(".k-busca__atalho")!.textContent).toBe("⌘ K");
      expect(campo().getAttribute("aria-keyshortcuts")).toBe("/ Meta+K");
    } finally {
      plataforma.mockRestore();
    }
    cleanup();
    montar();
    expect(document.querySelector(".k-busca__atalho")!.textContent).toBe("Ctrl K");
  });
});

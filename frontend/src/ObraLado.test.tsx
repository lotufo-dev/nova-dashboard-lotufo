import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Cabecalho } from "./obraDados";
import ObraLado from "./ObraLado";

// O cartao "Documentos para protocolar" da pagina da obra: a janela Anexar atravessa a releitura da pagina, a fila que
// ficou por salvar tem por onde voltar, e a lista de empresas que nao carregou diz isso. O dado e' inventado.

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const EMPRESAS = [{ entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "31200101000130" }];
const ITENS = ["fgts", "trabalhista"].map((chave, i) => ({ chave, tipo: chave.toUpperCase(), tipo_id: i, entidade_id: 1, entidade: "Construtora Alfa Ltda",
  situacao: "pendente", nunca_cadastrada: true, dias: null }));
const LIDA = { tipo: "fgts", tipo_nome: "FGTS", natureza: "negativa", entidade_id: 1, entidade: "Construtora Alfa Ltda",
  emissao: "2026-12-01", validade: "2026-12-30", numero: "1", validade_calculada: false };
const pdf = (nome: string) => new File(["%PDF-1.4"], nome, { type: "application/pdf" });

function Lado({ verSiga = false }: { verSiga?: boolean }) {
  const [versao, setVersao] = useState(0);
  return <ObraLado c={{ status: "encerrado" } as Cabecalho} contratoId={7} podeEditar verSiga={verSiga} ficha={null} medicoes={[]} andamento={[]} versao={versao}
    tentarAndamento={{ emCurso: false, agora: () => {} }} aoMudar={() => setVersao(v => v + 1)} hoje="2026-12-26" ir={() => {}} />;
}
let empresas: () => Promise<unknown>;
beforeEach(() => {
  empresas = async () => ({ empresas: EMPRESAS });
  api.mockImplementation(async (c: string) => {
    if (c.startsWith("/api/contratos/7/checklist-protocolo")) return { itens: ITENS, pronto: false };
    if (c === "/api/documentos") return empresas();
    return { avisos: [] };
  });
});
afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); vi.restoreAllMocks(); });

const cartao = () => screen.getByRole("region", { name: "Documentos para protocolar" });
const janela = () => screen.getByRole("dialog", { name: "Anexar PDF" });
const ficha = (nome: string) => within(janela()).getByRole("article", { name: nome });
async function anexar(...arquivos: File[]) {
  await waitFor(() => expect((within(cartao()).getByRole("button", { name: /^Anexar FGTS/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("Escolher PDFs para anexar"), { target: { files: arquivos } });
}

it("salvar a primeira certidão mantém a janela aberta com as outras da fila, mesmo se a releitura falha", async () => {
  apiForm.mockImplementation(async (rota: string) => rota.endsWith("/ler") ? { ok: true, leitura: LIDA }
    : { id: 9, leitura: "automatica", entidade_id: 1, entidade: LIDA.entidade, tipo: "fgts", validade: LIDA.validade, documento: "certidao" });
  render(<Lado />);
  await anexar(pdf("a.pdf"), pdf("b.pdf"));
  await within(ficha("b.pdf")).findByText("Confira");
  const lidas = api.mock.calls.filter(c => c[0] === "/api/documentos").length;
  empresas = async () => { throw new Error("fora"); };
  fireEvent.click(within(ficha("a.pdf")).getByRole("button", { name: "Salvar" }));
  await within(ficha("a.pdf")).findByText(/^Salva:/);
  await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/documentos").length).toBe(lidas + 1));
  await new Promise(r => setTimeout(r, 20));
  within(ficha("b.pdf")).getByText("Confira");
});

it("fechar com arquivo por salvar mostra Reabrir a fila, que volta com ela; tudo salvo, o aviso some", async () => {
  apiForm.mockImplementation(async (rota: string) => rota.endsWith("/ler") ? { ok: true, leitura: LIDA }
    : { id: 9, leitura: "automatica", entidade_id: 1, entidade: LIDA.entidade, tipo: "fgts", validade: LIDA.validade, documento: "certidao" });
  render(<Lado />);
  await anexar(pdf("a.pdf"));
  await within(ficha("a.pdf")).findByText("Confira");
  expect(screen.queryByRole("button", { name: "Reabrir a fila" })).toBeNull();
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  const aviso = within(cartao()).getByText("Ficou 1 arquivo não salvo.").closest(".k-aviso")!;
  expect(aviso.className).toContain("k-aviso--alerta");
  expect(within(cartao()).queryByText(/Anexar PDF/)).toBeNull();
  fireEvent.click(within(cartao()).getByRole("button", { name: "Reabrir a fila" }));
  fireEvent.click(within(ficha("a.pdf")).getByRole("button", { name: "Salvar" }));
  await within(ficha("a.pdf")).findByText(/^Salva:/);
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  expect(within(cartao()).queryByText(/não salvo/)).toBeNull();
});

it.each([
  ["a leitura recusa", "Recusado", async () => ({ ok: false, digitavel: false, motivo: "cnpj", mensagem: "CNPJ fora do cadastro." }), "CNPJ fora do cadastro."],
  ["o servidor falha", "Recusado", async () => { throw new ApiErro(500, "O servidor não respondeu."); }, "O servidor não respondeu."],
])("fechada durante a leitura: %s, e o aviso continua até a pessoa ver o motivo na ficha", async (_caso, selo, fim, motivo) => {
  let terminar!: () => void;
  apiForm.mockImplementation(() => new Promise((ok, falha) => { terminar = () => void fim().then(ok, falha); }));
  render(<Lado />);
  await anexar(pdf("a.pdf"));
  await within(ficha("a.pdf")).findAllByText("Lendo…");
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  within(cartao()).getByText("Ficou 1 arquivo não salvo.");
  await act(async () => { terminar(); });
  within(cartao()).getByText("Ficou 1 arquivo não salvo.");
  fireEvent.click(within(cartao()).getByRole("button", { name: "Reabrir a fila" }));
  within(ficha("a.pdf")).getByText(selo);
  within(ficha("a.pdf")).getByText(motivo);
  expect(!!within(ficha("a.pdf")).queryByRole("button", { name: "Tentar novamente" })).toBe(motivo.startsWith("O servidor"));
  // visto o motivo, fechar tira a ficha recusada da fila, como antes
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  expect(within(cartao()).queryByText(/não salvo/)).toBeNull();
});

it("fechada durante a gravação e recusada como já cadastrada: o aviso continua, e a ficha volta também com outro PDF", async () => {
  let recusar!: () => void;
  apiForm.mockImplementation((rota: string) => rota.endsWith("/ler") ? Promise.resolve({ ok: true, leitura: LIDA })
    : new Promise((_, falha) => { recusar = () => falha(new ApiErro(409, "Esta certidão já está cadastrada (válida até 30/12/2026)")); }));
  render(<Lado />);
  await anexar(pdf("a.pdf"));
  await within(ficha("a.pdf")).findByText("Confira");
  fireEvent.click(within(ficha("a.pdf")).getByRole("button", { name: "Salvar" }));
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  await act(async () => { recusar(); });
  within(cartao()).getByText("Ficou 1 arquivo não salvo.");
  await anexar(pdf("b.pdf"));
  within(ficha("a.pdf")).getByText("Já cadastrada · válida até 30/12/2026");
  await within(ficha("b.pdf")).findByText("Confira");
});

it("a lista de empresas que não carregou diz isso, e o Tentar novamente devolve os botões Anexar", async () => {
  empresas = async () => { throw new Error("fora"); };
  render(<Lado />);
  await within(cartao()).findByText("Não foi possível preparar o Anexar.");
  expect((within(cartao()).getByRole("button", { name: /^Anexar FGTS/ }) as HTMLButtonElement).disabled).toBe(true);
  empresas = async () => ({ empresas: EMPRESAS });
  fireEvent.click(within(cartao()).getByRole("button", { name: "Tentar novamente" }));
  await waitFor(() => expect((within(cartao()).getByRole("button", { name: /^Anexar FGTS/ }) as HTMLButtonElement).disabled).toBe(false));
  expect(within(cartao()).queryByText(/Não foi possível preparar o Anexar/)).toBeNull();
});

it("uma leitura só que falha se diz: a dos documentos da medição e a dos processos do SIGA, cada uma com Tentar novamente", async () => {
  let caido = true;
  api.mockImplementation(async (c: string) => {
    if (caido && (c === "/api/contratos/7/checklist-protocolo" || c === "/api/siga?obra=7")) throw new ApiErro(500, "erro");
    if (c.startsWith("/api/contratos/7/checklist-protocolo")) return { itens: ITENS, pronto: false };
    if (c === "/api/siga?obra=7") return { processos: [{ id: 3, contrato_id: 7, encerrado: false, o_que_e: "10ª medição", setor: "COFIN", movimentacoes: [] }] };
    return c === "/api/documentos" ? empresas() : { avisos: [] };
  });
  render(<Lado verSiga />);
  const medicao = async () => within((await within(cartao()).findByText("Medição")).closest("div")!);
  expect((await medicao()).getByText("Não foi possível ler.")).toBeTruthy();
  expect((await medicao()).queryByText("—")).toBeNull();
  const siga = within(screen.getByRole("region", { name: "Processos no SIGA" }));
  expect(siga.getByText("Não foi possível ler os processos do SIGA.")).toBeTruthy();
  caido = false;
  fireEvent.click(siga.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("10ª medição")).toBeTruthy();
  fireEvent.click((await medicao()).getByRole("button", { name: "Tentar novamente" }));
  await waitFor(async () => expect((await medicao()).getByText(/falta documento/)).toBeTruthy());
});

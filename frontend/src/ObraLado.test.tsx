import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

function Lado() {
  const [versao, setVersao] = useState(0);
  return <ObraLado c={{ status: "encerrado" } as Cabecalho} contratoId={7} podeEditar verSiga={false} ficha={null} medicoes={[]} andamento={[]} versao={versao}
    aoMudar={() => setVersao(v => v + 1)} hoje="2026-12-26" ir={() => {}} />;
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

it("a lista de empresas que não carregou diz isso, e o Tentar novamente devolve os botões Anexar", async () => {
  empresas = async () => { throw new Error("fora"); };
  render(<Lado />);
  await within(cartao()).findByText("Não foi possível ler as empresas, e sem elas não dá para anexar aqui.");
  expect((within(cartao()).getByRole("button", { name: /^Anexar FGTS/ }) as HTMLButtonElement).disabled).toBe(true);
  empresas = async () => ({ empresas: EMPRESAS });
  fireEvent.click(within(cartao()).getByRole("button", { name: "Tentar novamente" }));
  await waitFor(() => expect((within(cartao()).getByRole("button", { name: /^Anexar FGTS/ }) as HTMLButtonElement).disabled).toBe(false));
  expect(within(cartao()).queryByText(/Não foi possível ler as empresas/)).toBeNull();
});

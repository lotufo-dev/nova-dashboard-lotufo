import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiErro, apiForm } from "./api";
import JanelaAnexo, { type AnexarRef } from "./JanelaAnexo";
import type { EmpresaDoc } from "./matriz";

vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), apiForm: vi.fn() }));

afterEach(() => { cleanup(); vi.mocked(apiForm).mockReset(); });

const EMPRESAS = [
  { entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "31200101000130" },
  { entidade_id: 2, entidade: "Construtora Beta Ltda", cnpj: "31200202000100" },
] as EmpresaDoc[];

const LIDA = { tipo: "trabalhista", tipo_nome: "Trabalhista", natureza: "negativa", entidade_id: 1, entidade: "Construtora Alfa Ltda",
  emissao: "2026-06-24", validade: "2026-12-21", numero: "123/2026", validade_calculada: false };

const pdf = (nome: string) => new File(["%PDF-1.4 exemplo"], nome, { type: "application/pdf" });

function Teste({ aoGravar = vi.fn(), anunciar = vi.fn(), ...resto }: { aoGravar?: () => void; anunciar?: (t: string) => void; empresaPadrao?: EmpresaDoc; tipoPedido?: string }) {
  const ref = useRef<AnexarRef>(null);
  return (
    <>
      <button type="button" onClick={() => ref.current?.escolher()}>Anexar PDF</button>
      <JanelaAnexo ref={ref} empresas={EMPRESAS} aoGravar={aoGravar} anunciar={anunciar} {...resto} />
    </>
  );
}

const anexar = (...arquivos: File[]) => fireEvent.change(screen.getByLabelText("Escolher PDFs para anexar"), { target: { files: arquivos } });
const janela = () => screen.getByRole("dialog", { name: "Anexar PDF" });
const ficha = (nome: string) => within(janela()).getByRole("article", { name: nome });
const ultimoEnvio = () => vi.mocked(apiForm).mock.calls.at(-1)! as [string, FormData];

it("lê um PDF por vez, com o selo \"Lendo 1 de 2\" no título; a ficha lida pede Confira e salva", async () => {
  let soltar!: (v: unknown) => void;
  vi.mocked(apiForm)
    .mockImplementationOnce(() => new Promise(r => { soltar = r; }))
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, tipo: "fgts", tipo_nome: "FGTS", validade: "2026-10-19" } })
    .mockResolvedValueOnce({ id: 9, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" });
  const aoGravar = vi.fn();
  render(<Teste aoGravar={aoGravar} />);
  anexar(pdf("cndt.pdf"), pdf("crf.pdf"));
  expect(janela().className).toBe("k-janela k-janela--larga k-janela--formulario anexo-janela");
  expect(document.activeElement).toBe(janela());
  await within(janela()).findByText("Lendo 1 de 2");
  within(ficha("crf.pdf")).getByText("Na fila");
  expect(vi.mocked(apiForm)).toHaveBeenCalledTimes(1);
  soltar({ ok: true, leitura: LIDA });
  await within(ficha("cndt.pdf")).findByText("Confira");
  await within(ficha("crf.pdf")).findByText("Confira");
  expect(vi.mocked(apiForm).mock.calls.map(c => c[0])).toEqual(["/api/documentos/anexar/ler", "/api/documentos/anexar/ler"]);
  const c = ficha("cndt.pdf");
  within(c).getByText("31.200.101/0001-30");
  within(c).getByText("Trabalhista (CNDT)");
  within(c).getByText("123/2026");
  within(c).getByText("21/12/2026");
  within(janela()).getByRole("button", { name: "Salvar as 2 lidas" });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Alfa Ltda · Trabalhista (CNDT) · válida até 21/12/2026");
  expect(ultimoEnvio()[0]).toBe("/api/documentos/anexar");
  expect(ultimoEnvio()[1].get("corrigido")).toBeNull();
  expect(aoGravar).toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(ficha("crf.pdf")));    // a próxima que pede ação
});

it("Corrigir: o lido vira campos, selo Correção manual; Salvar manda corrigido=1 e marca informada manualmente", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ id: 9, leitura: "manual", corrigido: true, entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-20" });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Corrigir os dados lidos de cndt.pdf" }));
  within(c).getByText("Correção manual");
  within(c).getByText("Corrija o que a leitura errou e salve. A certidão fica marcada como informada manualmente.");
  expect((within(c).getByLabelText("Empresa") as HTMLSelectElement).value).toBe("1");
  expect((within(c).getByLabelText("Documento") as HTMLSelectElement).value).toBe("trabalhista");
  expect((within(c).getByLabelText("Emissão") as HTMLInputElement).value).toBe("2026-06-24");
  const validade = within(c).getByLabelText("Validade") as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(validade));
  expect(validade.value).toBe("2026-12-21");
  // desfazer volta ao que foi lido
  fireEvent.click(within(c).getByRole("button", { name: "Desfazer correção" }));
  within(c).getByText("Confira");
  expect(within(c).queryByLabelText("Validade")).toBeNull();
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2026-12-20" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Alfa Ltda · Trabalhista (CNDT) · válida até 20/12/2026 · informada manualmente");
  const [rota, fd] = ultimoEnvio();
  expect(rota).toBe("/api/documentos/anexar");
  expect(Object.fromEntries([...fd.entries()].filter(([k]) => k !== "arquivo"))).toEqual({
    entidade_id: "1", tipo: "trabalhista", emissao: "2026-06-24", validade: "2026-12-20", natureza: "negativa", numero: "123/2026", corrigido: "1",
  });
});

it("digitação: falta de campo diz o que falta (alerta) sem enviar; 409 vira Já cadastrada", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "sem-validade", digitavel: true, mensagem: "Não foi possível ler a validade no PDF.",
      lidos: { entidade_id: 1, tipo: "fgts", emissao: "2026-11-30", validade: "", natureza: "negativa" } })
    .mockRejectedValueOnce(new ApiErro(409, "Certidão já cadastrada: FGTS de Construtora Alfa Ltda, válida até 28/02/2027."));
  render(<Teste />);
  anexar(pdf("crf.pdf"));
  const c = await waitFor(() => { const f = ficha("crf.pdf"); within(f).getByText("Digite os dados"); return f; });
  within(c).getByText("Não foi possível ler a validade no PDF.");
  within(janela()).getByRole("button", { name: "Ir ao arquivo com dados pendentes" });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  expect(within(c).getByRole("alert").textContent).toBe("Informe a validade.");
  expect(vi.mocked(apiForm)).toHaveBeenCalledTimes(1);
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-02-28" } });
  expect(within(c).queryByRole("alert")).toBeNull();
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada");
  within(c).getByText(/Certidão já cadastrada/);
  expect(within(c).queryByRole("button", { name: "Salvar" })).toBeNull();
  expect(ultimoEnvio()[1].get("corrigido")).toBeNull();     // digitacao do que nao foi lido nao e' correcao
});

it("falha de rede na leitura: Recusado com Tentar novamente, que lê de novo; o que não é PDF é recusado na hora", async () => {
  vi.mocked(apiForm)
    .mockRejectedValueOnce(new ApiErro(0, "Sem conexão com o servidor."))
    .mockResolvedValueOnce({ ok: true, leitura: LIDA });
  render(<Teste />);
  anexar(pdf("cndt.pdf"), new File(["x"], "planilha.xlsx", { type: "application/vnd.ms-excel" }));
  const x = ficha("planilha.xlsx");
  within(x).getByText("Recusado");
  within(x).getByText("Somente PDF.");
  expect(x.getAttribute("data-estado")).toBe("erro");
  expect(within(x).queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  const c = ficha("cndt.pdf");
  await within(c).findByText("Sem conexão com o servidor.");
  fireEvent.click(within(c).getByRole("button", { name: "Tentar novamente" }));
  await within(c).findByText("Confira");
  fireEvent.click(within(x).getByRole("button", { name: "Descartar" }));
  expect(within(janela()).queryByRole("article", { name: "planilha.xlsx" })).toBeNull();
});

it("recusa do servidor (positiva) não tem Tentar novamente", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: false, motivo: "positiva", digitavel: false, mensagem: "Certidão positiva não serve para protocolo." });
  render(<Teste />);
  anexar(pdf("cnd.pdf"));
  const c = ficha("cnd.pdf");
  await within(c).findByText("Certidão positiva não serve para protocolo.");
  expect(within(c).queryByRole("button", { name: "Tentar novamente" })).toBeNull();
});

it("aberta pela linha (empresa e documento): subtítulo e aviso quando o PDF é de outra empresa e de outro tipo", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, entidade_id: 2, entidade: "Construtora Beta Ltda", tipo: "federal", tipo_nome: "Federal" } });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="fgts" />);
  anexar(pdf("cnd.pdf"));
  within(janela()).getByText("FGTS (CRF) · Construtora Alfa Ltda");
  const c = ficha("cnd.pdf");
  await within(c).findByText("Este PDF é de Construtora Beta Ltda, não de Construtora Alfa Ltda. O PDF é Federal, não FGTS. É possível salvar o que foi lido.");
});

it("folha do DP sem empresa: digitação com a competência lida e a empresa da página; salva pela rota da regularidade", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "regularidade-sem-empresa", digitavel: true, mensagem: "Folha do DP de 08/2026: empresa não identificada no cadastro.",
      lidos: { documento: "regularidade", competencia: "2026-08" } })
    .mockResolvedValueOnce({ id: 3 });
  render(<Teste empresaPadrao={EMPRESAS[1]} />);
  anexar(pdf("082026 - folha.pdf"));
  const c = await waitFor(() => { const f = ficha("082026 - folha.pdf"); within(f).getByText("Digite os dados"); return f; });
  expect((within(c).getByLabelText("Documento") as HTMLSelectElement).value).toBe("regularidade");
  expect((within(c).getByLabelText("Competência") as HTMLInputElement).value).toBe("2026-08");
  expect((within(c).getByLabelText("Empresa") as HTMLSelectElement).value).toBe("2");
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Beta Ltda · regularidade mensal de 08/2026");
  const [rota, fd] = ultimoEnvio();
  expect(rota).toBe("/api/documentos/regularidades");
  expect([fd.get("entidade_id"), fd.get("competencia")]).toEqual(["2", "2026-08"]);
});

it("Fechar guarda o que falta salvar e avisa; o Anexar PDF reabre a fila sem pedir arquivo", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ ok: false, motivo: "positiva", digitavel: false, mensagem: "Certidão positiva." });
  const anunciar = vi.fn();
  const clique = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  render(<Teste anunciar={anunciar} />);
  const botao = screen.getByRole("button", { name: "Anexar PDF" });
  botao.focus();
  anexar(pdf("cndt.pdf"), pdf("cpd.pdf"));
  await within(ficha("cpd.pdf")).findByText("Recusado");
  const [doPe, x] = within(janela()).getAllByRole("button", { name: "Fechar" });      // o do pé e o X
  expect(doPe.className).toBe("k-botao k-botao--contorno");                           // contorno: ainda há o que salvar
  expect(x.className).toContain("k-janela__fechar");
  fireEvent.click(doPe);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(anunciar).toHaveBeenCalledWith("Ficou 1 arquivo não salvo. O botão Anexar PDF reabre a fila.");
  expect(document.activeElement).toBe(botao);
  fireEvent.click(botao);
  expect(clique).not.toHaveBeenCalled();
  within(janela()).getByRole("article", { name: "cndt.pdf" });
  expect(within(janela()).queryByRole("article", { name: "cpd.pdf" })).toBeNull();   // o recusado sai ao fechar
  clique.mockRestore();
});

it("Esc fecha a janela como o Fechar", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: LIDA });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  await within(ficha("cndt.pdf")).findByText("Confira");
  fireEvent.keyDown(janela(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("Salvar as N lidas salva uma por vez e leva ao que pede digitação", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, tipo: "fgts", tipo_nome: "FGTS" } })
    .mockResolvedValueOnce({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." })
    .mockResolvedValueOnce({ id: 1, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" })
    .mockResolvedValueOnce({ id: 2, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "fgts", validade: "2026-12-21" });
  render(<Teste />);
  anexar(pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"));
  await within(ficha("c.pdf")).findByText("Digite os dados");
  fireEvent.click(within(janela()).getByRole("button", { name: "Salvar as 2 lidas" }));
  await within(ficha("b.pdf")).findByText("Salva");
  within(ficha("a.pdf")).getByText("Salva");
  await waitFor(() => expect(document.activeElement).toBe(ficha("c.pdf")));
  expect(vi.mocked(apiForm).mock.calls.slice(3).map(c => c[0])).toEqual(["/api/documentos/anexar", "/api/documentos/anexar"]);
});

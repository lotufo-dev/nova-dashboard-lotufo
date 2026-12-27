import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiErro, apiForm } from "./api";
import JanelaAnexo, { type AnexarRef, type Salvo } from "./JanelaAnexo";
import { haRascunho } from "./rascunho";
import { ir, useRota } from "./rota";
import type { EmpresaDoc } from "./documentosTela";

vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), apiForm: vi.fn() }));

afterEach(() => { cleanup(); vi.mocked(apiForm).mockReset(); });

const EMPRESAS = [
  { entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "31200101000130" },
  { entidade_id: 2, entidade: "Construtora Beta Ltda", cnpj: "31200202000100" },
] as EmpresaDoc[];

const LIDA = { tipo: "trabalhista", tipo_nome: "Trabalhista", natureza: "negativa", entidade_id: 1, entidade: "Construtora Alfa Ltda",
  emissao: "2026-06-24", validade: "2026-12-21", numero: "123/2026", validade_calculada: false };

const pdf = (nome: string) => new File(["%PDF-1.4 exemplo"], nome, { type: "application/pdf" });

function Teste({ aoGravar = vi.fn(), anunciar = vi.fn(), ...resto }: { aoGravar?: (s: Salvo) => string | void; anunciar?: (t: string) => void; empresaPadrao?: EmpresaDoc; tipoPedido?: string; aoMudarPendentes?: (n: number) => void }) {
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

it("conta as lidas não salvas para a página e diz o que salvou; a página completa a mensagem (Documentos)", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ id: 9, leitura: "automatica", entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "trabalhista",
      validade: "2026-12-21", documento: "certidao" });
  const aoGravar = vi.fn(() => "Fora de A renovar agora e da cobrança de amanhã.");
  const aoMudarPendentes = vi.fn();
  render(<Teste aoGravar={aoGravar} aoMudarPendentes={aoMudarPendentes} />);
  anexar(pdf("cndt.pdf"));
  const c = await within(janela()).findByRole("article", { name: "cndt.pdf" });
  await within(c).findByText("Confira");
  expect(aoMudarPendentes).toHaveBeenLastCalledWith(1);
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(
    "Salva: Construtora Alfa Ltda · Trabalhista (CNDT) · válida até 21/12/2026. Fora de A renovar agora e da cobrança de amanhã.");
  expect(aoGravar).toHaveBeenCalledWith({ documento: "certidao", entidade_id: 1, tipo: "trabalhista" });
  expect(aoMudarPendentes).toHaveBeenLastCalledWith(0);
});

it("a fila por salvar: fechar a janela não pergunta, porque ela reabre com tudo; sair da tela, sim", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: LIDA });
  const confirmar = vi.spyOn(window, "confirm");
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  await within(await within(janela()).findByRole("article", { name: "cndt.pdf" })).findByText("Confira");
  expect(haRascunho()).toBe(true);
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  expect(confirmar).not.toHaveBeenCalled();
  expect(document.querySelector("dialog")).toBeNull();
  expect(haRascunho()).toBe(true);
  confirmar.mockRestore();
});

it("a fila por salvar segue nas outras abas da mesma página: trocar de aba não pergunta; outra página ou outra obra, sim", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: LIDA });
  const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
  function Tela() { useRota(); return <Teste />; }
  const voltarPara = (caminho: string) => { window.history.pushState(null, "", caminho); window.dispatchEvent(new PopStateEvent("popstate")); };
  window.history.replaceState(null, "", "/documentos");
  render(<Tela />);
  anexar(pdf("cndt.pdf"));
  await within(await within(janela()).findByRole("article", { name: "cndt.pdf" })).findByText("Confira");
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  act(() => { ir({ tela: "documentos", pagina: "regularidade" }); });
  act(() => voltarPara("/documentos"));
  expect([confirmar.mock.calls.length, window.location.pathname]).toEqual([0, "/documentos"]);
  act(() => { ir({ tela: "obras" }); });
  act(() => voltarPara("/obras"));
  expect([confirmar.mock.calls.length, window.location.pathname]).toEqual([2, "/documentos"]);
  confirmar.mockReturnValue(true);
  act(() => { ir({ tela: "obra", id: 5, aba: "medicoes" }); });
  confirmar.mockClear().mockReturnValue(false);
  act(() => { ir({ tela: "obra", id: 5, aba: "contrato" }); });
  expect([confirmar.mock.calls.length, window.location.pathname]).toEqual([0, "/obras/5/contrato"]);
  act(() => { ir({ tela: "obra", id: 6, aba: "contrato" }); });
  expect([confirmar.mock.calls.length, window.location.pathname]).toEqual([1, "/obras/5/contrato"]);
  confirmar.mockRestore();
  window.history.replaceState(null, "", "/");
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
  await within(c).findByText("Já cadastrada · válida até 28/02/2027");       // o selo do protótipo
  within(c).getByText(/Certidão já cadastrada/);
  expect(within(c).queryByRole("button", { name: "Salvar" })).toBeNull();
  expect(within(c).queryByRole("button", { name: /Corrigir/ })).toBeNull();
  // a digitacao abriu com o que a leitura achou (`lidos`): e' correcao, o lido e o digitado vao para a auditoria
  expect(ultimoEnvio()[1].get("corrigido")).toBe("1");
});

it("digitação do PDF sem nada lido não é correção; sem texto, oferece a regularidade mensal", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." })
    .mockResolvedValueOnce({ id: 1, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "fgts", validade: "2027-02-28" });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="fgts" />);
  anexar(pdf("crf.pdf"));
  const c = await waitFor(() => { const f = ficha("crf.pdf"); within(f).getByText("Digite os dados"); return f; });
  within(c).getByRole("option", { name: "Regularidade mensal" });
  fireEvent.change(within(c).getByLabelText("Emissão"), { target: { value: "2026-11-30" } });
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-02-28" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:/);
  expect(ultimoEnvio()[1].get("corrigido")).toBeNull();
});

it("PDF com texto lido como certidão: a correção trava o tipo e não oferece a regularidade mensal", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: LIDA });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  const tipo = within(c).getByLabelText("Documento") as HTMLSelectElement;
  expect(tipo.disabled).toBe(true);
  within(c).getByText("O tipo vem do texto do PDF.");
  expect(within(c).queryByRole("option", { name: "Regularidade mensal" })).toBeNull();
});

it("lida por OCR, a correção deixa trocar o tipo", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, ocr: true } });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  expect((within(c).getByLabelText("Documento") as HTMLSelectElement).disabled).toBe(false);
});

it("lida por OCR, o aviso separa o selo da frase e a correção oferece a municipal de Várzea Grande (#1083)", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, ocr: true } });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  expect(c.textContent).toContain("lido por OCR O PDF não tinha texto");
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  within(c).getByRole("option", { name: "Municipal (Várzea Grande)" });
});

it("o mesmo PDF já vigente (409 'use Corrigir'): a ficha oferece Corrigir, que manda corrigido=1", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockRejectedValueOnce(new ApiErro(409, "Este PDF já está cadastrado como certidão vigente de Construtora Alfa Ltda (Trabalhista): para mudar os dados, use Corrigir"))
    .mockResolvedValueOnce({ id: 9, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-20" });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada");
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2026-12-20" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/informada manualmente/);
  expect(ultimoEnvio()[1].get("corrigido")).toBe("1");
});

it("o PDF que tinha sumido da pasta volta para a certidão já salva: a ficha mostra os dados dela e diz que não mudaram", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ id: 3, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-20", arquivo_de_volta: true });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  expect((await within(c).findByText(/^Salva:/)).textContent).toBe("Salva: Construtora Alfa Ltda · Trabalhista (CNDT) · válida até "
    + "20/12/2026 · informada manualmente. O arquivo voltou para a certidão que já estava salva, e os dados dela não mudaram");
});

it("o PDF sem texto digitado antes (409 'use Corrigir'): Corrigir volta aos campos digitados e manda corrigido=1", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." })
    .mockRejectedValueOnce(new ApiErro(409, "Este PDF já está cadastrado como certidão vigente de Construtora Alfa Ltda (Municipal): para mudar os dados, use Corrigir"))
    .mockResolvedValueOnce({ id: 9, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2027-02-28",
      tirada_de: ["Construtora Alfa Ltda (municipal)"] });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="municipal" />);
  anexar(pdf("cnd.pdf"));
  const c = await waitFor(() => { const f = ficha("cnd.pdf"); within(f).getByText("Digite os dados"); return f; });
  fireEvent.change(within(c).getByLabelText("Emissão"), { target: { value: "2026-11-30" } });
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-02-28" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada");
  expect(ultimoEnvio()[1].get("corrigido")).toBeNull();
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  within(c).getByText("Corrija os dados e salve. A certidão já salva com este PDF é substituída por esta.");
  const documento = within(c).getByLabelText("Documento") as HTMLSelectElement;
  expect([documento.value, documento.disabled]).toEqual(["municipal", false]);       // o tipo errado se troca
  expect((within(c).getByLabelText("Validade") as HTMLInputElement).value).toBe("2027-02-28");
  expect(within(c).queryByRole("button", { name: "Desfazer correção" })).toBeNull();
  fireEvent.change(documento, { target: { value: "trabalhista" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:.*Este PDF saiu de Construtora Alfa Ltda \(municipal\)/);
  const fd = ultimoEnvio()[1];
  expect([fd.get("tipo"), fd.get("corrigido")]).toEqual(["trabalhista", "1"]);
});

it("o PDF já salvo em outra empresa: a ficha oferece Corrigir ou Salvar nas duas, que manda nas_duas=1 com o digitado", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." })
    .mockRejectedValueOnce(new ApiErro(409, "Este PDF já está cadastrado como certidão vigente de Construtora Beta Ltda (estadual). Se foi engano, use Corrigir para tirá-lo de lá; se ele traz as duas certidões, use Salvar nas duas"))
    .mockRejectedValueOnce(new ApiErro(500, "Algo deu errado."))
    .mockResolvedValueOnce({ id: 9, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "estadual", validade: "2027-02-28" });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="estadual" />);
  anexar(pdf("cnd.pdf"));
  const c = await waitFor(() => { const f = ficha("cnd.pdf"); within(f).getByText("Digite os dados"); return f; });
  fireEvent.change(within(c).getByLabelText("Emissão"), { target: { value: "2026-11-30" } });
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-02-28" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada");
  expect(ultimoEnvio()[1].get("nas_duas")).toBeNull();
  within(c).getByRole("button", { name: /Corrigir/ });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar nas duas" }));
  await within(c).findByRole("alert");                                        // o servidor caiu: o digitado fica na ficha
  expect((within(c).getByLabelText("Validade") as HTMLInputElement).value).toBe("2027-02-28");
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:/);
  const enviados = vi.mocked(apiForm).mock.calls.slice(2).map(([, fd]) => fd as FormData);
  expect(enviados.map(fd => [fd.get("nas_duas"), fd.get("entidade_id"), fd.get("validade"), fd.get("corrigido")]))
    .toEqual([["1", "1", "2027-02-28", null], [null, "1", "2027-02-28", null]]);
});

it("a escolha feita para uns dados não vai junto com outros: mudar o digitado depois de uma queda do servidor a esquece", async () => {
  const jaCad = "Este PDF já está cadastrado como certidão vigente de Construtora Beta Ltda (estadual). Se foi engano, use Corrigir para tirá-lo de lá; se ele traz as duas certidões, use Salvar nas duas";
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." })
    .mockRejectedValueOnce(new ApiErro(409, jaCad))
    .mockRejectedValueOnce(new ApiErro(409, "Esta certidão já está cadastrada (válida até 28/02/2027) com outro arquivo. Para guardar este no lugar dele, use Trocar o PDF"))
    .mockRejectedValueOnce(new ApiErro(500, "Algo deu errado."))
    .mockResolvedValueOnce({ id: 9, leitura: "manual", entidade: "Construtora Alfa Ltda", tipo: "estadual", validade: "2027-03-01" });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="estadual" />);
  anexar(pdf("cnd.pdf"));
  const c = await waitFor(() => { const f = ficha("cnd.pdf"); within(f).getByText("Digite os dados"); return f; });
  fireEvent.change(within(c).getByLabelText("Emissão"), { target: { value: "2026-11-30" } });
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-02-28" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  fireEvent.click(await within(c).findByRole("button", { name: "Salvar nas duas" }));
  fireEvent.click(await within(c).findByRole("button", { name: "Trocar o PDF" }));
  await within(c).findByRole("alert");
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2027-03-01" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:/);
  expect([ultimoEnvio()[1].get("nas_duas"), ultimoEnvio()[1].get("trocar_pdf")]).toEqual([null, null]);
});

it("Desfazer correção volta ao que foi lido sem as escolhas feitas para os dados corrigidos", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockRejectedValueOnce(new ApiErro(409, "Este PDF já está cadastrado como certidão vigente de Construtora Beta Ltda (trabalhista). Se foi engano, use Corrigir para tirá-lo de lá; se ele traz as duas certidões, use Salvar nas duas"))
    .mockRejectedValueOnce(new ApiErro(409, "Esta certidão já está cadastrada (válida até 20/12/2026) com outro arquivo (contrato.pdf). Para guardar este no lugar dele, use Trocar o PDF"))
    .mockRejectedValueOnce(new ApiErro(500, "Algo deu errado."))
    .mockResolvedValueOnce({ id: 9, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  fireEvent.change(within(c).getByLabelText("Validade"), { target: { value: "2026-12-20" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  fireEvent.click(await within(c).findByRole("button", { name: "Salvar nas duas" }));
  fireEvent.click(await within(c).findByRole("button", { name: "Trocar o PDF" }));
  await within(c).findByRole("alert");                                        // o servidor caiu, e a pessoa desiste da correção
  fireEvent.click(within(c).getByRole("button", { name: "Desfazer correção" }));
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:/);
  const fd = ultimoEnvio()[1];
  expect(["validade", "corrigido", "nas_duas", "trocar_pdf"].map(k => fd.get(k))).toEqual([null, null, null, null]);
});

it("o PDF que já vale nas duas empresas: Corrigir, sem mudar nada, manda corrigido=1 e a ficha diz de onde ele saiu", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockRejectedValueOnce(new ApiErro(409, "Esta certidão já está cadastrada (válida até 21/12/2026). Este PDF também vale como certidão de Construtora Beta Ltda (trabalhista): se lá foi engano, use Corrigir para tirá-lo de lá"))
    .mockResolvedValueOnce({ id: 9, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21",
      tirada_de: ["Construtora Beta Ltda (trabalhista)"] });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada · válida até 21/12/2026");
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  within(c).getByText(/^Salve sem mudar os dados para tirar este PDF do outro lugar\./);
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^Salva:.*Este PDF saiu de Construtora Beta Ltda \(trabalhista\)/);
  expect(ultimoEnvio()[1].get("corrigido")).toBe("1");
});

it("a certidão já salva com outro arquivo: a ficha oferece Trocar o PDF, que manda trocar_pdf=1 e salva a lida", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockRejectedValueOnce(new ApiErro(409, "Esta certidão já está cadastrada (válida até 21/12/2026) com outro arquivo (contrato.pdf). Para guardar este no lugar dele, use Trocar o PDF"))
    .mockResolvedValueOnce({ id: 9, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Já cadastrada · válida até 21/12/2026");
  expect(within(c).queryByRole("button", { name: /Corrigir/ })).toBeNull();
  fireEvent.click(within(c).getByRole("button", { name: "Trocar o PDF" }));
  await within(c).findByText(/^Salva:/);
  expect([ultimoEnvio()[1].get("trocar_pdf"), ultimoEnvio()[1].get("nas_duas")]).toEqual(["1", null]);
});

it("salva, mas a que vale é outra digitada: a ficha diz qual e oferece Trocar o PDF, que a tira", async () => {
  const salva = { id: 9, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" };
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ ...salva, vale_outra: "A que vale continua sendo a de 22/12/2026, emitida em 24/06/2026 (contrato.pdf). Se ela é esta certidão com o PDF errado, use Trocar o PDF" })
    .mockResolvedValueOnce({ ...salva, vale_outra: null });
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await waitFor(() => { const f = ficha("cndt.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(/^A que vale continua sendo a de 22\/12\/2026/);
  within(c).getByText(/^Salva:/);
  fireEvent.click(within(c).getByRole("button", { name: "Trocar o PDF" }));
  await waitFor(() => expect(within(c).queryByText(/^A que vale/)).toBeNull());
  await within(c).findByText(/^Salva:/);
  expect(within(c).queryByRole("button", { name: "Trocar o PDF" })).toBeNull();
  expect(ultimoEnvio()[1].get("trocar_pdf")).toBe("1");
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

it("PDF que já guarda outra certidão: Corrigir diz qual sai ao salvar, e Salvar nas duas a mantém", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, ocr: true, outras: ["federal"] }, salvo_como: [{ entidade_id: 1, tipo: "trabalhista", nome: "Alfa (trabalhista)" }] })
    .mockResolvedValueOnce({ id: 9, leitura: "manual", entidade_id: 1, entidade: "Construtora Alfa Ltda", tipo: "federal", validade: "2027-06-08", documento: "certidao" });
  render(<Teste />);
  anexar(pdf("duas.pdf"));
  const c = await within(janela()).findByRole("article", { name: "duas.pdf" });
  expect(await within(c).findByText(/Este PDF traz também a certidão federal\./)).toBeTruthy();
  fireEvent.click(within(c).getByRole("button", { name: /^Corrigir os dados/ }));
  const AVISO = /Este PDF já está salvo como Alfa \(trabalhista\), que deixa de valer ao salvar/;
  expect(within(c).queryByText(AVISO)).toBeNull();            // corrigir a mesma certidao so' troca ela por ela
  fireEvent.change(within(c).getByLabelText("Documento"), { target: { value: "federal" } });
  expect(within(c).getByText(AVISO)).toBeTruthy();
  fireEvent.click(within(c).getByRole("button", { name: "Salvar nas duas" }));
  await within(c).findByText(/^Salva: Construtora Alfa Ltda/);
  expect([ultimoEnvio()[1].get("corrigido"), ultimoEnvio()[1].get("nas_duas"), ultimoEnvio()[1].get("tipo")]).toEqual(["1", "1", "federal"]);
});

it("a sessão que vence no meio: depois de entrar, a leitura se tenta de novo e a já lida continua em Confira", async () => {
  const vencida = new ApiErro(401, "Sessão expirada: nada foi salvo. Entre novamente e repita a ação.");
  vi.mocked(apiForm).mockRejectedValueOnce(vencida).mockResolvedValueOnce({ ok: true, leitura: LIDA }).mockRejectedValueOnce(vencida);
  render(<Teste />);
  anexar(pdf("cndt.pdf"));
  const c = await within(janela()).findByRole("article", { name: "cndt.pdf" });
  fireEvent.click(await within(c).findByRole("button", { name: "Tentar novamente" }));
  await within(c).findByText("Confira");
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  expect((await within(c).findByRole("alert")).textContent).toContain("Sessão expirada");
  expect(within(c).getByText("Confira")).toBeTruthy();
  expect(within(c).getByRole("button", { name: "Salvar" })).toBeTruthy();
});

it("recusa do servidor (positiva) não tem Tentar novamente", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: false, motivo: "positiva", digitavel: false, mensagem: "Certidão positiva não serve para protocolo." });
  render(<Teste />);
  anexar(pdf("cnd.pdf"));
  const c = ficha("cnd.pdf");
  await within(c).findByText("Certidão positiva não serve para protocolo.");
  expect(within(c).queryByRole("button", { name: "Tentar novamente" })).toBeNull();
});

it("aberta pela linha (empresa e documento): subtítulo e aviso quando o PDF é de outra empresa", async () => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, entidade_id: 2, entidade: "Construtora Beta Ltda", tipo: "federal", tipo_nome: "Federal" } });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="fgts" />);
  anexar(pdf("cnd.pdf"));
  within(janela()).getByText("FGTS (CRF) · Construtora Alfa Ltda");
  const c = ficha("cnd.pdf");
  await within(c).findByText("Este PDF é de Construtora Beta Ltda, não de Construtora Alfa Ltda. É possível salvar o que foi lido.");
});

it("aberta para o FGTS, a municipal da mesma empresa escolhida junto entra sem aviso (#1103)", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, tipo: "fgts", tipo_nome: "FGTS", ocr: true } })
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, tipo: "municipal", tipo_nome: "Municipal" } });
  render(<Teste empresaPadrao={EMPRESAS[0]} tipoPedido="fgts" />);
  anexar(pdf("crf.pdf"), pdf("municipal.pdf"));
  const m = ficha("municipal.pdf");
  await within(m).findByText("Confira");
  expect(within(m).queryByText(/É possível salvar o que foi lido/)).toBeNull();
  expect(within(m).queryByText(/não FGTS/)).toBeNull();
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
  const competencia = within(c).getByLabelText("Competência") as HTMLInputElement;
  expect(competencia.max).toMatch(/^\d{4}-\d{2}$/);       // lida no cabecalho da folha: ate' o mes corrente
  const hoje = new Date();
  expect(competencia.max).toBe(`${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`);
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Beta Ltda · regularidade mensal de 08/2026");
  const [rota, fd] = ultimoEnvio();
  expect(rota).toBe("/api/documentos/regularidades");
  // a empresa escolhida no lugar da leitura: o servidor confere com o cabecalho e audita
  expect([fd.get("entidade_id"), fd.get("competencia"), fd.get("corrigido")]).toEqual(["2", "2026-08", "1"]);
});

it("PDF longo sem a folha do DP (#1071): digitação da regularidade com a competência em branco, sem corrigido", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "pdf-longo", digitavel: true,
      mensagem: "O PDF tem 22 páginas: não é uma certidão, e o cabeçalho da folha do DP não apareceu nas primeiras 5. Se for a regularidade mensal, informe a empresa e a competência.",
      lidos: { documento: "regularidade", competencia: null, candidatas: [] } })
    .mockResolvedValueOnce({ id: 5 });
  render(<Teste empresaPadrao={EMPRESAS[1]} />);
  anexar(pdf("pacote.pdf"));
  const c = await waitFor(() => { const f = ficha("pacote.pdf"); within(f).getByText("Digite os dados"); return f; });
  expect((within(c).getByLabelText("Documento") as HTMLSelectElement).value).toBe("regularidade");
  const competencia = within(c).getByLabelText("Competência") as HTMLInputElement;
  expect(competencia.value).toBe("");
  const hoje = new Date();
  const passado = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);      // digitada: so' mes que ja' acabou
  expect(competencia.max).toBe(`${passado.getFullYear()}-${String(passado.getMonth() + 1).padStart(2, "0")}`);
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Informe a competência (mm/aaaa).");
  fireEvent.change(competencia, { target: { value: "2026-10" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Beta Ltda · regularidade mensal de 10/2026");
  const [rota, fd] = ultimoEnvio();
  expect(rota).toBe("/api/documentos/regularidades");
  expect([fd.get("entidade_id"), fd.get("competencia"), fd.get("corrigido")]).toEqual(["2", "2026-10", null]);
});

it.each([
  ["102026 - CONSTRUTORA.pdf", "2026-10"], ["132026 - CONSTRUTORA.pdf", ""], ["10202612 scan.pdf", ""], ["122099 - CONSTRUTORA.pdf", ""],
])("folha sem o cabeçalho lido, %s: a competência vem do nome MMAAAA do arquivo", async (nome, esperada) => {
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: false, motivo: "pdf-longo", digitavel: true, mensagem: "Informe a empresa e a competência.",
    lidos: { documento: "regularidade", competencia: null, candidatas: [] } });
  render(<Teste empresaPadrao={EMPRESAS[1]} />);
  anexar(pdf(nome));
  const c = await waitFor(() => { const f = ficha(nome); within(f).getByText("Digite os dados"); return f; });
  expect((within(c).getByLabelText("Competência") as HTMLInputElement).value).toBe(esperada);
});

it.each([
  ["outro mês", null, "10/2026"], ["outra empresa", "Construtora Alfa Ltda", "Construtora Alfa Ltda, 10/2026"],
])("folha que estava em %s: a resposta diz de onde o arquivo saiu", async (_, entidade, de) => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: false, motivo: "pdf-longo", digitavel: true, mensagem: "Informe a empresa e a competência.",
      lidos: { documento: "regularidade", competencia: null, candidatas: [] } })
    .mockResolvedValueOnce({ id: 6, saiu_de: { competencia: "2026-10", entidade } });
  render(<Teste empresaPadrao={EMPRESAS[1]} />);
  anexar(pdf("scan.pdf"));
  const c = await waitFor(() => { const f = ficha("scan.pdf"); within(f).getByText("Digite os dados"); return f; });
  fireEvent.change(within(c).getByLabelText("Competência"), { target: { value: "2026-11" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText(`Salva: Construtora Beta Ltda · regularidade mensal de 11/2026. Este arquivo saiu de ${de}`);
});

it("folha que cita duas empresas: a escolha fica entre elas (a da página, se não citada, não vem marcada)", async () => {
  const tres = [...EMPRESAS, { entidade_id: 3, entidade: "Construtora Gama Ltda", cnpj: "31200303000181" }] as EmpresaDoc[];
  vi.mocked(apiForm).mockResolvedValueOnce({ ok: false, motivo: "regularidade-sem-empresa", digitavel: true, mensagem: "Folha do DP de 08/2026: empresa não identificada no cadastro.",
    lidos: { documento: "regularidade", competencia: "2026-08", candidatas: [1, 2] } });
  function Tres() { const ref = useRef<AnexarRef>(null); return <JanelaAnexo ref={ref} empresas={tres} empresaPadrao={tres[2]} aoGravar={vi.fn()} />; }
  render(<Tres />);
  anexar(pdf("folha.pdf"));
  const c = await waitFor(() => { const f = ficha("folha.pdf"); within(f).getByText("Digite os dados"); return f; });
  const empresa = within(c).getByLabelText("Empresa") as HTMLSelectElement;
  expect(empresa.value).toBe("");
  expect([...empresa.options].map(o => o.text)).toEqual(["Escolha a empresa", "Construtora Alfa Ltda", "Construtora Beta Ltda"]);
  within(c).getByText("Só as empresas que a folha cita.");
});

it("Corrigir a folha reconhecida: o foco vai para a Empresa (não a Competência), a escolha fica entre as citadas e vai corrigido=1", async () => {
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, documento: "regularidade",
      leitura: { documento: "regularidade", competencia: "2026-08", entidade_id: 1, entidade: "Construtora Alfa Ltda", candidatas: [1, 2] } })
    .mockResolvedValueOnce({ id: 4, corrigido: true });
  render(<Teste />);
  anexar(pdf("folha.pdf"));
  const c = await waitFor(() => { const f = ficha("folha.pdf"); within(f).getByText("Confira"); return f; });
  fireEvent.click(within(c).getByRole("button", { name: /Corrigir/ }));
  const empresa = within(c).getByLabelText("Empresa") as HTMLSelectElement;
  await waitFor(() => expect(document.activeElement).toBe(empresa));
  within(c).getByText("Escolha a empresa certa e salve. A troca fica registrada com o que foi lido.");
  fireEvent.change(empresa, { target: { value: "2" } });
  fireEvent.click(within(c).getByRole("button", { name: "Salvar" }));
  await within(c).findByText("Salva: Construtora Beta Ltda · regularidade mensal de 08/2026");
  const [rota, fd] = ultimoEnvio();
  expect(rota).toBe("/api/documentos/regularidades");
  expect([fd.get("entidade_id"), fd.get("corrigido")]).toEqual(["2", "1"]);
});

it("Fechar esquece o pedido da abertura: o PDF que chega depois não herda empresa nem documento", async () => {
  vi.mocked(apiForm).mockResolvedValue({ ok: true, leitura: LIDA });
  function ComPedido() {
    const ref = useRef<AnexarRef>(null);
    return (
      <>
        <button type="button" onClick={() => ref.current?.escolher("fgts", 2)}>Anexar FGTS da Beta</button>
        <button type="button" onClick={() => ref.current?.receber([pdf("solto.pdf")])}>Soltar</button>
        <JanelaAnexo ref={ref} empresas={EMPRESAS} aoGravar={vi.fn()} />
      </>
    );
  }
  const clique = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  render(<ComPedido />);
  fireEvent.click(screen.getByRole("button", { name: "Anexar FGTS da Beta" }));
  anexar(pdf("crf.pdf"));
  within(janela()).getByText("FGTS (CRF) · Construtora Beta Ltda");
  await within(ficha("crf.pdf")).findByText(/Este PDF é de Construtora Alfa Ltda, não de Construtora Beta Ltda/);
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "Soltar" }));
  await within(ficha("solto.pdf")).findByText("Confira");
  expect(within(janela()).queryByText("FGTS (CRF) · Construtora Beta Ltda")).toBeNull();
  expect(within(ficha("solto.pdf")).queryByText(/não de Construtora Beta/)).toBeNull();
  clique.mockRestore();
});

it("fechada com um PDF ainda em leitura e aberta para outra linha: cada ficha fica com a empresa e o documento do pedido dela", async () => {
  const respostas: ((v: unknown) => void)[] = [];
  vi.mocked(apiForm).mockImplementation(() => new Promise(r => { respostas.push(r); }));
  function DuasLinhas() {
    const ref = useRef<AnexarRef>(null);
    return (
      <>
        <button type="button" onClick={() => ref.current?.escolher("fgts", 2)}>Anexar FGTS da Beta</button>
        <button type="button" onClick={() => ref.current?.escolher("estadual", 1)}>Anexar estadual da Alfa</button>
        <JanelaAnexo ref={ref} empresas={EMPRESAS} aoGravar={vi.fn()} />
      </>
    );
  }
  const clique = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  render(<DuasLinhas />);
  fireEvent.click(screen.getByRole("button", { name: "Anexar FGTS da Beta" }));
  anexar(pdf("foto-ruim.pdf"), pdf("crf.pdf"));
  await within(ficha("foto-ruim.pdf")).findAllByText("Lendo…");
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "Anexar estadual da Alfa" }));
  anexar(pdf("estadual.pdf"));
  const semTexto = { ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." };
  const valores = (nome: string) => ["Empresa", "Documento"].map(r => (within(ficha(nome)).getByLabelText(r) as HTMLSelectElement).value);
  respostas[0](semTexto);
  await within(ficha("foto-ruim.pdf")).findByText("Digite os dados");
  expect(valores("foto-ruim.pdf")).toEqual(["2", "fgts"]);
  // a lida da mesma empresa do pedido dela: sem o aviso de empresa trocada
  await waitFor(() => expect(respostas.length).toBe(2));
  respostas[1]({ ok: true, leitura: { ...LIDA, tipo: "fgts", tipo_nome: "FGTS", entidade_id: 2, entidade: "Construtora Beta Ltda" } });
  await within(ficha("crf.pdf")).findByText("Confira");
  expect(within(ficha("crf.pdf")).queryByText(/Este PDF é de/)).toBeNull();
  await waitFor(() => expect(respostas.length).toBe(3));
  respostas[2](semTexto);
  await within(ficha("estadual.pdf")).findByText("Digite os dados");
  expect(valores("estadual.pdf")).toEqual(["1", "estadual"]);
  clique.mockRestore();
});

it("aberta por PDFs arrastados para a página (sem foco), ao fechar o foco vai para o `voltar` e não para o body", async () => {
  vi.mocked(apiForm).mockResolvedValue({ ok: true, leitura: LIDA });
  function Pagina() {
    const ref = useRef<AnexarRef>(null);
    const alvo = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" ref={alvo}>escolher os arquivos</button>
        <span data-testid="zona" onClick={() => ref.current?.receber([pdf("arrastado.pdf")], { voltar: alvo.current })} />
        <JanelaAnexo ref={ref} empresas={EMPRESAS} aoGravar={vi.fn()} />
      </>
    );
  }
  render(<Pagina />);
  (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.click(screen.getByTestId("zona"));
  await within(ficha("arrastado.pdf")).findByText("Confira");
  fireEvent.keyDown(janela(), { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "escolher os arquivos" }));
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

it("recusado com a janela fechada: o botão da página conta o arquivo, e a volta à fila mostra o motivo", async () => {
  let terminar!: (v: unknown) => void;
  vi.mocked(apiForm).mockImplementationOnce(() => new Promise(r => { terminar = r; }));
  const aoMudarPendentes = vi.fn();
  const clique = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  render(<Teste aoMudarPendentes={aoMudarPendentes} />);
  anexar(pdf("cpd.pdf"));
  fireEvent.click(within(janela()).getAllByRole("button", { name: "Fechar" })[0]);
  await act(async () => { terminar({ ok: false, motivo: "positiva", digitavel: false, mensagem: "Certidão positiva." }); });
  expect(aoMudarPendentes).toHaveBeenLastCalledWith(1);
  fireEvent.click(screen.getByRole("button", { name: "Anexar PDF" }));
  expect(clique).not.toHaveBeenCalled();
  within(ficha("cpd.pdf")).getByText("Certidão positiva.");
  expect(aoMudarPendentes).toHaveBeenLastCalledWith(0);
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

it("Salvar as N lidas: o botão fica desligado no lote e a ficha corrigida no meio não vai com o que foi lido", async () => {
  let soltar!: (v: unknown) => void;
  vi.mocked(apiForm)
    .mockResolvedValueOnce({ ok: true, leitura: LIDA })
    .mockResolvedValueOnce({ ok: true, leitura: { ...LIDA, tipo: "fgts", tipo_nome: "FGTS" } })
    .mockImplementationOnce(() => new Promise(r => { soltar = r; }));
  render(<Teste />);
  anexar(pdf("a.pdf"), pdf("b.pdf"));
  await within(ficha("b.pdf")).findByText("Confira");
  fireEvent.click(within(janela()).getByRole("button", { name: "Salvar as 2 lidas" }));
  const lote = await within(janela()).findByRole("button", { name: /Salvando as lidas/ });
  expect((lote as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(ficha("b.pdf")).getByRole("button", { name: /Corrigir/ }));    // no meio do lote
  soltar({ id: 1, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" });
  await within(ficha("a.pdf")).findByText(/^Salva:/);
  await waitFor(() => expect(within(janela()).queryByRole("button", { name: /Salvando as lidas/ })).toBeNull());
  within(ficha("b.pdf")).getByText("Correção manual");
  expect(vi.mocked(apiForm)).toHaveBeenCalledTimes(3);      // duas leituras e so' a gravacao de a.pdf
});

it.each([["Salvar", "a.pdf"], ["Salvar as 2 lidas", null]])("%s: quando termina, o cursor não sai do campo de quem já digita em outro arquivo", async (botao, onde) => {
  const gravacoes: ((v: unknown) => void)[] = [];
  const semTexto = { ok: false, motivo: "sem-texto", digitavel: true, mensagem: "PDF sem texto: digite os dados." };
  vi.mocked(apiForm).mockImplementation((rota, fd) => rota.endsWith("/ler")
    ? Promise.resolve(["a.pdf", "d.pdf"].includes(((fd as FormData).get("arquivo") as File).name) ? { ok: true, leitura: LIDA } : semTexto)
    : new Promise(r => { gravacoes.push(r); }));
  render(<Teste />);
  anexar(pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"), pdf("d.pdf"));
  await within(ficha("d.pdf")).findByText("Confira");
  fireEvent.click((onde ? within(ficha(onde)) : within(janela())).getByRole("button", { name: botao }));
  const validade = within(ficha("c.pdf")).getByLabelText("Validade");
  validade.focus();
  for (let i = 0; i < (onde ? 1 : 2); i++) {
    await waitFor(() => expect(gravacoes.length).toBe(i + 1));
    gravacoes[i]({ id: i + 1, leitura: "automatica", entidade: "Construtora Alfa Ltda", tipo: "trabalhista", validade: "2026-12-21" });
    await within(ficha(i ? "d.pdf" : "a.pdf")).findByText(/^Salva:/);
  }
  await new Promise(r => setTimeout(r, 60));
  expect(document.activeElement).toBe(validade);
});

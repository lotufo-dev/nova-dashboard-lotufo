import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { PassoNotas, RespostasDoFaturamento, type MetadeNotas } from "./PassoNotas";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

const execucao = { id: 1, numero: 27, tipo: "execucao", competencia: "2026-08", estado: "espelho_enviado" } as any;
const reajuste = { ...execucao, id: 2, tipo: "reajuste" };
const esperada = (chave: string, nota_id: number | null = null) => ({ chave, natureza: "medicao", emissor: "lotufo", municipio: "Cuiabá",
  valor: 100000, iss: 1, inss: 1, irrf: 1, ibs: null, cbs: null, liquido: 99997, nota_id });
const nota = (nota_id: number) => ({ alocacao_id: nota_id, nota_id, coligada: 1, numero: String(2280 + nota_id), serie: null,
  emissao: "2026-09-14", valor_centavos: 100000, valor_pdf_centavos: 100000, origem_nota: "pdf", confirmacao: "aguardando_rm",
  documento_id: 3, conferencia: [], justificativa: null, leitura: "cuiaba", municipio: "Cuiabá", regra: "pdf", recebido_centavos: 0 });
const NOTAS: Record<string, unknown> = {
  "/api/medicoes/1/notas": { esperadas: [esperada("a", 5), esperada("b")], notas: [nota(5)], faltam: 1, pode_declarar: true },
  "/api/medicoes/2/notas": { esperadas: [esperada("c")], notas: [], faltam: 1, pode_declarar: true },
};
const SEM_CONSORCIO = { disponivel: false, consorcio: null, motivo: null };

function servidor(frc: Record<string, unknown> = SEM_CONSORCIO) {
  api.mockImplementation(async (url: string) => (url.endsWith("/frc") ? frc : NOTAS[url]));
}
const metade = (medicao: any, rotulo: string, editar = true, admin = false): MetadeNotas =>
  ({ medicao, rotulo, podeEditar: editar, podeDesfazer: admin, podeEditarFrc: editar });
const PAR = [metade(execucao, "Execução · 27ª Medição"), metade(reajuste, "Reajuste da 27ª Medição")];
const passo = (props: Partial<Parameters<typeof PassoNotas>[0]> = {}) => render(
  <ProvedorMensagens>
    <PassoNotas metades={PAR} versaoNotas={0} versaoFrc={0} aoMudarNotas={() => {}} aoMudarFrc={() => {}} {...props} />
  </ProvedorMensagens>);

describe("PassoNotas", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

  it("no par: “Notas fiscais” com o selo somado nas metades e uma tabela por metade, com o título dela", async () => {
    servidor();
    passo();
    expect(await screen.findByRole("heading", { level: 3, name: "Notas fiscais" })).toBeTruthy();
    const selo = await screen.findByText("1 de 3");
    expect(selo.className).toContain("k-selo--alerta");
    for (const rotulo of ["Execução · 27ª Medição", "Reajuste da 27ª Medição"]) {
      const bloco = screen.getByRole("region", { name: rotulo });
      expect(within(bloco).getByRole("heading", { level: 4, name: rotulo })).toBeTruthy();
      expect(await within(bloco).findByRole("table", { name: `Notas esperadas: ${rotulo}` })).toBeTruthy();
    }
    expect(screen.queryByText("Responsável: faturamento")).toBeNull();
  });

  it("todas as notas chegaram: o selo fica verde", async () => {
    api.mockImplementation(async (url: string) => (url.endsWith("/frc") ? SEM_CONSORCIO
      : { esperadas: [esperada("a", 5)], notas: [nota(5)], faltam: 0, pode_declarar: false }));
    passo({ metades: [metade(execucao, "")].map(x => ({ ...x, rotulo: undefined })) });
    expect((await screen.findByText("1 de 1")).className).toContain("k-selo--bom");
  });

  it("a diretoria só lê: “Responsável: faturamento”, as tabelas e nenhum botão", async () => {
    servidor();
    passo({ metades: PAR.map(x => ({ ...x, podeEditar: false, podeEditarFrc: false })) });
    expect(screen.getByText("Responsável: faturamento")).toBeTruthy();
    await screen.findByText("1 de 3");
    expect(screen.getAllByRole("table")).toHaveLength(2);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.querySelector(".k-soltar")).toBeNull();
  });

  it("a diretoria lê o responsável da mesma leitura do alto da página: a Lotufo com a nota por validar, o faturamento quando ela foi pedida de novo", async () => {
    servidor();
    const lendo = (x: typeof PAR[number], i: number) => ({ ...x, medicao: { ...x.medicao, notas_a_validar: i }, podeEditar: false, podeEditarFrc: false });
    const { unmount } = passo({ metades: PAR.map(lendo), comALotufo: true });
    expect(screen.getByText("Responsável: Lotufo")).toBeTruthy();
    expect(screen.queryByText("Responsável: faturamento")).toBeNull();
    await screen.findByText("1 de 3");
    unmount();
    passo({ metades: PAR.map(lendo) });
    expect(screen.getByText("Responsável: faturamento")).toBeTruthy();
    await screen.findByText("1 de 3");
  });

  it("parado há 7 dias úteis ou mais, a área de soltar chama a atenção; com 6, não", async () => {
    servidor();
    const { unmount } = passo({ diasParado: 7 });
    await screen.findByText("1 de 3");
    await waitFor(() => expect(document.querySelectorAll('.k-soltar[data-estado="passar"]')).toHaveLength(1));
    unmount();
    passo({ diasParado: 6 });
    await screen.findByText("1 de 3");
    await waitFor(() => expect(document.querySelectorAll(".k-soltar")).toHaveLength(1));
    expect(document.querySelector('.k-soltar[data-estado="passar"]')).toBeNull();
  });

  it("no par, uma área de envio só, abaixo das duas tabelas, sem o Anexar das linhas (#1072)", async () => {
    servidor();
    passo();
    await screen.findByText("1 de 3");
    await waitFor(() => expect(document.querySelectorAll(".k-soltar")).toHaveLength(1));
    const reaj = screen.getByRole("region", { name: "Reajuste da 27ª Medição" });
    expect(reaj.querySelector(".k-soltar")).not.toBeNull();
    expect(within(reaj).getByText(/Arraste os PDFs das notas da medição e do reajuste/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Anexar/ })).toBeNull();
  });

  it("no par, a nota solta vai para a metade dela: o resultado diz qual, e a outra tabela relê (#1072)", async () => {
    servidor();
    apiForm.mockResolvedValue({ documento_id: 9, repetido: false, leitura: { ok: true, motivo: null, leiaute: "cuiaba", numero: 2299 },
      nota_id: 7, conferencia: [], faltam: 0, estado: "espelho_enviado", medicao_id: 1 });
    passo();
    await screen.findByText("1 de 3");
    const antes = api.mock.calls.filter(c => c[0] === "/api/medicoes/1/notas").length;
    const area = await waitFor(() => { const a = document.querySelector(".k-soltar"); expect(a).not.toBeNull(); return a!; });
    fireEvent.drop(area, { dataTransfer: { files: [new File(["%PDF"], "nota.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(apiForm).toHaveBeenCalledTimes(1));
    expect(apiForm.mock.lastCall![0]).toBe("/api/medicoes/2/notas");
    expect(await screen.findByText(/Nota 2299 lida e vinculada \(Execução · 27ª Medição\)/)).toBeTruthy();
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/medicoes/1/notas").length).toBeGreaterThan(antes));
  });

  it("no passo feito: sem o aviso “Feito em” (pedido do dono, #1072)", async () => {
    servidor();
    passo({ feito: true, feitoEm: "24/11/2026", atual: "Envio da nota", aoIrAtual: vi.fn(), diasParado: 12 });
    expect(screen.queryByText("Feito em 24/11/2026")).toBeNull();
    expect(screen.queryByRole("button", { name: /Ir ao passo atual/ })).toBeNull();
    await screen.findByText("1 de 3");
    // feito nao chama atencao, mesmo parado
    expect(document.querySelector('.k-soltar[data-estado="passar"]')).toBeNull();
  });

  it("no par, com o passo feito, a área de envio volta quando uma das metades pede o PDF de novo", async () => {
    const completa = (id: number, extra = {}) => ({ esperadas: [esperada("a", id)], notas: [nota(id)], faltam: 0, pode_declarar: false, ...extra });
    let pede = false;
    api.mockImplementation(async (url: string) => (url.endsWith("/frc") ? SEM_CONSORCIO
      : url === "/api/medicoes/1/notas" ? completa(5, { anexar_de_novo: pede }) : completa(6)));
    const { unmount } = passo({ feito: true });
    await screen.findByText("2 de 2");
    expect(document.querySelector(".k-soltar")).toBeNull();
    unmount();
    pede = true;
    passo({ feito: true });
    await waitFor(() => expect(document.querySelectorAll(".k-soltar")).toHaveLength(1));
  });

  it("em consórcio: “Valores integrais do consórcio”, a marca da FRC e a fatura da metade, sem segunda área de soltar", async () => {
    servidor({ disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, itens: [], nao_lidas: [], sobras: [],
      bloqueio: null, sugerido: 1, assinada: false, frc: null });
    passo({ metades: [metade(execucao, "Execução · 27ª Medição")] });
    expect(await screen.findByText("Valores integrais do consórcio")).toBeTruthy();
    expect(await screen.findByLabelText("É a fatura do consórcio (FRC)")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Fatura do consórcio" })).toBeTruthy();
    expect(document.querySelectorAll(".k-soltar")).toHaveLength(1);
  });

  // 10/12/2026: o passo fecha com as notas da Lotufo; a da consorciada, que a FRC espera, precisa de onde entrar
  it("passo feito em consórcio: a área de soltar continua enquanto a FRC espera nota de consorciada, e sai quando chega", async () => {
    const item = (situacao: "falta" | "anexada") => ({ chave: "beta-cuiaba", empresa: "Beta", municipio: "Cuiabá",
      esperado_centavos: 100000, situacao, documento_id: situacao === "falta" ? null : 7, nome: null,
      numero: situacao === "falta" ? null : "812", problema: null, valores: null });
    const frc = (situacao: "falta" | "anexada") => ({ disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null,
      itens: [item(situacao)], nao_lidas: [], sobras: [], completa: situacao === "anexada", bloqueio: null, sugerido: 1,
      assinada: false, frc: null });
    const completas = { esperadas: [esperada("a", 5)], notas: [nota(5)], faltam: 0, pode_declarar: false };
    const emitida = { ...execucao, estado: "nota_emitida" };
    api.mockImplementation(async (url: string) => (url.endsWith("/frc") ? frc("falta") : completas));
    const { unmount } = passo({ feito: true, feitoEm: "09/12/2026", metades: [metade(emitida, "Execução · 27ª Medição")] });
    await screen.findByText("1 de 1");
    await waitFor(() => expect(document.querySelectorAll(".k-soltar")).toHaveLength(1));
    unmount();
    api.mockImplementation(async (url: string) => (url.endsWith("/frc") ? frc("anexada") : completas));
    passo({ feito: true, feitoEm: "09/12/2026", metades: [metade(emitida, "Execução · 27ª Medição")] });
    await screen.findByText("1 de 1");
    await screen.findByText("Nota 812");
    expect(document.querySelector(".k-soltar")).toBeNull();
  });

  it("a nota anexada avisa a página pelas notas; a FRC gerada, pela FRC", async () => {
    servidor({ disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, itens: [], nao_lidas: [], sobras: [],
      bloqueio: null, sugerido: 1, assinada: false, frc: null });
    apiForm.mockResolvedValue({ documento_id: 9, repetido: false, nota_id: 4, conferencia: [], faltam: 0, estado: "nota_emitida",
      leitura: { ok: true, motivo: null, leiaute: "cuiaba", numero: 2301 } });
    const aoMudarNotas = vi.fn();
    const aoMudarFrc = vi.fn();
    passo({ metades: [metade(execucao, "Execução · 27ª Medição")], aoMudarNotas, aoMudarFrc });
    await screen.findByLabelText("É a fatura do consórcio (FRC)");
    fireEvent.drop(document.querySelector(".k-soltar")!, { dataTransfer: { files: [new File(["x"], "n.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(aoMudarNotas).toHaveBeenCalledTimes(1));
    api.mockImplementation(async (url: string, opts?: { method?: string }) => (opts?.method === "POST"
      ? { disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, sugerido: 2, frc: { numero: 1, data_geracao: "2026-10-09",
          gerada_em: "", gerada_por: null, bruto_centavos: 1, liquido_centavos: 1, desatualizada: false } }
      : NOTAS[url]));
    fireEvent.click(screen.getByRole("button", { name: "Gerar a FRC" }));
    await waitFor(() => expect(aoMudarFrc).toHaveBeenCalledTimes(1));
  });

  it("a FRC recusada ao baixar: a tabela das notas relê, e a fatura fica na tela com o motivo da recusa", async () => {
    const MOTIVO = "As notas mudaram depois desta FRC: gere de novo antes de baixar.";
    servidor({ disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, itens: [], nao_lidas: [], sobras: [], bloqueio: null, sugerido: 22,
      assinada: false, frc: { numero: 22, data_geracao: "2026-10-09", gerada_em: "", gerada_por: null, bruto_centavos: 1, liquido_centavos: 1, desatualizada: false } });
    baixarArquivo.mockRejectedValue(new ApiErro(409, MOTIVO));
    // como a pagina da medicao: a FRC que muda troca a versao das notas
    function Pagina() {
      const [versao, setVersao] = useState(0);
      return <PassoNotas metades={[metade(execucao, "Execução · 27ª Medição")]} versaoNotas={versao} versaoFrc={0} aoMudarNotas={() => {}}
        aoMudarFrc={() => setVersao(v => v + 1)} />;
    }
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    const pdf = await screen.findByRole("link", { name: "Baixar PDF" });
    const fatura = screen.getByRole("region", { name: "Fatura do consórcio" });
    const leituras = () => api.mock.calls.filter(c => c[0] === "/api/medicoes/1/notas").length;
    const antes = leituras();
    fireEvent.click(pdf);
    await waitFor(() => expect(leituras()).toBe(antes + 1));
    expect((await screen.findByRole("alert")).textContent).toContain(MOTIVO);
    expect(screen.getByRole("region", { name: "Fatura do consórcio" })).toBe(fatura);     // a mesma, nao outra no lugar
  });

  it("no par, a FRC gerada numa metade relê a da outra: o número sugerido anda junto", async () => {
    let ultima = 21;
    const frc = () => ({ disponivel: true, consorcio: "Consórcio Alfa-Beta", motivo: null, itens: [], nao_lidas: [], sobras: [], bloqueio: null,
      sugerido: ultima + 1, assinada: false, frc: null });
    api.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST") { ultima += 1; return { ...frc(), sugerido: 22, frc: { numero: 22, data_geracao: "2026-10-09", gerada_em: "", gerada_por: null,
        bruto_centavos: 1, liquido_centavos: 1, desatualizada: false } }; }
      return url.endsWith("/frc") ? frc() : NOTAS[url];
    });
    function Pagina() {
      const [versao, setVersao] = useState(0);
      return <PassoNotas metades={PAR} versaoNotas={versao} versaoFrc={0} aoMudarNotas={() => {}} aoMudarFrc={() => setVersao(v => v + 1)} />;
    }
    render(<ProvedorMensagens><Pagina /></ProvedorMensagens>);
    const numeros = () => screen.getAllByLabelText("Número da FRC").map(c => (c as HTMLInputElement).value);
    await waitFor(() => expect(numeros()).toEqual(["22", "22"]));
    fireEvent.click(screen.getAllByRole("button", { name: "Gerar a FRC" })[0]);
    await screen.findByText("FRC nº 22 gerada.");
    await waitFor(() => expect(numeros()[1]).toBe("23"));
  });

  // #996: a resposta do faturamento ao e-mail do espelho aparece no passo Notas, com a nota que ela trouxe
  it("a resposta do faturamento: remetente, “resposta ao espelho”, trecho e a nota lida do PDF (nº, data, valor) ou o motivo", async () => {
    const resposta = { id: 9, medicao_id: 1, remetente: "faturamento@exemplo.com.br", remetente_nome: "Faturamento",
      recebida_em: "2026-09-14T13:00:00Z", assunto: "RES: espelho", trecho: "Segue a nota.", envio_tipo: "espelho",
      anexos: ["NFS 2285.pdf", "scan.pdf"],
      notas: [{ nome: "NFS 2285.pdf", medicao_id: 1, documento_id: 3, nota_id: 5, numero: 2285, emissao: "2026-09-14",
                valor_centavos: 100000, motivo: null },
              { nome: "scan.pdf", medicao_id: 1, documento_id: 4, nota_id: null, numero: null, emissao: null,
                valor_centavos: null, motivo: "o PDF não tem texto" }] };
    const doOrgao = { ...resposta, id: 8, envio_tipo: "planilha", trecho: "Em análise.", anexos: [], notas: [] };
    api.mockImplementation(async (url: string) => url.endsWith("/frc") ? SEM_CONSORCIO
      : url.endsWith("/respostas-orgao") ? [resposta, doOrgao] : NOTAS[url]);
    passo();
    const lista = await screen.findByRole("list", { name: "Resposta do faturamento" });
    expect(screen.getByRole("heading", { name: "Resposta do faturamento" })).toBeTruthy();
    expect(within(lista).getAllByRole("listitem").filter(li => li.parentElement === lista)).toHaveLength(1);   // so' a do faturamento
    expect(lista.textContent).toContain("Segue a nota.");
    expect(lista.textContent).toContain("resposta ao espelho");
    expect(lista.textContent).not.toContain("Em análise.");
    expect(lista.textContent?.replace(/\s/g, " ")).toContain("Nota nº 2285 · 14/09/2026 · R$ 1.000,00");
    expect(lista.textContent).toContain("o PDF não tem texto");
    const [nota] = within(lista).getAllByRole("link", { name: "Baixar" });
    expect(nota.getAttribute("href")).toBe("/api/medicoes/1/documentos/3");
    baixarArquivo.mockResolvedValueOnce("NFS 2285.pdf");
    fireEvent.click(nota);
    expect(nota.textContent).toBe("Baixando…");
    expect(await screen.findByText("Baixado: NFS 2285.pdf")).toBeTruthy();
  });

  // a resposta do faturamento fica acima das notas: chegando depois, empurrava a tabela e a area de envio (ate' 358 px)
  it("as notas e a área de envio aparecem junto com a resposta do faturamento, com as três leituras pedidas de uma vez", async () => {
    let chegar = (_: unknown) => {};
    api.mockImplementation(async (url: string) => url.endsWith("/respostas-orgao") ? new Promise(r => { chegar = r; })
      : url.endsWith("/frc") ? SEM_CONSORCIO : NOTAS[url]);
    passo({ metades: [metade(execucao, "Execução · 27ª Medição")] });
    expect(api.mock.calls.map(c => c[0]).sort()).toEqual(["/api/medicoes/1/frc", "/api/medicoes/1/notas", "/api/medicoes/1/respostas-orgao"]);
    await new Promise(r => setTimeout(r, 30));
    expect(screen.queryByRole("heading", { name: "Notas fiscais" })).toBeNull();
    chegar([]);
    expect(await screen.findByRole("heading", { name: "Notas fiscais" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Notas esperadas: Execução · 27ª Medição" })).toBeTruthy();
    expect(document.querySelectorAll(".k-soltar")).toHaveLength(1);
  });

  // o foco vai a' secao uma vez, assim que ela existe (useRolarAteSecao): dentro do bloco escondido, o navegador nao o aceitava
  it("a seção #notas está à vista desde o primeiro desenho, para o link direto pôr o foco nela", async () => {
    servidor();
    passo();
    const secao = document.getElementById("notas")!;
    expect(secao.closest("[hidden]")).toBeNull();
    expect(secao.textContent).toContain("Carregando as notas…");
    await screen.findByText("1 de 3");
    expect(document.getElementById("notas")).toBe(secao);
    expect(secao.contains(screen.getByRole("heading", { name: "Notas fiscais" }))).toBe(true);
  });

  it("a resposta que demora segura as notas no máximo meio segundo; a que falha, nem isso", async () => {
    api.mockImplementation(async (url: string) => url.endsWith("/respostas-orgao") ? new Promise(() => {})
      : url.endsWith("/frc") ? SEM_CONSORCIO : NOTAS[url]);
    const { unmount } = passo();
    const antes = performance.now();
    expect(await screen.findByRole("heading", { name: "Notas fiscais" }, { timeout: 2000 })).toBeTruthy();
    expect(performance.now() - antes).toBeGreaterThan(400);
    unmount();
    api.mockImplementation(async (url: string) => {
      if (url.endsWith("/respostas-orgao")) throw new Error("fora do ar");
      return url.endsWith("/frc") ? SEM_CONSORCIO : NOTAS[url];
    });
    passo();
    expect(await screen.findByRole("heading", { name: "Notas fiscais" }, { timeout: 400 })).toBeTruthy();
  });

  it("sem resposta do faturamento, o bloco não aparece", async () => {
    api.mockImplementation(async (url: string) => url.endsWith("/frc") ? SEM_CONSORCIO
      : url.endsWith("/respostas-orgao") ? [] : NOTAS[url]);
    passo();
    await screen.findByText("1 de 3");
    expect(screen.queryByRole("list", { name: "Resposta do faturamento" })).toBeNull();
  });
});

// issue #1014: no par, o "Validar" de uma metade nao anuncia o Envio da nota enquanto a nota da outra espera o dela
describe("PassoNotas: o Validar no par", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

  const aValidar = { nota_id: 5, numero: 2285, emissao: "2026-09-14", valor_centavos: 100000, grupo: 1, pela_resposta: true, diferencas: [] };
  const comNota = { esperadas: [esperada("a", 5)], notas: [nota(5)], faltam: 0, pode_declarar: false, a_validar: [aValidar] };
  function validarExecucao(metades: MetadeNotas[]) {
    api.mockImplementation(async (url: string, opts?: { method?: string }) =>
      opts?.method === "POST" ? { validadas: [5], estado: "nota_emitida", faltam: 0 }
        : url.endsWith("/frc") ? SEM_CONSORCIO : url === "/api/medicoes/1/notas" ? comNota : NOTAS[url]);
    passo({ metades });
  }
  const validarNoBloco = async (rotulo: string) =>
    fireEvent.click(await within(await screen.findByRole("region", { name: rotulo })).findByRole("button", { name: "Validar" }));

  it("a nota do reajuste ainda espera: a mensagem diz o que falta, no lugar do Envio da nota", async () => {
    validarExecucao([metade({ ...execucao, estado: "nota_emitida", notas_a_validar: 1 }, "Execução · 27ª Medição"),
      metade({ ...reajuste, estado: "nota_emitida", notas_a_validar: 1 }, "Reajuste da 27ª Medição")]);
    await validarNoBloco("Execução · 27ª Medição");
    expect(await screen.findByText("Falta validar a nota do reajuste.")).toBeTruthy();
    expect(screen.queryByText("A medição segue para o Envio da nota.")).toBeNull();
  });

  it("a outra metade sem nota a validar: a medição segue para o Envio da nota", async () => {
    validarExecucao([metade({ ...execucao, estado: "nota_emitida", notas_a_validar: 1 }, "Execução · 27ª Medição"),
      metade({ ...reajuste, estado: "nota_emitida", notas_a_validar: 0 }, "Reajuste da 27ª Medição")]);
    await validarNoBloco("Execução · 27ª Medição");
    expect(await screen.findByText("A medição segue para o Envio da nota.")).toBeTruthy();
  });
});

describe("Resposta do faturamento no par", () => {
  afterEach(() => { cleanup(); api.mockReset(); });

  it("a resposta ao espelho só do reajuste aparece; a do e-mail que levou os dois, uma vez", async () => {
    const r = (id: number, trecho: string) => ({ id, medicao_id: 1, remetente: "faturamento@exemplo.com.br", remetente_nome: "Faturamento",
      recebida_em: `2026-09-1${id}T13:00:00Z`, assunto: "RES: espelho", trecho, envio_tipo: "espelho", anexos: [], notas: [] });
    api.mockImplementation(async (url: string) => url.endsWith("/frc") ? SEM_CONSORCIO : NOTAS[url]
      ?? (url === "/api/medicoes/1/respostas-orgao" ? [r(1, "Nota da medição.")] : url === "/api/medicoes/2/respostas-orgao" ? [r(2, "Nota do reajuste."), r(1, "Nota da medição.")] : []));
    passo();        // o passo do par, e não o bloco com a lista já pronta
    const lista = await screen.findByRole("list", { name: "Resposta do faturamento" });
    expect(within(lista).getAllByRole("listitem").map(x => /Nota d[ao] [^.]+\./.exec(x.textContent!)![0])).toEqual(["Nota do reajuste.", "Nota da medição."]);
  });

  it("a leitura que falha diz a falha, em vez de sumir com o bloco; Tentar novamente a traz", async () => {
    let caido = true;
    api.mockImplementation(async () => { if (caido) throw new Error("fora do ar"); return []; });
    render(<RespostasDoFaturamento medicaoIds={[1]} />);
    expect(await screen.findByText("Não foi possível ler a resposta do faturamento.")).toBeTruthy();
    caido = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.queryByText("Não foi possível ler a resposta do faturamento.")).toBeNull());
  });
});

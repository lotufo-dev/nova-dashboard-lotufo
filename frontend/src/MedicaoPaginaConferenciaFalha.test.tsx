// issue #384: Tentar novamente e releitura que falha depois de gravar, com o PassoPlanilha e a Analise de verdade
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "./Login";
import MedicaoPagina from "./MedicaoPagina";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));
vi.mock("./Espelho", () => ({ default: () => <div data-espelho="" /> }));
vi.mock("./Frc", () => ({ FrcConsorcio: () => <div /> }));
vi.mock("./Notas", () => ({ Notas: () => <div /> }));

const usuario = { id: 1, nome: "Admin Exemplo", email: "admin@exemplo.com.br", perfil: "admin" } as Usuario;
const MED = { id: 5, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "planilha_enviada",
  valor_protocolado_centavos: 1000000, valor_protocolado_origem: null, valor_atestado_centavos: null,
  valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [], notas: [], documentos: [] };
const V1 = { id: 31, versao: 1, periodo_inicio: "2026-08-01", periodo_fim: "2026-08-31", valor_pedido_centavos: 1234567,
  acumulado_anterior_centavos: 0, motivo: null as string | null, criado_em: "2026-09-01 12:00:00", usuario: "Op" };
const V2 = { ...V1, id: 32, versao: 2, motivo: "Rev01" };
const ENVIO1 = { planilha_id: 31, versao: 1, numero_oficio: null, enviado_em: "2026-09-02", usuario: null, origem: "externo" };
let versoes = [V1];
let envios = [ENVIO1];
const det = () => ({ id: 5, contrato_id: 1, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "planilha_enviada",
  planilha_enviada_em: "2026-09-02", planilha_envio_origem: "externo", planilhas: versoes, planilha_siga: null,
  envio_planilha: { disponivel: versoes.length > 1, motivo: null,
    envios, reserva: null, pecas: [], pecas_do_orgao: [] } });
const PREVIA = { numero_oficio: "CT-301", versao: 2, para: ["protocolo@exemplo.com.br"], copia: [], assunto: "CT-301 - 4a Medicao",
  corpo: "Encaminho para protocolo.", anexos: [{ nome: "o.pdf", tamanho: 1200, sha256: "a".repeat(64) }], total: 1200, limite: 30_000_000, pendencias: [] };
function responder(falhar: (n: number) => boolean) {
  let n = 0;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.endsWith("/cabecalho")) return { obra: "H", orgao: "SES", instrumento: "CT", percentual_lotufo_bp: 10000 };
    if (url === "/api/contratos/1/medicoes") return [MED];
    if (url === "/api/contratos/1/espelho") return { espelhos: [], regra: { situacao: "ativa" } };
    if (url.startsWith("/api/medicoes/andamento")) return [];
    if (url.includes("/planilhas/avisos")) return { avisos: [] };
    if (url === "/api/medicoes/5") { n += 1; if (falhar(n)) throw new Error("rede"); return det(); }
    if (url === "/api/medicoes/5/envio-planilha/previa") return PREVIA;
    if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") return { envio_id: 1 };
    if (url === "/api/contratos/1/protocolos?medicao=5") return { familia: "ses", etapas: [], pecas: [], medicoes: [], protocolos: [] };
    if (url === "/api/notas/a-enviar") return { envios: [], contadores: {} };
    return {};
  });
}

const pagina = () => render(<MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} />);
const abas = () => screen.getByRole("tablist", { name: "Passos da medição" });
const abaEspelhos = () => within(abas()).getByRole("tab", { name: /^Espelhos/ });
const espelhosAbre = () => abaEspelhos().getAttribute("aria-disabled") === null;
const daVez = () => abas().querySelector("[aria-current='step']")?.textContent ?? null;
const FALHA = /Não foi possível conferir a planilha\/carta\./;
/** O aviso da conferencia que falhou, com o seu "Tentar novamente". */
const tentarNovamente = () => {
  const alerta = screen.getByText(FALHA).closest<HTMLElement>("[role='alert']")!;
  return within(alerta).getByRole("button", { name: "Tentar novamente" });
};
/** "Registrar solicitação de revisão" (Analise do orgao) e o formulario dela preenchido. */
async function registrarRevisao() {
  fireEvent.click(await screen.findByRole("button", { name: "Registrar solicitação de revisão" }));
  const form = screen.getByRole("region", { name: "Solicitação de revisão" });
  fireEvent.change(form.querySelector("textarea")!, { target: { value: "Ajuste no item 3" } });
  const [oficio, planilha] = form.querySelectorAll<HTMLInputElement>("input[type='file']");
  fireEvent.change(oficio, { target: { files: [new File(["%PDF-1.4"], "o.pdf", { type: "application/pdf" })] } });
  fireEvent.change(planilha, { target: { files: [new File(["PK"], "p.xlsx")] } });
  fireEvent.click(within(form).getByRole("button", { name: "Registrar revisão" }));
}

// #508: com a planilha/carta enviada a vez e' da Analise; a pagina confere a revisao lendo o detalhe da medicao, e o
// passo 1 confere tambem quando aberto. Os Espelhos antes do boletim so' abrem com a conferencia certa.
describe("Página da medição: falhas na conferência da revisão (passos reais)", () => {
  afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); versoes = [V1]; envios = [ENVIO1]; });

  it("falha na leitura: a tela avisa, Tentar novamente relê e a aba Espelhos abre", async () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    responder(n => n <= 2);      // a do primeiro instante e a que o primeiro desenho tenta de novo
    const { container } = pagina();
    expect(await screen.findByText(FALHA)).toBeTruthy();
    expect(espelhosAbre()).toBe(false);
    fireEvent.click(tentarNovamente());
    await waitFor(() => expect(espelhosAbre()).toBe(true));
    expect(screen.queryByText(FALHA)).toBeNull();
    fireEvent.click(abaEspelhos());
    expect(container.querySelector("[data-espelho]")).not.toBeNull();
  });

  it("revisão registrada na Análise e a releitura falha: a aba Espelhos fecha e a tela avisa que não conseguiu conferir", async () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    responder(n => n >= 2);
    apiForm.mockImplementation(async () => { versoes = [V1, V2]; return { ok: true }; });
    pagina();
    await waitFor(() => expect(espelhosAbre()).toBe(true));
    await registrarRevisao();
    await waitFor(() => expect(apiForm).toHaveBeenCalled());
    expect(apiForm.mock.calls[0][0]).toBe("/api/medicoes/5/planilhas");
    expect(await screen.findByText(FALHA)).toBeTruthy();
    expect(espelhosAbre()).toBe(false);
  });

  it("revisão registrada (releitura certa) devolve a vez ao passo 1; registrado o envio externo, a vez volta à Análise", async () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    responder(() => false);
    apiForm.mockImplementation(async (url: string) => {
      if (url.endsWith("/planilhas")) versoes = [V1, V2];
      else if (url.endsWith("/planilhas/envio-externo")) envios = [ENVIO1, { ...ENVIO1, planilha_id: 32, versao: 2 }];
      return { ok: true };
    });
    const { container } = pagina();
    await waitFor(() => expect(espelhosAbre()).toBe(true));
    await registrarRevisao();
    await waitFor(() => expect(daVez()).toContain("Planilha e carta"));
    expect(espelhosAbre()).toBe(false);
    expect(container.querySelector("[data-espelho]")).toBeNull();
    expect(screen.queryByText(FALHA)).toBeNull();
    // o passo 1 abre sozinho com a versao 2 a registrar
    const form = await screen.findByRole("region", { name: "Registrar envio externo · Versão 2" });
    fireEvent.click(within(form).getByRole("button", { name: "Registrar envio externo · Versão 2" }));
    await waitFor(() => expect(daVez()).toContain("Análise do órgão"));
    await waitFor(() => expect(espelhosAbre()).toBe(true));
  });

  it("revisão enviada pelo sistema e a releitura cai: a tela diz que não conseguiu conferir e oferece Tentar novamente", async () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    versoes = [V1, V2];
    let enviou = false;
    responder(() => enviou);
    api.mockImplementation(((impl) => async (url: string, opts?: RequestInit) => {
      if (url === "/api/medicoes/5/envio-planilha" && opts?.method === "POST") enviou = true;
      return impl(url, opts);
    })(api.getMockImplementation()!));
    const { container } = pagina();
    // a revisao pendente e' a vez do passo 1: e' la' que ela sai
    fireEvent.click(await screen.findByRole("button", { name: "Enviar ao órgão" }));
    expect(container.querySelector("[data-espelho]")).toBeNull();
    const janela = screen.getByRole("dialog", { name: "Enviar a planilha ao órgão" });
    fireEvent.change(within(janela).getByLabelText(/^Nº do ofício/), { target: { value: "301" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Montar o e-mail" }));
    await within(janela).findByLabelText(/^Assunto/);
    fireEvent.click(within(janela).getByRole("button", { name: "Enviar a 4ª medição ao órgão" }));
    expect(await screen.findByText(FALHA)).toBeTruthy();
    expect(tentarNovamente()).toBeTruthy();
    expect(espelhosAbre()).toBe(false);
    expect(container.querySelector("[data-espelho]")).toBeNull();
  });

  it("com a falha na tela, a revisão não se oferece sobre a leitura velha; Tentar novamente relê e limpa a falha", async () => {
    window.history.replaceState(null, "", "/obras/1/medicoes/5");
    let falhando = false;
    responder(() => falhando);
    // a releitura devolve o mesmo (sem revisao pendente)
    apiForm.mockImplementation(async () => { falhando = true; return { ok: true }; });
    pagina();
    await waitFor(() => expect(espelhosAbre()).toBe(true));
    await registrarRevisao();
    expect(await screen.findByText(FALHA)).toBeTruthy();
    expect(espelhosAbre()).toBe(false);
    // a conferencia antiga foi descartada ao gravar (gate Sol, PR #553): sem leitura certa, nada de outra revisao
    expect(screen.queryByRole("button", { name: "Registrar solicitação de revisão" })).toBeNull();
    falhando = false;
    fireEvent.click(tentarNovamente());
    await waitFor(() => expect(screen.queryByText(FALHA)).toBeNull());
    await waitFor(() => expect(espelhosAbre()).toBe(true));
    expect(await screen.findByRole("button", { name: "Registrar solicitação de revisão" })).toBeTruthy();
  });
});

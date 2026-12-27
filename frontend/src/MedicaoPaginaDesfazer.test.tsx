// O Desfazer do registro do envio com a página da medição aberta (docs/adr/0025), com os passos de verdade (Notas e FRC
// falsos): quem voltou à aba do passo para conferir vê o passo voltar com o registro desfeito. O dado é inventado.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import MedicaoPagina from "./MedicaoPagina";
import { ProvedorMensagens } from "./mensagemFlutuante";

let semRede = false;
const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));
vi.mock("./Frc", () => ({ FrcConsorcio: () => <div /> }));
vi.mock("./Notas", () => ({ Notas: () => <div /> }));

const usuario = { id: 1, nome: "Engenharia de Exemplo", email: "engenharia@exemplo.com.br", perfil: "admin" } as Usuario;
const MED = { id: 5, numero: 4, tipo: "execucao", competencia: "2026-08", valor_protocolado_centavos: 1000000, valor_protocolado_origem: null,
  valor_atestado_centavos: null, valor_atestado_origem: null, atestado_em: null, nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [], notas: [], documentos: [] };
const versao = (n: number) => ({ id: 30 + n, versao: n, periodo_inicio: "2026-08-01", periodo_fim: "2026-08-31", valor_pedido_centavos: 1000000,
  acumulado_anterior_centavos: 0, motivo: n > 1 ? "Fiscal pediu" : null, criado_em: "2026-09-01 12:00:00", usuario: "Engenharia de Exemplo" });
const ESPELHO = { id: 7, numero: 4, competencia: "2026-08", versao: 1, situacao: "vigente", criado_em: "2026-09-22 14:00:00", entradas: { medicao: 1000000 },
  periodo_inicio: null, periodo_fim: null, criado_por_nome: "Engenharia de Exemplo", motivo: null, arquivos: [], envio: null,
  saidas: [{ chave: "a", natureza: "medicao", rotulo: "Medição", emissor: "alfa", municipio: "Cáceres", valor: 1000000, mo: 1, material: 1, inss: 1, iss: 1,
    irrf: 1, ibs: null, cbs: null, liquido: 999997 }] };

let estado: string;
let planilhasEnviadas: number[];
let espelhoRegistrado: boolean;
const envioDe = (n: number) => ({ planilha_id: 30 + n, versao: n, numero_oficio: null, enviado_em: "2026-09-02", usuario: null, origem: "externo" });
const pedidos: string[] = [];

beforeEach(() => {
  pedidos.length = 0;
  semRede = false;
  window.history.replaceState(null, "", "/obras/1/medicoes/5");
  api.mockImplementation(async (url: string, opcoes?: RequestInit) => {
    if (opcoes?.method === "POST") pedidos.push(url);
    if (semRede) throw new ApiErro(0, "Sem conexão com o servidor.");
    if (url.endsWith("/cabecalho")) return { obra: "Obra de Exemplo", orgao: "SES", instrumento: "CT", percentual_lotufo_bp: 10000 };
    if (url === "/api/contratos/1/medicoes") return [{ ...MED, estado }];
    if (url === "/api/contratos/1/espelho") {
      const medicoes = [{ id: 5, tipo: "execucao", estado }];
      return { regra: { situacao: "ativa", saidas: 1, entradas: [] }, espelhos: estado.startsWith("espelho") ? [{ ...ESPELHO, medicoes,
        envio_externo: espelhoRegistrado ? { enviado_em: "2026-10-20", observacao: null, registrado_por_nome: "Engenharia de Exemplo" } : null }] : [] };
    }
    if (url === "/api/espelhos/7/envio-externo") { espelhoRegistrado = true; estado = "espelho_enviado"; return { espelho_id: 7, desfaz: true }; }
    if (url === "/api/espelhos/7/envio-externo/desfazer") { espelhoRegistrado = false; estado = "espelho_gerado"; return { ok: true }; }
    if (url === "/api/medicoes/5/planilhas/envio-externo/desfazer") { planilhasEnviadas = [1]; return { ok: true }; }
    if (url.startsWith("/api/medicoes/andamento")) return [];
    if (url === "/api/medicoes/5") return { id: 5, contrato_id: 1, numero: 4, tipo: "execucao", competencia: "2026-08", estado,
      planilha_enviada_em: "2026-09-02", planilha_envio_origem: "externo", planilhas: [versao(1), versao(2)], planilha_siga: null,
      envio_planilha: { disponivel: !planilhasEnviadas.includes(2), motivo: null, envios: planilhasEnviadas.map(envioDe), reserva: null, pecas: [], pecas_do_orgao: [] } };
    if (url === "/api/contratos/1/protocolos") return { familia: "ses", etapas: [], pecas: [], medicoes: [], protocolos: [] };
    if (url === "/api/notas/a-enviar") return { envios: [], contadores: {} };
    return {};
  });
  apiForm.mockImplementation(async () => { planilhasEnviadas = [1, 2]; return { envio_auditoria_id: 90, desfaz: true }; });
});
afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

const abrir = () => render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
const abas = () => screen.getByRole("tablist", { name: "Passos da medição" });
const aba = (nome: RegExp) => within(abas()).getByRole("tab", { name: nome });
const daVez = () => abas().querySelector("[aria-current='step']")?.textContent ?? "";

describe("Desfazer com a página da medição aberta", () => {
  it("no espelho: quem volta à aba e desfaz vê os botões de registrar e de enviar voltarem", async () => {
    estado = "espelho_gerado"; planilhasEnviadas = [1, 2]; espelhoRegistrado = false;
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Registrar envio externo do espelho" })).getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(daVez()).toContain("Notas"));
    fireEvent.click(aba(/^Espelhos/));
    expect(await screen.findByText("Entregue ao faturamento fora do sistema em 20/10/2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(pedidos.at(-1)).toBe("/api/espelhos/7/envio-externo/desfazer");
    await waitFor(() => expect(daVez()).toContain("Espelhos"));
    expect(await screen.findByRole("button", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar ao faturamento" })).toBeTruthy();
    expect(screen.queryByText(/^Entregue ao faturamento/)).toBeNull();
  });

  it("com outra janela aberta, a falha não vira erro dela nem some ao fechá-la: fica no canto, com a segunda chance", async () => {
    estado = "espelho_gerado"; planilhasEnviadas = [1, 2]; espelhoRegistrado = false;
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Registrar envio externo" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Registrar envio externo do espelho" })).getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(daVez()).toContain("Notas"));
    fireEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Cancelar a medição/ }));
    const janela = screen.getByRole("dialog", { name: /^Cancelar a 4ª/ });
    semRede = true;
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    const falha = await screen.findByText(/^Não dá para saber se o registro do envio foi desfeito/);
    expect(falha.closest(".k-toast")).not.toBeNull();
    expect(janela.querySelector(".k-aviso")).toBeNull();          // a recusa da janela é só a do ato dela
    semRede = false;
    fireEvent.click(within(janela).getByRole("button", { name: "Voltar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    await waitFor(() => expect(daVez()).toContain("Espelhos"));
  });

  it("na revisão da planilha: quem volta à aba e desfaz vê a revisão por enviar outra vez", async () => {
    estado = "planilha_enviada"; planilhasEnviadas = [1]; espelhoRegistrado = false;
    abrir();
    const registrar = () => screen.findByRole("button", { name: /^Registrar envio externo/ });
    fireEvent.click(await registrar());
    await waitFor(() => expect(daVez()).toContain("Análise do órgão"));
    fireEvent.click(aba(/^Planilha e carta/));
    await screen.findByRole("heading", { name: "Envios" });
    expect(screen.queryByRole("button", { name: /^Registrar envio externo/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(await screen.findByText("Registro do envio desfeito.")).toBeTruthy();
    expect(pedidos.at(-1)).toBe("/api/medicoes/5/planilhas/envio-externo/desfazer");
    expect(await registrar()).toBeTruthy();
  });
});

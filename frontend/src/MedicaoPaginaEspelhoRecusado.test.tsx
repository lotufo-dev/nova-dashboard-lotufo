// A recusa do espelho na pagina da medicao, com o passo Espelhos de verdade: outra pessoa gerou ou enviou antes
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Usuario } from "./Login";
import MedicaoPagina from "./MedicaoPagina";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));
vi.mock("./Frc", () => ({ FrcConsorcio: () => <div /> }));
vi.mock("./Notas", () => ({ Notas: () => <div>Notas da medição</div> }));

const usuario = { id: 1, nome: "Admin Exemplo", email: "admin@exemplo.com.br", perfil: "admin" } as Usuario;
const MED = { id: 5, numero: 4, tipo: "execucao", competencia: "2026-08", estado: "boletim_recebido",
  valor_protocolado_centavos: 1000000, valor_protocolado_origem: "manual", valor_atestado_centavos: 1000000,
  valor_atestado_origem: "manual", atestado_em: "2026-09-10", nf_emitida_em: null, recebida_em: null, congelada: 0,
  protocolos: [], notas: [], documentos: [] };
const REGRA = { situacao: "ativa", entradas: [{ chave: "medicao", rotulo: "Valor da medição", natureza: "medicao" }], saidas: 1 };
const ESPELHO = { id: 7, numero: 4, competencia: "2026-08", versao: 1, situacao: "vigente", entradas: { medicao: 1000000 },
  periodo_inicio: null, periodo_fim: null, criado_em: "2026-09-12 14:00:00", criado_por_nome: "Engenharia", motivo: null, saidas: [],
  medicoes: [{ id: 5, tipo: "execucao", estado: "espelho_enviado" }], arquivos: [], envio: null };
const PREVIA = { saidas: [], medicoes: [{ tipo: "execucao", valor_centavos: 1000000, existente: "boletim_recebido" }], avisos: [], periodo: "agosto",
  conferido: { medicoes: { execucao: 5 }, valores: { execucao: 1000000 }, espelhos: [] } };
const OQUE = "a versão 1 deste espelho já foi enviada ao faturamento às 10:05. Confira de novo antes de gerar.";

/** O servidor; `depois`: a lista de medicoes que ele passa a dar quando o espelho e' recusado. */
function servidor(depois: () => unknown) {
  let recusou = false;
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    if (url.endsWith("/cabecalho")) return { obra: "Hospital", orgao: "SES", instrumento: "CT 1/2026", percentual_lotufo_bp: 10000 };
    if (url === "/api/contratos/1/medicoes") return recusou ? depois() : [MED];
    if (url === "/api/contratos/1/espelho/previa") return PREVIA;
    if (url === "/api/contratos/1/espelho" && opts?.method === "POST") {
      recusou = true;
      throw new ApiErro(409, `O espelho não foi gerado: ${OQUE}`, { codigo: "CONFERENCIA_MUDOU", medicao_id: 5 });
    }
    if (url === "/api/contratos/1/espelho") return { regra: REGRA, espelhos: recusou ? [ESPELHO] : [] };
    if (url.startsWith("/api/medicoes/andamento")) return [];
    if (url === "/api/contratos/1/protocolos") return { familia: "ses", etapas: [], pecas: [], medicoes: [], protocolos: [] };
    if (url === "/api/notas/a-enviar") return { envios: [], contadores: {} };
    return {};
  });
}
async function gerar() {
  render(<ProvedorMensagens><MedicaoPagina contratoId={1} medicaoId={5} usuario={usuario} origem={null} /></ProvedorMensagens>);
  fireEvent.click(await screen.findByRole("button", { name: "Conferir antes de gerar" }));
  fireEvent.click(await screen.findByRole("button", { name: "Gerar espelho" }));
}

describe("Página da medição: o espelho recusado porque a medição mudou", () => {
  beforeEach(() => window.history.replaceState(null, "", "/obras/1/medicoes/5"));
  afterEach(() => { cleanup(); api.mockReset(); });

  it("o colega gerou e enviou: a página vai para Notas, e a frase vai junto, uma vez só", async () => {
    servidor(() => [{ ...MED, estado: "espelho_enviado" }]);
    await gerar();
    expect(await screen.findByText("Notas da medição")).toBeTruthy();
    const aviso = (await screen.findByText("O espelho não foi gerado.")).closest(".k-toast")!;
    expect(aviso.textContent).toContain(`A${OQUE.slice(1)}`);
    await act(() => new Promise(ok => setTimeout(ok, 1200)));
    expect(screen.getAllByText(/O espelho não foi gerado/)).toHaveLength(1);
  });

  it("a página que não consegue se reler depois da recusa não diz que salvou", async () => {
    servidor(() => { throw new TypeError("Failed to fetch"); });
    await gerar();
    expect(await screen.findByText(/^O espelho não foi gerado: a versão 1/)).toBeTruthy();
    await waitFor(() => expect(api.mock.calls.filter(c => c[0] === "/api/contratos/1/medicoes").length).toBeGreaterThan(1));
    await act(() => new Promise(ok => setTimeout(ok, 50)));
    expect(screen.queryByText(/Salvo, mas/)).toBeNull();
    expect(screen.getAllByText(/O espelho não foi gerado/)).toHaveLength(1);
  });
});

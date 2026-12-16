import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PedidoDaResposta } from "./RespostaAoPedido";
import type { RespostaOrgao } from "./respostasOrgao";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({})), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

const base: RespostaOrgao = {
  id: 7, medicao_id: 3, remetente: "fiscal@orgao-a.exemplo.com.br", remetente_nome: "Fiscal do contrato",
  recebida_em: "2026-11-10T14:00:00Z", assunto: "RES: Nota fiscal", trecho: "Falta a CNO.", anexos: [],
  envio_tipo: "protocolo", classificacao: "pediu_documento", pedido_aberto: true, responde_pelo_sistema: true, atendimento: null,
};

describe("Pedido do órgão no cartão da resposta (#1017)", () => {
  beforeEach(() => { api.mockReset(); api.mockResolvedValue({}); });
  afterEach(cleanup);

  it("pedido de documento aberto na conversa da nota: os dois atos", () => {
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={() => {}} />);
    expect(screen.getByRole("button", { name: "Responder com documento" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Respondi por fora" })).toBeTruthy();
  });

  it("pedido que não se responde pelo sistema: só o Respondi por fora", () => {
    render(<PedidoDaResposta r={{ ...base, responde_pelo_sistema: false }} medicaoId={3} aoMudar={() => {}} />);
    expect(screen.queryByRole("button", { name: "Responder com documento" })).toBeNull();
    expect(screen.getByRole("button", { name: "Respondi por fora" })).toBeTruthy();
  });

  it("quem só consulta não vê ato; sem pedido, nada aparece", () => {
    const { container, rerender } = render(<PedidoDaResposta r={base} medicaoId={3} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<PedidoDaResposta r={{ ...base, classificacao: "aprovou", pedido_aberto: false }} medicaoId={3} aoMudar={() => {}} />);
    expect(container.textContent).toBe("");
  });

  it("Respondi por fora grava o dia e avisa a tela", async () => {
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Respondi por fora" }));
    fireEvent.change(screen.getByLabelText(/Dia da resposta/), { target: { value: "2026-11-11" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/respondi-por-fora",
      { method: "POST", body: JSON.stringify({ dia: "2026-11-11" }) });
  });

  it("fechado: diz como e oferece Reabrir", async () => {
    const aoMudar = vi.fn();
    render(<PedidoDaResposta r={{ ...base, pedido_aberto: false, responde_pelo_sistema: false,
      atendimento: { como: "outlook", em: "2026-11-11T12:00:00+00:00", por: "engenharia@lotufo.com" } }} medicaoId={3} aoMudar={aoMudar} />);
    expect(screen.getByText(/Atendido por e-mail enviado pelo Outlook em/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reabrir" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/reabrir", { method: "POST" });
  });

  it("Responder com documento: escolhe da obra, monta e envia na conversa", async () => {
    const aoMudar = vi.fn();
    api.mockImplementation(async (...a: unknown[]) => {
      const url = a[0] as string;
      if (url.endsWith("/resposta")) {
        if ((a[1] as { method?: string } | undefined)?.method === "POST") return { envio_id: 1, na_conversa: true };
        return { recusa: null, arquivos: [], reserva: null, documentos_da_obra: [
          { chave: "cno", grupo: "Obra", nome: "Comprovante do CNO - Obra.pdf", detalhe: null, tamanho: 2048 }] };
      }
      if (url.endsWith("/resposta/previa")) return {
        para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], assunto: "RE: Nota fiscal", corpo: "Encaminho o documento.",
        total: 2048, limite: 25 * 1024 * 1024, pendencias: [], resposta: { assunto: "Nota fiscal", enviado_em: "2026-11-09T10:00:00+00:00" },
        anexos: [{ nome: "Comprovante do CNO - Obra.pdf", tamanho: 2048, sha256: "a".repeat(64), origem: "obra" }] };
      return [];
    });
    render(<PedidoDaResposta r={base} medicaoId={3} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Responder com documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Comprovante do CNO/ }));
    fireEvent.click(screen.getByRole("button", { name: "Montar o e-mail" }));
    await screen.findByText(/Em resposta a Nota fiscal/);
    expect(api).toHaveBeenCalledWith("/api/medicoes/3/respostas-orgao/7/resposta/previa",
      { method: "POST", body: JSON.stringify({ documentos: ["cno"] }) });
    fireEvent.click(screen.getByRole("button", { name: "Enviar resposta" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    const envio = api.mock.calls.find(c => c[0] === "/api/medicoes/3/respostas-orgao/7/resposta" && (c[1] as { method?: string })?.method === "POST");
    expect(envio).toBeTruthy();
    const corpo = JSON.parse((envio![1] as { body: string }).body);
    expect(corpo.documentos).toEqual(["cno"]);
    expect(corpo.anexos_previa).toEqual([{ nome: "Comprovante do CNO - Obra.pdf", tamanho: 2048, sha256: "a".repeat(64) }]);
  });
});

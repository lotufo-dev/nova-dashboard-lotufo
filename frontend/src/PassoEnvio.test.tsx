import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import type { Medicao } from "./Medicoes";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { EnvioFeito, enviosDoGrupo } from "./PassoEnvio";
import type { ProtocoloDet } from "./Protocolo";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// Envio da nota feito (prototipo aprovado em 03/12/2026): os envios da medicao, o processo no orgao com Salvar e
// "Registrar novo envio externo" (o reprotocolo). Onde o orgao junta medicao e reajuste o processo e' um so'.
const reg = (id: number, data: string, extra: Record<string, unknown> = {}) =>
  ({ id, data, numero_oficio: null, numero_processo: null, origem: "manual", protocolo_id: null, ...extra });
const med = (extra: Record<string, unknown> = {}) => ({ id: 5, numero: 16, tipo: "execucao", estado: "protocolada",
  protocolos: [reg(9, "2026-11-14", { protocolo_id: 31 })], notas: [], ...extra }) as unknown as Medicao;
const REAJUSTE = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14", { protocolo_id: 31 })] });
const PROTOCOLO = { id: 31, situacao: "enviado", medicoes: [{ id: 5 }, { id: 6 }], criado_em: "2026-11-13 10:00:00",
  enviado_em: "2026-11-14 09:30:00", enviado_por: "Operação", numero_orgao: "PROC-0001" } as unknown as ProtocoloDet;

type Props = Partial<React.ComponentProps<typeof EnvioFeito>>;
function montar(props: Props = {}) {
  const aoMudar = vi.fn();
  const m = props.m ?? med();
  render(<ProvedorMensagens>
    <EnvioFeito m={m} grupo={[m]} junta={false} contratoId={20} protocolos={[PROTOCOLO]} podeEditar aoMudar={aoMudar} {...props} />
  </ProvedorMensagens>);
  return { aoMudar };
}
const textos = () => [...document.querySelectorAll("p.k-texto")].map(p => (p.textContent ?? "").replace(/\s+/g, " ").trim());

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

describe("Envio da nota feito", () => {
  it("o envio pelo sistema diz quando e por quem; o externo, com o ofício e a observação, ganha o selo Externo", () => {
    const m = med({ protocolos: [reg(9, "2026-11-14", { protocolo_id: 31 }), reg(11, "2026-11-20", { numero_oficio: "362/2026" })],
      envio_externo_em: "2026-11-20 16:00:00", envio_externo_obs: "Protocolada no balcão do órgão" });
    montar({ m, grupo: [m] });
    expect(screen.getByText("Feito em 14/11/2026")).toBeTruthy();
    expect(textos()).toEqual(expect.arrayContaining([
      "Enviada em 14/11/2026 · pelo sistema por Operação",
      "Envio externo registrado em 20/11/2026 · ofício 362/2026 · Protocolada no balcão do órgão Externo",
    ]));
  });

  it("o par registrado fora de uma vez só aparece uma vez", () => {
    const a = med({ protocolos: [reg(9, "2026-11-14")] });
    const b = med({ id: 6, tipo: "reajuste", protocolos: [reg(10, "2026-11-14")] });
    expect(enviosDoGrupo([a, b], [])).toHaveLength(1);
  });

  it("Salvar grava o processo (aceita o link do SIGA) e a página lê de novo", async () => {
    api.mockResolvedValue({ ok: true });
    const { aoMudar } = montar({ comSiga: true });
    const campo = screen.getByLabelText("Processo ou link do SIGA") as HTMLInputElement;
    expect(campo.value).toBe("PROC-0001");
    fireEvent.change(campo, { target: { value: "https://siga.exemplo.com.br/processo/1" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
    expect(api).toHaveBeenCalledWith("/api/notas/5/numero-orgao",
      { method: "POST", body: JSON.stringify({ numero: "https://siga.exemplo.com.br/processo/1" }) });
    // #1006: a confirmacao fica no proprio botao (o visto e "Salvo") e a regiao viva a anuncia
    expect(screen.getByRole("button", { name: "Salvo" }).querySelector(".k-botao__visto")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Processo salvo.");
  });

  it("vazio, Salvar diz o que falta e não grava", () => {
    montar({ protocolos: [{ ...PROTOCOLO, numero_orgao: null } as ProtocoloDet] });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(screen.getByText("Informe o nº do processo no órgão.")).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it("órgão que junta medição e reajuste: um campo só, gravado nas duas; falha na segunda diz o que já ficou", async () => {
    api.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new ApiErro(500, "Falha ao gravar"));
    const m = med();
    const { aoMudar } = montar({ m, grupo: [m, REAJUSTE], junta: true });
    expect(screen.getAllByRole("button", { name: "Salvar" })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Nº do processo no órgão"), { target: { value: "PROC-0002" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("O processo já ficou na 16ª Medição");
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/notas/5/numero-orgao", "/api/notas/6/numero-orgao"]);
    expect(aoMudar).toHaveBeenCalled();
  });

  it("órgão que separa: um campo por medição, cada um dizendo de qual", () => {
    const m = med();
    montar({ m, grupo: [m, REAJUSTE], junta: false });
    expect(screen.getByLabelText("Nº do processo no órgão · 16ª Medição")).toBeTruthy();
    expect(screen.getByLabelText("Nº do processo no órgão · Reajuste da 16ª Medição")).toBeTruthy();
  });

  it("“Registrar novo envio externo” abre a janela do reprotocolo", () => {
    api.mockResolvedValue({ itens: [] });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Registrar novo envio externo" }));
    expect(screen.getByRole("dialog", { name: "Registrar envio externo" })).toBeTruthy();
    expect(screen.getByText("16ª Medição · reprotocolo")).toBeTruthy();
  });

  it("quem só consulta lê o processo, sem campo, sem Salvar e sem registrar", () => {
    montar({ podeEditar: false });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(textos()).toContain("PROC-0001");
  });
});

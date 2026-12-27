import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro, SESSAO_EXPIRADA_GRAVACAO, SESSAO_EXPIRADA_LEITURA } from "./api";
import { EtapaEnvio, useEnvios } from "./EtapaEnvio";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { Cabecalho } from "./obraDados";
import ObraPrazos from "./ObraPrazos";
import CartoesDoReajuste, { useReajuste } from "./Reajuste";

const Reajuste = (p: { contratoId: number; podeEditar: boolean }) => <CartoesDoReajuste {...p} leitura={useReajuste(p.contratoId)} />;

// O que a pessoa escreveu fica na tela quando o ato falha e a leitura seguinte tambem (docs/adr/0022): a sessao que acabou, a
// rede que caiu e o servidor que reinicia no meio do envio.

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));
afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); });

const pleito = (tipo: "reajuste" | "prazo") => ({ id: 10, tipo, rotulo: tipo === "reajuste" ? "Pleito de reajuste" : "Pedido de prorrogação",
  origem: "sistema", data_base_mes: "2024-06", ciclo: 2026, numero_oficio: "CT-122-EX-2026", dias: 30, justificativa: null, situacao: "rascunho",
  corpo_carta: null, corpo_padrao: "Texto padrão.", montado_paginas: null, assinado_arquivo: null, nome_documento: null, conferencia: null,
  pendencias: [], envio_justificativa: null, anexos: [], exigidos: [], reemite_pleito_id: null, reemissao: null, anterior: null, reemissoes: [],
  reemissoes_possiveis: [], enviado_em: null, criado_em: "2026-12-01 12:00:00" });

type Falha = "sessao" | "rede" | "servidor";
const CASOS: [string, Falha][] = [["a sessão acabou", "sessao"], ["a rede caiu", "rede"], ["o servidor reiniciou", "servidor"]];
const erroDe = (f: Falha, grava: boolean) => f === "rede" ? new ApiErro(0, "Sem conexão com o servidor.")
  : f === "servidor" ? new ApiErro(502, "Servidor indisponível — tente novamente em instantes.")
    : new ApiErro(401, grava ? SESSAO_EXPIRADA_GRAVACAO : SESSAO_EXPIRADA_LEITURA);

/** `cai`: a partir daqui todo pedido (gravacao e leitura) falha; null de novo, o servidor voltou. */
function servidor(leituras: (url: string) => unknown) {
  const estado: { cai: Falha | null; leiturasFalhas: number } = { cai: null, leiturasFalhas: 0 };
  api.mockImplementation(async (url: string, opts?: RequestInit) => {
    const grava = (opts?.method ?? "GET") !== "GET";
    if (estado.cai) { if (!grava) estado.leiturasFalhas += 1; throw erroDe(estado.cai, grava); }
    return leituras(url);
  });
  return estado;
}

const DIGITADO = "Carta escrita pela pessoa.";
const campoDaCarta = () => [...document.querySelectorAll("textarea")].find(t => t.value === "Texto padrão." || t.value === DIGITADO);
async function montarCartaCom(e: ReturnType<typeof servidor>, falha: Falha, tela: ReactElement) {
  render(tela);
  await waitFor(() => expect(campoDaCarta()).toBeTruthy());
  fireEvent.change(campoDaCarta()!, { target: { value: DIGITADO } });
  e.cai = falha;
  fireEvent.click(screen.getByRole("button", { name: "Montar carta" }));
  await screen.findAllByText(falha === "rede" ? /Sem conexão com o servidor\.$/ : erroDe(falha, true).message);
  // so' o servidor que respondeu com erro pode ter deixado um envio retido: ai' a tela se le de novo. Sem resposta, so' se
  // pergunta se o pedido entrou: a releitura falharia junto
  if (falha === "servidor") await waitFor(() => expect(e.leiturasFalhas).toBeGreaterThan(0));
  await new Promise(ok => setTimeout(ok, 20));
  if (falha === "sessao") expect(e.leiturasFalhas).toBe(0);
  if (falha !== "servidor") expect(screen.queryByText(/Não foi possível atualizar/)).toBeNull();
  expect(campoDaCarta()?.value).toBe(DIGITADO);
}

/** O que esta' na tela e' o de antes: a mensagem diz e oferece ler de novo, sem tirar o texto. */
async function lerDeNovo(e: ReturnType<typeof servidor>, titulo: string) {
  const aviso = (await screen.findByText(titulo)).closest(".k-toast") as HTMLElement;
  e.cai = null;
  fireEvent.click(within(aviso).getByRole("button", { name: "Tentar novamente" }));
  await waitFor(() => expect(screen.queryByText(titulo)).toBeNull());
  expect(campoDaCarta()?.value).toBe(DIGITADO);
}

describe("O texto digitado fica depois do erro", () => {
  it.each(CASOS)("carta do pleito de reajuste: %s", async (_, falha) => {
    const e = servidor(url => url.endsWith("/reajuste")
      ? { ciclos: [{ data_base_mes: "2024-06", indice: "INCC-DI", ciclo: 2026, aniversario: "2026-06-01", situacao: "pleito_pendente", dias: 1, pleito: { id: 10 }, apostilamento: null }], pleitos: [pleito("reajuste")] }
      : url.endsWith("/cadastro") ? { instrumentos: [] } : {});
    await montarCartaCom(e, falha, <ProvedorMensagens><Reajuste contratoId={7} podeEditar /></ProvedorMensagens>);
    if (falha === "servidor") await lerDeNovo(e, "Não foi possível atualizar o reajuste");
  });

  it.each(CASOS)("carta do pedido de prazo: %s", async (_, falha) => {
    const SIT = { execucao_fim: "2026-11-30", dias_execucao: -16, vigencia_fim: "2027-06-30", dias_vigencia: 196, vigencia_automatica: false,
      folga: { exigida: null, real: null, quebrada: false }, paralisacao: null, pedido: null, endosso: null, encerramento: null, instrumentos: [] };
    const CAB = { id: 7, obra: "001/2026 · Obra de Exemplo", execucao_fim: "2026-11-30", dias_execucao: -16, vigencia_fim: "2027-06-30", dias_vigencia: 196, status: "ativo" } as Cabecalho;
    const e = servidor(url => url.endsWith("/prazos") ? { situacao: SIT, historico: "", pleitos: [pleito("prazo")] }
      : url.endsWith("/reajuste") ? { ciclos: [], pleitos: [] } : url.endsWith("/cadastro") ? { instrumentos: [] } : {});
    await montarCartaCom(e, falha, (
      <ProvedorMensagens>
        <ObraPrazos c={CAB} ficha={null} contratoId={7} podeEditar versao={0} aoMudar={() => {}} hoje="2026-12-16" ir={() => {}} />
      </ProvedorMensagens>));
    if (falha === "servidor") await lerDeNovo(e, "Não foi possível atualizar os prazos");
  });

  it.each(CASOS)("e-mail da nota: %s", async (_, falha) => {
    const ENVIO = { chave: "c1:m10", contrato_id: 1, obra: "Obra Própria", orgao: "SINFRA", familia: "sinfra", grupo: "SINFRA", a_pedido: false,
      medicao_ids: [10], descricao: "12ª medição", valor_centavos: 100, emitida_em: "2026-11-20", dias: 2, situacao: "pronto", aviso: null, protocolo_id: 7,
      notas: [{ numero: "2318", natureza: "execucao", municipio: "Cidade de Exemplo", valor_centavos: 100 }],
      itens: [{ chave: "notas", rotulo: "Nota fiscal (1)", estado: "ok", sem_pdf: [] }] };
    const DET = { envio: ENVIO, situacao_protocolo: "rascunho", previa: { para: ["protocolo@exemplo.com.br"], copia: [], assunto: "Nota fiscal 2318", corpo: "Prezados,",
      anexos: [{ nome: "NFS 2318.pdf", tamanho: 1000, origem: "nota" }], links: [] }, bloqueio: null, pendencias: [], exige_justificativa: false, extras: [] };
    const e = servidor(url => url === "/api/notas/a-enviar" ? { envios: [ENVIO] } : url === "/api/notas/envio/7" ? DET
      : url === "/api/correio/remetente" ? { remetente: "engenharia@exemplo.com.br" } : url === "/api/documentos" ? { empresas: [] }
      : url.startsWith("/api/contratos/1/checklist") ? { itens: [] } : []);
    function Pagina() {
      const envios = useEnvios([10]);
      return <EtapaEnvio medicaoId={10} envios={envios.envios} erro={envios.erro} recarregarEnvios={envios.carregar} podeEditar versaoDocs={0}
        aoAnexarItem={() => {}} aoMudar={() => void envios.carregar()} pronta={null} aoSemAOutra={() => {}} />;
    }
    render(<Pagina />);
    const assunto = () => screen.queryByLabelText(/Assunto/) as HTMLInputElement | null;
    await waitFor(() => expect(assunto()).toBeTruthy());
    fireEvent.change(assunto()!, { target: { value: "Assunto que a pessoa escreveu" } });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar a nota" }));
    e.cai = falha;
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Enviar a nota" }));
    // sem a resposta, o e-mail pode ter saido: a frase diz isso, e nao so' que a rede caiu
    const motivo = falha === "rede" ? /o e-mail pode ter saído\. Confira a caixa de Enviados/ : erroDe(falha, true).message;
    expect(await within(screen.getByRole("dialog")).findByText(motivo, {}, { timeout: 8000 })).toBeTruthy();
    if (falha === "servidor") await screen.findByText("Não foi possível atualizar o envio.");
    await new Promise(ok => setTimeout(ok, 20));
    expect(assunto()?.value).toBe("Assunto que a pessoa escreveu");
    e.cai = null;
    if (falha !== "servidor") { expect(screen.queryByText("Não foi possível atualizar o envio.")).toBeNull(); return; }
    fireEvent.click(within(screen.getByText("Não foi possível atualizar o envio.").closest(".k-falha") as HTMLElement).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.queryByText("Não foi possível atualizar o envio.")).toBeNull());
    expect(assunto()?.value).toBe("Assunto que a pessoa escreveu");
  }, 12_000);
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { SEM_RESPOSTA_DO_ENVIO } from "./arquivosKit";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { AINDA_NAO, JA_ENTROU, mesmoArquivo, mesmoOficio, mesmoTexto, MS_PERGUNTA, NAO_ENTROU, NEGATIVAS, usePedidoConferido } from "./pedidoConferido";

// O pedido cuja resposta se perde, por um formulario de mentira: o servidor guarda o que recebeu, e o teste diz quando a rede cai.

const QUEDA = "Sem conexão com o servidor.";
const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** `perde`: o proximo pedido grava, e a resposta nao chega; `fora`: o servidor nao responde a ninguem. */
const servidor = { gravados: [] as string[], perde: false, fora: false, recusa: null as ApiErro | null, sessao: true };
const semServidor = () => { if (servidor.fora) throw new ApiErro(0, QUEDA); if (!servidor.sessao) throw new ApiErro(401, "Sessão expirada: entre novamente para continuar."); };
const pedido = vi.fn(async (data: string) => {
  semServidor();
  if (servidor.recusa) throw servidor.recusa;
  servidor.gravados.push(data);
  if (servidor.perde) { servidor.perde = false; servidor.fora = true; throw new ApiErro(0, QUEDA); }
  return data;
});

beforeEach(() => { vi.useFakeTimers(); Object.assign(servidor, { gravados: [], perde: false, fora: false, recusa: null, sessao: true }); pedido.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

/** A carta enviada no dia `data`. `desatento`: a pergunta da tela nao compara o dia. */
function Carta({ desatento, aoGravar = () => {} }: { desatento?: boolean; aoGravar?: (data: string, aberto: boolean) => void }) {
  const [data, setData] = useState("16/12"), [erro, setErro] = useState(""), [aberta, setAberta] = useState(true), [gravada, setGravada] = useState("");
  const conferir = usePedidoConferido();
  const registrar = () => conferir(() => pedido(data), async () => { semServidor(); return desatento ? servidor.gravados[0] : servidor.gravados.find(x => x === data); }, {
    leva: data, formulario: true, dizer: setErro,
    feito: (r, aberto) => { setGravada(r); aoGravar(r, aberto); if (aberto) setAberta(false); },
    recado: () => ({ naoDeu: "Não foi possível registrar a carta", se: "se a carta foi registrada", onde: "Obra Exemplo" }),
  }).catch((e: Error) => setErro(e.message));
  return (
    <>
      {aberta && (
        <form onSubmit={ev => ev.preventDefault()}>
          <p>Carta de prorrogação</p>
          <button type="button">Tirar o arquivo</button>
          <input aria-label="Data" value={data} onChange={ev => setData(ev.target.value)} />
          <button type="button" onClick={() => { setErro(""); void registrar(); }}>Registrar</button>
          <button type="button" onClick={() => setAberta(false)}>Cancelar</button>
          <p data-testid="erro">{erro}</p>
        </form>
      )}
      <p data-testid="gravada">{gravada}</p>
      <button type="button">Outro cartão</button>
    </>
  );
}
const abrir = (props: Parameters<typeof Carta>[0] = {}) => render(<ProvedorMensagens><Carta {...props} /></ProvedorMensagens>);
const registrar = async () => { const b = screen.getByRole("button", { name: "Registrar" }); b.focus(); fireEvent.click(b); await passar(0); };
const corrigir = (data: string) => fireEvent.change(screen.getByLabelText("Data"), { target: { value: data } });
const erro = () => screen.queryByTestId("erro")?.textContent;
const gravada = () => screen.getByTestId("gravada").textContent;
const mensagem = () => [...document.querySelectorAll(".k-toast")].map(m => [".k-toast__titulo", ".k-toast__texto"].map(c => m.querySelector(c)?.textContent));

describe("a resposta que se perde", () => {
  it("com o servidor respondendo, ele diz na hora que entrou: o ato termina como se a resposta tivesse chegado", async () => {
    pedido.mockImplementationOnce(async d => { servidor.gravados.push(d); throw new ApiErro(0, QUEDA); });
    abrir();
    await registrar();
    expect(gravada()).toBe("16/12");
    expect(erro()).toBeUndefined();
  });

  it("com ele fora, a tela diz que não sabe, pergunta até ele voltar, e então termina sozinha", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    expect(erro()).toBe(`Não foi possível confirmar se a carta foi registrada. ${QUEDA}`);
    await passar(4 * MS_PERGUNTA);
    expect(gravada()).toBe("");
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect([gravada(), erro()]).toEqual(["16/12", undefined]);
    expect(servidor.gravados).toHaveLength(1);
  });

  it("não entrou: só depois de o servidor dizer isso várias vezes a tela afirma que nada foi feito", async () => {
    servidor.fora = true;
    abrir();
    await registrar();
    servidor.fora = false;
    await passar((NEGATIVAS - 1) * MS_PERGUNTA);
    expect(erro()).toContain("Não foi possível confirmar");
    await passar(MS_PERGUNTA);
    expect(erro()).toBe(NAO_ENTROU);
  });

  it("o arquivo que chegou inteiro: a tela não diz que nada foi feito, porque o servidor pode ainda estar lendo", async () => {
    pedido.mockImplementationOnce(async () => { throw new ApiErro(0, SEM_RESPOSTA_DO_ENVIO, { entregue: true }); });
    abrir();
    await registrar();
    expect(erro()).toBe(SEM_RESPOSTA_DO_ENVIO);
    await passar(NEGATIVAS * MS_PERGUNTA);
    expect(erro()).toBe(AINDA_NAO);
    servidor.gravados.push("16/12");
    await passar(2 * MS_PERGUNTA);
    expect(gravada()).toBe("16/12");
  });

  it("e quem já saiu da tela lê que é para conferir", async () => {
    pedido.mockImplementationOnce(async () => { throw new ApiErro(0, SEM_RESPOSTA_DO_ENVIO, { entregue: true }); });
    const { rerender } = abrir();
    await registrar();
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    await passar(NEGATIVAS * MS_PERGUNTA);
    expect(mensagem()).toEqual([["Confira se a carta foi registrada", expect.stringContaining("Obra Exemplo")]]);
  });

  it("o que o servidor ainda gravava quando a tela já tinha dito que não: ela se corrige", async () => {
    servidor.fora = true;
    abrir();
    await registrar();
    servidor.fora = false;
    await passar(NEGATIVAS * MS_PERGUNTA);
    servidor.gravados.push("16/12");
    await passar(3 * MS_PERGUNTA);
    expect(gravada()).toBe("16/12");
  });

  it("clicar de novo com o mesmo conteúdo pergunta antes de gravar; sem resposta, nada se grava e a dúvida fica", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    await registrar();
    expect(pedido).toHaveBeenCalledTimes(1);
    expect(erro()).toContain("Não foi possível confirmar");
    servidor.fora = false;
    await registrar();
    expect(pedido).toHaveBeenCalledTimes(1);
    expect(gravada()).toBe("16/12");
  });

  it("a sessão que vence no meio não apaga a dúvida", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    Object.assign(servidor, { fora: false, sessao: false });
    await registrar();
    expect(erro()).toBe("Sessão expirada: entre novamente para continuar.");
    servidor.sessao = true;
    await registrar();
    expect(gravada()).toBe("16/12");
    expect(servidor.gravados).toEqual(["16/12"]);
  });

  it("a recusa que o servidor respondeu na primeira tentativa é recusa: ninguém pergunta se entrou", async () => {
    servidor.recusa = new ApiErro(422, "Data futura");
    servidor.gravados = ["16/12"];
    abrir();
    await registrar();
    expect([erro(), gravada()]).toEqual(["Data futura", ""]);
  });
});

describe("a correção depois da resposta que se perdeu", () => {
  it("corrigida ainda sem rede, e as duas entraram: a tela diz que a primeira também ficou", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    corrigir("17/12");
    await registrar();                                      // ainda sem rede
    servidor.fora = false;
    await registrar();
    expect([gravada(), servidor.gravados]).toEqual(["17/12", ["16/12", "17/12"]]);
    expect(mensagem()).toEqual([["A tentativa anterior também foi registrada", expect.stringContaining("Obra Exemplo. Ficaram as duas")]]);
  });

  it("e só a correção entrou: nada a dizer da primeira", async () => {
    servidor.fora = true;
    abrir();
    await registrar();
    corrigir("17/12");
    servidor.fora = false;
    await registrar();
    expect([gravada(), mensagem()]).toEqual(["17/12", []]);
  });

  it("vai de verdade para o servidor, em vez de valer o que entrou antes", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    servidor.fora = false;
    corrigir("12/12");
    await registrar();
    expect(servidor.gravados).toEqual(["16/12", "12/12"]);
    expect(gravada()).toBe("12/12");
  });

  it("recusada, a tela diz o motivo e que a primeira entrou; ao fechar, a página lê o que ficou", async () => {
    const aoGravar = vi.fn();
    servidor.perde = true;
    abrir({ aoGravar });
    await registrar();
    Object.assign(servidor, { fora: false, recusa: new ApiErro(409, "Já há uma carta neste dia") });
    corrigir("12/12");
    await registrar();
    expect(erro()).toBe(`Já há uma carta neste dia. ${JA_ENTROU}`);
    await passar(5 * MS_PERGUNTA);
    expect(aoGravar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await passar(MS_PERGUNTA);
    expect(aoGravar.mock.calls).toEqual([["16/12", false]]);
  });

  it("também sem resposta, e só a primeira tinha entrado: a tela diz isso, e não que nada foi feito", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    corrigir("12/12");
    await registrar();                                               // esta nem chegou ao servidor
    servidor.fora = false;
    await passar(NEGATIVAS * MS_PERGUNTA);
    expect(erro()).toBe(JA_ENTROU);
    expect(gravada()).toBe("");
  });

  it("a pergunta que não compara tudo não confirma a correção: o mesmo registro responde pelas duas", async () => {
    servidor.perde = true;
    abrir({ desatento: true });
    await registrar();
    Object.assign(servidor, { fora: false, recusa: new ApiErro(409, "Já há uma carta neste dia") });
    corrigir("12/12");
    await registrar();
    expect(gravada()).toBe("");
    expect(erro()).toBe(`Já há uma carta neste dia. ${JA_ENTROU}`);
  });

  it("quem já corrige quando o servidor volta não perde o que escreve; o clique fora do formulário não conta", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    corrigir("12/12");
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect(erro()).toBe(JA_ENTROU);
    expect((screen.getByLabelText("Data") as HTMLInputElement).value).toBe("12/12");
    corrigir("16/12");                                               // voltou ao que tinha mandado
    await registrar();
    expect(gravada()).toBe("16/12");
    expect(servidor.gravados).toHaveLength(1);
    cleanup();

    Object.assign(servidor, { gravados: [], perde: true });
    abrir();
    await registrar();
    fireEvent.click(screen.getByRole("button", { name: "Outro cartão" }));
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect(gravada()).toBe("16/12");
  });

  it.each([["o texto", () => screen.getByText("Carta de prorrogação")], ["o campo, sem mudar nada", () => screen.getByLabelText("Data")]])(
    "clicar n%s do formulário não é corrigir: com o servidor de volta, ele se fecha como sempre", async (_onde, alvo) => {
      servidor.perde = true;
      abrir();
      await registrar();
      fireEvent.click(alvo());
      servidor.fora = false;
      await passar(MS_PERGUNTA);
      expect(gravada()).toBe("16/12");
      expect(erro()).toBeUndefined();
    });

  it("o botão do formulário que troca o que vai (o X do arquivo) é corrigir", async () => {
    servidor.perde = true;
    abrir();
    await registrar();
    fireEvent.click(screen.getByRole("button", { name: "Tirar o arquivo" }));
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect(erro()).toBe(JA_ENTROU);
  });
});

describe("quem já saiu da tela", () => {
  const sair = async (acao: () => Promise<void>) => {
    const { rerender } = abrir();
    await acao();
    rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
  };

  it("lê que é para conferir, e a mensagem sai quando se sabe que entrou", async () => {
    let caiu!: () => void;
    pedido.mockImplementationOnce(d => new Promise((_ok, e) => { caiu = () => { servidor.gravados.push(d); servidor.fora = true; e(new ApiErro(0, QUEDA)); }; }));
    await sair(registrar);
    await act(async () => caiu());
    expect(mensagem()).toEqual([["Confira se a carta foi registrada", "Obra Exemplo. A resposta do servidor não chegou."]]);
    servidor.fora = false;
    await passar(MS_PERGUNTA);
    expect(mensagem()).toEqual([]);
  });

  it("e a mensagem passa a dizer que não deu, quando se sabe que não entrou", async () => {
    let caiu!: () => void;
    pedido.mockImplementationOnce(() => new Promise((_ok, e) => { caiu = () => e(new ApiErro(0, QUEDA)); }));
    await sair(registrar);
    await act(async () => caiu());
    await passar(NEGATIVAS * MS_PERGUNTA);
    expect(mensagem()).toEqual([["Não foi possível registrar a carta", `Obra Exemplo. ${NAO_ENTROU}`]]);
  });
});

describe("o que o servidor guarda é o que se mandou?", () => {
  it.each([["301", "CT-301-LT-2026", true], ["CT 301/2026", "CT-301-LT-2026", true], ["048", "CARTA-048-2026", true], ["301/2025", "CT-301-LT-2026", false],
    ["310", "CT-301-LT-2026", false], ["", null, true], ["301", null, false], ["", "CT-301-LT-2026", false]])("o ofício %s e o %s", (digitado, canonico, igual) => {
    expect(mesmoOficio(digitado, canonico)).toBe(igual);
  });

  it("o texto, sem as pontas e com a quebra de linha do formulário com arquivo", () => {
    expect(mesmoTexto(" Fiscal pediu\na retirada ", "Fiscal pediu\r\na retirada")).toBe(true);
    expect(mesmoTexto("", null)).toBe(true);
    expect(mesmoTexto("Fiscal pediu", "Fiscal pediu.")).toBe(false);
  });

  it("o arquivo, pelo conteúdo ou, sem ele, pelo nome e pelo tamanho", async () => {
    const f = new File(["%PDF"], "carta.pdf"), sha = "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027";
    expect(await mesmoArquivo(f, { sha256: sha })).toBe(true);
    expect(await mesmoArquivo(new File(["%PDF-"], "carta.pdf"), { sha256: sha })).toBe(false);
    expect(await mesmoArquivo(f, { nome: "carta.pdf", tamanho: 4 })).toBe(true);
    expect(await mesmoArquivo(f, { nome: "carta.pdf", tamanho: 5 })).toBe(false);
    expect(await mesmoArquivo(f, { sha256: null })).toBe(false);
    expect(await mesmoArquivo(null, { sha256: null })).toBe(true);
    expect(await mesmoArquivo(null, { sha256: sha })).toBe(false);
  });
});

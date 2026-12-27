import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro, ARQUIVO_MUDOU, baixarArquivoJson } from "./api";
import {
  AnexarNaHora, Baixar, BarraDoEnvio, FalhaAoBaixar, FichaDoEnvio, FilaDoEnvio, MS_A_VISTA, MS_ATE_MOSTRAR, MS_MINIMO_BAIXANDO, MS_SEM_PORCENTAGEM,
  SEM_RESPOSTA_DO_ENVIO, SEM_RESPOSTA_DO_REGISTRO, textoDoProgresso, useBaixar, useEnvioDeArquivo, useFilaDeEnvio,
} from "./arquivosKit";
import { Botao, Recusa } from "./medicaoKit";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { Janela } from "./pecasKit";
import { haRascunho } from "./rascunho";

// O retorno de baixar e de enviar pelo caminho inteiro: o clique, o pedido (so' o fetch e o XMLHttpRequest sao de mentira),
// o arquivo e a mensagem.

const CSV = "/api/contratos/7/medicoes.csv";
const RECUSA = "As notas mudaram depois desta FRC: gere de novo antes de baixar";
/** Os arquivos que o navegador salvou, pelo nome (o jsdom nao tem createObjectURL e o clique do <a download> navegaria). */
let salvos: string[];

beforeEach(() => {
  vi.useFakeTimers();
  salvos = [];
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { salvos.push(this.download); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const arquivo = (nome: string, corpo: BodyInit = "x", headers: Record<string, string> = {}) =>
  new Response(corpo, { status: 200, headers: { "Content-Disposition": `attachment; filename="${nome}"`, ...headers } });
const recusa = (status: number, detail: string) => new Response(JSON.stringify({ detail }), { status });
/** O servidor que responde quando o teste manda. */
function servidor() {
  const respostas: ((r: Response | Error) => void)[] = [];
  const pedir = vi.fn((_c: string, _i?: RequestInit) => new Promise<Response>((ok, erro) => { respostas.push(r => (r instanceof Error ? erro(r) : ok(r))); }));
  vi.stubGlobal("fetch", pedir);
  return { pedir, async responde(r: Response | Error) { respostas.shift()!(r); await passar(MS_MINIMO_BAIXANDO); } };
}
const Tela = ({ children }: { children: React.ReactNode }) => <ProvedorMensagens>{children}</ProvedorMensagens>;
const regiaoDe = (link: HTMLElement) => link.nextElementSibling as HTMLElement;

describe("um botão que troca de arquivo", () => {
  function DoMes({ mes }: { mes: string }) {
    const csv = useBaixar(mes);
    return <><button type="button" onClick={() => void csv.baixar(aoProgresso => baixarArquivoJson(`/api/${mes}.csv`, "{}", `${mes}.csv`, aoProgresso), { nome: `${mes}.csv` })}>{csv.baixando ? csv.texto : "Exportar CSV"}</button>
      <FalhaAoBaixar controle={csv} /></>;
  }

  it("o de agora não espera o de antes: cada um tem o seu andamento, e os dois chegam", async () => {
    const s = servidor();
    const { rerender } = render(<Tela><DoMes mes="outubro" /></Tela>);
    const botao = screen.getByRole("button", { name: "Exportar CSV" });
    fireEvent.click(botao);
    expect(botao.textContent).toBe("Baixando…");
    rerender(<Tela><DoMes mes="novembro" /></Tela>);
    expect(botao.textContent).toBe("Exportar CSV");
    fireEvent.click(botao);
    expect(botao.textContent).toBe("Baixando…");
    expect(s.pedir.mock.calls.map(c => c[0])).toEqual(["/api/outubro.csv", "/api/novembro.csv"]);
    rerender(<Tela><DoMes mes="outubro" /></Tela>);
    fireEvent.click(botao);                                          // o de outubro ainda vem: nao se pede outra vez
    expect(s.pedir).toHaveBeenCalledTimes(2);
    await s.responde(arquivo("outubro.csv"));
    fireEvent.pointerDown(document.body);
    await s.responde(arquivo("novembro.csv"));
    expect(salvos).toEqual(["outubro.csv", "novembro.csv"]);
  });

  it("a falha do de antes vai na mensagem, e não no lugar do de agora", async () => {
    const s = servidor();
    const { rerender } = render(<Tela><DoMes mes="outubro" /></Tela>);
    fireEvent.click(screen.getByRole("button"));
    rerender(<Tela><DoMes mes="novembro" /></Tela>);
    await s.responde(recusa(409, RECUSA));
    expect(document.querySelector(".k-toast__titulo")!.textContent).toBe("Não foi possível baixar outubro.csv");
    expect(document.querySelector(".k-falha")).toBeNull();
  });
});

describe("Baixar", () => {
  it("no clique vira “Baixando…” com o girador, avisa o leitor de tela e ignora o segundo clique; no fim, “Baixado” com o nome do servidor", async () => {
    const s = servidor();
    render(<Tela><Baixar cara="botao" pequeno href={CSV} nome="medicoes.csv">Exportar CSV</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Exportar CSV" });
    expect(regiaoDe(link).getAttribute("aria-live")).toBe("polite");
    expect(regiaoDe(link).textContent).toBe("");                 // a regiao viva existe antes do clique
    fireEvent.click(link);
    // na mesma volta do clique, sem esperar o servidor
    expect(link.textContent).toBe("Baixando…");
    expect(link.querySelector(".k-girador")).not.toBeNull();
    expect(link.getAttribute("aria-busy")).toBe("true");
    expect(regiaoDe(link).textContent).toBe("Baixando o arquivo.");
    fireEvent.click(link);
    expect(s.pedir).toHaveBeenCalledTimes(1);
    expect(s.pedir.mock.calls[0][0]).toBe(CSV);
    await s.responde(arquivo("medicoes-contrato-7.csv"));
    expect(salvos).toEqual(["medicoes-contrato-7.csv"]);
    expect(screen.getByRole("status").textContent).toBe("Baixado: medicoes-contrato-7.csv");
    expect(link.textContent).toBe("Exportar CSV");
    expect(link.getAttribute("aria-busy")).toBeNull();
    expect(regiaoDe(link).textContent).toBe("");
  });

  // no celular, "Baixar" crescia 53 px e empurrava o "Trocar" e o X do lado, e 0,3 s depois eles voltavam
  it("onde “Baixando…” não cabe, o arquivo rápido só gira, na largura do clique, com o texto para o leitor de tela; o que demora diz", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return [...this.childNodes].some(n => n.nodeType === Node.TEXT_NODE && /Baixando/.test(n.textContent ?? "")) ? 97 : 44;
    });
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="medicoes.csv" style={{ width: "44px" }}>Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" });
    fireEvent.click(link);
    expect(link.querySelector(".k-girador")).not.toBeNull();
    expect(link.querySelector(".k-so-leitor")!.textContent).toBe("Baixando…");
    expect([link.offsetWidth, link.style.minWidth]).toEqual([44, "44px"]);
    await passar(MS_MINIMO_BAIXANDO);                             // o servidor ainda nao respondeu
    expect(link.querySelector(".k-so-leitor")).toBeNull();
    expect(link.textContent).toBe("Baixando…");
    await s.responde(arquivo("medicoes.csv"));
    expect(link.textContent).toBe("Baixar");
  });

  it("dois arquivos que não baixaram pelo mesmo motivo: uma mensagem só, com o Tentar novamente dos dois", async () => {
    const s = servidor();
    render(<Tela><Baixar href="/a.pdf" nome="a.pdf">A</Baixar><Baixar href="/b.pdf" nome="b.pdf">B</Baixar></Tela>);
    for (const nome of ["A", "B"]) { fireEvent.click(screen.getByRole("link", { name: nome })); await s.responde(recusa(409, RECUSA)); }
    expect(screen.getAllByRole("alert").map(a => a.querySelector(".k-toast__titulo")!.textContent)).toEqual(["Não foi possível baixar 2 arquivos"]);
  });

  it("na recusa, o motivo do servidor e “Tentar novamente”, sem sair da página; tentar de novo baixa, e o foco volta ao link", async () => {
    const s = servidor();
    const endereco = window.location.href;
    render(<Tela><Baixar href="/api/medicoes/7/frc/pdf" nome="FRC.pdf">Baixar PDF</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar PDF" });
    fireEvent.click(link);
    await s.responde(recusa(409, RECUSA));
    const alerta = screen.getByRole("alert");
    expect(alerta.querySelector(".k-toast__titulo")!.textContent).toBe("Não foi possível baixar FRC.pdf");
    expect(alerta.querySelector(".k-toast__texto")!.textContent).toBe(`${RECUSA}.`);
    expect(window.location.href).toBe(endereco);
    expect(salvos).toEqual([]);
    expect(link.textContent).toBe("Baixar PDF");
    for (let s = 0; s < 8; s++) await passar(1000);                // a falha espera ser lida: nao some nos 6 s das outras
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Baixando FRC.pdf…");   // a resposta onde a pessoa clicou
    expect(link.textContent).toBe("Baixando…");
    expect(document.activeElement).toBe(link);
    await s.responde(arquivo("FRC 22.pdf"));
    expect(screen.getAllByRole("status").map(m => m.textContent)).toEqual(["Baixado: FRC 22.pdf"]);
    expect(salvos).toEqual(["FRC 22.pdf"]);
  });

  it.each([
    ["sem rede", new TypeError("Failed to fetch"), "Sem conexão com o servidor."],
    ["servidor fora, sem corpo", new Response("Bad Gateway", { status: 502 }), "Servidor indisponível — tente novamente em instantes."],
    ["sessão que acabou", recusa(401, "Sessão inválida ou expirada"), "Sessão expirada: entre novamente para continuar."],
  ])("%s: o motivo em português, nunca o texto técnico", async (_caso, resposta, motivo) => {
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="medicoes.csv">Baixar</Baixar></Tela>);
    fireEvent.click(screen.getByRole("link", { name: "Baixar" }));
    await s.responde(resposta);
    expect(screen.getByRole("alert").querySelector(".k-toast__texto")!.textContent).toBe(motivo);
  });

  it("a tentativa nova que dá certo tira a falha antiga da tela", async () => {
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="medicoes.csv">Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" });
    for (const r of [recusa(500, "Falhou"), recusa(500, "Falhou"), arquivo("medicoes.csv")]) {
      fireEvent.click(link);
      await s.responde(r);
    }
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("status").map(m => m.textContent)).toEqual(["Baixado: medicoes.csv"]);
  });

  // o Chrome salva um arquivo por clique: o segundo que chega sem ninguem tocar na pagina ele segura, sem dizer nada a' tela
  it("dois downloads que se cruzam: o segundo não diz “Baixado” sem estar na pasta, e espera o clique em Salvar", async () => {
    const s = servidor();
    render(<Tela><Baixar href="/api/a.docx" nome="a.docx">Baixar A</Baixar><Baixar href="/api/b.docx" nome="b.docx" detalhe="Empresa B">Baixar B</Baixar></Tela>);
    fireEvent.click(screen.getByRole("link", { name: "Baixar A" }));
    fireEvent.click(screen.getByRole("link", { name: "Baixar B" }));
    await s.responde(arquivo("Espelho A.docx"));
    await s.responde(arquivo("Espelho B.docx"));
    const mensagens = () => [...document.querySelectorAll(".k-toast")].map(m => [".k-toast__titulo", ".k-toast__texto"].map(c => m.querySelector(c)?.textContent));
    expect(salvos).toEqual(["Espelho A.docx"]);
    expect(mensagens()).toEqual([["Baixado: Espelho A.docx", undefined], ["Espelho B.docx chegou", "O navegador só salva um arquivo por clique."]]);
    expect(screen.getByRole("link", { name: "Baixar B" }).getAttribute("aria-busy")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(salvos).toEqual(["Espelho A.docx", "Espelho B.docx"]);
    expect(mensagens()[1]).toEqual(["Baixado: Espelho B.docx", "Empresa B"]);
  });

  it("quem tocou na página entre um arquivo e outro recebe os dois direto", async () => {
    const s = servidor();
    render(<Tela><Baixar href="/api/a.docx" nome="a.docx">Baixar A</Baixar><Baixar href="/api/b.docx" nome="b.docx">Baixar B</Baixar></Tela>);
    fireEvent.click(screen.getByRole("link", { name: "Baixar A" }));
    fireEvent.click(screen.getByRole("link", { name: "Baixar B" }));
    await s.responde(arquivo("a.docx"));
    fireEvent.pointerDown(document.body);
    await s.responde(arquivo("b.docx"));
    expect(salvos).toEqual(["a.docx", "b.docx"]);
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
  });

  it("continua sendo link: abrir em outra aba e copiar o endereço ficam com o navegador, também enquanto baixa", async () => {
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="medicoes.csv">Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" }) as HTMLAnchorElement;
    const segurados: boolean[] = [];
    // o jsdom nao navega: anota se a peca segurou o clique e segura ela mesma
    const ouvir = (ev: MouseEvent) => { segurados.push(ev.defaultPrevented); ev.preventDefault(); };
    window.addEventListener("click", ouvir);
    try {
      for (const tecla of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) fireEvent.click(link, tecla);
      expect(segurados).toEqual([false, false, false, false]);
      expect(s.pedir).not.toHaveBeenCalled();
      fireEvent.click(link);
      fireEvent.click(link);
      fireEvent.click(link, { ctrlKey: true });
      expect(segurados.slice(4)).toEqual([true, true, false]);     // baixando, o clique simples nao abre a pagina do arquivo
    } finally { window.removeEventListener("click", ouvir); }
    expect(link.getAttribute("href")).toBe(CSV);
    expect(s.pedir).toHaveBeenCalledTimes(1);
  });

  it("o clique duplo baixa um arquivo só, mesmo com o servidor respondendo entre os dois cliques", async () => {
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="medicoes.csv">Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" });
    fireEvent.click(link, { detail: 1 });
    await s.responde(arquivo("medicoes.csv"));
    fireEvent.click(link, { detail: 2 });
    expect(s.pedir).toHaveBeenCalledTimes(1);
    fireEvent.click(link, { detail: 1 });                          // outro clique, depois: baixa de novo
    expect(s.pedir).toHaveBeenCalledTimes(2);
  });

  it("o arquivo que chega na hora não faz o texto piscar", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => arquivo("medicoes.csv")));
    render(<Tela><Baixar href={CSV} nome="medicoes.csv">Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" });
    fireEvent.click(link);
    await passar(MS_MINIMO_BAIXANDO - 1);
    expect(salvos).toEqual(["medicoes.csv"]);                      // o arquivo nao espera
    expect(link.textContent).toBe("Baixando…");
    await passar(1);
    expect(link.textContent).toBe("Baixar");
  });

  it("arquivo grande em rede lenta: a porcentagem, quando o servidor diz o tamanho", async () => {
    let mandar!: (n: number) => void;
    const corpo = new ReadableStream<Uint8Array>({ start(c) { mandar = n => (n ? c.enqueue(new Uint8Array(n)) : c.close()); } });
    const s = servidor();
    render(<Tela><Baixar href={CSV} nome="carta.pdf">Baixar</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Baixar" });
    fireEvent.click(link);
    await s.responde(arquivo("carta.pdf", corpo, { "Content-Length": "1000" }));
    mandar(100);
    await passar(1);
    expect(link.textContent).toBe("Baixando…");                    // ainda nao demorou: o numero piscaria
    await passar(MS_SEM_PORCENTAGEM);
    mandar(299);
    await passar(1);
    expect(link.textContent).toBe("Baixando… 39%");
    expect(regiaoDe(link).textContent).toBe("Baixando o arquivo.");   // o leitor de tela nao ouve cada numero
    mandar(601);
    mandar(0);
    await passar(1);
    expect(link.textContent).toBe("Baixar");
    expect(salvos).toEqual(["carta.pdf"]);
  });

  it("sair da página no meio não dá erro: o arquivo chega e avisa; a falha também", async () => {
    const erros = vi.spyOn(console, "error").mockImplementation(() => {});
    function Paginas() {
      const [fora, setFora] = useState(false);
      return fora ? <p>Outra página</p> : <><Pagina /><button type="button" onClick={() => setFora(true)}>Sair</button></>;
    }
    function Pagina() {
      const csv = useBaixar();
      return <><FalhaAoBaixar controle={csv} /><Baixar controle={csv} href={CSV} nome="medicoes.csv">CSV</Baixar><Baixar href="/api/x" nome="carta.pdf">Carta</Baixar></>;
    }
    const s = servidor();
    render(<Tela><Paginas /></Tela>);
    fireEvent.click(screen.getByRole("link", { name: "CSV" }));
    fireEvent.click(screen.getByRole("link", { name: "Carta" }));
    fireEvent.click(screen.getByRole("button", { name: "Sair" }));
    await s.responde(recusa(500, "Não foi possível montar o arquivo"));   // o lugar da falha saiu com a pagina: vai na mensagem
    await s.responde(arquivo("carta.pdf"));
    expect(screen.getByText("Outra página")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível baixar medicoes.csvNão foi possível montar o arquivo.");
    expect(screen.getByRole("status").textContent).toBe("Baixado: carta.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));   // sem a pagina, ainda se tenta de novo
    await s.responde(arquivo("medicoes.csv"));
    expect(salvos).toEqual(["carta.pdf", "medicoes.csv"]);
    expect(erros).not.toHaveBeenCalled();
  });

  it("as três caras usam as classes do kit; só com o ícone, o nome vai no aria-label e, baixando, começa pelo que se vê", () => {
    servidor();
    render(<Tela>
      <Baixar href="/a" nome="a.pdf" aria-label="Baixar a carta do reajuste" icone>Baixar</Baixar>
      <Baixar cara="botao" tom="cheio" href="/b" nome="b.zip">Baixar ZIP</Baixar>
      <Baixar cara="icone" href="/c" nome="c.docx" aria-label="Baixar o espelho 12" title="Baixar o espelho (.docx)" />
    </Tela>);
    const carta = screen.getByRole("link", { name: "Baixar a carta do reajuste" });
    expect(carta.className).toBe("k-link k-link--icone");
    expect(carta.textContent).toBe("Baixar");
    expect(screen.getByRole("link", { name: "Baixar ZIP" }).className).toBe("k-botao k-botao--cheio");
    const espelho = screen.getByRole("link", { name: "Baixar o espelho 12" });
    expect(espelho.className).toBe("k-botao k-botao--texto k-botao--pequeno k-botao--icone");
    expect(espelho.title).toBe("Baixar o espelho (.docx)");
    fireEvent.click(carta);
    fireEvent.click(espelho);
    expect(screen.getByRole("link", { name: "Baixando…: Baixar a carta do reajuste" })).toBe(carta);
    expect(screen.getByRole("link", { name: "Baixando…: Baixar o espelho 12" })).toBe(espelho);
    expect(espelho.querySelector(".k-girador")).not.toBeNull();
    expect(espelho.textContent).toBe("");
  });

  it("baixando, não encolhe: os vizinhos ficam no lugar", async () => {
    const s = servidor();
    render(<Tela><Baixar cara="botao" style={{ width: "139.6px" }} href={CSV} nome="medicoes.csv">Exportar CSV</Baixar></Tela>);
    const link = screen.getByRole("link", { name: "Exportar CSV" });
    expect(link.style.minWidth).toBe("");
    fireEvent.click(link);
    expect(link.style.minWidth).toBe("139.6px");
    await s.responde(arquivo("medicoes.csv"));
    expect(link.style.minWidth).toBe("");
  });

  it("numa janela, a falha aparece dentro dela (fora, o véu a esconderia)", async () => {
    const s = servidor();
    render(<Tela><Janela titulo="Comparar versões" aoFechar={() => {}}><Baixar href="/api/x" nome="planilha.xlsx">Planilha</Baixar></Janela></Tela>);
    fireEvent.click(screen.getByRole("link", { name: "Planilha" }));
    await s.responde(recusa(404, "Arquivo não encontrado"));
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("Arquivo não encontrado.");
  });
});

describe("a falha no lugar que a tela deu", () => {
  function Cartao({ aoFalhar }: { aoFalhar?: (e: unknown) => boolean | void }) {
    const csv = useBaixar();
    return (
      <>
        <FalhaAoBaixar controle={csv} />
        <Baixar cara="botao" controle={csv} aoFalhar={aoFalhar} detalhe="uma linha por medição" href={CSV} nome="medicoes.csv">Exportar CSV</Baixar>
      </>
    );
  }

  it("com <FalhaAoBaixar>, aparece ali e não na mensagem flutuante; tentar de novo a tira e devolve o foco ao botão", async () => {
    const s = servidor();
    render(<Tela><Cartao /></Tela>);
    const link = screen.getByRole("link", { name: "Exportar CSV" });
    fireEvent.click(link);
    await s.responde(recusa(503, "Banco de dados ocupado — tente novamente em instantes."));
    const alertas = screen.getAllByRole("alert");
    expect(alertas).toHaveLength(1);
    expect(alertas[0].className).toBe("k-falha");
    expect(alertas[0].querySelector(".k-falha__texto")!.textContent).toBe("Não foi possível baixar. Banco de dados ocupado — tente novamente em instantes.");
    fireEvent.click(within(alertas[0]).getByRole("button", { name: "Tentar novamente" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(link);
    await s.responde(arquivo("medicoes-contrato-7.csv"));
    const feito = screen.getByRole("status");
    expect(feito.querySelector(".k-toast__titulo")!.textContent).toBe("Baixado: medicoes-contrato-7.csv");
    expect(feito.querySelector(".k-toast__texto")!.textContent).toBe("uma linha por medição");
  });

  it("a recusa que a tela resolve (o quadro que mudou) não vira falha", async () => {
    const s = servidor();
    const aoFalhar = vi.fn((e: unknown) => e instanceof ApiErro && e.status === 409);
    render(<Tela><Cartao aoFalhar={aoFalhar} /></Tela>);
    const link = screen.getByRole("link", { name: "Exportar CSV" });
    fireEvent.click(link);
    await s.responde(recusa(409, "O QDOP mudou."));
    expect(aoFalhar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(link);
    await s.responde(recusa(404, "Contrato não encontrado"));
    expect(screen.getByRole("alert").textContent).toContain("Contrato não encontrado.");
  });
});

describe("useBaixar no botão da tela (o arquivo que nasce de um POST)", () => {
  function Previa() {
    const pdf = useBaixar();
    return (
      <Botao ocupado={pdf.baixando} gerundio={pdf.texto} onClick={() => void pdf.baixar(
        p => baixarArquivoJson("/api/medicoes/7/cartas/medicao/previa", "{}", "carta-previa.pdf", p), { nome: "carta-previa.pdf" })}>Baixar prévia</Botao>
    );
  }

  it("o mesmo retorno: “Baixando…”, um pedido só, a mensagem no fim e na falha", async () => {
    const s = servidor();
    render(<Tela><Previa /></Tela>);
    const botao = screen.getByRole("button", { name: "Baixar prévia" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(botao.textContent).toBe("Baixando…");
    expect(s.pedir).toHaveBeenCalledTimes(1);
    expect(s.pedir.mock.calls[0][1]!.method).toBe("POST");
    await s.responde(recusa(422, "Informe o número do ofício"));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível baixar carta-previa.pdfInforme o número do ofício.");
    fireEvent.click(screen.getByRole("button", { name: "Baixar prévia" }));
    await s.responde(arquivo("Carta 301.pdf"));
    expect(screen.getByRole("status").textContent).toBe("Baixado: Carta 301.pdf");
  });
});

// ------------------------------------------------------------------------------------------------------------- enviar

const MB = 1024 * 1024;
/** O envio com progresso usa o XMLHttpRequest (o fetch nao conta o que sobe): aqui, o que o teste manda. */
class Subida {
  static todas: Subida[] = [];
  status = 0; responseText = ""; withCredentials = false; dados: FormData | null = null; caminho = "";
  upload: { onprogress?: (ev: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void; onerror?: () => void; onabort?: () => void;
  open(_metodo: string, caminho: string) { this.caminho = caminho; }
  setRequestHeader() {}
  getAllResponseHeaders() { return "content-type: application/json"; }
  send(dados: FormData) { this.dados = dados; Subida.todas.push(this); }
  subiu(enviados: number, total: number) { act(() => { this.upload.onprogress!({ lengthComputable: true, loaded: enviados, total }); }); }
  async responde(status: number, corpo: unknown) { this.status = status; this.responseText = JSON.stringify(corpo); await act(async () => { this.onload!(); }); }
  async cai() { await act(async () => { this.onerror!(); }); }
}
const pdf = (nome: string) => new File(["%PDF"], nome, { type: "application/pdf" });
/** O arquivo que mudou no disco depois de escolhido: o navegador nao o le' mais, e o pedido com ele cai sem sair do computador. */
const salvoPorCima = (nome: string) => Object.assign(pdf(nome), { slice: () => ({ arrayBuffer: async () => { throw new DOMException("could not be read", "NotReadableError"); } }) });

/** Recarregar ou fechar a aba agora faz o navegador perguntar? */
function recarregarPergunta() {
  const ev = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

describe("enviar arquivo", () => {
  beforeEach(() => { Subida.todas = []; vi.stubGlobal("XMLHttpRequest", Subida); });

  /** O formulario com arquivo: o escolhido e' da tela, o andamento e a recusa sao do gancho. */
  function Formulario({ aoRegistrar = () => {} }: { aoRegistrar?: (r: { versao: number }) => void }) {
    const envio = useEnvioDeArquivo();
    const [planilha, setPlanilha] = useState<File | null>(null);
    const registrar = async () => {
      const dados = new FormData();
      dados.append("motivo", "pedido do órgão");
      dados.append("planilha", planilha!);
      let r: { versao: number };
      try { r = await envio.enviar<{ versao: number }>("/api/medicoes/7/planilhas", dados); } catch { return; }
      aoRegistrar(r);
    };
    return (
      <form onSubmit={ev => { ev.preventDefault(); void registrar(); }}>
        <input type="file" aria-label="Planilha" onChange={ev => setPlanilha(ev.target.files![0])} />
        <p data-testid="escolhido">{planilha?.name}</p>
        <BarraDoEnvio envio={envio} />
        {envio.erro && <Recusa>{envio.erro}</Recusa>}
        <Botao type="submit" tom="cheio" ocupado={envio.enviando} gerundio={envio.texto}>Registrar revisão</Botao>
      </form>
    );
  }
  const escolher = (nome: string) => fireEvent.change(screen.getByLabelText("Planilha"), { target: { files: [pdf(nome)] } });
  const botao = () => screen.getAllByRole("button").at(-1)!;

  it("o botão trava e diz a porcentagem; com tudo entregue, “Conferindo…” enquanto o servidor lê o arquivo", async () => {
    const aoRegistrar = vi.fn();
    render(<Tela><Formulario aoRegistrar={aoRegistrar} /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    expect(botao().textContent).toBe("Enviando…");
    expect(botao().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(botao());
    fireEvent.submit(document.querySelector("form")!);            // o Enter no campo tambem nao manda de novo
    expect(Subida.todas).toHaveLength(1);
    const [subida] = Subida.todas;
    expect(subida.caminho).toBe("/api/medicoes/7/planilhas");
    expect((subida.dados!.get("planilha") as File).name).toBe("Planilha 13.xlsx");
    subida.subiu(7.2 * MB, 18 * MB);
    expect(botao().textContent).toBe("Enviando… 40%");
    await passar(MS_ATE_MOSTRAR);
    const barra = screen.getByRole("progressbar", { name: "Envio dos arquivos" });
    expect(barra.getAttribute("aria-valuenow")).toBe("40");
    expect(barra.textContent!.replace(/\u00a0/g, " ")).toBe("Enviando 1 arquivo, 18,0 MB: 40%");
    subida.subiu(18 * MB, 18 * MB);
    expect(botao().textContent).toBe("Conferindo…");
    expect(barra.textContent).toBe("Arquivo enviado. Conferindo…");
    await subida.responde(200, { versao: 2 });
    expect(aoRegistrar.mock.calls).toEqual([[{ versao: 2 }]]);     // uma vez: o segundo pedido foi ignorado por inteiro
    expect(botao().textContent).toBe("Registrar revisão");
    await passar(MS_A_VISTA);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("o leitor de tela ouve o começo e a espera da barra, e não cada porcentagem", async () => {
    render(<Tela><Formulario /></Tela>);
    const voz = document.querySelector<HTMLElement>('form .k-so-leitor[aria-live="polite"]')!;     // existe antes do envio
    expect(voz.textContent).toBe("");
    const ouvido: string[] = [];
    const ouvir = new MutationObserver(() => { if (voz.textContent) ouvido.push(voz.textContent); });
    ouvir.observe(voz, { childList: true, characterData: true, subtree: true });
    escolher("Boletim.pdf");
    fireEvent.click(botao());
    await passar(MS_ATE_MOSTRAR);
    for (let pct = 0; pct <= 100; pct += 1) { Subida.todas[0].subiu(pct * MB, 100 * MB); await passar(1); }
    expect(screen.getByRole("progressbar").textContent).toBe("Arquivo enviado. Conferindo…");
    expect(screen.getByRole("progressbar").querySelector("[aria-live]")).toBeNull();
    ouvir.disconnect();
    expect([...new Set(ouvido)]).toEqual(["Enviando 1 arquivo.", "Arquivo enviado. Conferindo…"]);
  });

  it("o arquivo pequeno em rede boa não faz a barra piscar: o botão responde, e o que está embaixo não anda", async () => {
    render(<Tela><Formulario /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    expect(botao().textContent).toBe("Enviando…");
    await passar(MS_ATE_MOSTRAR - 1);
    expect(screen.queryByRole("progressbar")).toBeNull();
    await Subida.todas[0].responde(200, { versao: 2 });
    await passar(MS_ATE_MOSTRAR);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("na recusa, o motivo do servidor, e o arquivo escolhido continua lá para tentar de novo", async () => {
    render(<Tela><Formulario /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    Subida.todas[0].subiu(MB, MB);
    await Subida.todas[0].responde(422, { detail: "A planilha é de outra obra" });
    expect(screen.getByRole("alert").textContent).toBe("A planilha é de outra obra");
    expect(screen.getByTestId("escolhido").textContent).toBe("Planilha 13.xlsx");
    fireEvent.click(botao());                                       // sem escolher de novo
    expect(screen.queryByRole("alert")).toBeNull();
    expect((Subida.todas[1].dados!.get("planilha") as File).name).toBe("Planilha 13.xlsx");
    await Subida.todas[1].responde(200, { versao: 2 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a conexão que cai: no meio do envio, nada entrou; depois de entregue, pede para conferir antes de repetir", async () => {
    render(<Tela><Formulario /></Tela>);
    escolher("a.xlsx");
    fireEvent.click(botao());
    Subida.todas[0].subiu(1, MB);
    await Subida.todas[0].cai();
    expect(screen.getByRole("alert").textContent).toBe("Sem conexão com o servidor.");
    fireEvent.click(botao());
    Subida.todas[1].subiu(MB, MB);
    await Subida.todas[1].cai();
    expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_ENVIO);
  });

  describe("a resposta que se perde, na tela que sabe perguntar ao servidor se o envio entrou", () => {
    /** O servidor que o teste le: `gravou` e' o que ele tem; `nada`, a leitura que falha. */
    const noServidor = { gravou: null as { versao: number } | null, fora: false, lido: 0 };
    beforeEach(() => { Object.assign(noServidor, { gravou: null, fora: false, lido: 0 }); });
    const entrou = async () => { noServidor.lido += 1; if (noServidor.fora) throw new ApiErro(0, "Sem conexão com o servidor."); return noServidor.gravou; };
    function Registro() {
      const envio = useEnvioDeArquivo();
      const [feito, setFeito] = useState("");
      const dados = new FormData();
      dados.append("planilha", pdf("Planilha 13.xlsx"));
      const registrar = async () => {
        try { setFeito(`Versão ${(await envio.enviar<{ versao: number }>("/api/medicoes/7/planilhas", dados, entrou)).versao} registrada`); } catch { /* o motivo esta' em envio.erro */ }
      };
      return <>{envio.erro && <Recusa>{envio.erro}</Recusa>}<p data-testid="feito">{feito}</p><Botao ocupado={envio.enviando} gerundio={envio.texto} onClick={() => void registrar()}>Registrar</Botao></>;
    }
    const cai = async (i: number) => { Subida.todas[i].subiu(MB, MB); await Subida.todas[i].cai(); await passar(0); };
    const feito = () => screen.getByTestId("feito").textContent;

    it("entrou: vale como a resposta, sem recusa nenhuma na tela", async () => {
      render(<Tela><Registro /></Tela>);
      fireEvent.click(botao());
      noServidor.gravou = { versao: 2 };
      await cai(0);
      expect(feito()).toBe("Versão 2 registrada");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(botao().getAttribute("aria-busy")).toBeNull();
    });

    it("ainda não entrou: pede para conferir; a tentativa seguinte pergunta antes, e não grava outra vez", async () => {
      render(<Tela><Registro /></Tela>);
      fireEvent.click(botao());
      await cai(0);
      expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_ENVIO);
      noServidor.gravou = { versao: 2 };                            // o primeiro pedido terminou depois
      fireEvent.click(botao());
      await passar(0);
      expect(Subida.todas).toHaveLength(1);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(feito()).toBe("Versão 2 registrada");
    });

    it("o primeiro pedido termina no meio da segunda tentativa, que o servidor recusa por já ter: vale o que ele tem", async () => {
      render(<Tela><Registro /></Tela>);
      fireEvent.click(botao());
      await cai(0);
      fireEvent.click(botao());
      await passar(0);
      noServidor.gravou = { versao: 2 };
      await Subida.todas[1].responde(422, { detail: "Esta planilha já é a Versão 2" });
      await passar(0);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(feito()).toBe("Versão 2 registrada");
    });

    it("nem a leitura responde: fica o pedido para conferir", async () => {
      noServidor.fora = true;
      render(<Tela><Registro /></Tela>);
      fireEvent.click(botao());
      await cai(0);
      expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_ENVIO);
      expect(feito()).toBe("");
    });

    it("a recusa que o servidor respondeu é recusa: ninguém pergunta se entrou", async () => {
      noServidor.gravou = { versao: 2 };                            // a versao que outra pessoa registrou
      render(<Tela><Registro /></Tela>);
      fireEvent.click(botao());
      await Subida.todas[0].responde(422, { detail: "A planilha é de outra obra" });
      expect(screen.getByRole("alert").textContent).toBe("A planilha é de outra obra");
      expect(noServidor.lido).toBe(0);
    });
  });

  it("com o arquivo subindo, fechar a aba pergunta, também para quem já foi a outra página; trocar de página, não", async () => {
    const { rerender } = render(<Tela><Formulario /></Tela>);
    expect(recarregarPergunta()).toBe(false);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    expect([recarregarPergunta(), haRascunho({ janela: true })]).toEqual([true, false]);
    rerender(<Tela><p>Outra página</p></Tela>);
    expect([recarregarPergunta(), haRascunho({ janela: true })]).toEqual([true, false]);
    await Subida.todas[0].responde(200, { versao: 2 });
    expect(recarregarPergunta()).toBe(false);
  });

  it("quem saiu da página fica sabendo do envio que falhou", async () => {
    const { rerender } = render(<Tela><Formulario /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    rerender(<Tela><p>Outra página</p></Tela>);
    await Subida.todas[0].responde(413, { detail: "Arquivo grande demais" });
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível enviar Planilha 13.xlsxArquivo grande demais.");
  });

  it("quem saiu da página e perdeu a resposta: o arquivo pode ter entrado, e a mensagem não diz que não deu", async () => {
    const { rerender } = render(<Tela><Formulario /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    Subida.todas[0].subiu(MB, MB);
    rerender(<Tela><p>Outra página</p></Tela>);
    await Subida.todas[0].cai();
    expect(screen.getByRole("alert").querySelector(".k-toast__titulo")!.textContent).toBe("Confira se Planilha 13.xlsx entrou");
    expect(screen.getByRole("alert").querySelector(".k-toast__texto")!.textContent).toBe("A resposta do servidor não chegou.");
  });

  it("quem saiu da página, com a conexão que caiu antes de o arquivo subir inteiro: nada entrou, e a mensagem diz isso", async () => {
    const { rerender } = render(<Tela><Formulario /></Tela>);
    escolher("Planilha 13.xlsx");
    fireEvent.click(botao());
    Subida.todas[0].subiu(1, MB);
    rerender(<Tela><p>Outra página</p></Tela>);
    await Subida.todas[0].cai();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível enviar Planilha 13.xlsxSem conexão com o servidor.");
  });

  /** O formulario em que o arquivo e' opcional, enviado sem ele. */
  function SemArquivo() {
    const envio = useEnvioDeArquivo({ antes: "Registrando…", depois: "Registrando…", oQue: "o envio externo" });
    const dados = new FormData();
    dados.append("meio", "SIGA");
    return <><BarraDoEnvio envio={envio} />{envio.erro && <Recusa>{envio.erro}</Recusa>}
      <Botao ocupado={envio.enviando} gerundio={envio.texto} onClick={() => void envio.enviar("/api/medicoes/7/envio-externo", dados).catch(() => {})}>Registrar</Botao></>;
  }

  it("sem arquivo no formulário, a resposta que se perde fala do registro, e não de um arquivo que não existe", async () => {
    render(<Tela><SemArquivo /></Tela>);
    fireEvent.click(botao());
    Subida.todas[0].subiu(300, 300);
    await passar(MS_ATE_MOSTRAR);
    expect(botao().textContent).toBe("Registrando…");
    expect(screen.queryByRole("progressbar")).toBeNull();
    await Subida.todas[0].cai();
    expect(screen.getByRole("alert").textContent).toBe(SEM_RESPOSTA_DO_REGISTRO);
    expect(SEM_RESPOSTA_DO_REGISTRO).not.toMatch(/arquivo/);
  });

  it.each([
    ["recusado", (s: Subida) => s.responde(422, { detail: "Data inválida" }), "Não foi possível registrar o envio externo", "Data inválida."],
    ["sem resposta", (s: Subida) => s.cai(), "Confira se o envio externo entrou", "A resposta do servidor não chegou."],
  ])("sem arquivo, quem saiu da página lê o que era (%s)", async (_caso, fim, titulo, texto) => {
    const { rerender } = render(<Tela><SemArquivo /></Tela>);
    fireEvent.click(botao());
    Subida.todas[0].subiu(300, 300);
    rerender(<Tela><p>Outra página</p></Tela>);
    await fim(Subida.todas[0]);
    expect([".k-toast__titulo", ".k-toast__texto"].map(c => screen.getByRole("alert").querySelector(c)!.textContent)).toEqual([titulo, texto]);
  });

  /** O "Anexar" que envia assim que se escolhe: a ficha e' o lugar do andamento e da recusa. */
  function Anexos({ desligado }: { desligado?: boolean }) {
    const envio = useEnvioDeArquivo();
    const [anexados, setAnexados] = useState<string[]>([]);
    const anexar = async (arquivo: File) => {
      const dados = new FormData();
      dados.append("arquivo", arquivo);
      try { await envio.enviar("/api/protocolos/7/pecas", dados); } catch { return; }
      setAnexados(a => [...a, arquivo.name]);
    };
    return (
      <>
        <AnexarNaHora envio={envio} rotulo="Anexar" desligado={desligado} aoEscolher={anexar}>Anexar o assinado</AnexarNaHora>
        <FichaDoEnvio calada envio={envio} aoTentar={anexar} />
        <p data-testid="anexados">{anexados.join()}</p>
      </>
    );
  }
  const anexar = (nome: string) => fireEvent.change(screen.getByLabelText("Anexar"), { target: { files: [pdf(nome)] } });
  const ficha = () => document.querySelector<HTMLElement>(".k-anexo-arquivo");

  it("a ficha do arquivo: o nome, a porcentagem e “Conferindo…”; entregue, sai da tela", async () => {
    render(<Tela><Anexos /></Tela>);
    expect(ficha()).toBeNull();
    const voz = document.querySelector<HTMLElement>('.k-so-leitor[aria-live="polite"]')!;   // existe antes do envio
    expect(voz.textContent).toBe("");
    anexar("assinado.pdf");
    const [subida] = Subida.todas;
    await passar(MS_ATE_MOSTRAR);
    expect(ficha()!.getAttribute("data-estado")).toBe("enviando");
    subida.subiu(1.5 * MB, 3 * MB);
    expect(ficha()!.textContent!.replace(/\u00a0/g, " ")).toBe("assinado.pdfEnviando… 50% de 3,0 MB");
    expect(voz.textContent).toBe("Enviando assinado.pdf.");         // sem cada porcentagem
    const barra = screen.getByRole("progressbar", { name: "Envio de assinado.pdf" }) as HTMLProgressElement;
    expect(barra.value).toBe(50);
    subida.subiu(3 * MB, 3 * MB);
    expect(ficha()!.querySelector(".k-anexo-arquivo__detalhe")!.textContent).toBe("Conferindo…");
    expect(voz.textContent).toBe("assinado.pdf enviado. Conferindo…");
    await subida.responde(200, {});
    expect(screen.getByTestId("anexados").textContent).toBe("assinado.pdf");
    await passar(MS_A_VISTA);
    expect(ficha()).toBeNull();
    expect(voz.textContent).toBe("");
  });

  it("a ficha não pisca: não aparece no que acaba logo e, uma vez na tela, não some na mesma hora", async () => {
    render(<Tela><Anexos /></Tela>);
    anexar("foto.pdf");
    await passar(MS_ATE_MOSTRAR - 1);
    expect(ficha()).toBeNull();
    await Subida.todas[0].responde(200, {});
    await passar(MS_ATE_MOSTRAR);
    expect(ficha()).toBeNull();
    anexar("planilha.pdf");
    await passar(MS_ATE_MOSTRAR);
    expect(ficha()!.textContent).toContain("planilha.pdf");
    await Subida.todas[1].responde(200, {});                        // logo depois de aparecer
    await passar(MS_A_VISTA - 1);
    expect(ficha()!.textContent).toContain("planilha.pdf");
    await passar(1);
    expect(ficha()).toBeNull();
  });

  it("a ficha diz ao leitor de tela a mesma espera que está escrita, com a frase da tela", async () => {
    function Notas() {
      const envio = useEnvioDeArquivo({ depois: "Lendo…" });
      const dados = new FormData();
      dados.append("arquivo", pdf("NF 2318.pdf"));
      return <><button type="button" onClick={() => void envio.enviar("/api/medicoes/7/notas", dados)}>Anexar</button><FichaDoEnvio envio={envio} aoTentar={() => {}} /></>;
    }
    render(<Tela><Notas /></Tela>);
    fireEvent.click(screen.getByRole("button", { name: "Anexar" }));
    await passar(MS_ATE_MOSTRAR);
    Subida.todas[0].subiu(MB, MB);
    expect(ficha()!.querySelector(".k-anexo-arquivo__detalhe")!.textContent).toBe("Lendo…");
    expect(document.querySelector('.k-so-leitor[aria-live="polite"]')!.textContent).toBe("NF 2318.pdf enviado. Lendo…");
  });

  it("o Anexar que envia na hora: o botão gira e diz o andamento, o campo não perde o foco, e outro arquivo não entra no meio", async () => {
    render(<Tela><Anexos /></Tela>);
    const campo = screen.getByLabelText("Anexar") as HTMLInputElement, botao = screen.getByText("Anexar o assinado");
    campo.focus();
    anexar("assinado.pdf");
    expect(botao.textContent).toBe("Enviando…");
    expect(botao.querySelector(".k-girador")).not.toBeNull();
    expect(botao.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(campo);
    expect([campo.disabled, campo.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    expect(fireEvent.click(campo)).toBe(false);                    // a escolha de arquivo nao abre
    anexar("outro.pdf");
    expect(Subida.todas).toHaveLength(1);
    Subida.todas[0].subiu(1.5 * MB, 3 * MB);
    expect(botao.textContent).toBe("Enviando… 50%");
    Subida.todas[0].subiu(3 * MB, 3 * MB);
    expect(botao.textContent).toBe("Conferindo…");
    await Subida.todas[0].responde(200, {});
    expect(botao.textContent).toBe("Anexar o assinado");
    expect(document.activeElement).toBe(campo);
    expect(campo.getAttribute("aria-disabled")).toBeNull();
  });

  it("o Anexar desligado por outro ato não gira nem abre a escolha", () => {
    render(<Tela><Anexos desligado /></Tela>);
    const botao = screen.getByText("Anexar o assinado");
    expect([botao.getAttribute("aria-disabled"), botao.getAttribute("aria-busy")]).toEqual(["true", null]);
    expect(fireEvent.click(screen.getByLabelText("Anexar"))).toBe(false);
    anexar("assinado.pdf");
    expect(Subida.todas).toHaveLength(0);
  });

  it("“Tentar novamente” e o X da ficha saem da tela com ela: o foco volta a quem escolheu o arquivo", async () => {
    render(<Tela><Anexos /></Tela>);
    const campo = screen.getByLabelText("Anexar");
    campo.focus();
    anexar("assinado.pdf");
    for (const nome of ["Tentar novamente", "Desistir de assinado.pdf"]) {
      await Subida.todas.at(-1)!.responde(422, { detail: "O PDF está protegido por senha" });
      const botao = screen.getByRole("button", { name: nome });
      botao.focus();
      fireEvent.click(botao);
      expect(botao.isConnected).toBe(false);
      expect(document.activeElement).toBe(campo);
    }
  });

  it("recusada, a ficha diz por quê e tenta de novo com o mesmo arquivo; o X desiste dele", async () => {
    render(<Tela><Anexos /></Tela>);
    anexar("assinado.pdf");
    await Subida.todas[0].responde(422, { detail: "O PDF está protegido por senha" });
    const recusada = screen.getByRole("alert");                     // a recusa nao espera
    expect(recusada).toBe(ficha());
    expect(recusada.getAttribute("data-estado")).toBe("erro");
    expect(recusada.textContent).toContain("assinado.pdfO PDF está protegido por senha");
    fireEvent.click(within(recusada).getByRole("button", { name: "Tentar novamente" }));
    expect((Subida.todas[1].dados!.get("arquivo") as File).name).toBe("assinado.pdf");
    await Subida.todas[1].responde(422, { detail: "O PDF está protegido por senha" });
    fireEvent.click(screen.getByRole("button", { name: "Desistir de assinado.pdf" }));
    expect(ficha()).toBeNull();
    expect(screen.getByTestId("anexados").textContent).toBe("");
  });

  it("o arquivo salvo por cima depois de escolhido: a ficha pede para escolher de novo, e não culpa a conexão nem repete o que não tem como dar certo", async () => {
    render(<Tela><Anexos /></Tela>);
    fireEvent.change(screen.getByLabelText("Anexar"), { target: { files: [salvoPorCima("assinado.pdf")] } });
    await Subida.todas[0].cai();
    await passar(0);
    expect(ficha()!.textContent).toBe(`assinado.pdf${ARQUIVO_MUDOU}`);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    await passar(60_000);
    expect(Subida.todas).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Desistir de assinado.pdf" }));
    expect(ficha()).toBeNull();
  });

  it("as frases: as do kit, e as da tela que diz o que o servidor faz", () => {
    const parte = { enviados: 0.4 * MB, total: MB }, tudo = { enviados: MB, total: MB };
    expect([null, parte, tudo].map(p => textoDoProgresso(p))).toEqual(["Enviando…", "Enviando… 40%", "Conferindo…"]);
    const daTela = { antes: "Registrando…", depois: "Gravando…" };
    expect([null, parte, tudo].map(p => textoDoProgresso(p, daTela))).toEqual(["Registrando…", "Enviando… 40%", "Gravando…"]);
    render(<BarraDoEnvio envio={{ aVista: { progresso: tudo, arquivos: ["a", "b"] } }} depois="Arquivos enviados. Gravando a medição…" />);
    expect(screen.getByRole("progressbar").textContent).toBe("Arquivos enviados. Gravando a medição…");
  });
});

// Os arquivos soltos juntos: um recusado parava a fila, com os outros "Na fila" para sempre, ou sumia com o painel que fechava
describe("useFilaDeEnvio e FilaDoEnvio: vários arquivos, um atrás do outro", () => {
  const acabou = vi.fn<(fim: { entraram: string[]; restam: number }) => Promise<unknown> | void>();
  beforeEach(() => { acabou.mockReset(); Subida.todas = []; vi.stubGlobal("XMLHttpRequest", Subida); });
  function Documentos() {
    const fila = useFilaDeEnvio<string>({
      enviar: (envio, arquivo, tipo) => { const fd = new FormData(); fd.append("tipo", tipo); fd.append("arquivo", arquivo); return envio.enviar("/api/protocolos/7/pecas", fd); },
      aoAcabar: ({ entraram, ...fim }) => acabou({ entraram: entraram.map(f => f.name), ...fim }),
    });
    return (
      <>
        <input type="file" multiple aria-label="Documentos" onChange={ev => fila.juntar([...ev.target.files!], "anexo")} />
        <FilaDoEnvio fila={fila} />
        <p data-testid="andando">{fila.andando ? "andando" : "parada"}</p>
      </>
    );
  }
  const soltar = (...nomes: string[]) => fireEvent.change(screen.getByLabelText("Documentos"), { target: { files: nomes.map(pdf) } });
  const fichas = () => [...document.querySelectorAll(".k-anexo-arquivo")].map(x => (x.textContent ?? "").replace(/Tentar novamente$/, ""));
  const andando = () => screen.getByTestId("andando").textContent;
  const fins = () => acabou.mock.calls.map(c => c[0]);

  it("um por vez; o recusado fica com o motivo, e os outros seguem; no fim, o que entrou e quantos restam", async () => {
    render(<Tela><Documentos /></Tela>);
    soltar("a.pdf", "b.pdf", "c.pdf");
    expect(Subida.todas).toHaveLength(1);
    expect(Subida.todas[0].dados!.get("tipo")).toBe("anexo");
    expect(fichas()).toEqual([]);                                   // o que acaba logo nao faz a tela pular
    await passar(MS_ATE_MOSTRAR);
    expect(fichas()).toEqual(["a.pdfEnviando…", "b.pdfNa fila", "c.pdfNa fila"]);
    await Subida.todas[0].responde(415, { detail: "O PDF está protegido por senha" });
    expect(fichas()).toEqual(["b.pdfEnviando…", "a.pdfO PDF está protegido por senha", "c.pdfNa fila"]);
    await Subida.todas[1].responde(200, {});
    expect(fins()).toEqual([]);
    await Subida.todas[2].responde(200, {});
    expect(fins()).toEqual([{ entraram: ["b.pdf", "c.pdf"], restam: 1 }]);
    await passar(MS_A_VISTA);
    expect(fichas()).toEqual(["a.pdfO PDF está protegido por senha"]);
    expect(andando()).toBe("parada");
  });

  it("Tentar novamente manda o mesmo, com o foco de volta a quem escolheu; desistir também diz que acabou", async () => {
    render(<Tela><Documentos /></Tela>);
    const campo = screen.getByLabelText("Documentos");
    campo.focus();
    soltar("a.pdf", "b.pdf");
    for (const s of [0, 1]) await Subida.todas[s].responde(503, { detail: "Banco de dados ocupado" });
    const [tentar] = screen.getAllByRole("button", { name: "Tentar novamente" });
    tentar.focus();
    fireEvent.click(tentar);
    expect(document.activeElement).toBe(campo);
    expect((Subida.todas[2].dados!.get("arquivo") as File).name).toBe("a.pdf");
    await Subida.todas[2].responde(200, {});
    expect(fichas()).toEqual(["b.pdfBanco de dados ocupado"]);
    fireEvent.click(screen.getByRole("button", { name: "Desistir de b.pdf" }));
    expect(fichas()).toEqual([]);
    expect(fins()).toEqual([{ entraram: [], restam: 2 }, { entraram: ["a.pdf"], restam: 1 }, { entraram: [], restam: 0 }]);
  });

  it("os que chegam no meio, ou durante a releitura do fim, entram na mesma fila; a resposta que se perdeu não segura os outros", async () => {
    let reler!: () => void;
    acabou.mockImplementationOnce(() => new Promise<void>(ok => { reler = ok; }));
    render(<Tela><Documentos /></Tela>);
    soltar("a.pdf");
    soltar("b.pdf");
    expect(Subida.todas).toHaveLength(1);
    await Subida.todas[0].responde(200, {});
    Subida.todas[1].subiu(MB, MB);
    await Subida.todas[1].cai();
    expect(fins()).toEqual([{ entraram: ["a.pdf"], restam: 1 }]);
    expect(andando()).toBe("andando");
    soltar("c.pdf");
    expect(Subida.todas).toHaveLength(2);
    await act(async () => reler());
    expect((Subida.todas[2].dados!.get("arquivo") as File).name).toBe("c.pdf");
    await Subida.todas[2].responde(200, {});
    expect(fins()[1]).toEqual({ entraram: ["c.pdf"], restam: 1 });
    expect(andando()).toBe("parada");
  });

  it("o arquivo salvo por cima e escolhido de novo toma o lugar da ficha recusada", async () => {
    render(<Tela><Documentos /></Tela>);
    fireEvent.change(screen.getByLabelText("Documentos"), { target: { files: [salvoPorCima("a.pdf"), pdf("b.pdf")] } });
    await Subida.todas[0].cai();
    await passar(0);
    await Subida.todas[1].responde(200, {});
    expect(fichas()).toEqual([`a.pdf${ARQUIVO_MUDOU}`]);
    soltar("a.pdf");
    await Subida.todas[2].responde(200, {});
    await passar(MS_A_VISTA);
    expect(fichas()).toEqual([]);
    expect(fins().at(-1)).toEqual({ entraram: ["a.pdf"], restam: 0 });
  });

  const mensagens = () => [...document.querySelectorAll(".k-toast")].map(m => [".k-toast__titulo", ".k-toast__texto"].map(c => m.querySelector(c)?.textContent));

  it("quem sai da página não para a fila, e lê o que foi recusado numa mensagem só, com os nomes", async () => {
    const { rerender } = render(<Tela><Documentos /></Tela>);
    soltar("a.pdf", "b.pdf", "c.pdf", "d.pdf");
    rerender(<Tela><p>Outra página</p></Tela>);
    await Subida.todas[0].responde(415, { detail: "O PDF está protegido por senha" });
    expect(mensagens()).toEqual([["Não foi possível enviar a.pdf", "O PDF está protegido por senha."]]);
    await Subida.todas[1].responde(200, {});
    await Subida.todas[2].responde(413, { detail: "Arquivo grande demais" });
    await Subida.todas[3].responde(415, { detail: "O PDF está protegido por senha" });
    expect(mensagens()).toEqual([["Não foi possível enviar 3 arquivos", "a.pdf, d.pdf: O PDF está protegido por senha. c.pdf: Arquivo grande demais."]]);
    expect(fins()).toEqual([{ entraram: ["b.pdf"], restam: 3 }]);
  });

  it("quem sai da página com a fila andando ainda é perguntado ao fechar a aba, até o último; o recusado não segura", async () => {
    const { rerender } = render(<Tela><Documentos /></Tela>);
    soltar("a.pdf", "b.pdf");
    rerender(<Tela><p>Outra página</p></Tela>);
    expect(recarregarPergunta()).toBe(true);
    await Subida.todas[0].responde(415, { detail: "O PDF está protegido por senha" });
    expect(recarregarPergunta()).toBe(true);
    await Subida.todas[1].responde(200, {});
    expect(recarregarPergunta()).toBe(false);
  });

  it("a recusa que acabou de chegar vai com quem sai: a página pode trocar de passo sozinha antes de alguém a ler", async () => {
    const { rerender } = render(<Tela><Documentos /></Tela>);
    soltar("a.pdf", "b.pdf");
    await Subida.todas[0].responde(415, { detail: "O PDF está protegido por senha" });
    await Subida.todas[1].responde(200, {});
    expect(mensagens()).toEqual([]);
    rerender(<Tela><p>O passo seguinte</p></Tela>);
    expect(mensagens()).toEqual([["Não foi possível enviar a.pdf", "O PDF está protegido por senha."]]);
  });

  it("a recusa que já se leu não vai atrás de quem sai", async () => {
    const { rerender } = render(<Tela><Documentos /></Tela>);
    soltar("a.pdf");
    await Subida.todas[0].responde(415, { detail: "O PDF está protegido por senha" });
    await passar(10_000);
    rerender(<Tela><p>Outra página</p></Tela>);
    expect(mensagens()).toEqual([]);
  });

  describe("a resposta que se perde", () => {
    const servidor = { tem: null as object | null, fora: true };
    beforeEach(() => { Object.assign(servidor, { tem: null, fora: true }); });
    const entrou = vi.fn(async () => { if (servidor.fora) throw new ApiErro(0, "Sem conexão com o servidor."); return servidor.tem; });
    beforeEach(() => { entrou.mockClear(); });
    const lidos: unknown[] = [];
    beforeEach(() => { lidos.length = 0; });
    /** `reenvia`: a rota reconhece o PDF que ja' tem, e a pergunta e' o proprio envio. */
    function Notas({ reenvia }: { reenvia?: boolean }) {
      const fila = useFilaDeEnvio({
        enviar: async (envio, arquivo) => {
          const fd = new FormData(); fd.append("arquivo", arquivo);
          lidos.push(await envio.enviar("/api/medicoes/7/notas", fd, entrou, { ...(reenvia && { reenvia: (r: object) => ({ ...r, repetido: false }) }) }));
        },
        aoAcabar: ({ entraram, ...fim }) => acabou({ entraram: entraram.map(f => f.name), ...fim }),
      });
      return <><input type="file" multiple aria-label="Documentos" onChange={ev => fila.juntar([...ev.target.files!], undefined)} /><FilaDoEnvio fila={fila} /></>;
    }
    const cair = async (i: number) => { Subida.todas[i].subiu(MB, MB); await Subida.todas[i].cai(); };

    it("com o servidor de volta, a ficha vermelha sai e a tela trata a resposta como se tivesse chegado agora", async () => {
      render(<Tela><Notas /></Tela>);
      soltar("a.pdf");
      await cair(0);
      expect(fichas()).toEqual([`a.pdf${SEM_RESPOSTA_DO_ENVIO}`]);
      await passar(3000);
      expect(fichas()).toHaveLength(1);
      Object.assign(servidor, { fora: false, tem: { numero: 171 } });
      await passar(1000);
      expect(fichas()).toEqual([]);
      expect(lidos).toEqual([{ numero: 171 }]);
      expect(fins().at(-1)).toEqual({ entraram: ["a.pdf"], restam: 0 });
      expect(Subida.todas).toHaveLength(1);
    });

    it("quem desiste no X continua sabendo do que entrou", async () => {
      render(<Tela><Notas /></Tela>);
      soltar("a.pdf");
      await cair(0);
      fireEvent.click(screen.getByRole("button", { name: "Desistir de a.pdf" }));
      Object.assign(servidor, { fora: false, tem: { numero: 171 } });
      await passar(1000);
      expect(lidos).toEqual([{ numero: 171 }]);
      expect(fins().at(-1)).toEqual({ entraram: ["a.pdf"], restam: 0 });
    });

    it("onde o servidor reconhece o arquivo que já tem, perguntar é mandar de novo: a tela trata a resposta como a do primeiro envio", async () => {
      render(<Tela><Notas reenvia /></Tela>);
      soltar("a.pdf");
      await cair(0);
      expect(Subida.todas).toHaveLength(2);                          // a pergunta, na hora: a rede ainda nao voltou
      await Subida.todas[1].cai();
      await passar(1000);
      expect((Subida.todas[2].dados!.get("arquivo") as File).name).toBe("a.pdf");
      await Subida.todas[2].responde(200, { numero: 171, repetido: true });
      expect(lidos).toEqual([{ numero: 171, repetido: false }]);
      expect(fichas()).toEqual([]);
      expect(entrou).not.toHaveBeenCalled();
    });

    it("o que nem chegou a subir inteiro não vai sozinho depois: não há dúvida a tirar, e quem manda é a pessoa", async () => {
      render(<Tela><Notas reenvia /></Tela>);
      soltar("a.pdf");
      Subida.todas[0].subiu(1, MB);
      await Subida.todas[0].cai();
      expect(fichas()).toEqual(["a.pdfSem conexão com o servidor."]);
      await passar(60_000);
      expect(Subida.todas).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      await Subida.todas[1].responde(200, { numero: 171 });
      expect(fins().at(-1)).toEqual({ entraram: ["a.pdf"], restam: 0 });
    });

    it("quem saiu da página com a dúvida lê que o arquivo entrou, em vez de a mensagem só sumir", async () => {
      const { rerender } = render(<Tela><Notas reenvia /></Tela>);
      soltar("a.pdf");
      await cair(0);
      await Subida.todas[1].cai();
      rerender(<Tela><p>Outra página</p></Tela>);
      expect(mensagens()).toEqual([["Confira se a.pdf entrou", SEM_RESPOSTA_DO_ENVIO]]);
      await passar(1000);
      await Subida.todas[2].responde(200, { numero: 171, repetido: true });
      expect(mensagens()).toEqual([["Documento anexado.", "a.pdf"]]);
    });

    it("e quem desiste no X para isso: ninguém manda o que ele largou", async () => {
      render(<Tela><Notas reenvia /></Tela>);
      soltar("a.pdf");
      await cair(0);
      await Subida.todas[1].cai();
      fireEvent.click(screen.getByRole("button", { name: "Desistir de a.pdf" }));
      await passar(5000);
      expect(Subida.todas).toHaveLength(2);
      expect(lidos).toEqual([]);
    });
  });
});

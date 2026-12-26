import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

import ComporEmail from "./ComporEmail";
import EmailEnvio, { type Mensagem } from "./EmailEnvio";

// Os dois e-mails do sistema (o do kit e o da identidade antiga) têm o mesmo campo de destinatário: a regra se prova nos dois.
const CONTATOS = [
  { nome: "Fiscal da Obra de Exemplo", email: "fiscal.obra@orgao-a.exemplo.com.br" },
  { nome: "Mariana do Orgao", email: "mariana@orgao-a.exemplo.com.br" },
];
const INICIAL: Mensagem = { para: ["protocolo@orgao-a.exemplo.com.br"], copia: [], cco: [], assunto: "Nota", corpo: "Prezados," };
const TELAS = [
  ["EmailEnvio", "Cc", (aoEnviar: (m: Mensagem) => void) => (
    <EmailEnvio inicial={INICIAL} aoEnviar={aoEnviar} pe={(enviar, descartar) => <>{descartar}<button type="button" onClick={enviar}>Enviar</button></>} />)],
  ["ComporEmail", "Cc: digite um nome ou e-mail", (aoEnviar: (m: Mensagem) => void) => (
    <ComporEmail inicial={INICIAL} anexos={[]} ocupado={false} aoEnviar={aoEnviar} aoDescartar={() => {}} />)],
] as const;

describe.each(TELAS)("destinatários em %s", (_nome, rotulo, tela) => {
  const aoEnviar = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    api.mockImplementation((caminho: string) => {
      if (!caminho.startsWith("/api/correio/contatos?q=")) return Promise.resolve([]);
      const q = decodeURIComponent(caminho.split("q=")[1]).toLowerCase();
      return Promise.resolve(CONTATOS.filter(c => c.email.includes(q) || c.nome.toLowerCase().includes(q)));
    });
    render(tela(aoEnviar));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); api.mockReset(); aoEnviar.mockReset(); });

  const cc = () => screen.getByLabelText(rotulo) as HTMLInputElement;
  const escrever = (texto: string) => fireEvent.change(cc(), { target: { value: texto } });
  const esperarLista = () => act(() => vi.advanceTimersByTimeAsync(250));
  const tecla = (key: string) => fireEvent.keyDown(cc(), { key });
  const enviado = () => {
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    return aoEnviar.mock.calls.at(-1)?.[0] as Mensagem | undefined;
  };

  it.each(["Enter", "Tab", ";", ","])("o endereço digitado por inteiro entra com %s, mesmo com a lista do começo da palavra aberta", async (key) => {
    escrever("fis");
    await esperarLista();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    escrever("fiscal.novo@orgao-b.exemplo.com.br");
    tecla(key);
    expect(enviado()?.copia).toEqual(["fiscal.novo@orgao-b.exemplo.com.br"]);
  });

  it("o endereço digitado que está contido no de outra pessoa entra como foi digitado", async () => {
    escrever("ana@orgao-a.exemplo.com.br");
    await esperarLista();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    tecla("Enter");
    expect(enviado()?.copia).toEqual(["ana@orgao-a.exemplo.com.br"]);
  });

  it("a sugestão entra quando é escolhida, com a seta ou com o clique", async () => {
    escrever("orgao");
    await esperarLista();
    tecla("ArrowDown"); tecla("ArrowDown"); tecla("Enter");
    escrever("fis");
    await esperarLista();
    fireEvent.mouseDown(screen.getByRole("option"));
    expect(enviado()?.copia).toEqual(["mariana@orgao-a.exemplo.com.br", "fiscal.obra@orgao-a.exemplo.com.br"]);
  });

  it("a seta para cima começa pela última sugestão", async () => {
    escrever("orgao");
    await esperarLista();
    tecla("ArrowUp"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["mariana@orgao-a.exemplo.com.br"]);
  });

  it("continuar digitando desfaz a escolha da seta, e o mouse parado sobre a lista não escolhe", async () => {
    escrever("fis");
    await esperarLista();
    tecla("ArrowDown");
    escrever("fiscal.novo@orgao-b.exemplo.com.br");
    fireEvent.mouseEnter(screen.getByRole("option"));
    tecla("Enter");
    expect(enviado()?.copia).toEqual(["fiscal.novo@orgao-b.exemplo.com.br"]);
  });

  it("texto incompleto não vira ninguém nem some: fica no campo, e a tela diz o que fazer", async () => {
    escrever("fis");
    await esperarLista();
    tecla("Enter");
    expect(cc().value).toBe("fis");
    expect(cc().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(cc().getAttribute("aria-describedby") ?? "")?.textContent)
      .toContain("Não entrou como destinatário: fis. Digite o e-mail inteiro, escolha a pessoa na lista ou apague.");
    // a lista continua aberta para a escolha, e voltar a digitar tira o aviso
    expect(screen.getAllByRole("option")).toHaveLength(1);
    escrever("fisc");
    expect(cc().getAttribute("aria-invalid")).toBeNull();
  });

  it("o aviso manda escolher na lista, e ela está lá: ao voltar ao campo, com a seta e com o Enter", async () => {
    escrever("mari");
    await esperarLista();
    const botao = screen.getByRole("button", { name: "Enviar" });
    apertar(botao); await esperarLista();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    soltar(botao); await esperarLista();
    expect(document.activeElement).toBe(cc());
    expect(screen.getAllByRole("option")).toHaveLength(1);
    for (const key of ["ArrowDown", "Enter"]) {
      tecla("Escape");
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      tecla(key); await esperarLista();
      expect(screen.getAllByRole("option")).toHaveLength(1);
    }
    tecla("ArrowDown"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["mariana@orgao-a.exemplo.com.br"]);
  });

  it("a lista e o aviso ficam na mesma caixa do campo, a lista embaixo do aviso", async () => {
    escrever("mari");
    await esperarLista();
    tecla("Enter");
    const aviso = document.getElementById(cc().getAttribute("aria-describedby") ?? "");
    const caixa = cc().closest(".medicao-email__valor, .ol-coluna");
    expect(caixa?.contains(aviso)).toBe(true);
    expect(caixa?.contains(screen.getByRole("listbox"))).toBe(true);
  });

  it("o Tab com texto incompleto segue para o próximo campo, com o aviso", () => {
    escrever("fiscal@orgao");
    expect(tecla("Tab")).toBe(true);
    fireEvent.blur(cc());
    expect(cc().value).toBe("fiscal@orgao");
    expect(cc().getAttribute("aria-invalid")).toBe("true");
  });

  it("vários endereços colados entram todos, como o Outlook copia (nome e endereço, ponto e vírgula, vírgula ou espaço)", () => {
    escrever('Gestora do Contrato <gestora@orgao-b.exemplo.com.br>; "Substituto, Fiscal" <substituto@orgao-b.exemplo.com.br>, '
      + "'setor@orgao-b.exemplo.com.br' <setor@orgao-b.exemplo.com.br> <Obras@orgao-b.exemplo.com.br> engenharia@exemplo.com.br");
    tecla("Enter");
    expect(cc().value).toBe("");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br", "substituto@orgao-b.exemplo.com.br",
      "setor@orgao-b.exemplo.com.br", "obras@orgao-b.exemplo.com.br", "engenharia@exemplo.com.br"]);
  });

  it("colou e foi direto ao Enviar: os endereços entram ao sair do campo", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao-b.exemplo.com.br");
    fireEvent.blur(cc());
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br", "fiscal@orgao-b.exemplo.com.br"]);
  });

  // o mouse de verdade: o campo perde o foco quando ele aperta, e o clique só chega quando ele solta
  const apertar = (alvo: HTMLElement) => act(() => { cc().focus(); fireEvent.mouseDown(alvo); cc().blur(); });
  const soltar = (alvo: HTMLElement) => { fireEvent.mouseUp(alvo); fireEvent.click(alvo); act(() => vi.advanceTimersByTime(1)); };

  it("com o mouse apertado a página não muda de altura: a ficha e o aviso esperam o clique, e o Enviar já leva o que entrou", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao-b");
    const botao = screen.getByRole("button", { name: "Enviar" });
    apertar(botao);
    expect(screen.queryByTitle("gestora@orgao-b.exemplo.com.br")).toBeNull();
    expect(cc().getAttribute("aria-invalid")).toBeNull();
    soltar(botao);
    expect(screen.getByTitle("gestora@orgao-b.exemplo.com.br")).toBeTruthy();
    expect(cc().value).toBe("fiscal@orgao-b");
    expect(cc().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(cc());
    expect(aoEnviar).not.toHaveBeenCalled();
    escrever("fiscal@orgao-b.exemplo.com.br");
    apertar(botao); soltar(botao);
    expect(aoEnviar.mock.calls).toHaveLength(1);
    expect(aoEnviar.mock.calls[0][0].copia).toEqual(["gestora@orgao-b.exemplo.com.br", "fiscal@orgao-b.exemplo.com.br"]);
    expect(cc().value).toBe("");
  });

  it("o clique em outro lugar da página confirma o texto depois que o mouse solta", () => {
    escrever("fiscal@orgao-b.exemplo.com.br");
    const assunto = screen.getByLabelText("Assunto");
    apertar(assunto);
    expect(cc().value).toBe("fiscal@orgao-b.exemplo.com.br");
    soltar(assunto);
    expect(cc().value).toBe("");
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br"]);
  });

  it("tirar uma ficha com texto no campo tira a ficha e põe o endereço escrito", () => {
    escrever("gestora@orgao-b.exemplo.com.br");
    tecla("Enter");
    escrever("fiscal@orgao-b.exemplo.com.br");
    const tirar = screen.getByRole("button", { name: "Remover gestora@orgao-b.exemplo.com.br" });
    apertar(tirar); soltar(tirar);
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br"]);
  });

  it("o que não se reconhece fica no campo com o aviso e segura o Enviar; o resto entra", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao-b; Setor de Obras");
    tecla("Enter");
    expect(screen.getByTitle("gestora@orgao-b.exemplo.com.br")).toBeTruthy();
    expect(cc().value).toBe("fiscal@orgao-b; Setor de Obras");
    expect(document.getElementById(cc().getAttribute("aria-describedby") ?? "")?.textContent)
      .toContain("Não entrou como destinatário: fiscal@orgao-b; Setor de Obras.");
    expect(enviado()).toBeUndefined();
    expect(document.activeElement).toBe(cc());
    escrever("");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br"]);
  });

  it.each(["fiscal obra@orgao-b.exemplo.com.br", "fiscal@orgao-b.mt gov.br", "fiscal@orgao-b.mt gov.br <gestora@orgao-b.exemplo.com.br>"])(
    "o espaço no meio do endereço não põe outro endereço no lugar: %s", (texto) => {
      escrever(texto);
      tecla("Enter");
      expect(cc().value).toBe(texto);
      expect(cc().getAttribute("aria-invalid")).toBe("true");
      expect(enviado()).toBeUndefined();
      escrever("");
      expect(enviado()?.copia).toEqual([]);
    });

  it.each(["fiscal@orgao-b.exemplo.com.br<mailto:fiscal@orgao-b.exemplo.com.br>", "Fiscal da Obra <mailto:fiscal@orgao-b.exemplo.com.br>",
    "Fiscal da Obra <fiscal@orgao-b.exemplo.com.br<mailto:fiscal@orgao-b.exemplo.com.br>>",
    "mailto:fiscal@orgao-b.exemplo.com.br", "fiscal@orgao-b.exemplo.com.br\u200b", "\u202afiscal@orgao-b.exemplo.com.br\u202c \u200b"])(
    "o link e o caractere invisível que vêm na cópia não entram no endereço: %j", (texto) => {
      escrever(texto);
      tecla("Enter");
      expect(cc().value).toBe("");
      expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br"]);
    });

  it.each(["E-mail:fiscal@orgao-b.exemplo.com.br", "[fiscal@orgao-b.exemplo.com.br]", "“fiscal@orgao-b.exemplo.com.br”",
    "-fiscal@orgao-b.exemplo.com.br", "mailto:fiscal@orgao-b.exemplo.com.br?subject=Nota", "fiscal@orgao-b..exemplo.com.br"])(
    "o que vem grudado no endereço fica no campo com o aviso: %s", (texto) => {
      escrever(texto);
      tecla("Enter");
      expect(cc().value).toBe(texto);
      expect(cc().getAttribute("aria-invalid")).toBe("true");
      expect(enviado()).toBeUndefined();
    });

  it("só caractere invisível no campo sai sem aviso e não segura o Enviar", () => {
    escrever(" \u200b");
    fireEvent.blur(cc());
    expect(cc().value).toBe("");
    expect(enviado()?.copia).toEqual([]);
  });

  it("o nome colado que traz outro endereço não some: os dois aparecem", () => {
    escrever("gestora@orgao-b.exemplo.com.br <fiscal@orgao-b.exemplo.com.br>");
    tecla("Enter");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br", "fiscal@orgao-b.exemplo.com.br"]);
  });

  it("segurar a tecla de apagar para no campo vazio; um toque novo tira o último destinatário", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao-b.exemplo.com.br");
    tecla("Enter");
    for (let i = 0; i < 5; i++) fireEvent.keyDown(cc(), { key: "Backspace", repeat: true });
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br", "fiscal@orgao-b.exemplo.com.br"]);
    tecla("Backspace");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br"]);
  });

  it("o Esc com a lista aberta fecha só a lista: o navegador não recebe o Esc que fecharia a janela", async () => {
    escrever("mari");
    await esperarLista();
    expect(tecla("Escape")).toBe(false);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(cc().value).toBe("mari");
    expect(tecla("Escape")).toBe(true);
  });

  it("separador sozinho no campo sai sem aviso e não segura o Enviar", () => {
    escrever("; ");
    fireEvent.blur(cc());
    expect(cc().value).toBe("");
    expect(enviado()?.copia).toEqual([]);
  });

  it("descartar o e-mail limpa também o texto que ficou no campo", () => {
    escrever("fiscal@orgao-b");
    fireEvent.blur(cc());
    fireEvent.click(screen.getByRole("button", { name: /^Descartar/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar o e-mail" })[0]);   // a confirmação vem antes do botão do rodapé
    expect(cc().value).toBe("");
    expect(enviado()?.copia).toEqual([]);
  });
});

it("ComporEmail: o catálogo aberto com o mouse já traz o endereço que estava escrito, e salvar não o perde", async () => {
  api.mockResolvedValue([]);
  const aoEnviar = vi.fn();
  render(<ComporEmail inicial={INICIAL} anexos={[]} ocupado={false} aoEnviar={aoEnviar} aoDescartar={() => {}} />);
  const cc = screen.getByLabelText("Cc: digite um nome ou e-mail");
  fireEvent.change(cc, { target: { value: "fiscal@orgao-b.exemplo.com.br" } });
  const botao = screen.getByRole("button", { name: "Cc" });
  fireEvent.mouseDown(botao); fireEvent.blur(cc); fireEvent.mouseUp(botao); fireEvent.click(botao);
  await act(() => new Promise(r => setTimeout(r, 5)));
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  expect(aoEnviar.mock.calls[0][0].copia).toEqual(["fiscal@orgao-b.exemplo.com.br"]);
  cleanup(); api.mockReset();
});

it.each([["medicao.css", ".medicao-envio__entrada, .medicao-envio__assunto"], ["tokens.css", ".ol-entrada, .ol-assunto textarea"]])(
  "%s: o campo que o Enviar destaca para abaixo da barra presa ao alto (77 px)", (arquivo, seletor) => {
    const css = readFileSync(join(__dirname, arquivo), "utf8");
    const regra = css.slice(css.indexOf(`${seletor} {`)).split("}")[0];
    expect(css).toContain(`${seletor} {`);
    expect(Number(regra.match(/scroll-margin-block: (\d+)px/)?.[1] ?? 0)).toBeGreaterThan(77);
  });

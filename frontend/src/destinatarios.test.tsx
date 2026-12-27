import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESPERA_ENTRE_REMOCOES } from "./umaPorVez";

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
  // como o navegador: a tecla que o campo barra não escreve nada
  const digitar = (texto: string) => {
    for (const key of texto) if (tecla(key)) escrever(cc().value + key);
  };
  const aviso = () => document.getElementById(cc().getAttribute("aria-describedby") ?? "")?.textContent ?? "";
  const vermelhas = () => screen.queryAllByRole("button", { name: /^Corrigir / }).map(b => b.textContent);
  const recusado = (...textos: string[]) => {
    expect(vermelhas()).toEqual(textos);
    expect(cc().value).toBe("");
    expect(cc().getAttribute("aria-invalid")).toBe("true");
    expect(aviso()).toContain(`Não entrou como destinatário: ${textos.join("; ")}.`);
  };
  const tirarVermelha = (texto: string) => fireEvent.click(screen.getByRole("button", { name: `Remover ${texto}` }));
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

  it("texto incompleto não vira ninguém nem some: vira ficha vermelha, com o campo livre, e a tela diz o que fazer", async () => {
    escrever("fis");
    await esperarLista();
    tecla("Enter");
    recusado("fis");
    expect(aviso()).toContain("Clique na etiqueta vermelha para corrigir ou no X para tirar.");
    expect(enviado()).toBeUndefined();
    tirarVermelha("fis");
    expect(cc().getAttribute("aria-invalid")).toBeNull();
    expect(enviado()?.copia).toEqual([]);
  });

  it("a lista continua aberta para o texto que não entrou, e a escolha toma o lugar dele", async () => {
    digitar("fis");
    await esperarLista();
    tecla("Enter"); await esperarLista();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    tecla("ArrowDown"); tecla("Enter");
    expect(vermelhas()).toEqual([]);
    expect(enviado()?.copia).toEqual(["fiscal.obra@orgao-a.exemplo.com.br"]);
  });

  it("a escolha na lista só toma o lugar do texto que a lista procurou", async () => {
    escrever("gestora@orgao"); tecla("Enter");
    escrever("mari");
    await esperarLista();
    escrever("");
    fireEvent.mouseDown(screen.getByRole("option"));
    recusado("gestora@orgao");
  });

  it.each([
    ["mar;gestora@orgao-b.exemplo.com.br", ["gestora@orgao-b.exemplo.com.br"], ["mar"]],
    ["fiscal@orgao; gestora@orgao-b.exemplo.com.br", ["gestora@orgao-b.exemplo.com.br"], ["fiscal@orgao"]],
    ["nome,sobrenome@orgao-b.exemplo.com.br", [], ["nome,sobrenome@orgao-b.exemplo.com.br"]],
    ["fiscal@orgao-b.mt,gov.br", [], ["fiscal@orgao-b.mt,gov.br"]],
    ["gestora@orgao-b.exemplo.com.br, nome,sobrenome@orgao-b.exemplo.com.br", ["gestora@orgao-b.exemplo.com.br"], ["nome,sobrenome@orgao-b.exemplo.com.br"]],
  ])("o separador digitado não junta nem põe um endereço que ninguém digitou: %s", (texto, entram, ficam) => {
    digitar(texto);
    tecla("Enter");
    expect(enviado()?.copia).toBeUndefined();
    recusado(...ficam);
    ficam.forEach(tirarVermelha);
    expect(enviado()?.copia).toEqual(entram);
  });

  it("depois do texto recusado, o próximo endereço digitado entra sozinho, sem se juntar a ele", () => {
    digitar("fiscal"); tecla("Enter");
    digitar("fiscal@orgao-b.exemplo.com.br"); tecla("Enter");
    expect(enviado()?.copia).toBeUndefined();
    recusado("fiscal");
    tirarVermelha("fiscal");
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br"]);
  });

  it("a vírgula com espaço separa enquanto se digita; colada, fica escrita até o Enter", () => {
    digitar("fiscal@orgao-b.exemplo.com,");
    expect(cc().value).toBe("fiscal@orgao-b.exemplo.com,");
    digitar(" ");
    expect(cc().value).toBe("");
    expect(screen.getByTitle("fiscal@orgao-b.exemplo.com")).toBeTruthy();
    digitar("a@orgao-b.exemplo.com,b@orgao-b.exemplo.com"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com", "a@orgao-b.exemplo.com", "b@orgao-b.exemplo.com"]);
  });

  it("depois do .br nada continua: a vírgula fecha o endereço, e a lista abre para o próximo nome", async () => {
    digitar("fiscal@orgao-b.exemplo.com.br,mar");
    expect(cc().value).toBe("mar");
    await esperarLista();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    escrever(""); digitar("a@orgao-b.exemplo.com.br,b@orgao-b.exemplo.com.br"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br", "a@orgao-b.exemplo.com.br", "b@orgao-b.exemplo.com.br"]);
  });

  it("o clique na ficha vermelha devolve o texto ao campo, com o foco, e confirma o que estava escrito", () => {
    escrever("nome,sobrenome@orgao-b.exemplo.com.br"); tecla("Enter");
    escrever("gestora@orgao-b.exemplo.com.br");
    const ficha = screen.getByRole("button", { name: "Corrigir nome,sobrenome@orgao-b.exemplo.com.br" });
    apertar(ficha); soltar(ficha);
    expect(cc().value).toBe("nome,sobrenome@orgao-b.exemplo.com.br");
    expect(document.activeElement).toBe(cc());
    expect(cc().getAttribute("aria-invalid")).toBeNull();
    escrever("nome.sobrenome@orgao-b.exemplo.com.br"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br", "nome.sobrenome@orgao-b.exemplo.com.br"]);
  });

  it("no campo vazio, a tecla de apagar devolve o texto recusado para corrigir, e não tira destinatário", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao"); tecla("Enter");
    expect(tecla("Backspace")).toBe(false);          // barrada: senão o navegador comeria a última letra do texto devolvido
    expect(cc().value).toBe("fiscal@orgao");
    expect(vermelhas()).toEqual([]);
    escrever("");
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br"]);
  });

  it("a lista do texto que não entrou volta com o foco e com a seta", async () => {
    escrever("mari");
    await esperarLista();
    const botao = screen.getByRole("button", { name: "Enviar" });
    apertar(botao); await esperarLista();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    soltar(botao); await esperarLista();
    expect(document.activeElement).toBe(cc());
    expect(screen.getAllByRole("option")).toHaveLength(1);
    tecla("Escape");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    tecla("ArrowDown"); await esperarLista();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    tecla("ArrowDown"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["mariana@orgao-a.exemplo.com.br"]);
  });

  it("a lista e o aviso ficam na mesma caixa do campo, a lista embaixo do aviso", async () => {
    escrever("mari");
    await esperarLista();
    tecla("Enter");
    const caixa = cc().closest(".medicao-email__valor, .ol-coluna");
    expect(caixa?.contains(document.getElementById(cc().getAttribute("aria-describedby") ?? ""))).toBe(true);
    expect(caixa?.contains(screen.getByRole("listbox"))).toBe(true);
  });

  it("o Tab com texto incompleto segue para o próximo campo, com o aviso", () => {
    escrever("fiscal@orgao");
    expect(tecla("Tab")).toBe(true);
    fireEvent.blur(cc());
    recusado("fiscal@orgao");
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

  // como o navegador na troca de janela: o campo recebe o blur e continua sendo o elemento ativo
  const trocarDeJanela = () => { fireEvent.blur(cc()); act(() => vi.advanceTimersByTime(500)); fireEvent.focus(cc()); };

  it.each([["joao.", "silva@orgao-b.exemplo.com.br"], ["obras-", "publicas@orgao-b.exemplo.com.br"], ["fiscal@prefeitura", ".mt.gov.br"],
    ["fiscal@orgao-b.mt", ".gov.br"]])(
    "trocar de janela no meio do endereço não o parte em dois: %s + %s", (antes, depois) => {
      act(() => cc().focus());
      digitar(antes);
      trocarDeJanela();
      expect(cc().value).toBe(antes);
      expect(vermelhas()).toEqual([]);
      digitar(depois); tecla("Enter");
      expect(enviado()?.copia).toEqual([antes + depois]);
    });

  it("trocou de janela e, na volta, foi para outro campo: o texto se confirma como em toda saída", () => {
    act(() => cc().focus());
    digitar("fiscal@orgao");
    trocarDeJanela();
    act(() => screen.getByLabelText("Assunto").focus());
    recusado("fiscal@orgao");
  });

  // como o navegador: a colagem que o campo barra não escreve nada; a outra entra onde está o cursor
  const colar = (colado: string, inicio = cc().value.length, fim = inicio) => {
    cc().setSelectionRange(inicio, fim);
    if (fireEvent.paste(cc(), { clipboardData: { getData: () => colado } })) escrever(cc().value.slice(0, inicio) + colado + cc().value.slice(fim));
  };

  const INTEIRO = "ana@orgao-b.exemplo.com.br", SEGUINTE = "bia@orgao-b.exemplo.com.br";
  it.each([["digita", () => digitar(SEGUINTE)], ["cola", () => colar(SEGUINTE)], ["cola com o nome", () => colar(`Bia Exemplo <${SEGUINTE}>`)]])(
    "terminou um endereço, foi a outra janela e na volta %s o seguinte: entram os dois", (_como, por) => {
      act(() => cc().focus());
      digitar(INTEIRO);
      trocarDeJanela();
      por(); tecla("Enter");
      expect(enviado()?.copia).toEqual([INTEIRO, SEGUINTE]);
    });

  it("terminou um endereço, foi a outra janela e na volta começa um nome: a lista é a do nome, e nada se junta ao endereço", async () => {
    act(() => cc().focus());
    digitar(INTEIRO);
    trocarDeJanela();
    digitar("mar");
    expect(cc().value).toBe("mar");
    await esperarLista();
    fireEvent.mouseDown(screen.getByRole("option"));
    expect(enviado()?.copia).toEqual([INTEIRO, "mariana@orgao-a.exemplo.com.br"]);
  });

  it("na volta, apagar uma letra do endereço inteiro o corrige, sem o confirmar", () => {
    act(() => cc().focus());
    digitar(`${INTEIRO}r`);
    trocarDeJanela();
    escrever(INTEIRO);
    expect(cc().value).toBe(INTEIRO);
    tecla("Enter");
    expect(enviado()?.copia).toEqual([INTEIRO]);
  });

  it("o endereço com o nome, colado atrás de um endereço inteiro, não prende os dois", () => {
    digitar(INTEIRO); colar(`Bia Exemplo <${SEGUINTE}>`); tecla("Enter");
    expect(enviado()?.copia).toEqual([INTEIRO, SEGUINTE]);
  });

  it.each(["mar", "joao."])("o endereço inteiro colado atrás de um pedaço escrito não se junta a ele nem entra sozinho: %s", (pedaco) => {
    digitar(pedaco);
    colar("silva@orgao-b.exemplo.com.br"); tecla("Enter");
    recusado(`${pedaco} silva@orgao-b.exemplo.com.br`);
    expect(enviado()).toBeUndefined();
  });

  it("o endereço inteiro colado antes de um pedaço escrito também não se junta a ele", () => {
    digitar("mar");
    colar("silva@orgao-b.exemplo.com", 0); tecla("Enter");
    recusado("silva@orgao-b.exemplo.com mar");
  });

  it("o resto do endereço colado completa o que estava escrito", () => {
    digitar("fiscal"); colar("@orgao-b.exemplo.com.br"); tecla("Enter");
    digitar("obras"); colar("-publicas@orgao-b.exemplo.com.br"); tecla("Enter");
    expect(enviado()?.copia).toEqual(["fiscal@orgao-b.exemplo.com.br", "obras-publicas@orgao-b.exemplo.com.br"]);
  });

  it("os endereços colados um atrás do outro, em linhas ou por cima do que estava escrito entram todos", () => {
    colar("a@orgao-b.exemplo.com.br"); colar("b@orgao-b.exemplo.com.br\r\nc@orgao-b.exemplo.com.br"); tecla("Enter");
    digitar("mar"); colar("d@orgao-b.exemplo.com.br", 0, 3); tecla("Enter");
    expect(enviado()?.copia).toEqual(["a", "b", "c", "d"].map(n => `${n}@orgao-b.exemplo.com.br`));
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
    recusado("fiscal@orgao-b");
    expect(document.activeElement).toBe(cc());
    expect(aoEnviar).not.toHaveBeenCalled();
    tirarVermelha("fiscal@orgao-b");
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

  it("o que não se reconhece vira ficha vermelha com o aviso e segura o Enviar; o resto entra", () => {
    escrever("gestora@orgao-b.exemplo.com.br; fiscal@orgao-b; Setor de Obras");
    tecla("Enter");
    expect(screen.getByTitle("gestora@orgao-b.exemplo.com.br")).toBeTruthy();
    recusado("fiscal@orgao-b", "Setor de Obras");
    expect(enviado()).toBeUndefined();
    expect(document.activeElement).toBe(cc());
    tirarVermelha("fiscal@orgao-b");
    expect(enviado()).toBeUndefined();
    // o clique seguinte so' vale depois da espera: antes, e' o segundo de um clique duplo
    const agora = vi.spyOn(performance, "now").mockReturnValue(performance.now() + ESPERA_ENTRE_REMOCOES * 2);
    tirarVermelha("Setor de Obras");
    agora.mockRestore();
    expect(enviado()?.copia).toEqual(["gestora@orgao-b.exemplo.com.br"]);
  });

  it.each(["fiscal obra@orgao-b.exemplo.com.br", "fiscal@orgao-b.mt gov.br", "fiscal@orgao-b.mt gov.br <gestora@orgao-b.exemplo.com.br>"])(
    "o espaço no meio do endereço não põe outro endereço no lugar: %s", (texto) => {
      escrever(texto);
      tecla("Enter");
      recusado(texto);
      expect(enviado()).toBeUndefined();
      tirarVermelha(texto);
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
    "-fiscal@orgao-b.exemplo.com.br", "mailto:fiscal@orgao-b.exemplo.com.br?subject=Nota", "fiscal@orgao-b..exemplo.com.br",
    "obras\u00adpublicas@orgao-b.exemplo.com.br"])(          // o hífen que o PDF esconde: sem ele o endereço seria outro
    "o que vem grudado no endereço não entra, e a tela avisa: %s", (texto) => {
      escrever(texto);
      tecla("Enter");
      recusado(texto.replace("mailto:", ""));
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

  it("descartar o e-mail limpa também o texto que não entrou", () => {
    escrever("fiscal@orgao-b");
    fireEvent.blur(cc());
    fireEvent.click(screen.getByRole("button", { name: /^Descartar/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar o e-mail" })[0]);   // a confirmação vem antes do botão do rodapé
    expect(cc().value).toBe("");
    expect(vermelhas()).toEqual([]);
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
  "%s: o campo que o Enviar destaca fica com o aviso, embaixo dele, à vista", (arquivo, seletor) => {
    const css = readFileSync(join(__dirname, arquivo), "utf8");
    const regra = css.slice(css.indexOf(`${seletor} {`)).split("}")[0];
    expect(css).toContain(`${seletor} {`);
    expect(Number(regra.match(/scroll-margin-bottom: (\d+)px/)?.[1] ?? 0)).toBeGreaterThan(77);
  });

it("o aviso do e-mail no kit sai em vermelho, como o erro de campo da casa: destinatário e assunto", () => {
  api.mockResolvedValue([]);
  render(<EmailEnvio inicial={{ ...INICIAL, para: [], assunto: "" }} aoEnviar={() => {}} pe={enviar => <button type="button" onClick={enviar}>Enviar</button>} />);
  const cc = screen.getByLabelText("Cc");
  fireEvent.change(cc, { target: { value: "fiscal@orgao" } });
  fireEvent.keyDown(cc, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  const vermelho = readFileSync(join(__dirname, "medicao.css"), "utf8").match(/^(.*k-campo__mensagem) \{ color: var\(--ta-vermelho-700\); \}/m)?.[1] ?? ".nenhuma-regra";
  const avisos = [...document.querySelectorAll(".k-campo__mensagem")];
  expect(avisos).toHaveLength(3);
  expect(avisos.filter(a => !a.matches(vermelho)).map(a => a.textContent)).toEqual([]);
  cleanup(); api.mockReset();
});

it("tokens.css: o endereço comprido quebra dentro do aviso, em vez de sair da caixa na tela estreita", () => {
  expect(readFileSync(join(__dirname, "tokens.css"), "utf8")).toMatch(/\.ol-coluna > \.aviso \{[^}]*overflow-wrap: anywhere/);
});

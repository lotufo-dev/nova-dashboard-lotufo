import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { BaixarCartaEnviada, CartaoPleito, NovoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";

const { api, apiForm, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm, baixarArquivo }));

// O que sai no papel e' a carta montada: o cartao nao deixa baixar, assinar nem enviar uma carta que nao e' a da tela.

const PLEITO: Pleito = {
  id: 4, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "CT-301-EX-2026",
  data_base_mes: null, ciclo: null, dias: 90, justificativa: "Interferências na via", situacao: "assinado",
  corpo_carta: "Pedimos 90 dias a mais.", montado_paginas: 3, assinado_arquivo: "pleitos/x.pdf", nome_documento: "Oficio 301.pdf",
  conferencia: { ok: true, avisos: [], paginas_montado: 3, certificado: 0 }, pendencias: [],
  enviado_em: null, envio_justificativa: null, anexos: [], exigidos: [],
};
const PREVIA = { para: ["orgao@exemplo.com"], copia: [], assunto: "Ofício 301/2026", corpo: "Bom dia.",
  anexos: [{ nome: "Oficio 301.pdf", tamanho: 2048, sha256: "a".repeat(64) }], total: 2048, limite: 26214400, pendencias: [] };

const naTela = (p: Pleito, aoMudar: () => void = () => {}) =>
  render(<ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>);
const botao = (nome: string) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const texto = () => document.getElementById("carta-pleito-4") as HTMLTextAreaElement;
const escrever = (valor: string) => fireEvent.change(texto(), { target: { value: valor } });
const chamou = (rota: string) => api.mock.calls.some(c => c[0] === rota);
const pdf = () => screen.queryByRole("link", { name: /^Baixar (para assinar|a carta)/ });

afterEach(() => { cleanup(); api.mockReset(); apiForm.mockReset(); baixarArquivo.mockReset(); });

describe("Texto da carta mudado e ainda não montado", () => {
  it("diz que falta montar de novo e que o assinado deixa de valer, e para o Baixar, o Anexar e a Prévia até montar", () => {
    const { rerender } = naTela(PLEITO);
    expect(pdf()).not.toBeNull();
    escrever("Pedimos 120 dias a mais.");
    const falta = screen.getByText("O que falta").parentElement!;
    expect(falta.textContent).toContain("O texto da carta mudou e ainda não está no PDF: monte a carta de novo");
    expect(falta.textContent).toContain("o PDF assinado deixa de valer e a carta nova precisa ser assinada");
    expect(pdf()).toBeNull();
    expect(botao("Baixar para assinar (3 páginas)").disabled).toBe(true);
    expect(screen.getByLabelText("Anexar o PDF assinado").getAttribute("aria-disabled")).toBe("true");
    expect(botao("Prévia do e-mail").disabled).toBe(true);
    expect(botao("Montar carta").disabled).toBe(false);
    escrever("Pedimos 90 dias a mais.");                       // voltou ao texto do PDF: nada falta
    expect(screen.queryByText("O que falta")).toBeNull();
    expect(botao("Prévia do e-mail").disabled).toBe(false);
    escrever("Pedimos 120 dias a mais.");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null,
      corpo_carta: "Pedimos 120 dias a mais." }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    expect(screen.queryByText(/ainda não está no PDF/)).toBeNull();
    expect(pdf()).not.toBeNull();
  });

  it("sem assinado, não fala em assinar de novo; o rascunho ainda sem PDF não tem o que remontar", () => {
    const { rerender } = naTela({ ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null });
    escrever("Pedimos 120 dias a mais.");
    expect(screen.getByText(/ainda não está no PDF/).textContent).not.toContain("assinado");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, situacao: "rascunho", assinado_arquivo: null, conferencia: null,
      nome_documento: null, corpo_carta: null, corpo_padrao: "Pedimos 90 dias a mais." }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    escrever("Pedimos 120 dias a mais.");
    expect(screen.queryByText(/ainda não está no PDF/)).toBeNull();
  });

  it("com a prévia já aberta, o Enviar não manda a carta de antes e diz por quê", async () => {
    api.mockImplementation((caminho: string) => Promise.resolve(caminho === "/api/pleitos/4/previa" ? PREVIA : {}));
    naTela(PLEITO);
    fireEvent.click(botao("Prévia do e-mail"));
    await waitFor(() => expect(botao("Enviar")).toBeTruthy());
    escrever("Pedimos 120 dias a mais.");
    fireEvent.click(botao("Enviar"));
    expect((await screen.findByRole("alert")).textContent).toContain("O texto da carta mudou e ainda não está no PDF: monte a carta de novo");
    expect(chamou("/api/pleitos/4/enviar")).toBe(false);
  });
});

describe("A carta que foi ao órgão", () => {
  it("se baixa na linha do ofício enviado: a do sistema e o PDF do registro por fora; sem arquivo, não há botão", () => {
    const enviado = (mais: Partial<Pleito>): Pleito => ({ ...PLEITO, situacao: "enviado", enviado_em: "2026-12-20", ...mais });
    const { rerender } = render(<BaixarCartaEnviada p={enviado({ envio_id: 7 })} />);
    const link = screen.getByRole("link", { name: "Baixar a carta CT-301-EX-2026" });
    expect(link.getAttribute("href")).toBe("/api/pleitos/4/documento");
    rerender(<BaixarCartaEnviada p={enviado({ envio_id: null, envio_externo_arquivo: "pleitos/y.pdf", nome_documento: null })} />);
    expect(pdf()).not.toBeNull();
    rerender(<BaixarCartaEnviada p={enviado({ envio_id: null })} />);
    expect(pdf()).toBeNull();
    rerender(<BaixarCartaEnviada p={{ ...PLEITO, envio_id: null }} />);
    expect(pdf()).toBeNull();
  });
});

describe("A prévia aberta e o ofício que mudou depois dela", () => {
  const falta = [{ codigo: "anexo", mensagem: "Cronograma físico-financeiro: não anexado" }];
  const cartao = (p: Pleito, aoMudar: () => void = () => {}) => <ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>;
  const previaNaTela = () => screen.queryByLabelText("Prévia do e-mail");
  /** Abre a previa; o envio responde com `envio`. */
  async function abrir(p: Pleito, envio: () => Promise<unknown>, aoMudar: () => void = () => {}) {
    api.mockImplementation((caminho: string) => (caminho === "/api/pleitos/4/enviar" ? envio()
      : Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, pendencias: falta } : {})));
    const tela = render(cartao(p, aoMudar));
    fireEvent.click(botao("Prévia do e-mail"));
    fireEvent.change(await screen.findByLabelText(/Justificativa/), { target: { value: "o cronograma segue amanhã" } });
    return tela;
  }

  it("o envio leva os anexos e as pendências que a pessoa viu", async () => {
    await abrir(PLEITO, () => Promise.resolve({ envio_id: 9 }));
    fireEvent.click(botao("Enviar"));
    await waitFor(() => expect(chamou("/api/pleitos/4/enviar")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/pleitos/4/enviar")![1].body)).toMatchObject({
      anexos_previa: PREVIA.anexos, pendencias_previa: [falta[0].mensagem] });
  });

  const EMAIL = "Prezada fiscal, as fotos vão no ofício seguinte.";
  const corpo = () => within(previaNaTela()!).getByRole("textbox", { name: "Corpo da mensagem" });
  const justificativa = () => screen.queryByLabelText(/Justificativa/) as HTMLTextAreaElement | null;
  const naLista = () => Array.from(previaNaTela()!.querySelectorAll(".ol-anexo__nome")).map(x => x.textContent);
  function escreverEmail() {
    corpo().innerHTML = `<div>${EMAIL}</div>`;
    fireEvent.input(corpo());
    const copia = within(previaNaTela()!).getByLabelText(/^Cc:/);
    fireEvent.change(copia, { target: { value: "supervisora@exemplo.gov.br" } });
    fireEvent.keyDown(copia, { key: "Enter" });
  }
  const FOTOS = { nome: "fotos.pdf", tamanho: 900, sha256: "f".repeat(64) };
  const LIDO: Pleito = { ...PLEITO, montado_sha256: "m1", assinado_sha256: "a1" };
  /** As proximas leituras da previa trazem isto. */
  const servidorPassaA = (mais: object, envio: () => Promise<unknown> = () => Promise.resolve({})) => api.mockImplementation((caminho: string) =>
    (caminho === "/api/pleitos/4/enviar" ? envio() : Promise.resolve(caminho === "/api/pleitos/4/previa" ? { ...PREVIA, carta: "m1", ...mais } : {})));

  it("um anexo que entra com ela aberta atualiza a lista e o que falta; o e-mail e a cópia escritos ficam e saem", async () => {
    const tela = await abrir(LIDO, () => Promise.resolve({}));
    escreverEmail();
    servidorPassaA({ anexos: [...PREVIA.anexos, FOTOS], pendencias: [] });
    tela.rerender(cartao({ ...LIDO }));                          // a releitura que nao muda nada nao pede outra previa
    expect(api.mock.calls.filter(c => c[0] === "/api/pleitos/4/previa")).toHaveLength(1);
    tela.rerender(cartao({ ...LIDO, anexos: [{ id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900 }] }));
    await waitFor(() => expect(naLista()).toEqual(["Oficio 301.pdf", "fotos.pdf"]));
    expect(corpo().textContent).toBe(EMAIL);
    expect(justificativa()).toBeNull();                          // nada mais falta
    expect(screen.getByText(/O ofício mudou, e a prévia foi atualizada/)).toBeTruthy();
    fireEvent.click(botao("Enviar"));
    await waitFor(() => expect(chamou("/api/pleitos/4/enviar")).toBe(true));
    expect(JSON.parse(api.mock.calls.find(c => c[0] === "/api/pleitos/4/enviar")![1].body)).toMatchObject({
      corpo: `<div>${EMAIL}</div>`, copia: ["supervisora@exemplo.gov.br"], anexos_previa: [...PREVIA.anexos, FOTOS], pendencias_previa: [] });
  });

  it("mudou em outra tela: o servidor recusa e diz por quê, a prévia se atualiza e pede a justificativa outra vez, com o e-mail escrito", async () => {
    const aoMudar = vi.fn(), motivo = "O que falta neste ofício mudou depois da prévia (Carta ainda não assinada): confira a prévia de agora antes de enviar";
    await abrir(LIDO, () => Promise.resolve({}), aoMudar);
    escreverEmail();
    servidorPassaA({ pendencias: [...falta, { codigo: "nao_assinado", mensagem: "Carta ainda não assinada" }] },
      () => Promise.reject(new ApiErro(422, motivo, { codigo: "ANEXOS_MUDARAM", mensagem: motivo })));
    fireEvent.click(botao("Enviar"));
    expect((await screen.findByRole("alert")).textContent).toBe(motivo);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(await within(previaNaTela()!).findByText("Carta ainda não assinada")).toBeTruthy();
    expect(justificativa()!.value).toBe("");
    expect([corpo().textContent, previaNaTela()!.textContent!.includes("supervisora@exemplo.gov.br")]).toEqual([EMAIL, true]);
  });

  it("a carta montada de novo: a prévia espera o cartão mostrar a mesma carta antes de se atualizar", async () => {
    const aoMudar = vi.fn();
    const tela = await abrir(LIDO, () => Promise.resolve({}), aoMudar);
    servidorPassaA({ carta: "m2", anexos: [{ ...PREVIA.anexos[0], sha256: "b".repeat(64), nome: "Oficio 302.pdf" }] });
    tela.rerender(cartao({ ...LIDO, assinado_sha256: "a2" }, aoMudar));
    await waitFor(() => expect(aoMudar).toHaveBeenCalledTimes(1));
    expect(naLista()).toEqual(["Oficio 301.pdf"]);
    tela.rerender(cartao({ ...LIDO, situacao: "montado", assinado_arquivo: null, assinado_sha256: null, conferencia: null, montado_sha256: "m2" }, aoMudar));
    await waitFor(() => expect(naLista()).toEqual(["Oficio 302.pdf"]));
  });

  it("o nº corrigido troca o assunto sugerido; o assunto que a pessoa escreveu fica, com o aviso para conferir", async () => {
    const corrigido: Pleito = { ...LIDO, numero_oficio: "CT-302-EX-2026", situacao: "rascunho", montado_sha256: null, assinado_sha256: null, assinado_arquivo: null, nome_documento: null };
    const assunto = () => within(previaNaTela()!).getByRole("textbox", { name: "Assunto" }) as HTMLTextAreaElement;
    const NOVA = { carta: null, assunto: "Ofício 302/2026", anexos: [], pendencias: falta };
    const tela = await abrir(LIDO, () => Promise.resolve({}));
    servidorPassaA(NOVA);
    tela.rerender(cartao(corrigido));
    await waitFor(() => expect(assunto().value).toBe("Ofício 302/2026"));
    expect(screen.queryByText(/ficou como você escreveu/)).toBeNull();
    fireEvent.click(botao("Enviar"));                            // sem carta montada nada sai
    expect(await screen.findByText("Monte a carta antes de enviar.")).toBeTruthy();
    expect(chamou("/api/pleitos/4/enviar")).toBe(false);
    cleanup(); api.mockReset();
    const outra = await abrir(LIDO, () => Promise.resolve({}));
    fireEvent.change(assunto(), { target: { value: "Ofício 301/2026 (urgente)" } });
    servidorPassaA(NOVA);
    outra.rerender(cartao(corrigido));
    expect(await screen.findByText(/ficou como você escreveu: assunto/)).toBeTruthy();
    expect(assunto().value).toBe("Ofício 301/2026 (urgente)");
    fireEvent.change(assunto(), { target: { value: "Ofício 302/2026 (urgente)" } });
    expect(screen.queryByText(/ficou como você escreveu/)).toBeNull();
  });

  it("sem resposta do servidor, a prévia fica com o que se escreveu e diz que não se atualizou", async () => {
    const tela = await abrir(LIDO, () => Promise.resolve({}));
    escreverEmail();
    api.mockRejectedValue(new ApiErro(500, "Algo deu errado no servidor"));
    tela.rerender(cartao({ ...LIDO, assinado_sha256: "a2" }));
    expect((await screen.findByRole("alert")).textContent).toContain("A prévia não se atualizou. Algo deu errado no servidor");
    expect(corpo().textContent).toBe(EMAIL);
  });

  it("Montar carta com o PDF assinado anexado pergunta antes de jogar o assinado fora", async () => {
    api.mockResolvedValue({});
    naTela(PLEITO);
    fireEvent.click(botao("Montar carta"));
    const janela = () => within(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog").textContent).toContain("O PDF assinado deixa de valer");
    fireEvent.click(janela().getByRole("button", { name: "Manter a assinada" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(chamou("/api/pleitos/4/montar")).toBe(false);
    fireEvent.click(botao("Montar carta"));
    fireEvent.click(janela().getByRole("button", { name: "Montar de novo" }));
    expect(await screen.findByText("Carta montada.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Baixar a carta", () => {
  it("para assinar, vem a montada; a assinada tem o próprio link, e só depois de anexada", () => {
    const { rerender } = naTela(PLEITO);
    const destino = (nome: string) => screen.queryByRole("link", { name: nome })?.getAttribute("href");
    expect(destino("Baixar para assinar (3 páginas)")).toBe("/api/pleitos/4/documento?qual=montada");
    expect(destino("Baixar a assinada")).toBe("/api/pleitos/4/documento?qual=assinada");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    expect(destino("Baixar para assinar (3 páginas)")).toBeTruthy();
    expect(destino("Baixar a assinada")).toBeUndefined();
  });
});

describe("Texto padrão de agora", () => {
  const AGORA = "Pedimos 90 dias a mais, de 19/12/2026 para 19/03/2027.";

  it("traz para a caixa o texto com os dados de agora, e o Desfazer devolve o que estava escrito", async () => {
    naTela({ ...PLEITO, corpo_padrao: AGORA, pendencias: [{ codigo: "carta_dado_velho", mensagem: "A carta traz dado antigo: fim da execução" }] });
    escrever("Pedimos 90 dias a mais. Meu parágrafo.");
    fireEvent.click(botao("Trazer o texto padrão de agora"));
    expect(texto().value).toBe(AGORA);
    expect(screen.queryByRole("button", { name: "Trazer o texto padrão de agora" })).toBeNull();
    expect(screen.getByText(/ainda não está no PDF/)).toBeTruthy();         // falta montar
    expect(api).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: /Desfazer/ }));
    expect(texto().value).toBe("Pedimos 90 dias a mais. Meu parágrafo.");
  });

  it("a releitura que só traz outro texto padrão não mexe no que a pessoa escreve", () => {
    const { rerender } = naTela({ ...PLEITO, corpo_padrao: "Texto de ontem." });
    escrever("Pedimos 90 dias a mais. Meu parágrafo.");
    rerender(<ProvedorMensagens><CartaoPleito p={{ ...PLEITO, corpo_padrao: AGORA }} podeEditar aoMudar={() => {}} /></ProvedorMensagens>);
    expect(texto().value).toBe("Pedimos 90 dias a mais. Meu parágrafo.");
  });

  it("não aparece quando a caixa já tem o texto padrão nem para quem só consulta", () => {
    naTela({ ...PLEITO, corpo_padrao: PLEITO.corpo_carta });
    expect(screen.queryByRole("button", { name: "Trazer o texto padrão de agora" })).toBeNull();
    cleanup();
    render(<CartaoPleito p={{ ...PLEITO, corpo_padrao: AGORA }} podeEditar={false} aoMudar={() => {}} />);
    expect(screen.queryByRole("button", { name: "Trazer o texto padrão de agora" })).toBeNull();
  });
});

describe("Duas pessoas no mesmo ofício", () => {
  const LIDO: Pleito = { ...PLEITO, situacao: "montado", assinado_arquivo: null, conferencia: null, montado_sha256: "1".repeat(64) };
  const DA_COLEGA: Pleito = { ...LIDO, corpo_carta: "Pedimos 90 dias a mais. Parágrafo da colega.", montado_sha256: "2".repeat(64) };
  const MOTIVO = "Esta carta foi montada por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: confira o texto de agora";
  const mudou = () => new ApiErro(409, MOTIVO, { codigo: "CARTA_MUDOU", mensagem: MOTIVO });
  const cartao = (p: Pleito, aoMudar: () => void) => <ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>;
  const montagens = () => api.mock.calls.filter(c => c[0] === "/api/pleitos/4/montar").map(c => JSON.parse(c[1].body));

  it("montar diz qual carta a tela mostrava; recusado, o texto digitado fica e o da colega aparece ao lado", async () => {
    api.mockRejectedValueOnce(mudou()).mockResolvedValue({});
    const aoMudar = vi.fn();
    const { rerender } = render(cartao(LIDO, aoMudar));
    escrever("Pedimos 90 dias a mais. Meu parágrafo.");
    fireEvent.click(botao("Montar carta"));
    expect((await screen.findByRole("alert")).textContent).toBe(MOTIVO);
    expect(montagens()).toEqual([{ corpo: "Pedimos 90 dias a mais. Meu parágrafo.", carta_vista: LIDO.montado_sha256, assinada_vista: null }]);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    rerender(cartao(DA_COLEGA, aoMudar));
    expect(texto().value).toBe("Pedimos 90 dias a mais. Meu parágrafo.");
    expect(screen.getByText("Pedimos 90 dias a mais. Parágrafo da colega.")).toBeTruthy();
    fireEvent.click(botao("Montar carta"));                              // a pessoa viu e decidiu: vale o dela
    await waitFor(() => expect(montagens()).toHaveLength(2));
    expect(montagens()[1].carta_vista).toBe(DA_COLEGA.montado_sha256);
  });

  it("a colega anexou a assinada depois: montar é recusado, o cartão a mostra, e o clique seguinte pergunta antes de trocá-la", async () => {
    const motivo = "A carta assinada foi anexada por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: com a mudança, ela deixaria de valer";
    api.mockRejectedValueOnce(new ApiErro(409, motivo, { codigo: "CARTA_MUDOU", mensagem: motivo })).mockResolvedValue({});
    const aoMudar = vi.fn();
    const { rerender } = render(cartao(LIDO, aoMudar));
    fireEvent.click(botao("Montar carta"));
    expect((await screen.findByRole("alert")).textContent).toBe(motivo);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    rerender(cartao({ ...LIDO, situacao: "assinado", assinado_arquivo: "pleitos/a.pdf", assinado_sha256: "9".repeat(64) }, aoMudar));
    fireEvent.click(botao("Montar carta"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Montar de novo" }));
    await waitFor(() => expect(montagens()).toHaveLength(2));
    expect(montagens()[1]).toMatchObject({ carta_vista: LIDO.montado_sha256, assinada_vista: "9".repeat(64) });
  });

  it("quem monta e segue escrevendo antes de a página se reler não lê que foi outra tela; a colega que monta depois aparece", async () => {
    api.mockResolvedValue({});
    const { rerender } = render(cartao(LIDO, () => {}));
    escrever("Pedimos 90 dias a mais. Meu parágrafo.");
    fireEvent.click(botao("Montar carta"));
    await screen.findByText("Carta montada.");
    escrever("Pedimos 90 dias a mais. Meu parágrafo. E mais um.");
    rerender(cartao({ ...LIDO, corpo_carta: "Pedimos 90 dias a mais. Meu parágrafo.", montado_sha256: "3".repeat(64) }, () => {}));
    expect(screen.queryByText(/montada em outra tela/)).toBeNull();
    expect(texto().value).toBe("Pedimos 90 dias a mais. Meu parágrafo. E mais um.");
    expect(screen.getByText(/ainda não está no PDF/)).toBeTruthy();
    rerender(cartao(DA_COLEGA, () => {}));
    expect(screen.getByText(/montada em outra tela/)).toBeTruthy();
  });

  it("“Usar o texto montado” troca a caixa pelo da colega; sem nada digitado, a releitura já o traz", () => {
    const { rerender } = render(cartao(LIDO, () => {}));
    escrever("Pedimos 90 dias a mais. Meu parágrafo.");
    rerender(cartao(DA_COLEGA, () => {}));
    fireEvent.click(botao("Usar o texto montado"));
    expect(texto().value).toBe(DA_COLEGA.corpo_carta);
    expect(screen.queryByRole("button", { name: "Usar o texto montado" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Desfazer/ }));          // o que a pessoa escreveu tem volta
    expect(texto().value).toBe("Pedimos 90 dias a mais. Meu parágrafo.");
    fireEvent.click(botao("Usar o texto montado"));
    cleanup();
    const outra = render(cartao(LIDO, () => {}));
    outra.rerender(cartao(DA_COLEGA, () => {}));
    expect(texto().value).toBe(DA_COLEGA.corpo_carta);
    expect(screen.queryByRole("button", { name: "Usar o texto montado" })).toBeNull();
  });

  it("baixar para assinar recusa a carta que a tela não mostra, diz por quê e lê o ofício de novo", async () => {
    baixarArquivo.mockRejectedValue(mudou());
    const aoMudar = vi.fn();
    render(cartao(LIDO, aoMudar));
    fireEvent.click(pdf()!);
    expect((await screen.findByRole("alert")).textContent).toBe(MOTIVO);
    expect(baixarArquivo.mock.calls[0][0]).toBe(`/api/pleitos/4/documento?qual=montada&vista=${LIDO.montado_sha256}`);
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });

  it("a prévia de uma carta que a tela não mostra não abre", async () => {
    api.mockResolvedValue({ ...PREVIA, carta: DA_COLEGA.montado_sha256 });
    const aoMudar = vi.fn();
    render(cartao(LIDO, aoMudar));
    fireEvent.click(botao("Prévia do e-mail"));
    expect((await screen.findByRole("alert")).textContent).toContain("A carta foi montada de novo em outra tela");
    expect(screen.queryByLabelText("Prévia do e-mail")).toBeNull();
    expect(aoMudar).toHaveBeenCalledTimes(1);
  });
});

describe("Dias de prorrogação do pedido novo", () => {
  it("é campo de texto, que a roda do mouse não muda, só aceita algarismo e cobra de 1 a 3.650 no próprio campo", async () => {
    api.mockResolvedValue({ id: 9, numero_oficio: "CT-301-EX-2026" });
    render(<NovoPleito contratoId={5} tipo="prazo" aoCriar={() => {}} aoCancelar={() => {}} />);
    const dias = screen.getByLabelText("Dias de prorrogação") as HTMLInputElement;
    expect([dias.type, dias.inputMode]).toEqual(["text", "numeric"]);
    fireEvent.change(dias, { target: { value: "0" } });
    fireEvent.submit(dias.form!);
    expect(screen.getByText("Informe de 1 a 3.650 dias.")).toBeTruthy();
    expect(document.activeElement).toBe(dias);
    expect(api).not.toHaveBeenCalled();
    fireEvent.change(dias, { target: { value: "12a0" } });
    expect(dias.value).toBe("120");
    expect(screen.queryByText("Informe de 1 a 3.650 dias.")).toBeNull();
    fireEvent.submit(dias.form!);
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(JSON.parse(api.mock.calls[0][1].body).dias).toBe(120);
  });
});

describe("Corrigir o ofício sem descartar", () => {
  const REPETIDO = { numero_oficio: "CT-070-EX-2026", na_carta: "CT/070/EX/2026", usos: ["carta da 9ª Medição (Obra Própria)"] };
  const janela = () => within(screen.getByRole("dialog"));
  const servidor = (corrigir: () => Promise<unknown> = () => Promise.resolve({})) => api.mockImplementation((rota: string) =>
    (rota.includes("/numero-oficio?") ? Promise.resolve(REPETIDO) : rota.endsWith("/corrigir") ? corrigir() : Promise.resolve({})));

  it("o cartão diz os dias pedidos; corrigir manda os três campos, avisa que a carta deixa de valer e pede a releitura", async () => {
    servidor();
    const aoMudar = vi.fn();
    naTela({ ...PLEITO, contrato_id: 5 }, aoMudar);
    expect(screen.getByText("90 dias pedidos")).toBeTruthy();
    fireEvent.click(botao("Corrigir nº, dias ou justificativa"));
    expect(screen.getByRole("dialog").textContent).toContain("A carta montada e a assinada deixam de valer: monte e assine de novo.");
    const dias = janela().getByLabelText("Dias de prorrogação") as HTMLInputElement;
    expect((janela().getByLabelText("Justificativa") as HTMLTextAreaElement).value).toBe("Interferências na via");
    fireEvent.change(dias, { target: { value: "0" } });
    fireEvent.click(janela().getByRole("button", { name: "Salvar" }));
    expect(janela().getByText("Informe de 1 a 3.650 dias.")).toBeTruthy();
    expect(document.activeElement).toBe(dias);
    fireEvent.change(dias, { target: { value: "120" } });
    fireEvent.change(janela().getByLabelText("Nº do ofício (CT)"), { target: { value: "070" } });
    expect(await janela().findByText("Nº CT/070/EX/2026 já usado")).toBeTruthy();           // enquanto se digita, e nao trava
    expect(api.mock.calls[0][0]).toBe("/api/contratos/5/numero-oficio?numero=070&pleito=4");
    fireEvent.click(janela().getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Ofício corrigido.")).toBeTruthy();
    const [, pedido] = api.mock.calls.find(c => c[0] === "/api/pleitos/4/corrigir")!;
    expect(JSON.parse(pedido.body)).toEqual({ numero_oficio: "070", dias: 120, justificativa: "Interferências na via",
      visto: { numero_oficio: "CT-301-EX-2026", dias: 90, justificativa: "Interferências na via", montado_sha256: null, assinado_sha256: null } });
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a colega corrigiu antes: recusado, a janela fica com o que se digitou, e o resto passa ao valor de agora", async () => {
    const motivo = "Este pedido foi corrigido por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: confira os dados de agora";
    let vez = 0;
    servidor(() => (vez++ ? Promise.resolve({}) : Promise.reject(new ApiErro(409, motivo, { codigo: "CARTA_MUDOU", mensagem: motivo }))));
    const aoMudar = vi.fn(), lido: Pleito = { ...PLEITO, contrato_id: 5 };
    const tela = (p: Pleito) => <ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={aoMudar} /></ProvedorMensagens>;
    const { rerender } = render(tela(lido));
    fireEvent.click(botao("Corrigir nº, dias ou justificativa"));
    const campo = (nome: string) => janela().getByLabelText(nome) as HTMLInputElement;
    fireEvent.change(campo("Nº do ofício (CT)"), { target: { value: "302" } });
    fireEvent.click(janela().getByRole("button", { name: "Salvar" }));
    expect((await janela().findByRole("alert")).textContent).toBe(motivo);
    expect(aoMudar).toHaveBeenCalledTimes(1);
    const daColega: Pleito = { ...lido, numero_oficio: "CT-310-EX-2026", dias: 120, justificativa: "Com o laudo", montado_sha256: "2".repeat(64), assinado_sha256: "9".repeat(64) };
    rerender(tela(daColega));
    expect([campo("Nº do ofício (CT)").value, campo("Dias de prorrogação").value, campo("Justificativa").value]).toEqual(["302", "120", "Com o laudo"]);
    expect(janela().getByText("Agora: CT-310-EX-2026")).toBeTruthy();             // os dois mexeram no numero
    fireEvent.click(janela().getByRole("button", { name: "Salvar" }));
    await screen.findByText("Ofício corrigido.");
    expect(JSON.parse(api.mock.calls.filter(c => c[0].endsWith("/corrigir"))[1][1].body)).toEqual({ numero_oficio: "302", dias: 120, justificativa: "Com o laudo",
      visto: { numero_oficio: "CT-310-EX-2026", dias: 120, justificativa: "Com o laudo", montado_sha256: "2".repeat(64), assinado_sha256: "9".repeat(64) } });
  });

  it("recusado, o motivo fica na janela com o que se digitou; no ofício que não é de prazo, só o nº", async () => {
    servidor(() => Promise.reject(new ApiErro(422, "Pleito enviado: não pode ser alterado")));
    naTela({ ...PLEITO, tipo: "conclusao", dias: null, justificativa: null, contrato_id: 5 });
    fireEvent.click(botao("Corrigir o nº"));
    expect(janela().queryByLabelText("Dias de prorrogação")).toBeNull();
    fireEvent.change(janela().getByLabelText("Nº do ofício (CT)"), { target: { value: "91" } });
    fireEvent.click(janela().getByRole("button", { name: "Salvar" }));
    expect((await janela().findByRole("alert")).textContent).toBe("Pleito enviado: não pode ser alterado");
    expect((janela().getByLabelText("Nº do ofício (CT)") as HTMLInputElement).value).toBe("91");
  });

  it("o pedido novo avisa do nº repetido antes de criar", async () => {
    servidor();
    render(<NovoPleito contratoId={5} tipo="prazo" aoCriar={() => {}} aoCancelar={() => {}} />);
    fireEvent.change(screen.getByLabelText("Nº do ofício (CT)"), { target: { value: "070" } });
    expect(await screen.findByText("Nº CT/070/EX/2026 já usado")).toBeTruthy();
    expect(screen.getByText("carta da 9ª Medição (Obra Própria)")).toBeTruthy();
    expect(botao("Criar ofício").disabled).toBe(false);
  });
});

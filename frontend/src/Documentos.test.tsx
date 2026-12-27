import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import Documentos from "./Documentos";
import { lembrarEnderecoAntigo, type ConteudoZip, type Painel } from "./documentosTela";
import { PAINEL } from "./documentosTeste";
import type { Usuario } from "./Login";
import { esquecer } from "./memoria";
import { calado, jaLidas, piscouEsqueleto } from "./memoriaTeste";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { caminhoDe, useRota } from "./rota";

// A pagina Documentos (prototipo aprovado de 03/12/2026, docs/adr/0028): tres abas, a empresa como filtro (?empresa=),
// os numeros que filtram as certidoes (?situacao=), o ZIP de varias empresas e as garantias. O roteador e' o de verdade;
// o servidor e o download sao simulados; os dados sao inventados (documentosTeste.ts).

const { api, baixarArquivo } = vi.hoisted(() => ({ api: vi.fn(), baixarArquivo: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, baixarArquivo }));

const PERMISSOES: Record<string, string[]> = {
  engenharia: ["editar_cadastros"], admin: ["editar_cadastros"], diretoria: [],
};
const usuario = (perfil: string): Usuario => ({ id: 1, nome: "Pessoa de Exemplo", email: "pessoa@exemplo.com.br", perfil, permissoes: PERMISSOES[perfil] });

function Pagina({ perfil }: { perfil: string }) {
  const { rota, busca, ir } = useRota();
  if (rota.tela !== "documentos") return <p data-testid="fora">{caminhoDe(rota)}</p>;
  return <Documentos pagina={rota.pagina ?? "certidoes"} busca={busca} ir={ir} usuario={usuario(perfil)} />;
}

const zip = (c: Partial<ConteudoZip> & { entidade_id: number; entidade: string }): ConteudoZip =>
  ({ vao: [], faltam: [], total: 0, falha: null, ...c });
const CONTEUDO: Record<number, ConteudoZip> = {
  1: zip({ entidade_id: 1, entidade: "Construtora Alfa Ltda", vao: ["federal", "estadual", "trabalhista"], total: 5,
    faltam: [{ chave: "municipal", motivo: "vencida", validade: "2026-11-30" }, { chave: "fgts", motivo: "valida_ate", validade: "2026-12-06" }] }),
  2: zip({ entidade_id: 2, entidade: "Consórcio Via Leste", vao: ["fgts"], total: 2, faltam: [{ chave: "federal", motivo: "sem_registro", validade: null }] }),
  3: zip({ entidade_id: 3, entidade: "Beta Construções Ltda", vao: ["municipal", "fgts"], total: 2 }),
  4: zip({ entidade_id: 4, entidade: "Gama Pavimentação Ltda", falha: { motivo: "nenhuma_exigida" } }),
};

function abrir(url: string, perfil = "engenharia", painel: Painel | Error = PAINEL) {
  api.mockImplementation(async (c: string) => {
    if (c === "/api/documentos") { if (painel instanceof Error) throw painel; return painel; }
    if (c.startsWith("/api/documentos/zip/conteudo")) {
      const ids = new URLSearchParams(c.split("?")[1]).get("entidades")!.split(",").map(Number);
      return { data: "2026-12-02", empresas: ids.map(i => CONTEUDO[i]) };
    }
    throw new Error(`sem dado: ${c}`);
  });
  window.history.replaceState(null, "", url);
  return render(<ProvedorMensagens><Pagina perfil={perfil} /></ProvedorMensagens>);
}

const endereco = () => window.location.pathname + window.location.search;
const texto = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const certidoes = () => screen.getByRole("region", { name: "Certidões" });
const numerosDe = () => screen.getByRole("region", { name: /^Números das certidões/ });
const numero = (nome: RegExp) => within(numerosDe()).getByRole("button", { name: nome });
const linhas = () => within(certidoes()).getAllByRole("row").filter(r => r.classList.contains("k-tabela__linha"));
const titulos = () => linhas().map(r => texto(r.querySelector(".k-tabela__titulo")));
const grupos = () => within(certidoes()).getAllByRole("row").filter(r => r.classList.contains("k-tabela__grupo"))
  .map(r => texto(r.querySelector(".k-tabela__grupo-nome")));

beforeEach(() => {
  baixarArquivo.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
});
afterEach(() => { cleanup(); api.mockReset(); baixarArquivo.mockReset(); window.history.replaceState(null, "", "/"); });

describe("Documentos: a página, as abas e os números", () => {
  it("abre em Certidões com A renovar agora escolhido: a quebra, a cobrança, o protocolo previsto hoje e só as linhas a renovar", async () => {
    abrir("/documentos");
    expect(screen.getByRole("heading", { level: 1, name: "Documentos" })).toBeTruthy();
    await screen.findByRole("region", { name: "Certidões" });
    const abas = screen.getByRole("tablist", { name: "Vistas de Documentos" });
    expect(within(abas).getAllByRole("tab").map(t => [texto(t), t.getAttribute("aria-selected")]))
      .toEqual([["Certidões44 a renovar", "true"], ["Regularidade mensal11 sem a competência esperada", "false"],
        ["Garantias33 com pendência", "false"]]);
    expect(numero(/A renovar agora/).getAttribute("aria-pressed")).toBe("true");
    expect(texto(numero(/A renovar agora/))).toContain("1 vencida · 1 sem registro · 2 até o protocolo");
    expect(texto(numero(/A renovar agora/))).toContain("filtrando");
    expect(texto(numero(/Vencem em 30 dias/))).toContain("1");
    expect(texto(numero(/Em dia/))).toContain("4");
    const cobranca = within(numerosDe()).getByText("Cobrança automática").closest(".k-numero")!;
    expect(texto(cobranca)).toContain("Hoje às 08:00");
    expect(texto(cobranca)).toContain("para faturamento@… +1 · 4 certidões");
    expect(texto(within(certidoes()).getByRole("note")))
      .toBe("Protocolo previsto hoje: 2 certidões a renovar de Construtora Alfa Ltda (Municipal, FGTS).");
    expect(titulos()).toEqual(["Municipal (Cuiabá)", "FGTS (CRF)", "Federal (RFB/PGFN)", "Municipal (Cuiabá)"]);
    expect(grupos()).toEqual(["Construtora Alfa Ltda", "Consórcio Via Leste", "Beta Construções Ltda"]);
    expect(within(certidoes()).getByText("4 de 9")).toBeTruthy();
    // o vocabulario da tela: nada de "régua", de "Registrar cobrança" nem de prazo do orgao
    const tudo = document.body.textContent ?? "";
    for (const proibido of ["régua", "Registrar cobrança", "Pagamento em atraso", "prazo do órgão venceu"]) expect(tudo).not.toContain(proibido);
  });

  it("o número escolhido filtra (?situacao=); o mesmo número de novo, ou Mostrar todas, mostra todas", async () => {
    abrir("/documentos");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(numero(/Em dia/));
    expect(endereco()).toBe("/documentos?situacao=emdia");
    expect(titulos()).toEqual(["Federal (RFB/PGFN)", "Trabalhista (CNDT)", "FGTS (CRF)", "FGTS (CRF)"]);
    expect(numero(/Em dia/).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(numero(/Em dia/));
    expect(endereco()).toBe("/documentos?situacao=todas");
    // todas: as exigidas, o "não se aplica" e a nao exigida com PDF
    expect(linhas()).toHaveLength(11);
    expect(within(certidoes()).getByText("9 exigidas + 2 sem exigência")).toBeTruthy();
    // o protocolo previsto hoje continua avisado com todas na tela
    expect(within(certidoes()).getByRole("note")).toBeTruthy();
    fireEvent.click(numero(/Vencem em 30 dias/));
    expect(titulos()).toEqual(["Estadual (SEFAZ/PGE-MT)"]);
    fireEvent.click(within(certidoes()).getByRole("button", { name: "Mostrar todas" }));
    expect(endereco()).toBe("/documentos?situacao=todas");
  });

  it("#983: Validade, Vencimento na cor fixa e Situação; Emitir e Anexar à vista só na linha colorida", async () => {
    abrir("/documentos?situacao=todas");
    await screen.findByRole("region", { name: "Certidões" });
    const cab = within(certidoes()).getAllByRole("columnheader").map(th => texto(th));
    expect(cab).toEqual(["Certidão", "Validade", "Vencimento", "Situação", "Ações"]);
    // FGTS com 4 dias: amarelo, Emitir e Anexar a' vista; o protocolo nao aparece na linha
    const fgts = linhas().find(r => texto(r).startsWith("FGTS (CRF)dados informados manualmente"))!;
    expect(texto(fgts.querySelector('td[data-rotulo="Vencimento"]'))).toBe("Vence em 4 dias");
    expect(fgts.querySelector(".doc-vencimento--alerta")).not.toBeNull();
    expect(fgts.classList.contains("k-tabela__linha--alerta")).toBe(true);
    expect(texto(fgts)).not.toContain("protocolo previsto");
    expect(within(fgts).getByRole("link", { name: /^Emitir FGTS/ })).toBeTruthy();
    expect(within(fgts).getByRole("button", { name: /^Anexar FGTS/ })).toBeTruthy();
    // Estadual com 20 dias: sem cor, so' o "…"; a Situacao diz o efeito
    const estadual = linhas().find(r => texto(r).startsWith("Estadual"))!;
    expect(estadual.querySelector(".doc-vencimento--alerta, .doc-vencimento--ruim")).toBeNull();
    expect(estadual.className).not.toMatch(/linha--(alerta|ruim)/);
    expect(texto(estadual.querySelector('td[data-rotulo="Situação"]'))).toBe("Positiva com efeito de negativa");
    expect(texto(estadual.querySelector('td[data-rotulo="Validade"]'))).toMatch(/^\d\d\/\d\d\/\d{4}emitida \d\d\/\d\d$/);
    expect(within(estadual).queryByRole("link", { name: /^Emitir/ })).toBeNull();
    fireEvent.click(within(estadual).getByRole("button", { name: /^Mais ações de Estadual/ }));
    expect(within(estadual).getAllByRole("menuitem").map(m => texto(m))).toEqual(["Emitir no site do emissor", "Anexar", "Ver PDF"]);
    // sem emissao online: o aviso fica, sem Emitir
    const beta = linhas().filter(r => texto(r).startsWith("Municipal"))[1];
    expect(texto(beta)).toContain("solicitar ao emissor");
    expect(within(beta).queryByRole("link", { name: /^Emitir/ })).toBeNull();
    const naoSeAplica = linhas().find(r => texto(r).includes("Não se aplica"))!;
    expect(within(naoSeAplica).queryByRole("button")).toBeNull();
    const gama = linhas().find(r => texto(r).includes("Não exigida"))!;
    expect(gama.classList.contains("k-tabela__linha--concluida")).toBe(true);
    // o grupo nao repete "N a renovar"
    expect(within(certidoes()).queryByText(/^\d+ a renovar$/)).toBeNull();
  });

  it("Emitir abre o site do emissor e copia o CNPJ; Copiar no grupo copia e diz Copiado", async () => {
    abrir("/documentos");
    await screen.findByRole("region", { name: "Certidões" });
    const emitir = within(certidoes()).getByRole("link", { name: "Emitir FGTS (CRF) de Construtora Alfa Ltda (abre o site do emissor e copia o CNPJ)" });
    expect(emitir.getAttribute("href")).toBe("https://emissao.exemplo.com.br/fgts");
    expect(emitir.getAttribute("target")).toBe("_blank");
    expect(emitir.classList.contains("k-botao--cheio")).toBe(true);
    await act(async () => { fireEvent.click(emitir); });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("11.222.333/0001-00");
    expect(await screen.findByText("CNPJ copiado")).toBeTruthy();
    await act(async () => { fireEvent.click(within(certidoes()).getByRole("button", { name: "Copiar o CNPJ de Consórcio Via Leste" })); });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith("44.555.666/0001-99");
    expect(within(certidoes()).getByRole("button", { name: "CNPJ copiado" })).toBeTruthy();
  });

  it("a cobrança que não saiu hoje fica em vermelho, com a última e as que não foram cobradas", async () => {
    abrir("/documentos", "engenharia", { ...PAINEL, cobranca: { ultima: "2026-12-01T08:00", certidoes: 4, para: [], nao_enviada_hoje: true } });
    await screen.findByRole("region", { name: "Certidões" });
    const cobranca = within(numerosDe()).getByRole("status");
    expect(cobranca.classList.contains("doc-cobranca--falha")).toBe(true);
    expect(texto(cobranca)).toBe("Cobrança automáticaNão enviada hojeúltima em 01/12 às 08:00 · 4 a renovar não foram cobradas hoje");
    expect(within(cobranca).queryByRole("link")).toBeNull();
  });
});

describe("Documentos: a empresa como filtro", () => {
  it("a empresa do protocolo previsto vira o filtro (?empresa=); o filtro tira a cobrança e mostra todas as linhas dela", async () => {
    abrir("/documentos");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(within(certidoes()).getByRole("button", { name: "Construtora Alfa Ltda" }));
    expect(endereco()).toBe("/documentos?empresa=1");
    expect(screen.getByRole("button", { name: "Remover o filtro Empresa: Construtora Alfa Ltda" })).toBeTruthy();
    expect(numerosDe().getAttribute("aria-label")).toBe("Números das certidões de Construtora Alfa Ltda");
    expect(within(numerosDe()).queryByText("Cobrança automática")).toBeNull();
    expect(numero(/A renovar agora/).getAttribute("aria-pressed")).toBe("false");
    expect(grupos()).toEqual(["Construtora Alfa Ltda"]);
    expect(titulos()).toEqual(["Federal (RFB/PGFN)", "Estadual (SEFAZ/PGE-MT)", "Municipal (Cuiabá)", "FGTS (CRF)", "Trabalhista (CNDT)"]);
    // o caminho diz a aba e a empresa
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(caminho).getAllByRole("listitem").map(texto)).toEqual(["Documentos", "Certidões", "Construtora Alfa Ltda"]);
    fireEvent.click(screen.getByRole("button", { name: "Remover o filtro Empresa: Construtora Alfa Ltda" }));
    expect(endereco()).toBe("/documentos");
  });

  it("o consórcio traz as consorciadas; a consorciada diz de qual consórcio", async () => {
    abrir("/documentos?empresa=2");
    await screen.findByRole("region", { name: "Certidões" });
    expect(grupos()).toEqual(["Construtora Alfa Ltda", "Consórcio Via Leste", "Beta Construções Ltda"]);
    const beta = within(certidoes()).getAllByRole("row").find(r => texto(r).startsWith("Beta Construções Ltda"))!;
    expect(texto(beta)).toContain("consorciada de Consórcio Via Leste");
  });

  it("o seletor lista as empresas por grupo e a busca acha pelo CNPJ", async () => {
    abrir("/documentos");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(screen.getByRole("button", { name: /Empresa:\s*Todas/ }));
    const lista = screen.getByRole("listbox", { name: "Empresa" });
    expect(texto(lista)).toContain("Consórcios");
    expect(texto(lista)).toContain("+2 consorciadas");
    fireEvent.change(within(lista).getByRole("searchbox"), { target: { value: "77888" } });
    const opcoes = within(lista).getAllByRole("option");
    expect(opcoes.map(texto)).toEqual(["Beta Construções Ltda"]);
    fireEvent.click(opcoes[0]);
    expect(endereco()).toBe("/documentos?empresa=3");
  });

  it("trocar de aba mantém só a empresa; a empresa que não existe diz que não foi encontrada", async () => {
    abrir("/documentos?empresa=1&situacao=emdia");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(screen.getByRole("tab", { name: /Regularidade/ }));
    expect(endereco()).toBe("/documentos/regularidade?empresa=1");
    cleanup();
    abrir("/documentos?empresa=99");
    expect(await screen.findByText("Empresa não encontrada ou sem documento exigido.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remover o filtro Empresa: #99" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver todas as empresas" }));
    expect(endereco()).toBe("/documentos");
  });

  it("o endereço antigo da página da empresa, já redirecionado pelo App, é dito ao leitor de tela uma vez", async () => {
    lembrarEnderecoAntigo("/documentos/3/garantia");
    abrir("/documentos/garantias?empresa=3");
    expect(screen.getByText("Endereço antigo /documentos/3/garantia redirecionado.")).toBeTruthy();
    cleanup();
    abrir("/documentos/garantias?empresa=3");
    expect(screen.queryByText(/Endereço antigo/)).toBeNull();
  });
});

describe("Documentos: perfis", () => {
  it("a diretoria só consulta: sem Anexar PDF, sem Emitir e sem Anexar na linha; Ver PDF continua", async () => {
    abrir("/documentos?situacao=todas", "diretoria");
    await screen.findByRole("region", { name: "Certidões" });
    expect(screen.queryByRole("button", { name: /Anexar PDF/ })).toBeNull();
    expect(within(certidoes()).queryByRole("link", { name: /^Emitir/ })).toBeNull();
    expect(within(certidoes()).queryByRole("button", { name: /^Anexar/ })).toBeNull();
    expect(within(certidoes()).queryByText("Sem emissão online")).toBeNull();
    // Ver PDF continua, no "…"
    const comPdf = linhas().find(r => texto(r).startsWith("Estadual"))!;
    fireEvent.click(within(comPdf).getByRole("button", { name: /^Mais ações de/ }));
    expect(within(comPdf).getAllByRole("menuitem").map(m => texto(m))).toEqual(["Ver PDF"]);
    expect(texto(within(numerosDe()).getByText("Cobrança automática").closest(".k-numero"))).toContain("Hoje às 08:00");
    expect(within(numerosDe()).queryByRole("link")).toBeNull();
  });

  it("a engenharia anexa pelo alto e pela linha; o administrador abre os envios pela cobrança", async () => {
    abrir("/documentos", "engenharia");
    await screen.findByRole("region", { name: "Certidões" });
    expect(screen.getByRole("button", { name: /Anexar PDF/ })).toBeTruthy();
    expect(within(certidoes()).getByRole("button", { name: "Anexar FGTS (CRF) de Construtora Alfa Ltda" })).toBeTruthy();
    expect(within(numerosDe()).queryByRole("link")).toBeNull();
    cleanup();
    abrir("/documentos", "admin");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(within(numerosDe()).getByRole("link", { name: /Hoje às 08:00/ }));
    expect(screen.getByTestId("fora").textContent).toBe("/admin/envios");
  });
});

describe("Documentos: PDFs arrastados", () => {
  it("o PDF solto na área da janela Anexar entra uma vez só; em outro ponto dela, também", async () => {
    abrir("/documentos", "engenharia");
    await screen.findByRole("region", { name: "Certidões" });
    const solto = (nome: string) => ({ dataTransfer: { types: ["Files"], files: [new File(["%PDF-1.4"], nome, { type: "application/pdf" })] } });
    fireEvent.drop(document.body, solto("a.pdf"));
    const janela = await screen.findByRole("dialog", { name: "Anexar PDF" });
    fireEvent.drop(within(janela).getByRole("button", { name: /Arraste mais PDFs aqui/ }), solto("b.pdf"));
    fireEvent.drop(janela, solto("c.pdf"));
    expect(within(janela).getAllByRole("article").map(f => f.getAttribute("aria-label"))).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
  });
});

describe("Documentos: o ZIP de várias empresas", () => {
  it("vem com a empresa filtrada e as consorciadas marcadas, mostra a prévia de cada uma e baixa um ZIP só", async () => {
    abrir("/documentos?empresa=2");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(within(certidoes()).getByRole("button", { name: "Baixar ZIP" }));
    const janela = screen.getByRole("dialog", { name: "ZIP das certidões vigentes" });
    expect(texto(janela)).toContain("Empresas · 3 marcadas de 4");
    expect(texto(janela)).toContain("Próximo protocolo de Consórcio Via Leste: 10/12.");
    await waitFor(() => expect(texto(janela)).toContain("3 de 5 vigentes em 02/12 · faltam Municipal (vencida em 30/11), FGTS (válida somente até 06/12)"));
    expect(texto(janela)).toContain("2 de 2 vigentes em 02/12: completo");
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Baixar ZIP" })); });
    expect(baixarArquivo).toHaveBeenCalledWith("/api/documentos/zip?entidades=1,2,3&data=2026-12-02", "certidoes_2026-12-02.zip");
    const resultado = within(janela).getByRole("status");
    expect(texto(resultado)).toContain("ZIP baixado (certidoes_2026-12-02.zip), com 3 pastas. Confira antes de enviar ao órgão: 2 pastas incompletas.");
    expect(within(resultado).getByRole("button", { name: "Anexar as que faltam" })).toBeTruthy();
  });

  it("a empresa sem certidão exigida fica sem pasta; marcar só ela não baixa nada", async () => {
    abrir("/documentos?empresa=4");
    await screen.findByRole("region", { name: "Certidões" });
    fireEvent.click(within(certidoes()).getByRole("button", { name: "Baixar ZIP" }));
    const janela = screen.getByRole("dialog", { name: "ZIP das certidões vigentes" });
    await waitFor(() => expect(texto(janela)).toContain("nenhuma certidão exigida"));
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Baixar ZIP" })); });
    expect(baixarArquivo).not.toHaveBeenCalled();
    expect(texto(within(janela).getByRole("status"))).toContain("Nenhum ZIP gerado.");
  });
});

describe("Documentos: Regularidade mensal e Garantias", () => {
  it("a regularidade mostra os seis meses, a anexada baixa o PDF e a esperada que falta conta na aba", async () => {
    abrir("/documentos/regularidade");
    const anexada = await screen.findByRole("link", { name: /Anexada: baixar o PDF de .*set/ });
    const cartao = screen.getByRole("region", { name: "Regularidade mensal" });
    expect(anexada.getAttribute("href"))
      .toBe("/api/documentos/regularidades/92/arquivo");
    expect(within(cartao).getByRole("button", { name: "Anexar regularidade de Construtora Alfa Ltda" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Regularidade/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("a “Anexada” diz “Baixando…” no próprio selo; a recusa aparece na página, e não numa aba em branco", async () => {
    abrir("/documentos/regularidade");
    const anexada = await screen.findByRole("link", { name: /Anexada: baixar o PDF de .*set/ });
    expect(anexada.classList.contains("k-selo--bom")).toBe(true);
    expect(texto(anexada)).toBe("Anexada");
    baixarArquivo.mockRejectedValueOnce(new ApiErro(404, "Arquivo não encontrado")).mockResolvedValueOnce("regularidade-2026-09.pdf");
    fireEvent.click(anexada);
    expect(texto(anexada)).toBe("Baixando…");
    expect(baixarArquivo.mock.calls[0].slice(0, 2)).toEqual(["/api/documentos/regularidades/92/arquivo", "regularidade-2026-09.pdf"]);
    const falha = await screen.findByRole("alert");
    expect(texto(falha)).toContain("Não foi possível baixar regularidade-2026-09.pdfArquivo não encontrado.");
    fireEvent.click(within(falha).getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Baixado: regularidade-2026-09.pdf")).toBeTruthy();
  });

  it("as garantias com pendência abrem primeiro; Ver apólice e Ver comprovante abrem os arquivos do cadastro", async () => {
    abrir("/documentos/garantias");
    const apolice = await screen.findByRole("link", { name: "Ver a apólice AP-0001 de Obra Alfa em outra aba" });
    const cartao = screen.getByRole("region", { name: "Garantias" });
    expect(apolice.getAttribute("href"))
      .toBe("/api/documentos/obras/5/apolice");
    expect(within(cartao).getByRole("link", { name: "Ver o comprovante do CNO 90.000.00001/00 de Obra Alfa em outra aba" }).getAttribute("href"))
      .toBe("/api/documentos/obras/5/cno");
    expect(texto(cartao)).not.toContain("Obra Delta");
    fireEvent.click(within(cartao).getByRole("button", { name: /Todas/ }));
    expect(endereco()).toBe("/documentos/garantias?ver=todas");
    expect(texto(screen.getByRole("region", { name: "Garantias" }))).toContain("Obra Delta");
  });
});

describe("Documentos: carga", () => {
  it("a falha de carga diz que nada foi perdido e tenta de novo", async () => {
    abrir("/documentos", "engenharia", new Error("fora do ar"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Não foi possível carregar os documentos: o servidor não respondeu a tempo.")).toBeTruthy();
    api.mockImplementation(async () => PAINEL);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" })); });
    expect(await screen.findByRole("region", { name: /^Números das certidões/ })).toBeTruthy();
  });
});

describe("Documentos com a resposta de antes (memoria.ts)", () => {
  afterEach(() => esquecer());
  const reabrir = (url = "/documentos") => {
    window.history.replaceState(null, "", url);
    render(<ProvedorMensagens><Pagina perfil="engenharia" /></ProvedorMensagens>);
  };

  it("volta com as certidões na tela antes de o servidor responder, e pergunta de novo", async () => {
    await jaLidas({ "/api/documentos": PAINEL });
    api.mockImplementation(calado);
    expect(piscouEsqueleto(reabrir)).toBe(false);
    expect(titulos()).toHaveLength(4);
    expect(api.mock.calls.map(c => c[0])).toEqual(["/api/documentos"]);
  });

  it("a conferência que falha aparece no lugar da lista, e os PDFs já escolhidos para anexar continuam na janela", async () => {
    await jaLidas({ "/api/documentos": PAINEL });
    let cair: (e: Error) => void = () => {};
    api.mockImplementation(() => new Promise((_ok, falha) => { cair = falha; }));
    vi.stubGlobal("fetch", vi.fn(calado));          // a leitura do PDF escolhido, no ar
    reabrir();
    fireEvent.change(screen.getByLabelText("Escolher PDFs para anexar"), { target: { files: [new File(["%PDF-1.4"], "cndt.pdf", { type: "application/pdf" })] } });
    const janela = screen.getByRole("dialog", { name: "Anexar PDF" });
    await act(async () => { cair(new Error("fora do ar")); });
    expect(screen.getByText("Não foi possível carregar os documentos: o servidor não respondeu a tempo.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Números das certidões/ })).toBeNull();
    expect(within(janela).getByRole("article", { name: "cndt.pdf" })).toBeTruthy();
    expect(janela.isConnected).toBe(true);
    vi.unstubAllGlobals();
  });
});

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { LER_SITUACAO_MS } from "./emailAoOrgao";
import { CartaoPleito, type Pleito } from "./FluxoOficio";
import { ProvedorMensagens } from "./mensagemFlutuante";
import { JA_ENTROU, MS_PERGUNTA, NAO_ENTROU, NEGATIVAS } from "./pedidoConferido";

const { api, apiForm } = vi.hoisted(() => ({ api: vi.fn(), apiForm: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api, apiForm }));

// O servidor so' troca a carta, a assinada, a previa e o pedido que a tela mostrava, e a resposta dele pode se perder: o que esta tela
// gravou sem saber nao e' "de outra pessoa", e a segunda tentativa entra.

const QUEDA = new ApiErro(0, "Sem conexão com o servidor.");
const PADRAO = "Pedimos 90 dias a mais, no ofício CT/301/EX/2026.";
const FOTOS = { id: 8, tipo: "outro", nome: "fotos.pdf", tamanho: 900, sha256: "f".repeat(64), gerado: false };
const RASCUNHO: Pleito = {
  id: 4, tipo: "prazo", rotulo: "Pedido de prorrogação", origem: "sistema", numero_oficio: "CT-301-EX-2026",
  data_base_mes: null, ciclo: null, dias: 90, justificativa: "Interferências na via", situacao: "rascunho",
  corpo_carta: null, corpo_padrao: PADRAO, montado_paginas: null, assinado_arquivo: null, nome_documento: null, conferencia: null, pendencias: [],
  enviado_em: null, envio_justificativa: null, anexos: [], exigidos: [], montado_sha256: null, assinado_sha256: null,
};
const MONTADO: Pleito = { ...RASCUNHO, situacao: "montado", corpo_carta: PADRAO, montado_paginas: 1, nome_documento: "Oficio 301.pdf", montado_sha256: "0".repeat(64) };
const ASSINADA = { situacao: "assinado", assinado_arquivo: "pleitos/a.pdf", assinado_sha256: "9".repeat(64), conferencia: { ok: true, avisos: [], paginas_montado: 1, certificado: 0 } };

const MONTOU = "Esta carta foi montada por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: confira o texto de agora";
const ASSINOU = "A carta assinada foi anexada por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: com a mudança, ela deixaria de valer";
const CORRIGIU = "Este pedido foi corrigido por Engenharia em 27/12 às 10:05, depois que esta página foi aberta: confira os dados de agora";
const PREVIA_MUDOU = "Os anexos mudaram depois da prévia: confira a prévia de agora antes de enviar";

/** As regras de `pleitos.montar`, `corrigir`, `remover_anexo` e `enviar`. `perder`: quantas respostas se perdem depois de gravar; com `cai`,
 *  o servidor fica fora depois da primeira. `repete`: o navegador manda outra vez o pedido cuja conexao caiu, e a tela so' ve a resposta do segundo. */
function servidor(inicial: Pleito, { perder = 1, cai = true, ano = 2026, repete = false } = {}) {
  const s = { agora: inicial, fora: false, perder, vez: 0, emails: 0, pedidos: [] as [string, Record<string, unknown>][] };
  const recusar = (status: number, codigo: string, mensagem: string) => { throw new ApiErro(status, mensagem, { codigo, mensagem }); };
  const conferir = (carta: unknown, assinada: unknown) => {
    if ((s.agora.montado_sha256 ?? null) !== carta) recusar(409, "CARTA_MUDOU", MONTOU);
    if (s.agora.assinado_sha256 && s.agora.assinado_sha256 !== assinada) recusar(409, "CARTA_MUDOU", ASSINOU);
  };
  const previa = () => ({ carta: s.agora.montado_sha256, para: ["orgao@exemplo.com"], copia: [], assunto: "Ofício 301/2026", corpo: "Bom dia.", total: 2048, limite: 26214400, pendencias: [],
    anexos: [{ nome: "Oficio 301.pdf", tamanho: 2048, sha256: s.agora.assinado_sha256 ?? s.agora.montado_sha256 }, ...s.agora.anexos.map(({ nome, tamanho, sha256 }) => ({ nome, tamanho, sha256 }))] });
  const SEM_CARTA = { situacao: "rascunho", montado_sha256: null, assinado_sha256: null, assinado_arquivo: null, nome_documento: null, conferencia: null };
  const atos: Record<string, (corpo: Record<string, never>) => object> = {
    montar: ({ corpo, carta_vista, assinada_vista }) => {
      conferir(carta_vista, assinada_vista);
      s.vez += 1;
      const antes = s.agora.numero_oficio!, numero = antes.replace(/\d{4}$/, String(ano)), naCarta = (n: string) => n.replaceAll("-", "/");
      const renumerar = (t: string) => t.replaceAll(naCarta(antes), naCarta(numero));
      s.agora = { ...s.agora, ...SEM_CARTA, situacao: "montado", numero_oficio: numero, montado_sha256: String(s.vez).repeat(64), montado_paginas: 1, nome_documento: "Oficio 301.pdf",
        corpo_padrao: renumerar(s.agora.corpo_padrao!), corpo_carta: renumerar(String(corpo).trim() || s.agora.corpo_padrao!) };
      return { ...s.agora, numero_mudou: numero !== antes };
    },
    corrigir: ({ visto, ...novo }) => {
      const numero = `CT-${String((novo as Record<string, string>).numero_oficio.match(/\d+/)![0]).padStart(3, "0")}-EX-2026`, v = visto as Partial<Pleito>;
      if (s.agora.numero_oficio === numero && s.agora.dias === (novo as Partial<Pleito>).dias) return s.agora;
      if (v.numero_oficio !== s.agora.numero_oficio || v.dias !== s.agora.dias) recusar(409, "CARTA_MUDOU", CORRIGIU);
      conferir(v.montado_sha256, v.assinado_sha256);
      s.agora = { ...s.agora, ...SEM_CARTA, ...novo, numero_oficio: numero };
      return s.agora;
    },
    remover: () => { s.agora = { ...s.agora, anexos: [] }; return s.agora; },
    enviar: ({ anexos_previa }) => {
      if (JSON.stringify(anexos_previa) !== JSON.stringify(previa().anexos)) recusar(422, "ANEXOS_MUDARAM", PREVIA_MUDOU);
      s.emails += 1; s.agora = { ...s.agora, situacao: "enviado" };
      return { envio_id: 9 };
    },
  };
  api.mockImplementation(async (rota: string, pedido?: RequestInit) => {
    if (s.fora) throw QUEDA;
    if (rota.includes("/numero-oficio?")) return { na_carta: "", usos: [] };
    if (rota.endsWith("/previa")) return previa();
    if (pedido?.method !== "POST") return s.agora;
    const ato = rota.split("/").at(-1)!, corpo = JSON.parse(String(pedido.body ?? "{}"));
    s.pedidos.push([ato, corpo]);
    const r = atos[ato](corpo);
    if (repete) return atos[ato](corpo);
    if (s.perder > 0) { s.perder -= 1; s.fora = cai; throw QUEDA; }
    return r;
  });
  return s;
}

/** A pagina da obra: o cartao, que se le de novo quando algo muda. */
function Tela({ inicial }: { inicial: Pleito }) {
  const [p, setP] = useState(inicial);
  return <ProvedorMensagens><CartaoPleito p={p} podeEditar aoMudar={async () => { await api("/api/pleitos/4").then(setP, () => {}); }} /></ProvedorMensagens>;
}
const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const clicar = async (nome: string, dentro: ParentNode = document.body) => { fireEvent.click(within(dentro as HTMLElement).getByRole("button", { name: nome })); await passar(0); };
const texto = () => document.getElementById("carta-pleito-4") as HTMLTextAreaElement;
const escrever = (valor: string) => fireEvent.change(texto(), { target: { value: valor } });
const alerta = () => screen.queryAllByRole("alert").map(x => x.textContent).join(" | ");
/** O tom do motivo na tela: a tentativa que entrou e' aviso, e nao falha. */
const amarelo = () => screen.getAllByRole("alert").map(x => x.classList.contains("k-aviso--alerta"));
const vistas = (s: { pedidos: [string, Record<string, unknown>][] }) => s.pedidos.filter(x => x[0] === "montar").map(x => [x[1].corpo, x[1].carta_vista]);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); api.mockReset(); apiForm.mockReset(); });

describe("Montar a carta com a resposta perdida", () => {
  it("mudado o texto, o clique seguinte monta por cima da carta desta tela, em vez de dizer que outra pessoa a montou", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    escrever("Primeiro texto.");
    await clicar("Montar carta");
    expect(alerta()).toBe("Não foi possível confirmar se a carta do ofício CT-301-EX-2026 foi montada. Sem conexão com o servidor.");
    escrever("Segundo texto.");
    s.fora = false;                                              // o servidor voltou, e a tela ainda nao perguntou
    await clicar("Montar carta");
    expect(vistas(s)).toEqual([["Primeiro texto.", MONTADO.montado_sha256], ["Segundo texto.", MONTADO.montado_sha256], ["Segundo texto.", "1".repeat(64)]]);
    expect(screen.getByText("Carta montada.")).toBeTruthy();
    expect([alerta(), s.agora.corpo_carta, texto().value]).toEqual(["", "Segundo texto.", "Segundo texto."]);
    expect(screen.queryByText(/montada em outra tela|ainda não está no PDF/)).toBeNull();
  });

  it("quem seguiu escrevendo fica com a caixa, sabe que a carta é a de antes, e o clique seguinte já leva a de agora", async () => {
    const s = servidor(RASCUNHO);
    render(<Tela inicial={RASCUNHO} />);
    await clicar("Montar carta");
    texto().focus();
    escrever(`${PADRAO} Mais um parágrafo.`);
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect([alerta(), amarelo(), screen.queryByText("Carta montada.")]).toEqual([JA_ENTROU, [true], null]);
    expect(texto().value).toBe(`${PADRAO} Mais um parágrafo.`);
    expect([texto().closest("details")!.open, document.activeElement]).toEqual([true, texto()]);          // a primeira montagem recolhe o texto
    expect(screen.getByText(/O texto da carta mudou e ainda não está no PDF/)).toBeTruthy();
    expect(screen.queryByText(/montada em outra tela/)).toBeNull();
    await clicar("Montar carta");
    expect(vistas(s).at(-1)).toEqual([`${PADRAO} Mais um parágrafo.`, "1".repeat(64)]);
    expect([alerta(), s.vez]).toEqual(["", 2]);
  });

  it("a caixa vazia, que sai com o texto padrão, é reconhecida", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    escrever("");
    await clicar("Montar carta");
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect(screen.getByText("Carta montada.")).toBeTruthy();
    expect([alerta(), s.vez, texto().value]).toEqual(["", 1, PADRAO]);
  });

  it("na virada do ano, o nº que muda no texto não esconde a carta, e a tela diz o nº novo", async () => {
    const s = servidor(RASCUNHO, { ano: 2027 });
    render(<Tela inicial={RASCUNHO} />);
    await clicar("Montar carta");
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect(screen.getByText("Nº CT-301-EX-2027, com o ano da data da carta.")).toBeTruthy();
    expect([alerta(), texto().value]).toEqual(["", "Pedimos 90 dias a mais, no ofício CT/301/EX/2027."]);
  });

  // o servidor so' troca no texto o nº que o oficio tinha: a primeira tentativa ja' o tinha mudado, e a segunda carta citava o antigo
  it("na virada do ano, o texto mudado antes da segunda tentativa sai com o nº de agora, e a mensagem também", async () => {
    const s = servidor(RASCUNHO, { ano: 2027 });
    render(<Tela inicial={RASCUNHO} />);
    await clicar("Montar carta");
    escrever(`${PADRAO} Mais um parágrafo.`);
    s.fora = false;
    await clicar("Montar carta");
    expect(screen.getByText("Nº CT-301-EX-2027, com o ano da data da carta.")).toBeTruthy();
    const NOVO = "Pedimos 90 dias a mais, no ofício CT/301/EX/2027. Mais um parágrafo.";
    expect([alerta(), s.agora.corpo_carta, texto().value]).toEqual(["", NOVO, NOVO]);
  });

  it("na virada do ano, quem seguiu escrevendo tem o nº de agora no texto da caixa", async () => {
    const s = servidor(RASCUNHO, { ano: 2027 });
    render(<Tela inicial={RASCUNHO} />);
    await clicar("Montar carta");
    escrever(`${PADRAO} Mais um parágrafo.`);
    s.fora = false;
    await passar(MS_PERGUNTA);
    const NOVO = "Pedimos 90 dias a mais, no ofício CT/301/EX/2027. Mais um parágrafo.";
    expect([alerta(), texto().value]).toEqual([JA_ENTROU, NOVO]);
    await clicar("Montar carta");
    expect([alerta(), s.agora.corpo_carta]).toEqual(["", NOVO]);
  });

  it("o navegador que repete sozinho o pedido: a recusa do segundo não esconde a carta que o primeiro montou", async () => {
    const s = servidor(MONTADO, { perder: 0, repete: true });
    render(<Tela inicial={MONTADO} />);
    escrever("Primeiro texto.");
    await clicar("Montar carta");
    expect([alerta(), screen.getByText("Carta montada.") !== null, s.vez, texto().value]).toEqual(["", true, 1, "Primeiro texto."]);
  });

  it("a assinada que a colega anexou na carta desta tela não se perde: a recusa diz de quem é", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    escrever("Primeiro texto.");
    await clicar("Montar carta");
    escrever("Segundo texto.");
    s.fora = false;
    s.agora = { ...s.agora, ...ASSINADA };
    await clicar("Montar carta");
    expect(alerta()).toContain(ASSINOU);
    expect([s.vez, s.agora.assinado_sha256, texto().value]).toEqual([1, ASSINADA.assinado_sha256, "Segundo texto."]);
  });

  it("a carta que outra pessoa montou no lugar da desta tela continua recusando", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    escrever("Primeiro texto.");
    await clicar("Montar carta");
    escrever("Segundo texto.");
    s.fora = false;
    s.agora = { ...s.agora, corpo_carta: "Texto da colega.", montado_sha256: "c".repeat(64) };
    await clicar("Montar carta");
    expect(alerta()).toContain(MONTOU);
    expect(s.agora.corpo_carta).toBe("Texto da colega.");
    expect(screen.getByText(/montada em outra tela/)).toBeTruthy();
  });
});

describe("Corrigir o ofício com a resposta perdida", () => {
  const janela = () => screen.getByRole("dialog");
  const campo = (nome: string) => within(janela()).getByLabelText(nome) as HTMLInputElement;
  async function corrigir(dias: string) {
    if (!screen.queryByRole("dialog")) await clicar("Corrigir nº, dias ou justificativa");
    fireEvent.change(campo("Dias de prorrogação"), { target: { value: dias } });
    await clicar("Salvar", janela());
  }

  it("confirma sozinho quando o servidor volta, e a janela fecha", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    await corrigir("120");
    expect(within(janela()).getByRole("alert").textContent).toBe("Não foi possível confirmar se o ofício CT-301-EX-2026 foi corrigido. Sem conexão com o servidor.");
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect(screen.getByText("Ofício corrigido.")).toBeTruthy();
    expect([screen.queryByRole("dialog"), screen.getByText("120 dias pedidos") !== null, s.pedidos.length]).toEqual([null, true, 1]);
  });

  it("outro número de dias na segunda tentativa entra por cima da primeira, e não é recusado como de outra pessoa", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    await corrigir("120");
    s.fora = false;
    await corrigir("150");
    expect([screen.queryByRole("dialog"), alerta(), s.agora.dias]).toEqual([null, "", 150]);
    expect(s.pedidos.at(-1)![1].visto).toEqual({ numero_oficio: "CT-301-EX-2026", dias: 120, justificativa: "Interferências na via", montado_sha256: null, assinado_sha256: null });
  });

  it("quem segue mexendo quando o servidor volta lê, em amarelo, que a primeira tentativa entrou", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    await corrigir("120");
    fireEvent.change(campo("Dias de prorrogação"), { target: { value: "150" } });
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect([within(janela()).getByRole("alert").textContent, amarelo(), campo("Dias de prorrogação").value]).toEqual([JA_ENTROU, [true], "150"]);
  });

  it("a carta que a colega montou com o pedido desta tela não se perde; a que ela corrigiu também não", async () => {
    const s = servidor(MONTADO);
    render(<Tela inicial={MONTADO} />);
    await corrigir("120");
    s.fora = false;
    const daPrimeira = s.agora;
    s.agora = { ...s.agora, ...MONTADO, dias: 120, montado_sha256: "c".repeat(64) };
    await corrigir("150");
    expect(within(janela()).getByRole("alert").textContent).toContain(MONTOU);
    s.agora = { ...daPrimeira, dias: 200 };
    await corrigir("160");
    expect(within(janela()).getByRole("alert").textContent).toContain(CORRIGIU);
    expect(s.agora.dias).toBe(200);
  });
});

describe("Com a prévia aberta", () => {
  const COM_FOTOS: Pleito = { ...MONTADO, ...ASSINADA, anexos: [FOTOS] };
  const EMAIL = "Prezada fiscal, as fotos seguem depois.";
  const previa = () => screen.getByLabelText("Prévia do e-mail");
  const corpo = () => within(previa()).getByRole("textbox", { name: "Corpo da mensagem" });
  const naLista = () => Array.from(previa().querySelectorAll(".ol-anexo__nome")).map(x => x.textContent);
  async function abrir() {
    await clicar("Prévia do e-mail");
    corpo().innerHTML = `<div>${EMAIL}</div>`;
    fireEvent.input(corpo());
  }

  it("o anexo removido com a resposta perdida sai da prévia quando o servidor volta, e o e-mail escrito fica", async () => {
    const s = servidor(COM_FOTOS);
    render(<Tela inicial={COM_FOTOS} />);
    await abrir();
    await clicar("Remover fotos.pdf");
    expect(alerta()).toContain("Não foi possível confirmar se o anexo do ofício CT-301-EX-2026 foi removido");
    expect(naLista()).toEqual(["Oficio 301.pdf", "fotos.pdf"]);
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect(screen.getByText("Anexo removido.")).toBeTruthy();
    expect([naLista(), corpo().textContent, alerta()]).toEqual([["Oficio 301.pdf"], EMAIL, ""]);
    await clicar("Enviar", previa());
    expect([s.emails, screen.getByText("Ofício enviado ao órgão.") !== null]).toEqual([1, true]);
  });

  it("o e-mail que não chegou ao servidor, com o ofício mudado no meio: a segunda tentativa confere a prévia de agora, e sai um só", async () => {
    const s = servidor(COM_FOTOS, { perder: 0 });
    render(<Tela inicial={COM_FOTOS} />);
    await abrir();
    s.fora = true;
    await clicar("Enviar", previa());
    await passar(4 * LER_SITUACAO_MS);
    s.fora = false;
    s.agora = { ...s.agora, anexos: [] };                          // a colega tirou as fotos
    await passar((NEGATIVAS + 2) * MS_PERGUNTA);
    expect(alerta()).toBe(NAO_ENTROU);
    await clicar("Enviar", previa());
    expect([alerta(), s.emails, corpo().textContent]).toEqual([PREVIA_MUDOU, 0, EMAIL]);
    expect(naLista()).toEqual(["Oficio 301.pdf"]);
    await clicar("Enviar", previa());
    expect([alerta(), s.emails, screen.getByText("Ofício enviado ao órgão.") !== null]).toEqual(["", 1, true]);
  });

  it("montada de novo com a resposta perdida, a prévia passa à carta nova sem fechar", async () => {
    const s = servidor({ ...MONTADO, anexos: [FOTOS] });
    render(<Tela inicial={{ ...MONTADO, anexos: [FOTOS] }} />);
    await abrir();
    escrever("Texto corrigido.");
    await clicar("Montar carta");
    s.fora = false;
    await passar(MS_PERGUNTA);
    expect(screen.getByText("Carta montada.")).toBeTruthy();
    expect(corpo().textContent).toBe(EMAIL);
    await clicar("Enviar", previa());
    expect(s.emails).toBe(1);
    expect((s.pedidos.at(-1)![1].anexos_previa as { sha256: string }[])[0].sha256).toBe("1".repeat(64));
  });
});

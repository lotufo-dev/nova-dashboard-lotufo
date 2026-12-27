import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Admin from "./Admin";
import { dicaDaAdministracao } from "./adminDica";
import { ApiErro } from "./api";
import type { Conferencia, Envio, Monitoramento, PendenciasCadastro, Servico } from "./administracao";
import { ProvedorMensagens } from "./mensagemFlutuante";
import type { AbaAdmin, Busca } from "./rota";

// A Administracao no kit (prototipo aprovado de 03/12/2026). Os textos e o comportamento de cada aba; o desenho fica nas
// fotos da prova visual.

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), api }));

afterEach(() => { cleanup(); api.mockReset(); window.history.replaceState(null, "", "/"); });

const AGORA = new Date().toISOString();

function servico(chave: Servico["chave"], parte: Partial<Servico> = {}): Servico {
  const nomes: Record<Servico["chave"], [string, string]> = {
    rm: ["Sincronização com o RM", "rm"], siga: ["Leitura do SIGA", "siga"], radar: ["Radar de licitações", "radar"],
    backup: ["Backup do servidor", "backup"], externa: ["Cópia externa", "copia-externa"],
    copia_email: ["Cópia de segurança por e-mail", "copia-email"], emails: ["E-mails automáticos", "emails"], seguranca: ["Segurança", "seguranca"],
  };
  return { chave, nome: nomes[chave][0], ancora: nomes[chave][1], nivel: "ok", estado: "ok", selo: "Em dia", tom: "bom", atencao: null, ...parte };
}

function monitoramento(trocas: Partial<Record<Servico["chave"], Partial<Servico>>> = {}): Monitoramento {
  const chaves: Servico["chave"][] = ["rm", "siga", "radar", "backup", "externa", "copia_email", "emails", "seguranca"];
  return { conferido_em: AGORA, servicos: chaves.map(c => servico(c, trocas[c])),
           responsavel_tecnico: { nome: "Responsável Técnico", email: "responsavel@exemplo.com.br" } };
}

const OBRA = { contrato_id: 7, obra: "Rodovia MT-388", obra_numero: "082/2025" };
function conferencia(parte: Partial<Conferencia> = {}): Conferencia {
  return {
    hoje: "2026-12-04", desfeitas_desde: "2026-11-04", notas_sem_medicao: [], medicoes_sem_nf: [], divergencias: [],
    alocacoes_desfeitas: [], recebidas_sem_baixa: [], baixados_com_diferenca: [],
    totais: { alocacoes_desfeitas: 0 }, ha_mais: { alocacoes_desfeitas: false },
    fila_antiga: { arquivada: null, detectadas: [], notas: 0 }, rm: servico("rm"), ...parte,
  };
}
const nota = (nota_id: number) => ({ ...OBRA, nota_id, numero: String(500 + nota_id), serie: null, coligada: 1, empresa: "Empresa de teste",
                                     emissao: "2026-11-20", valor_centavos: 123_456, campo_livre1: "MED 3" });

const CADASTRO_VAZIO: PendenciasCadastro = { documentos: [], sem_data: [], capa: [], ultima_aplicacao: null };

type Rotas = Record<string, unknown | ((url: string, init?: RequestInit) => unknown)>;
function servir(rotas: Rotas = {}) {
  const base: Rotas = {
    "/api/admin/monitoramento": monitoramento(), "/api/admin/conferencia": conferencia(),
    "/api/admin/pendencias-cadastro": CADASTRO_VAZIO, ...rotas,
  };
  api.mockImplementation(async (url: string, init?: RequestInit) => {
    const chave = Object.keys(base).filter(k => url === k || url.startsWith(`${k}?`)).sort((a, b) => b.length - a.length)[0];
    if (chave === undefined) throw new Error(`rota sem resposta no teste: ${url}`);
    const r = base[chave];
    return typeof r === "function" ? (r as (u: string, i?: RequestInit) => unknown)(url, init) : r;
  });
}

const ir = vi.fn();
function abrir(aba: AbaAdmin, busca: Busca = {}) {
  return render(<ProvedorMensagens><Admin aba={aba} busca={busca} ir={ir} eu={1} /></ProvedorMensagens>);
}
const chamadas = (prefixo: string) => api.mock.calls.filter(c => String(c[0]).startsWith(prefixo));

describe("Administração: cabeçalho e abas", () => {
  it("cada aba tem endereço próprio; a contagem aparece só quando há o que olhar", async () => {
    servir({
      "/api/admin/monitoramento": monitoramento({ rm: { nivel: "falha", estado: "falhou", selo: "Falha", tom: "ruim" } }),
      "/api/admin/conferencia": conferencia({ notas_sem_medicao: [nota(1), nota(2)] }),
    });
    abrir("usuarios", {});
    api.mockClear();
    const abas = screen.getByRole("navigation", { name: "Partes da Administração" });
    const link = (nome: RegExp) => within(abas).getByRole("link", { name: nome });
    const conta = (nome: RegExp) => link(nome).querySelector(".k-contador")?.firstChild?.textContent ?? null;
    await waitFor(() => expect(conta(/^Monitoramento/)).toBe("1"));
    expect(link(/^Monitoramento/).getAttribute("href")).toBe("/admin");
    expect(conta(/^Conferência com o RM/)).toBe("2");
    expect(link(/^Conferência com o RM/).getAttribute("href")).toBe("/admin/conferencia");
    expect(conta(/^Cadastro/)).toBeNull();
    expect(link(/^Envios/).getAttribute("href")).toBe("/admin/envios");
    expect(link(/^Usuários/).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Administração");
    const caminho = screen.getByRole("navigation", { name: "Caminho" });
    expect(within(caminho).getByRole("link", { name: "Administração" }).getAttribute("href")).toBe("/admin");
    expect(within(caminho).getByText("Usuários").getAttribute("aria-current")).toBe("page");
  });

  it("sem falha, a contagem do Monitoramento é a dos serviços que pedem atenção", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ siga: { nivel: "atencao", selo: "Leitura pedida", tom: "alerta" },
                                                         radar: { nivel: "atencao", selo: "Fonte com problema", tom: "alerta" } }) });
    abrir("monitoramento");
    const aba = await screen.findByRole("link", { name: /^Monitoramento2/ });
    expect(aba.textContent).toContain("2 requer atenção");
    // o Monitoramento e' o endereco /admin: o caminho termina nele, sem link
    expect(within(screen.getByRole("navigation", { name: "Caminho" })).queryByRole("link")).toBeNull();
  });

  it("onde ver o que a aba mostrava, para quem não é admin (o aviso da Início)", () => {
    expect(dicaDaAdministracao("envios")).toEqual(expect.objectContaining({ rotulo: "Abrir Medições", para: { tela: "medicoes" } }));
    expect(dicaDaAdministracao("conferencia", { obra: "7" })).toEqual(expect.objectContaining({
      rotulo: "Abrir a obra", para: { tela: "obra", id: 7, aba: "medicoes" } }));
    expect(dicaDaAdministracao("conferencia", { obra: "x" })?.rotulo).toBe("Abrir Medições");
    expect(dicaDaAdministracao("usuarios")).toBeUndefined();
    expect(dicaDaAdministracao(undefined)).toBeUndefined();
  });
});

describe("Administração > Monitoramento", () => {
  it("a faixa cita o serviço em falha com o link para o cartão; Conferir novamente relê", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ backup: { nivel: "falha", estado: "atrasado", selo: "Atrasado", tom: "ruim", banco: AGORA } }) });
    abrir("monitoramento");
    const faixa = await screen.findByText("Com falha:");
    const p = faixa.closest("p")!;
    expect(within(p).getByRole("link", { name: "Backup do servidor" }).getAttribute("href")).toBe("/admin#backup");
    expect(screen.getByText(/^Conferido às/)).toBeTruthy();
    // os tres grupos de cartoes
    for (const g of ["Dados que entram", "Cópias", "E-mail e segurança"]) screen.getByRole("heading", { level: 2, name: g });
    // o backup em falha: sem botao, com o responsavel tecnico do cadastro
    expect(screen.getByText(/Avise o responsável técnico, Responsável Técnico \(responsavel@exemplo\.com\.br\)/)).toBeTruthy();
    const antes = chamadas("/api/admin/monitoramento").length;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Conferir novamente/ })); });
    expect(chamadas("/api/admin/monitoramento").length).toBe(antes + 1);
  });

  it("cópia externa sem cópia nova do banco: o cartão diz desde quando e não culpa o acesso à pasta", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ externa: { nivel: "falha", estado: "atrasada", selo: "Atrasada", tom: "ruim",
      banco: AGORA, arquivos: AGORA, erro: "nenhuma cópia nova saiu deste servidor desde 01/12 às 07:50", erro_em: null, erro_arquivos: false } }) });
    abrir("monitoramento");
    expect(await screen.findByText("Falha na cópia do banco (nenhuma cópia nova saiu deste servidor desde 01/12 às 07:50).")).toBeTruthy();
    expect(screen.getByText(/ele confere a tarefa do servidor e a pasta externa\.$/)).toBeTruthy();
  });

  it("o backup que nunca rodou não diz \"desde —\"", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ backup: { nivel: "falha", estado: "atrasado", selo: "Falha", tom: "ruim", banco: null } }) });
    abrir("monitoramento");
    expect(await screen.findByText(/^Nenhum snapshot guardado neste servidor\. Confira a tarefa/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/desde —/);
  });

  it("a pasta de backups sem acesso: o cartão não diz que há zero cópias nem que nunca houve uma", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ backup: { nivel: "falha", estado: "falhou", selo: "Falha", tom: "ruim", banco: null, guardadas: 0, pasta_sem_acesso: true } }) });
    abrir("monitoramento");
    expect(await screen.findByText(/^A pasta de backups está sem acesso\. Confira a tarefa/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nenhum snapshot|0 cópias/);
  });

  it("tudo em dia: a faixa diz isso, sem contagem na aba", async () => {
    servir();
    abrir("monitoramento");
    await screen.findByText("Todos os serviços em dia.");
    expect(screen.getByRole("link", { name: "Monitoramento" }).querySelector(".k-contador")).toBeNull();
  });

  it("Sincronizar agora roda a sincronização e confirma com o que a rodada leu", async () => {
    servir({ "/api/rm/sincronizar": { estado: "success", nfs: 12, baixas: 3, alocacoes: 2, sugestoes: 1, terminado_em: AGORA } });
    abrir("monitoramento");
    const sincronizar = await screen.findByRole("button", { name: "Sincronizar agora" });
    await act(async () => { fireEvent.click(sincronizar); });
    expect(api).toHaveBeenCalledWith("/api/rm/sincronizar", expect.objectContaining({ method: "POST" }));
    expect(await screen.findByText(/^Sincronização concluída às/)).toBeTruthy();
    screen.getByText("Nesta rodada: 12 notas e 3 baixas lidas; 2 vinculadas automaticamente e 1 ambíguas na Conferência.");
  });

  it("a sincronização que falha fica no alto, com o erro do servidor", async () => {
    servir({ "/api/rm/sincronizar": { estado: "failed", erro: "o RM não respondeu em 30 segundos" } });
    abrir("monitoramento");
    const sincronizar = await screen.findByRole("button", { name: "Sincronizar agora" });
    await act(async () => { fireEvent.click(sincronizar); });
    expect((await screen.findByRole("alert")).textContent).toContain("o RM não respondeu em 30 segundos");
  });

  it("RM atrasado com as rodadas falhando: o cartão diz o motivo, e só manda conferir a tarefa quando ela não roda", async () => {
    const ha = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const rm = (rodada: object) => ({ rm: { nivel: "falha" as const, estado: "atrasado", selo: "Atrasado", tom: "ruim" as const, atraso_horas: 4, ultima_boa_em: ha(4),
      ultima_rodada: { id: 9, disparo: "agendado", estado: "failed", iniciado_em: ha(1), terminado_em: ha(1), erro: "a senha do RM venceu", ...rodada } } });
    servir({ "/api/admin/monitoramento": monitoramento(rm({})) });
    abrir("monitoramento");
    const aviso = (await screen.findByText(/^Sem rodada bem-sucedida desde/)).textContent!;
    expect(aviso).toMatch(/\(há 4 h\)\. A última rodada, de .+, falhou: a senha do RM venceu\.$/);
    cleanup();
    // a ultima tentativa tambem e' antiga (ou foi a que deu certo): a tarefa parou
    for (const rodada of [{ iniciado_em: ha(4), estado: "success", erro: null }, { iniciado_em: ha(3.5) }]) {
      servir({ "/api/admin/monitoramento": monitoramento(rm(rodada)) });
      abrir("monitoramento");
      expect((await screen.findByText(/^Sem rodada bem-sucedida desde/)).textContent).toMatch(/Ela roda de hora em hora: confira a tarefa no servidor\.$/);
      cleanup();
    }
  });

  it("a cópia de segurança por e-mail tem esse nome no cartão e no botão", async () => {
    servir({ "/api/admin/copia-dono": { emails: 1, partes: 1, completo: true } });
    abrir("monitoramento");
    await screen.findByRole("heading", { name: "Cópia de segurança por e-mail" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gerar cópia de segurança por e-mail agora" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/copia-dono", expect.objectContaining({ method: "POST" }));
    expect(await screen.findByText("Cópia gerada e enviada por e-mail (1 e-mail).")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Cópia do dono/);
  });

  it("a cópia presa mostra os dois assuntos a procurar nos Enviados (o de antes da troca de nome)", async () => {
    const presa = { mensagem: "reservado", reservado_em: AGORA, reservado_por_nome: "Administração", liberavel_a_partir_de: null,
                    tabela: "copia_dono_envios", id: 4, parte: 2, partes: 3,
                    assunto: "Dashboard Lotufo: cópia de segurança por e-mail de 29/10/2026 (parte 2 de 3)",
                    assunto_antigo: "Dashboard Lotufo: cópia cifrada de 29/10/2026 (parte 2 de 3)" };
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: { nivel: "atencao", estado: "presa", selo: "Atenção", tom: "alerta", presa } }) });
    abrir("monitoramento");
    fireEvent.click(await screen.findByRole("button", { name: "Liberar envio" }));
    const janela = screen.getByRole("dialog", { name: /Liberar envio/ });
    expect(janela.textContent).toContain("“Dashboard Lotufo: cópia de segurança por e-mail de 29/10/2026 (parte 2 de 3)”");
    expect(janela.textContent).toContain("ou, se a cópia saiu antes da troca de nome, “Dashboard Lotufo: cópia cifrada de 29/10/2026 (parte 2 de 3)”");
  });

  // ---- a copia de seguranca por e-mail: o Reenviar (#482)
  const COPIA_FEITA = { estado: "ok", nivel: "ok" as const, selo: "Em dia", tom: "bom" as const, ultima_copia: AGORA, ultimo_envio: AGORA };
  const presa = (id: number, parte: number) => ({ mensagem: "Este envio está em andamento ou foi interrompido.", codigo: "ENVIO_RESERVADO",
    reservado_em: AGORA, reservado_por_nome: "Administração", liberavel_a_partir_de: null, tabela: "copia_dono_envios", id, parte, partes: 3,
    assunto: `Dashboard Lotufo: cópia de segurança por e-mail de 05/11/2026 (parte ${parte} de 3)` });

  it("o 409 do Reenviar abre a liberação com a linha do erro; liberar não envia nada", async () => {
    servir({
      "/api/admin/monitoramento": monitoramento({ copia_email: COPIA_FEITA }),
      "/api/admin/copia-dono/reenviar": () => { throw new ApiErro(409, "reservado", presa(5, 1)); },
      "/api/envios/liberar": { ok: true },
    });
    abrir("monitoramento");
    const alvo1 = await screen.findByRole("button", { name: /Reenviar por e-mail/ });
    await act(async () => { fireEvent.click(alvo1); });
    const janela = await screen.findByRole("dialog", { name: /Liberar envio/ });
    expect(janela.textContent).toContain("A parte 1 de 3 da cópia está reservada");
    fireEvent.change(within(janela).getByLabelText("Justificativa"), { target: { value: "conferi os Enviados e não saiu" } });
    fireEvent.click(within(janela).getByRole("checkbox"));
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Liberar envio" })); });
    expect(api).toHaveBeenCalledWith("/api/envios/liberar", expect.objectContaining({ method: "POST", body: JSON.stringify({
      tabela: "copia_dono_envios", id: 5, justificativa: "conferi os Enviados e não saiu", conferi_enviados: true }) }));
    expect(await screen.findByText("Reserva removida. Nenhum e-mail foi enviado.")).toBeTruthy();
    expect(screen.queryByText(/envie de novo/)).toBeNull();
  });

  it("a cópia que saiu e ficou sem o registro final se conclui, sem justificativa nem declaração", async () => {
    const saiu = { ...presa(6, 1), ja_saiu: true, mensagem: "Este e-mail já saiu em 05/11 às 03:06, pela conta copia@exemplo.com.br, com o assunto “Cópia”. Não envie de novo: conclua o registro do envio." };
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: { nivel: "atencao", estado: "presa", selo: "Atenção", tom: "alerta", presa: saiu } }),
             "/api/envios/liberar": { ok: true, concluido: "O registro do envio foi concluído: não envie de novo." } });
    abrir("monitoramento");
    fireEvent.click(await screen.findByRole("button", { name: "Concluir registro" }));
    expect(document.body.textContent).not.toContain("não foi enviado");
    const janela = screen.getByRole("dialog", { name: "Concluir o registro do envio" });
    expect(within(janela).queryByRole("checkbox")).toBeNull();
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Concluir registro" })); });
    expect(await screen.findByText("O registro do envio foi concluído: não envie de novo.")).toBeTruthy();
  });

  it("a cópia achada nos Enviados se encerra, sem justificativa nem declaração", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: { nivel: "atencao", estado: "presa", selo: "Atenção", tom: "alerta", presa: { ...presa(6, 1), saida: "encerrar" } } }),
             "/api/envios/liberar": { ok: true, concluido: "Envio encerrado: o e-mail consta nos Enviados. Não envie de novo." } });
    abrir("monitoramento");
    fireEvent.click(await screen.findByRole("button", { name: "Liberar envio" }));
    const janela = screen.getByRole("dialog", { name: /Liberar envio/ });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "O e-mail consta nos Enviados: encerrar" })); });
    expect(api).toHaveBeenCalledWith("/api/envios/liberar", expect.objectContaining({ body: JSON.stringify({
      tabela: "copia_dono_envios", id: 6, justificativa: "", conferi_enviados: false, consta_nos_enviados: true }) }));
    expect(await screen.findByText("Envio encerrado: o e-mail consta nos Enviados. Não envie de novo.")).toBeTruthy();
  });

  it("o Reenviar que saiu sem o resultado na auditoria avisa, em alerta e sem sumir, para não enviar de novo", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: COPIA_FEITA }),
             "/api/admin/copia-dono/reenviar": { emails: 1, partes: 1, completo: true, resultado_auditado: false } });
    abrir("monitoramento");
    const alvo2 = await screen.findByRole("button", { name: /Reenviar por e-mail/ });
    await act(async () => { fireEvent.click(alvo2); });
    const aviso = await screen.findByText("Cópia reenviada por e-mail, mas o resultado não ficou na auditoria.");
    expect(document.body.textContent).toContain("Não envie de novo: confira os Enviados.");
    expect(aviso.closest(".k-toast")?.className ?? "").toContain("k-toast--alerta");
    expect(screen.queryByText("Cópia mais recente reenviada por e-mail.")).toBeNull();
  });

  it("a cópia gerada com envio parcial mostra a falha, não a confirmação", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: COPIA_FEITA }),
             "/api/admin/copia-dono": { emails: 1, partes: 3, completo: false } });
    abrir("monitoramento");
    const alvo3 = await screen.findByRole("button", { name: "Gerar cópia de segurança por e-mail agora" });
    await act(async () => { fireEvent.click(alvo3); });
    expect(await screen.findByText("Cópia gerada; o envio por e-mail não saiu inteiro.")).toBeTruthy();
    expect(screen.getByText("1 de 3 partes enviadas.")).toBeTruthy();
    expect(screen.queryByText(/gerada e enviada por e-mail/)).toBeNull();
  });

  it("sem cópia gerada não há Reenviar por e-mail", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ copia_email: { nivel: "atencao", estado: "atrasada", selo: "Atrasada", tom: "alerta",
                                                                        ultima_copia: null, ultimo_envio: null, dias: null } }) });
    abrir("monitoramento");
    expect(await screen.findByRole("button", { name: "Gerar cópia de segurança por e-mail agora" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reenviar por e-mail/ })).toBeNull();
  });

  it("Solicitar leitura do SIGA pede a leitura e diz que o cartão segue até ela chegar", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ siga: { nivel: "falha", estado: "atrasado", selo: "Atrasado", tom: "ruim",
                                                                 ultima_leitura: AGORA, processos: 28, pode_pedir: true } }),
             "/api/siga/atualizar": { ok: true } });
    abrir("monitoramento");
    const alvo4 = await screen.findByRole("button", { name: "Solicitar leitura do SIGA" });
    await act(async () => { fireEvent.click(alvo4); });
    expect(api).toHaveBeenCalledWith("/api/siga/atualizar", expect.objectContaining({ method: "POST" }));
    expect(await screen.findByText(/^Leitura do SIGA solicitada às/)).toBeTruthy();
    expect(screen.getByText("O cartão continua como Atrasado, na faixa e no sino, até a leitura chegar.")).toBeTruthy();
  });

  it("com a cópia sendo gerada, pedir outra ação não solta o botão dela: o segundo clique não manda outra", async () => {
    let terminar: (r: unknown) => void = () => {};
    servir({ "/api/admin/monitoramento": monitoramento({ siga: { ultima_leitura: AGORA, processos: 28, pode_pedir: true } }),
             "/api/siga/atualizar": { ok: true }, "/api/admin/copia-dono": () => new Promise(ok => { terminar = ok; }) });
    abrir("monitoramento");
    const gerar = await screen.findByRole("button", { name: /Gerar cópia de segurança por e-mail agora/ });
    await act(async () => { fireEvent.click(gerar); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Solicitar leitura do SIGA" })); });
    expect(await screen.findByText(/^Leitura do SIGA solicitada às/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gerando…" })).toBeTruthy();
    fireEvent.click(gerar);
    expect(chamadas("/api/admin/copia-dono")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Solicitar leitura do SIGA" })).toBeTruthy();     // a do SIGA ja' terminou
    await act(async () => { terminar({ emails: 1, partes: 1, completo: true }); });
    expect(screen.getByRole("button", { name: /Gerar cópia de segurança por e-mail agora/ })).toBeTruthy();
  });

  it("a sentinela parada avisa desde quando, e o bloco diz o período certo dos alertas", async () => {
    const antes = new Date(Date.now() - 20 * 60_000).toISOString();
    servir({ "/api/admin/monitoramento": monitoramento({ seguranca: { nivel: "atencao", estado: "parada", selo: "Atenção", tom: "alerta",
      alertas: [], periodo_dias: 7, cadeia_integra: true,
      sentinela: { roda: true, verificada_em: antes, parada: true, intervalo_min: 5 } } }) });
    abrir("monitoramento");
    expect(await screen.findByText(/^Sentinela sem verificação desde .*Ela verifica as entradas a cada 5 min; confira a tarefa no servidor\.$/)).toBeTruthy();
    expect(screen.getByText("Nenhum alerta de segurança nos últimos 7 dias.")).toBeTruthy();
  });

  it("a rodada em que o custo não foi atualizado diz o motivo", async () => {
    const motivo = "A consulta de custo do RM (DASH25) veio vazia: o custo anterior foi mantido";
    servir({
      "/api/admin/monitoramento": monitoramento({ rm: { nivel: "ok", estado: "ok", selo: "Em dia", tom: "bom", ultima_boa_em: AGORA } }),
      "/api/rm/status": { rodadas: [{ id: 1, disparo: "agendado", estado: "success", iniciado_em: AGORA, terminado_em: AGORA, nfs: 12, baixas: 3,
                                      alocacoes: 1, sugestoes: 0, recebimentos: 0, custo_tarefas: null, estoque_baixas: null, custo_erro: motivo }] },
    });
    abrir("monitoramento");
    fireEvent.click(await screen.findByRole("button", { name: /Ver rodadas/ }));
    const rodadas = await screen.findByRole("dialog", { name: "Rodadas de sincronização com o RM" });
    expect((await within(rodadas).findByText("não atualizados")).closest("td")!.textContent).toBe(`não atualizados${motivo}`);
    // a coluna de números não quebra linha: o motivo quebra (`.ad-quebra`), senão ele empurra a coluna para fora da janela
    expect(within(rodadas).getByText(motivo).classList.contains("ad-quebra")).toBe(true);
  });

  it("Ver rodadas abre as rodadas do RM; Ver todas as fontes abre as fontes do radar", async () => {
    servir({
      "/api/admin/monitoramento": monitoramento({
        rm: { nivel: "ok", estado: "ok", selo: "Em dia", tom: "bom", ultima_boa_em: AGORA },
        radar: { nivel: "falha", estado: "problema", selo: "Com problema", tom: "ruim", ultima_leitura: AGORA,
                 fontes: [{ fonte: "pncp", nome: "PNCP", situacao: "lida", lidos: 40, hora: "06:00", problema: null, aguardando: null },
                          { fonte: "mt", nome: "Portal do Estado", situacao: "problema", lidos: 0, hora: "06:02", problema: "a página não respondeu", aguardando: null }] } }),
      "/api/rm/status": { rodadas: [{ id: 1, disparo: "agendado", estado: "success", iniciado_em: AGORA, terminado_em: AGORA, nfs: 12, baixas: 3,
                                      alocacoes: 2, sugestoes: 1, recebimentos: 0, erro: null }] },
    });
    abrir("monitoramento");
    fireEvent.click(await screen.findByRole("button", { name: /Ver rodadas/ }));
    const rodadas = await screen.findByRole("dialog", { name: "Rodadas de sincronização com o RM" });
    expect(await within(rodadas).findByRole("columnheader", { name: "Notas" })).toBeTruthy();
    expect(within(rodadas).getByText("12")).toBeTruthy();
    fireEvent.click(within(rodadas).getAllByRole("button", { name: "Fechar" }).at(-1)!);
    fireEvent.click(screen.getByRole("button", { name: /Ver todas as fontes \(2\)/ }));
    const fontes = screen.getByRole("dialog", { name: "Fontes do radar" });
    expect(within(fontes).getByText("Portal do Estado")).toBeTruthy();
    expect(within(fontes).getByText("a página não respondeu")).toBeTruthy();
  });

  it("e-mail sem conta conectada: Conectar minha conta só para quem é o remetente", async () => {
    const linha = (uid: number) => ({ chave: "cobranca_certidoes", nome: "Cobrança de certidões", situacao: "nao_conectada", selo: "Não conectada",
                                      tom: "ruim" as const, remetente: { usuario_id: uid, nome: "Engenharia" }, ultimo_envio: null });
    const emails = (uid: number) => ({ nivel: "falha" as const, estado: "falha", selo: "Falha", tom: "ruim" as const, linhas: [linha(uid)],
                                       contas_conectadas: 0, usuarios_ativos: 2, redirecionamento: false });
    servir({ "/api/admin/monitoramento": monitoramento({ emails: emails(2) }) });
    abrir("monitoramento");
    expect((await screen.findByText(/Há e-mail automático sem conta conectada/)).textContent).toBe(
      "Há e-mail automático sem conta conectada: ele não sai até a conta ser conectada em Minha conta.");
    expect(screen.queryByRole("link", { name: "Conectar minha conta" })).toBeNull();
    cleanup();
    servir({ "/api/admin/monitoramento": monitoramento({ emails: emails(1) }) });
    abrir("monitoramento");
    expect(await screen.findByRole("link", { name: "Conectar minha conta" })).toBeTruthy();
  });

  it("conta recusada pela Microsoft e cobrança não enviada: o cartão diz qual e leva a Envios", async () => {
    const linha = (parte: object) => ({ chave: "cobranca_certidoes", nome: "Cobrança de certidões", situacao: "recusada", selo: "Precisa reconectar",
                                        tom: "ruim" as const, remetente: { usuario_id: 1, nome: "Engenharia" }, ultimo_envio: null, nao_enviados: 2, ...parte });
    const emails = (parte: object = {}) => ({ nivel: "falha" as const, estado: "falha", selo: "Falha", tom: "ruim" as const, linhas: [linha(parte)],
                                              contas_conectadas: 0, usuarios_ativos: 2, redirecionamento: false });
    servir({ "/api/admin/monitoramento": monitoramento({ emails: emails() }) });
    abrir("monitoramento");
    expect(await screen.findByText(/A Microsoft não aceita mais a conta que envia/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "2 e-mails não enviados" }).getAttribute("href")).toBe("/admin/envios?tipo=certidao");
    expect(screen.getByRole("link", { name: "Reconectar minha conta" })).toBeTruthy();
    cleanup();
    servir({ "/api/admin/monitoramento": monitoramento({ emails: emails({ situacao: "nao_enviada", selo: "Não enviada", nao_enviados: 1 }) }) });
    abrir("monitoramento");
    expect(await screen.findByText(/A cobrança de certidões não foi enviada/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "1 e-mail não enviado" })).toBeTruthy();
    expect(screen.queryByText(/confira o cadastro geral/)).toBeNull();
  });

  it("alerta de segurança que não sai: o cartão mostra o motivo", async () => {
    const linhas = [{ chave: "alertas_seguranca", nome: "Alertas de segurança", situacao: "conectada", selo: "Conectada", tom: "bom" as const,
                      remetente: { usuario_id: 1, nome: "Administração" }, ultimo_envio: null }];
    servir({ "/api/admin/monitoramento": monitoramento({ emails: { nivel: "atencao", estado: "alertas", selo: "Atenção", tom: "alerta",
      atencao: "problema no envio dos alertas de segurança", linhas, alertas_erro: "o último envio falhou (sem resposta da Microsoft)" } }) });
    abrir("monitoramento");
    expect(await screen.findByText("Alertas de segurança: o último envio falhou (sem resposta da Microsoft).")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("E-mails automáticos (problema no envio dos alertas de segurança)");
  });

  it("a leitura que falhou vira o cartão de erro, sem derrubar a aba", async () => {
    servir({ "/api/admin/monitoramento": monitoramento({ radar: { nivel: "erro", estado: "erro", selo: "Não conferido", tom: "neutro",
                                                                  erro: "tabela ausente" } }) });
    abrir("monitoramento");
    expect(await screen.findByText("Não foi possível conferir:")).toBeTruthy();
    screen.getByRole("heading", { name: "Sincronização com o RM" });
  });
});

describe("Administração > Conferência com o RM", () => {
  it("abre no primeiro grupo com linhas; a coluna conta cada grupo; o grupo vai no endereço", async () => {
    servir({ "/api/admin/conferencia": conferencia({ notas_sem_medicao: [nota(1)] }) });
    abrir("conferencia");
    const grupos = await screen.findByRole("complementary", { name: "Grupos" });
    const notas = within(grupos).getByRole("button", { name: /Notas sem medição/ });
    expect(notas.getAttribute("aria-current")).toBe("true");
    expect(notas.textContent).toContain("1");
    // a nota, com a obra e o valor
    const tabela = screen.getByRole("table");
    expect(within(tabela).getByText("Nota 501")).toBeTruthy();
    expect(within(tabela).getByRole("link", { name: /082\/2025/ })).toBeTruthy();
    fireEvent.click(within(grupos).getByRole("button", { name: /Vínculos desfeitos/ }));
    expect(new URLSearchParams(window.location.search).get("grupo")).toBe("vinculos");
  });

  it("tudo zerado: a frase de que não há diferença, com a última sincronização", async () => {
    servir({ "/api/admin/conferencia": conferencia({ rm: servico("rm", { ultima_boa_em: AGORA }) }) });
    abrir("conferencia");
    expect(await screen.findByText("Nenhuma diferença com o RM.")).toBeTruthy();
    expect(screen.getByText("Todos os grupos estão zerados.")).toBeTruthy();
    expect(screen.getAllByText(/Última sincronização:/)).toHaveLength(1);
  });

  it("com o RM não configurado, a Conferência diz isso uma vez", async () => {
    servir({ "/api/admin/conferencia": conferencia({ rm: servico("rm", { nivel: "neutro", estado: "nao", selo: "Não configurado", tom: "neutro" }) }) });
    abrir("conferencia");
    expect(await screen.findByText("Nada a conferir.")).toBeTruthy();
    expect(screen.getAllByText(/O RM não está configurado neste servidor/)).toHaveLength(1);
    expect(screen.queryByText(/Nenhuma sincronização/)).toBeNull();
  });

  it("sem nenhuma sincronização, não afirma que não há diferença", async () => {
    servir();
    abrir("conferencia");
    expect(await screen.findByText("Nada a conferir ainda.")).toBeTruthy();
    expect(screen.queryByText("Nenhuma diferença com o RM.")).toBeNull();
    expect(screen.getAllByText(/Nenhuma sincronização com o RM ainda/)).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/sincronização: —/);
  });

  it("Arquivar a fila antiga pede confirmação e só então arquiva", async () => {
    const detectadas = Array.from({ length: 3 }, (_, i) => ({ ...OBRA, id: i + 1, numero: i + 1, tipo: "execucao", competencia: "2024-05",
                                                              valor_centavos: 1000, detectada_em: "2026-01-10 10:00:00" }));
    servir({ "/api/admin/conferencia": conferencia({ fila_antiga: { arquivada: null, detectadas, notas: 2 } }),
             "/api/admin/fila-antiga/arquivar": { ok: true } });
    abrir("conferencia", { grupo: "detectadas" });
    fireEvent.click(await screen.findByRole("button", { name: "Arquivar a fila antiga" }));
    const janela = screen.getByRole("dialog", { name: "Arquivar a fila antiga?" });
    expect(janela.textContent).toContain("As 3 medições detectadas e as 2 notas sugeridas pela fila antiga vão para o arquivo.");
    expect(chamadas("/api/admin/fila-antiga/arquivar")).toEqual([]);
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Arquivar a fila" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/fila-antiga/arquivar", expect.objectContaining({ method: "POST" }));
    expect(await screen.findByText("Fila antiga arquivada.")).toBeTruthy();
  });

  it("Arquivar que falha: a janela continua aberta, com o motivo dentro dela", async () => {
    const detectadas = [{ ...OBRA, id: 1, numero: 1, tipo: "execucao", competencia: "2024-05", valor_centavos: 1000, detectada_em: "2026-01-10 10:00:00" }];
    servir({ "/api/admin/conferencia": conferencia({ fila_antiga: { arquivada: null, detectadas, notas: 0 } }),
             "/api/admin/fila-antiga/arquivar": () => { throw new ApiErro(0, "Sem conexão com o servidor."); } });
    abrir("conferencia", { grupo: "detectadas" });
    fireEvent.click(await screen.findByRole("button", { name: "Arquivar a fila antiga" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Arquivar a fila" })); });
    expect(within(screen.getByRole("dialog", { name: "Arquivar a fila antiga?" })).getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
  });

  it("Carregar mais que falha: o motivo fica no rodapé, embaixo do botão, que gira enquanto carrega", async () => {
    const vinc = { ...OBRA, id: 9, medicao_id: 70, desfeita_em: "2026-12-01 10:00:00", motivo_desfazer: "x", numero: "77",
                   serie: null, titulo: "Medição 3", estado: "recebida", vinculada_agora: true };
    let falhar: (e: Error) => void = () => {};
    servir({
      "/api/admin/conferencia": conferencia({ alocacoes_desfeitas: [vinc], totais: { alocacoes_desfeitas: 2 }, ha_mais: { alocacoes_desfeitas: true } }),
      "/api/rm/reconciliacao": () => new Promise((_, nao) => { falhar = nao; }),
    });
    abrir("conferencia", { grupo: "vinculos" });
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    const pe = screen.getByRole("button", { name: "Carregando…" }).closest<HTMLElement>(".k-cartao__pe")!;
    await act(async () => { falhar(new ApiErro(0, "Sem conexão com o servidor.")); });
    expect(within(pe).getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
    expect(within(pe).getByRole("button", { name: "Carregar mais" })).toBeTruthy();
  });

  it("Gerar a cópia de segurança que falha: o motivo fica no cartão da cópia", async () => {
    servir({ "/api/admin/copia-dono": () => { throw new ApiErro(0, "Sem conexão com o servidor."); } });
    abrir("monitoramento");
    const botao = await screen.findByRole("button", { name: /Gerar cópia de segurança por e-mail agora/ });
    await act(async () => { fireEvent.click(botao); });
    expect(within(botao.closest<HTMLElement>("article")!).getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
    expect(screen.getAllByText("Sem conexão com o servidor.")).toHaveLength(1);
  });

  it("os vínculos mais antigos chegam pelo Carregar mais, sem dizer se a medição tem nota hoje", async () => {
    const vinc = { ...OBRA, id: 9, medicao_id: 70, desfeita_em: "2026-12-01 10:00:00", motivo_desfazer: "nota substituída", numero: "77",
                   serie: null, titulo: "Medição 3", estado: "recebida", vinculada_agora: true };
    servir({
      "/api/admin/conferencia": conferencia({ alocacoes_desfeitas: [vinc], totais: { alocacoes_desfeitas: 2 }, ha_mais: { alocacoes_desfeitas: true } }),
      "/api/rm/reconciliacao": { alocacoes_desfeitas: [{ id: 5, medicao_id: 50, desfeita_em: "2026-11-10 10:00:00", motivo_desfazer: "x", numero: "40",
                                                         serie: null, numero_medicao: 2, tipo_medicao: "execucao", estado: "recebida", contrato_id: 7 }],
                                 ha_mais: { alocacoes_desfeitas: false } },
    });
    abrir("conferencia", { grupo: "vinculos" });
    expect(await screen.findByText("Vinculada de novo")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Carregar mais" })); });
    expect(api).toHaveBeenCalledWith("/api/rm/reconciliacao?desfeitas_apos=9&desfeitas_desde=2026-11-04");
    await screen.findByText("Nota 40");
    expect(screen.getAllByText(/Vinculada de novo|Sem nota vinculada/)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
  });
});

describe("Administração > Usuários", () => {
  const USUARIOS = [
    { id: 1, nome: "Administração", email: "a@exemplo.com.br", perfil: "admin", ativo: 1,
      ultimo_acesso: { data: AGORA, origem: "10.0.0.5" } },
    { id: 2, nome: "Engenharia", email: "e@exemplo.com.br", perfil: "engenharia", ativo: 1, ultimo_acesso: null },
  ];

  it("a conta conectada diz o endereço que envia e, se é o login de outra pessoa, de quem é", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [
      { usuario_id: 1, conectada: true, token_em: AGORA, recusada_em: null, conta: "a@exemplo.com.br", conta_de: null },
      { usuario_id: 2, conectada: true, token_em: AGORA, recusada_em: null, conta: "a@exemplo.com.br", conta_de: "Administração" }] });
    abrir("usuarios");
    const linha = await screen.findByRole("row", { name: /Engenharia/ });
    expect(await within(linha).findByText("Conta de outra pessoa")).toBeTruthy();
    const endereco = within(linha).getByText("a@exemplo.com.br · Administração");
    // o endereco nao tem espaco: sem a quebra, no celular ele passa por cima da coluna ao lado
    expect(endereco.closest("td")!.className).toContain("ad-quebra");
    // a conta da propria pessoa ja' esta' escrita embaixo do nome dela
    const propria = screen.getByRole("row", { name: /^Administração/ });
    expect(within(propria).getAllByText("a@exemplo.com.br")).toHaveLength(1);
    expect(within(propria).queryByText("Conta de outra pessoa")).toBeNull();
  });

  it("a conta que a Microsoft recusou não aparece como conectada", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [
      { usuario_id: 1, conectada: true, token_em: AGORA, recusada_em: null },
      { usuario_id: 2, conectada: true, token_em: AGORA, recusada_em: "2026-11-28T06:00:00-04:00" }] });
    abrir("usuarios");
    const linha = await screen.findByRole("row", { name: /Engenharia/ });
    expect(await within(linha).findByText("Precisa reconectar")).toBeTruthy();
    expect(within(linha).queryByText("Conectada")).toBeNull();
    expect(screen.getByText("1 de 2")).toBeTruthy();
  });

  it("a coluna Último acesso; na própria linha só os acessos; desativar outro pede confirmação na janela", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [], "/api/admin/usuarios/2": { ok: true },
      "/api/admin/usuarios/2/respostas-esperadas": { medicoes: 0 } });
    abrir("usuarios");
    await screen.findByRole("columnheader", { name: "Último acesso" });
    const linhaEu = screen.getByRole("row", { name: /Administração/ });
    expect(within(linhaEu).getByRole("button", { name: /hoje às/ })).toBeTruthy();
    fireEvent.click(within(linhaEu).getByRole("button", { name: "Ações de Administração" }));
    expect(screen.getAllByRole("menuitem").map(i => i.textContent)).toEqual(["Últimos acessos"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    const linha = screen.getByRole("row", { name: /Engenharia/ });
    fireEvent.click(within(linha).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desativar" }));
    const janela = screen.getByRole("dialog", { name: "Desativar Engenharia?" });
    expect(api).not.toHaveBeenCalledWith("/api/admin/usuarios/2", expect.anything());
    expect(within(janela).queryByText(/resposta a e-mail/)).toBeNull();
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Desativar" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/usuarios/2", expect.objectContaining({ method: "PUT", body: JSON.stringify({ ativo: false }) }));
  });

  it("desativar quem tem medições esperando resposta diz quantas, antes de confirmar", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [], "/api/admin/usuarios/2/respostas-esperadas": { medicoes: 4 } });
    abrir("usuarios");
    const linha = await screen.findByRole("row", { name: /Engenharia/ });
    fireEvent.click(within(linha).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desativar" }));
    const janela = screen.getByRole("dialog", { name: "Desativar Engenharia?" });
    expect(await within(janela).findByText(/4 medições abertas esperam resposta a e-mail enviado por Engenharia/)).toBeTruthy();
    expect(within(janela).getByRole("button", { name: "Desativar" })).toBeTruthy();
  });

  it("desativar quem envia e-mail automático diz quais param", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [],
      "/api/admin/usuarios/2/respostas-esperadas": { medicoes: 0, emails: ["Cobrança de certidões", "Alertas de segurança"] } });
    abrir("usuarios");
    fireEvent.click(within(await screen.findByRole("row", { name: /Engenharia/ })).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desativar" }));
    const janela = screen.getByRole("dialog", { name: "Desativar Engenharia?" });
    expect((await within(janela).findByText(/deixam de sair/)).textContent).toBe(
      "Estes e-mails automáticos saem da conta de Engenharia e deixam de sair: Cobrança de certidões, Alertas de segurança. Para continuarem, troque antes quem envia no cadastro.");
  });

  it("Novo usuário cria a conta com o perfil escolhido", async () => {
    servir({ "/api/admin/usuarios": (_u: string, init?: RequestInit) => (init?.method === "POST" ? { id: 3 } : USUARIOS),
             "/api/admin/contas-microsoft": [] });
    abrir("usuarios");
    fireEvent.click(await screen.findByRole("button", { name: "Novo usuário" }));
    const janela = screen.getByRole("dialog", { name: "Novo usuário" });
    fireEvent.change(within(janela).getByLabelText("Nome"), { target: { value: "Diretoria" } });
    fireEvent.change(within(janela).getByLabelText("E-mail"), { target: { value: "diretoria@exemplo.com.br" } });
    fireEvent.click(within(janela).getByRole("radio", { name: /Diretoria/ }));
    fireEvent.change(within(janela).getByLabelText("Senha inicial"), { target: { value: "senha-forte-123" } });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Criar usuário" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/usuarios", expect.objectContaining({ method: "POST", body: JSON.stringify({
      nome: "Diretoria", email: "diretoria@exemplo.com.br", perfil: "diretoria", senha: "senha-forte-123" }) }));
  });

  it("Alterar perfil com a resposta perdida: o servidor diz que gravou, e a tela não diz que ele recusou", async () => {
    servir({ "/api/admin/usuarios": USUARIOS, "/api/admin/contas-microsoft": [] });
    abrir("usuarios");
    const mudar = async () => {
      fireEvent.click(within(await screen.findByRole("row", { name: /Engenharia/ })).getByRole("button", { name: "Ações de Engenharia" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Alterar perfil" }));
      const janela = screen.getByRole("dialog", { name: "Alterar perfil de Engenharia" });
      fireEvent.click(within(janela).getByRole("radio", { name: /Diretoria/ }));
      await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Salvar" })); });
      return janela;
    };
    const base = api.getMockImplementation()!;
    let gravou = true;
    api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") throw new ApiErro(0, "Sem conexão com o servidor.");
      if (url !== "/api/admin/usuarios") return base(url, init);
      if (!gravou) throw new ApiErro(0, "Sem conexão com o servidor.");
      return USUARIOS.map(u => (u.id === 2 ? { ...u, perfil: "diretoria" } : u));
    });
    await mudar();
    expect(await screen.findByText("Perfil de Engenharia alterado.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    gravou = false;
    fireEvent.click(within(await screen.findByRole("row", { name: /engenharia|Engenharia/ })).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Desativar" }));
    const janela = screen.getByRole("dialog", { name: "Desativar Engenharia?" });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Desativar" })); });
    expect(within(janela).getByRole("alert").textContent).toBe("Não foi possível confirmar se a conta de Engenharia foi alterada. Sem conexão com o servidor.");
  });

  it("Alterar perfil grava o perfil novo; Reativar volta a pessoa inativa", async () => {
    const lista = [...USUARIOS, { id: 3, nome: "Diretoria", email: "d@exemplo.com.br", perfil: "diretoria", ativo: 0, ultimo_acesso: null }];
    servir({ "/api/admin/usuarios": lista, "/api/admin/contas-microsoft": [], "/api/admin/usuarios/2": { ok: true }, "/api/admin/usuarios/3": { ok: true } });
    abrir("usuarios");
    fireEvent.click(within(await screen.findByRole("row", { name: /Engenharia/ })).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Alterar perfil" }));
    const perfil = screen.getByRole("dialog", { name: "Alterar perfil de Engenharia" });
    fireEvent.click(within(perfil).getByRole("radio", { name: /Diretoria/ }));
    await act(async () => { fireEvent.click(within(perfil).getByRole("button", { name: "Salvar" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/usuarios/2", expect.objectContaining({ method: "PUT", body: JSON.stringify({ perfil: "diretoria" }) }));

    fireEvent.click(within(await screen.findByRole("row", { name: /d@exemplo/ })).getByRole("button", { name: "Ações de Diretoria" }));
    expect(screen.getAllByRole("menuitem").map(i => i.textContent)).toEqual(["Últimos acessos", "Reativar"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Reativar" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog", { name: "Reativar Diretoria?" })).getByRole("button", { name: "Reativar" })); });
    expect(api).toHaveBeenCalledWith("/api/admin/usuarios/3", expect.objectContaining({ method: "PUT", body: JSON.stringify({ ativo: true }) }));
  });

  it("Redefinir senha com Desbloquear também: duas chamadas; se o desbloqueio falha, diz que a senha já foi e só tenta o desbloqueio", async () => {
    const bloqueado = [USUARIOS[0], { ...USUARIOS[1], bloqueado_ate: new Date(Date.now() + 30 * 60_000).toISOString() }];
    let falhar = true;
    servir({ "/api/admin/usuarios": bloqueado, "/api/admin/contas-microsoft": [], "/api/admin/usuarios/2/senha": { ok: true },
             "/api/admin/usuarios/2/desbloquear": () => { if (falhar) { falhar = false; throw new ApiErro(500, "banco ocupado"); } return { ok: true }; } });
    abrir("usuarios");
    fireEvent.click(within(await screen.findByRole("row", { name: /Engenharia/ })).getByRole("button", { name: "Ações de Engenharia" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Redefinir senha" }));
    const janela = screen.getByRole("dialog", { name: "Redefinir senha de Engenharia" });
    expect((within(janela).getByRole("checkbox", { name: /Desbloquear também/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(within(janela).getByLabelText("Senha nova"), { target: { value: "senha-nova-123" } });
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Redefinir senha" })); });
    expect(chamadas("/api/admin/usuarios/2/senha")).toHaveLength(1);
    expect(chamadas("/api/admin/usuarios/2/desbloquear")).toHaveLength(1);
    expect((await within(janela).findByRole("alert")).textContent).toBe(
      "A senha foi redefinida, mas o desbloqueio falhou: banco ocupado. Tente desbloquear de novo.");
    expect(within(janela).queryByLabelText("Senha nova")).toBeNull();
    expect(within(janela).queryByRole("button", { name: "Redefinir senha" })).toBeNull();
    await act(async () => { fireEvent.click(within(janela).getByRole("button", { name: "Desbloquear" })); });
    expect(chamadas("/api/admin/usuarios/2/senha")).toHaveLength(1);
    expect(chamadas("/api/admin/usuarios/2/desbloquear")).toHaveLength(2);
    expect(await screen.findByText("Senha de Engenharia redefinida e conta desbloqueada.")).toBeTruthy();
  });
});

describe("Administração > Auditoria", () => {
  it("a entrada mostra a origem no Objeto; o filtro novo não mostra a lista velha e a falha dele fica sob os filtros", async () => {
    const pagina = { cadeia_integra: true, ha_mais: false, total: 1, acoes: ["auth.login"], pessoas: [], tem_sistema: false,
      eventos: [{ id: 9, usuario_id: 1, usuario_nome: "Administração", acao: "auth.login", entidade: null, entidade_id: null,
                  depois: JSON.stringify({ origem: "10.0.0.5", navegador: "Edge 131", perfil: "admin" }), criado_em: AGORA }] };
    servir({ "/api/admin/auditoria": (url: string) => {
      if (url.includes("acao=")) throw new ApiErro(500, "banco ocupado");
      return pagina;
    } });
    const { rerender } = abrir("auditoria");
    const linha = (await screen.findByText("Origem 10.0.0.5 · Edge 131")).closest("tr")!;
    expect(within(linha).getByText("Entrada")).toBeTruthy();
    rerender(<ProvedorMensagens><Admin aba="auditoria" busca={{ acao: "auth.login" }} ir={ir} eu={1} /></ProvedorMensagens>);
    expect(screen.queryByText("Origem 10.0.0.5 · Edge 131")).toBeNull();
    expect(await screen.findByText("Não foi possível ler a auditoria com esses filtros.")).toBeTruthy();
    expect(screen.getByLabelText("Ação")).toBeTruthy();
  });

  const evento = (id: number, acao: string, criado_em: string, usuario_id: number | null = 1) =>
    ({ id, acao, entidade: null, criado_em, usuario_id, usuario_nome: usuario_id ? "Administração" : null });
  const pagina = (parte: object = {}) => ({ cadeia_integra: true, ha_mais: false, total: 5, acoes: ["auth.login", "cadastro.aplicar"],
                                            pessoas: [{ id: 1, nome: "Administração" }], tem_sistema: true, eventos: [], ...parte });

  it("os filtros vão ao servidor pelo endereço; a carga de cadastro no mesmo minuto vira uma linha que abre", async () => {
    servir({ "/api/admin/auditoria": pagina({ eventos: [
      evento(5, "auth.login", "2026-12-02 14:07:00"),
      evento(4, "cadastro.contrato", "2026-12-02 14:06:10"), evento(3, "cadastro.orgao", "2026-12-02 14:06:09"),
      evento(2, "cadastro.fiscal", "2026-12-02 14:06:01"), evento(1, "rm.sincronizacao", "2026-12-02 14:00:00", null)] }) });
    abrir("auditoria", { acao: "cadastro.aplicar", de: "2026-12-01", pessoa: "lixo" });
    await screen.findByText("Cadeia íntegra");
    const url = String(chamadas("/api/admin/auditoria")[0][0]);
    expect(url).toContain("acao=cadastro.aplicar");
    expect(url).toContain("de=2026-12-01");
    expect(url).not.toContain("pessoa=");
    expect(within(screen.getByRole("table")).getByText("Sistema")).toBeTruthy();
    const seq = screen.getByText("Carga de cadastro").closest("tr")!;
    expect(seq.textContent).toContain("3 eventos");
    expect(screen.getAllByRole("row")).toHaveLength(1 + 3);
    fireEvent.click(within(seq).getByRole("button", { name: "Abrir" }));
    expect(screen.getAllByRole("row")).toHaveLength(1 + 3 + 3);
    // a acao agrupada por area no filtro
    const acao = screen.getByLabelText("Ação");
    expect([...acao.querySelectorAll("optgroup")].map(o => o.label)).toEqual(["Entrada e usuários", "Cadastro"]);
    fireEvent.change(screen.getByLabelText("Pessoa"), { target: { value: "sistema" } });
    expect(new URLSearchParams(window.location.search).get("pessoa")).toBe("sistema");
  });

  it("a falha do Carregar mais é do filtro em que aconteceu: trocar o filtro a tira da tela", async () => {
    servir({ "/api/admin/auditoria": (url: string) => {
      if (url.includes("antes_de=")) throw new ApiErro(500, "banco ocupado");
      return pagina({ ha_mais: true, eventos: [evento(5, "auth.login", "2026-12-02 14:07:00")] });
    } });
    const { rerender } = abrir("auditoria");
    const mais = await screen.findByRole("button", { name: "Carregar mais" });
    await act(async () => { fireEvent.click(mais); });
    expect(await screen.findByText(/banco ocupado/)).toBeTruthy();
    rerender(<ProvedorMensagens><Admin aba="auditoria" busca={{ acao: "auth.login" }} ir={ir} eu={1} /></ProvedorMensagens>);
    await screen.findByText("Entrada", { selector: "td" });
    expect(screen.queryByText(/banco ocupado/)).toBeNull();
    // e de volta ao filtro de origem: a lista e' lida de novo, e a falha antiga nao volta com ela
    rerender(<ProvedorMensagens><Admin aba="auditoria" busca={{}} ir={ir} eu={1} /></ProvedorMensagens>);
    await screen.findByText("Entrada", { selector: "td" });
    expect(screen.queryByText(/banco ocupado/)).toBeNull();
  });

  it("voltar ao filtro de antes começa da primeira página: a página a mais de então pularia os eventos novos do meio", async () => {
    let ids = [9, 8];
    let responder: (r: unknown) => void = () => {};
    servir({ "/api/admin/auditoria": (url: string) => url.includes("antes_de=")
      ? new Promise(ok => { responder = ok; })
      : pagina({ ha_mais: true, eventos: ids.map(i => evento(i, "auth.login", `2026-12-02 14:0${i % 10}:00`)) }) });
    const tela = (acao?: string) => <ProvedorMensagens><Admin aba="auditoria" busca={acao ? { acao } : {}} ir={ir} eu={1} /></ProvedorMensagens>;
    const { rerender } = abrir("auditoria");
    const linhas = () => screen.getAllByRole("row").length - 1;
    const velha = pagina({ ha_mais: false, eventos: [evento(7, "auth.login", "2026-12-01 14:07:00")] });
    const pedirMais = async () => {
      const botao = await screen.findByRole("button", { name: "Carregar mais" });
      await act(async () => { fireEvent.click(botao); });
    };
    await pedirMais();
    await act(async () => { responder(velha); });
    expect(linhas()).toBe(3);
    rerender(tela("auth.login"));
    await screen.findAllByText("Entrada", { selector: "td" });
    ids = [12, 11];
    rerender(tela());
    await screen.findAllByText("Entrada", { selector: "td" });
    expect(linhas()).toBe(2);
    // e a pagina pedida antes da troca, que chega depois dela, nao entra na lista nova nem segura o botao
    await pedirMais();
    rerender(tela("auth.login"));
    rerender(tela());
    await screen.findAllByText("Entrada", { selector: "td" });
    expect(await screen.findByRole("button", { name: "Carregar mais" })).toBeTruthy();
    await act(async () => { responder(velha); });
    expect(linhas()).toBe(2);
  });

  it("dar acesso total e desativar dizem de quem e o que mudou; a nota sai pelo número dela", async () => {
    const conta = (id: number, antes: object, depois: object) => ({ ...evento(id, "usuario.atualizar", `2026-12-02 14:0${id}:00`),
      entidade: "usuario", entidade_id: "4", objeto: "Maria Exemplo", antes: JSON.stringify(antes), depois: JSON.stringify(depois) });
    servir({ "/api/admin/auditoria": pagina({ eventos: [
      conta(3, { perfil: "admin", ativo: 1 }, { ativo: false }), conta(2, { perfil: "diretoria", ativo: 1 }, { perfil: "admin" }),
      { ...evento(1, "nota.confirmacao", "2026-12-02 14:01:00", null), entidade: "nota_fiscal", entidade_id: "41", objeto: "Nota 153 · Rodovia Exemplo" }] }) });
    abrir("auditoria");
    await screen.findByText("Cadeia íntegra");
    const [, desativou, deu, nota] = screen.getAllByRole("row").map(r => r.textContent);
    expect(desativou).toMatch(/Usuário desativadoMaria Exemplo$/);
    expect(deu).toMatch(/Perfil alteradoMaria Exemplo de Diretoria para Administrador$/);
    expect(nota).toMatch(/Nota confirmada pelo RMNota 153 · Rodovia Exemplo$/);
  });

  it("a cadeia quebrada avisa no alto, com o responsável técnico", async () => {
    servir({ "/api/admin/auditoria": pagina({ cadeia_integra: false, eventos: [evento(1, "auth.login", "2026-12-02 14:07:00")] }) });
    abrir("auditoria");
    expect(await screen.findByText("Cadeia violada")).toBeTruthy();
    await waitFor(() => expect(document.body.textContent).toContain("Avise o responsável técnico, Responsável Técnico (responsavel@exemplo.com.br)."));
  });
});

describe("Administração > Cadastro", () => {
  it("a última aplicação com o link para a auditoria; os documentos por obra; a capa diferente do cadastro", async () => {
    servir({ "/api/admin/pendencias-cadastro": {
      ultima_aplicacao: { aplicado_em: AGORA, usuario: "Administração" },
      documentos: [{ ...OBRA, falta: "Último registro da garantia venceu em 14/10/2026", desde: "2026-10-14", aba: "prazos" }],
      sem_data: [],
      capa: [{ ...OBRA, medicao_id: 70, titulo: "Medição 3", campo: "Valor do contrato", formato: "dinheiro", na_capa: 100_000,
               no_cadastro: 90_000, diferenca_centavos: 10_000 }],
    } });
    abrir("cadastro");
    const info = await screen.findByText(/Cadastro aplicado pela última vez em/);
    expect(info.textContent).toContain("por Administração");
    expect(within(info.closest(".k-aviso")! as HTMLElement).getByRole("link", { name: "Ver na auditoria" }).getAttribute("href"))
      .toBe("/admin/auditoria?acao=cadastro.aplicar");
    expect(screen.getByRole("link", { name: /Conferir em Prazos/ }).getAttribute("href")).toBe("/obras/7/prazos");
    const capa = screen.getByRole("region", { name: "Capa do boletim diferente do cadastro" });
    expect(within(capa).getByRole("link", { name: "Medição 3" })).toBeTruthy();
    expect(capa.textContent).toContain("Valor do contrato");
    expect(screen.getByRole("region", { name: "Avisos sem data" }).textContent).toContain("Nenhum aviso sem data.");
    // a aba conta as duas pendencias
    expect(screen.getByRole("link", { name: /^Cadastro2/ })).toBeTruthy();
  });
});

describe("Administração > Envios", () => {
  const envio = (id: string, parte: Partial<Envio>): Envio => ({
    id, envio_id: 1, tipo: "nota", codigo: "nota", meio: "sistema", quando: AGORA, so_dia: false, conta: "Administração",
    para: ["protocolo@exemplo.com.br", "fiscal@exemplo.com.br"], copia: [], cco: [], assunto: "Envio da nota",
    lista_anexos: [{ nome: "nota.pdf", tamanho: 2048 }], anexos: 1, ...OBRA,
    medicoes: [{ medicao_id: 70, contrato_id: 7, titulo: "Medição 3", competencia: "2026-10", obra: OBRA.obra, obra_numero: OBRA.obra_numero }],
    ...parte,
  });
  const resposta = {
    periodo: "30", desde: "2026-11-04", ate: "2026-12-04",
    tipos: [{ id: "nota", nome: "Envio da nota" }, { id: "espelho", nome: "Espelho" }, { id: "certidao", nome: "Cobrança de certidões" }],
    envios: [
      envio("e1", {}),
      envio("x1", { tipo: "espelho", meio: "externo", meio_externo: "Protocolo presencial", numero_protocolo: "123/2026", conta: "Engenharia",
                    para: [], lista_anexos: [], anexos: 0, observacao: "entregue no balcão", arquivo: false }),
      envio("r1", { tipo: "certidao", rodada: true, certidoes: 3, contrato_id: null, obra: null, obra_numero: null, medicoes: [],
                    empresas: [{ empresa: "Empresa A", certidoes: ["CND federal", "FGTS"] }, { empresa: "Empresa B", certidoes: ["CNDT"] }] }),
    ],
  };

  it("lê os últimos 30 dias; Tipo e Meio contam; o resumo separa o sistema dos externos", async () => {
    servir({ "/api/admin/envios": resposta });
    abrir("envios");
    await screen.findByRole("heading", { name: "Envios" });
    expect(String(chamadas("/api/admin/envios")[0][0])).toBe("/api/admin/envios?periodo=30");
    const coluna = screen.getByRole("complementary", { name: "Tipo e meio" });
    expect(within(coluna).getByRole("button", { name: /Pelo sistema/ }).textContent).toContain("2");
    expect(within(coluna).getByRole("button", { name: /Externo/ }).textContent).toContain("1");
    expect(document.querySelector(".ad-resumo")!.textContent).toContain("2 pelo sistema (1 e-mail e 1 rodada de cobrança, com 3 cobranças) · 1 envio externo registrado");
    // o externo leva o selo e "registrado por"
    const externo = screen.getByText("123/2026", { exact: false }).closest("tr")!;
    expect(within(externo).getByText("Externo")).toBeTruthy();
    expect(externo.textContent).toContain("registrado por Engenharia");
    fireEvent.click(within(coluna).getByRole("button", { name: /Externo/ }));
    expect(new URLSearchParams(window.location.search).get("meio")).toBe("externo");
  });

  it("Limpar filtros pelo teclado: o botão sai e o foco fica no cartão dos envios", async () => {
    servir({ "/api/admin/envios": resposta });
    const { rerender } = abrir("envios", { tipo: "nota" });
    const botao = await screen.findByRole("button", { name: "Limpar filtros" });
    botao.focus();
    fireEvent.click(botao);
    rerender(<ProvedorMensagens><Admin aba="envios" busca={{}} ir={ir} eu={1} /></ProvedorMensagens>);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Envios" })));
  });

  it("o painel do Filtrar que passaria da beira direita abre dentro da tela", async () => {
    servir({ "/api/admin/envios": resposta });
    abrir("envios");
    const gatilho = await screen.findByRole("button", { name: /Filtrar/ });
    const vw = document.documentElement.clientWidth || window.innerWidth;
    vi.spyOn(gatilho.closest(".k-filtros")!, "getBoundingClientRect").mockReturnValue({ left: vw - 130, right: vw - 30, width: 100 } as DOMRect);
    const painel = document.getElementById(gatilho.getAttribute("aria-controls")!)!;
    vi.spyOn(painel, "offsetWidth", "get").mockReturnValue(288);
    fireEvent.click(gatilho);
    expect(painel.style.left).toBe(`${-16 - 288 + 130}px`);
  });

  it("a falha logo depois de trocar o período fica sob os filtros; sem filtro, toma a aba", async () => {
    servir({ "/api/admin/envios": (url: string) => {
      if (url.includes("periodo=7")) throw new ApiErro(500, "banco ocupado");
      return resposta;
    } });
    const { rerender } = abrir("envios");
    await screen.findByText("123/2026", { exact: false });
    rerender(<ProvedorMensagens><Admin aba="envios" busca={{ periodo: "7" }} ir={ir} eu={1} /></ProvedorMensagens>);
    expect(await screen.findByText("Não foi possível ler os envios desse período.")).toBeTruthy();
    expect(screen.queryByText("123/2026", { exact: false })).toBeNull();
    expect((screen.getAllByLabelText("Período")[0] as HTMLSelectElement).value).toBe("7");
    expect(screen.getAllByRole("button", { name: "Limpar filtros" }).length).toBeGreaterThan(0);
    cleanup();
    servir({ "/api/admin/envios": () => { throw new ApiErro(500, "banco ocupado"); } });
    abrir("envios");
    await screen.findByRole("alert");
    expect(screen.queryByText("Não foi possível ler os envios desse período.")).toBeNull();
    expect(screen.queryByLabelText("Período")).toBeNull();
  });

  it("o filtro do endereço vale; a linha abre os detalhes; a rodada de certidões abre as empresas", async () => {
    servir({ "/api/admin/envios": resposta });
    abrir("envios", { tipo: "certidao" });
    const rodada = (await screen.findByText(/^Cobrança de certidões: 3 certidões de 2 empresas/)).closest("tr")!;
    expect(screen.queryByText("123/2026", { exact: false })).toBeNull();
    fireEvent.click(within(rodada).getByRole("button", { name: "Abrir a rodada" }));
    expect(screen.getByText("Empresa B")).toBeTruthy();
    cleanup();
    servir({ "/api/admin/envios": resposta });
    abrir("envios", { tipo: "nota" });
    fireEvent.click(await screen.findByRole("row", { name: /Envio da nota, .*: ver os detalhes/ }));
    const janela = screen.getByRole("dialog", { name: "Detalhes do envio" });
    expect(janela.textContent).toContain("Pelo sistema");
    expect(janela.textContent).toContain("protocolo@exemplo.com.br, fiscal@exemplo.com.br");
    expect(janela.textContent).toMatch(/nota\.pdf · 2\sKB/);
    expect(within(janela).getByRole("link", { name: "Medição 3" }).getAttribute("href")).toBe("/obras/7/medicoes/70#passo-5");
  });

  it("pelo teclado, o Enter no link de dentro fica com o link; na linha, abre os detalhes", async () => {
    servir({ "/api/admin/envios": resposta });
    abrir("envios", { tipo: "nota" });
    const linha = await screen.findByRole("row", { name: /Envio da nota, .*: ver os detalhes/ });
    for (const nome of [OBRA.obra_numero, "Medição 3"]) {
      // falso quer dizer que alguem cancelou o Enter, e o navegador nao seguiria o link
      expect(fireEvent.keyDown(within(linha).getByRole("link", { name: nome }), { key: "Enter" })).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    fireEvent.keyDown(linha, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Detalhes do envio" })).toBeTruthy();
  });

  it("o e-mail que não saiu leva o selo e, nos detalhes, o motivo; não conta como enviado", async () => {
    const falha = envio("f1", { tipo: "certidao", assunto: "Certidões a renovar", conta: "Engenharia", para: [], lista_anexos: [], anexos: 0,
                                contrato_id: null, obra: null, obra_numero: null, medicoes: [],
                                falha: { motivo: "reconectar", texto: "A Microsoft recusou a conta de quem envia.", tentativas: 12, primeira_em: AGORA } });
    servir({ "/api/admin/envios": { ...resposta, envios: [falha, ...resposta.envios] } });
    abrir("envios");
    const linha = (await screen.findByText("Certidões a renovar")).closest("tr")!;
    expect(within(linha).getByText("Não enviado")).toBeTruthy();
    expect(document.querySelector(".ad-resumo")!.textContent).toContain("2 pelo sistema (1 e-mail e 1 rodada de cobrança, com 3 cobranças) · 1 envio externo registrado · 1 não enviado");
    fireEvent.click(linha);
    const janela = screen.getByRole("dialog", { name: "Detalhes do envio" });
    expect(janela.textContent).toContain("MotivoA Microsoft recusou a conta de quem envia.Última tentativa");
    expect(janela.textContent).not.toContain("reconectar");
    expect(janela.textContent).toContain("Tentativas12");
  });

  it("a cobrança que pode não ter saído não conta como enviada nem como não enviada", async () => {
    const incerta = envio("c1", { tipo: "certidao", assunto: "Certidões a renovar", para: [], lista_anexos: [], anexos: 0, contrato_id: null, obra: null,
      obra_numero: null, medicoes: [], falha: { motivo: "erro", incerta: true, texto: "O serviço de e-mail não confirmou o envio.", tentativas: 1, primeira_em: AGORA } });
    servir({ "/api/admin/envios": { ...resposta, envios: [incerta, ...resposta.envios] } });
    abrir("envios");
    const linha = (await screen.findByText("Certidões a renovar")).closest("tr")!;
    expect(within(linha).getByText("Não confirmado")).toBeTruthy();
    expect(document.querySelector(".ad-resumo")!.textContent).toContain("1 envio externo registrado · 1 não confirmado");
    fireEvent.click(linha);
    expect(screen.getByRole("dialog", { name: "Detalhes do envio" }).textContent).toContain("Não confirmadoMotivoO serviço de e-mail não confirmou o envio.");
  });

  it("o e-mail de teste redirecionado diz para onde foi, na linha e nos detalhes", async () => {
    servir({ "/api/admin/envios": { ...resposta, envios: [envio("e1", { teste: "teste, foi para teste@exemplo.com.br" })] } });
    abrir("envios");
    const linha = (await screen.findByText("teste, foi para teste@exemplo.com.br")).closest("tr")!;
    fireEvent.click(linha);
    expect(screen.getByRole("dialog", { name: "Detalhes do envio" }).textContent).toContain("teste, foi para teste@exemplo.com.br");
  });

  it("a carta por fora diz qual é; a nota por fora separa o processo do órgão do nosso ofício", async () => {
    const fora = { meio: "externo" as const, para: [], lista_anexos: [], anexos: 0, assunto: null };
    servir({ "/api/admin/envios": { ...resposta, tipos: [{ id: "nota", nome: "Nota ao órgão" }, { id: "carta", nome: "Carta da obra" }], envios: [
      envio("x1", { ...fora, numero_protocolo: null, numero_oficio: "002/2026" }),
      envio("x2", { ...fora, tipo: "carta", codigo: "carta_prazo", assunto: "Pedido de prorrogação", meio_externo: "SIGA/SEI",
                    numero_protocolo: "ORGAO-PRO-2026/00031", numero_oficio: "081/2026", medicoes: [], arquivo: true })] } });
    abrir("envios");
    const carta = (await screen.findByText("Pedido de prorrogação")).closest("tr")!;
    expect(carta.textContent).toContain("SIGA/SEI · ORGAO-PRO-2026/00031");
    expect(screen.getByText("ofício 002/2026")).toBeTruthy();
    fireEvent.click(carta);
    expect(screen.getByRole("dialog", { name: "Detalhes do envio" }).textContent).toMatch(
      /Nº do protocoloORGAO-PRO-2026\/00031Nº do ofício081\/2026AssuntoPedido de prorrogação.*Carta anexadasim/);
  });

  it("sem resultado no período: o convite a ver todo o período", async () => {
    servir({ "/api/admin/envios": { ...resposta, envios: [] } });
    abrir("envios");
    expect(await screen.findByText("Nenhum envio entre 04/11 e 04/12.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver todo o período" }));
    expect(new URLSearchParams(window.location.search).get("periodo")).toBe("todo");
  });
});

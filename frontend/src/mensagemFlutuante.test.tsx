import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErro } from "./api";
import { desfazerAte, empilhar, FAGULHAS, MAXIMO_NA_PILHA, ProvedorMensagens, useAvisarQuemSaiu, useDesfazer, useMensagem, useReleitura, type Mensagem } from "./mensagemFlutuante";
import { Janela } from "./pecasKit";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function Disparo({ mensagem, rotulo = "Disparar" }: { mensagem: Mensagem; rotulo?: string }) {
  const mostrar = useMensagem();
  return <button type="button" onClick={() => mostrar(mensagem)}>{rotulo}</button>;
}

// um segundo por vez: cada segundo e' um novo setTimeout, marcado depois que o React aplica o anterior
const passar = (s: number) => { for (let i = 0; i < s; i++) act(() => { vi.advanceTimersByTime(1000); }); };

describe("mensagem flutuante", () => {
  it("o marco do fim da tarefa longa (#1006): o visto dentro do anel, só no sucesso", () => {
    render(<ProvedorMensagens>
      <Disparo mensagem={{ titulo: "Nota enviada ao órgão.", texto: "Para a@b.br, às 10:00.", marco: true }} />
      <Disparo rotulo="Alerta" mensagem={{ titulo: "Cuidado.", tom: "alerta", marco: true }} />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const toast = screen.getByRole("status");
    expect(toast.querySelector(".k-marco > .k-toast__icone")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Alerta" }));
    expect(screen.getByRole("alert").querySelector(".k-marco")).toBeNull();
  });

  it("a pilha é região viva desde o início; a mensagem é status com título, texto e X", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Envio registrado.", texto: "BRT · medição 12" }} /></ProvedorMensagens>);
    const pilha = document.querySelector(".k-toast-pilha")!;
    expect(pilha.getAttribute("aria-live")).toBe("polite");
    expect(pilha.children).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const toast = screen.getByRole("status");
    expect(toast.className).toBe("k-toast");
    expect(toast.textContent).toContain("Envio registrado.BRT · medição 12");
    fireEvent.click(screen.getByRole("button", { name: "Fechar a mensagem" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("comemorar (#1012): fagulhas decorativas saem do visto; sem pedir, não há festa", () => {
    render(<ProvedorMensagens>
      <Disparo mensagem={{ titulo: "Recebimento registrado.", comemorar: true }} />
      <Disparo mensagem={{ titulo: "Período confirmado." }} rotulo="Outra" />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const festa = screen.getByRole("status").querySelector(".k-toast__festa")!;
    expect(festa.getAttribute("aria-hidden")).toBe("true");
    expect(festa.children).toHaveLength(FAGULHAS);
    expect(screen.getByRole("status").textContent).toBe("Recebimento registrado.");
    // a animacao da fagulha terminando nao marca a mensagem como "entrou" (so' a da propria mensagem)
    fireEvent.animationEnd(festa.firstElementChild!);
    expect(screen.getByRole("status").getAttribute("data-estado")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fechar a mensagem" }));
    fireEvent.click(screen.getByRole("button", { name: "Outra" }));
    expect(screen.getByRole("status").querySelector(".k-toast__festa")).toBeNull();
  });

  it("some sozinha em 6 s e para com o mouse em cima", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Processo acompanhado." }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(3);
    fireEvent.mouseEnter(screen.getByRole("status"));
    passar(10);
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.mouseLeave(screen.getByRole("status"));
    passar(2);
    expect(screen.getByRole("status")).toBeTruthy();
    passar(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("com Desfazer: 15 s contando no botão (sem parar), e o clique chama o desfazer e fecha", () => {
    const desfazer = vi.fn();
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Nota marcada como recebida.", desfazer }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const botao = screen.getByRole("button", { name: "Desfazer" });
    expect(botao.textContent).toBe("Desfazer (15 s)");
    expect(botao.className).toBe("k-botao k-botao--contorno k-botao--pequeno");
    fireEvent.mouseEnter(screen.getByRole("status"));       // o prazo do desfazer nao para
    passar(4);
    expect(botao.textContent).toBe("Desfazer (11 s)");
    fireEvent.click(botao);
    expect(desfazer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("o Desfazer some aos 15 s sem chamar nada", () => {
    const desfazer = vi.fn();
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Arquivada.", desfazer }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(14);
    expect(screen.getByRole("button", { name: "Desfazer" }).textContent).toBe("Desfazer (1 s)");
    passar(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("empilham, a mais nova embaixo; a nova não apaga o Desfazer pendente", () => {
    const desfazer = vi.fn();
    render(<ProvedorMensagens>
      <Disparo rotulo="Um" mensagem={{ titulo: "Arquivada.", desfazer }} /><Disparo rotulo="Dois" mensagem={{ titulo: "Segunda." }} />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Um" }));
    passar(5);
    fireEvent.click(screen.getByRole("button", { name: "Dois" }));
    expect(screen.getAllByRole("status").map(s => s.querySelector(".k-toast__titulo")!.textContent)).toEqual(["Arquivada.", "Segunda."]);
    expect(screen.getByRole("button", { name: "Desfazer" }).textContent).toBe("Desfazer (10 s)");
    passar(6);
    expect(screen.getAllByRole("status")).toHaveLength(1);       // a Segunda saiu nos 6 s dela
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(desfazer).toHaveBeenCalledTimes(1);
  });

  it(`passando de ${MAXIMO_NA_PILHA}, sai a mais antiga das que somem sozinhas: nem o Desfazer pendente nem a que espera ser lida`, () => {
    const ficam = (pilha: (Mensagem & { id: number })[]) => empilhar(pilha, { id: 4, titulo: "d" }).map(m => m.id);
    expect(ficam([{ id: 1, titulo: "a", desfazer: () => {} }, { id: 2, titulo: "b" }, { id: 3, titulo: "c" }])).toEqual([1, 3, 4]);
    expect(ficam([{ id: 1, titulo: "a", permanente: true }, { id: 2, titulo: "b" }, { id: 3, titulo: "c" }])).toEqual([1, 3, 4]);
    expect(ficam([{ id: 1, titulo: "1", permanente: true }, ...[2, 3].map(id => ({ id, titulo: String(id), desfazer: () => {} }))])).toEqual([1, 2, 3, 4]);
  });

  it("as falhas de baixar pelo mesmo motivo viram uma mensagem só, que não cobre a tela; a que deu certo depois sai dela", () => {
    const tentar = [vi.fn(), vi.fn(), vi.fn()];
    const falha = (n: number, motivo = "Sem conexão com o servidor.") => ({ id: n, titulo: `Não foi possível baixar ${n}.pdf`, texto: motivo, permanente: true, chave: `b${n}`,
      junta: { com: motivo, titulo: (q: number) => `Não foi possível baixar ${q} arquivos` }, acao: { rotulo: "Tentar novamente", aoClicar: tentar[n] ?? (() => {}) } });
    const pilha = [0, 1, 2].map(n => falha(n)).reduce<ReturnType<typeof empilhar<ReturnType<typeof falha>>>>((p, m) => empilhar(p, m), []);
    expect(pilha.map(m => m.titulo)).toEqual(["Não foi possível baixar 3 arquivos"]);
    pilha[0].acao!.aoClicar();
    expect(tentar.map(t => t.mock.calls.length)).toEqual([1, 1, 1]);
    const feita = (n: number) => ({ ...falha(n), titulo: `Baixado: ${n}.pdf`, junta: undefined as never });
    const depois = empilhar(empilhar(pilha, feita(0)), feita(1));
    expect(depois.map(m => m.titulo)).toEqual(["Não foi possível baixar 2.pdf", "Baixado: 0.pdf", "Baixado: 1.pdf"]);
    expect(empilhar(pilha, falha(3, "Banco de dados ocupado.")).map(m => m.titulo)).toEqual(["Não foi possível baixar 3 arquivos", "Não foi possível baixar 3.pdf"]);
  });

  it("a recusa que ninguém leu continua na tela depois de três arquivos baixados", () => {
    render(<ProvedorMensagens>
      <Disparo rotulo="Recusa" mensagem={{ titulo: "Não foi possível enviar a nota", tom: "alerta", permanente: true }} />
      <Disparo rotulo="Baixado" mensagem={{ titulo: "Baixado: boletim.pdf" }} />
    </ProvedorMensagens>);
    for (const nome of ["Recusa", "Baixado", "Baixado", "Baixado"]) fireEvent.click(screen.getByRole("button", { name: nome }));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível enviar a nota");
    expect(screen.getAllByRole("status")).toHaveLength(2);
  });

  it("com um ato (“Tentar novamente”): o clique fecha a mensagem e o faz", () => {
    const tentar = vi.fn();
    render(<ProvedorMensagens>
      <Disparo mensagem={{ titulo: "Não foi possível baixar.", tom: "alerta", permanente: true, acao: { rotulo: "Tentar novamente", aoClicar: tentar } }} />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(60);
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Tentar novamente" }));
    expect(tentar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a mensagem com a mesma chave toma o lugar da antiga; as outras ficam", () => {
    render(<ProvedorMensagens>
      <Disparo rotulo="Falha" mensagem={{ titulo: "Não foi possível baixar a.csv", tom: "alerta", permanente: true, chave: "a" }} />
      <Disparo rotulo="Outra" mensagem={{ titulo: "Processo acompanhado." }} />
      <Disparo rotulo="Certo" mensagem={{ titulo: "Baixado: a.csv", chave: "a" }} />
    </ProvedorMensagens>);
    for (const nome of ["Falha", "Outra", "Certo", "Certo"]) fireEvent.click(screen.getByRole("button", { name: nome }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("status").map(s => s.querySelector(".k-toast__titulo")!.textContent)).toEqual(["Processo acompanhado.", "Baixado: a.csv"]);
  });

  it("o tom põe a classe e o ícone; alerta é role=alert", () => {
    render(<ProvedorMensagens>
      <Disparo rotulo="Info" mensagem={{ titulo: "Copiado.", tom: "info" }} /><Disparo rotulo="Alerta" mensagem={{ titulo: "O site não abriu.", tom: "alerta" }} />
    </ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    fireEvent.click(screen.getByRole("button", { name: "Alerta" }));
    const info = screen.getByRole("status");
    expect(info.className).toBe("k-toast k-toast--info");
    expect(info.querySelector(".k-toast__icone")!.innerHTML).toContain("M12 11v5M12 8h.01");
    const alerta = screen.getByRole("alert");
    expect(alerta.className).toBe("k-toast k-toast--alerta");
    expect(alerta.querySelector(".k-toast__icone")!.innerHTML).toContain("M12 3.8L2.8 19.8h18.4z");
  });

  it("permanente não some sozinha; só o X tira", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "O site não abriu.", tom: "alerta", permanente: true }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(60);
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Fechar a mensagem" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a aba escondida para a contagem (a mensagem e o Desfazer)", () => {
    const escondida = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Arquivada.", desfazer: () => {} }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(2);
    escondida.mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    passar(30);
    expect(screen.getByRole("button", { name: "Desfazer" }).textContent).toBe("Desfazer (13 s)");
    escondida.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    passar(13);
    expect(screen.queryByRole("status")).toBeNull();
    escondida.mockRestore();
  });

  it("o prazo absoluto do servidor tira o Desfazer mesmo com a contagem parada pela aba escondida", () => {
    vi.setSystemTime(new Date("2026-12-04T10:00:00"));
    const escondida = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const desfazer = vi.fn();
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Envio registrado.", desfazer, prazoAbsoluto: Date.now() + 55_000 }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    passar(2);
    escondida.mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    // a contagem de 15 s para; o relógio, não: dois minutos depois a pessoa volta e o Desfazer já saiu
    act(() => { vi.setSystemTime(new Date("2026-12-04T10:02:00")); });
    escondida.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
    expect(desfazer).not.toHaveBeenCalled();
    escondida.mockRestore();
  });

  it("o Desfazer para com o foco dentro da mensagem (o mouse não para)", () => {
    render(<ProvedorMensagens><Disparo mensagem={{ titulo: "Arquivada.", desfazer: () => {} }} /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    const botao = screen.getByRole("button", { name: "Desfazer" });
    act(() => { botao.focus(); });
    passar(20);
    expect(botao.textContent).toBe("Desfazer (15 s)");
    act(() => { botao.blur(); });
    passar(3);
    expect(botao.textContent).toBe("Desfazer (12 s)");
  });

  it("com uma Janela aberta, a pilha vai para dentro dela (fora do véu) e volta quando ela fecha", () => {
    function Tela() {
      const [aberta, setAberta] = useState(false);
      const mostrar = useMensagem();
      return (
        <>
          <button type="button" onClick={() => setAberta(true)}>Abrir</button>
          <Janela titulo="Anexo" aberta={aberta} aoFechar={() => setAberta(false)}>
            <button type="button" onClick={() => mostrar({ titulo: "Copiado.", tom: "info" })}>Copiar</button>
          </Janela>
        </>
      );
    }
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    const pilha = () => document.querySelector(".k-toast-pilha")!;
    expect(pilha().closest("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog");
    expect(pilha().parentElement).toBe(janela);
    fireEvent.click(within(janela).getByRole("button", { name: "Copiar" }));
    expect(within(janela).getByRole("status").textContent).toContain("Copiado.");
    fireEvent.click(within(janela).getByRole("button", { name: "Fechar" }));
    expect(pilha().closest("dialog")).toBeNull();
    expect(pilha().getAttribute("aria-live")).toBe("polite");
  });

  it("abrir e fechar a janela não remonta a pilha: o Desfazer segue contando e a região viva é o mesmo nó", () => {
    function Tela() {
      const [aberta, setAberta] = useState(false);
      const mostrar = useMensagem();
      return (
        <>
          <button type="button" onClick={() => mostrar({ titulo: "Arquivada.", desfazer: () => {} })}>Arquivar</button>
          <button type="button" onClick={() => setAberta(true)}>Abrir</button>
          <Janela titulo="Anexo" aberta={aberta} aoFechar={() => setAberta(false)}>
            <button type="button" onClick={() => { mostrar({ titulo: "Salva." }); setAberta(false); }}>Salvar e fechar</button>
          </Janela>
        </>
      );
    }
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    const regiao = document.querySelector(".k-toast-pilha")!;
    fireEvent.click(screen.getByRole("button", { name: "Arquivar" }));
    const toast = screen.getByRole("status");
    passar(4);
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const janela = screen.getByRole("dialog");
    expect(regiao.parentElement).toBe(janela);
    expect(document.querySelectorAll(".k-toast-pilha")).toHaveLength(1);
    expect(screen.getByRole("status")).toBe(toast);          // a mesma mensagem, nao remontada
    passar(2);
    expect(within(toast).getByRole("button", { name: "Desfazer" }).textContent).toBe("Desfazer (9 s)");
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar e fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".k-toast-pilha")).toBe(regiao);   // a regiao viva que ja' existia anuncia o "Salva."
    expect(regiao.closest("dialog")).toBeNull();
    expect([...regiao.querySelectorAll(".k-toast__titulo")].map(t => t.textContent)).toEqual(["Arquivada.", "Salva."]);
  });

  it("abrir uma janela tira a confirmação do passo anterior; ficam a que tem Desfazer e a que acabou de nascer", () => {
    function Tela() {
      const [aberta, setAberta] = useState(false);
      const mostrar = useMensagem();
      return (
        <>
          <button type="button" onClick={() => {
            mostrar({ titulo: "Arquivo anexado." });
            mostrar({ titulo: "Envio registrado.", desfazer: () => {} });
          }}>Atos</button>
          <button type="button" onClick={() => { mostrar({ titulo: "Ofício salvo." }); setAberta(true); }}>Salvar e enviar</button>
          <Janela titulo="Enviar" aberta={aberta} aoFechar={() => setAberta(false)}>x</Janela>
        </>
      );
    }
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    const titulos = () => [...document.querySelectorAll(".k-toast__titulo")].map(t => t.textContent);
    fireEvent.click(screen.getByRole("button", { name: "Atos" }));
    passar(2);
    fireEvent.click(screen.getByRole("button", { name: "Salvar e enviar" }));
    expect(titulos()).toEqual(["Envio registrado.", "Ofício salvo."]);
  });

  it("com a mensagem por cima do rodapé da janela, a pilha sobe até acima dele; sem se tocarem, fica no canto", () => {
    const caixa = (el: Element, r: Partial<DOMRect>) => vi.spyOn(el, "getBoundingClientRect").mockReturnValue(r as DOMRect);
    function Tela() {
      const [n, setN] = useState(0);
      return <><button type="button" onClick={() => setN(1)}>Abrir</button>
        <Janela titulo="Enviar" aberta={n > 0} aoFechar={() => setN(0)} pe={<button type="button">Enviar</button>}>x</Janela></>;
    }
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    const pilha = document.querySelector<HTMLElement>(".k-toast-pilha")!;
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const pe = document.querySelector(".k-janela__pe")!;
    const h = window.innerHeight;
    caixa(pilha, { left: 600, right: 1000, top: h - 100, bottom: h - 24, height: 76, width: 400 });
    caixa(pe, { left: 0, right: 1024, top: h - 76, bottom: h, height: 76, width: 1024 });
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(pilha.style.bottom).toBe("88px");                // 76 do rodape + 12 de vao
    caixa(pe, { left: 100, right: 500, top: h - 76, bottom: h, height: 76, width: 400 });
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(pilha.style.bottom).toBe("");
  });

  it("dentro da janela, a pilha sobe para a camada de cima (popover manual mostrado depois do showModal)", () => {
    const proto = HTMLElement.prototype as unknown as { showPopover?: () => void; hidePopover?: () => void };
    const antes = { show: proto.showPopover, hide: proto.hidePopover };
    const mostrados: Element[] = [];
    proto.showPopover = function (this: HTMLElement) { mostrados.push(this); };
    proto.hidePopover = function () {};
    try {
      const { rerender } = render(<ProvedorMensagens><Janela titulo="Anexo" aoFechar={() => {}}>x</Janela></ProvedorMensagens>);
      const pilha = document.querySelector(".k-toast-pilha")!;
      expect(pilha.getAttribute("popover")).toBe("manual");
      expect(mostrados).toContain(pilha);
      rerender(<ProvedorMensagens><span /></ProvedorMensagens>);
      expect(document.querySelector(".k-toast-pilha")!.hasAttribute("popover")).toBe(false);
    } finally {
      proto.showPopover = antes.show;
      proto.hidePopover = antes.hide;
    }
  });

  it("com uma janela aberta, a pilha que cobriria os botões dela sobe para cima deles", () => {
    vi.stubGlobal("innerHeight", 900);
    const caixas: Record<string, Partial<DOMRect>> = {
      "k-janela__pe": { top: 700, bottom: 770, left: 400, right: 1000 }, "k-toast-pilha": { top: 720, bottom: 876, left: 980, right: 1416, height: 156 } };
    const medida = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return (caixas[this.classList[0]] ?? {}) as DOMRect; });
    const acima = () => document.querySelector<HTMLElement>(".k-toast-pilha")!.style.bottom;
    const tela = (janela: boolean) => <ProvedorMensagens><Disparo mensagem={{ titulo: "Baixado: frc.pdf" }} />{janela && <Janela titulo="Conferir" pe={<button type="button">Registrar</button>} aoFechar={() => {}}>x</Janela>}</ProvedorMensagens>;
    try {
      const { rerender } = render(tela(true));
      expect(acima()).toBe("212px");          // 900 - 700 do rodape + 12 de vao
      Object.assign(caixas["k-toast-pilha"], { left: 1010 });          // ao lado dos botoes, nao os cobre
      fireEvent.click(screen.getByRole("button", { name: "Disparar", hidden: true }));
      expect(acima()).toBe("");
      Object.assign(caixas["k-toast-pilha"], { left: 980 });
      fireEvent(window, new Event("resize"));
      expect(acima()).toBe("212px");
      rerender(tela(false));
      expect(acima()).toBe("");
    } finally { medida.mockRestore(); vi.unstubAllGlobals(); }
  });

  it("acima da faixa de instalação, quando ela existe; fora do provedor, não faz nada", () => {
    render(<ProvedorMensagens acimaDoRodape><span /></ProvedorMensagens>);
    expect(document.querySelector(".k-toast-pilha")!.className).toBe("k-toast-pilha k-toast-pilha--acima-do-rodape");
    cleanup();
    render(<Disparo mensagem={{ titulo: "Sem provedor." }} />);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

const textoDe = (papel: "status" | "alert") => [".k-toast__titulo", ".k-toast__texto"].map(c => screen.getByRole(papel).querySelector(c)?.textContent);

describe("a recusa de quem já saiu da tela", () => {
  const ATO = { naoDeu: "Não foi possível montar a carta", se: "se a carta foi montada", onde: "Obra Exemplo, 4ª medição" };
  /** A tela que faz o ato, e a pessoa que sai (ou fica) antes de o servidor responder. */
  async function recusar(e: unknown, sai: boolean) {
    let recusado!: () => boolean;
    function Tela() { const avisar = useAvisarQuemSaiu(); recusado = () => avisar(e, ATO); return null; }
    const { rerender } = render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    if (sai) rerender(<ProvedorMensagens><p>Outra página</p></ProvedorMensagens>);
    let disse!: boolean;
    await act(async () => { disse = recusado(); });
    return disse;
  }

  it("diz o que não foi feito, onde e por quê, e espera ser lida", async () => {
    expect(await recusar(new ApiErro(422, "O nº do ofício já existe"), true)).toBe(true);
    expect(textoDe("alert")).toEqual(["Não foi possível montar a carta", "Obra Exemplo, 4ª medição. O nº do ofício já existe."]);
    passar(60);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("a resposta que se perdeu: o servidor pode ter feito, então pede para conferir em vez de dizer que não deu", async () => {
    expect(await recusar(new ApiErro(0, "Sem conexão com o servidor."), true)).toBe(true);
    expect(textoDe("alert")).toEqual(["Confira se a carta foi montada", "Obra Exemplo, 4ª medição. A resposta do servidor não chegou."]);
  });

  it("com a tela aberta, a recusa é dela: nenhuma mensagem", async () => {
    expect(await recusar(new ApiErro(422, "O nº do ofício já existe"), false)).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a releitura da tela depois de um ato", () => {
  let releitura!: ReturnType<typeof useReleitura>;
  function Aba() { releitura = useReleitura("Não foi possível atualizar os prazos"); return null; }
  const tela = (aba: boolean) => <ProvedorMensagens>{aba && <Aba />}</ProvedorMensagens>;

  it("a mensagem da que falhou sai quando outra dá certo, e quando a pessoa sai da tela", () => {
    const deNovo = vi.fn();
    const { rerender } = render(tela(true));
    act(() => releitura.falhou(new ApiErro(0, "Sem conexão com o servidor."), deNovo));
    expect(textoDe("alert")).toEqual(["Não foi possível atualizar os prazos", "Sem conexão com o servidor."]);
    passar(60);
    act(() => releitura.deuCerto());
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => releitura.falhou(new ApiErro(0, "Sem conexão com o servidor."), deNovo));
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(deNovo).toHaveBeenCalledTimes(1);
    act(() => releitura.falhou(new ApiErro(0, "Sem conexão com o servidor."), deNovo));
    rerender(tela(false));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => releitura.falhou(new ApiErro(0, "Sem conexão com o servidor."), deNovo));        // a que ainda vinha quando ela saiu
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("o Desfazer de uma remoção", () => {
  it("passado o prazo do servidor, contado do clique, não se oferece", () => {
    const desfazer = () => {};
    expect(desfazerAte(Date.now() + 1000, desfazer)).toEqual({ desfazer, prazoAbsoluto: Date.now() + 1000 });
    expect(desfazerAte(Date.now(), desfazer)).toEqual({});
  });


  /** O servidor que devolve o anexo, ou nao, conforme o teste. */
  function comServidor({ trazer, voltou = async () => false, soAqui, reler }: { trazer: () => Promise<unknown>; voltou?: () => Promise<boolean>; soAqui?: boolean; reler?: () => unknown }) {
    function Tela() {
      const desfazer = useDesfazer();
      return <button type="button" onClick={() => void desfazer({ chave: "anexo-3", nome: "fotos.pdf", feito: "Anexo de volta.", trazer, voltou, soAqui, reler })}>Desfazer</button>;
    }
    render(<ProvedorMensagens><Tela /></ProvedorMensagens>);
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
  }
  const responder = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

  it("responde na hora, e o fim toma o lugar dessa mensagem", async () => {
    let ok!: (v: unknown) => void;
    comServidor({ trazer: () => new Promise(r => { ok = r; }) });
    expect(textoDe("status")).toEqual(["Trazendo de volta…", "fotos.pdf"]);
    passar(30);                                                   // a rede lenta nao a apaga
    expect(textoDe("status")).toEqual(["Trazendo de volta…", "fotos.pdf"]);
    ok({});
    await responder();
    expect(textoDe("status")).toEqual(["Anexo de volta.", "fotos.pdf"]);
  });

  it("recusado, diz por quê, sem oferecer uma tentativa que seria recusada de novo", async () => {
    comServidor({ trazer: async () => { throw new ApiErro(409, "O prazo para desfazer passou"); } });
    await responder();
    expect(textoDe("alert")).toEqual(["Não foi possível trazer fotos.pdf de volta", "O prazo para desfazer passou."]);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("quando só a mensagem ainda tem o que volta, a recusa do servidor também oferece tentar de novo", async () => {
    const trazer = vi.fn(async () => { throw new ApiErro(500, "Falha ao gravar"); });
    comServidor({ trazer, soAqui: true });
    await responder();
    expect(textoDe("alert")).toEqual(["Não foi possível trazer fotos.pdf de volta", "Falha ao gravar."]);
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await responder();
    expect(trazer).toHaveBeenCalledTimes(2);
  });

  it("a resposta que se perdeu depois de o servidor desfazer: pergunta a ele, e diz que voltou", async () => {
    comServidor({ trazer: async () => { throw new ApiErro(0, "Sem conexão com o servidor."); }, voltou: async () => true });
    await responder();
    expect(textoDe("status")).toEqual(["Anexo de volta.", "fotos.pdf"]);
  });

  it("nem a pergunta tem resposta: pede para conferir; a tentativa que o servidor recusa por já ter voltado vale como feita", async () => {
    let rede = false;
    const lista: string[] = [], reler = vi.fn(() => { if (rede) lista.push("fotos.pdf"); });
    comServidor({
      reler,
      trazer: async () => { throw rede ? new ApiErro(409, "A remoção já foi desfeita") : new ApiErro(0, "Sem conexão com o servidor."); },
      voltou: async () => { if (!rede) throw new ApiErro(0, "Sem conexão com o servidor."); return true; },
    });
    await responder();
    expect(textoDe("alert")).toEqual(["Confira se fotos.pdf voltou", "A resposta do servidor não chegou."]);
    rede = true;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await responder();
    expect(lista).toEqual(["fotos.pdf"]);                         // a tela se le' tambem depois da segunda tentativa
    expect(screen.queryByRole("alert")).toBeNull();
    expect(textoDe("status")).toEqual(["Anexo de volta.", "fotos.pdf"]);
  });
});

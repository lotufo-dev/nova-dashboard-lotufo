import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { empilhar, FAGULHAS, MAXIMO_NA_PILHA, ProvedorMensagens, useMensagem, type Mensagem } from "./mensagemFlutuante";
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

  it(`passando de ${MAXIMO_NA_PILHA}, sai a mais antiga sem Desfazer`, () => {
    expect(empilhar<Mensagem & { id: number }>([{ id: 1, titulo: "a", desfazer: () => {} }, { id: 2, titulo: "b" }, { id: 3, titulo: "c" }], { id: 4, titulo: "d" })
      .map(m => m.id)).toEqual([1, 3, 4]);
    const tres = [1, 2, 3].map(id => ({ id, titulo: String(id), desfazer: () => {} }));
    expect(empilhar<Mensagem & { id: number }>(tres, { id: 4, titulo: "d" }).map(m => m.id)).toEqual([1, 2, 3, 4]);   // Desfazer pendente nao sai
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

  it("acima da faixa de instalação, quando ela existe; fora do provedor, não faz nada", () => {
    render(<ProvedorMensagens acimaDoRodape><span /></ProvedorMensagens>);
    expect(document.querySelector(".k-toast-pilha")!.className).toBe("k-toast-pilha k-toast-pilha--acima-do-rodape");
    cleanup();
    render(<Disparo mensagem={{ titulo: "Sem provedor." }} />);
    fireEvent.click(screen.getByRole("button", { name: "Disparar" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

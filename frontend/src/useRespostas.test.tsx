import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apareceuNaTela, type RespostaOrgao } from "./respostasOrgao";
import { useMostradas } from "./useRespostas";

const resposta = (id: number) => ({ id, medicao_id: 1, remetente: "fiscal@exemplo.com.br", remetente_nome: "Fiscal", recebida_em: "2026-12-26T14:00:00Z",
  assunto: "RES: medição", trecho: `Mensagem ${id}`, anexos: [] }) as RespostaOrgao;

function Lista({ respostas }: { respostas: RespostaOrgao[] }) {
  const caixa = useRef<HTMLDivElement>(null);
  useMostradas(caixa, respostas);
  return <div ref={caixa}>{respostas.map(r => <article key={r.id}><p data-resposta={r.id}>{r.trecho}</p></article>)}</div>;
}

describe("useMostradas", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("conta como vista só a mensagem cujo texto entrou na janela, e não o bloco inteiro", () => {
    const observados: Element[] = [];
    let avisar: (vistas: { isIntersecting: boolean; target: Element }[]) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(quando: typeof avisar) { avisar = quando; }
      observe(x: Element) { observados.push(x); }
      unobserve() {}
      disconnect() {}
    });
    render(<Lista respostas={[resposta(901), resposta(902)]} />);
    expect(observados.map(x => x.textContent)).toEqual(["Mensagem 901", "Mensagem 902"]);
    act(() => avisar(observados.map(target => ({ isIntersecting: false, target }))));
    expect([901, 902].map(apareceuNaTela)).toEqual([false, false]);
    act(() => avisar([{ isIntersecting: true, target: observados[0] }]));
    expect([901, 902].map(apareceuNaTela)).toEqual([true, false]);
  });
});

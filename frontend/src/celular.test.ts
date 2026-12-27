/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// o vitest entrega CSS vazio (mesmo com ?raw): le o arquivo do disco (o vitest roda na pasta frontend)
const ler = (nome: string) => readFileSync(join(process.cwd(), "src", nome), "utf8");
const inicioCss = ler("inicio.css");
const medicoesCss = ler("medicoesLista.css");
const tokensCss = ler("tokens.css");
const medicaoPagina = ler("MedicaoPagina.tsx");

// B-13 (10/10/2026): no celular (375 px) o valor do Inicio quebrava no meio ("…276,8 / 5") e o titulo da medicao
// virava "Es…". O jsdom nao mede layout: aqui so' a presenca das regras; a medida foi conferida com Playwright.
function blocoMedia(css: string, largura: number): string {
  const i = css.indexOf(`@media (max-width: ${largura}px)`);
  if (i < 0) return "";
  let nivel = 0;
  for (let j = css.indexOf("{", i); j < css.length; j++) {
    if (css[j] === "{") nivel++;
    else if (css[j] === "}" && --nivel === 0) return css.slice(i, j + 1);
  }
  return "";
}

describe("celular", () => {
  it("Início (kit): a página não rola de lado e o selo da situação quebra em vez de alargar a tabela", () => {
    expect(inicioCss).toMatch(/\.in-pagina\s*\{[^}]*overflow-x:\s*clip/);
    expect(inicioCss).toMatch(/td\[data-rotulo="Situação"\] \.k-selo\s*\{[^}]*white-space:\s*normal/);
  });

  it("Medições (#925): a página não rola de lado, a matriz e a tabela do Mês rolam dentro do cartão e a busca encolhe no celular", () => {
    expect(medicoesCss).toMatch(/\.med-pagina\s*\{[^}]*overflow-x:\s*clip/);
    // a lista da janela "Nova medição" fica no fluxo: com duas classes, para vencer o .k-lista-solta (absolute) do kit.css,
    // que entra depois desta folha (04/12/2026: a lista ficava escondida e a busca parecia não achar a obra)
    expect(medicoesCss).toMatch(/\.med-janela \.med-janela__obras\s*\{[^}]*position:\s*static/);
    expect(blocoMedia(medicoesCss, 639)).toMatch(/\.med-controles > \.k-procura\s*\{[^}]*flex:\s*1 1 140px/);
    expect(blocoMedia(medicoesCss, 767)).toMatch(/\.med-siga, \.med-siga \.k-parada\s*\{[^}]*align-items:\s*flex-start/);
  });

  it("coluna presa: a faixa do grupo, que ocupa várias colunas, não fica presa por cima do total; só o nome dela", () => {
    const kitCss = ler("kit.css");
    expect(kitCss).toMatch(/\.k-tabela--coluna-presa > \* > tr > :first-child\[colspan\]\s*\{[^}]*position:\s*static/);
    expect(kitCss).toMatch(/:first-child\[colspan\]\) > :is\([^)]*\.k-tabela__grupo-botao[^)]*\)\s*\{[^}]*position:\s*sticky/);
  });

  it("passos da medição em mais de uma fileira: a marca que desliza sai e o fio azul volta ao passo aberto", () => {
    const estreita = blocoMedia(ler("medicao.css"), 767);
    expect(estreita).toMatch(/\.k-passos__lista\[data-marca\]::after\s*\{[^}]*content:\s*none/);
    expect(estreita).toMatch(/\.k-passos__lista\[data-marca\] \.k-passos__aba\[aria-selected="true"\]\s*\{[^}]*border-bottom-color:\s*var\(--ta-marca\)/);
  });

  it("números: três colunas só quando o valor de nove dígitos cabe na caixa (zoom de 200% num notebook)", () => {
    // as regras de container do kit que valem numa fileira de `n` numeros com dinheiro, com `largura` px
    const regras = [...ler("kit.css").matchAll(/@container k-numeros \(min-width: ([\d.]+)px\)(?: and \(max-width: ([\d.]+)px\))? \{ ([^\n]*) \}\n/g)]
      .map(([, de, ate, regra]) => ({ de: Number(de), ate: ate ? Number(ate) : Infinity, regra }));
    const arranjo = (n: number, largura: number) => {
      const valem = regras.filter(r => largura >= r.de && largura <= r.ate && r.regra.split("{")[0].includes(`.k-numeros--${n}`));
      const colunas = Number(valem.map(r => r.regra.match(/--k-numeros-colunas: (\d)/)?.[1]).filter(Boolean).at(-1) ?? 1);
      return { colunas, letra: valem.some(r => /\.k-numero__valor \{ font-size: var\(--ta-texto-20\)/.test(r.regra)) ? 20 : 24 };
    };
    // "R$ 109.550.000,36" em 24 px ocupa 211 px, mais 24 de recuo; a vizinha cobre o que passa da celula
    const cabe = (n: number, largura: number) => { const { colunas, letra } = arranjo(n, largura); return (largura - (colunas - 1)) / colunas >= 211 * letra / 24 + 24; };
    // a letra menor vale para o dinheiro em qualquer peca (a Inicio escreve o valor sem .k-moeda), menos na contagem com icone
    expect(regras.find(r => r.regra.includes("--ta-texto-20"))!.regra).toMatch(/^\.k-numeros--3:not\(\.k-numeros--soltos, \.k-numeros--em-linha\) \.k-numero__valor \{/);
    // o passo Pagamento da medicao: 659 px de fileira a 1366 e 708 a 1440, com os tres lado a lado
    expect(arranjo(3, 659)).toEqual({ colunas: 3, letra: 20 });
    expect(arranjo(3, 708)).toEqual({ colunas: 3, letra: 24 });
    for (let largura = 640; largura <= 900; largura += 1) {
      expect(arranjo(3, largura).colunas, `3 a ${largura}`).toBe(3);
      expect(cabe(3, largura), `3 a ${largura}`).toBe(true);
    }
    for (const n of [5, 6]) for (let largura = 640; largura <= 900; largura += 1) if (arranjo(n, largura).colunas === 3) expect(cabe(n, largura), `${n} a ${largura}`).toBe(true);
    for (const n of [5, 6]) expect(arranjo(n, 720).colunas).toBe(3);
  });

  it("Avisos: a coluna da ação cresce com o texto, em vez de cortar na borda do cartão", () => {
    // a largura fixa (100 px) com o texto numa linha so' deixava "Cobrar o apostilamento" passar da borda
    const linha = ler("avisosPagina.css").match(/\.avs-linha\s*\{[^}]*\}/)![0];
    expect(linha).toMatch(/grid-template-columns:[^;]*minmax\(calc\(var\(--alvo-minimo\) \* 2\.5\), max-content\)/);
  });

  it("Processo do SIGA: o aviso do copiar o nº ancora no título, e não no botão, que no celular fica perto da beira", () => {
    const estreita = blocoMedia(ler("ta-processo.css"), 767);
    expect(estreita).toMatch(/\.k-titulo-pagina:has\(> \.processo-copiar\)\s*\{[^}]*position:\s*relative/);
    expect(estreita).toMatch(/\.k-dica\.processo-copiar\s*\{[^}]*position:\s*static/);
    expect(estreita).toMatch(/\.processo-copiar > \.k-dica__texto\s*\{[^}]*left:\s*0;[^}]*transform:\s*none/);
  });

  it("alvos de toque: os atalhos do contratante em Obras e o link da medição no Mês têm 24 px ou mais", () => {
    const obras = blocoMedia(ler("ta-obras.css").slice(ler("ta-obras.css").indexOf(".ob-farol-estreito { display: none; }")), 767);
    expect(obras).toMatch(/\.ob-grupo__links \.k-link\s*\{[^}]*padding-block:\s*6px/);
    expect(blocoMedia(medicoesCss, 767)).toMatch(/\.med-mes \.k-tabela__sub > \.k-link\s*\{[^}]*display:\s*inline-block;[^}]*padding-block:\s*5px/);
  });

  it("Medição (#925): a faixa quebra a linha, o lado desce para baixo do passo e as abas dos passos viram grade", () => {
    // a pagina da medicao no kit: a faixa do alto (passo, totais e o menu das excecoes) quebra em vez de alargar; a
    // grade 8 + 4 so' a partir de 1280 px (abaixo disso o Resumo e a Linha do tempo descem para baixo do passo)
    expect(medicaoPagina).toContain('aria-label="Situação da medição"');
    expect(medicaoPagina).toContain("k-pilha k-pilha--linha k-pilha--separada");
    expect(medicaoPagina).toContain("k-grade k-grade--principal");
    const kit = ler("kit.css");
    expect(kit).toMatch(/\.k-pilha--linha\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(kit).toMatch(/@media \(min-width: 1280px\)\s*\{[^@]*\.k-grade--principal[^{]*\{[^}]*repeat\(12, minmax\(0, 1fr\)\)/);
    expect(kit).toMatch(/\.k-grade\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    // as abas dos passos: abaixo de 768 px, 3 por linha; abaixo de 640 px, 2 (nada rola para o lado)
    const css = ler("medicao.css");
    expect(blocoMedia(css, 767)).toMatch(/\.medicao-pagina \.k-passos__lista\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
    expect(css).toMatch(/@media \(max-width: 639px\)\s*\{\s*\.medicao-pagina \.k-passos__lista\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  });

  it("a mensagem flutuante fica acima do rodapé da janela de tela cheia: em cima dele, cobria o Enviar que ela manda clicar", () => {
    const kit = ler("kit.css");
    expect(kit).toMatch(/\.k-janela--tela-cheia > \.k-toast-pilha\[popover\]\s*\{ bottom:\s*calc\(76px \+ /);
    // no celular toda janela de formulário é de tela cheia, com os dois botões do rodapé empilhados
    const celular = kit.slice(kit.indexOf("  .k-toast-pilha, .k-toast-pilha[popover] { left:"));
    expect(celular.slice(0, celular.indexOf("\n}"))).toMatch(/:is\(\.k-janela--formulario, \.k-janela--tela-cheia\) > \.k-toast-pilha\[popover\]\s*\{ bottom:\s*calc\(132px \+ /);
  });

  it("Topo (issue #13, #814): o caminho das páginas antigas corre como texto e o topo não alarga a página em 375 px", () => {
    // a barra do topo leva o caminho da página (#814): ele corre como texto, o que não cabe desce para a linha de
    // baixo e a barra cresce em vez de alargar a página; o nome mais largo que a barra quebra por dentro
    expect(tokensCss).toMatch(/\.topo\s*\{[^}]*min-height:\s*var\(--altura-topo\)/);
    expect(tokensCss).toMatch(/\.caminho\s*\{[^}]*min-width:\s*0/);
    expect(tokensCss).toMatch(/\.caminho ol\s*\{[^}]*display:\s*block/);
    expect(tokensCss).toMatch(/\.caminho__trecho > a,[^{]*\{[^}]*display:\s*inline-block;\s*max-width:\s*100%;\s*white-space:\s*normal;\s*overflow-wrap:\s*anywhere/);
    expect(tokensCss).not.toMatch(/\.caminho[^{]*\{[^}]*text-overflow/);
    // o nome quebra nos espaços, e não em qualquer letra: a regra do caminho de PASTA (Minha conta) vale só no <code>
    expect(tokensCss).toMatch(/(^|\n)code\.caminho\s*\{\s*word-break:\s*break-all/);
    expect(tokensCss).not.toMatch(/(^|[\n,}]\s*)\.caminho[^{,]*\{[^}]*word-break/);
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.abas\s*\{[^}]*overflow-x:\s*auto/);
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.topo\s*\{[^}]*padding:\s*var\(--espaco-pp\) var\(--espaco-pp\) var\(--espaco-pp\) var\(--espaco-m\)/);
    // no celular os trechos de antes vão numa linha pequena e o título desce para a de baixo
    expect(blocoMedia(tokensCss, 767)).toMatch(/\.caminho__trecho \+ \.caminho__trecho--titulo::before\s*\{[^}]*content:\s*"\\A"/);
    // no celular o respiro lateral encolhe para 16 px
    expect(blocoMedia(tokensCss, 900)).toMatch(/\.pagina\s*\{[^}]*padding-left:\s*16px/);
  });
});

describe("Safari", () => {
  // 04/12/2026: position: relative num <tr> não segura o ::after esticado no Safari, e todo clique na tabela caía na
  // última linha. O transform segura. O jsdom não mede layout: aqui só a regra; a medida foi conferida no WebKit.
  it("a linha clicável e o grupo que abre seguram a própria área de clique", () => {
    const kit = ler("kit.css");
    expect(kit).toMatch(/\.k-tabela__linha--clicavel, \.k-tabela__grupo--abre\s*\{[^}]*transform:\s*translate\(0\)/);
    // o transform prende a dica na linha: a linha em uso sobe, para a dica que abre para baixo não ficar atrás da seguinte
    expect(kit).toMatch(/\.k-tabela__linha--clicavel:is\(:hover, :focus-within\)\s*\{[^}]*z-index:\s*1/);
  });
});

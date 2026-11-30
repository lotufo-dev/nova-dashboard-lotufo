# Identidade TA

Regras de aparência das telas na identidade TA (TailAdmin), decidida em 30/11/2026 (`docs/adr/0019`). Vale para o que
está sob a raiz `.ta` (hoje, a Início). As telas na casca antiga seguem `docs/identidade-visual.md`. Os valores estão
em `frontend/src/ta-tokens.css`, e este arquivo não os repete.

## Raiz e folhas

- A raiz é `.ta` com `data-identidade="ta"` (`CascaNova.tsx`). Toda classe da TA leva o prefixo `ta-` e a regra vale
  só sob a raiz: `.ta .ta-cartao`, nunca `.ta-cartao` solto.
- A folha da casca é `ta-casca.css`. A folha de cada tela redesenhada também começa por `ta-` (a guarda de
  `pecasBase.test.tsx` lê todas as `ta-*.css`).
- A página entra em `<main class="ta-conteudo">`, que já traz margens de 16 px (24 a partir de 768 px) e largura
  máxima de 1536 px. A página não repete título nem caminho: a barra do topo não tem caminho.

## Variáveis

- Cor, família, tamanho de letra e raio só por `var(--ta-…)`. Faltou um valor: ele nasce no `:root` de `ta-tokens.css`,
  com nome pelo papel, e a PR diz por quê. `literais.test.ts` reprova o literal em qualquer outro lugar.
- Tamanhos: 12, 14, 16, 18, 24 e 36 px (`--ta-texto-*`). Cantos: 6, 8, 10, 12 e 16 px, a pílula e o redondo
  (`--ta-raio-*`). Sombras: `--ta-sombra-xs` e `--ta-sombra-sm`.
- Cores de selo: bom (verde), ruim (vermelho) e alerta (âmbar), cada uma com fundo `-50`, texto `-600` e sombra do
  texto `-200`; neutro em cinza. O azul `--ta-marca` é a cor de ação e do item ativo, nunca de situação. O laranja
  `--ta-logo` só pinta o L do logo.
- Letra Outfit, de 400 a 700, servida pelo app. Um tema só, o claro.

## Elementos

- Dentro de `.ta` os elementos nus são repostos (`ta-casca.css`): botão sem moldura, link sem sublinhado, título em
  Outfit 18/600, parágrafo sem medida máxima, tabela, campo e foco em contorno azul de 2 px. Peça nova da TA declara
  o que quer; o hover de botão usa `.ta .classe:hover:not(:disabled)` para vencer a reposição.
- Ícones: `IconeTa` (`iconesTa.tsx`), sempre decorativos. Ícone novo entra na tabela de traços do arquivo.

## Auditoria

A prova das telas (`scripts/prova/auditoria.mjs`) escolhe a escala pela raiz: numa tela com `data-identidade="ta"`
acusa letra fora de Outfit, tamanho fora da escala acima e canto fora da escala de raios. Nas demais, nada mudou.

## Redesenho das próximas telas

O caminho que a Início percorreu em 30/11/2026, na ordem. Cada passo existe porque a falta dele custou uma rodada.

1. **Conteúdo antes da aparência.** O que a tela mostra é decidido com o dono antes de qualquer desenho. Motivo: passar
   a tela antiga para a aparência nova repete as mesmas informações na mesma posição (decisão do dono).
2. **Só o que nasce no sistema.** Número que depende de baixa no RM (recebido, a receber) fica fora da primeira tela de
   uma área; continua na página que o confere. Motivo: depende de alguém lançar depois, e a tela mostraria atraso que
   não é da obra (decisão do dono).
3. **Texto técnico e curto.** Título de bloco é substantivo ("Próximos vencimentos"); sem frase de apoio, sem
   saudação, sem linha de título com o mês. Vale `.claude/rules/texto-na-tela.md`.
4. **A referência é a página que o dono viu**, `https://react-demo.tailadmin.com/`. A demonstração gratuita e o
   repositório gratuito do TailAdmin são de uma versão anterior, com outros cinzas e outros gráficos.
5. **Medir, não imitar.** A aparência se confere por medida (estilo computado e caixa de cada elemento, com o
   Playwright) contra a referência, e depois contra o protótipo aprovado. Motivo: o primeiro protótipo, feito de olho,
   foi reprovado pelo dono à primeira comparação. Na captura de página inteira, desligar transições e animações
   antes: a margem do conteúdo sai fotografada no meio do caminho.
6. **Protótipo aprovado antes do código**, com dado fictício, fora da árvore do repositório.
7. **Na construção:** o contrato da resposta escrito antes, para servidor e tela andarem juntos; os números pela
   regra de `.claude/rules/paineis.md`; a segunda revisão independente; e a tela real medida contra o protótipo com a
   prova (`scripts/prova`), usando na resposta simulada os mesmos valores do protótipo.

O que a próxima tela encontra pronto e o que falta:

- **Gráficos são SVG próprio** (`GraficosTa.tsx`: barras, meio arco e área). O ApexCharts, que o TailAdmin usa, só é
  gratuito a partir da versão 5 para empresa com faturamento anual abaixo de 2 milhões de dólares; a regra do projeto
  é não ter esse custo.
- **Peças comuns ainda moram na Início.** Cartão, selo, abas, tabela, botão contornado e os menus de cartão estão em
  `ta-inicio.css` e `Inicio.tsx`. A segunda tela que precisar de um deles move a peça para folha e componente comuns,
  em vez de copiar.
- **A barra nova não tem caminho.** Tela de detalhe (obra, medição, contratante) só entra na `CascaNova` depois de o
  caminho ganhar lugar nela, e o menu ainda repete as áreas antigas: a organização do menu é etapa à parte.

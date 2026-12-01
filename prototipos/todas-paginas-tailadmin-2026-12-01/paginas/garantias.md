# Garantias

## Hoje
Responde "a garantia de cada obra ativa cobre a execução?" (`DocumentosGarantias.tsx`, peças em
`documentosComum.tsx`). No alto: o contador "N a conferir" (âmbar) e a legenda (em dia, não cobre, sem registro). Um
painel por órgão, o maior primeiro ("Privados" à parte), com "N obras"; uma linha por obra com Apólice, Válida até,
Cobre a execução ("sim", "não, até dd/mm/aaaa", "—") e CNO ("registrado", "sem registro"); oito obras por painel e
"+N obras". Garantia vencida mostra "Último registro: data" sem cor. Sem ação de escrita; todos os perfis veem igual.

## Referência
`/data-tables` ("Data Table 3"): a caixa de tabela com fio entre colunas e o selo de situação na célula. Considerada
`/file-manager` ("Recent Files" com "View All"), mas a leitura por coluna (apólice, validade, cobre, CNO) pede o fio
entre colunas. Medidas em `referencias/ref-garantias-1440.txt` (a mesma página da Regularidade), imagem em
`referencias/ref-garantias-1440.png`.

## O protótipo
- Cartão "Garantias por órgão" com o selo "3 a conferir" e a legenda de pontos.
- Uma caixa de tabela por órgão (SINFRA com 9 obras mostra 8 e "+1 obra"; DNIT, SEDUC, SES), com a barra "SINFRA ·
  9 obras". Colunas de largura fixa, iguais em todas as caixas.
- Obra com link para `#obra`; apólice em texto (selo vermelho quando falta); validade, cobre e CNO em selo.

## Diferenças da referência
- A barra da caixa leva o nome do órgão e a contagem, no lugar de "Show 10 entries" e da busca.
- Sem paginação: o "+N obras" de hoje faz o papel dela.

## Para o dono decidir

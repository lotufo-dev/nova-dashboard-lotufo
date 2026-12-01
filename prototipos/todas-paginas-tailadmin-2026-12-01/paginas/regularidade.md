# Regularidade mensal

## Hoje
Responde "de quem falta a folha do DP?" (`DocumentosRegularidade.tsx`, peças em `documentosComum.tsx`). No alto: o
contador "N faltando", a legenda (anexada, aguardando o DP, faltando) e "Anexar PDF" (o mesmo das Certidões). O bloco
"Últimos seis meses": uma linha por empresa com folha (nome com link para a aba Regularidade da empresa, papel), seis
meses com o glifo da situação (o anexado abre o PDF; o mês antes do primeiro PDF da empresa é "—") e "última: mês,
dia/mês". Embaixo, "Não exigida: …" e "Novembro esperada a partir de 10/12". A diretoria vê sem Anexar.

## Referência
`/data-tables` ("Data Table 2"): cartão com título, caixa de tabela com borda e canto de 16, barra de 16/24 e
cabeçalho cinza com fio entre as colunas. O fio entre colunas é o que faz a matriz de meses se ler por coluna.
Considerada `/basic-tables` (sem fio entre colunas). Medidas em `referencias/ref-regularidade-1440.txt`, imagem em
`referencias/ref-regularidade-1440.png`.

## O protótipo
- Cartão "Últimos seis meses" com o selo "2 faltando" e "Anexar PDF".
- Na barra da caixa, a legenda com os três ícones (no lugar de "Show 10 entries").
- A matriz: Empresa (link para `#empresa?aba=regularidade`), jun/26 a nov/26 com o ícone (visto verde abre o PDF,
  relógio azul-claro, triângulo âmbar, "—"), Última.
- No pé da caixa (onde a referência tem a paginação), as duas linhas de hoje.

## Diferenças da referência
- Linhas de 65 px, não 69: sem a foto de 40 px; o nome leva o papel embaixo.
- Colunas de mês com recuo de 20 dos lados (a referência usa 24) para os seis meses caberem a 1024 px sem rolar.
- Sem ordenação por coluna nem busca: a página de hoje não tem.

## Para o dono decidir

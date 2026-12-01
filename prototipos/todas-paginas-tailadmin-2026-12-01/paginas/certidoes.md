# Certidões

## Hoje
Responde "o que vence antes do próximo protocolo?" (`DocumentosCertidoes.tsx`, `documentosComum.tsx`,
`documentosDados.ts`, `documentos.css`). No alto: o contador "N a renovar", a legenda (em dia, vence antes do próximo
protocolo, vencida) e "Anexar PDF" (o servidor decide se o PDF é certidão ou regularidade; abre a fila de leitura:
conferir e gravar, digitar o que não leu, recusada). "Renovar agora": uma linha por certidão (empresa, certidão,
validade com os dias, Emitir no site do órgão e Anexar). "Por empresa": uma linha por empresa com certidão exigida,
o papel (própria, consórcio, consorciada), as cinco certidões (Federal, FGTS, CNDT, Estadual, Municipal) e a Falência
onde exigida, cada uma com dias e data e o link para o PDF, e "ZIP das vigentes" (janela com a data). A diretoria vê
sem Anexar e sem Emitir; o ZIP é de todos. Nada depende do RM.

## Referência
`/file-manager`: o alto do cartão "All Media" (título e "Upload File", aqui "Anexar PDF") e a tabela "Recent Files"
(arquivo com ícone, colunas cinza, ações na ponta). É a página de documentos do TailAdmin. Considerada `/data-tables`
(usada em Regularidade e Garantias, onde há matriz com fio entre colunas). Medidas em
`referencias/ref-certidoes-1440.txt`, imagem em `referencias/ref-certidoes-1440.png`.

## O protótipo
- "Renovar agora" com o selo "5 a renovar" e "Anexar PDF" no alto; tabela Empresa (ícone de arquivo, link para
  `#empresa`, papel embaixo), Certidão, Válida até, Situação (selo: vencida, sem registro, em 5 dias) e Emitir e Anexar.
- "Por empresa" com a legenda de três pontos no lugar do "View All"; a matriz com selo (dias) e data embaixo em cada
  certidão, "—" na não exigida, e "ZIP das vigentes", que abre a janela pequena com a data e "Baixar ZIP".

## Diferenças da referência
- As linhas têm 61 px, não 57: a empresa leva o papel embaixo e os botões têm 36 px.
- Sem busca no alto (a página de hoje não tem) e sem os seis cartões de categoria do "All Media".
- A fila de leitura do "Anexar PDF" não está desenhada; na construção ela abre como lista entre o alto e a tabela
  "Renovar agora", com os mesmos botões de hoje.

## Para o dono decidir
- **Sem nada a renovar, o cartão "Renovar agora" some e leva o "Anexar PDF" junto.** Opções: o "Anexar PDF" passa para
  a linha do título da página (ao lado do caminho) sempre; ou o cartão fica com o alto e a frase "—". Recomendo a
  linha do título. Sem resposta, fica a linha do título.

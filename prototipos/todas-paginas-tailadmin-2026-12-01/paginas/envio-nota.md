# Envio da nota

## Hoje
O último passo da página da medição: mandar a nota ao órgão pelo e-mail de quem clica. Não há página própria: o
endereço antigo `/notas/envio/:id` (`AbrirEnvio.tsx`) só leva ao passo da medição. Dados de `/api/notas/a-enviar` e
`/api/notas/envio/{id}`. Arquivos: `EtapaEnvio.tsx` (o passo), `EnviarNota.tsx` (o envio aberto), `ComporEmail.tsx`
(o e-mail), funções de `NotasAEnviar.tsx` (a tela de lista dele está sem rota), `enviarNota.css`.

- Faixa do alto: "Tudo pronto para enviar" ou "Faltam N itens para enviar: …" (atenção), ou a trava da certidão
  vencida com o link para Documentos.
- Conferência das notas com o espelho, quando diverge (tabela campo a campo e avisos).
- Três cartões do que vai junto, cada um com "N de M": Notas fiscais (com valor e município), Certidões (validade de
  cada uma, por empresa no consórcio) e Documentos (regularidade e o resto, com "Anexar" no que falta).
- "E-mail ao órgão": uma linha por envio (SINFRA e Pref. VG: medição e reajuste juntos; MTPAR e SES: dois envios),
  com nota, valor, selo dos documentos e "Enviar a nota"; "Já enviei por fora". O motivo do bloqueio sob a linha.
- Envio aberto, sem carta (SINFRA, prefeituras): "O que vai no e-mail" (itens, "Juntar outra nota desta obra",
  "Separar", documentos complementares em PDF/.zip e link do OneDrive, o que falta) e "Para quem vai" (o e-mail como
  no Outlook: De, Para/Cc/Cco em etiquetas com sugestão e catálogo, Assunto, anexos, corpo, assinatura, descartar,
  "Enviar o e-mail"). Com carta (MTPAR, SES): Ofício (montar), Assinar a carta (baixar, anexar o assinado), Enviar ao
  protocolo.
- Justificativa obrigatória no reajuste sem apostilamento; aviso "ATENÇÃO" do que falta antes de enviar; liberação de
  envio preso. A diretoria vê o que vai no e-mail, sem ações.

## Referência
`/support-ticket-reply` (Ticket Reply): o cartão da conversa com cabeçalho e a caixa de resposta embaixo, e o cartão
"Ticket Details" ao lado. Os anexos são os de `/inbox-details` (caixa cinza com cartões de arquivo). Considerada
`/inbox-details` inteira (a coluna de pastas não tem uso aqui).
Medidas em `referencias/ref-envio-nota-1440.txt` e `referencias/ref-envio-nota-anexos-1440.txt`; fotos
`referencias/ref-envio-nota-1440.png` e `referencias/ref-envio-nota-anexos-1440.png`.

## O protótipo
- Página de detalhe: título com a obra e o caminho Medições › 12ª medição (`#medicao`) › Envio da nota.
- Faixa com "12ª medição e reajuste", o selo "Nota emitida", a competência e o órgão; "Já enviei por fora" à direita.
- Aviso "Falta 1 item para enviar" com o link para Regularidade mensal (o envio segue ativo).
- À esquerda, "E-mail ao órgão" (caso SINFRA, sem carta): no cabeçalho o envio, as notas e o valor, com "Juntar outra
  nota desta obra" (abre a escolha) e "Separar"; os cinco anexos em cartões; documentos complementares e o link do
  OneDrive; e o e-mail na caixa de resposta da referência: Para e Cc em etiquetas pelo papel (Gerência de Medições,
  Fiscal do contrato, Faturamento, Engenheiro da obra), Cco que abre, Assunto que cresce, corpo, assinatura, "De: sua
  conta Microsoft", lixeira e "Enviar o e-mail".
- À direita, "Envio" (os pares do "Ticket Details": envio, nota fiscal, valor, emitida em, selo dos documentos) e "O
  que vai junto" (Notas fiscais 2 de 2, Certidões 5 de 5 com a validade, Documentos 1 de 2 com "Anexar").
- 390 px: tudo em uma coluna, o e-mail antes dos detalhes.

## Diferenças da referência
- A caixa de resposta tem as linhas do e-mail (Para, Cc, Assunto) acima do texto; a referência é só o texto e o
  "Attach".
- O botão de envio é o azul cheio sempre ativo (a referência apaga o "Reply" vazio): o que falta não trava; só
  bloqueio do servidor apagaria o botão.
- Sem a navegação "4 of 120": na SINFRA é um envio só; nos órgãos com dois envios (MTPAR, SES) ela trocaria entre os
  dois.
- O que hoje aparece duas vezes (os três cartões do que vai junto e, dentro do envio aberto, a lista de itens) ficou
  uma vez só, no cartão "O que vai junto"; dentro do e-mail ficam os anexos.
- Não desenhados aqui, continuam como hoje: o caso com carta (Ofício, Assinar, Enviar ao protocolo), a conferência
  das notas com o espelho, a justificativa do reajuste, o aviso "ATENÇÃO" ao enviar, o catálogo de destinatários e a
  liberação de envio preso.
- Peças da página (prefixo `#pg-envio-nota`): `.env-anexos` (caixa de anexos), `.env-caixa` (o e-mail), `.env-chip`
  (destinatário), `.env-pares` (detalhes, o "Ticket Details"), `.env-junto` (o que vai junto).

## Para o dono decidir
- **Página própria ou passo da medição.** Hoje o envio é o último passo dentro da página da medição; o protótipo
  desenhou o conteúdo como página de detalhe (Medições › 12ª medição › Envio da nota), porque o e-mail com os anexos
  e o que vai junto não cabe bem dentro do cartão do passo. Opções: (a) página própria, aberta pelo passo "Envio da
  nota" da medição; (b) o mesmo conteúdo dentro do passo, com o lado ("Envio" e "O que vai junto") no lugar do Resumo
  e da Linha do tempo. Recomendo (a): o envio é o trabalho mais longo da medição e ganha a largura toda. Sem
  resposta, segue como passo da medição (b).

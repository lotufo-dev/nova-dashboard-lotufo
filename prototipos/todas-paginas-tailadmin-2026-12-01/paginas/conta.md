# Minha conta

## Hoje
Responde "quem sou no sistema e como acerto a minha senha e o meu envio de e-mail". Uma coluna, nesta ordem: Sua conta
(e-mail e perfil; "Últimos acessos" abre a tabela Data e hora, Origem, Navegador, Resultado, lida só ao abrir); Trocar
senha (senha atual, senha nova com mínimo de 10 caracteres, confirmação, cada uma com o olho e o erro embaixo);
Conta Microsoft (selo Conectada ou Não conectada; "Conectar minha conta Microsoft", "Pedir outro código" ou "Conectar de
novo"; o código e o endereço da Microsoft enquanto ela espera; avisos de código expirado, recusa ou servidor sem
Microsoft 365); Assinatura de e-mail (selo Cadastrada ou Não cadastrada; área de colar ou arrastar com a imagem;
"Onde achar a imagem"; "Trocar a imagem"/"Enviar a imagem da assinatura", "Enviar e-mail de teste", trava quando a
conta Microsoft não está conectada, e remover). Não depende do RM.
A diretoria vê só Sua conta e Trocar senha (não manda e-mail pela dashboard).
Origem: `frontend/src/MinhaConta.tsx`, `minhaConta.css`, `Acessos.tsx`.

## Referência
`/profile`: cartões empilhados (24 px de recuo, canto 16, título 18/600), os fatos com rótulo 14 cinza e valor 16/500
em grade de quatro, o botão contornado de 40 px no canto do cartão e o botão vermelho do "Danger Zone". É a página de
conta do TailAdmin e tem os mesmos blocos: dados, segurança, ação perigosa.
Considerada: `/ai-settings/account` (põe a conta dentro de um menu de seções, que aqui teria quatro itens de um
cartão cada).

## O protótipo
Visão do administrador, conta conectada e assinatura cadastrada.
- Sua conta: E-mail e Perfil; "Últimos acessos" no canto, que abre a tabela embaixo, encostada na moldura
  (captura `capturas/conta-acessos-1440.png`).
- Trocar senha: os três campos lado a lado a partir de 1024 px, com o olho dentro; "Trocar senha".
- Conta Microsoft: título, selo e "Conectar de novo" numa linha só.
- Assinatura de e-mail: a área de colar ou arrastar (a Dropzone, mais baixa) com a imagem; "Onde achar a imagem"
  fechado; "Trocar a imagem", "Enviar e-mail de teste" e "Remover a assinatura" (vermelho, à direita).

## Diferenças da referência
- Sem o cartão de fora com o título "Profile": o título da página já diz "Minha conta". Todos os cartões com recuo
  de 24 px e canto de 16 (na referência o primeiro tem 28 e 12).
- Sem avatar, nome e cargo no alto: a tela de hoje não mostra o nome.
- "Senha nova (mínimo de 10 caracteres)" virou rótulo "Senha nova" com o mínimo no placeholder; o erro de validação
  diz o resto na hora.
- A senha é um formulário aberto, como hoje, e não a linha "Change Password" com botão que abriria uma janela.
- Os estados que só aparecem às vezes (código da Microsoft, código expirado, recusa, servidor sem Microsoft 365, trava
  do e-mail de teste) não estão desenhados; usam o aviso do kit (`.aviso`) no lugar onde estão hoje.
- Peças próprias desta página (no CSS dela): cartão do Profile, botão contornado de 40 px, botão de perigo, fatos,
  campo de senha com o olho, área da assinatura, tabela de API Keys e selo de alerta.

- "Onde achar a imagem" (a pasta onde o Outlook guarda a imagem) ficou, fechada como hoje: pela regra do texto na
  tela é frase de apoio, mas não há link ou botão que a substitua, e tirá-la seria cortar função.

## Para o dono decidir
Nada.

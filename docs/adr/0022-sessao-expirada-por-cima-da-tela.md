# A sessão expirada abre uma janela por cima da tela, por um 401 único

Em 03/12/2026 o dono aprovou a tela Entrar com três decisões: a recusa repetida explica a trava (5 erros, 15 minutos), a
janela "Sessão expirada" entra por cima de qualquer tela sem perder o que foi digitado, e a sessão dura 12 horas. Antes,
cada tela tratava o 401 do seu jeito: a maioria mostrava "Sessão inválida ou expirada" como falha da tela, e as leituras
automáticas (o sino, as respostas do órgão) engoliam o erro; quem tinha digitado um espelho só descobria ao salvar, e o
F5 para entrar de novo jogava o rascunho fora.

Decidimos quatro coisas.

1. **Um 401 único, em `api.ts`.** Toda resposta 401 de `api`, `apiForm` e dos downloads avisa quem ouve
   (`ouvirSessaoExpirada`); o App ouve enquanto há usuário e abre a janela. Fora do aviso: `/api/auth/login` (ali 401 é
   senha recusada), `/api/auth/eu` (a pergunta "quem está logado?" da abertura, da conferência depois de entrar e da
   janela quando a aba volta ao foco) e `/api/auth/logout`. A tela que fez o pedido recebe uma frase geral, e não o texto
   do servidor: "Sessão expirada: nada foi salvo. Entre novamente e repita a ação." na gravação; "Sessão expirada: entre
   novamente para continuar." na leitura. Nada é reenviado sozinho.
2. **A janela fica por cima e não desmonta a página.** É a `.k-janela--presa` do kit num `<dialog>` com `showModal`
   (`SessaoExpirada.tsx`), dentro da raiz da moldura: não fecha com Esc, com clique fora nem com X. Dois 401 juntos (a
   tela e o sino) caem no mesmo estado do App: uma janela só. O e-mail vem travado; ao entrar, o CSRF novo é guardado
   (`setCsrf`) e a conferência em `/api/auth/eu` confirma a mesma pessoa.
3. **Outra aba resolve pelo servidor.** Quando a aba volta ao foco com a janela aberta, ela pergunta `/api/auth/eu`: a
   mesma pessoa fecha a janela (com o CSRF da sessão nova); outra pessoa recarrega a página. Nada fica guardado no
   navegador. A aba que não tinha a janela aberta descobre a sessão nova no primeiro envio: o cookie já é o da sessão
   nova, o token ainda é o velho, e o servidor responde 403 "CSRF token ausente ou inválido". `api.ts` trata esse 403
   do mesmo jeito: pergunta `/api/auth/eu`, guarda o token novo se for a mesma pessoa e devolve "A sessão foi renovada
   em outra aba: nada foi salvo. Repita a ação." (nada é reenviado sozinho); se for outra pessoa, recarrega.
   **Outra pessoa recarrega no mesmo endereço, já com a sessão dela**, e não cai no Entrar vazio que o protótipo
   desenha: o cookie do navegador é um só para as abas, então a sessão desta aba já é a da outra pessoa; mostrar o
   Entrar vazio pediria a ela uma senha para uma sessão que já está aberta, e "Entrar com outra conta" derrubaria a
   sessão dela na outra aba. Recarregar descarta a página de quem saiu (o rascunho dela não pode ser salvo na conta de
   outra pessoa) e abre o mesmo endereço com o perfil de quem está logado, que é o que o servidor vai aceitar.
   Um 401 que já estava no ar quando a pessoa entrou de novo não reabre a janela: cada pedido guarda a geração da
   sessão em que saiu (soma a cada CSRF novo) e só avisa se ela não mudou.
4. **"Entrar com outra conta" vai à tela Entrar no mesmo endereço**, sem recarregar: o App solta o usuário e mostra o
   Entrar; a página sai, e o rascunho, se havia, a janela já perguntou com a confirmação de hoje (`confirmarSaida`).
   Depois de entrar, o endereço continua valendo, como no link aberto sem sessão.

A tela Entrar e a janela usam o mesmo formulário (`entrarComum.tsx`): a linha de situação com o lugar reservado entre a
Senha e o botão, o limite do computador com os minutos do `Retry-After` descendo sozinhos, o servidor sem resposta em
âmbar, "o navegador não guardou a sessão" quando o login aceita e o cookie não volta, e a espera com o aviso de demora
aos 5 s e a desistência aos 15 s.

## Opções consideradas

- **Recarregar a página no 401** (o que o F5 fazia): perde o que foi digitado, que é o que o dono pediu para guardar.
- **Cada tela tratar o seu 401**: repetia o tratamento em dezenas de telas, e as leituras automáticas continuariam
  caladas.
- **Aviso por botão ("o boletim ainda não foi registrado")**, como o protótipo desenha: pede que cada ato saiba o
  próprio botão. Ficou a frase geral; o aviso por botão está em `docs/backlog.md`.

## Consequências

- O 401 muda o comportamento de todas as telas; os testes delas substituem `api` e não passam pelo aviso, então o App é
  testado com `avisarSessaoExpirada`, e o aviso em si em `api.test.ts`.
- Rota nova que responda 401 por outro motivo que não a sessão abriria a janela: precisa entrar na lista de exceções
  de `api.ts`.
- Depois que a sessão volta, só o sino lê de novo na hora (`EVENTO_SESSAO_VOLTOU`); a leitura que falhou na página fica
  com a falha até a pessoa pedir de novo (`docs/backlog.md`).
- Na abertura, só o 401 de `/api/auth/eu` leva à tela Entrar. Sem resposta, com erro do servidor ou passados 15 s, a tela
  diz o motivo e tenta de novo sozinha a cada 5 s (`SemServidor.tsx`): pedir a senha a quem já está logado troca a sessão, e
  a outra aba recusa o que ele estava salvando.

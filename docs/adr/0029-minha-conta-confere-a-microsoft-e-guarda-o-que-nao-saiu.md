# Minha conta confere a conta Microsoft ao abrir e o sistema guarda o e-mail que não saiu

Em 03/12/2026 o dono aprovou o protótipo de Minha conta no kit (`prototipos/conta/final-kit`, oito decisões em
`DECISOES-DO-DONO.md`). Até então, a conta Microsoft só aparecia como problema quando um envio falhava. A pessoa
descobria depois, e o e-mail que não tinha saído não ficava registrado em lugar nenhum.

Decidimos seis coisas.

1. **A tela pergunta à Microsoft ao abrir** (decisão 1): `POST /api/correio/conferir` renova o token com teto de
   tempo e devolve `ok`, `reconectar`, `sem_resposta`, `nao_conectada` ou `indisponivel`, mais o endereço que envia.
   A conta conectada que não é a do login acende a atenção, sem diferenciar maiúsculas (decisão 2). Sem resposta da
   Microsoft, a linha diz "Não conferida" e oferece conferir de novo; nada se grava.
2. **A recusa fica guardada** (migração 108, `conta_microsoft_recusas`): quando a Microsoft responde `invalid_grant`
   ou pede a pessoa de novo (`interaction_required`, `login_required`, `consent_required`; emenda de 26/12/2026),
   num envio ou na conferência, grava-se a data da primeira recusa ("Interrompido em"). A linha sai quando a conta
   volta a funcionar: um envio que sai, a conferência boa ou uma conexão nova.
3. **O e-mail que com certeza não saiu fica guardado** (`envios_falhos`): um por objeto (tipo e chave). O envio
   incerto não entra, porque ele segura a reserva e tem aviso próprio. O mesmo objeto que sai depois resolve a linha.
   Na cobrança de certidões, a rodada que sai resolve as anteriores, porque cobra a lista do dia inteira; a rodada do
   dia útil sem nada a cobrar também as resolve. A falha do que já se resolveu por outro caminho (protocolo por fora ou
   à mão, pedido do órgão já atendido) deixa de aparecer. Nada é
   reenviado sozinho: o sino (e, para a administração, Administração › Envios) leva a cada um. Nenhum token ou segredo
   é gravado. `falhas_envio.situacao` é a leitura única para o avatar, o sino, Minha conta e a Início.
4. **O avatar do topo acende** (decisão 5): vermelho com "Precisa reconectar", amarelo com "Não conectada". A
   diretoria, que não envia, fica sem ponto. Quem é o remetente da cobrança automática de certidões lê a nota de que
   ela fica suspensa enquanto a conta não volta (decisão 3).
5. **No 5º erro da senha atual, a troca de senha diz só "Conta temporariamente suspensa."** (decisão 6). O
   `/api/auth/senha` devolve o código `conta_suspensa`. A trava é a mesma do login (5 erros, 15 minutos), e a sessão
   aberta continua.
6. **Os últimos acessos mostram "Local"**: "Escritório" ou "Fora do escritório" (decisão 7), pelas faixas de
   endereço da chave `rede_escritorio` do cadastro geral ou da variável `DASH_REDE_ESCRITORIO`. O endereço completo
   continua só para a administração. O motivo da entrada recusada fica na Auditoria (decisão 8).

## Consequências

- A conferência ao abrir faz uma chamada à Microsoft por visita, só para quem envia. Ela não custa nada por uso
  (Microsoft 365 já pago).
- Um envio que falhou por recusa não volta sozinho. Quem reconecta é levado ao sino para reenviar.
- A ligação da conta fica na Auditoria, com quem ligou e o endereço, e Administração › Usuários mostra o endereço quando
  ele não é o do login e avisa quando é o login de outra pessoa. Aceitar conta diferente do login continua valendo.

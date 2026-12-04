# As 14 telas aprovadas: andamento

Plano e estado da passagem das 14 telas aprovadas pelo dono em 03/12/2026 para o sistema. A moldura (menu, sino,
busca) já entrou pelo PR 928 (`docs/adr/0021`). Sem deploy até as 14 estarem na `master` (decisão do dono, "esperar as
telas"); o deploy é um só, pedido por ele.

Quem coordena é uma sessão orquestradora; quem implementa são agentes em paralelo, um por frente, cada um num
worktree com ramo próprio cortado de `origin/master` e PR próprio. Este arquivo é o ponto de retomada se a sessão
mudar.

## Referência

- Protótipo aprovado de cada tela: `prototipos/<id>/final-kit/`, com `DECISOES-DO-DONO.md` e `PENDENCIAS.md`, na pasta
  de rascunhos do dono, FORA do repositório (só leitura). Regras comuns: `kit/PEDIDOS-COMUNS-APLICAR.md` (partes A, B e
  C), `DECISOES-GERAIS.md`, vocabulário em `kit/vocabulario-v2.md`.
- Os dados dos protótipos são inventados e não entram no repositório; a resposta simulada da prova das telas usa dado
  fictício próprio (`cadastro-exemplo/`), não o do protótipo.

## Plano (aprovado pelo dono em 04/12/2026)

Palavras do dono: "Aprovo o plano e deixo você fazer tudo sozinho." Vale para subir os ramos, abrir os PRs e
juntar cada um na `master` quando os quatro checks estiverem verdes e as revisões feitas, sem novo pedido. O deploy
continua dependendo de pedido dele.

Ordem pensada para que quem mexe na mesma peça não rode ao mesmo tempo, ou fique no mesmo agente.

### Onda 0: fundação (2 agentes, cerca de 1h30)

| Frente | O que faz | Dinheiro, envio ou banco |
|---|---|---|
| 0a. Peças do kit em React e janela do anexo | Componentes comuns que as 14 telas usam (janela `<dialog>`, dica, ficha de filtro, mensagem flutuante com Desfazer, selo com o tom Ação, cabeçalho de página com abas, cartão de número, tabela base) e a janela do anexo de certidões como peça própria, com "Corrigir" e a correção manual gravada pelo servidor | Não toca dinheiro; a correção manual muda a validade da certidão (`docs/adr/0002`): segunda revisão |
| 0b. Entrar | Tela nova de entrada, recusa que explica a trava, janela "Sessão expirada" por cima de qualquer tela; tratamento único do 401 em `api.ts` | Não; autenticação: revisão independente |

Vai antes porque o 401 único e as peças comuns mexem no que todas as outras usam.

### Onda 1 (5 agentes, cerca de 3 h)

| Frente | O que muda | Servidor | Dinheiro, envio ou banco |
|---|---|---|---|
| 1a. Medições e Nova medição | Lista em três vistas (Fila, Mês, 12 meses; saem o Quadro e o Resumo das medições, com redirecionamento); Nova medição no kit | Rota única medição + envio por fora; `/api/medicoes/mes` em valor cheio; SIGA na linha do órgão; "Anexar PDF da nota" aos 7 dias úteis | Sim, dinheiro |
| 1b. Medição (página) | Página da medição inteira no kit, passo a passo, com a janela do anexo dentro dela | "Dar baixa" (colunas novas); Desfazer 15 s da planilha e do espelho; `#boletim` abre o formulário | Sim, os três (migração da baixa) |
| 2. SIGA e Processo | Lista nova; página do Processo em `/siga/processos/:id` (o `?processo=` redireciona) | Detalhe do processo, movimentações novas da última leitura, medições abertas com competência; filtros `?contratante=` e `?obra=` | Não |
| 3. Financeiro | Uma página com abas Em aberto e Fechamento; todo "atraso" sai | "Em aberto" com uma conta só (função única, ADR nova); filtro por obra; nota a nota das anteriores a 2025; CSV | Sim, dinheiro |
| 4. Administração | Abas Monitoramento, Conferência com o RM, Usuários, Auditoria, Cadastro e Envios (nova) | Situação de cada serviço numa função só (cartão, aba, sino, Início); `/api/admin/envios`; filtros da auditoria; arquivar a fila antiga | Sim, os três (duas migrações) |

### Onda 2 (5 agentes, cerca de 2h30)

| Frente | O que muda | Servidor | Dinheiro, envio ou banco |
|---|---|---|---|
| 6. Obras e Obra | Lista numa tabela agrupada por contratante (saem as quatro vistas e a página do contratante, com redirecionamento); obra em três abas com a lateral | Carta "enviada fora do sistema"; "Registrar resposta" no pedido de prorrogação; "quem age" em cada aviso; Em aberto pela conta do Financeiro; sai "Publicar versão do cronograma" | Sim, os três (migração dos pleitos) |
| 7. Licitações | Fontes sai (vai para a Administração); Triagem, Favoritas, Todas e Resultados no kit | Comando da análise sem gravar e gravação separada, com Desfazer; motivo livre do descarte; nome e link da ferramenta de análise por configuração | Banco (uma migração) |
| 8. Minha conta | Cartões "E-mail pelo sistema" e "Acesso ao sistema"; senha em janela | Conferir a conta Microsoft ao abrir e guardar "precisa reconectar"; guardar os envios que falharam (alimenta o sino e a Início); coluna Local por configuração | Envio e banco |
| 5. Documentos | Certidões, Regularidade e Garantias no kit; empresa vira filtro; certidões das consorciadas | ZIP de várias empresas; apólice e CNO; última cobrança | Não; segunda revisão pela validade da certidão |
| 9. Acabamento da moldura | Foco do menu da conta e da gaveta; busca sem ruído por CNPJ; `Caminho` com as áreas novas | Nota da busca pelo índice | Não |

Documentos foi da onda 1 para a 2 em 04/12, quando a Medições virou dois agentes (a lista e a página colidem pouco e a
página sozinha é a maior frente); a janela do anexo, que era o que a Documentos dava às outras, já sai na onda 0.

Depois da Administração (Licitações usa a janela das fontes que vai para lá; Minha conta divide `Acessos.tsx`).

### Onda 3 (2 agentes, cerca de 2 h)

| Frente | O que muda | Servidor | Dinheiro, envio ou banco |
|---|---|---|---|
| 10. Início | Lista de trabalho: três números, Ações pendentes, Aguardando terceiros, Vencimentos, faixas | Rota única da Início; Protocolado pela conta do Financeiro; consome o que as ondas anteriores construíram (Desfazer, anexo, situação dos serviços, processo sem medição, resposta da prorrogação, falhas de envio) | Sim, dinheiro |
| 11. Limpeza final | CSS morto da casca antiga em `tokens.css`; `docs/backlog.md` com o que ficou | Não | Não |

A Início é a última porque junta o que as outras telas constroem.

## Lacunas (o protótipo mostra, o sistema ainda não faz)

Construídas dentro da frente, sem perguntar: tudo o que está nas colunas "Servidor" acima.

Ficam fora agora e vão para `docs/backlog.md`:

- Boletim da MT-PAR gerado no modelo do órgão (precisa do modelo no cadastro privado): issue própria.
- Meio "SIGA" no registro do boletim: grava "outro" com "SIGA" (a tabela de eventos não se altera sem reconstrução).
- Desfazer de 15 s da nota registrada por fora (desfaz um protocolo): entram agora o da planilha e o do espelho.
- Tipo do documento juntado no SIGA (o dono já tinha adiado).
- Entrega do e-mail (entregue ou devolvido) na aba Envios: o sistema não recebe esse dado.
- Período dos "últimos 12 meses" em Licitações › Resultados: depende do radar mandar.
- Aviso "ato não concluído" junto do botão que levou o 401: entra um texto geral.

Seguem o protótipo aprovado onde ele diverge de texto anterior do repositório: aviso de página sem permissão "Essa
página não está liberada para o seu perfil." também na Administração e nas Licitações (o `docs/adr/0021` dizia
"Acesso restrito à Administração."); certidão vencida passa no envio por fora com justificativa (ajuste no
`docs/adr/0002`).

## Regras de cada frente

- Ramo próprio de `origin/master`, PR próprio, testes ao lado dos existentes, prova ponta a ponta, revisão do código
  por agente que não escreveu, e segunda revisão independente marcada no corpo do PR antes da CI quando toca dinheiro,
  envio ou banco. Quatro checks verdes (`backend`, `frontend`, `ponta-a-ponta`, `vazamento`), fila de merge.
- Migração com o próximo número livre na hora do merge (renumerar se outra frente entrou antes).
- Comparação com o protótipo por foto lado a lado nos três perfis (engenharia, administração, diretoria), a 1440 e
  390 px; textos pelo vocabulário aprovado.
- Nada de dado real, nome de pessoa ou nome do dono; nada vai para a produção.

## Estado das frentes

| Frente | Onda | Ramo | PR | Estado |
|---|---|---|---|---|
| 0a Peças do kit e janela do anexo | 0 | `claude/telas-kit-react` | 930 | na `master` |
| 0b Entrar | 0 | `claude/telas-entrar` | 929 | na `master` |
| 1a Medições e Nova medição | 1 | `claude/telas-medicoes` | 934 | na `master` |
| 1b Medição (página) | 1 | `claude/telas-medicao` | 935 | na `master` (migração 105) |
| 2 SIGA e Processo | 1 | `claude/telas-siga-processo` | 931 | na `master` |
| 3 Financeiro | 1 | `claude/telas-financeiro` | 932 | na `master` |
| 4 Administração | 1 | `claude/telas-administracao` | 933 | na `master` (migrações 103 e 104) |
| 5 Documentos | 2 | `claude/telas-documentos` | | em construção |
| 6 Obras e Obra | 2 | `claude/telas-obras` | | em construção (migração 106) |
| 7 Licitações | 2 | `claude/telas-licitacoes` | | em construção (migração 107) |
| 8 Minha conta | 2 | `claude/telas-conta` | | em construção (migração 108) |
| 9 Acabamento da moldura | 2 | `claude/telas-acabamento` | | em construção |
| 10 Início | 3 | | | não iniciada |
| 11 Limpeza final | 3 | | | não iniciada |

O "Registrar boletim desta medição" da página do Processo passa a abrir o formulário do boletim (`#boletim`) num PR à
parte, depois da 1b.

## Pendências com o dono

- Licitações: nome e link da ferramenta de análise (pendência 14 do protótipo). Decidido em 04/12: fica genérico
  ("Comando para a sessão de análise"), sem nome nem link; a configuração aceita os dois se o dono quiser depois.
- "Retirar baixa" da medição (rota da administração, auditada): proposta de issue.

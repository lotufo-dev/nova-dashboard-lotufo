# A Administração lê a situação de cada serviço de uma regra só, no servidor

Em 03/12/2026 o dono aprovou o protótipo da Administração no kit: Monitoramento (o antigo Saúde), Conferência com o
RM (a antiga Reconciliação), Usuários, Auditoria, Cadastro (as antigas Pendências) e uma aba nova, Envios. Até então a
situação de cada serviço (em dia, atenção, falha) era calculada em três lugares: no `Admin.tsx`, para o cartão; no
`sino.py`, para o sino; e no `/api/health`, para o watchdog. Cada um tinha a sua régua, e o sino podia acusar o que o
cartão dava como em dia.

Decidimos seis coisas.

1. **Uma função só diz a situação de cada serviço**: `monitoramento.situacao(conn)`, no servidor. Ela devolve os oito
   serviços (RM, SIGA, radar, backup, cópia externa, cópia de segurança por e-mail, e-mails automáticos e segurança),
   cada um com nível (`ok`, `atencao`, `falha`, `neutro`, `erro`), selo, tom, a âncora do cartão e o que o cartão
   precisa. O cartão, a faixa do alto, a contagem da aba e o sino (`monitoramento.itens_do_sino`, só o que está em falha)
   leem dela; a Início
   vai ler dela também. Um serviço cuja leitura quebra vira `erro` ("Não foi possível conferir") sem derrubar os
   outros. Entram no sino os três cartões que marcam falha e o sino antigo deixava de fora: a fonte do radar com
   problema, a Cópia externa e o alerta crítico de segurança (decisão do dono de 03/12/2026 à noite, "Sim, os três",
   item 18 das decisões do protótipo). Na Segurança, a cadeia quebrada, os críticos e a contagem saem da lista inteira
   de alertas; o corte em 20 vale só para a lista que o cartão mostra. `GET /api/admin/monitoramento` é a rota da tela; `/api/admin/saude` e `/api/admin/backup` ficaram para quem
   ainda os chama (o watchdog lê o `/api/health`).
2. **O responsável técnico vem do cadastro** (`geral.yaml`, chave `responsavel_tecnico: {nome, email}`, validada em
   `cadastro_arquivos.py`). A tela escreve "Avise o responsável técnico, <nome> (<e-mail>)" onde o problema é de
   infraestrutura (disco, destino externo, cadeia da auditoria); sem a chave, a frase sai sem o nome. Nenhum nome de
   pessoa fica no código.
3. **A fila antiga da detecção tem uma leitura, e só uma** (`conferencia_rm.py`). As tabelas `arquivo_` ficam como
   estão (`.claude/rules/banco.md`), mas o grupo "Detectadas a conferir" mostra as linhas pendentes de
   `arquivo_sugestoes` até o dono arquivar a fila de uma vez. Arquivar não mexe na tabela antiga: grava a linha da
   tabela nova `fila_antiga_arquivada` (migração 103: quando, quem, quantas medições e notas) e um evento na
   auditoria, e o grupo some. A trava `test_travas_repositorio` aceita esse arquivo e nenhum outro.
4. **A sentinela diz quando verificou pela última vez** (migração 104, tabela de uma linha `sentinela_verificacao`,
   fora da `sentinela_ponto`, que tem gatilhos). Mais de 15 minutos sem verificação, num ambiente em que ela roda, põe
   o cartão Segurança em atenção. Sem nenhuma verificação gravada (logo depois do deploy), os 15 minutos contam da
   subida do servidor. Os 15 minutos são a escolha da sessão do protótipo (três rodadas de 5 minutos perdidas), ainda
   sem a palavra do dono.
5. **"Cópia do dono" passa a "Cópia de segurança por e-mail"** em tudo o que a pessoa lê: cartão, botões, janela de
   liberar envio, tipo do envio, assunto e corpo do e-mail, runbook. Os nomes de código (`copia_dono`,
   `/api/admin/copia-dono`, `copia_dono_envios`) ficaram, para a mudança não tocar a reserva nem a migração do envio.
   A "Cópia externa" (a cópia noturna do servidor) não muda de nome. A janela de liberar uma parte presa mostra os
   dois assuntos a procurar nos Enviados, o novo e o antigo ("cópia cifrada de…"), porque a parte de uma rodada de
   antes da troca saiu com o antigo.
6. **Envios é a lista de tudo o que saiu em nome da empresa** (`GET /api/admin/envios`, `registro_envios.py`): os
   e-mails do sistema (`envios`, com anexos e medições), a cobrança de certidões (uma linha por rodada), os alertas de
   segurança, a cópia de segurança por e-mail (as partes juntas), os envios externos registrados (as colunas
   `envio_externo_*` e os registros de planilha e assinados) e o e-mail retido que a pessoa achou nos Enviados
   (`envio.encerrar`). Os últimos 30 dias por padrão. O e-mail de teste
   redirecionado (`DASH_EMAIL_TESTE`) leva "teste, foi para <endereço>", lido da auditoria `correio.envio`, para não
   parecer que foi ao destinatário real.

## Opções consideradas

- **Manter a conta na tela**: a Início e o sino precisariam repetir a régua, e o que já divergia continuaria
  divergindo.
- **Ler a fila antiga reconstruindo `sugestoes`**: mudaria tabela de histórico, que a regra do banco deixa como está.
- **Trocar também os nomes de código da cópia**: renomear tabela e rota de envio exige migração e segunda revisão
  sem mudar nada do que a pessoa vê.

## Consequências

- A Início, quando ganhar as faixas dos serviços, chama `monitoramento.situacao` em vez de calcular.
- Mudança de régua de um serviço (o atraso do SIGA, os 8 dias da cópia) é mudança em `monitoramento.py`, com teste
  ao lado, e vale ao mesmo tempo no cartão, na faixa, na aba e no sino.
- A página recusada da Administração (perfil que não é admin) diz a frase das outras páginas e, nas abas Envios e
  Conferência, onde ver aquilo na página da medição (`docs/adr/0021`, item 4).
- **Ficaram para depois**, em `docs/backlog.md`: a entrega do e-mail (entregue ou devolvido), "leitura do SIGA pedida
  e não chegou", os itens do sino que dependem de guardar a falha, e o selo de nota ambígua com as candidatas na
  Conferência.

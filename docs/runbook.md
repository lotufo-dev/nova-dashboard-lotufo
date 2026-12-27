# Runbook — Dashboard Lotufo

## Onde as coisas ficam
- Código: este repositório (branch de produção = `master`). O servidor de **dev** usa `backend\dados\dashboard.db` (só com `DASH_DEV=1`); fora de dev `DASH_DB_PATH` é obrigatória e o servidor não sobe sem ela.
- Árvore de **produção** (`-Raiz` de `scripts\rodar_producao.ps1`, padrão `C:\DashboardLotufo`), ACL restrita a SYSTEM + Administradores:
  - Banco: `C:\DashboardLotufo\dados\dashboard.db` (+ `-wal`/`-shm`).
  - Snapshots locais: `C:\DashboardLotufo\dados\backups\dashboard-AAAAMMDD-HHMMSS.db` — um no boot e um por hora, 48 mais recentes. Cada snapshot passa por ensaio de restauração (abre e roda `integrity_check`) antes de valer. Banco sem nenhum usuário, ou com menos da metade do tamanho da última cópia, não entra na rotação nem vai para a pasta externa: as cópias anteriores ficam, o cartão Backup marca Falha com o motivo e, no caso do banco menor, a cópia dele fica à parte em `dashboard-MENOR-QUE-A-ANTERIOR.db`, trocada a cada hora. Se o tamanho menor estiver certo (voltou-se a uma cópia bem mais antiga, por exemplo), mova as `dashboard-AAAAMMDD-HHMMSS.db` maiores para outra pasta, aqui e na pasta externa (lá, com o `.sha256` de cada uma), e a rotina segue na hora seguinte.
  - Arquivos no backup (issues #55 e #441): as pastas de `dados` que o sistema grava (`notas`, `espelhos`, `modelos`, `evidencias`, `certidoes`, `regularidades`, `protocolos`, `pleitos`, `curvas`, `planilhas`, `frc`, `boletins`, `anexos`, `assinaturas` e `assinados`; a lista é `PASTAS_ARQUIVOS` em `backend/app/backup.py`) são copiadas por uma tarefa própria do servidor, separada da do snapshot: ela começa logo depois de cada snapshot (ou de hora em hora, se o snapshot falhar), copia primeiro para `dados\backups\arquivos\<pasta>\` e depois, havendo `-BackupExterno`, para `<pasta externa>\arquivos\<pasta>\`. Cópia lenta ou pendurada (disco travado, antivírus, compartilhamento sem resposta) não para os snapshots; se uma passada passar de 2 horas, o health acusa "a cópia está rodando há N horas sem terminar" (calculado na hora da consulta), e se a tarefa morrer o health acusa e o servidor a sobe de novo na hora seguinte. Coerência: um snapshot só tem os arquivos que cita no backup quando a passada seguinte a ele termina (normalmente minutos; a cópia externa diária do banco também não espera a dos arquivos). A primeira passada em produção leva o acervo inteiro; as seguintes, só o que falta (mesmo nome e tamanho conta como presente), e uma vez por dia o destino é relido inteiro pelo sha256 e o arquivo estragado é trocado (o arquivo que falhar é conferido de novo na passada seguinte, sem reler o resto). Os nomes são o sha256 do conteúdo: cada cópia é conferida pelo hash, arquivo cujo conteúdo não confere com o nome fica de fora (o erro mostra a pasta, a quantidade e o motivo; o nome de cada um fica em `logs\dashboard.log`). Arquivo pelo sha256 que está no backup e não está mais em `dados` também é erro da passada ("N arquivo(s) de <pasta> estão no backup e sumiram dos dados"), mesmo com a pasta recriada vazia: o sistema não apaga esses arquivos, então é disco ou pasta perdidos. Se não dá para ler a pasta do backup (acesso negado no compartilhamento, por exemplo), a passada também falha ("não foi possível ler o backup de <pasta> (motivo)") e o aviso anterior não some (#479). Exceção conhecida: uma evidência `.eml` que o sistema tirou porque o registro de um envio por fora ou de uma planilha falhou, e que o backup copiou no meio, também cai aqui. Para resolver com o servidor no ar, sem o passo 5 da restauração: achar o nome do arquivo em `logs\dashboard.log` (linha "arquivo(s) de evidencias estao no backup e nao nos dados") e copiar só ele de `dados\backups\arquivos\evidencias\` para `dados\evidencias\` (`Copy-Item`, sem sobrescrever nada); a passada seguinte limpa o aviso. O passo 5 (`restaurar_arquivos`) fica só para a restauração com o servidor parado: ele relê o acervo inteiro e reconcilia as assinaturas, o que no meio de uma gravação pode isolar a assinatura nova. No backup nada é apagado, então uma cópia de cada arquivo serve a todos os snapshots e o espaço ocupado é o das próprias pastas, não 48 vezes isso. As assinaturas (`assinaturas\usuario-<id>`, o único nome que não é o sha256) vão ao backup no nome ativo e, ao lado, cada versão pelo sha256 (`usuario-<id>.<sha256>`), que nunca é trocada. O health mostra `ultima_copia_arquivos`/`_erro` (local) e `ultima_copia_externa_arquivos`/`_erro` (fora); a tela Administração › Monitoramento mostra as duas. As mensagens ali não trazem caminho do servidor; o detalhe fica em `logs\dashboard.log`. A cópia em andamento fica num `<arquivo>.<pid>-<thread>-<aleatório>.tmp` aberto até ser conferida; sobra de cópia interrompida com mais de 1 hora é apagada na passada seguinte (a ativa, aberta, o Windows não deixa apagar). Cuidado conhecido: no Windows, se alguém regravar um arquivo que já estava estragado no exato instante em que o backup o lê para conferir, a gravação pode recusar com "acesso negado"; basta repetir a ação.
  - Cópia externa (`-BackupExterno`, outro volume ou compartilhamento): uma por dia, com `.sha256` ao lado conferido relendo o destino. Retenção em camadas: 7 diárias, 5 semanais, 12 mensais. Antes de copiar, o banco é comparado com a cópia mais nova que está fora: vazio, ou com menos da metade do tamanho dela, não é copiado e o cartão Cópia externa marca Falha com o motivo. Essa conferência só segura o banco vazio ou pequeno: um servidor em preparo com uma cópia do banco de produção passa por ela. Como a pasta recebe uma cópia por dia, de quem copiar primeiro, ele tomaria o lugar das cópias da produção. Por isso a máquina em preparo não leva `-BackupExterno` antes do corte. Se este servidor passar 26 horas sem levar uma cópia do banco para fora, mesmo sem erro, o cartão marca "Atrasada" e o sino avisa: procurar outra máquina ligada com `-BackupExterno` na mesma pasta, ou uma cópia presa na rede. Depois de religar o servidor, as 26 horas contam da subida. Se o snapshot da hora falhar e a cópia de fora do dia ainda não tiver saído, o cartão Cópia externa também marca Falha. **A tarefa roda como SYSTEM**, que chega à rede como a conta de computador (`<servidor>$`): o compartilhamento precisa dar gravação a essa conta (no servidor de arquivos, permissão de compartilhamento e NTFS para `<servidor>$`). Enquanto não tiver, o health mostra `ultima_copia_externa_erro` com "Acesso negado" e os snapshots ficam só no disco local.
  - Logs: `C:\DashboardLotufo\logs\dashboard.log` (app + uvicorn), rotação à meia-noite, 30 dias. O arquivo do dia tem teto de 100 MB: cheio, grava um aviso e até a meia-noite só recebe aviso e erro, até 200 MB. O endereço de cada pedido é cortado em 500 caracteres e o método, em 20.
  - Diário da subida (issue #1008): o `rodar_producao.ps1` anota em `C:\DashboardLotufo\logs\subida.log` a hora de cada passo demorado (início, endurecimento de `dados`, `backups` e `logs`, início do uvicorn e saída dele), com o pid e os segundos desde o início. Se a porta não abrir depois de um boot, a última linha diz onde a subida parou.
  - Tempo das rotas (issue #1008): cada pedido a `/api/` grava `rota <método> <molde da rota> <status> <ms> ms` (logger `app.tempo_rotas`; o tempo vai até a resposta começar). O resumo, as mais lentas primeiro: `cd C:\DashboardLotufo\app\backend; .venv\Scripts\python -m app.tempo_rotas C:\DashboardLotufo\logs\dashboard.log*`.
  - PDFs de certidão: `dados\certidoes\<sha256>.pdf`.
- TLS (issue #425): `C:\DashboardLotufo\segredos\tls\cert.pem` e `chave.pem`, fora do clone e com a ACL de `segredos` (gerados por `scripts\gerar_certificado.ps1`, 5 anos; seção "HTTP ou HTTPS").

## Primeira subida (migrar o banco de dev para a árvore de produção)
Uma vez só, como administrador, com o servidor de dev e qualquer uvicorn parados:
1. `New-Item -ItemType Directory -Force C:\DashboardLotufo\dados`
2. Copiar `backend\dados\dashboard.db` (e `-wal`/`-shm`, se existirem) para `C:\DashboardLotufo\dados\`.
3. `scripts\rodar_producao.ps1 -BackupExterno <pasta externa>` — o script recusa subir se o banco de produção não existir e o de dev existir.
4. Conferir `scripts\saude_local.ps1 -Porta <porta>` (seção "HTTP ou HTTPS"): `banco: ok` e `backup.ultimo_snapshot` preenchido em até um minuto.

## Subir e derrubar
- **Valores locais ficam fora do repositório**, que é público: o nome do servidor, o endereço e a porta da API do RM, o nome das
  tarefas agendadas e o nome do serviço do RM não aparecem aqui. Neste documento são `<servidor>`, `<servidor-rm>`, `<porta-da-api>`,
  `<tarefa>` e `<tarefa-do-watchdog>`. Os valores reais vêm de variável de ambiente (`DASH_SERVIDOR`, `DASH_RM_ENDERECO`) ou de arquivo
  local em `C:\DashboardLotufo\segredos` (`rm-endereco.txt`); ver `scripts\rodar_producao.ps1`.
  O nome real das tarefas sai de `schtasks /Query /FO CSV | Select-String Dashboard` (pelo `schtasks.exe`, não pelos cmdlets `*-ScheduledTask`: ver "Agendador sem CIM" abaixo).
- **Produção roda de um diretório PINADO** (mitigação [16], 2026-09-10): a tarefa agendada executa `C:\DashboardLotufo\app\scripts\rodar_producao.ps1` — um **clone git dedicado** (HEAD destacado num commit), com seu próprio `backend\.venv` e `frontend\dist`. O tree de dev (`C:\Users\...\Nova Dashboard Lotufo`) é **só para desenvolver**; editar/trocar branch lá NÃO muda a produção, e um reboot no meio de uma edição também não. Os dados (banco/logs/backups) ficam em `-Raiz` (`C:\DashboardLotufo`), fora do código.
- **Deploy** (após commit+push no dev): `scripts\deploy.ps1 [-Ref origin/master] [-SemFrontend] [-Porta 8080]` (elevado; sem `-Porta`, usa a porta registrada na tarefa agendada, e com `-Porta` diferente dela aborta antes do checkout) — pausa o watchdog, atualiza o diretório pinado (git checkout + `requirements.lock` + build), reinicia, confere a saúde e faz **rollback automático** para o commit anterior se não voltar. Se o build (`pip`/`npm`/`vite`) falhar depois do checkout, o script volta o diretório pinado para o commit anterior (checkout direto, sem `git fetch`, e reconstrução sempre que o checkout do alvo terminou, mesmo num deploy do mesmo commit), confere a árvore limpa (`git status --porcelain --untracked-files=no`) e o health 200 do processo no ar, imprime que a produção segue nele e sai com código 1 (issue #78, #443); se a volta ou a conferência falhar, avisa para intervir à mão e mantém o sentinela. Setup inicial do diretório pinado: `git clone <url do repositório> C:\DashboardLotufo\app` e `git -C C:\DashboardLotufo\app checkout --detach <commit>`, depois `python -m venv` + `pip install -r backend\requirements.lock` e `npm ci && npm run build` em `frontend`.
- **Backup pré-migração** (automático no deploy, desde a issue #75): antes de trocar o código, o `deploy.ps1` compara o commit atual do diretório pinado com o novo (`git diff --name-only <atual> <novo> -- backend/migrations`). Sem mudança em migrações, imprime `sem migracao nova; sem backup pre-migracao` e segue. Com mudança, chama `scripts\backup_pre_migracao.ps1`, que tira um snapshot do banco de produção com o servidor ainda no ar (API de backup do SQLite, pelo Python do diretório pinado; nunca cópia do `.db`, que perderia o `-wal`), confere o `integrity_check` e grava `C:\DashboardLotufo\dados\backups\dashboard-PRE-<7 caracteres do commit novo>-<AAAAMMDD-HHMMSS>.db`. O caminho sai em `BACKUP PRE-MIGRACAO: <caminho>` e de novo na linha final `DEPLOY OK`. Se o snapshot falhar, sai `BACKUP PRE-MIGRACAO FALHOU: <motivo>`, o deploy para **antes** do checkout (produção segue no commit anterior, código e banco intactos), o watchdog só é solto se a produção estava provada no início (senão a linha final diz `sentinela ... MANTIDO`) e o script sai com código 1. **O rollback automático só volta o código, não o banco**: se a versão nova migrou o banco e for preciso voltar também os dados, restaurar à mão o arquivo `dashboard-PRE-...` impresso no deploy, pela seção "Restaurar o banco a partir de um snapshot". Se o mesmo deploy foi tentado mais de uma vez (rollback e nova tentativa), o banco já pode ter migrado na primeira: o arquivo certo é o `dashboard-PRE-<commit>` **mais antigo** daquele commit.
- **Deploy da issue #110 (FRC e cobrança de certidão pelo cadastro): `cadastro aplicar` no mesmo passo.** Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real com `--raiz` do cadastro real (seção "Cadastro versionado"); o relatório deve trazer `frc: 0 criados, 2 alterados` e `cobranca_certidoes` criado no geral. Sem isso, a FRC do Integra BRT é recusada ("Logo da FRC não encontrado na pasta de dados: aplique o cadastro") e a cobrança de certidões só registra no log.
- **Deploy da issue #271 (apostilamento com competências; pleito atendido pelo termo): `cadastro aplicar` no mesmo passo.** Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real com `--raiz` do cadastro real (seção "Cadastro versionado"); o relatório deve trazer, em pleitos alterados, `<obra>/reajuste <ofício>: atendido por <chave>` para cada apostilamento de reajuste já aplicado com pleito enviado no ciclo. Sem isso, o ciclo desse pleito aparece como "apostilamento pendente" (com aviso, que vai à diretoria depois de 90 dias) até o próximo `aplicar`. O termo só liga o pleito enviado até a data dele: se o pleito de produção (pedido original ou reemissão do cronograma) tiver data posterior à do termo, ele não é ligado e o ciclo fica pendente; a reiteração posterior não atrapalha (o termo do pedido que ela reitera fecha o ciclo).
- **Deploy da issue #409 (aditivo de reajuste corrigido por outro; migração 059): `cadastro aplicar` no mesmo passo.** Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real com `--raiz` do cadastro real. O aditivo de reajuste corrigido por outro aditivo de reajuste (`corrige`) deixa de fechar ciclo assim que a 059 roda; é o `aplicar` que passa o pleito dele à correção (mesmo ciclo: `<obra>/reajuste <ofício>: atendido por <chave> (corrige <chave antiga>)`) ou o tira (outro ciclo: `sem termo (<chave> corrige <chave antiga> para o ciclo <ano>)`). Sem isso, o ciclo desse pleito aparece como "apostilamento pendente" até o próximo `aplicar`. Contrato sem aditivo com `corrige` não muda.
- **Deploy da correção de aditivo (`corrige` passa a substituir também o valor de execução e as datas): conferir o que já está gravado antes de subir.** Até esta versão, o termo de execução com `corrige` somava com o corrigido. A correção de sinal contrário ao do corrigido (o estorno, o ajuste para menos) continua somando, e a obra acertada assim não muda. Muda, quando a versão sobe e antes de qualquer comando, a que tem correção do mesmo sinal (o valor inteiro lançado de novo, que contava dobrado), com data ou de reajuste.
  1. Antes do `deploy.ps1`, listar na produção (leitura, `sqlite3 -readonly`) os termos com `corrige` que mudam alguma coisa:
     ```sql
     SELECT c.nome_curto, x.chave_cadastro AS correcao, x.corrige_chave AS corrigido, x.tipo, x.natureza,
            x.numero, a.numero AS numero_corrigido, a.natureza AS natureza_corrigido,
            a.delta_valor_centavos AS valor_corrigido, x.delta_valor_centavos AS valor_correcao,
            x.nova_execucao_fim, x.nova_vigencia_fim,
            a.data_assinatura AS assinado_corrigido, x.data_assinatura AS assinado_correcao
       FROM aditivos x JOIN contratos c ON c.id = x.contrato_id
       LEFT JOIN aditivos a ON a.contrato_id = x.contrato_id AND a.chave_cadastro = x.corrige_chave
      WHERE x.corrige_chave IS NOT NULL
        AND NOT (x.delta_valor_centavos * COALESCE(a.delta_valor_centavos, 0) < 0
                 AND COALESCE(x.natureza, '') <> 'reajuste' AND COALESCE(a.natureza, '') <> 'reajuste'
                 AND x.nova_execucao_fim IS NULL AND x.nova_vigencia_fim IS NULL)
      ORDER BY c.nome_curto, x.id;
     ```
     Lista vazia: nada muda, subir normalmente. Senão, anotar o valor vigente e os prazos de cada obra da lista.
  2. Conferir cada linha com o termo assinado. A correção com o valor inteiro certo e a mesma data de assinatura do termo não pede nada. Com outra data (em geral a do dia do lançamento), a que só trouxe uma parte do termo mantém a data do termo, e o prazo da obra é o do termo assinado por último, não o da correção lançada por último; a que repetiu o termo inteiro muda a data que a carta, os prazos e os pedidos usam: se a data certa é a do termo, registrar outra correção, que repita tudo com ela. A que relança um termo cuja data outro termo assinado (número próprio) já mudou não a traz de volta. As duas correções do mesmo termo no mesmo campo pedem um termo novo no cadastro, com `corrige` apontando a **última** correção gravada e o valor inteiro certo. Rodar `cadastro validar` com a versão nova: ele avisa as correções repetidas, as de outra natureza e as de outra data. Correção já gravada não trava o cadastro.
  3. Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real, e conferir o valor vigente dessas obras com o do termo. Entre o deploy e o `aplicar`, a obra com duas correções do mesmo campo mostra só a última: fazer os dois no mesmo passo. Se o ensaio recusar um termo com valor porque "não pode ganhar `corrige`", o campo foi escrito depois de o termo ser gravado e até aqui era ignorado: a mensagem diz como acertar. No termo só de prazo, o `corrige` escrito depois passa a valer e sai em alterados.
- **Deploy da issue #417 (instalação assinada): arquivo na VM antes e `deploy.ps1` novo, uma vez só.**
  1. Antes de rodar, `Test-Path C:\DashboardLotufo\segredos\instalacao.json` deve dar `True`. Se der `False`, parar: assinar e copiar pela seção "Instalação assinada".
  2. Rodar o `deploy.ps1` de `origin/master` copiado para `C:\Temp\deploy`, não o do diretório pinado. O PowerShell lê o script inteiro antes do checkout, e o antigo só confere o 200: sem o arquivo, ele terminaria em `DEPLOY OK` com a produção em modo cópia, sem e-mail e sem RM. Os comandos estão na seção "Instalação assinada", item "Primeiro deploy".
  3. Pelo Mac, esses comandos vão num `.ps1` temporário copiado para a VM com `scp` e rodado com `powershell -NoProfile -ExecutionPolicy Bypass -File`. No `-Command -` o `git fetch` consome o resto do script pelo stdin, e o script para no meio.
  4. Logo depois, `/api/health` com `instalacao: autorizada`. Se não vier, voltar à mão como diz o "Primeiro deploy".
- **Deploy da issue #443 (rollback sem `git fetch`; sentinela só sai com a produção conferida): `deploy.ps1` novo, uma vez só.** O PowerShell lê o script inteiro antes do checkout, então o deploy que leva esta mudança à produção roda o `deploy.ps1` antigo do diretório pinado, com o rollback que faz `fetch` e o `finally` que sempre apaga o sentinela. Nesta vez, rodar o `deploy.ps1` de `origin/master` copiado para `C:\Temp\deploy`, com os mesmos comandos do item "Primeiro deploy" da seção "Instalação assinada" (pelo Mac, o `.ps1` temporário com `scp` e `-File`, nunca `-Command -`). Os deploys seguintes rodam do pinado, como sempre. Neste primeiro, o commit no ar (anterior à #421) não tem o campo `commit` no health: o script avisa `producao NAO conferida no inicio`, um aborto antes do checkout mantém o sentinela e um rollback termina em `ROLLBACK TAMBEM FALHOU` (recuperação manual, item 5 de "Deploy a partir do Mac"). **Antes desse primeiro deploy, conferir que o servidor lê o próprio commit** (issue #481): o servidor roda como SYSTEM e lê o commit com `git rev-parse` na subida; sem o `git` no PATH da máquina, o commit novo sobe saudável com `commit: null`, o `DEPLOY OK` nunca sai e todo deploy volta em rollback. Na própria máquina: `[Environment]::GetEnvironmentVariable('Path','Machine') -split ';' | Where-Object { $_ -and (Test-Path (Join-Path $_ 'git.exe')) }` tem que listar a pasta do `git.exe` (o PATH da máquina é o que o SYSTEM vê, não o da sua sessão). Se a lista vier vazia, pôr a pasta do Git no PATH da máquina antes do deploy (pedir ao dono; mudança de sistema). Depois de qualquer subida de um commit com a #421 (este primeiro deploy inclusive), `scripts\saude_local.ps1 -Porta <porta>` tem que trazer o campo `commit` preenchido com os 7 primeiros caracteres de `git -C C:\DashboardLotufo\app rev-parse HEAD`. Se vier vazio, o `deploy.ps1` avisa `o servidor nao conseguiu ler o proprio commit: confira o git no PATH da maquina` (diferente de `health sem 200: servidor fora do ar`): corrigir o PATH da máquina e reiniciar a tarefa (com o sentinela criado, item "Watchdog") antes de qualquer novo deploy. Na volta do build deste primeiro deploy o commit anterior não tem o campo, então o script não prova a volta e pede para intervir à mão: o sentinela fica, e a recuperação é a manual completa do item 5 de "Deploy a partir do Mac" (parada comprovada e porta livre, reconstrução do `<anterior>`, `git status` limpo, reinício controlado, processo da porta nascido depois do reinício e health 200). `rev-parse HEAD` igual ao `<anterior>` e health 200 sozinhos não bastam: um processo órfão de um commit antigo também responde 200. Só depois dessas provas remover o sentinela.
- **Deploy da issue #1098 (FRC com a cara da do consórcio: logo e QR do cadastro): `cadastro aplicar` no mesmo passo.** Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real com `--raiz` do cadastro real; o relatório deve trazer o `complexo-leblon` em `frc` alterados (logo e QR novos). Sem isso, a FRC desse consórcio continua saindo sem logo e sem QR. FRC já gerada não muda: sai com a cara nova quando for gerada de novo.
- **Deploy da carta da medição que segue o fiscal do cadastro (migração 128): `cadastro aplicar` no mesmo passo.** Logo depois do `deploy.ps1`, `cadastro aplicar --ensaio` e real com `--raiz` do cadastro real (seção "Cadastro versionado"). É o `aplicar` que marca no banco o fiscal que já tinha saído do YAML (antes, tirá-lo não mudava nada) e que corrige o nome escrito errado. Sem isso, a carta da medição, que antes repetia o A/C da anterior e agora segue o fiscal do banco, pode sair com o nome de quem já tinha saído do YAML, e a carta certa já montada recebe o aviso para montar de novo. Ler os avisos do relatório: quem saiu, e a obra em que a carta segue o A/C escrito em `carta_medicao.ac`.
- Dev: ver README ("Rodar em desenvolvimento").
- Produção (manual, avançado): `scripts\rodar_producao.ps1 [-SemTls] [-Porta 8080] [-Raiz C:\DashboardLotufo] [-BackupExterno \\servidor\backups\dashboard]` (elevado, a partir do diretório pinado). Hoje: HTTPS na 8080 (sem `-SemTls`, decisão de 05/11/2026, issue #425; até o corte da seção "HTTP ou HTTPS", `-SemTls`), sem cópia externa.
- **Porta** (issue #361): os quatro scripts (`rodar_producao.ps1`, `instalar_autostart.ps1`, `instalar_watchdog.ps1`, `deploy.ps1`) aceitam `-Porta`; sem ela vale o padrão do modo (80 em HTTP com `-SemTls`, 8443 em HTTPS). Numa máquina em que a 80 é de outro serviço (IIS na VM nova), passar a mesma porta nos quatro (ex.: `-Porta 8080`) e liberar essa porta no firewall (seção "HTTP ou HTTPS"). Neste documento a saúde nessa porta é `scripts\saude_local.ps1 -Porta <porta>` (com `-SemTls` na produção em HTTP), rodado na própria máquina: imprime o `/api/health` e sai com 1 se não vier 200.
- Autostart: `scripts\instalar_autostart.ps1 [-AppDir C:\DashboardLotufo\app] [-SemTls] [-Porta 8080] [-Raiz ...] [-BackupExterno ...] [-RmUrl ... -RmUsuario ... -RmSenhaArquivo ... -RmHttpInseguro]` (sem os parâmetros do RM a tarefa sobe com o RM desligado; ver "TOTVS RM") registra a tarefa agendada apontando para o `rodar_producao.ps1` do diretório PINADO `-AppDir` (SYSTEM, no boot, reinício automático 3× a 1 min). Sem `-SemTls`, recusa instalar se `<raiz>\segredos\tls\cert.pem` ou `chave.pem` não existir. Parar: `schtasks /End /TN <tarefa>`; iniciar: `schtasks /Run /TN <tarefa>`.
- **Agendador sem CIM** (issue #386, 04/11/2026): um deploy por SSH ficou mais de 10 minutos parado em `Get-ScheduledTask` porque o
  provedor CIM do Agendador de Tarefas (`root/Microsoft/Windows/TaskScheduler`) não respondia, enquanto `schtasks /Query` e a API COM
  `Schedule.Service` respondiam em segundos. Desde então `deploy.ps1` e `watchdog.ps1` nunca usam os cmdlets `*-ScheduledTask`:
  falam com o agendador por `schtasks.exe` (`/Query /XML` para ler porta, raiz e modo da tarefa, `/End` e `/Run` para parar e
  iniciar, inclusive na parada do ponto da sentinela da #478) e leem o **estado** da tarefa pela API COM `Schedule.Service`
  (`scripts\estado_tarefa.ps1`, número, sem depender do idioma), tudo pela função comum de `scripts\comum_agendador.ps1`, cada
  chamada num processo filho com **30 s de limite** (`-LimiteAgendador`); o filho que estoura é morto e, se nem assim morrer, o
  sentinela fica. Qualquer falha do `/Query` (tarefa inexistente, acesso negado) aborta antes de tudo; estouro na leitura imprime
  `deploy abortado: agendador de tarefas nao respondeu` e sai com
  código 1 **antes do checkout**, sem tocar no pinado nem criar o sentinela.
  Toda parada é **comprovada**: depois do `/End`, estado "Ready" ou "Disabled" ("Running" e "Queued" são ativas, ilegível não prova)
  e porta livre da dashboard; sem isso o script não faz checkout nem build. Estouro no reinício (depois do build) para a tarefa de
  novo, comprovadamente (um `/Run` que estourou no cliente pode ter subido o commit novo; na volta para antes da #456 passa também
  o ponto da sentinela para a auditoria, como no rollback por saúde), e só então volta o pinado ao commit anterior; se a parada não
  se prova, o pinado **não** é voltado, o sentinela fica e a linha diz para intervir à mão. O sentinela só é apagado com a produção provada
  (regra unida com a #443): no início, só sem sentinela anterior, com o pinado limpo e o health no commit do pinado; depois de
  qualquer parada, só com health 200 de processo novo no commit esperado; a consulta da porta que falha conta como "não
  saudável". Depois de voltar o pinado, se a parada tinha começado, refaz parar → liberar
  porta → iniciar com ele, afirmando "religada" só com health 200 de processo novo; senão imprime que a tarefa não está
  comprovadamente no ar, com quem está na porta (PID e criação), e **mantém o sentinela** (como em `ROLLBACK TAMBEM FALHOU` e nas
  voltas que falham: o script imprime `sentinela ... MANTIDO` e o operador o apaga depois de conferir o pinado). O script imprime uma linha
  `[HH:mm:ss] etapa` em cada passo (porta lida, fetch, checkout, pip, npm, reinício, saúde). Nos comandos à mão, preferir
  `schtasks /Query|/End|/Run /TN <tarefa>` aos cmdlets; `instalar_autostart.ps1` e `instalar_watchdog.ps1` ainda registram a tarefa por
  `Register-ScheduledTask` (instalação única, interativa, com o operador olhando). O `schtasks` dá o estado da tarefa em texto no
  idioma do Windows, então o watchdog o lê pela mesma COM (`EstadoDaTarefa`): só para a tarefa ativa ("Running" ou "Queued"),
  espera até 10 s ela chegar a "Ready" ou "Disabled" e, com o estado ilegível, `/End` que falha ou a tarefa ainda ativa, não
  inicia nada (sai com 1 e repete em 3 min).
- Watchdog: `scripts\instalar_watchdog.ps1 [-SemTls] [-Porta 8080] [-Raiz ...]` (modo, porta e raiz iguais aos da tarefa principal; `-Porta` e `-Raiz` omitidos vêm dela, e valor diferente aborta) registra a tarefa do watchdog (SYSTEM, a cada 3 min) que roda `scripts\watchdog.ps1 -Url https://localhost:<porta>/api/health -Certificado <raiz>\segredos\tls\cert.pem` (com `-SemTls`, `-Url http://localhost:<porta>/api/health` sem certificado) — confere `/api/health` na porta de `-Porta` (padrão 8443 em HTTPS, 80 com `-SemTls`), aceitando só o certificado da instalação (seção "HTTP ou HTTPS"), e, se cair, reinicia a tarefa principal (o reinício automático embutido da tarefa não cobriu a queda de 2026-09-10: timeout, não "falha"). **Antes de qualquer parada manual (sem o `deploy.ps1`), crie o sentinela `C:\DashboardLotufo\watchdog.pause` para o watchdog não reerguer no meio; apague ao terminar.** O `deploy.ps1` cria o próprio sentinela: não crie antes de rodá-lo (um sentinela anterior faz a produção não contar como provada no início; "Deploy a partir do Mac", item 4). Log: `C:\DashboardLotufo\logs\watchdog.log`. Remover: `Unregister-ScheduledTask -TaskName <tarefa-do-watchdog> -Confirm:$false`.

### Deploy a partir do Mac (SSH)

Caminho usado em 15/10/2026 (produção 109c887 para 8954dca, health 200). Vale quando não há sessão PowerShell elevada no
próprio servidor. O resto do deploy (`scripts\deploy.ps1`, rollback automático, backup pré-migração) é o descrito acima.

1. **Conta.** `ssh <servidor>` com a conta local administradora de deploy: a sessão já chega elevada. A conta Azure AD
   não serve ao OpenSSH do Windows.
2. **Comandos como script pelo stdin**, nunca inline: `ssh <servidor> 'powershell -NoProfile -ExecutionPolicy Bypass -Command -' < script.ps1`
   (aspas e `&` inline quebram no PowerShell 5.1). O `script.ps1` é um arquivo temporário no Mac, fora do repositório (nome
   diferente de `scripts\deploy.ps1`, que é o do projeto). No `-Command -` uma falha de comando nativo não para o script:
   conferir `$LASTEXITCODE` depois de cada `git` e sair com `exit 1`. Escrever cada conferência numa linha só (bloco de várias
   linhas pode exigir uma linha em branco depois, no 5.1).
   Quando o `deploy.ps1` do diretório pinado é anterior à mudança que se está subindo no próprio script (casos marcados em
   "Subir e derrubar": #417, #443), a segunda chamada roda o de `origin/master` copiado para `C:\Temp\deploy` num `.ps1`
   copiado com `scp` e rodado com `-File` (seção "Instalação assinada", "Primeiro deploy"), não pelo stdin.
3. **Primeira chamada, só leitura** (nada muda no servidor), num `.ps1` copiado com `scp` para a pasta do perfil da conta de deploy (caminho relativo,
   nome novo a cada execução) e rodado com `-File`, não pelo stdin (no `-Command -` o primeiro comando nativo consome o resto do script e a conferência do arquivo da instalação
   nunca imprimiria nada; issue #446): antes de tudo, `segredos\instalacao.json` na raiz que a tarefa agendada passa em `-Raiz`
   (lida do `schtasks /Query /XML` pelo `Agendador` de `scripts\comum_agendador.ps1`, com tempo limite, como no
   `deploy.ps1`; se o pinado ainda não tem esse arquivo, anterior à #386, direto por `schtasks.exe /Query /XML`;
   o `-Raiz` sai só de `<Arguments>`; sem ele, `C:\DashboardLotufo`) dando `True` (senão avisar o dono, seção "Instalação assinada"); `Set-Location` na pasta principal do projeto; `git switch master`;
   `git pull --ff-only`; `git rev-parse master origin/master` iguais (senão `exit 1`); conferir administrador numa linha
   (`if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }`);
   e imprimir o que vai subir: `git log --oneline "$atual..origin/master"` e `git diff --name-only` de `backend/migrations` e de `frontend`,
   com `$atual` = `git -C C:\DashboardLotufo\app rev-parse HEAD`. Com isso a sessão avisa o dono de migração nova (número e o que faz)
   e escolhe `-SemFrontend` se nada em `frontend/` mudou.
4. **Segunda chamada, o deploy**: conferir `Test-Path C:\DashboardLotufo\watchdog.pause` (`True` = execução anterior que não
   terminou provada ou recuperação à mão em andamento: avisar o dono antes de seguir) e, **sem criar o sentinela** (o
   `deploy.ps1` o cria sozinho; um sentinela anterior faz a produção não contar como provada no início),
   `& .\scripts\deploy.ps1` (ou com `-SemFrontend`, que o script ignora se o sentinela já existia; a porta vem da tarefa agendada, `-Porta <porta>` só para conferir), **sem redirecionar stderr** dentro do PowerShell, e ler a linha final:
   `DEPLOY OK`, `ROLLBACK OK`, `ROLLBACK TAMBEM FALHOU`, `BACKUP PRE-MIGRACAO FALHOU` seguido de `deploy abortado antes do
   checkout` (nada mudou na produção), `deploy abortado no build; producao segue no commit anterior ...` (a produção segue no
   commit anterior) ou `deploy abortado no build E a volta para ... falhou ... - intervir a mao`. Nos dois casos de
   "intervir a mao" (`ROLLBACK TAMBEM FALHOU` e este último), **não apagar o sentinela** antes de o diretório pinado voltar ao
   commit anterior. O próprio `deploy.ps1` só apaga o sentinela com a produção **provada**: health 200 cujo campo `commit`
   (issue #421) é o commit esperado, nunca só o 200 (qualquer processo responde 200). Isso vale em `DEPLOY OK` (commit
   novo), `ROLLBACK OK` e `deploy abortado no build; producao segue ...` (commit anterior, árvore limpa), e no aborto antes
   do checkout só se a produção estava provada no início (linha `producao conferida no inicio: ...`; pinado limpo e health
   no commit dele). Commit sem o campo `commit` (anterior à #421) nunca fica provado: o rollback para ele termina em
   `ROLLBACK TAMBEM FALHOU` mesmo que tenha voltado, e a conferência é a manual do item 5. Pinado sujo antes do deploy
   aborta antes do checkout (`deploy abortado antes do checkout: diretorio pinado com arquivos alterados ...`). Em qualquer
   outra saída, inclusive erro inesperado depois do checkout (no reinício, por exemplo), ele mantém o sentinela e diz por
   quê: `sentinela ... MANTIDO: a producao nao estava conferida no inicio`, `sentinela ... MANTIDO: a producao nao foi
   provada depois do deploy` ou, com a produção provada e o arquivo que não saiu, `sentinela ... MANTIDO POR FALHA NA
   REMOCAO` (este sai com código 1 mesmo depois de `DEPLOY OK`). Sentinela que já existia antes da execução (de um deploy
   anterior que terminou em `MANTIDO`, de uma chamada que caiu ou de uma recuperação à mão) faz a produção **não** contar
   como provada no início (`sentinela ... ja' existia antes deste deploy`): um aborto antes do checkout (rede caída no
   `git fetch`, por exemplo) o mantém, e a volta do build só o apaga se reconstruiu o anterior. Por isso a sessão não cria
   o sentinela antes de rodar o script: ele mesmo o cria. O rollback não faz `git fetch` (volta para o commit
   anterior, que já está no clone), então rede caída não o impede de voltar.
5. **Terceira chamada, conferência**: `& .\scripts\saude_local.ps1 -Porta <porta>` (200 com `banco: ok`, `tls: true` e `instalacao: autorizada`, seção "Instalação assinada";
   a porta é a da tarefa agendada; com a tarefa ainda em `-SemTls`, antes do corte da seção "HTTP ou HTTPS", acrescentar `-SemTls` e o `tls` vem `false`),
   e `git -C C:\DashboardLotufo\app rev-parse HEAD` igual ao commit esperado pela linha final:
   - `DEPLOY OK: <anterior> -> <novo>`: o `<novo>` (o `origin/master` lido na primeira chamada);
   - `ROLLBACK OK`, `deploy abortado no build; producao segue no commit anterior ...` e aborto antes do checkout
     (`BACKUP PRE-MIGRACAO FALHOU`, `git fetch falhou`, pinado sujo): o `<anterior>` (o HEAD do pinado lido na primeira chamada).

   E o `commit` do health igual aos 7 primeiros caracteres desse mesmo commit. Batendo, o sentinela já saiu (o script o
   apaga nesses casos; `Test-Path C:\DashboardLotufo\watchdog.pause` deve dar `False`).
   - **`sentinela ... MANTIDO POR FALHA NA REMOCAO`** (depois de `DEPLOY OK`, `ROLLBACK OK` ou `producao segue no commit
     anterior`): a produção está provada, **não reconstruir nem desfazer nada**. Conferir health e `commit` como acima,
     corrigir o bloqueio (permissão do arquivo, processo que o segura) e apagar com
     `Remove-Item C:\DashboardLotufo\watchdog.pause -Force`; `Test-Path` deve dar `False`.
   - **`ROLLBACK TAMBEM FALHOU`, a volta do build que falhou, `sentinela ... MANTIDO: a producao nao foi provada depois do
     deploy` ou `... nao estava conferida no inicio`** (item 4): nunca apagar sem antes recuperar. Se o `<anterior>` tem
     `backend/app/instalacao.py` e o campo `commit` no health (`git -C C:\DashboardLotufo\app ls-tree --name-only <anterior>
     backend/app/instalacao.py` não vazio e `git -C C:\DashboardLotufo\app grep -c commit_atual <anterior> -- backend/app/main.py`
     maior que zero), rodar de novo o `deploy.ps1 -Ref <anterior>`: reconstrói, reinicia e confere sozinho, e com
     `DEPLOY OK` ele mesmo solta o watchdog. **Sem um dos dois, o `-Ref <anterior>` nunca chega a `DEPLOY OK`** (a
     conferência da instalação ou do `commit` recusa), e a recuperação é só a manual: checkout de `<anterior>`,
     `pip install -r backend\requirements.lock`, `npm ci` e `npm run build`, reiniciar a tarefa,
     `git status --porcelain --untracked-files=no` vazio, health 200 e o processo da porta nascido depois do reinício
     (com o campo `commit`, igual ao `<anterior>`). Só então remover o sentinela.
6. **Se a chamada do deploy cair** (conexão SSH perdida, timeout da ferramenta) **ou não trouxer a linha final**: o PowerShell
   remoto pode ter morrido sem rodar o `finally` do `deploy.ps1`, deixando o sentinela e o watchdog pausado. **`/api/health` 200 e
   `rev-parse` igual ao `origin/master` não provam deploy concluído**: se a queda foi no `npm run build`, o pinado já está no
   commit novo com o `dist` pela metade e o processo antigo segue no ar (o health só olha o banco). E `DEPLOY OK`/`ROLLBACK`
   saem na tela, não em `logs\dashboard.log`, que portanto não serve de prova. O que fazer: reconectar, conferir
   `Test-Path C:\DashboardLotufo\watchdog.pause`, manter (ou recriar) o sentinela e **rodar de novo `& .\scripts\deploy.ps1`**
   (repetível: checkout, build, reinício, conferência e rollback), até vir a linha final; só então a chamada 3 e apagar o sentinela.
   Um caminho desacoplado seria uma tarefa agendada avulsa (`Register-ScheduledTask` como SYSTEM, disparada e removida depois),
   porque o OpenSSH do Windows provavelmente mata os processos da sessão ao fechá-la e `Start-Process` não escapa disso.
   **Não testado.**
7. **Se o script não imprimir nada em 2 minutos**: desde a issue #386 o `deploy.ps1` imprime `[HH:mm:ss] etapa` a cada passo, e a
   única espera longa legítima é dentro de `git`, `pip` ou `npm` (fetch lento, `npm ci` na VM leva minutos). Abrir **outra** sessão
   SSH e conferir se um deles está rodando: `tasklist /FI "IMAGENAME eq git.exe"`, `tasklist /FI "IMAGENAME eq python.exe"`,
   `tasklist /FI "IMAGENAME eq node.exe"` (ou `Get-Process git,python,node -ErrorAction SilentlyContinue`); na parada da tarefa
   também `schtasks.exe` e `powershell.exe` (o leitor de estado, `estado_tarefa.ps1`), cada chamada com tempo limite de até 30 s. Desde
   a issue #518 cada leitura do estado imprime uma linha (com o limite dela) e a parada tem prazo total de 90 s; o estado é lido uma vez antes do
   sentinela, e leitor quebrado aborta o deploy com "nada foi alterado". Com um deles ativo,
   esperar. Sem nenhum deles e sem linha nova, o script está preso fora do build (agendador, rede do health): aí sim abortar a
   chamada, reconectar e seguir o item 6 (manter o sentinela, rodar de novo). Não matar `git`/`pip`/`npm` no meio. Preso depois
   de `reinicio: parando a tarefa`, a produção pode já estar fora: `LiberarPorta` e a conferência de saúde ainda usam
   `Get-NetTCPConnection` e `Get-CimInstance Win32_Process` (WMI, sem tempo limite; só o provedor do agendador travou em 04/11, não se
   provou que o WMI inteiro responde; erro na consulta conta como porta não comprovada e mantém o sentinela, mas travamento sem
   resposta não lança). Nesse caso, `schtasks /Run /TN <tarefa>` à mão e conferir `/api/health`.

#### Variante sem pasta de desenvolvimento no servidor (VM, desde 03/11/2026)

Na VM de produção não existe o tree de dev: só o clone pinado `C:\DashboardLotufo\app` (detached HEAD). O roteiro acima vale com
três trocas:

1. **O `deploy.ps1` roda da cópia pinada**: `powershell -NoProfile -ExecutionPolicy Bypass -File C:\DashboardLotufo\app\scripts\deploy.ps1 [-SemFrontend]`,
   direto como comando do `ssh` (um `-File`, sem aspas nem `&`, dispensa o script pelo stdin; e no `-Command -` um comando nativo
   consumiria o resto do stdin, seção "Mudar de servidor"). **Sem criar o sentinela antes**: só conferir
   `Test-Path C:\DashboardLotufo\watchdog.pause` numa chamada curta (`True` = avisar o dono, como no item 4 de "Deploy a partir do
   Mac") e deixar o script criá-lo; um sentinela anterior faz a produção não contar como provada no início. **A cópia pinada é a do commit que está no ar**: uma mudança no próprio `deploy.ps1` só vale a
   partir do deploy seguinte. Para subir uma correção do próprio script, copiar antes `deploy.ps1` e os scripts que ele chama de
   `origin/master` para uma pasta fora do pinado e rodar de lá (`New-Item -ItemType Directory -Force C:\Temp\deploy | Out-Null`,
   `git -C C:\DashboardLotufo\app fetch`, depois
   `git -C C:\DashboardLotufo\app show origin/master:scripts/deploy.ps1 | Set-Content -Encoding ascii C:\Temp\deploy\deploy.ps1`,
   idem para `comum_agendador.ps1`, `estado_tarefa.ps1`, `comum_tls.ps1` e `backup_pre_migracao.ps1`; o script acha os quatro pelo próprio diretório).
2. **"O que vai subir" lê o pinado**, não uma pasta de dev: `git -C C:\DashboardLotufo\app fetch`, `$atual = (git -C C:\DashboardLotufo\app rev-parse HEAD).Trim()`,
   `git -C C:\DashboardLotufo\app log --oneline "$atual..origin/master"` e os dois `git -C C:\DashboardLotufo\app diff --name-only "$atual" origin/master -- backend/migrations` / `-- frontend`.
   Não há `git switch`/`git pull` (o checkout é o próprio deploy).
3. **A conferência** é a mesma (`/api/health` na porta da tarefa, `git -C C:\DashboardLotufo\app rev-parse --short HEAD` igual ao
   `origin/master`, apagar o sentinela), e vale a regra do item 7 acima: nada impresso em 2 minutos, conferir por outra sessão se
   `git`/`pip`/`npm` estão rodando.

## Saúde
`GET /api/health` toca o banco (503 se não responder) e devolve a última rodada de backup: `ultimo_snapshot`, `ultimo_snapshot_erro`, `ultima_copia_arquivos`, `ultima_copia_arquivos_erro`, `ultima_copia_externa`, `ultima_copia_externa_erro`, `ultima_copia_externa_arquivos`, `ultima_copia_externa_arquivos_erro`. Cópia externa com data de ontem ou erro preenchido = olhar o log. Traz também `instalacao` (`autorizada`, `nao-autorizada` ou `dev`) e `instalacao_motivo` (seção "Instalação assinada"). Traz ainda `commit` (7 caracteres do clone, lido na subida).

### Código em produção diferente do último deploy (issue #421)
O `scripts\deploy.ps1` grava `<raiz>\deploy-atual.json` (commit, data e sha256 do manifesto de `frontend\dist`) depois do build e antes de reiniciar; o rollback regrava. O servidor confere na subida e de hora em hora (não em dev, e não enquanto `watchdog.pause` existir): HEAD do clone, `git status --porcelain` vazio e manifesto do `dist`. Diferença = item crítico "Código em produção diferente do último deploy" em Administração › Monitoramento, cartão Segurança (com contagens, sem nomes de arquivo) e uma linha `seguranca.arvore_alterada` na auditoria por diferença nova. Sem o arquivo = item de atenção "Sem registro do último deploy" até o próximo deploy. O deploy seguinte limpa o item. Para gravar o registro sem deploy: `python -m app.cli integridade registrar --raiz C:\DashboardLotufo` (no `backend` do clone, com o venv dele).

## Instalação assinada (issue #417)
Copiar a pasta de produção para outra máquina não basta para ter uma dashboard funcionando. Na subida o servidor lê `C:\DashboardLotufo\segredos\instalacao.json` (`<raiz>\segredos`, a pasta ao lado de `dados`, onde está o banco; a variável `DASH_INSTALACAO_ARQUIVO` troca o caminho) e confere a assinatura do dono e o nome da máquina (o `COMPUTERNAME`, lido do Windows e não da variável de ambiente). A conferência é só na subida: arquivo novo vale a partir do próximo reinício.

- **Autorizada**: tudo funciona; `/api/health` mostra `instalacao: autorizada`.
- **Modo cópia** (arquivo ausente ou que não se lê, assinatura que não confere ou outra máquina): `/api/health` continua 200 (o watchdog não reinicia em laço), com `instalacao: nao-autorizada` e `instalacao_motivo` `ausente`, `ilegivel`, `assinatura` ou `maquina`, sem caminho de arquivo. Login e leitura continuam. Todo envio de e-mail recusa com "Envio desligado: instalação não autorizada." antes da reserva (nada fica preso); "Sincronizar agora" recusa com "Sincronização desligada: instalação não autorizada."; a sincronização horária do RM e a cobrança de certidões não sobem; o backup local continua, a cópia externa (`-BackupExterno`) não. Toda tela, inclusive o login, mostra a faixa vermelha "Instalação não autorizada da Dashboard Lotufo. Envio de e-mail e sincronização com o RM estão desligados." O `logs\dashboard.log` registra `instalacao NAO autorizada (motivo: ...)` na subida.
- **Dev** (`DASH_DEV=1`) e testes: `instalacao: dev`, nada desligado, arquivo não exigido.
- **Deploy**: depois do build e **antes de parar a produção**, o `deploy.ps1` roda com o código novo `python -m app.cli instalacao verificar --arquivo <raiz>\segredos\instalacao.json` (sai 0 só com `Instalação autorizada para esta máquina.`, sem o atalho do dev). A `<raiz>` é a do `-Raiz` gravado na tarefa agendada, a mesma que o `rodar_producao.ps1` usa; dela sai também o banco do backup pré-migração. `-Raiz` informado e diferente da tarefa aborta antes do checkout, como a porta. Recusado, o deploy para ali, sem migrar o banco (as migrações só rodam na subida) e sem trocar o processo: aviso `instalacao nao autorizada para o commit novo` e linha final `deploy abortado no build; producao segue no commit anterior ...`. Depois do reinício ele ainda exige `instalacao: autorizada` no health; outro valor conta como falha (aviso `health 200, mas a instalacao nao esta autorizada: ...`) e dispara o rollback. O rollback confere só o 200 (o commit anterior pode nem ter o campo); se ele voltar em modo cópia, o `ROLLBACK OK` vem seguido do aviso `producao de volta, mas em modo copia: ...`. Por essa conferência, o `deploy.ps1` só sobe commit que já tem a instalação assinada.
- **Primeiro deploy com a instalação assinada (PR #437 da #417), uma vez só.** O PowerShell lê o `deploy.ps1` inteiro antes do checkout, e o do diretório pinado ainda é o antigo, que só confere o 200: rodado dali, sem o arquivo ele terminaria em `DEPLOY OK` com a produção em modo cópia (sem e-mail e sem RM). Nesta vez:
  1. Copiar o arquivo assinado para a VM (subseção abaixo) e conferir `Test-Path C:\DashboardLotufo\segredos\instalacao.json` → `True`.
  2. Rodar o `deploy.ps1` de `origin/master` copiado para `C:\Temp\deploy`, com os scripts que ele chama pelo `$PSScriptRoot` ao lado (hoje `backup_pre_migracao.ps1` e, desde a #425, `comum_tls.ps1`; depois da #386, também `comum_agendador.ps1` e `estado_tarefa.ps1`): `New-Item -ItemType Directory -Force C:\Temp\deploy | Out-Null`, `git -C C:\DashboardLotufo\app fetch`, `git -C C:\DashboardLotufo\app show origin/master:scripts/deploy.ps1 | Set-Content -Encoding ascii C:\Temp\deploy\deploy.ps1` (idem os outros) e `& C:\Temp\deploy\deploy.ps1`, com o sentinela e o resto como em "Subir e derrubar". **Pelo Mac**, esses comandos vão num `.ps1` temporário no Mac (fora do repositório), copiado para a VM com `scp script.ps1 <vm>:C:/Temp/deploy-417.ps1` e rodado com `ssh <vm> 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\Temp\deploy-417.ps1'`, nunca pelo stdin (`-Command -`): ali o `git fetch` consome o resto do script e ele para no meio. Conferir `$LASTEXITCODE` depois de cada `git` e apagar o `.ps1` no fim.
  3. Logo depois, conferir no `/api/health` a `instalacao: autorizada`. Se não vier (o script antigo rodou por engano, por exemplo), voltar à mão para o commit anterior com o script **dele**: os mesmos comandos do passo 2 com `git show <anterior>:scripts/...` para `C:\Temp\deploy-anterior` e `& C:\Temp\deploy-anterior\deploy.ps1 -Ref <anterior>`; depois resolver o arquivo e repetir o passo 2.

### Chave do dono (uma vez, no Mac)
`cd ~/dev/nova-dashboard-lotufo/backend && .venv/bin/python -m app.cli instalacao gerar-chave --saida ~/.lotufo` grava `instalacao-privada.pem` (permissão 0600) e `instalacao-publica.pem` e imprime a pública; nunca sobrescreve uma chave que já existe. A privada fica só com o dono, com uma cópia cifrada fora do Mac; nunca vai ao servidor nem ao repositório. A pública está embutida em `backend/app/instalacao.py` (`CHAVE_PUBLICA`): trocar de chave é uma PR, e todo arquivo assinado com a chave antiga passa a dar `assinatura`. A chave atual foi gerada em 05/11/2026 pelo comando do comentário da issue #417 (`~/.lotufo/instalacao-privada.pem`).

### Assinar e copiar para a máquina (no Mac)
A produção roda na VM (`<vm>`, seção "Mudar de servidor"); o SSH é o mesmo do deploy.
1. Nome da máquina: `ssh <vm> "cmd /c echo %COMPUTERNAME%"` (maiúsculas e minúsculas não importam).
2. Assinar: `.venv/bin/python -m app.cli instalacao assinar --chave ~/.lotufo/instalacao-privada.pem --maquina <nome> --saida ~/.lotufo/instalacao-<nome>.json`. O comando recusa, sem gravar nada, chave que não é a embutida no código e `--saida` que já existe (para assinar de novo, apagar o arquivo antigo antes).
3. Copiar: `scp ~/.lotufo/instalacao-<nome>.json <vm>:C:/DashboardLotufo/segredos/instalacao.json` (conta administradora de deploy; a pasta `segredos` tem a ACL de SYSTEM e Administradores e o arquivo herda). Conferir: `ssh <vm> "cmd /c type C:\DashboardLotufo\segredos\instalacao.json"`.
4. Não editar o arquivo, nem abrir e salvar no Bloco de Notas: ele vale exatamente como saiu do `assinar` (o fim de linha do Windows também serve); qualquer outro byte diferente dá `assinatura`.
5. Reiniciar a tarefa (com o sentinela do watchdog) ou fazer o deploy e conferir `/api/health`: `instalacao: autorizada`, sem faixa na tela.

### Faixa vermelha no servidor oficial
O servidor subiu em modo cópia. O motivo está no `/api/health`: `ausente` (arquivo fora de `segredos` ou com outro nome: copiar de novo), `ilegivel` (o arquivo está lá, mas o servidor não consegue lê-lo: conferir a ACL de `segredos` e do arquivo, sem copiar de novo), `assinatura` (arquivo alterado ou assinado com outra chave: assinar de novo), `maquina` (assinado para outro nome; o `COMPUTERNAME` mudou: assinar com o nome atual). Depois, reiniciar a tarefa e conferir o health.

### Trocar de máquina
Assinar para o nome da máquina nova e copiar para a `segredos` dela antes da primeira subida (seção "Mudar de servidor"). O arquivo da máquina antiga não vale na nova (motivo `maquina`), e o da nova não vale na antiga.

## Sentinela (issue #423)
Uma thread do servidor lê o log de Segurança do Windows a cada 5 minutos (`wevtutil`, sem dependência nova) e põe no cartão Segurança de Administração › Monitoramento, por 7 dias, o que indica cópia ou leitura de dados e segredos de dentro da VM ou pela rede. Só roda no Windows e fora de `DASH_DEV=1`; no resto, o Monitoramento mostra "Sentinela não roda neste ambiente". Cada achado também vira linha `seguranca.sentinela` na auditoria (evento, conta, processo, pasta, quantidade, hora).

### Pré-requisitos (uma vez, na VM, como administrador)
`<raiz>` é a pasta de produção (a que tem `dados`, `segredos` e `cadastro`). Subcategorias pelo GUID, porque o Windows está em português.
```powershell
auditpol /set /subcategory:"{0CCE921D-69AE-11D9-BED3-505054503030}" /success:enable   # Sistema de Arquivos
auditpol /set /subcategory:"{0CCE922F-69AE-11D9-BED3-505054503030}" /success:enable   # Alteração da política de auditoria
wevtutil sl Security /ms:268435456                                                    # log de 256 MB
$raiz = '<raiz>'
foreach ($p in 'dados','segredos','cadastro') {
  $acl = Get-Acl -Path "$raiz\$p"
  foreach ($sid in 'S-1-5-4','S-1-5-2') {   # INTERATIVO e REDE
    $id = New-Object System.Security.Principal.SecurityIdentifier $sid
    $regra = New-Object System.Security.AccessControl.FileSystemAuditRule($id, 'Read,Write,Delete,ChangePermissions', 'ContainerInherit,ObjectInherit', 'None', 'Success')
    $acl.AddAuditRule($regra)
  }
  Set-Acl -Path "$raiz\$p" -AclObject $acl
}
```
O servidor, o antivírus e o backup rodam como SYSTEM, que não carrega INTERATIVO nem REDE: o volume fica baixo e só aparece quem entrou na VM ou leu pela rede (`\\<servidor>\C$`).

### Lista de contas e processos conhecidos
`<raiz>\segredos\sentinela.json` (fora do repositório). Acesso a arquivo (4663) só deixa de gerar item quando a conta **e** o processo estão na lista; a conta pode vir com ou sem domínio. Contas listadas também não geram o aviso de logon com privilégio (4672). Exemplo com nomes fictícios:
```json
{"contas": ["SERVIDOR\\operador.exemplo", "admin.exemplo"], "processos": ["explorer.exe", "robocopy.exe"]}
```
O ponto de leitura do log (último registro lido) fica no banco, na tabela de uma linha `sentinela_ponto` (issue #456; até lá eram linhas `seguranca.sentinela.ponto` na auditoria, que continuam lá), atualizada na mesma transação dos achados: rodada sem achado não acrescenta linha na auditoria. Como as tabelas de usuários e de sessões, a linha só muda pela aplicação (gatilhos da migração 063); apagar ou trocar esses gatilhos aparece no Monitoramento como "Proteção do ponto da sentinela removida". Duas rodadas ao mesmo tempo (dois servidores no mesmo banco) não regridem o ponto nem repetem achado: se a outra gravou ponto ou achado no meio, a que grava depois descarta o que leu. O arquivo de estado é gravado sob o mesmo lock de escrita, antes do commit (issue #478): quem enxerga o que a outra gravou no banco já lê o arquivo dela, e uma rodada atrasada não sobrescreve o arquivo de uma mais nova, então a falha de verificação também não sai duas vezes. Se o arquivo não puder ser gravado, os achados entram assim mesmo. `<raiz>\dados\sentinela.json` é só uma cópia, com as falhas em aberto e os avisos do dia. Na primeira leitura com sucesso a sentinela só marca o ponto de partida do log; não lê o histórico. Se a cópia for apagada, ficar ilegível ou apontar além do maior registro presente no log, a rodada seguinte grava o item crítico "Estado da sentinela apagado, ilegível ou alterado" e segue do ponto do banco, sem pular nenhum evento. Cópia à frente do banco, mas dentro do log, é o que fica depois de restaurar um snapshot (o banco volta, o arquivo não), e também o que fica se alguém copiar um snapshot por cima do banco: em vez do crítico, grava uma vez o item de atenção "Banco restaurado de uma cópia de segurança; log de segurança relido desde o registro N" e relê do ponto do banco restaurado, regravando os achados, os avisos de logon do dia e as falhas em aberto que o snapshot não tinha. Se nessa rodada a sentinela não conseguir ler o log, acusa, porque não dá para separar os dois casos. A SACL precisa auditar Delete (regra acima); a sentinela confere esse direito e acusa "SACL ausente" se faltar.

### O que vira item
- **4663** nas três pastas, agrupado por conta, processo, pasta e hora: "Leitura de segredos por explorer.exe (<conta>), 12 arquivos". `segredos` e `dados` são críticos, `cadastro` é ação.
- **4670** (permissão trocada nas três pastas): crítico.
- **4672** (logon com privilégio especial) de conta fora da lista e fora das contas de sistema: um item por conta por dia, atenção.
- **4698 a 4702** (tarefa criada, apagada, habilitada, desabilitada, alterada) com nome começando por `DashboardLotufo`: crítico. O próprio deploy mexe nessas tarefas; um item no horário de um deploy é esperado.
- **1102** (log limpo) e **4719** (política de auditoria alterada): crítico.
- A cada rodada, `auditpol /get` e a leitura da SACL conferem que a auditoria e a SACL continuam no lugar: "Auditoria de arquivos desligada", "Auditoria da alteração da política desligada" ou "SACL ausente em <pasta>" (crítico). Se a sentinela não consegue ler o log, a auditoria ou a SACL, vira item de atenção. Cada falha vira item quando começa e é regravada uma vez por dia enquanto durar, para não sumir do Monitoramento ao fim dos 7 dias com a sentinela ainda cega; corrigida e falhando de novo, avisa outra vez.

### Limites
Quem administra a VM pode desligar a auditoria ou limpar o log, mas cada uma dessas ações gera o próprio evento (4719, 1102), que a sentinela lê antes de perder o acesso. Parar o servidor para a sentinela (e o resumo diário some: tratado na issue de alertas). Eventos entre o fim da rodada e o início de uma limpeza do log podem se perder se o log for limpo antes da próxima rodada.

## Alertas de segurança por e-mail (issue #424)
- **Alerta na hora.** A cada dois minutos, cada item de nível crítico ou ação do cartão Segurança do Monitoramento que ainda não saiu vai por e-mail, assunto "Dashboard Lotufo: alerta de segurança: <mensagem>". Atenção não manda e-mail: fica no Monitoramento e no resumo. "Administrador ... entrou de uma origem nova" é ação (decisão de 08/11/2026). Cada e-mail é gravado em `alertas_seguranca_envios` antes de sair, e o mesmo item não sai duas vezes:
  - problema que continua aberto (proteção das tabelas, cadeia da auditoria, código diferente do deploy): um e-mail por episódio, mesmo com o servidor reiniciando; se o problema some e volta, sai de novo;
  - leitura de arquivos da sentinela: um e-mail por agregado (conta, processo, pasta e hora do evento), mesmo que a contagem cresça nas rodadas seguintes;
  - o resto: itens iguais na mesma hora de Cuiabá vão num e-mail só.
- **Marco.** A primeira rodada com `alertas_seguranca` no cadastro grava o marco; item de antes dele não vira e-mail (o primeiro deploy não manda o histórico). Depois do marco, o item que não saiu (conta desconectada, por exemplo) sai quando o envio voltar, enquanto estiver no bloco (7 dias).
- **Resumo diário.** A partir das 07:00 de Cuiabá, um por dia, mesmo vazio ("Nada a relatar"), assunto "Dashboard Lotufo: resumo de segurança de DD/MM/AAAA": os itens das últimas 24 horas e os críticos ainda abertos, os dias sem resumo desde o último que saiu ("Sem resumo em: ..."), o commit em produção, a última cópia de segurança por e-mail, a última leitura do log pela sentinela, o total de linhas da auditoria e a última linha com o hash. Servidor parado às 07:00: o resumo sai quando ele volta, no mesmo dia; o dia inteiro parado aparece no resumo seguinte.
- **Ancorar a auditoria.** Com a linha e o hash de um resumo, na VM: `cd <clone>\backend; python -m app.cli auditoria conferir --linha <N> --hash <hash>` (com `DASH_DB_PATH` do serviço) responde "confere" ou "não confere". Quem reescrever a auditoria inteira recalcula os hashes, e o hash enviado deixa de existir na cadeia.
- **Configurar (uma vez, depois do deploy da #424).** No `geral.yaml` do cadastro privado, acrescentar `alertas_seguranca: {para: [<e-mail do dono>], enviada_por: [<login do dono na dashboard>]}` e aplicar o cadastro (`cadastro aplicar --ensaio`, depois o real). O e-mail sai da conta Microsoft do primeiro usuário ativo com um login de `enviada_por`. Sem a chave, sem o usuário ou sem a conta conectada, nada sai: fica no log e o cartão E-mails automáticos do Monitoramento mostra o motivo (com o link para Minha conta quando falta conectar).
- **Falha.** Falha antes do envio tenta de novo dez minutos depois. Envio incerto, sem registro ou interrompido (o serviço caiu entre a gravação e o envio) não se repete sozinho: o cartão E-mails automáticos do Monitoramento fica em atenção e mostra "o e-mail nº N pode não ter saído (assunto)" até alguém resolver. Confira os Enviados da conta de quem envia e registre na VM: `python -m app.cli alertas conferir-envio --id <N> --saiu --usuario <seu login>` (está nos Enviados) ou `--nao-saiu` (o comando diz se ele sai de novo: resumo de outro dia, episódio fechado ou item que já saiu do bloco não saem mais). E-mail que saiu com certeza sem registro aparece como "saiu sem registro" e não aceita `--nao-saiu`: o servidor grava isso na linha (`envio_saiu_sem_registro_em`, issue #588), e o comando recusa lendo o banco; a rodada seguinte marca a linha como saída, mesmo depois de reiniciar. Se nem essa gravação passar (banco ocupado), a recusa só vale dentro do processo do servidor até a rodada seguinte gravar: enquanto o Monitoramento mostrar "saiu sem registro", não rode `--nao-saiu`. Código diferente do deploy só fecha o episódio quando a conferência volta a dizer igual (falha passageira do git não reenvia). Fica na auditoria. No modo cópia (instalação não autorizada) nada sai.

## Restaurar o banco a partir de um snapshot
O servidor oficial não sobe com o banco ausente ou sem nenhum usuário, para não começar do zero por cima do que sumiu; uma cópia da pasta também não sobe, se houver backup com dados. O motivo e o nome da cópia mais nova com dados ficam em `logs\dashboard.log` ("O arquivo do banco sumiu ou está vazio"), e o watchdog repete a tentativa a cada 3 minutos até a restauração.
1. Pausar o watchdog (`New-Item -ItemType File -Path C:\DashboardLotufo\watchdog.pause -Force | Out-Null`) e parar o servidor (tarefa agendada e qualquer uvicorn em 8080/8443).
2. Mover `dashboard.db`, `-wal` e `-shm` atuais para uma pasta de quarentena.
3. Copiar o snapshot escolhido para `C:\DashboardLotufo\dados\dashboard.db`. Se veio da cópia externa, antes conferir com `Get-FileHash` contra o `.sha256` ao lado dele. O snapshot local não tem `.sha256`: a conferência dele é o `integrity_check` do passo 4 (já foi ensaiado ao ser criado).
4. `backend\.venv\Scripts\python -c "import sqlite3; print(sqlite3.connect(r'C:\DashboardLotufo\dados\dashboard.db').execute('PRAGMA integrity_check').fetchone())"` → `('ok',)`.
5. Devolver os arquivos que o banco cita (todas as pastas de `PASTAS_ARQUIVOS`: notas, espelhos, modelos, evidências, certidões, protocolos, pleitos, curvas S, planilhas, FRC e as outras), da cópia local ou da externa (`<pasta externa>\arquivos`), sem apagar o que já está em `dados`: `cd backend; .venv\Scripts\python -c "from pathlib import Path; from app import backup; print(backup.restaurar_arquivos(Path(r'C:\DashboardLotufo\dados\backups\arquivos'), Path(r'C:\DashboardLotufo\dados')), 'arquivos copiados')"` (depois do passo que devolve o banco: as assinaturas dependem dele). Copia o que falta, relê pelo sha256 o que já está em `dados` e troca o estragado, e confere cada cópia. Se terminar com "arquivo(s) sem cópia", os arquivos daquelas pastas estão estragados também no backup (os nomes ficam em `logs\dashboard.log`): tentar a outra cópia (local ou externa). Única pasta sem o sha256 no nome: `assinaturas` (`usuario-<id>`, a imagem que cada pessoa sobe). Ela é reconciliada com o banco restaurado: para cada pessoa, fica no nome ativo só a imagem com o sha256 do último registro `correio.assinatura` dela nesse banco, venha de `dados` ou do backup (no backup, a versão `usuario-<id>.<sha256>` primeiro: a que valia no snapshot volta mesmo que a pessoa a tenha trocado depois, desde que uma passada dos arquivos a tenha visto; trocada de novo antes da passada seguinte, ela não chegou ao backup e cai no erro abaixo; #479). O que diverge, o que o banco diz removido e a assinatura de quem o banco não conhece vão para `dados\assinaturas\quarentena-<data>\` (nada se apaga). Quem ficou sem nenhuma cópia da assinatura vigente aparece no erro ("usuário N: nenhuma cópia tem a assinatura vigente no banco") e sobe a dela de novo. Cuidado: a reconciliação só conhece o que entrou no snapshot escolhido. Assinatura trocada ou tirada depois dele volta ao estado do snapshot sem nenhum aviso, então conferir com quem envia se a assinatura mudou depois do horário do snapshot.
6. Subir o servidor e apagar o `watchdog.pause`; as migrações pendentes rodam sozinhas em `create_app()`. A sentinela relê o log de Segurança do ponto gravado no snapshot e grava o item de atenção "Banco restaurado de uma cópia de segurança", sem o crítico de estado alterado (seção "Sentinela").

## Cópia de segurança por e-mail
Uma vez por semana (primeira rodada do backup depois de 7 dias da cópia anterior) e a qualquer hora pelo botão "Gerar cópia de segurança por e-mail agora" no cartão Cópia de segurança por e-mail de Administração › Monitoramento (só admin), o servidor gera `dados\backups\dono\dashboard-dono-AAAAMMDD-HHMMSS.tar.age` (+ `.sha256`; ficam as 4 mais recentes). É um `.tar` cifrado no formato age (X25519) para a chave pública do dono, com o último snapshot válido, a pasta `segredos` e o clone do cadastro (sem `.git`). O `.tar` é montado em memória: nada em claro vai ao disco. A chave privada nunca está no servidor; o código recusa chave privada como configuração e não decifra nada.
- **Configurar (uma vez).** No Mac: `cd backend; python -m app.cli dono gerar-chave --saida <pasta>` (ou `rage-keygen`). Guarde `chave-privada-dono.txt` no cofre do dono e leve **só** a pública para a VM, em `<raiz>\segredos\chave-publica-dono.txt` (a variável `DASH_CHAVE_PUBLICA_DONO` aponta outro arquivo). Sem a chave pública nada é gerado e o cartão mostra "Não configurada".
- **Por e-mail (issue #420).** Logo depois de cada cópia gerada (a semanal e a do botão), o `.tar.age` vai como anexo para `copia_dono.para` do `geral.yaml`, da conta Microsoft do primeiro usuário ativo com um login de `copia_dono.enviada_por` (como a cobrança de certidões). Acima de 24 MB vai em partes, um e-mail por parte (`<arquivo>.part01`, `.part02`...), assunto "Dashboard Lotufo: cópia de segurança por e-mail de DD/MM/AAAA (parte N de M)"; o corpo de cada e-mail traz a data, o tamanho e o sha256 do arquivo inteiro. A mesma cópia sai uma vez só; de novo, só pelo "Reenviar por e-mail" do cartão (manda a mais recente inteira). Sem `copia_dono` no cadastro, sem usuário ativo com o login ou sem a conta dele conectada (Minha conta), nada sai: fica no log e o cartão mostra `ultimo_envio_copia_dono_erro`. Reserva presa (e-mail que pode ter saído sem registro): conferir os Enviados da conta e, no cartão, clicar "Reenviar por e-mail": a recusa traz a janela do envio retido (só admin; por baixo, `POST /api/envios/liberar` com `tabela: copia_dono_envios` e o `id` do 409). Se o e-mail não consta, "Liberar envio", com o motivo e a declaração; se consta, "O e-mail consta nos Enviados: encerrar": a parte conta como enviada e não sai de novo. Quando o próprio sistema sabe que o e-mail saiu e só o registro falhou, o botão é "Concluir registro", sem motivo. A reserva presa há mais de 15 minutos, de qualquer cópia (inclusive de uma anterior, com o arquivo já apagado), aparece direto no cartão com o "Liberar envio" (janela "Liberar envio da cópia de segurança por e-mail", com as mesmas saídas) ou o "Concluir registro", sem clicar em "Reenviar" (issue #482); a tela diz qual parte está presa e o assunto a procurar nos Enviados. Resolvida, o cartão passa à próxima parte presa, se houver, e o alerta some quando não sobra nenhuma. A reserva de uma cópia anterior não trava o reenvio da mais recente. Cada "Reenviar" grava `copia_dono.reenviar` na auditoria duas vezes: `resultado: iniciado`, com quem clicou, junto da reserva (antes do primeiro e-mail), e o resultado da rodada depois dela; um "iniciado" sem o resultado depois é rodada que caiu no meio. A rodada em curso renova a reserva das partes que faltam a cada parte enviada, então só a rodada parada passa dos 15 minutos. Depois de reiniciar o servidor, a cópia mais recente que não saiu inteira por e-mail continua acusada no cartão (lida do banco), e a rodada que ficou reservada há mais de 15 minutos (queda no meio, envio incerto) aparece como "envio da cópia de DD/MM/AAAA interrompido: confira os Enviados e libere ou encerre o envio", ou, se o sistema sabe que o e-mail saiu, "a cópia de DD/MM/AAAA saiu por e-mail, mas falta concluir o registro do envio". Só sai arquivo cifrado (cabeçalho age) que confere com o `.sha256` gravado ao lado; outro arquivo com o nome da cópia é recusado e nada é enviado.
- **Configurar o e-mail (uma vez, depois do deploy da #420).** No `geral.yaml` do cadastro privado, acrescentar `copia_dono: {para: [<e-mail do dono>], enviada_por: [<login do dono na dashboard>]}` e aplicar o cadastro (`cadastro aplicar --ensaio`, depois o real; seção "Cadastro versionado"). Conferir no cartão, com "Reenviar por e-mail", que o e-mail chega.
- **Monitoramento.** `/api/health` e o cartão mostram `ultima_copia_dono` e `ultima_copia_dono_erro`; mais de 8 dias sem cópia põe o cartão em atenção, com a linha na faixa do alto (`monitoramento.situacao`, `docs/adr/0026`; a cópia por e-mail nunca chega a falha nem ao sino). Os nomes de código (`copia_dono`, `/api/admin/copia-dono`) ficaram.
- **Abrir no Mac.** Baixar o anexo (em partes: `cat <arquivo>.tar.age.part* > <arquivo>.tar.age`) e conferir com `shasum -a 256` contra o sha256 do e-mail. Copiar o `.tar.age` (conferir o `.sha256`) e `rage -d -i <chave privada> <arquivo>.tar.age > pacote.tar`; `tar -xf pacote.tar` traz `banco/`, `segredos/` e `cadastro/`. Siga "Restaurar o banco a partir de um snapshot" com o `.db` de `banco/`.

## HTTP ou HTTPS
Decisão de 05/11/2026 (issue #425), que reabre a de 02/09/2026 (HTTP na rede interna): produção em **HTTPS na porta 8080**
(`https://<vm>:8080`), para a senha de quem usa a dashboard não passar em claro pela rede da empresa. A tarefa roda **sem**
`-SemTls`; o uvicorn serve com o par de `<raiz>\segredos\tls` e `http://<vm>:8080` deixa de servir a aplicação (a porta só fala
TLS). Sem `DASH_SEM_TLS` o cookie de sessão sai com `Secure`; o `/api/health` mostra `tls: true` quando o pedido chegou por
HTTPS. `-SemTls` continua nos scripts para voltar atrás (HTTP, cookie sem `Secure`, `tls: false`).

**Certificado.** Autoassinado, de `scripts\gerar_certificado.ps1`, 5 anos, emitido para o nome curto da VM, o nome DNS completo,
`localhost` e o IP (SAN). Fica em `<raiz>\segredos\tls\cert.pem` e `chave.pem`, fora do clone (o deploy não o toca) e com a
ACL de `segredos` (só SYSTEM e Administradores; o script trava as pastas antes de gravar a chave). O `cert.pem` é público e é o
que vai para os navegadores; a `chave.pem` nunca sai da VM. Gerar de novo troca o par inteiro (o anterior só sai depois que o
novo está no lugar) e pede reimportar o `cert.pem` nos PCs.

**Gerar de novo com a produção em HTTPS**: o uvicorn no ar segue com o par antigo até reiniciar, e o watchdog, que relê o
`cert.pem`, passa a recusar o certificado antigo e reinicia a produção sem aviso. Por isso: sentinela
(`New-Item -ItemType File -Path C:\DashboardLotufo\watchdog.pause -Force | Out-Null`), `gerar_certificado.ps1`, logo depois
`Stop-ScheduledTask DashboardLotufo`; `Get-NetTCPConnection -LocalPort <porta> -State Listen` vazio (se sobrar o uvicorn órfão,
`Stop-Process -Id <OwningProcess> -Force` nele, como o deploy faz; incidente de 21/09/2026: o antigo seguiria na porta com o
certificado velho e o novo morreria com WinError 10048); `Start-ScheduledTask DashboardLotufo`; `saude_local.ps1 -Porta <porta>`
200; apagar o sentinela e reimportar o `cert.pem` nos PCs (a operação vê aviso até reimportar).

**Chave do HTTPS recusada** (issue #517): antes do sentinela e do checkout, o `deploy.ps1` em HTTPS carrega `cert.pem` e
`chave.pem` com o Python da venv do pinado, do mesmo jeito que o uvicorn (`ssl.SSLContext` + `load_cert_chain`). Se a chave não
abre, não forma par com o certificado ou está cifrada (o uvicorn não recebe senha), o deploy para com "certificado e chave do
HTTPS nao formam par ... motivo: ..." e nada foi alterado: a produção no ar segue com o par que já carregou, e o watchdog não foi
pausado. **Não reiniciar a tarefa** (o processo novo não subiria em HTTPS) e resolver logo: o watchdog reinicia a produção se a
saúde falhar, e aí ela fica fora. Ler o motivo antes de mexer no par: `SSLError ... KEY_VALUES_MISMATCH` é chave de outro par;
"chave cifrada nao e' aceita" é chave com senha, mesmo vazia (gerar sem senha); outro `SSLError` é arquivo corrompido;
`PermissionError` ou `FileNotFoundError` é ACL ou arquivo, não o par; e erro antes disso (o Python da venv nem roda) é o pinado,
não o certificado. A conferência tem 30 s: "conferencia do par do HTTPS nao terminou" é o Python da venv travado (antivírus,
disco), não o par; nada foi alterado, e o deploy pode ser tentado de novo. Para o par: conferir se alguém trocou um dos dois
arquivos em `<raiz>\segredos\tls`; se existir a cópia do par certo, pôr os dois de volta; senão, gerar de novo pelo procedimento
acima ("Gerar de novo com a produção em HTTPS"), que troca o par inteiro e reinicia a produção. Depois, rodar o deploy outra vez.

**Permissao do par do HTTPS recusada** (issue #534): logo depois do par, ainda antes do sentinela e do checkout, o
`deploy.ps1` em HTTPS confere a ACL de `<raiz>\segredos\tls`, `cert.pem` e `chave.pem` com a mesma função que o
`rodar_producao.ps1` usa na subida (`Assert-AclSomenteSistemaEAdmins`, de `scripts\comum_acl.ps1`): dono e permissões só de
SYSTEM e Administradores, sem herança de outro principal. Arquivo reposto por cópia pelo Explorer ou por restauração de backup
costuma trazer permissão a mais; abre e casa para o administrador que roda o deploy. A recusa é **preventiva**: sem o RM
ligado, o `rodar_producao.ps1` recusaria subir o commit novo e o rollback com essa permissão; com o RM ligado
(`-RmSenhaArquivo` em `<raiz>\segredos\rm.txt`, a configuração da produção) a subida reaplica a ACL de `segredos` inteira
(`icacls ... /reset /T` e dono Administradores) antes de conferir, e conserta sozinha a permissão a mais. O deploy não conta
com isso e para com "permissao do par do HTTPS alem de SYSTEM e Administradores em ..." e nada foi alterado: a produção no ar
segue, e o watchdog não foi pausado. Corrigir a permissão antes de qualquer reinício (sem o RM ligado, a subida recusaria).
O "Detalhe" da mensagem lista o principal ou o dono indevido. Corrigir num PowerShell elevado, no caminho citado
(a pasta e os dois arquivos, nessa ordem):
`icacls "<raiz>\segredos\tls" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`,
`icacls "<raiz>\segredos\tls\*" /reset /T /Q` (os `.pem` passam a herdar só da pasta) e
`icacls "<raiz>\segredos\tls" /setowner "*S-1-5-32-544" /T`. Se o detalhe citar ACE explícita de terceiro na pasta, ela
sobrevive ao primeiro comando: `icacls "<raiz>\segredos\tls" /remove:g "<principal listado>"` antes. Depois, rodar o deploy
outra vez.

**Watchdog com problema no conferidor**: `cert.pem` ausente ou ilegível, ou o C# da saúde bloqueado (antivírus no `Add-Type`),
não reinicia a produção: o `watchdog.log` registra "CONFERIDOR com problema, producao NAO reiniciada: <motivo>" a cada rodada,
até ser resolvido.

**Watchdog e o servidor órfão** (issue #480): o `Stop-ScheduledTask` não mata o uvicorn (incidente de 21/09/2026). Depois de
parar a tarefa e antes de iniciá-la, o watchdog confere quem escuta a porta da URL de saúde; se for o uvicorn da dashboard
(linha de comando com `-m uvicorn --factory app.main:create_app` e `--port <porta>`, como o `rodar_producao.ps1` sobe),
confere de novo o sentinela e o dono da porta e só então encerra o processo, registrando "servidor orfao na porta <porta>
(PID <pid>, ...) -> encerrando" no `watchdog.log`. Se a porta for de outro processo, continuar ocupada depois de encerrar,
mudar de dono no meio ou a consulta da porta falhar, registra o motivo ("porta <porta> ocupada pelo PID <pid> ... -> nada
iniciado", "FALHA ao consultar a porta ..."), não inicia a tarefa e sai com 1: resolver à mão quem segura a porta.

**Saúde na própria máquina.** Watchdog, deploy e `scripts\saude_local.ps1` falam com `https://localhost:<porta>` aceitando
**só** o certificado da instalação: comparam o thumbprint do certificado apresentado com o de `<raiz>\segredos\tls\cert.pem`
(`scripts\comum_tls.ps1`). A verificação não é desligada em lugar nenhum, e o pedido só sai para `localhost`. O `deploy.ps1` lê o
modo da tarefa (com `-SemTls` nos argumentos, HTTP; sem, HTTPS) e, no HTTPS, não começa sem o `cert.pem` ("certificado do HTTPS
nao encontrado", nada alterado) e recusa, antes do checkout, um alvo anterior à #425 ("anterior ao HTTPS ... volte para HTTP
antes"). O `instalar_watchdog.ps1` lê modo, porta e raiz da tarefa principal: `-Porta` e `-Raiz` omitidos vêm dela, e modo,
porta ou raiz diferentes abortam antes de registrar. O watchdog relê o `cert.pem` a cada rodada: certificado trocado não pede
reinstalar o watchdog.

**Firewall.** A regra da porta continua a mesma (TCP 8080 só de faixas privadas, seção "Mudar de servidor"); o nome dela diz
"HTTP", mas o que ela libera é a porta. Numa instalação nova, como administrador:
```
New-NetFirewallRule -DisplayName "Dashboard Lotufo 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Domain,Private -RemoteAddress 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
```

### Corte para HTTPS (uma vez, pelo dono, depois do merge da #425)
Feito pela skill `deploy`, avisando a operação do endereço novo. Parada de um a dois minutos. **Fazer os passos 5 a 7 antes do
expediente, com 12 horas sem ninguém entrar por HTTP**: a sessão dura 12 horas no servidor (`SESSAO_HORAS`) e o cookie de quem
entrou por HTTP passou em claro pela rede; com o corte depois desse intervalo, nenhuma sessão aberta em HTTP sobrevive e todos
entram de novo por HTTPS. Não há comando para derrubar todas as sessões de uma vez (`redefinir-senha` derruba as de uma pessoa).
1. **Deploy normal** do commit com a #425 (skill `deploy`). A tarefa ainda tem `-SemTls`: o deploy confere a saúde por HTTP,
   como antes, e o diretório pinado passa a ter os scripts novos. Nada muda para a operação.
2. **Gerar o certificado** na VM, como administrador, de `C:\DashboardLotufo\app`:
   `scripts\gerar_certificado.ps1 -Raiz C:\DashboardLotufo -NomeCurto <vm> -NomeDns <vm>.<domínio> -Ip <ip da vm>`. Conferir no fim
   as linhas "Nomes no certificado" (os três nomes e o IP) e "Valido ate" (5 anos), e guardar o thumbprint impresso.
3. **Ensaio da leitura do certificado**, antes de parar nada: `scripts\saude_local.ps1 -Porta 8080 -SemTls` dá 200 (a produção
   segue em HTTP). Num PowerShell de administrador, em `C:\DashboardLotufo\app`:
   `. .\scripts\comum_tls.ps1; Initialize-DashSaudeLocal; Get-ThumbprintDoCertificado -Caminho C:\DashboardLotufo\segredos\tls\cert.pem` imprime o mesmo
   thumbprint do passo 2, e `[DashSaudeLocal]::Pedir("https://<vm>:8080/api/health", "<thumbprint>", 5000)` **recusa** ("so' fala
   com localhost").
4. **Certificado nos PCs da operação** (seção abaixo), antes do corte, para ninguém ver aviso.
5. **Trocar a tarefa**: sentinela (`New-Item -ItemType File -Path C:\DashboardLotufo\watchdog.pause -Force | Out-Null`); anotar os
   argumentos de hoje (`(Get-ScheduledTask DashboardLotufo).Actions.Arguments`); `Stop-ScheduledTask DashboardLotufo`;
   `Get-NetTCPConnection -LocalPort 8080 -State Listen` vazio (se sobrar o uvicorn órfão, `Stop-Process` nele, como o deploy faz);
   `scripts\instalar_autostart.ps1 -AppDir C:\DashboardLotufo\app` com **os mesmos** parâmetros anotados (`-Raiz`, `-Porta 8080`,
   `-BackupExterno`, `-RmUsuario`, `-RmSenhaArquivo`, `-RmHttpInseguro`, `-GraphClientId`, ...) **menos `-SemTls`**;
   `scripts\instalar_watchdog.ps1` (sem `-SemTls`; porta e raiz vêm da tarefa recém-instalada); `Start-ScheduledTask DashboardLotufo`.
6. **Conferir na VM**: `scripts\saude_local.ps1 -Porta 8080` → 200 com `banco: ok`, `tls: true` e `instalacao: autorizada`;
   ensaio da recusa, no mesmo PowerShell do passo 3: `[DashSaudeLocal]::Pedir("https://localhost:8080/api/health",
   "0000000000000000000000000000000000000000", 5000)` **falha** (thumbprint que não é o da instalação) e com o thumbprint do passo
   2 devolve `StatusCode 200`; `(Get-ScheduledTask DashboardLotufoWatchdog).Actions.Arguments` com `https://localhost:8080` e
   `-Certificado`. Apagar o sentinela; três minutos depois, `C:\DashboardLotufo\logs\watchdog.log` sem "SEM RESPOSTA" novo.
   Se a saúde não vier, "Voltar atrás" abaixo.
7. **Conferir num PC da operação** com o certificado importado: `https://<vm>:8080` abre sem aviso; login funciona; nas
   ferramentas do navegador (F12 › Aplicativo › Cookies) o cookie `sessao` está com `Secure`; `http://<vm>:8080` não abre a dashboard.
8. Avisar a operação do endereço novo (`https://<vm>:8080`) e trocar o endereço do robô do SIGA (seção "Monitor do SIGA").

**Voltar atrás**: sentinela, `Stop-ScheduledTask DashboardLotufo`, `Get-NetTCPConnection -LocalPort 8080 -State Listen` vazio
(se sobrar o uvicorn órfão, `Stop-Process` nele, como no passo 5), `instalar_autostart.ps1` com os mesmos parâmetros **mais
`-SemTls`**, `instalar_watchdog.ps1 -SemTls`, `Start-ScheduledTask DashboardLotufo`, `saude_local.ps1 -Porta 8080
-SemTls` 200, apagar o sentinela e avisar a operação de que o endereço volta a `http://<vm>:8080`.

**Deploy para um commit anterior à #425** com a tarefa já em HTTPS: o `rodar_producao.ps1` antigo procura o certificado em
`C:\DashboardLotufo\app\certs`, que não existe, e o servidor não sobe; o `watchdog.ps1` antigo não conhece o `-Certificado` que
a tarefa dele passa e para sem nada no `watchdog.log`. Por isso o `deploy.ps1` em HTTPS recusa esse alvo antes do backup e do
checkout ("deploy abortado antes do checkout: ... anterior ao HTTPS ... volte para HTTP antes"), e a produção segue no commit
de antes. Para ir a um commit desses: "Voltar atrás" primeiro, depois o deploy. O rollback automático volta para o commit que
estava no ar, que já tem a #425. À mão (`git checkout` no pinado sem o `deploy.ps1`), vale o mesmo cuidado.

## Certificado nos navegadores
O certificado é autoassinado: cada PC da operação precisa confiar nele uma vez. Instalação à mão pelo dono, sem GPO
(decisão de 05/11/2026):
1. Copiar `C:\DashboardLotufo\segredos\tls\cert.pem` da VM (só o `cert.pem`, que é público; nunca a `chave.pem`) para o PC,
   pelo Mac (`scp`) ou por RDP.
2. No PC, num PowerShell de administrador:
   `Import-Certificate -FilePath <pasta>\cert.pem -CertStoreLocation Cert:\LocalMachine\Root` (o Windows pede confirmação
   por ser raiz autoassinada). Conferir com `Get-ChildItem Cert:\LocalMachine\Root | Where-Object Thumbprint -eq <thumbprint>`.
3. Fechar e abrir o navegador e abrir `https://<vm>:8080`: sem aviso. Chrome e Edge usam o repositório do Windows; Firefox
   precisa de `security.enterprise_roots.enabled = true` em `about:config` ou da importação em Configurações › Certificados.
4. No Mac (fora do domínio, pelo IP ou por linha no `hosts`): **o Safari não abre**. O macOS recusa certificado TLS com validade
   acima de 825 dias mesmo confiado à mão, e o da dashboard tem 5 anos (decisão do dono). Conferido em 05/11/2026 com
   `security verify-cert -c cert.pem -r cert.pem -p ssl -s <nome>`, que deu `CSSMERR_TP_CERT_SUSPENDED` para 5 anos e passou
   para 800 dias. No Mac, usar o Firefox, com o `cert.pem` importado em Configurações › Privacidade e Segurança › Certificados ›
   Autoridades, marcando "Confiar nesta CA para identificar sites". O Chrome do Mac não foi conferido.

Certificado gerado de novo (troca de VM, nome ou IP, ou fim dos 5 anos): repetir em cada PC; o antigo pode ser apagado do
repositório "Autoridades de Certificação Raiz Confiáveis" pelo thumbprint.

## Contas
- Primeiro administrador (num servidor novo sem banco copiado, antes da primeira subida: o servidor oficial não sobe com o banco sem nenhum usuário): `cd backend; $env:DASH_DB_PATH='C:\DashboardLotufo\dados\dashboard.db'; .venv\Scripts\python -m app.cli criar-admin --nome ... --email ...`. A senha é pedida sem eco, com no mínimo 10 caracteres.
- Demais usuários (inclusive o segundo administrador): tela Administração → Usuários.
- Senha esquecida: não há reset pela tela hoje; criar outro usuário e desativar o antigo. Dívida registrada.
- Mexer em usuário ou sessão direto no banco não funciona, por desenho (issue #422): criar ou apagar uma conta, mudar
  qualquer coluna dela fora o contador de senha errada (`tentativas_falhas`, `bloqueado_ate`), e criar, mudar ou apagar
  uma sessão pelo `sqlite3`, DB Browser ou script avulso falha com "no such function: dash_conexao_app" e nada muda (os
  gatilhos da migração 062 só deixam passar a conexão da aplicação). Use a tela Administração → Usuários ou
  `python -m app.cli` (`criar-admin`, `desbloquear`, `redefinir-senha`). **Limite conhecido:** a proteção para o
  `sqlite3`, o DB Browser e o script comum; um script Python que registre ele mesmo a função `dash_conexao_app` passa
  pelos gatilhos, e apagar a linha final da auditoria não quebra a cadeia (a âncora fora do banco é a issue #424).
  Apagar ou trocar esses gatilhos, ou adulterar a cadeia da auditoria, aparece em Administração › Monitoramento, cartão Segurança na
  conferência seguinte (de hora em hora e no boot), como "Proteção da tabela de usuários removida", "Proteção da
  tabela de sessões removida" ou "Cadeia da auditoria quebrada", e a proteção removida vira "Alerta de segurança" na
  auditoria (uma vez por incidente; "Alerta de segurança resolvido" quando volta). Para repor os gatilhos: o comando do
  parágrafo seguinte e reiniciar o serviço (a migração recria os seis).
- **Rollback para um commit anterior à issue #422** (automático do `deploy.ps1` ou à mão): o código antigo não
  registra `dash_conexao_app`, e com os gatilhos no banco ninguém entra (o login cria sessão) nem se cria ou altera
  usuário, embora o `/api/health` responda 200. Logo depois do rollback, com o serviço parado, no diretório `backend`
  do diretório pinado: `.venv\Scripts\python -c "import sqlite3; c=sqlite3.connect(r'C:\DashboardLotufo\dados\dashboard.db'); c.executescript('DROP TRIGGER IF EXISTS usuarios_protecao_insert; DROP TRIGGER IF EXISTS usuarios_protecao_delete; DROP TRIGGER IF EXISTS usuarios_protecao_update; DROP TRIGGER IF EXISTS sessoes_protecao_insert; DROP TRIGGER IF EXISTS sessoes_protecao_delete; DROP TRIGGER IF EXISTS sessoes_protecao_update;'); c.execute('DELETE FROM schema_migrations WHERE nome=?', ('062_protecao_usuarios.sql',)); c.commit(); print('gatilhos:', c.execute('SELECT COUNT(*) FROM sqlite_master WHERE type=? AND tbl_name IN (?, ?)', ('trigger', 'usuarios', 'sessoes')).fetchone()[0], 'migracao 062:', c.execute('SELECT COUNT(*) FROM schema_migrations WHERE nome=?', ('062_protecao_usuarios.sql',)).fetchone()[0])"`.
  Tem que imprimir `gatilhos: 0 migracao 062: 0`; outra coisa, não suba e refaça. Sem aspas duplas nem `$` dentro do
  comando, de propósito: o PowerShell repassa o texto ao Python sem mexer. Depois, subir o serviço. O próximo deploy
  de um commit com a #422 recria os gatilhos. Esse rollback também volta para antes da #456: o passo do item seguinte
  vem **antes** de voltar o código (o comando dele é do código novo); este, depois.
- **Rollback para um commit anterior à issue #456** (automático do `deploy.ps1` ou à mão): o código antigo lê e grava o
  ponto de leitura da sentinela só na auditoria, e a tabela `sentinela_ponto` ficaria parada. Sem este passo, o código
  antigo partiria do último ponto da auditoria (de antes do deploy da #456), acusaria "Estado da sentinela apagado,
  ilegível ou alterado" e repetiria os achados desde então; e o deploy seguinte acharia a migração 063 já aplicada.
  O `deploy.ps1` faz este passo sozinho quando sai de um commit com a migração 063 para um sem ela, no rollback por
  saúde e no deploy com `-Ref` de um commit antigo: para o serviço e roda o comando abaixo com o código atual, antes do
  checkout do antigo (no `-Ref`, o serviço fica parado durante o build; se o build falhar, religa o commit anterior).
  Se o comando falhar, o `deploy.ps1` avisa e segue; aí rodar à mão. À mão: criar o sentinela do watchdog
  (`New-Item -ItemType File -Path C:\DashboardLotufo\watchdog.pause -Force | Out-Null`; sem ele o watchdog religa o
  código novo em até 3 minutos e a 063 volta), parar o serviço e, **antes** de voltar o código (o comando é do código
  com a #478), no diretório `backend` do diretório pinado: `.venv\Scripts\python -m app.cli sentinela antes-da-456 --banco C:\DashboardLotufo\dados\dashboard.db`.
  Ele grava o ponto da tabela como linha `seguranca.sentinela.ponto` da auditoria (pela aplicação, a cadeia continua
  válida; se a última linha dessas for posterior à última mudança da tabela, ela fica, porque o código antigo já
  rodou; a ordem é a do tempo, nunca a do número, que recomeça quando o log é limpo) e, na mesma transação, apaga a tabela, os gatilhos e a linha da 063 em `schema_migrations`. Tem que terminar
  com `sentinela_ponto: 0 migracao 063: 0`; outra coisa, não suba e refaça. Repetir não faz mal. Se o código antigo
  já subiu sem este passo, o alarme e a repetição já saíram e ele já grava o ponto na auditoria; falta só tirar a
  tabela parada, com o serviço parado, pelo código que está lá: `.venv\Scripts\python -c "import sqlite3; c=sqlite3.connect(r'C:\DashboardLotufo\dados\dashboard.db'); c.executescript('DROP TRIGGER IF EXISTS sentinela_ponto_protecao_insert; DROP TRIGGER IF EXISTS sentinela_ponto_protecao_delete; DROP TRIGGER IF EXISTS sentinela_ponto_protecao_update; DROP TABLE IF EXISTS sentinela_ponto;'); c.execute('DELETE FROM schema_migrations WHERE nome=?', ('063_sentinela_ponto.sql',)); c.commit(); print('sentinela_ponto:', c.execute('SELECT COUNT(*) FROM sqlite_master WHERE tbl_name=?', ('sentinela_ponto',)).fetchone()[0], 'migracao 063:', c.execute('SELECT COUNT(*) FROM schema_migrations WHERE nome=?', ('063_sentinela_ponto.sql',)).fetchone()[0])"`,
  com a mesma saída. Depois, subir o serviço e apagar o sentinela do watchdog. O próximo deploy de um commit com a #456 recria a tabela e os gatilhos, a partir do último ponto da auditoria.
- **Rollback para um commit anterior à migração 097** (critério de encerramento do SIGA, issue #841, PR #879; automático do `deploy.ps1` ou à mão): não precisa de passo no banco. O código antigo sobe sobre o banco já migrado (o executor de migrações só aplica arquivo que existe e ainda não está em `schema_migrations`, e a 097 continua registrada lá) e simplesmente não conhece `siga_encerramentos`, `siga_leituras.sem_movimentacoes` nem as colunas `siga_processos.medicao_vinculada_*`. O que muda no quadro do SIGA enquanto o código antigo estiver no ar: (1) os processos **encerrados à mão** voltam ao quadro, porque o código antigo só reconhece como encerrado o ligado a medição recebida e o arquivado; o **juntado** e o **sobrestado** (que a #879 passou a ler da situação) também deixam de valer; (2) a **leitura vazia** deixa de ser descartada: a última leitura, mesmo sem movimentações, volta a valer como a situação do processo; (3) o vínculo que alguém desfez pela tela deixa de ser respeitado: a próxima leitura do robô pode religá-lo pelo número igual, e o processo sem vínculo volta a ser lido como "Outros". Nada se perde: os encerramentos, os vínculos (com quem e quando) e as leituras ficam gravados, e as leituras vazias seguem marcadas. Ao voltar o código novo, o encerramento ainda em aberto e sem movimentação posterior volta a valer, e a leitura vazia volta a ser descartada. **Não confirmado no código:** a leitura que o código antigo gravar durante o recuo entra com `sem_movimentacoes = 0` (o padrão da coluna), então uma leitura vazia gravada nesse intervalo vale como situação também depois da volta, e um vínculo feito pelo código antigo fica sem a marca de quem e quando; e o efeito na tela (o que a pessoa vê no quadro) foi deduzido do código, não visto rodando o commit anterior sobre o banco migrado.

## Variáveis de ambiente
`DASH_DB_PATH` (obrigatória fora de dev), `DASH_DEV` (só dev; libera o caminho padrão `dados/dashboard.db` e sobe a instalação como `dev`), `DASH_INSTALACAO_ARQUIVO` (troca o caminho do arquivo da instalação assinada), `DASH_SEM_TLS` (produção HTTP: cookie sem `secure`; só com `-SemTls`, fora da produção desde o corte da issue #425), `DASH_LOG_DIR` (logs em arquivo), `DASH_ROTA_LENTA_MS` (a partir de quantos ms a linha de tempo de uma rota da API sai como aviso "rota lenta" no log; padrão 1000, issue #1008), `DASH_BACKUP_EXTERNO` (cópia diária), `DASH_CHAVE_PUBLICA_DONO` (cópia de segurança por e-mail), `DASH_SEM_JOBS`, `DASH_SEM_FRONTEND`, `DASH_DIST_PATH`, `DASH_SEM_LEITOR_PRONTO=1` (desliga os dois leitores de PDF já abertos; ver "Riscos conhecidos"). RM (fase 5): `DASH_RM_URL`, `DASH_RM_USUARIO`, `DASH_RM_SENHA_ARQUIVO` (ou `DASH_RM_SENHA`, só dev), `DASH_RM_SISTEMA` (padrão `F`), `DASH_RM_HTTP_INSEGURO=1` (aceita URL http://, ver seção TOTVS RM), `DASH_RM_CONSULTA_NF` / `DASH_RM_CONSULTA_BAIXA` (padrão `DASH10` / `DASH11`), `DASH_RM_CONSULTA_CUSTO` / `DASH_RM_CONSULTA_ESTOQUE` (padrão `DASH25` / `DASH26`), `DASH_RM_SIMULADOR` (pasta com `<CODIGO>.json`, dev/teste). Microsoft 365 (só envio de e-mail): `DASH_GRAPH_CLIENT_ID`, `DASH_GRAPH_TENANT` (passar o tenant explícito, ver "Envio de e-mail"), `DASH_GRAPH_TOKENS_DIR` (um token por pessoa), `DASH_GRAPH_SIMULADOR` (pasta onde o envio é gravado em vez de sair, dev/teste; a resposta simulada do órgão é um `.json` em `respostas/<conversa>/`), `DASH_EMAIL_REAL_EM_DEV=1` (só com `DASH_DEV=1`: libera o e-mail real em dev, que sem ela e sem simulador é recusado; issue #707). Links de arquivo grande no protocolo: `DASH_SHAREPOINT_HOSTS` (hosts do OneDrive/SharePoint aceitos, separados por vírgula; sem ela todo link é recusado, ver "Envio de e-mail", item 9). Monitor do SIGA: `DASH_SIGA_TOKEN_ARQUIVO`, `DASH_SIGA_LINK_MODELO`, `DASH_SIGA_TAREFA` (ver "Monitor do SIGA"). Radar de licitações: `DASH_RADAR_TOKEN_ARQUIVO` (ver "Radar de licitações"). Nenhuma chave de serviço pago: o produto não chama API paga (spec §15); o RM e o Microsoft 365 já são da empresa.

## TOTVS RM (fase 5, leitura)
A sincronização roda a cada hora (e no boot) quando `DASH_RM_URL`, `DASH_RM_USUARIO` e a senha estão definidos; sem eles o sistema segue com NF e recebimento registrados à mão. Botão "Sincronizar agora" e reconciliação em Administração → TOTVS RM.

1. **Conta de serviço** no RM (TI): usuário só de leitura, com acesso à aplicação Fluxus e às consultas abaixo. O usuário da API é o **código do usuário** do RM (ex.: `<código do usuário no RM>`, que pode ter espaço), não o login do Windows. A senha viaja em Basic **sobre HTTP** na LAN (porta da API). O cliente **recusa `http://` por padrão**: ligar com HTTP exige `DASH_RM_HTTP_INSEGURO=1` (`rodar_producao.ps1 -RmHttpInseguro`), decisão consciente do operador — conta dedicada, permissão mínima, e HTTPS no host do RM (ou túnel TLS) como pedido à TI.
2. **Senha em arquivo**: `C:\DashboardLotufo\segredos\rm.txt` (uma linha, UTF-8). `rodar_producao.ps1 -RmUrl <url da API do RM> -RmUsuario '...' -RmSenhaArquivo C:\DashboardLotufo\segredos\rm.txt` endurece a ACL da pasta `segredos` (SYSTEM + Administradores) antes de subir. Nunca colocar a senha na tarefa agendada nem no repositório. **O endereço da API** (`http://<servidor-rm>:<porta-da-api>`) também não está no repositório: ao reinstalar a tarefa, passe `instalar_autostart.ps1 -RmUrl ...` junto com `-RmUsuario` e `-RmSenhaArquivo`, ou crie `C:\DashboardLotufo\segredos\rm-endereco.txt` (uma linha) ou a variável `DASH_RM_ENDERECO` no nível da máquina. Sem nenhum dos três, o servidor sobe com o RM desligado e um aviso no log.
3. **Consultas SQL cadastradas** no RM (Serviços Globais → Gestão → Visões de Dados; aplicação RM Fluxus, "visível a todas as coligadas", todas com `(NOLOCK)`):

   `DASH10` — notas fiscais dos últimos 24 meses, todas as coligadas:
   ```sql
   SELECT M.IDMOV, M.CODCOLIGADA, M.NUMEROMOV, M.SERIE, M.DATAEMISSAO, M.VALORBRUTO,
          M.CODTMV, M.STATUS, M.CAMPOLIVRE1, M.CODCCUSTO, F.NOMEFANTASIA AS TOMADOR
   FROM TMOV M (NOLOCK)
   LEFT JOIN FCFO F (NOLOCK) ON F.CODCOLIGADA = M.CODCOLCFO AND F.CODCFO = M.CODCFO
   WHERE M.CODTMV LIKE '2.2.%' AND M.DATAEMISSAO >= DATEADD(MONTH, -24, GETDATE())
   ```
   `DASH11` — lançamentos a receber (baixas) ligados a esses movimentos:
   ```sql
   SELECT L.IDLAN, L.CODCOLIGADA, L.IDMOV, L.NUMERODOCUMENTO, L.VALORORIGINAL,
          L.VALORBAIXADO, L.STATUSLAN, L.DATABAIXA
   FROM FLAN L (NOLOCK)
   WHERE L.PAGREC = 1 AND EXISTS (SELECT 1 FROM TMOV M (NOLOCK)
         WHERE M.CODCOLIGADA = L.CODCOLIGADA AND M.IDMOV = L.IDMOV
           AND M.CODTMV LIKE '2.2.%' AND M.DATAEMISSAO >= DATEADD(MONTH, -24, GETDATE()))
   ```
   As duas consultas têm de continuar devolvendo **tudo** o que está na janela: a nota e o título que deixam de vir
   em duas rodadas completas seguidas são marcados como excluídos no RM e saem das somas (`docs/adr/0006`, #755);
   voltando a vir, voltam a contar. Estreitar o filtro de uma delas (tipo de movimento, coligada, `PAGREC`) marcaria
   como excluído o que só deixou de ser consultado. Encurtar a janela de 24 meses não marca nada: a janela é medida
   pela nota mais antiga que veio.

   **Exclusão em massa recusada.** Se uma rodada afetaria mais notas do que o teto (o maior entre 30 e 5% das notas
   que vieram), ela não marca nada, o Monitoramento mostra o cartão do RM em atenção com o aviso, e as rodadas seguintes
   recusam de novo. Quase sempre é a consulta: conferir no RM se a `DASH10` e a `DASH11` continuam como acima, se a
   conta de serviço ainda enxerga todas as coligadas e se a resposta traz todas elas. Consertada a consulta, a
   rodada seguinte volta ao normal sozinha, sem nada marcado. Só quando a exclusão é verdadeira (o faturamento
   refez mesmo dezenas de notas, conferido no RM), o administrador libera, no servidor, com ensaio antes:
   ```
   python -m app.cli rm liberar-exclusao --usuario <e-mail do administrador> --ensaio
   python -m app.cli rm liberar-exclusao --usuario <e-mail do administrador>
   ```
   O ensaio lista cada nota que seria marcada e quantas têm vínculo com medição (a marca desfaz o vínculo). Para
   valer, marca sem o teto o que a última rodada completa não trouxe e que já não vinha na anterior, grava quem
   liberou na auditoria e limpa o aviso. É gravação em produção: pede a autorização do dono, como as outras. Se a
   nota voltar a vir depois, ela volta a contar e recupera o vínculo.

   Confirmar na primeira execução: (a) `FLAN.IDMOV` existe na 12.1.2510 — se não, trocar o vínculo por `TMOVLAN` (`IDMOV` ↔ `IDLAN`) na `DASH11`; (b) `PAGREC = 1` é o lado **a receber** do razão (spec §15.3) — conferir com uma NF conhecida; (c) o `LEFT JOIN FCFO` (tomador) é opcional: se a coluna do cliente for outra, remover o join e o campo `TOMADOR`.

   `DASH25` — custo a pagar por coligada, centro de custo, projeto, tarefa, natureza e mês (issue #488, cadastrada em 06/11/2026):
   ```sql
   SELECT R.CODCOLIGADA, R.CODCCUSTO, P.CODPRJ, T.CODTRF, R.CODNATFINANCEIRA AS NATUREZA,
          YEAR(L.DATAEMISSAO)*100+MONTH(L.DATAEMISSAO) AS MES, COUNT(*) AS QTD, SUM(R.VALOR) AS VALOR
   FROM FLANRATCCU R (NOLOCK)
   JOIN FLAN L (NOLOCK) ON L.CODCOLIGADA = R.CODCOLIGADA AND L.IDLAN = R.IDLAN
   LEFT JOIN MPRJ P (NOLOCK) ON P.CODCOLIGADA = R.CODCOLIGADA AND P.IDPRJ = R.IDPRJ
   LEFT JOIN MTRF T (NOLOCK) ON T.CODCOLIGADA = R.CODCOLIGADA AND T.IDPRJ = R.IDPRJ AND T.IDTRF = R.IDTRF
   WHERE L.PAGREC = 2 AND L.STATUSLAN <> 2 AND L.DATAEMISSAO >= '20210101'
   GROUP BY R.CODCOLIGADA, R.CODCCUSTO, P.CODPRJ, T.CODTRF, R.CODNATFINANCEIRA, YEAR(L.DATAEMISSAO)*100+MONTH(L.DATAEMISSAO)
   ```
   Colunas: `CODCOLIGADA` (coligada do lançamento), `CODCCUSTO` (centro de custo do **rateio**, não o do cabeçalho do lançamento: nos anos da troca de códigos os dois divergem e o rateio é o que a controladoria usa), `CODPRJ` e `CODTRF` (projeto e tarefa do Solum; vazios quando o rateio não aponta tarefa), `NATUREZA` (natureza orçamentária; `2.02.*` e o adiantamento `2.01.22` não são custo e vêm como estão — a tela separa), `MES` (AAAAMM da emissão do lançamento), `QTD` (linhas de rateio somadas), `VALOR` (soma do rateio, em reais; vira centavos na dashboard). Só lançamentos a pagar (`PAGREC = 2`) não cancelados (`STATUSLAN <> 2`), desde 2021. Na dashboard: tabela `rm_custo_tarefas`.

   `DASH26` — baixa de estoque por coligada, centro de custo, tipo de movimento e mês (issue #488, cadastrada em 06/11/2026):
   ```sql
   SELECT M.CODCOLIGADA, M.CODCCUSTO, M.CODTMV, YEAR(M.DATAEMISSAO)*100+MONTH(M.DATAEMISSAO) AS MES,
          COUNT(*) AS QTD, SUM(M.VALORBRUTO) AS VALOR
   FROM TMOV M (NOLOCK)
   WHERE M.STATUS <> 'C' AND M.CODTMV IN ('1.1.21','1.1.22','1.1.23') AND M.DATAEMISSAO >= '20210101'
   GROUP BY M.CODCOLIGADA, M.CODCCUSTO, M.CODTMV, YEAR(M.DATAEMISSAO)*100+MONTH(M.DATAEMISSAO)
   ```
   Colunas: `CODCOLIGADA`, `CODCCUSTO` (centro de custo do movimento), `CODTMV` (tipo de movimento de baixa de estoque: `1.1.21`, `1.1.22`, `1.1.23`), `MES` (AAAAMM da emissão), `QTD` (movimentos somados), `VALOR` (soma do valor bruto, em reais). Movimento cancelado (`STATUS = 'C'`) não entra. Na dashboard: tabela `rm_estoque_baixas`.

   As duas são o retrato do RM: cada carga troca o conteúdo inteiro das duas tabelas numa transação só (o agregado não tem chave estável). A rodada **agendada** traz custo e estoque uma vez por dia (a `DASH25` passa de 50 mil linhas); **"Sincronizar agora" sempre traz**. Falha numa das duas (consulta ausente, rede, linha ilegível, ou a de custo vazia quando já havia custo) não derruba a rodada das notas: o retrato anterior fica, a mensagem aparece na coluna "Resultado" da rodada e as colunas "Custo por tarefa" e "Baixa de estoque" ficam com "—". Códigos configuráveis por `DASH_RM_CONSULTA_CUSTO` (padrão `DASH25`) e `DASH_RM_CONSULTA_ESTOQUE` (padrão `DASH26`); o simulador lê `DASH25.json` e `DASH26.json`. Leitura por obra: `GET /api/contratos/{id}/custo-rm` (pelo centro de custo atual e pelos anteriores do contrato, na coligada da entidade).
4. **Coligada por entidade**: campo `coligada_rm` de `cadastro/entidades.yaml`, aplicado por `cadastro aplicar` (a empresa tem a sua coligada e cada consórcio tem a própria). A tabela real, com o número de cada coligada, fica no repositório privado `lotufo-cadastro`, não aqui; o formato está em `cadastro-exemplo/entidades.yaml`. Entidade sem coligada fica fora do casamento automático.
5. **Vínculo NF → medição** (`docs/adr/0005`): automático só por valor exato, entre as medições em andamento que ainda faltam nota, nesta ordem. (a) Valor de uma saída do espelho vigente, na obra do centro de custo da nota, com uma medição só. (b) Na obra do centro de custo, o valor da medição com candidata única, ou o par de notas do mesmo dia que soma o valor de uma medição. (c) Em coligada sem centro cadastrado (consórcio de uma obra só), o valor da medição com candidata única. Na coligada que cadastra centros, a nota cujo centro de custo não aponta obra não liga por regra nenhuma: fica em "NFs sem medição" e entra pelo PDF. A nota da própria empresa em obra de consórcio aponta a obra quando o contrato declara no cadastro o centro de custo que a empresa usa para ele (`centro_custo_empresa_rm`); aí valem (a) e, na medição sem espelho, (b) comparando com a cota da medição. Sem a declaração, ela não liga sozinha. Duas travas, nas três regras. De data: a medição só recebe por valor a nota emitida no dia do pedido dela ou depois; com espelho, o pedido é o primeiro envio do espelho ao faturamento; sem espelho, o dia do boletim do órgão e, sem boletim gravado, o do envio da planilha/carta (nota mais antiga, nota sem data de emissão, espelho que não saiu pelo sistema ou medição sem nenhuma dessas datas: não liga a ela por valor). De nota repetida: se há mais notas ativas e livres daquele valor, posteriores ao pedido e que alcançam a medição (centro de custo da obra), do que vagas para aquele valor (as saídas do espelho esperando nota; na medição sem espelho, uma; no par do dia, as do próprio par), nenhuma liga e todas contam em "Ambíguas" (a nota cancelada na prática e reemitida, que o RM mantém ativa); espelho que pede duas notas do mesmo valor liga as duas. O campo livre do RM (`CAMPOLIVRE1`) não liga nota: continua guardado e aparece em "NFs sem medição" só como informação. Os vínculos já gravados não são refeitos. A nota com o PDF anexado na medição cujo lançamento é cancelado ou apagado e lançado de novo no RM leva o vínculo e o PDF ao lançamento novo, antes dessas regras (`docs/adr/0017`, emendas de 25/12/2026). A medição recebida à mão pelo administrador ("Registrar recebimento") que ainda falta nota continua candidata (`docs/adr/0006`), mas só fica com a nota que nenhuma medição em andamento quis, só por valor exato (as regras (a), (b) e (c), com as mesmas travas; valor parecido não conta em "Ambíguas") e só se a nota foi emitida até cinco dias depois da data do recebimento (recebimento registrado sem data não atrai nota): a nota que chega depois liga a ela, o estado e a data do recebimento ficam, e a nota sai do a receber (com o título ainda aberto no RM, aparece em "Notas de medições recebidas sem baixa no RM", que lista também a nota ligada a medição fechada pelo corte ou recebida pela correção de cadastro; essas continuam no a receber). Não recebem nota nova a medição recebida pela baixa do RM, a fechada pelo corte, a recebida pela correção de cadastro e a do legado. Nessas o vínculo se resolve pela tela só para quem administra: na medição recebida, o administrador anexa o PDF da nota e usa "Desfazer vínculo" (auditados; o estado e a data do recebimento não mudam), ou a correção de cadastro liga e desliga (`ligar_nf`, `desligar_nf`). A NF que fica sem vínculo automático (anterior ao pedido da medição, repetida, sem obra no centro de custo ou com mais de uma medição candidata; cada caso deixa uma linha no log `app.rm`, e os dois últimos contam na coluna "Ambíguas" das rodadas) aparece em "NFs sem medição" e a pessoa anexa o PDF da nota na medição; o aviso "nota ausente do RM" cobre a medição que ficou sem nota. Recebimento (`docs/adr/0006`): a medição protocolada vira "recebida", com a maior data de baixa, quando as notas vigentes da coligada da entidade do contrato cobrem o valor dela (o aprovado, senão o pedido; soma exata do valor atual das notas, sem tolerância) e os títulos de todas estão quitados (baixas de status 1, 3 ou 4; até R$ 1,00 a menos na soma dos títulos). Medição sem valor segue só pelos títulos. Medição faturada em mais de uma nota com uma cancelada no RM, desligada ou ainda não ligada continua protocolada mesmo com as outras pagas, até a nota que falta ser ligada e quitada (ou o administrador registrar o recebimento à mão, com a data); enquanto isso a medição mostra o aviso "notas pagas não cobrem a medição"; data implausível do RM (ano fora da faixa) fica guardada como bruta e não conta.
6. **Primeira rodada**: Administração → Sincronizar agora; conferir a reconciliação (NFs sem medição, medições sem NF, divergências) e o `dashboard.log` (`app.rm`).

## Gravação de dado na produção

Vale para todo comando do `app.cli` que grava dado no banco de produção e tem `--ensaio` (hoje: carga e correção de medições, `cadastro aplicar`, `legado remapear`, `documentos importar`, `medicoes planilhas`, `conciliacao`, `rm datar-recebidas` e `notas reler`), rodado fora de um deploy. Essa gravação não espera autorização do dono (`docs/adr/0014`); quem a segura são estes passos, nesta ordem. Conta de acesso (`criar-admin`, senha, proteção) não é dado: fica fora deste rito e continua só com a autorização do dono na hora. A gravação pedida junto de um deploy segue a skill `deploy`.

1. **Ensaio em produção** (`--ensaio`) e o relatório lido inteiro. Erro, conflito ou linha que não se esperava: parar e corrigir a origem. O código de saída do ensaio não substitui a leitura.
2. **Backup do banco** logo antes de gravar, no mesmo script da gravação; sem ele a gravação não roda:

   ```powershell
   $backup = & C:\DashboardLotufo\app\scripts\backup_pre_migracao.ps1 -Banco C:\DashboardLotufo\dados\dashboard.db -PastaBackups C:\DashboardLotufo\dados\backups -Python C:\DashboardLotufo\app\backend\.venv\Scripts\python.exe -Rotulo GRAVACAO
   if ($LASTEXITCODE -ne 0 -or -not $backup) { exit 1 }
   Write-Host "BACKUP: $backup"
   ```

   O arquivo `dashboard-PRE-GRAVACAO-<data>-<hora>.db` não entra na rotação do backup: fica no disco até alguém apagar.
3. **Gravação**, com o código de saída conferido.
4. **Conferência**: `/api/health` com `banco: ok`, o efeito na tela e a linha do `audit_log`. Depois, o relato ao dono: o que foi gravado e o nome do backup.

Voltar atrás pelo backup só serve logo depois da gravação: restaurar (seção "Restaurar o banco a partir de um snapshot") para a produção e apaga o que a equipe gravou depois dele. O que já saiu para fora com o dado errado (e-mail, documento enviado) não volta.

## Cadastro versionado

O cadastro de obras mora em `cadastro/` (YAML), é editado pelo dononardo com o Claude e entra no banco por comando. Não há tela.

A pasta vem de `DASH_CADASTRO_DIR` (produção: `C:\DashboardLotufo\cadastro`, clone do repositório privado `lotufo-cadastro`, atualizado com `git pull --ff-only` antes do `cadastro aplicar`; `rodar_producao.ps1` a exporta só para o servidor: na sessão do `cadastro aplicar` ela precisa ser definida à mão, `$env:DASH_CADASTRO_DIR = "C:\DashboardLotufo\cadastro"`); `--raiz` vence a variável. Sem nenhuma das duas, o comando lê `cadastro-exemplo/` (fictício, para testes e CI), que o `aplicar` recusa em banco com contratos, órgãos ou entidades de outro cadastro. `validar` e `aplicar` imprimem na primeira linha a pasta que leram: conferir antes de confiar no resultado. Os dois também avisam o campo que o sistema não conhece (nome escrito errado, ou campo sem uso): o que está nele não vale, e o campo certo fica vazio. Tirar do arquivo o campo sem uso não altera um termo já aplicado.

1. Editar os arquivos, rodar `cd backend && .venv\Scripts\python -m app.cli cadastro validar --raiz <pasta do cadastro>` (ou com `DASH_CADASTRO_DIR` definida) e conferir a pasta impressa.
2. Commit e push no `lotufo-cadastro`, e `git -C C:\DashboardLotufo\cadastro pull --ff-only` na produção. O deploy
   (`scripts\deploy.ps1`) só atualiza o código e não toca esse clone.
3. No checkout de produção (`C:\DashboardLotufo\app\backend`), com `DASH_DB_PATH` (banco de produção) e `DASH_CADASTRO_DIR` (ou `--raiz`) definidos:
   `.venv\Scripts\python -m app.cli cadastro aplicar --usuario <e-mail do admin> --ensaio` e conferir o relatório;
   repetir sem `--ensaio`. Fora de um deploy, com o backup da seção "Gravação de dado na produção" antes; no
   deploy, o snapshot horário do backup cobre o antes.
4. Instrumento assinado já aplicado não se altera: correção é instrumento novo com `corrige: <chave>`. A correção de um erro de digitação repete o `numero` e a data de assinatura do termo (se não eram o erro): com o mesmo número (ou sem número na correção) os dois lançamentos são um termo só na carta ao órgão, na curva e na contagem. Sem número, a correção é só o termo que ela aponta em `corrige`. O termo lançado sem número e corrigido com o número que faltava também é um só, se a correção repete a data de assinatura dele. Com outra data são dois termos, e o `validar` pede o número do lançamento antigo, que se escreve no arquivo mesmo depois de aplicado. O apostilamento que corrige um aditivo é outro documento: leva o número dele. A data de assinatura do termo só muda quando a correção repete tudo o que ele traz (valor e prazos); a correção de uma parte não a muda, e o `validar` diz qual vale quando há mais de uma. Se o valor e os prazos já foram acertados em lançamentos separados, a data certa entra em uma correção para cada parte, cada uma com `corrige` no último lançamento daquela parte (a recusa do `aplicar` diz quais). No aditivo e no apostilamento de prazo, a correção traz o valor inteiro e a data certa: ela substitui no termo corrigido só o que declara, e o termo corrigido continua gravado. O valor de sinal contrário ao do corrigido é a diferença (o estorno de um termo lançado por engano, o ajuste para menos): não substitui, soma, e pode haver mais de uma. Ela não leva data (a data vai num lançamento só dela) e se corrige com a diferença inteira certa, do mesmo sinal. A diferença para mais não existe: um valor do mesmo sinal é sempre o valor inteiro. Num termo já acertado pela diferença, o valor inteiro só entra depois de anular a diferença (`delta_valor: 0,00` com `corrige` nela). No reajuste não há diferença: a correção traz sempre o valor inteiro certo, e o que se anula é com `delta_valor: 0,00`; o `validar` avisa o sinal contrário. O valor se substitui entre termos da mesma `natureza`; quando o erro foi a natureza, a correção repete o `numero` do termo corrigido, e então substitui também (com outro número são dois termos, os dois valores contam e o `validar` avisa). Cada termo tem uma correção por campo (valor, fim da execução, fim da vigência): se a correção também saiu errada, o termo seguinte corrige a correção, não o termo original. Quando quem mudou a data foi outro termo assinado, com número próprio, ela continua a dele: o termo antigo se corrige com `corrige` nele mesmo, e não no outro, ainda que repita a data antiga, e o `validar` avisa se trouxer uma diferente. O valor que outro termo mudou fica fora da correção do antigo: o `aplicar` recusa.
   - **Anular o valor de um termo** (lançado duas vezes, ou que não tinha valor): `aditivo_valor` com `corrige: <chave>`, o mesmo `numero` e `delta_valor: 0,00`. O aditivo só de prazo troca a data e deixa o valor.
   - **Trocar o tipo** (o aditivo de valor era um apostilamento de reajuste): anular o valor como acima e registrar o termo certo em outro instrumento, sem `corrige`.
   - **Data não se anula**: a correção escreve a que vale.
   - **`corrige` esquecido** num termo só de prazo já aplicado: acrescentar o campo e aplicar de novo; o relatório lista o termo em alterados. No termo com valor, o campo não entra depois: anular o valor do termo errado, como acima. No misto, a carta, a curva e a contagem juntam os lançamentos com o mesmo `numero` e a mesma data de assinatura, e valem os prazos do último. A exceção é a natureza trocada (um lançamento de reajuste e outro de obra): eles só se juntam depois de anulado o valor do errado, porque o acréscimo e o reajuste do mesmo termo são dois lançamentos. Se era a data que estava errada, corrigir também os prazos do termo errado (`aditivo_prazo` com `corrige`, o mesmo `numero` e a data certa).

**Estado da obra e a data dele.** No YAML do contrato, `status` é `ativo`, `suspenso`, `em_encerramento`, `encerrado` ou `rescindido`, e `status_desde` (AAAA-MM-DD) é o dia em que a obra entrou nele. Em `em_encerramento` a data é obrigatória (a da medição final). Em `encerrado` e `rescindido` ela é opcional e é a data do encerramento ou da rescisão: o `cadastro validar` recusa data futura e data anterior a `execucao_inicio`; a fonte da data vai em comentário na mesma linha do YAML. O `cadastro aplicar` grava a data como evento do contrato (encerramento ou rescisão, origem "Cadastro versionado", auditado em `cadastro.contrato_evento`), inclusive na obra que já entra no cadastro encerrada, e a página da obra passa a dizer "encerrada desde". Sem a data, a obra fica só com o estado e a página diz "encerrada". Evento gravado não muda: aplicar de novo o mesmo cadastro não grava nada; trocar a data no YAML grava um evento novo, que diz a data que corrige e passa a valer (vale o último gravado, mesmo que a data seja anterior); tirar a data do YAML não apaga o evento. O exemplo é `cadastro-exemplo/contratos/obra-encerrada.yaml`.

O esquema de cada tipo de instrumento (apostilamento de reajuste SINFRA e MT-PAR, retificação, paralisação e reinício, endosso de garantia, aditivo de reajuste, `datas_base` com `aplica_a`, `pleitos_anteriores`) está comentado em `cadastro-exemplo/contratos/obra-propria.yaml`.

## Carga do histórico de medições

Caminho de uma carga de medições por CSV, do Mac à produção (`cadastro carregar-medicoes`, issue #262). Uma obra por arquivo; o nome do arquivo é o slug da obra, como em `contratos/`. O exemplo fictício é `cadastro-exemplo/medicoes/obra-propria.csv`.

### O CSV

Separador `;`, codificação UTF-8 (ou CP1252 do Excel), uma linha de cabeçalho. Dinheiro como texto brasileiro (`412.345,67`), datas `DD/MM/AAAA`, competência `AAAA-MM` ou `MM/AAAA`. Execução e projeto são identificados por obra, nº e tipo. No reajuste, a competência também faz parte da chave. Dois reajustes com o mesmo nº em meses distintos são registros separados.

| Coluna | O que é |
|---|---|
| `nº` | número da medição na obra (obrigatória) |
| `nº do órgão` | número da medição no órgão, se diferente |
| `tipo` | `execucao`, `projeto` ou `reajuste` (obrigatória) |
| `competência` | mês da medição (obrigatória) |
| `período` | período medido, texto livre (`10/03/2025 a 30/04/2025`) |
| `valor pedido` | valor cheio protocolado (obrigatória); vira o valor congelado da medição; só o do reajuste aceita sinal (`-1.000,01`) |
| `valor aprovado` | valor aprovado pelo órgão (obrigatória; pode ficar vazio na linha, e então não há atesto) |
| `data da aprovação` | data do atesto; antes do início do período da medição, o ensaio avisa |
| `meio` | como veio a aprovação: `e-mail`, `smo`, `ofício`, `carimbo`, `protocolo físico`, `ci` ou `outro`; meio desconhecido é erro da linha |
| `nº do processo no órgão` | processo do órgão |
| `data do protocolo da nota` | data em que a nota foi protocolada no órgão; na medição nova, antes do início do período (sem ele, do mês da competência) é erro da linha |
| `data do envio` | opcional: data em que a planilha/carta foi enviada ao órgão (a medição em análise conta a idade dela); antes do início do período, o ensaio avisa |
| `data do recebimento` | opcional: data do pagamento que o documento da `fonte` prova; a medição nova entra recebida, e a `fonte` é obrigatória; antes do início do período é erro da linha |
| `NF` | Número da nota no RM da empresa do contrato. Uma nota por inteiro só pode ser usada em uma medição. Para dividir, use `ligar_nf` com o valor de cada parte. |
| `fonte` | de onde veio o dado (boletim, planilha, ofício); fica no atesto e na auditoria |
| `cancelar` | Nº da medição que substitui a duplicata. Para reajustes, a substituta deve ter a mesma competência. |
| `corrige competência` | Use `sim` para mudar o mês de uma medição existente. Para mover um reajuste, a origem deve ser inequívoca. Sem essa marca, uma competência nova cria outro reajuste. |

A carga cria a medição na etapa comprovada pela linha (`docs/adr/0006`). Só o pedido indica análise no órgão. O reajuste fica previsto, com o pedido congelado pela data do envio. A aprovação sem nota indica boletim recebido. A NF ou o protocolo da nota indicam medição protocolada. A data do recebimento, com a fonte, comprova pagamento.

Se o boletim aprovar R$ 0,00 e o par também estiver sem valor, a medição se encerra sem cobrança. A carga verifica as duas partes depois de ler o lote inteiro. Usa a última data de aprovação conhecida do par e deixa a data vazia se nenhuma constar. O mês, os 12 meses e o fechamento distinguem esse encerramento de um pagamento. Para alterar o aprovado de uma medição encerrada sem valor, registre um novo boletim na tela.

Repetir uma linha igual preserva o estado. Para devolver uma protocolada sem nota, use o ato `devolver` da correção de cadastro.

### Onde o CSV mora

`medicoes/<slug>.csv` no repositório privado `lotufo-cadastro` (clone em `C:\DashboardLotufo\cadastro` na produção). **Nunca** no repositório público: só o exemplo fictício fica aqui.

### Passo a passo

1. **Ensaio no Mac**, numa cópia do snapshot horário (nunca no banco padrão nem em produção):

   ```bash
   scp <vm>:C:/DashboardLotufo/dados/backups/dashboard-AAAAMMDD-HHMMSS.db "$TMPDIR/ensaio.db"
   cd backend
   DASH_DEV=1 DASH_SEM_JOBS=1 DASH_DB_PATH="$TMPDIR/ensaio.db" \
     .venv/bin/python -m app.cli cadastro carregar-medicoes <pasta do cadastro>/medicoes/<slug>.csv --ensaio
   ```

2. **Ler o relatório**: uma linha por linha do CSV (`linha N: nº X tipo competência: categoria`) e o `Total:` no fim. Categorias:
   - `nova` cria a medição na etapa comprovada pela linha. Abaixo dela, `lido` mostra os valores, as datas, o processo e a NF que vão ser gravados: compare com o documento. A NF é conferida pela mesma regra da gravação: `NF … liga` diz o valor e, se o RM já tem a baixa, que a medição entra recebida e em que dia; `AVISO: NF … não liga` diz o motivo, e a medição entra sem nota. As notas da linha precisam somar o valor da medição, ao centavo: a menos falta nota, a mais é sinal de nota de outra medição.
   - `igual`: competência, pedido e aprovado já batem; não faz nada (rodar duas vezes não duplica). A carga não liga nota em medição que já existe: se a NF da linha não é desta medição no banco, o ensaio lista as notas que têm esse número (idmov, série, emissão e valor) e onde cada uma está: sem medição, em outra medição (diz qual) ou desligada desta à mão (com o motivo gravado). O número se repete no RM: confira no documento qual é a certa. Se for desta medição e estiver sem medição, quem liga é o `ligar_nf` da correção; se não for, a linha do CSV é que está desatualizada.
   - `valor diferente`: pedido ou aprovado diferem do banco; o pedido existente nunca muda, o aprovado novo entra como evento novo de atesto com a fonte.
   - `incompleta`: o CSV deixa vazio um valor que o banco tem; não altera.
   - `cancelamento` e `correção`: efeito das colunas `cancelar` e `corrige competência`.
   - `conflito` pode indicar competência incorreta, origem ambígua de reajuste, medição cancelada ou desistida, documento já enviado ou uma medição nova com NF já vinculada ou repetida em outra linha. A correção também deve preservar o par do reajuste com a execução ou, na falta dela, com o projeto. Corrija a divergência e repita o ensaio.
   - `erro`: a linha não se lê (valor, data, meio, competência); o relatório traz o número da linha do arquivo.

   Qualquer `erro` ou `conflito` faz a gravação recusar o arquivo inteiro, sem gravar nada.
3. **Relatório do ensaio conferido**, antes de qualquer gravação: nenhum `erro`, nenhum `conflito`, nenhuma linha inesperada. A gravação não espera autorização do dono (`docs/adr/0014`); quem a segura é o relatório, e o backup do script 2 vem antes dela (seção "Gravação de dado na produção").
4. **Produção, pela VM, em dois scripts**: o `--ensaio` sai com 0 mesmo com linhas `correção` ou `valor diferente`, então o código de saída não substitui a leitura do relatório. Por isso o ensaio de produção e a gravação nunca ficam no mesmo script: primeiro o script 1 (atualizar o clone e ensaiar), depois a leitura do relatório e a conferência dos registros de envio, e só com o relatório conferido o script 2 (backup e gravar). A sessão `ssh` abre na pasta do perfil da conta, não em `C:\DashboardLotufo\app\backend`; por isso os dois começam com `Set-Location`. Comando nativo não encontrado não altera `$LASTEXITCODE`, então o `Set-Location` vem antes e cada comando nativo é seguido da checagem.

   **Script 1, pull e ensaio** (não grava nada):

   ```powershell
   Set-Location C:\DashboardLotufo\app\backend -ErrorAction Stop
   git -C C:\DashboardLotufo\cadastro pull --ff-only
   if ($LASTEXITCODE -ne 0) { exit 1 }
   $env:DASH_CADASTRO_DIR = "C:\DashboardLotufo\cadastro"
   $env:DASH_DB_PATH = "C:\DashboardLotufo\dados\dashboard.db"
   $csv = "C:\DashboardLotufo\cadastro\medicoes\<slug>.csv"
   .venv\Scripts\python -m app.cli cadastro carregar-medicoes $csv --ensaio
   if ($LASTEXITCODE -ne 0) { exit 1 }
   ```

   **Entre os dois**: ler o relatório do ensaio de produção (o que mudou desde o ensaio do Mac, categorias do passo 2) e, em cada linha `correção`, conferir a data e o histórico de envios (seção "Regra: competência de medição com planilha ou carta enviada"). Qualquer `erro`, `conflito` ou linha inesperada: parar, corrigir o CSV no repositório privado e repetir o script 1. O `-ErrorAction Stop` no `Set-Location` é necessário: no PowerShell 5.1 um `Set-Location` que falha só mostra o erro e o script segue na pasta errada. "Arquivo não encontrado" no script 1 significa que o CSV não está nesse caminho (ainda não chegou ao repositório privado, ou o `<slug>` está errado). "Banco não encontrado" com o caminho certo indica que a conta de deploy não tem leitura no arquivo do banco; "Banco ilegível" fica para banco corrompido ou `-wal`/`-shm` sem leitura.

   **Script 2, backup e gravação** (só depois de conferido o relatório de produção; sem o backup a gravação não roda):

   ```powershell
   Set-Location C:\DashboardLotufo\app\backend -ErrorAction Stop
   $env:DASH_CADASTRO_DIR = "C:\DashboardLotufo\cadastro"
   $env:DASH_DB_PATH = "C:\DashboardLotufo\dados\dashboard.db"
   $backup = & C:\DashboardLotufo\app\scripts\backup_pre_migracao.ps1 -Banco $env:DASH_DB_PATH -PastaBackups C:\DashboardLotufo\dados\backups -Python C:\DashboardLotufo\app\backend\.venv\Scripts\python.exe -Rotulo GRAVACAO
   if ($LASTEXITCODE -ne 0 -or -not $backup) { exit 1 }
   Write-Host "BACKUP: $backup"
   $csv = "C:\DashboardLotufo\cadastro\medicoes\<slug>.csv"
   .venv\Scripts\python -m app.cli cadastro carregar-medicoes $csv --usuario <e-mail do admin>
   if ($LASTEXITCODE -ne 0) { exit 1 }
   ```

   Pelo Mac, cada script vai num `.ps1` temporário no Mac, fora do repositório, e roda na VM (`<vm>`, não `<servidor>`) com `-File`: no `-Command -` o comando nativo (`git`, `python`) consome o resto do script pelo stdin e ele para no meio (ver "Mudar de servidor"). Copiar com `scp script.ps1 <vm>:C:/Temp/x.ps1` ou, se o `scp` falhar, por stdin: `ssh <vm> 'powershell -NoProfile -Command "[Console]::In.ReadToEnd() | Set-Content -Path C:\Temp\x.ps1 -Encoding ASCII"' < script.ps1`; rodar com `ssh <vm> 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\Temp\x.ps1'` e apagar o `x.ps1` depois. O shell remoto é PowerShell 5.1: sem `&&`, usar `;`. O `git pull` do cadastro privado precisa de credencial do GitHub na VM; se falhar, o script 1 sai com 1 antes do ensaio, que não deve rodar com o CSV velho. A gravação é uma transação por obra e termina em `GRAVADO: <obra> (<arquivo>), N medição(ões) criada(s)`. O snapshot horário do backup cobre o antes.
5. **Conferir**: `GET /api/health` com `banco: ok`; a aba Medições da obra mostra as medições novas; e o `audit_log` tem a ação `medicao.carga_historico` no contrato, com arquivo, criadas, corrigidas e as linhas. Rodar de novo sem nada novo não deixa rastro.

### Correção de medições existentes (`cadastro corrigir-medicoes`)

O que a carga por CSV não alcança (medição cancelada por engano, tipo trocado, NF ligada na medição errada, protocolo que faltou) se corrige por um YAML no repositório privado (`<pasta do cadastro>/correcoes/<data>.yaml`), com o mesmo caminho da carga: ensaio no Mac, ensaio em produção, relatório conferido, backup (as três linhas da seção "Gravação de dado na produção", antes da segunda linha abaixo), gravação e conferência.

```
.venv\Scripts\python -m app.cli cadastro corrigir-medicoes <arquivo.yaml> --ensaio --usuario <e-mail do admin>
.venv\Scripts\python -m app.cli cadastro corrigir-medicoes <arquivo.yaml> --usuario <e-mail do admin>
```

O arquivo é uma lista de operações; cada uma diz a medição (`medicao_id`, ou `obra` + `numero` + `tipo`, a obra pelo nome curto ou como o relatório a mostra; com os dois, eles precisam ser da mesma medição, com o número e o tipo de agora ou os de antes de uma troca de tipo, senão a operação é recusada) e a `fonte` (o documento que a justifica, obrigatória):

```yaml
- {operacao: cancelar, obra: Obra Própria, numero: 3, tipo: execucao, fonte: ofício de cancelamento}
- {operacao: reabrir, medicao_id: 12, fonte: extrato do RM (nota paga)}           # cancelada/desistida → protocolada
- {operacao: trocar_tipo, medicao_id: 12, novo_tipo: reajuste, novo_numero: 2, fonte: boletim}
- {operacao: desligar_nf, medicao_id: 12, nf: 501, fonte: NF de outra medição}   # coligada opcional
- {operacao: ligar_nf, medicao_id: 13, nfs: [501, 502], fonte: NFs no RM}        # forcar_centro / parcial: true
- {operacao: ligar_nf, medicao_id: 15, nfs: [{idmov: 12345}], fonte: NF no RM}   # número repetido: idmov, ou {numero: 501, serie: "2"}
- {operacao: cancelar, medicao_id: 16, duplicata_de: 20, motivo: carga antiga lançou duas vezes, fonte: planilha consolidada}
- {operacao: protocolar, medicao_id: 13, data: 2025-07-10, processo: PROC-0001, fonte: recibo do protocolo}
- {operacao: estado, medicao_id: 14, novo: recebida, data: 2025-09-01, motivo: baixa no extrato, fonte: extrato}
```

A data de `protocolar` e de `estado` anterior ao início do período da medição é recusada (a de `novo: recebida`, a anterior à emissão da nota que está ligada a ela, e não da cancelada que ela refez; em consórcio sem a fatura ligada, em que a nota da empresa pode sair depois do pagamento, a anterior ao início do período); a de `devolver` só avisa no relatório.

Tudo numa transação: uma operação inválida recusa o arquivo inteiro e o relatório diz qual e por quê. Nada se apaga (vínculo de NF vira `desfeita_em`); cada operação grava `medicao.correcao_cadastro` no `audit_log` com antes, depois, fonte e origem "correção de cadastro". O ensaio executa e desfaz no fim (relatório do que seria gravado). Rodar de novo o mesmo arquivo sai como "já feito". `ligar_nf` confere coligada, nota ativa e livre e o centro de custo da obra (`forcar_centro: true` registra a exceção) e a cobertura do valor (nota maior que a medição liga, com aviso no relatório: é sinal de nota de outra medição; `parcial: true` dispensa a conferência, mas a medição com cobertura parcial fica protocolada até a nota que falta ser ligada e paga: a sincronização com o RM não a fecha). O reajuste negativo abatido no espelho da execução conta no valor que a nota tem de cobrir e acompanha a execução ao cancelar e ao reabrir; o relatório diz o estado dele antes e depois. `reabrir` e `ligar_nf` passam a medição a recebida se o RM já tem a baixa e as notas cobrem o valor. O PDF não acompanha a nota movida de uma medição para outra: ele fica onde foi solto, e o passo Notas da medição certa pede o arquivo ("falta o PDF"). O número da NF vale com ou sem os zeros da frente com que o RM o mostra (`000000501` é a 501). Número de NF que se repete na coligada (outra série, outro movimento) é recusado com a lista das notas (idmov, série, emissão, valor): diga qual com `{idmov: N}` ou `{numero: N, serie: S}`. `cancelar` com `duplicata_de: <id>` e `motivo` cancela também a medição recebida que duplica outra do mesmo contrato (a verdadeira não muda): as notas são desligadas (voltam livres para `ligar_nf`; o casador do RM não as religa sozinho) e o motivo e a verdadeira ficam na auditoria.

**Nota que não deve contar (`desconsiderar_nf`, issue #638).** Nota que continua ativa no RM mas não vale mais (cancelada na prefeitura e substituída, por exemplo). A operação não tem medição; o alvo é a nota:

```yaml
- {operacao: desconsiderar_nf, nf: 501, motivo: cancelada na prefeitura e substituída, substituida_por: NF 615, fonte: comprovante de cancelamento}
- {operacao: desconsiderar_nf, nf: {idmov: 12345}, coligada: 1, motivo: cancelada na prefeitura, fonte: comprovante de cancelamento}
- {operacao: reconsiderar_nf, nf: 501, fonte: conferência com a prefeitura}      # desfaz, com evento novo
```

`nf` é o número, `{idmov: N}` ou `{numero: N, serie: S}`; `motivo` e `fonte` são obrigatórios no `desconsiderar_nf` (`substituida_por` é só registro). Sem `coligada`, a nota é procurada em todas as coligadas e o número que existe em mais de uma (ou se repete) é recusado com a lista. A nota desconsiderada vale como cancelada para a dashboard: sai do faturado, o título dela sai do a receber, ela some de "NFs sem medição", o casador não a liga e `ligar_nf` e a tela de vincular nota a recusam. Nenhuma tela mostra a correção: o registro é o evento "Nota desconsiderada" em Administração › Auditoria, com a nota, o motivo e a fonte. A linha da nota, os títulos e o que veio do RM continuam no banco (`notas_fiscais.desconsiderada_em` é a marca; `status_rm` segue o RM), e a sincronização não desfaz a marca. Recusas: nota ligada a medição (use `desligar_nf` antes), nota com baixa no RM, nota já cancelada no RM, nota que não existe. `reconsiderar_nf` devolve a nota aos números (se o RM a cancelou nesse meio-tempo, ela continua cancelada).

**Atos de 17/11/2026 (`docs/adr/0006`, "Atos de correção de cadastro").** Todos com `--ensaio`, auditados, sem apagar nada, e "já feito" ao rodar de novo. Pedem o banco já migrado (091 a 093): na produção, depois do deploy; numa cópia de antes dele, aplique as migrações na cópia.

```yaml
# 1. Devolver ao estado provado: a medição "protocolada" SEM nota volta ao que o documento prova
- {operacao: devolver, medicao_id: 21, novo: em_analise, data: 2026-10-02, processo: PROC-0002, motivo: a carga criou como protocolada e só houve o pedido, fonte: carta e protocolo de 02/10/2026}
- {operacao: devolver, medicao_id: 22, novo: boletim_recebido, aprovado: "1.234,56", data_aprovacao: 2026-10-20, meio: oficio, motivo: aprovada e sem nota, fonte: ofício de aprovação}
# 2. Reabrir a cancelada direto no estado provado (sem `novo`, volta a protocolada, como sempre)
- {operacao: reabrir, medicao_id: 23, novo: em_analise, data: 2026-10-01, motivo: cancelada por falta do ato de devolver, fonte: carta de 01/10/2026}
# 4. Desfazer o recebimento sem prova: recebida pelo corte, pela correção em lote ou pela carga → protocolada
- {operacao: desfazer_recebimento, medicao_id: 24, motivo: a carta de cobrança ainda cobra esta medição, fonte: carta de cobrança p. 1}
# 4b. Registrar o recebimento provado fora do RM (#34, 26/11/2026): o registro à mão do administrador, pelo arquivo
- {operacao: registrar_recebimento, medicao_id: 27, data: 2025-08-19, motivo: a ordem bancária pagou o título e o RM não tem a baixa, fonte: portal da transparência do órgão, pagamento nº tal de 19/08/2025}
# 5. Resíduo de nota já paga (baixa parcial antiga com um resto que o RM não baixa); e o inverso
- {operacao: encerrar_residuo_nf, nf: {idmov: 12345}, coligada: 1, motivo: sobra de baixa parcial antiga, fonte: extrato}
- {operacao: reabrir_residuo_nf, nf: {idmov: 12345}, coligada: 1, motivo: encerrado por engano, fonte: conferência}
# 6. Uma nota em mais de uma medição: o valor de cada parte, entre aspas; as partes somam no máximo a nota
- {operacao: ligar_nf, medicao_id: 25, nfs: [{idmov: 12346, valor: "1.000,01"}], fonte: PDF da nota (fatura a 4ª e a 5ª)}
- {operacao: ligar_nf, medicao_id: 26, nfs: [{idmov: 12346, valor: "2.000,02"}], fonte: PDF da nota (fatura a 4ª e a 5ª)}
```

- **`devolver`** (`motivo` e `fonte` obrigatórios). `novo: em_analise` pede `data` (o envio da planilha/carta ao órgão; `processo` é o nº do protocolo dela); `novo: boletim_recebido` pede o aprovado (o da medição, ou `aprovado` com `data_aprovacao`). O estado gravado é o que a tela usa: execução e projeto ficam com a planilha/carta enviada; o reajuste em análise continua previsto, com o pedido congelado pela data do envio. O pedido não muda. O protocolo de nota que a carga ou a correção gravou fica no banco, marcado como desfeito (`medicao_protocolos.desfeita_em`), aparece na linha do tempo da medição dito como desfeito e deixa de contar em toda tela. Recusa: nota vigente ligada, nota enviada ao órgão pelo sistema, espelho, medição que não está protocolada (a recebida, inclusive). Depois do ato a medição segue pelo fluxo da tela.
- **`reabrir` com `novo`** aceita os mesmos campos do `devolver` e faz os dois passos no mesmo ato. Sem `novo`, a medição volta a protocolada e o `devolver` vale em seguida, no mesmo arquivo.
- **`desfazer_recebimento`** (`motivo` e `fonte` obrigatórios). Recusa a recebida pela baixa do RM (o RM é a prova), a recebida à mão pelo administrador (não há caminho que desfaça esse registro), a medição com nota que tem baixa no RM, mesmo parcial (o que falta do título já segue a receber pela nota) e a obra sem o passo "Envio da nota". A medição volta a contar no a receber pelo valor dela.
- **`registrar_recebimento`** (`data`, `motivo` e `fonte` obrigatórios; a `fonte` é o documento do pagamento). É o registro do recebimento à mão da tela, para quando o pagamento está provado fora do RM (a ordem bancária do órgão no portal da transparência, o extrato) e o RM não tem a baixa: só com `--usuario` do administrador, motivo de ao menos 10 caracteres, a data do pagamento (nunca depois de hoje, nem antes da emissão da nota que o órgão paga ou, sem ela, do início do período da medição; em consórcio essa nota é a fatura dele), e grava a origem "manual". Vale como o da tela em toda leitura: a nota ligada sai do a receber e o título aberto fica em Administração › Conferência com o RM, como recebimento à mão sem baixa no RM. Só para a medição que espera o pagamento; a já recebida pelo corte, em lote ou pela carga volta antes pelo `desfazer_recebimento`. O `estado` com `novo: recebida` continua sendo o recebimento em lote, que não afirma pagamento: a nota ligada segue a receber pelo título.
- **`encerrar_residuo_nf`** só vale para nota paga (todo título com baixa com valor); o título inteiro em aberto é dívida e é recusado. Grava quanto do que falta foi dado por encerrado (`notas_fiscais.residuo_encerrado_centavos`); os títulos e as baixas ficam como o RM os deu, e o que passar desse valor volta a aparecer. Acima de 1% do valor dos títulos o ensaio avisa. O título que o RM dá como baixado (baixa total) já não tem falta; se a baixa veio com mais de R$ 1,00 a menos, ele aparece em Administração › Conferência com o RM ("Baixadas por valor menor") até alguém conferir, e o mesmo ato o tira de lá (registra a conferência; não há falta a abater).
- **`ligar_nf` com `valor`** liga só aquela parte da nota (`nf_alocacoes.partilhada`). Recusa: partes que passam do valor da nota, nota já ligada inteira a outra medição (desligue e religue com o valor de cada parte), nota já ligada a esta medição por outro valor (o mesmo valor sai como "já feito"), medição com espelho. A parte que não cobre a medição pede `parcial: true`, como na nota inteira.

**Pedido gravado errado (`corrigir_pedido`, issue #863).** O pedido é a primeira planilha/carta enviada ao órgão (decisão do dono de 19/11/2026). O valor vai entre aspas, em texto brasileiro, como o cheio da medição (não a cota):

```yaml
- {operacao: corrigir_pedido, medicao_id: 27, pedido: "12.345,67", motivo: a carga gravou o valor da revisão e não o da primeira planilha, fonte: planilha enviada ao órgão em 03/09/2026}
- {operacao: corrigir_pedido, obra: Obra Própria, numero: 2, tipo: reajuste, pedido: "-1.234,57", motivo: o reajuste negativo entrou sem sinal, fonte: carta de reajuste de 10/09/2026}
- {operacao: corrigir_pedido, medicao_id: 31, pedido: "10.000,05", espelho_parcial: true, motivo: a medição saiu em duas notas, uma por fonte de recurso, e o espelho é o de uma fonte só, fonte: NF 801 e NF 802 e boletim de 20/09/2026}
```

- **`corrigir_pedido`** (`pedido`, `motivo` e `fonte` obrigatórios) troca só `valor_protocolado_centavos`, em qualquer estado menos cancelada e desistida, congelada ou não: é o único caminho que muda pedido congelado. Estado, aprovado, notas, protocolos e espelho não mudam; a origem do pedido passa a `manual`. O pedido de antes, o de depois, a origem anterior, o motivo e a fonte ficam no `medicao.correcao_cadastro`. Nenhuma tela mostra a correção (nem a linha do tempo); o pedido novo vale em todo número, e o boletim da linha do tempo passa a dizer o pedido corrigido. O ensaio relata o pedido de antes e o de depois e, havendo aprovado, a diferença aprovado − pedido de antes e a nova; se a diferença aceita do boletim era a do pedido antigo, ele avisa que ela deixa de valer. Recusa: valor ilegível ou sem aspas, zero fora de reajuste, negativo fora de reajuste, medição cancelada ou desistida (reabra antes), pedido que veio do espelho, medição com espelho gerado a partir do pedido (sem boletim quando o espelho saiu: o espelho é documento que saiu), medição sem aprovado com nota ligada quando o pedido novo não é o que a nota cobre (sem boletim, o pedido é o valor da medição contra a nota: registre antes o boletim, ou desligue a nota que não é dela) e, na medição com planilha/carta registrada no sistema, a planilha/carta ainda não enviada e o valor diferente do de toda versão dela (o ensaio diz qual versão bateu). O primeiro pedido de um reajuste passa pela mesma conferência de pedido em dobro da tela. A leitura por grupo feita contra o pedido antigo deixa de valer até a planilha ser lida de novo.

- **`espelho_parcial: true`** (issue #883) é a declaração de que o espelho gerado cobre só parte da medição: ela saiu em mais de uma nota, uma por fonte de recurso, o espelho é o de uma delas e o pedido nasceu dele. A declaração vence só as duas recusas do espelho (pedido que veio do espelho, espelho gerado a partir do pedido); as outras continuam. Vale quando a medição tem mais de uma nota ligada, o pedido novo é a soma das notas vigentes ligadas a ela (de uma coligada: no consórcio, a fatura e a NF da cota não se somam) e todo espelho dela leva menos que o pedido novo. O valor da medição no espelho é o gravado em `espelho_medicoes`; no espelho de antes dessa coluna (sem valor gravado), o das entradas do próprio espelho, somadas pela natureza da medição com a regra da obra que gerou o espelho (a mesma leitura do aviso de aprovado mudado). No espelho que leva também o reajuste ou o projeto, as entradas separam o valor de cada medição pela natureza. Se a regra da obra mudou depois do espelho, ou as entradas não têm valor da medição, não há como saber quanto o espelho leva dela, e a declaração é recusada. O espelho não muda. A auditoria guarda a declaração, as recusas vencidas, as notas somadas, a soma, a coligada, os espelhos (com o valor e a origem dele: `coluna` ou `entradas`) e a fonte; o ensaio diz qual recusa foi vencida, a soma das notas e com qual nota o espelho bate (e avisa quando não bate com nenhuma). Recusa a declaração em medição sem recusa do espelho a vencer, com uma nota só, sem espelho, com espelho sem valor que se leia, com espelho que não é parte do pedido novo e com o pedido diferente da soma. Sem a declaração (ou com `false`), as recusas são as de sempre.

### Competência após envio

O ensaio recusa a mudança de competência quando há data de envio da planilha ou carta ou uma versão enviada registrada no histórico, inclusive na medição protocolada sem NF vinculada. A falta de `planilha_enviada_em` por si só não libera a mudança. A restrição também se aplica nas etapas de planilha ou espelho, com a nota emitida ou com NF vinculada. Confira o documento na tela da medição antes de corrigir a origem e repetir o ensaio.

## Espelho de NF (bloco 2)

**Como a operação usa.** Na página da obra, aba Medições, o cartão "Espelho de NF" aparece quando a obra
tem regra fiscal `ativa`. Gerar espelho → número, competência e os valores informados pelo órgão →
Conferir (uma linha por nota: valor, mão de obra, material, INSS, ISS, IRRF, líquido) → Gerar. A medição
nasce aí, em `espelho_gerado` (execução e reajuste, quando há reajuste), com os `.docx` para baixar.
Enviar ao faturamento → prévia do e-mail (destinatários, cópia, assunto, corpo editável, anexos com
tamanho) → Enviar: sai pela conta Microsoft de quem clicou (Minha conta) e a medição passa a
`espelho_enviado`. Gerar de novo cria versão nova (a anterior fica em "versões anteriores", com motivo);
o valor da medição segue a versão vigente. Opcional: anexar o PDF que o órgão mandou (evidência).
Protocolar continua pelo botão da linha da medição até o bloco 5. Obra sem regra ativa mostra "fluxo
antigo" e continua gerando o espelho pelo Power Automate.

**Espelho enviado por fora (issue #798).** Quando o espelho foi ao faturamento por e-mail, fora do sistema,
o passo Espelhos da página da medição tem "Já enviei por fora", ao lado de "Enviar ao faturamento": a
pessoa informa a data do envio (não futura, não anterior ao período do espelho) e, se quiser, uma
observação. Nenhum e-mail sai. A medição passa a `espelho_enviado`, o passo Notas abre e o registro entra
na linha do tempo, com quem fez. A data informada vale como o dia do envio do espelho no vínculo da nota
pela saída do espelho (`docs/adr/0005`), enquanto a versão dela for a vigente. O registro vale para a
versão vigente: a versão nova volta a pedir o envio. Versão já enviada pelo sistema não recebe o
registro, o repetido responde 409 e, com um envio pelo sistema em andamento ou preso, o registro espera
o envio terminar ou a liberação. Depois do registro, "Enviar de novo" continua possível e pede a
confirmação do reenvio.

**Data do envio por fora registrada errada.** Não há desfazer pela tela. O conserto é gerar o espelho de
novo (mesmos valores, com o motivo) e registrar o envio da versão nova com a data certa: a data da
versão substituída deixa de contar para o vínculo da nota (o e-mail do sistema, que é fato, continua
contando de qualquer versão). Enquanto a data errada estiver na versão vigente, ela vale: uma data
anterior à verdadeira pode ligar à medição uma nota livre de mesmo valor da obra, emitida entre as duas
datas; esse vínculo se desfaz à mão, no passo Notas, mas só depois de anexar a nota certa (a tela recusa desfazer o vínculo que deixaria a medição sem nota, e recusa gerar o espelho de novo com a medição já em nota emitida): até a nota certa existir, a nota da outra medição fica presa nesta. Custo da regra: quem registra a versão nova com a
data do envio dela deixa sem vínculo automático a nota emitida entre o envio da versão anterior e o da
nova; essa nota entra pelo PDF.

**Arquivos.** `dados/espelhos/<sha>.docx` (gerados), `dados/modelos/<sha>.docx` (modelos copiados pelo
`cadastro aplicar`), `dados/evidencias/<sha>.pdf`. O snapshot horário do backup cobre só o banco; essas
pastas vão pela cópia dos arquivos do backup (issues #55 e #441). O caminho gravado no banco é relativo à pasta do banco.

**Receita de uma onda nova (habilitar uma obra):**
1. Copiar os modelos Word da obra do motor antigo (`~/dev/lotufo-automacao-medicao/modelos/<OBRA-ID>/`)
   para `cadastro/modelos/espelho/<slug>/`, um por saída, com o nome da chave da saída (`medicao.docx`,
   `caceres-reajuste.docx`...). O `slug` é o do arquivo do contrato (`cadastro/contratos/<slug>.yaml`).
2. Escrever `cadastro/espelho/<slug>.yaml` com `situacao: prova`, pela tabela "Regra por obra" do plano
   `docs/superpowers/plans/2026-09-22-bloco-2-espelho.md` (entradas, parcelas de rateio, retenções por
   tributo com `trunc`/`round`, saídas com emissor, município e modelo). Fatores de rateio vêm das
   fórmulas da planilha-motor, nunca inferidos.
3. `cd backend && .venv\Scripts\python -m app.cli cadastro validar`: acusa controle faltando no modelo,
   emissor desconhecido, nomes de arquivo repetidos.
4. Acrescentar o gabarito da obra em `gabaritos-espelho.yaml`, no cadastro privado (o repositório público não leva
   valor real; `docs/adr/0032`). O gabarito dos tributos é a NFS-e emitida e conferida na produção (`notas`, com a BC
   impressa no DANFSe); o espelho real mais recente, copiado do `.docx` enviado ao faturamento (thread "Emissão NF"
   na caixa), é o gabarito do rateio (`espelhos`). `backend/tests/test_espelho_cadastro_real.py` lê o arquivo com
   `DASH_CADASTRO_DIR` apontando para o cadastro real. Nota nova num município ou emissor ainda sem prova entra também
   em `emissores-nfse.yaml` (`provada_por`). ISS ou BC 1 centavo fora é regra errada, nunca se ajusta o gabarito.
   Nota nova com INSS ou IRRF muda também `acertos`, no mesmo arquivo (em quantas notas a regra dá o valor impresso
   ao centavo): o teste conta de novo e diz o número.
5. Gerar o `.docx` no scratchpad com a regra real e abrir no Word contra o espelho real.
6. Trocar para `situacao: ativa`, commit, merge pela PR (conferência fechada e CI verde), `deploy.ps1 -SemFrontend`,
   `cadastro aplicar --ensaio` (espera `espelho: 1 alterados`) e `aplicar` em produção.
7. Avisar as operadoras; desligar o fluxo do Power Automate daquela obra só depois do primeiro
   espelho real sair pelo sistema e o faturamento emitir a nota sem ressalva.

**Modelos sem controle.** O validador exige no `.docx` os controles (`w:tag`) `valor`, `mo`, `material`,
`inss`, `iss`, `irrf`, `valor_extenso`, `medicao`, `periodo` que a saída preenche; `ibs`/`cbs` são aviso.
Modelo sem controle se corrige no Word (Desenvolvedor → Controle de conteúdo de texto, com a tag) antes
da onda. Casos conhecidos: Região Oeste (sem `periodo` e sem `valor_extenso` na medição).

## Envio de e-mail pela conta de cada pessoa

O Microsoft Graph serve ao envio e à leitura da conversa que o próprio sistema enviou (issue #644). O sistema não lê a caixa de entrada nem SharePoint.

1. No portal do Entra ID, no aplicativo `Dashboard Lotufo` (Registros de aplicativo; *Permitir fluxos de
   cliente público* = Sim, sem segredo de cliente), em Permissões de API → Microsoft Graph → delegadas:
   `Mail.Send`, `Mail.ReadWrite`, `User.Read` e `offline_access` (nenhuma exige consentimento de
   administrador). Subir com `rodar_producao.ps1 -GraphClientId 00000000-0000-0000-0000-000000000000 -GraphTenant 00000000-0000-0000-0000-000000000000`.
2. Cada pessoa de operação abre Minha conta (clique no próprio nome), clica em "Conectar minha conta
   Microsoft", digita o código em microsoft.com/devicelogin com a conta da Lotufo e depois usa "Enviar e-mail
   de teste". O e-mail tem que aparecer na caixa de entrada E nos itens enviados dela.
3. O token fica em `C:\DashboardLotufo\segredos\usuarios\usuario-<id>.txt`. Apagar o arquivo desconecta
   a pessoa. Token sem uso por 90 dias expira: basta conectar de novo.
4. `Mail.ReadWrite` é exigida pelo Graph para criar o rascunho e subir anexo acima de 3 MB. De e-mail, o sistema lê
   só a conversa da planilha/carta que ele mesmo enviou, com a conta de quem enviou e com essa pessoa logada: a
   resposta do órgão aparece no passo "Análise do órgão" da medição. Nada mais da caixa é lido.
5. **Tenant**: `organizations` e `common` não funcionam nesta conta. O endpoint de código de dispositivo
   responde AADSTS50059 ("No tenant-identifying information found") e a tela mostra "invalid_request".
   Passar o tenant explícito (o domínio do tenant ou o GUID do diretório).
6. Administração → "Contas Microsoft conectadas" mostra quem conectou e quando o token foi gravado.
7. **Janela de envio como no Outlook** (2026-09-25): destinatários em etiquetas com sugestão enquanto digita, botão
   "Para" que abre "Adicionar Destinatários", Cc e Cco, anexos em cartões e a assinatura de quem envia. As
   sugestões vêm só do que o sistema conhece (usuários, fiscais, faturamento, órgãos, obras e quem já recebeu e-mail):
   o diretório da Microsoft não é consultado, e o Conectar não pede permissão para ele (decisão de 17/11/2026).
8. **Assinatura**: o Graph não lê a assinatura do Outlook. Cada pessoa sobe a imagem da sua (PNG ou JPG, até 1 MB)
   em Minha conta; ela vai no fim de todo e-mail como imagem embutida. Arquivo em `dados/assinaturas/usuario-<id>`.
9. **Links de arquivo grande** (issue #118): o protocolo só aceita link cujo host seja exatamente um dos de
   `DASH_SHAREPOINT_HOSTS` (ex.: `<tenant>-my.sharepoint.com,<tenant>.sharepoint.com`, sem `https://`). O tenant
   da empresa não está no repositório: `rodar_producao.ps1` usa a variável no nível da máquina ou, sem ela, a
   primeira linha de `C:\DashboardLotufo\segredos\sharepoint-hosts.txt`. Sem nenhuma das duas, o log avisa na
   subida e a tela recusa todo link ("não estão liberados neste servidor"); nada sai com link errado.
10. **Teste com os e-mails redirecionados** (06/11/2026): com o arquivo `C:\DashboardLotufo\segredos\email-redirecionar.txt`
    (primeira linha = um endereço) ou a variável `DASH_EMAIL_REDIRECIONAR`, **todo** e-mail do sistema vai só para
    esse endereço, com `[TESTE]` no assunto e os destinatários de verdade escritos no alto do corpo. O registro do
    envio guarda os destinatários de verdade (são eles que o próximo envio propõe) e a auditoria (`correio.envio`)
    traz `redirecionado_para`. O arquivo é lido a cada envio: criar liga e apagar desliga, sem reiniciar. Ligado com
    endereço que não se lê, o envio é recusado ("mal configurado"), para nada ir ao destinatário por engano. Enquanto
    estiver ligado, toda tela mostra a faixa "E-mails em teste" (`/api/health` → `email_redirecionado`). A medição
    avança como num envio de verdade: desligar o teste não desfaz o que foi registrado.

## Nota fiscal (bloco 3)

**O que a pessoa faz.** Na linha da medição, botão **Notas** abre o painel: uma linha por nota esperada (as
saídas Lotufo do espelho vigente da medição) com valor, ISS, INSS, IRRF e líquido. Arrastar os PDFs que o
faturamento devolveu (vários de uma vez). A nota da Lotufo é lida (leiaute Prefeitura de Cuiabá / ISSNet,
que serve também a Várzea Grande, e DANFSe v2.0 do emissor nacional, usado pela Prefeitura de Cuiabá desde
09/2026), vinculada e **conferida ao centavo** contra a saída que atende (valor exato;
senão município): diferença de até 1 centavo num tributo aparece como "arredondamento" (o portal arredonda
onde algumas regras truncam); valor bruto, município, tomador ou tributo acima disso é "diverge" e vira aviso
no painel da engenharia, fechado por nota nova ou pelo botão **Justificar**. A nota divergente fica vinculada.
Quando toda saída esperada tem nota, a medição vai sozinha para **Nota emitida**; se o faturamento emitiu
menos notas do que o espelho previa, **Declarar completas** com justificativa. Nota de consorciada e a FRC
(marcar "é a fatura do consórcio") ficam como documentos da medição, sem leitura obrigatória. PDF sem texto
ou de leiaute desconhecido: o arquivo fica listado e a pessoa clica em
"Informar número, data e valor". O vínculo manual com uma NF do RM ("Vincular nota do RM") foi
retirado em 2026-09-25: a nota entra pelo PDF, e o RM confirma pelo número.

**DANFSe: dois geradores, qualquer ordem.** O DANFSe v2.0 sai do sistema do município ("Ambiente Gerador: 1") e,
desde 11/2026, também do próprio emissor nacional ("Ambiente Gerador: 2", numeração e série novas), que escreve os
rótulos de outro jeito e põe o canhoto do rodapé na frente do texto. O leitor aceita os dois e não depende da ordem
dos quadros. O que ele não consegue conferir não é proposto: rótulo com dois valores diferentes, duas chaves de
acesso no mesmo PDF, campo obrigatório ou tomador que não foi achado deixam o arquivo listado com o motivo
(`campos-ausentes:<campos>`), para a pessoa informar número, data e valor.

**Reler anexos que o leitor não lia (`notas reler`).** O PDF anexado antes de o leitor reconhecer o leiaute fica com
a leitura falha guardada, e a nota não nasce sozinha depois do deploy. Dois caminhos: a pessoa arrasta o mesmo PDF
de novo na medição (o sistema reconhece o arquivo e relê), ou o administrador roda, no servidor, com ensaio antes:

```
cd C:\DashboardLotufo\app\backend
$env:DASH_DB_PATH = "C:\DashboardLotufo\dados\dashboard.db"
.venv\Scripts\python -m app.cli notas reler --usuario <e-mail do administrador> --ensaio
.venv\Scripts\python -m app.cli notas reler --usuario <e-mail do administrador>
```

O ensaio só lê e lista, por documento, a nota que seria criada (número, emissão, valor, se o tomador é o órgão do
contrato) ou o motivo de continuar sem leitura; não grava nada. Para valer, faz por documento o mesmo que arrastar
o PDF de novo (guarda a leitura, cria a nota, liga à medição e confere contra o espelho) e grava `nota.releitura`
na auditoria com quem rodou. Ficam como estão: o documento que já tem nota informada à mão, o de medição cancelada
ou desistida e o que o leitor continua sem ler. Quando a nota já veio do RM, é a linha dela que ganha os valores
lidos e a confirmação, sem nota nova. A medição não muda de estado por causa disso, salvo a que nasceu do espelho e
estava só esperando a nota. Rodar de novo não repete nada. É gravação em produção: segue o rito da seção "Gravação
de dado na produção" (ensaio lido, backup antes, conferência depois).

**O que o RM faz.** Na rodada horária, a NF do RM com o mesmo número (e mesma emissão ou mesmo valor) da nota
lida preenche a linha dela e a marca `confirmada` (valor igual) ou `divergente`; nota sem PDF nasce `so_rm`
e, quando o PDF chega, é a mesma linha que ganha os valores lidos. O casador só olha medições em andamento
que ainda faltam nota e **não são legado** (nascidas do espelho ou de competência a partir de 07/2026): valor
igual a uma saída esperada aloca com regra `saida_espelho`, desde que a nota seja do dia do envio do espelho ao
faturamento ou posterior e não haja outra nota ativa de mesmo valor para a mesma saída (regras completas no item 5
de "RM"); centro de custo e soma do dia seguem com as mesmas duas travas (a NF ambígua fica sem vínculo desde o bloco 9). Recebimento: medição `protocolada` cujas notas **da coligada da entidade do contrato** cobrem o valor dela e têm o
título quitado vira `recebida`; a NFS-e da Lotufo ao órgão em obra de consórcio (coligada 1, repassada pelo
consórcio depois) não segura. Avisos (na tela inicial desde o bloco 6): `nota_divergente`, `nota_ausente_rm` (5 dias
após o protocolo sem o RM ver a nota), `nota_fora_da_medicao` (o RM tem a nota do PDF, ligada a outra medição ou repetida), `nota_cancelada_rm`, `nota_sem_protocolo`.

**Estados.** `espelho_gerado`/`espelho_enviado` → `nota_emitida` (pela nota) → `protocolada` → `recebida`.
`nf_emitida` deixou de existir: o botão "Emitir NF" saiu; "Receber" manual continua até o bloco 8.

**Remapeamento do legado (uma vez, com o serviço parado).** `nf_emitida` → `protocolada` (a data da nota vai
para `nota_emitida_em`), `recebida` continua, `prevista` sem valor → `cancelada`. O comando aplica a migração
021 antes:

```
cd C:\DashboardLotufo\app\backend
$env:DASH_DB_PATH = "C:\DashboardLotufo\dados\dashboard.db"
.venv\Scripts\python -m app.cli legado remapear --usuario <e-mail do dono> --ensaio
.venv\Scripts\python -m app.cli legado remapear --usuario <e-mail do dono>
```

O remapeamento é um ato só: rodar de novo diz quando foi feito e não muda nada. O relatório lista cada medição que
muda.

Ensaio sobre a cópia da produção de 2026-09-22: 426 → protocolada, 0 previstas canceladas, 201 recebidas
mantidas, `foreign_key_check` vazio.

**Receita de deploy do bloco 3**, nesta ordem: criar `C:\DashboardLotufo\watchdog.pause` → parar a tarefa
agendada → backup `dashboard-PRE-BLOCO3-<data>.db` → atualizar o checkout pinado e o `dist` →
`legado remapear --ensaio` → `legado remapear` → `cadastro aplicar` (CNPJ dos órgãos) → subir → `/api/health`
→ observar uma rodada do RM no `dashboard.log` (`app.rm`: sem alocação nem sugestão sobre o legado) →
apagar o `watchdog.pause`.

## Documentos de protocolo (bloco 4)

**Operação (tela Documentos).** Arrastar o PDF da certidão: o sistema lê o tipo (federal, FGTS, trabalhista,
estadual SEFAZ/PGE-MT, municipal de Cuiabá, falência TJMT), a empresa pelo CNPJ, a natureza, a emissão e a
validade; a pessoa confere e grava. A leitura manda: os campos só são digitados quando o PDF não tem texto ou
o leitor não reconhece (empresa, tipo, emissão, validade, natureza; na falência a validade vazia é calculada
em 30 dias úteis descontando feriados nacionais). **Certidão positiva pura (ex.: estadual CPD) é recusada**,
sem digitação que a contorne. Repetida (mesma empresa, tipo, emissão e validade) é recusada; se a
salva foi digitada com outro arquivo (que pode ser o PDF errado), a ficha diz o nome dele e oferece "Trocar o PDF". Se a certidão entra, ou é repetida, e a
que vale continua sendo outra (validade maior ou emissão mais nova), a ficha diz qual é; se essa outra foi digitada, "Trocar o PDF" a tira (menos quando a anexada já venceu e a outra não). O **CRF do FGTS** deve ser salvo pela página da Caixa com "Imprimir → Salvar como PDF" do navegador: salvo por driver de
impressora ele vira imagem (letras em curvas, sem texto) e cai no OCR (9 dos 13 CRFs do backup de 04/08/2026).
**PDF sem texto passa pelo OCR local** (decisão de 2026-09-24): as 2 primeiras páginas são desenhadas a 300 dpi
(`pypdfium2`) e lidas pelo Tesseract do servidor, um OCR por vez, prazo de 40 s; a leitura vai para conferência
com o aviso "lido por OCR" e a certidão gravada leva `observacao = "lida por OCR"`. Sem OCR instalado, ou se ele
falha, abre a digitação como antes. Prova de 2026-09-24 nos 23 PDFs sem texto da biblioteca: 22 com tipo, empresa
e validade iguais ao nome do arquivo; o 23º (falência da consorciada A) difere pelos feriados de 07/09 e 12/10, que o nome
não desconta. **Regularidade do mês**
(pacote do DP: folha, SEFIP/eSocial, INSS): anexar por empresa e competência; a partir do dia 10 o esperado é
a competência de dois meses antes (antes do dia 10, três meses antes ainda serve); o nome `MMAAAA - ...pdf`
pré-preenche a competência. Folha errada se corrige anexando a certa: o mesmo arquivo vale só na última empresa e no último mês em
que foi anexado (a tela diz de onde ele saiu), e no mesmo mês vale o último anexado; mês que ainda não acabou só entra lido do cabeçalho.
**ZIP**: um por empresa, com as vigentes na data escolhida
(`Certidoes - <Empresa> - <data>.zip`, arquivos `<Empresa> - <TIPO> - <validade>.pdf`).

**O que é exigido** mora no cadastro: `orgaos.yaml` (`documentos_medicao`, `documentos_reajuste`; chaves
`federal fgts trabalhista estadual municipal falencia regularidade`), exceção por contrato no YAML do contrato
(mesmos campos; Deciolândia está com as duas listas vazias) e composição dos consórcios em `entidades.yaml`
(`consorciadas`, e `regularidade_propria: true` quando a folha é do consórcio, como no Complexo Leblon). Mudar:
editar o YAML → `cadastro validar` → `cadastro aplicar --ensaio` → `cadastro aplicar`. O checklist do protocolo
e os alertas "Documentos da empresa" e "Regularidade do mês" seguem o cadastro.

**Carga das certidões** (ato separado, com backup e OK): baixar a biblioteca "Certidões (documentos)" do site
**DepartamentodeEngenharia** (`/sites/DepartamentodeEngenharia/Certidoes`, uma pasta por empresa; o endereço
antigo no site GestaoContratosFaturamento dá 404 desde set/2026) para uma pasta local (o sistema não lê
SharePoint) → backup do banco →
`python -m app.cli documentos importar <pasta> --usuario <e-mail do dono> --ensaio` → conferir o
relatório (gravadas, repetidas, vencidas, positivas, sem leitura) → rodar sem `--ensaio` → a operação digita os
`sem_leitura` pela tela. Ensaio de 2026-09-23 sobre cópia da produção com o backup de 04/08: 20 gravadas,
27 vencidas, 2 positivas (estaduais das consorciadas A e B), 14 sem texto. **Carga real em 2026-09-24 08:36** (backup
`dashboard-PRE-CERTIDOES-20260924-083617.db`), biblioteca baixada no dia (92 PDFs): 33 gravadas, 33 vencidas,
3 positivas (SEFAZ-MT consorciada B ×2 e consorciada A, positivas de fato), 23 sem texto (FGTS salvo como imagem, quase todos).

**OCR no servidor (instalação única).** Tesseract: `winget install --id UB-Mannheim.TesseractOCR -e` (fica em
`C:\Program Files\Tesseract-OCR`). Português: `por.traineddata` do repositório oficial `tesseract-ocr/tessdata_fast`
em `C:\DashboardLotufo\dados\tessdata\` (ao lado do banco; o sistema acha sozinho). Outro lugar: `DASH_TESSDATA`
(pasta do idioma) e `DASH_TESSERACT` (executável). Sem os dois, o OCR fica desligado e nada quebra. Teste real:
`DASH_TESSDATA=<pasta> pytest tests/test_leitura_pdf.py` (sem a variável, o teste do OCR é pulado).

**Receita de deploy do bloco 4**: `deploy.ps1` com frontend (a migração 024 aplica na subida) →
`cadastro aplicar --ensaio` e real (nomes curtos, Montante, consorciadas, regularidade na SINFRA, exceção da
Deciolândia) → `/api/health`. A carga das certidões vem depois, com a pasta do dia.

## Protocolo de medição (bloco 5)

**Operação (página da medição).** Abra a medição pela Fila de Medições ou pela obra (Obras › a obra › Medições). Os
passos ficam no alto da página; o que falta em cada um aparece nele.

1. **Espelhos**: "Gerar espelho", "Conferir antes de gerar" e "Enviar ao faturamento". O espelho já feito fora se
   registra em "Espelho feito fora do sistema".
2. **Notas**: arraste os PDFs das notas (os que o faturamento manda em resposta ao espelho entram sozinhos). A que
   espera conferência tem o "Validar".
3. **Envio da nota**, onde o órgão pede carta (MT-PAR, SES e prefeituras): digite o nº do ofício e clique em "Montar o
   e-mail". O sistema grava o número no padrão do órgão (`CT-301-LT-2026`) e avisa, junto do campo, quando ele já foi
   usado; "Trocar o nº" corrige até o envio. Depois, "Montar a carta" (carta com o papel timbrado, notas e certidões num
   PDF só), "Baixar para assinar", assine no DocuSign e arraste a carta assinada de volta. Nos outros órgãos, o e-mail já
   abre montado.
4. No mesmo passo, confira destinatários, texto e anexos; o que falta fica ao lado ("Falta no e-mail"), com o Anexar.
   **Enviar a nota** abre a confirmação com o que vai, o que falta e o que vai vencido. O e-mail sai pela conta de quem
   envia, e só depois de aceito a medição vira `protocolada`. O envio feito fora se registra em "Registrar envio externo".
5. **Pagamento**: a espera do órgão. O que ele responde por e-mail aparece em "Respostas por e-mail", na Análise do órgão
   ou, na obra sem esse passo, no Envio da nota e no Pagamento.
6. Quando o órgão der o número do processo, registre-o no passo Envio da nota. O comprovante em papel ainda não tem lugar
   na tela.

A planilha e a carta da medição saem antes, nos passos "Planilha e carta" e "Análise do órgão", nas obras que os têm.

A **conferência do assinado é aviso**, não trava: páginas iguais às do montado (semelhança ≥ 0,90), o mesmo
`Docusign Envelope ID` em todas e, no fim, só o "Certificado de Conclusão" (pode ter várias páginas). Página
trocada, envelope misturado ou PDF sem carimbo viram pendência. Além da semelhança, todo número da página montada (data,
valor, código) tem de estar na assinada, e o assinado tem de trazer o código invisível da montagem de agora: o assinado de
uma montagem anterior aparece como divergente. Semelhança e envelope provados em 2026-09-24 com três PDFs reais
(Cavalaria CT-291, 92 páginas; MT-388 CT-073 com 4 páginas de certificado; Orla CT-286 sem assinatura).

**Famílias e etapas.**

| Família | Etapas | PDF montado | Solto no e-mail | Marca protocolada |
|---|---|---|---|---|
| MTPAR | única | carta, notas, certidões | — | sim; execução e reajuste em ofícios separados; pede devolutiva |
| SES | única | capa, carta, notas, certidões, peças (com divisórias) | — | sim; execução e reajuste podem ir juntos |
| SINFRA | 1) medição assinada | carta, peças | planilha editável | não |
| SINFRA | 2) nota, certidões e regularidade | — (sem carta) | notas, ZIP das certidões, CNO, regularidade | sim, com o ofício da etapa 1 |
| Prefeitura | única | carta, notas | ZIP das certidões, peças soltas | sim |

Na SINFRA, a execução e o reajuste vão no mesmo e-mail, cada um no seu PDF e com carta própria (o reajuste usa
`reajuste_carta_*`). Limite de 25 MB por documento na SINFRA e 25 MB por e-mail (limite do Exchange sobre a
mensagem codificada).

**Onde mudar.** Textos da carta e do e-mail: `cadastro/cartas.yaml` (por família; campos entre chaves são
preenchidos pelo sistema, os desconhecidos ficam visíveis). Destinatário da carta, peças (ordem, `exigida`,
`solto`, `naturezas`) e ordem das certidões: `cadastro/orgaos.yaml`. Fiscal da carta (cargo, tratamento,
portaria), `objeto_completo` e comprovante do CNO (`cno_pdf`): YAML do contrato. O fiscal tirado do YAML deixa de valer na
carta e no e-mail no `aplicar` seguinte, que o diz nos avisos; a linha dele fica no banco. Na troca de fiscal,
acrescente o novo e deixe o antigo no arquivo: a carta com a data de um envio passado sai com o fiscal daquele dia, e sem
ele sai sem "A/C". Na obra com o "A/C" escrito em `carta_medicao.ac`, a carta da medição segue esse texto e não a lista:
corrija os dois. O `aplicar` mostra o texto na troca do fiscal e repete o aviso enquanto o nome de antes estiver nele,
mesmo sem o nome do meio ou com título; apelido, nome com erro e setor ele não reconhece, e aí avisa só na troca, e a tela não
avisa. Papel timbrado: `logo` e
`fundo` do emitente em `cartas.yaml`. Depois: `cadastro validar` → `aplicar --ensaio` → `aplicar`.
Levantamento das cartas reais: `docs/levantamento-protocolo-2026-09-24.md`.

**Garantia do contrato** (issue #65, decisão de 15/10/2026). No YAML do contrato: `garantia: {apolice, vigencia_fim, arquivo}`
(`arquivo` é o PDF, dentro da pasta do cadastro, copiado por `aplicar`). Cada instrumento `endosso_garantia` com `vigencia_fim` e `apolice` (a do contrato; sem `apolice` o `cadastro validar` recusa) substitui a vigência
da garantia (vale o de data mais recente; instrumento aplicado não muda, correção é instrumento novo). A garantia
avisa aos 30 dias (ação aos 15, crítico vencida) para operação e diretoria, na tela Documentos e em Avisos, até
o marco `baixa_garantia`, também na obra suspensa (paralisada) ou em encerramento;
contrato sem `garantia` no cadastro não avisa. A ART saiu do contrato (#239): não há
número, PDF nem aviso, e `art:` preenchido no contrato é recusado pelo `cadastro validar` (`art: null` passa). A ART
continua só como peça `art` do pacote do protocolo, em `pecas` do órgão em `orgaos.yaml`.

**Receita de deploy do bloco 5**: `deploy.ps1` com frontend (a migração 025 aplica na subida; `fpdf2` entra no
venv pelo `requirements.lock`) → `cadastro aplicar --ensaio` e real (9 órgãos e `geral.cartas`) → `/api/health`.

## Monitor do SIGA (issue #327)

O robô do SIGA (fora deste repositório) manda a cada rodada o que leu para `POST /api/siga/leituras` e pergunta
o que acompanhar em `GET /api/siga/processos`, as duas com `Authorization: Bearer <token>`. As telas leem
`GET /api/siga` (sessão). Nada se apaga: leitura repetida não cria linha. Cada pedido tem o teto geral de 2 MB:
rodada maior vai em mais de um POST com o mesmo `lido_em` (cada um grava só o que traz).

**Frequência e processos encerrados (issue #657).** A rodada completa acontece no máximo uma vez por hora: o
servidor só abre outra quando a última completa terminada começou há 59 minutos ou mais (`COMPLETA_A_CADA` em
`app/siga.py`), e a tela SIGA relê de hora em hora. A tarefa agendada do robô, fora do repositório, pode passar a
rodar de hora em hora; enquanto ela rodar de 15 em 15 minutos, as chamadas do intervalo recebem "nada a ler"
(`rodada_id: null`), a não ser que haja pedido feito na tela. O servidor deixa de mandar ao robô o processo
**encerrado**, tanto em `GET /api/siga/processos` quanto no início da rodada: o ligado a medição recebida (baixa do
RM) e o arquivado no SIGA (setor do último volume com "Arquivo", estado do último volume começando por "Arquiv", ou a
movimentação mais recente, fora Marcação e Anotação, começando por "Arquiv" e não cancelada). Nada é gravado nem
apagado: o encerramento é derivado a cada leitura, e a medição que deixa de estar recebida devolve o processo à
lista. O processo arquivado deixa de ser lido, então um desarquivamento só chega com "Pedir leitura" no histórico
dele (o pedido feito para o processo é atendido mesmo com ele encerrado). Na tela, os encerrados ficam na seção
"Encerrados", recolhida, no fim da página, sem cor de atraso.

**Movimentação cancelada pelo órgão.** A transferência feita por engano e cancelada deixa de contar nos dias parado, no
arquivamento e nas novidades, nos três jeitos em que o SIGA pode mostrá-la: a linha muda de nome ("Transferência
Cancelada"), nasce outra ("Cancelamento de Movimentação") ou some do histórico. Se dois deles vêm juntos, é um
cancelamento só: a linha "Cancelamento de Movimentação" não tira outro andamento quando já há uma linha que diz
"Cancelada", ou quando a original sumiu na mesma leitura. A linha que a leitura mais nova não traz mais
continua gravada, com a hora em `siga_movimentacoes.retirada_em` (migração 129), e volta a contar se voltar a vir. O robô
manda o histórico inteiro ou o fim dele; o que é mais antigo que o começo da lista não muda.

1. **Token em arquivo**: `C:\DashboardLotufo\segredos\siga-token.txt` (uma linha, UTF-8, ao menos 32 caracteres
   aleatórios). Gerar e gravar sem BOM (o `>` do PowerShell 5.1 grava UTF-16 e o arquivo é recusado):
   `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [IO.File]::WriteAllText('C:\DashboardLotufo\segredos\siga-token.txt', [Convert]::ToBase64String($b), (New-Object Text.UTF8Encoding $false))`.
   O mesmo token vai para o robô (item 4). Nunca no repositório nem na tarefa agendada.
2. **Variável** `DASH_SIGA_TOKEN_ARQUIVO` com o caminho do arquivo, no nível da máquina (como `DASH_RM_ENDERECO`), e
   reiniciar a tarefa de `<servidor>` pela skill `deploy`. O arquivo é lido a cada pedido: trocar o token não pede
   reinício. Sem a variável (ou com o arquivo vazio ou ilegível), as duas rotas do robô respondem 503 "Monitor do
   SIGA não configurado"; token errado ou ausente, 401.
3. Conferir, de uma máquina com o certificado importado (seção "Certificado nos navegadores"):
   `Invoke-RestMethod https://<vm>:8080/api/siga/processos -Headers @{Authorization = "Bearer <token>"}`
   devolve a lista (vazia antes da primeira rodada).
4. **Lado do robô** (issue #331): o robô guarda o token no cofre de credenciais do Windows da conta em que a tarefa
   dele roda, pelo `salvar-token-dashboard.bat` da pasta do robô (cola o token uma vez; rodar de novo substitui),
   como já faz com a senha do MT Login e a conta Microsoft. Ele fala com a dashboard pelo endereço configurado no
   repositório dele (hoje em `<servidor>`, apontando para a VM). **Desde o corte para HTTPS (issue #425)** o endereço é
   `https://<vm>:8080` e o robô precisa confiar no certificado da dashboard; a mudança no robô é do dono:
   - trocar o endereço da dashboard de `http://<vm>:8080` para `https://<vm>:8080` (o nome tem que ser um dos do
     certificado: nome curto, nome DNS completo ou IP);
   - na máquina em que o robô roda, importar o `cert.pem` em `Cert:\LocalMachine\Root` (seção "Certificado nos
     navegadores"); se o cliente HTTP do robô não usar o repositório do Windows (ex.: `requests` do Python, que usa a
     lista do `certifi`), apontar a verificação dele para uma cópia do `cert.pem`, nunca desligá-la;
   - conferir com o item 3 e, na rodada seguinte, sem "dashboard: ..." novo no `dados\monitor.log` dele.
   Sem essas mudanças o robô registra "dashboard: ..." e a leitura para de chegar até ele ser trocado. No início de cada rodada pede a lista (`GET /api/siga/processos`) e a junta com a lista
   local dele (o mesmo código conta uma vez; processo da dashboard só com número fica fora, porque abrir pelo número
   exige captcha); no fim, logo depois de gravar o estado local, manda a leitura (`POST /api/siga/leituras`). Dashboard
   parada, sem token ou token recusado: o robô registra "dashboard: ..." no `dados\monitor.log` dele e a rodada e o
   e-mail seguem normais.
5. **Trocar o token**: gerar o arquivo de novo (item 1) e rodar o `salvar-token-dashboard.bat` com o valor novo. Trocado
   só de um lado, o robô registra 401 no log dele e a leitura para de chegar; as movimentações não se perdem (a
   próxima rodada com os dois lados iguais manda tudo o que está no SIGA), só as rodadas do intervalo ficam sem
   registro de leitura.
6. **Conferir pela tela**: Administração › Monitoramento mostra a última leitura do monitor e quantos processos ele acompanha;
   a tela SIGA mostra "Lido às" com a hora da rodada e, sem leitura há mais de 2 horas úteis, "O monitor do SIGA não
   lê desde …".

**Link do SIGA na etapa 4**: a operação cola o link que o órgão mandou (ou só o código do parâmetro `n=`) no campo
"Link do SIGA" do protocolo enviado ou do registro por fora; o servidor grava o código em `siga_processos`, ligado ao
protocolo, e o robô passa a acompanhá-lo pela lista de `GET /api/siga/processos`. O domínio aceito é o de
`DASH_SIGA_LINK_MODELO` (`https://`, com `{codigo}`); sem a variável só o código colado vale.

O processo cujo número é **igual** (maiúsculas, sem espaços) ao "Nº do protocolo no órgão" de um protocolo enviado,
ou ao número de um envio registrado por fora, fica ligado à medição na rodada seguinte do robô. Número parecido não
liga.

**Link "Abrir no SIGA"** (tela SIGA): a variável `DASH_SIGA_LINK_MODELO` guarda o modelo do link de acompanhamento,
começando em `https://` e com `{codigo}` no lugar do código do processo (o que vem no parâmetro `n=` do link que o
órgão manda). Sem a variável, ou com modelo sem `https://` ou sem `{codigo}`, a tela não mostra o link.

**Atualizar pela tela** (issue #342): quem vê a tela SIGA pede a leitura de um processo ou de todos
(`POST /api/siga/atualizar`). O servidor grava o pedido e manda o Windows iniciar a tarefa agendada do robô
(`schtasks /Run /TN <tarefa do robô>`, sem shell, com prazo de 15 segundos); com uma rodada iniciada há menos de 10
minutos e sem fim não dispara, e o robô atende o pedido ao terminar a rodada atual. Clique repetido com o pedido
ainda em aberto não cria outro pedido, mas dispara de novo.

1. **Variável** `DASH_SIGA_TAREFA` com o nome da tarefa agendada do robô, no nível da máquina (como
   `DASH_SIGA_TOKEN_ARQUIVO`), e reiniciar a tarefa de `<servidor>` pela skill `deploy`. Sem a variável, os botões
   somem da tela (`pode_atualizar: false` em `GET /api/siga`) e o pedido responde 503.
2. **Conferir que o servidor inicia a tarefa**: a dashboard roda como SYSTEM, que pode iniciar qualquer tarefa
   agendada. Num PowerShell de administrador, `schtasks /Query /TN "<tarefa do robô>"` mostra a tarefa com o nome
   exato da variável. Depois, na tela SIGA, "Atualizar todos": em até 2 minutos `robo.estado` de `GET /api/siga`
   passa a `lendo`. "O Windows não iniciou o robô: …" traz a saída do `schtasks` (nome errado, tarefa
   desabilitada); "O robô não começou" quer dizer que o Windows aceitou, mas a tarefa não rodou (o usuário do robô
   desconectado do servidor).
3. **Conversa com o robô** (rotas de serviço, com o mesmo token das leituras). No início, `POST /api/siga/rodadas`
   ("comecei"): o servidor responde `rodada_id`, `tipo` e `processos` (o mesmo formato de `GET /api/siga/processos`).
   A rodada é completa (todos os processos vivos) com pedido "todos" em aberto ou quando a última rodada completa
   terminada começou há 59 minutos ou mais (`tipo: automatica` quando é completa por tempo, no máximo uma por hora;
   `pedido` nos demais casos); senão, só os processos pedidos e os novos. Processo novo é o que ainda não tem
   leitura e nenhuma rodada chamou: entra sozinho na pergunta seguinte do robô, uma vez, sem depender de
   `DASH_SIGA_TAREFA`; se o robô não conseguir ler, ele segue na rodada da hora. O tempo até a leitura é o intervalo
   da tarefa agendada do robô. Fora do horário, o robô manda `{"so_pedidos": true}` (issue
   #347): o servidor não abre rodada completa por tempo e só atende os pedidos em aberto e os processos novos, que
   valem a qualquer hora.
   `rodada_id: null` quer dizer nada a ler. As leituras continuam
   por `POST /api/siga/leituras`. No fim, `POST /api/siga/rodadas/<id>/fim` com
   `{"nao_lidos": [{"codigo" ou "numero", "motivo"}]}` ("terminei"); se cair, `POST /api/siga/rodadas/<id>/falha` com
   `{"motivo"}`. Antes de encerrar, o robô pergunta de novo em `POST /api/siga/rodadas` se chegou pedido. Rodada já
   terminada recusa outro fim ou falha (409). O motivo é gravado com até 300 caracteres. "Comecei" repetido com a
   rodada aberta há menos de 10 minutos devolve a mesma rodada (o robô repetindo por falta de resposta).
4. **O que a tela mostra** (bloco `robo` de `GET /api/siga`): `lendo` (rodada iniciada há no máximo 12 minutos e
   sem fim), `na_fila` (pedido em aberto) ou `parado`; os pedidos em aberto, com quem pediu e quando; e os avisos:
   o Windows recusou o último disparo, pedido parado há mais de 2 minutos sem rodada, a última rodada terminada
   falhou ou deixou processos sem ler ("não lido às HH:MM: …" por processo e "N de M processos não foram lidos";
   só para o processo vivo há mais de 2 horas úteis sem leitura que deu certo, pela mesma regra de horário do "O
   monitor do SIGA não lê desde …", ou que nunca foi lido), e
   rodada iniciada há mais de 12 minutos sem fim (só a mais recente; o Windows encerra o robô aos 10). Cada aviso de rodada vale até
   a próxima rodada terminar sem aquele problema; o do disparo, até o próximo disparo aceito. A lista só diz "concluída"
   quando a leitura foi gravada: o "terminei" sem a leitura (recusada com 422, por uma data inválida, ou perdida na
   rede) aparece como "não foi concluída". O robô manda a leitura antes do "terminei".

## Radar de licitações (issue #908)

O radar de licitações (fora deste repositório; o porquê está no `docs/adr/0018`) lê as fontes, junta, classifica e
entrega a leitura à dashboard, que só guarda e mostra. Uma rodada são três pedidos, todos com
`Authorization: Bearer <token>`: `GET /api/radar/estado` (o resumo de cada certame que a dashboard já tem),
`POST /api/radar/certames` (só os certames novos ou de resumo diferente) e `POST /api/radar/leituras` (fecha a
rodada: a hora da leitura, as chaves que o radar lista hoje, a situação das fontes, os alertas do dia por regra, os pares
que ele não conseguiu provar iguais, o quadro de resultados e, até o corte, as favoritas, as descartadas e as
conferências dele; #919). Cada pedido
tem o teto geral de 2 MB: o radar divide os certames em pedidos de até 1 MB. Nada se apaga: o certame que sai da
lista do radar fica gravado com a data em que saiu, e a favorita que o radar deixa de mandar fica gravada como
tirada; o par que ele deixa de listar fica gravado com a data, e o quadro de resultados que não vem numa rodada
continua o último que veio. As telas (Triagem, Favoritas, Todas, Resultados e Fontes) leem as rotas
`/api/licitacoes/...` (sessão e `ver_licitacoes`: só o administrador); a Administração › Monitoramento mostra a última leitura
do radar ao lado da do monitor do SIGA. Depois do corte, `GET /api/radar/decisoes` devolve as favoritas, as
descartadas e as conferências ("é o mesmo / é outro") em vigor.

1. **Token em arquivo**: `C:\DashboardLotufo\segredos\radar-token.txt` (uma linha, UTF-8, ao menos 32 caracteres
   aleatórios), gerado e gravado sem BOM como o do SIGA (seção "Monitor do SIGA", item 1, trocando o nome do
   arquivo). É outro token: o do SIGA não abre as rotas do radar, nem o contrário. Nunca no repositório nem na tarefa
   agendada.
2. **Variável** `DASH_RADAR_TOKEN_ARQUIVO` com o caminho do arquivo, no nível da máquina, e reiniciar a tarefa de
   `<servidor>` pela skill `deploy`. O arquivo é lido a cada pedido: trocar o token não pede reinício. Sem a variável
   (ou com o arquivo vazio ou ilegível), as três rotas do radar respondem 503 "Radar de licitações não configurado";
   token errado ou ausente, 401.
3. Conferir, de uma máquina com o certificado importado (seção "Certificado nos navegadores"):
   `Invoke-RestMethod https://<vm>:8080/api/radar/estado -Headers @{Authorization = "Bearer <token>"}` devolve
   `decisoes: radar` e a lista de resumos (vazia antes da primeira rodada).
4. **Lado do radar**: o radar guarda o token no cofre de credenciais do Windows da conta em que a tarefa dele roda
   e fala com a dashboard pelo endereço configurado no projeto dele. Ele precisa confiar no certificado da dashboard
   (como o robô do SIGA, seção "Monitor do SIGA", item 4): apontar a verificação para uma cópia do `cert.pem`, nunca
   desligá-la. Dashboard parada, sem token ou token recusado: o radar registra a falha no log dele e a coleta e o
   e-mail dele seguem normais; a rodada seguinte manda o que ficou para trás, porque o que ele manda sai da
   comparação dos resumos.
   As favoritas são espelho: a lista que o radar manda em `decisoes.favoritas` substitui a anterior, e a lista vazia
   tira todas (as linhas ficam, com a data). O radar que não conseguiu ler as próprias favoritas manda o fechamento
   **sem** `decisoes`, e nada muda.
5. **Conferir pela tela**: Licitações › Triagem mostra a hora da última leitura, e Licitações › Fontes a situação de
   cada fonte nela (com problema, aguardando ou lida). "O radar não lê desde …" aparece
   quando a última leitura é de antes do dia esperado: hoje, se hoje é dia útil e já passou das 10h; senão, o dia
   útil anterior. O radar depende de sessão aberta na máquina em que roda: dia sem sessão é dia sem leitura, e a
   dashboard não lê no lugar dele.
6. **Trocar o token**: gerar o arquivo de novo (item 1) e gravar o valor novo no cofre do lado do radar. Trocado só
   de um lado, o radar registra 401 e a leitura para de chegar; nada se perde.

**Banco restaurado de backup**: nenhum passo. A rodada seguinte compara os resumos com o banco restaurado e manda de
novo o que falta.

## Tela inicial e avisos (bloco 6)

**Início** (home da operação e do admin; a diretoria abre o Painel até o bloco 8): três números e os
avisos. "Medições protocoladas no mês: X de N": N são os contratos `ativo` sem encerramento iniciado;
X, os que têm ao menos uma medição cuja **primeira** data de protocolo cai no mês. "Valor protocolado"
soma o valor protocolado (cheio) dessas medições; o mês anterior segue a mesma regra. Reprotocolo não conta
de novo.

**Catálogo em vigor** (`app/avisos.py`, registro único; a tela só desenha):

| Aviso | Nível | Some quando |
|---|---|---|
| Documentos da empresa (um por empresa) | ação se venceu ou falta, atenção se vence em breve | a certidão válida é gravada em Documentos |
| Regularidade do mês (a partir do dia 10) | ação | a regularidade da competência esperada é anexada |
| Nota divergente do espelho | ação | a nota é justificada ou trocada |
| Nota ausente do RM (5 dias após o protocolo) | atenção | o RM confirma a nota |
| Nota cancelada no RM | ação | outra nota é vinculada à medição |
| Execução vencendo (60 dias) | atenção; crítico a 30 dias e depois de vencida | aditivo ou apostilamento de prazo carregado no cadastro |
| Vigência vencendo (60 dias, só órgão com `vigencia_automatica: false`) | idem | idem |

Contrato suspenso ou em encerramento não tem aviso de prazo; no suspenso com ordem de paralisação aberta fica só o
de "obra paralisada", para a diretoria. Aviso nenhum some por "dispensar": só por ato real. Ordem: nível, depois dias (o que vence antes, ou já venceu, primeiro), depois obra. O bloco 7 troca o
aviso de prazo pela versão completa e acrescenta os de reajuste; o bloco 8, o de pagamento.

**Medições** (menu): as medições entre o espelho e o pagamento, com o próximo passo e a data do último
marco; filtro por obra e estado; a linha abre a obra.

**Página da obra**: cabeçalho (órgão, instrumento, execução e vigência com os dias, valor vigente e cota da
Lotufo, status) e as abas Medições (espelho, medições e protocolo), Notas, Documentos, Reajuste, Prazos e
Contrato. Reajuste, Prazos e Contrato só mostram o cadastro (mudar é no YAML). Links antigos continuam:
`/contratos/7/protocolo` abre Medições; `/cronograma` e `/aditivos` abrem Contrato.

## Reajuste, prazos e encerramento (bloco 7)

**Ciclo do reajuste** (`app/reajuste.py`, aba Reajuste da obra). Um ciclo por data-base do contrato. O reajuste
vale a partir do mês do aniversário; o aviso "pleito não enviado" começa 30 dias antes do dia 1º desse mês
(atenção antes do aniversário, ação depois). Enviado o pleito, vira "apostilamento pendente há N dias" (a
diretoria vê depois de 90 dias). Fecha com o `apostilamento_reajuste` do cadastro da mesma data-base e ciclo (sem
`data_base` nos dados vale a única data-base; sem `ciclo`, o ano da eficácia ou da data). Só o ciclo corrente
conta. `sem_reajuste: true` desliga.

**Prazo** (`app/prazos.py`, aba Prazos). O relógio é a execução vigente: aviso a 60 dias (atenção), crítico a 30;
vencida sem pedido vira "instrumento pendente" crítico, também para a diretoria. Pedido enviado troca o aviso por
"prorrogação pedida em DD/MM (CT), instrumento pendente há N dias" até entrar um instrumento de prazo assinado na
data do envio ou depois. Vigência só conta em órgão com `vigencia_automatica: false`. Folga (vigência − execução)
menor que a do contrato (`folga_vigencia_dias` no YAML) ou a do órgão vira "folga quebrada". Paralisação aberta
(última `paralisacao` sem `reinicio` depois) suspende o aviso de execução e vira "obra paralisada" para a
diretoria. Endosso do seguro-garantia: instrumento de prazo assinado nos últimos 60 dias sem `endosso_garantia`
(com `referente: <chave>` ou data posterior) avisa (atenção até 5 dias, ação depois). Instrumento assinado depois do
fim da execução que prorroga é marcado "retroativo" e nunca recusado.

**Pleitos** (`app/pleitos.py`): reajuste, prorrogação de prazo e comunicação de conclusão, com o mesmo caminho do
protocolo (ofício gerado, anexos, montar, assinar no DocuSign, arrastar o assinado, prévia, enviar). Anexos
exigidos: memória de cálculo e cronograma no reajuste, cronograma no prazo. No prazo, a "Curva S.xlsx" (competência,
previsto vigente, previsto anterior à última repactuação e medido, acumulados; issue #293) entra sozinha nos anexos ao
criar o pedido e é trocada pela do dia a cada "montar" (fica em `curvas/` na pasta de dados). Ela não se remove, e o
nome "Curva S.xlsx" não se usa em anexo arrastado no prazo. O "O que falta", a prévia e o envio comparam as células da
curva anexada (competência e centavos) com a curva dos dados de agora, não os bytes do xlsx (issue #447: o zip muda
com o sistema e as versões do openpyxl sem o dado mudar). Curva que falta, que mudou desde o "montar" (cronograma
novo, medição mudada ou cancelada, versões superadas) ou cujo arquivo sumiu de `curvas/` ou não bate com o sha256
trava o envio, e a justificativa não libera; o botão "Atualizar curva S" troca (ou regrava) a curva sem montar a carta
de novo, então a assinada do DocuSign fica. Sem previsto vigente, não há curva. Justificativa de prazo que fala em
chuva sem paralisação cadastrada vira pendência. Destinatários: `protocolo_para` do órgão, fiscal vigente e
`destinatarios_extras`; cópia `protocolo_copia` do órgão mais `copia_extras` do contrato. Textos em `cartas.yaml` (`pleito_reajuste`, `prazo`,
`conclusao`; `<campo>_<família>` vence o comum: o reajuste da SINFRA cita a IN 001/2024).

**Medição final** (tabela de medições, "Medição final"): põe o contrato em encerramento (se ainda não estava).
Desmarcar pede motivo e só tira o encerramento se nenhuma outra medição for final. `cadastro aplicar` preserva o
encerramento de contrato com medição final mesmo com o YAML em `ativo` e avisa para atualizar o YAML. Em
encerramento os avisos de prazo param e fica "conclusão não comunicada" até a carta de conclusão sair.

**Cadastro** (YAML do contrato):

```yaml
folga_vigencia_dias: 78            # vence a do órgão
instrumentos:
- {chave: paralisacao-2026-02, tipo: paralisacao, data: '2026-02-01', numero: Termo de Paralisação 004/2026}
- {chave: reinicio-2026-05, tipo: reinicio, data: '2026-05-05'}
- {chave: endosso-ta-3, tipo: endosso_garantia, data: '2026-08-01', referente: ta-3}
- {chave: marco-provisorio, tipo: marco_encerramento, data: '2026-10-01', marco: provisorio}  # conclusao, provisorio, definitivo, baixa_garantia
pleitos_anteriores:                 # enviados antes do sistema; não duplicam ao reaplicar
- {tipo: reajuste, oficio: CT-122-LT-2026, data: 2026-04-23, data_base: 2023-03, ciclo: 2026}
- {tipo: prazo, oficio: CT-282-LT-2026, data: 2026-08-07, dias: 180}
- {tipo: conclusao, oficio: CT-245-LT-2026, data: 2026-07-31}
# corrigir pleito já aplicado com data ou ofício errado (#399): o item com `corrige` substitui o antigo na lista;
# só pleito do cadastro (o da tela não se corrige aqui); `data` dentro de `corrige` é a gravada, opcional, e confere
- {tipo: prazo, oficio: CT-300-LT-2026, data: 2026-05-06, dias: 180, corrige: {oficio: CT-300-LT-2026, data: 2026-08-14}}
- {tipo: valor, oficio: CT-301-LT-2026, data: 2026-03-27, valor: '1.000.000,00', objeto: 1ª RPFO}  # pedido de aditivo de valor; atendido pelo aditivo de valor assinado depois
# o pleito tirado do arquivo (posto na obra errada) deixa de contar como enviado e o relatório do aplicar diz qual; de volta ao
# arquivo, volta a contar
```

**Receita de deploy do bloco 7**: `deploy.ps1` com frontend (migração 026 na subida) → `cadastro aplicar
--ensaio` e real (textos dos pleitos, 20 pleitos anteriores, folgas de Espaço Show e Granito, paralisações da MT-402
e da Coxipó 2ª) → `/api/health`.

## Diretoria e QDOP (bloco 8)

**Tela da diretoria** (`app/diretoria.py`; menu "Diretoria", home da diretoria; `/painel` abre ela). Tudo na
cota da Lotufo (`contratos.cota`, arredondamento único); valor de uma medição é o atestado quando houver, senão o
protocolado.

- **Onde está o dinheiro:** medido esperando nota (espelho gerado ou enviado), nota emitida esperando protocolo,
  protocolado esperando pagamento (por faixa de dias desde o **primeiro** protocolo: até 30, 31 a 60, mais de 60,
  e por órgão), recebido no mês; à parte, os reajustes esperando apostilamento.
- **O mês e o ano:** medido da competência atual contra o previsto do cronograma vigente e o mesmo mês do ano
  anterior, acumulado do ano e a série de 12 meses.
- **Próximos meses:** faturamento previsto pelo cronograma (o recebimento previsto saiu na #255, motor de atraso de pagamento).
- **Carteira:** saldo a executar dos contratos ativos sem encerramento, ritmo (média dos últimos 6 meses), meses de
  produção, participação por órgão e os contratos que terminam nos próximos 183 dias.
- **Obras:** as linhas do QDOP com farol (vermelho: aviso crítico; acao: aviso de Ação; atencao: aviso de Atenção; verde:
  nenhum) e o motivo.

**Prazo normal do órgão:** saiu da Diretoria na #255 (motor de atraso de pagamento; decisão de 19/10/2026): não
há mais aviso de pagamento atrasado nem recebimento previsto. O a receber da Diretoria mostra só a idade (faixas e
maior número de dias).

**Prazo do órgão (`docs/adr/0007`, issue #711):** uma conta só, `diretoria.prazos_do_orgao`. É o terceiro quartil dos
dias entre o primeiro protocolo da nota e o recebimento, das medições recebidas nos últimos 365 dias, por contratante
(a SINFRA inteira, não cada superintendência), com no mínimo cinco recebimentos. O quartil é o prazo de posição
⌈0,75 × n⌉ entre os dias em ordem (com cinco recebimentos, o quarto): sempre um prazo que aconteceu, sem interpolar.
Cada medição recebida é um caso (execução e reajuste pagos juntos contam dois); não conta a recebida sem data de
protocolo ou de recebimento, nem a de recebimento anterior ao protocolo. Usam essa conta a previsão de entrada e a
linha "Atrasado" do Início e a matriz obra por competência (no Resumo das medições). Contratante com menos de cinco recebimentos fica "Sem
previsão" no Início: não há número padrão (os 30 dias saíram). O campo `previsto_centavos` de `/api/a-receber` segue a
mesma conta (a medição de contratante sem prazo fica fora dele), mas nenhuma tela o mostra desde 06/11/2026.

**Total a receber:** enquanto `geral.yaml` tiver `diretoria.total_a_receber_liberado: false`, a tela mostra
quantidade e dias do protocolado, sem valor ("a conciliar"). Depois da conciliação com a controladoria: trocar para `true`, `cadastro
validar`, `aplicar --ensaio`, `aplicar`.

Em Obras, escolha “Exportar QDOP”, confira a posição e clique em “Baixar .xlsx”. Se os dados ou a data mudarem, a janela mostra a posição atualizada. Confira novamente antes de repetir o download. A consulta `GET /api/diretoria/qdop` devolve a `versao` usada em `GET /api/diretoria/qdop.xlsx?versao=…`. O acesso direto sem versão gera a posição atual sem comparar com uma prévia.

O saldo do QDOP subtrai do PI+VA a execução e o projeto faturados. O PI+VA inclui aditivos de reajuste. Assim, pode restar saldo mesmo após a execução e o pagamento integrais. As colunas de recebimento do modelo refletem o faturamento. Para comprovar pagamento, consulte as baixas. O arquivo usa o modelo
`cadastro/modelos/qdop/qdop-modelo.xlsx` (cabeçalho e logo do oficial, linha 14 como estilo, rodapé), com valores e
não fórmulas. Colunas na cota; "faturados" e reajuste somam as medições faturadas (nota emitida, protocolada ou
recebida), que é o que bate com o oficial de 22/09/2026; contratante e tipo vêm de `nome_qdop` e
`tipo_contratante` do órgão; descrição do `objeto_completo`. Status: CONCLUÍDA (encerramento), PARALISADA
(paralisação aberta ou contrato suspenso), EM ANDAMENTO.

**Trocar o modelo do QDOP:** recortar do oficial novo com o script da tarefa 8.1 do plano (cabeçalho 1-13, linha
14 vazia, rodapé em 16-17, formulas do cabeçalho vazias), conferir no Excel (PDF da página 1), salvar em
`cadastro/modelos/qdop/qdop-modelo.xlsx` e aplicar o cadastro (o arquivo é copiado para a pasta de dados pelo hash).

**Receita de deploy do bloco 8:** `deploy.ps1` com frontend (sem migração) → `cadastro aplicar --ensaio` e real
(nome e tipo do contratante nos 10 órgãos, `objeto_completo` das 22 obras, `diretoria` e `qdop` no geral) →
`/api/health` → abrir a Diretoria e exportar o QDOP.

## Conciliação dos recebidos do legado (2026-09-25)

As medições do legado ficaram `protocolada` sem nota ligada, e o casador do RM não olha para elas
(competência antes de 07/2026). `python -m app.cli conciliacao historica --usuario <e-mail> [--ensaio]` parte
de cada uma e procura a nota do RM que a pagou: coligada da entidade do contrato, centro de custo do contrato,
emitida de 15 dias antes a 120 dias depois do último protocolo, valor cheio da medição (uma nota, ou 2 a 3 do
mesmo dia somando). Só liga quando a medição tem uma única opção e nenhuma nota dela serve a outra medição
(regra `conciliacao_historica`, origem `detectado`); depois a regra normal marca `recebida` quem tem o título
quitado, com a data da baixa. Roda uma vez, com backup antes, `--ensaio` e depois real; o relatório lista cada
medição e a nota que liga. Rodada de novo, ela não religa a nota desligada à mão: essa volta só por quem confere o
documento (`ligar_nf`). A nota desligada continua contando como opção: se há outra do mesmo valor, a medição segue em
`ambiguas` e nenhuma das duas liga.

`conciliacao antiga` faz o mesmo com as notas de jun/2021 a set/2024, lidas direto do RM pelas consultas
**DASH12** (notas, igual à DASH10 sem o limite de 24 meses, faixa fixa `20210601` a `20241001`, sem o tomador) e
**DASH13** (baixas dessas notas), cadastradas em 25/09/2026 no RM Fluxus, visíveis a todas as coligadas. Só a
nota que liga e as baixas dela entram no banco. Precisa das variáveis do RM no shell (as mesmas da tarefa:
`DASH_RM_URL`, `DASH_RM_USUARIO`, `DASH_RM_SENHA_ARQUIVO`, `DASH_RM_HTTP_INSEGURO=1`). O RM trocou os centros de
custo por volta de 2024; a obra que tem notas no centro velho lista esse centro em `centros_custo_anteriores_rm`
no YAML (Alta Floresta 6.004.003, Região Oeste 6.003.001), e só a conciliação olha para ele.

O que não casa fica `protocolada`: consórcio que fatura em parcelas que não batem com a medição (Leblon,
Deciolândia, BR-163) e medição cuja nota não bate com o valor protocolado.

### Corte de 22/09/2026 (decisão do dono em 25/09/2026)

O faturado até o QDOP de 22/09/2026 conta como pago, menos o que o RM mostra em aberto.
`python -m app.cli conciliacao corte --data 2026-09-22 --usuario <e-mail> [--ensaio]` fecha como `recebida`
(sem data, motivo na auditoria) as medições do legado que continuam `protocolada` com protocolo até a data, e o
relatório lista cada uma. A que teve o recebimento desfeito pela correção de cadastro fica de fora. O
"a receber" da Diretoria soma as medições protocoladas e as cobranças do RM ainda não pagas que nenhuma medição
em aberto representa (título com mais de R$ 1,00 faltando, na cota, idade pela emissão da nota). Liberado em `geral.yaml`
(`diretoria.total_a_receber_liberado: true`). Ordem em produção: backup → `cadastro aplicar` →
`conciliacao antiga` → `conciliacao corte`.

### Data do recebimento pela baixa do RM (issue #842)

O corte, a correção de cadastro em lote e a carga do histórico fecham a medição como recebida sem saber o dia. Quando
essa medição tem nota ligada e todos os títulos dessas notas estão baixados no RM, ela ganha a data da última baixa
(`docs/adr/0006`). O estado não muda, a data já gravada nunca é trocada, e a medição sem nota ligada fica sem data.

Roda sozinha no fim de cada sincronização com o RM, de hora em hora: a medição que ganhar a nota ou a baixa depois
recebe a data na rodada seguinte, sem ninguém fazer nada. O comando faz o mesmo passo na hora, sem falar com o RM (lê
as baixas que já estão no banco), e serve para ver antes o que a regra vai gravar:

```
python -m app.cli rm datar-recebidas --ensaio
python -m app.cli rm datar-recebidas
```

O ensaio lista cada medição com a data que receberia, quantas notas e títulos a sustentam, e avisa de duas situações:
o título que o RM baixou por valor menor (segue em Administração › Conferência com o RM, no grupo "Baixadas por
valor menor") e a data que vem da nota da empresa em consórcio (é o dia do repasse da cota, e não conta no prazo do
órgão). Não pede `--usuario`: a data vem do RM, e a auditoria a grava pelo sistema (`medicao.recebida_em`).

Na produção, depois do deploy que trouxe a regra:

1. A primeira sincronização depois de o serviço subir já grava as datas. Para ler a lista antes disso, rodar o
   `--ensaio` numa cópia do banco com o código novo, antes do deploy (`DASH_DB_PATH` apontando para a cópia); na
   produção, depois da primeira rodada, o ensaio responde zero.
2. Para não esperar a rodada, rodar o comando pelo rito de "Gravação de dado na produção": ensaio lido, backup,
   gravação.
3. Conferência: a segunda execução responde `0`; as datas gravadas estão em Administração › Auditoria, na ação "Data
   do recebimento pela baixa do RM", uma linha por medição; e o Resumo das medições passa a mostrar a variação do
   Recebido nos meses e contratantes em que não sobra medição recebida sem data.

Fica sem data, por desenho: a medição sem nota ligada (decisão do dono de 22/11/2026: não se põe data sem documento);
a que tem título em aberto, baixado em parte além de R$ 1,00 ou baixado sem a data; a que tem nota desconsiderada ou
sem título no RM; a que perdeu uma nota por cancelamento ou exclusão no RM, até outra nota ser ligada a ela; a que
teria a data depois de hoje ou antes da emissão da nota; e a que tem título baixado **sem valor** (glosa,
compensação): essa baixa não é recebimento, e o dia dela não é o de um pagamento.

Se o passo falhar numa rodada, a rodada termina bem assim mesmo e o erro fica no log do serviço e no evento
"Sincronização com o RM" da auditoria (`recebidas_datadas_erro`); a rodada seguinte tenta de novo.

## Tabelas arquivadas (bloco 9)

A migração 027 renomeou as tabelas da detecção antiga, sem apagar nada: `arquivo_sugestoes`,
`arquivo_deteccao_padroes`, `arquivo_deteccao_config`, `arquivo_mensagens_observadas`,
`arquivo_planilhas_config`, `arquivo_planilhas_observadas` e `arquivo_graph_sincronizacoes`. Nenhum código
lê ou escreve nelas. Não ler pela aplicação nem apagar: são o histórico do que a detecção viu e decidiu.
Para consultar, abrir uma cópia do banco (ou o próprio, só leitura:
`sqlite3 "file:C:/DashboardLotufo/dados/dashboard.db?mode=ro"`) e usar `SELECT` nelas.

## Corte do sistema novo (bloco 9)

A dashboard antiga e seus fluxos do Power Automate continuam ligados (decisão de 2026-09-24); nada do
sistema novo depende deles. Ficam dois itens externos, só do sistema novo, feitos depois do bloco 9 em
produção e com OK do dono para cada um:

| # | Item | Prova antes |
|---|---|---|
| 1 | Tirar do app do Entra ID as permissões de leitura (`Mail.Read`, `Mail.Read.Shared`, `Sites.Read.All`, `Files.Read.All`) | bloco 9 em produção; `grep` no código sem uso. Conferir antes se algum fluxo ou robô da dashboard antiga usa o MESMO app (o client ID da tarefa agendada, `-GraphClientId`); se usar, o item não é feito |
| 2 | Tirar os argumentos `-GraphSite` e `-GraphCaixa` da tarefa agendada e apagar `C:\DashboardLotufo\segredos\graph.txt` (token da leitura) | bloco 9 em produção; depois de retirar os argumentos, `deploy.ps1` com health 200 |

Até o item 2, os dois argumentos seguem na tarefa sem efeito: `rodar_producao.ps1` os aceita e ignora.

## Mudar de servidor (VM nova, porta 8080)

Decisão de 03/11/2026: a dashboard sai da máquina de hoje (`<servidor>`, que é a estação de trabalho e o servidor do RM) para
uma VM do TI (`<vm>`). A VM é compartilhada (servidor de sessões do RM, IIS na 80, antivírus corporativo), então a dashboard
responde em **`http://<vm>:8080`** (`-Porta 8080` nos scripts, issue #361); desde o corte da issue #425, em **`https://<vm>:8080`**
(seção "HTTP ou HTTPS", certificado em `segredos\tls`, que numa VM nova se gera de novo com o nome e o IP dela). De fora da rede o acesso é pela VPN da empresa
(OpenVPN Connect, decisão do TI); a porta 8080 só aceita rede interna e faixas privadas (regra de firewall abaixo). Sem Tailscale
nem túnel na VM.

**O que a VM tem (preparo feito em 03/11/2026, sem tocar a produção).** Python 3.12, Git, Tesseract 5.4 (instaladores
oficiais, hash conferido), Node 24. `C:\DashboardLotufo` com a mesma estrutura e ACL da produção (`app` é um **clone** em
HEAD destacado, como no resto deste runbook), `dados\tessdata\por.traineddata`, `segredos\rm.txt`, venv e
`frontend\dist` construídos, tarefa `DashboardLotufo` (com `-Porta 8080`), `DashboardLotufoWatchdog` (`-Porta 8080`) e a regra
de firewall `New-NetFirewallRule -DisplayName "Dashboard Lotufo HTTP 8080" -Direction Inbound -Protocol TCP -LocalPort 8080
-Action Allow -Profile Domain,Private -RemoteAddress 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`. O RM responde da VM pelo mesmo
endereço que a produção usa (`-RmUrl` da tarefa); o RM local da VM devolve HTTP 500 às consultas e não serve.

**Peculiaridades da VM.**
- O antivírus intercepta HTTPS: `npm ci` falha com `SELF_SIGNED_CERT_IN_CHAIN`. Resolvido com a variável de máquina
  `NODE_USE_SYSTEM_CA=1` (o Node passa a confiar no repositório de certificados do Windows; `pip` e `git` já confiam). Sem ela
  o `deploy.ps1` para no `npm ci`.
- A VM **não alcança** `<servidor>` (SSH, HTTP e SMB fechados no sentido VM → servidor); o contrário funciona. Cópia de
  segredos e dados: pelo Mac (`scp` de um lado e do outro, arquivo apagado do Mac em seguida) ou por RDP. Nunca pelo repositório.
- Por SSH, script longo (git, pip, npm) vai por `scp` e roda com `powershell -File`: no `-Command -` o comando nativo consome o
  resto do script pelo stdin e ele para no meio.
- Não há credencial do GitHub na VM: o clone público não precisa; o `git pull` do cadastro privado precisa (decisão pendente).

**Corte (feito em 03/11/2026 às 17:00 com o OK do dono do produto; parada de uns 10 minutos para a operação). O roteiro abaixo é o que foi executado.**

1. Avisar a operação da hora. Conferir que a VM responde: `http://<vm>:8080/api/health` 200.
2. Em `<servidor>`, nesta ordem: sentinela `New-Item -ItemType File C:\DashboardLotufo\watchdog.pause`;
   `Disable-ScheduledTask` e `Stop-ScheduledTask` nas duas tarefas, watchdog primeiro (só parar não basta: o gatilho do watchdog
   repete a cada 3 min e o da tarefa principal dispara no boot; sem desinstalar, porque é o rollback);
   conferir que nada mais escuta na 80 (`Get-NetTCPConnection -LocalPort 80 -State Listen`); **só então** o snapshot:
   `scripts\backup_pre_migracao.ps1 -Banco C:\DashboardLotufo\dados\dashboard.db -PastaBackups C:\DashboardLotufo\dados\backups
   -Python C:\DashboardLotufo\app\backend\.venv\Scripts\python.exe -Rotulo CORTE` (a API de backup do SQLite funciona com o
   servidor parado). Snapshot antes da parada perderia o que a operação, o RM ou um envio gravasse no intervalo.
3. Na VM, com a tarefa parada (`Stop-ScheduledTask` das duas e o sentinela), mover o banco vazio da VM e os companheiros
   (`dados\dashboard.db`, `-wal`, `-shm`) para uma pasta de quarentena, como na seção "Restaurar o banco". Depois copiar: o
   snapshot `dashboard-PRE-CORTE-...db` (vira `dados\dashboard.db`; o snapshot não tem `-wal`/`-shm`), `dados\notas`, `espelhos`, `modelos`, `evidencias`, `certidoes`,
   `assinaturas`; `segredos` inteiro (`rm.txt`, `rm-endereco.txt` se houver, `sharepoint-hosts.txt`, `siga-token.txt`,
   `usuarios\` com os tokens Microsoft de cada pessoa); o clone `cadastro`. Empacotar com o `tar.exe` do próprio Windows
   (`tar -cf C:\Temp\corte.tar -C C:\DashboardLotufo dados/notas ... segredos cadastro`), levar pelo Mac com `scp` e conferir
   tamanho e `Get-FileHash` dos dois lados; apagar o `.tar` das duas máquinas e do Mac depois (ele carrega os segredos).
   `dados\backups` e os `dashboard-PRE-*.db` antigos da raiz de `dados` ficam no servidor antigo como histórico.
   Sem os tokens, cada pessoa reconecta a conta Microsoft em Minha conta (não é erro, só trabalho a mais).
4. Na VM: `integrity_check` do banco (seção "Restaurar o banco"); variáveis de máquina `DASH_SIGA_TOKEN_ARQUIVO`,
   `DASH_SIGA_LINK_MODELO` (copiar os valores de `<servidor>`); `DASH_SIGA_TAREFA` só se o robô do SIGA também mudar para a VM
   (sem ela os botões "Atualizar" da tela SIGA ficam escondidos). Credencial do cadastro privado: token de leitura do GitHub em
   `segredos\github-cadastro.git-credentials` (formato `https://x-access-token:<token>@github.com`) e, no `.git\config` do clone,
   `[credential]` com uma linha `helper =` vazia (desliga o Git Credential Manager) e `helper = store --file=C:/DashboardLotufo/segredos/github-cadastro.git-credentials`
   (barra normal: com `\` o git lê o caminho como escape e o token não é achado). `Start-ScheduledTask DashboardLotufo`, `/api/health` 200 com `banco: ok`, `cadastro aplicar --usuario <e-mail do admin>
   --raiz C:\DashboardLotufo\cadastro --ensaio` sem diferença (seção "Cadastro versionado"), `Start-ScheduledTask DashboardLotufoWatchdog`, apagar o sentinela. Login de cada pessoa da operação.
5. Endereço novo para a operação: `http://<vm>:8080` (o nome da VM está no DNS do domínio e resolve em qualquer PC da empresa;
   o apelido antigo precisava de linha no `hosts`). Máquina fora do domínio (o Mac de desenvolvimento, em outra VLAN) usa o IP
   ou uma linha no `hosts`. Robô do SIGA: trocar o endereço da dashboard para `http://<vm>:8080` (repositório do robô).
   Depois do corte da issue #425 o endereço é `https://<vm>:8080`, e numa troca de VM o certificado é gerado de novo na VM
   nova (nome e IP dela) e reimportado nos PCs e na máquina do robô (seções "HTTP ou HTTPS", "Certificado nos navegadores"
   e "Monitor do SIGA", item 4).
6. **Rollback** em uma linha: em `<servidor>`, `Enable-ScheduledTask DashboardLotufo; Enable-ScheduledTask DashboardLotufoWatchdog;
   Start-ScheduledTask DashboardLotufo; Start-ScheduledTask DashboardLotufoWatchdog; Remove-Item C:\DashboardLotufo\watchdog.pause`,
   e a operação volta ao endereço antigo. Na VM, sentinela primeiro e depois
   `Stop-ScheduledTask` do watchdog e da tarefa (sem o sentinela o watchdog da VM religa em 3 minutos e ficam duas instâncias
   no ar). O que foi digitado na VM depois do corte não volta sozinho (fica no banco da VM).
7. Depois de uma semana estável: `Unregister-ScheduledTask` das duas tarefas em `<servidor>`, desligar a regra
   `Dashboard Lotufo HTTP 80`, manter os backups locais de lá até a cópia externa da VM estar configurada.

**Decisões pendentes (03/11/2026).** Data do corte; robô do SIGA (fica em `<servidor>` apontando para a VM, e o botão
"Atualizar" da tela SIGA deixa de funcionar porque ele dispara a tarefa agendada na própria máquina, ou muda para a VM junto);
cópia externa (só depois do corte; antes dele a máquina em preparo fica sem `-BackupExterno`): a tarefa da VM aponta para a pasta de rede do servidor de arquivos (`-BackupExterno \\<servidor-de-arquivos>\...`)
e a conta de computador da VM (`<vm>$`) recebeu Modificar na pasta (NTFS, pelo Explorer numa sessão do domínio na própria VM)
e Change no compartilhamento (`Grant-SmbShareAccess -Name <compartilhamento> -AccountName "<domínio>\<vm>$" -AccessRight Change
-CimSession <servidor-de-arquivos>`, pelo nome DNS: por IP o WinRM recusa); de um PC fora do domínio a busca da conta de
computador não funciona. Teste: tarefa avulsa como SYSTEM na VM gravando um arquivo na pasta; o robô do SIGA ficou em `<servidor>` com o
endereço da dashboard trocado para a VM (cópia do arquivo original ao lado), até ser refeito para rodar na VM sem janela.

## Riscos conhecidos
- Leitura e validação de PDF (rotas de documentos, notas e aditivos) rodam em subprocesso com limite de 10 s de parede e são interrompidas ao estourar: o filho é morto e o cliente recebe 422/415 sem derrubar o servidor. **Custo por chamada ≈ 2 s sob uvicorn no Windows** (0,3–1 s medido em teste; `spawn` + importar pypdf, e o processo do servidor está mais carregado que o do pytest). **Pior caso de parede: até 10 s esperando vaga (só 2 leituras simultâneas) + 10 s de leitura + até 4 s de encerramento, ≈ 24 s.** **No máximo 2 leituras simultâneas**: a terceira espera uma vaga pelo mesmo orçamento de 10 s e é recusada com 422 "tente de novo em alguns segundos" (415 no upload) — não fica pendurada. A pré-checagem de bomba de descompressão roda **dentro do filho**, antes do pypdf: recusa só o stream Flate que expande mais de 50:1 (4 MB por stream, 16 MB no total); o que ela não consegue medir (filtro desconhecido, PDF cifrado, dicionário fora da janela de 8 KB, `/Length` indireto) é ignorado e fica por conta do limite de tempo. Tetos que continuam valendo: 10 MB, 20 páginas, 60 mil caracteres. Limites conhecidos: (a) a memória do filho não é limitada além do kill por tempo — PDF que infle muito em menos de 10 s consome RAM até terminar ou ser morto; (b) **cada filho morto por timeout deixa 1 handle do Windows no processo do servidor** (medido; inerente a `spawn` + `terminate`) — só cresce com upload hostil repetido, e a tarefa agendada reinicia o processo.
- **O mesmo PDF não se lê duas vezes.** O texto e o número de páginas que deram certo ficam 10 minutos na memória do servidor, pelo conteúdo do arquivo (sha256): quem lê para mostrar e lê de novo para gravar abre metade dos programas (a certidão, 2 no lugar de 4). Teto de 20 MB ao todo; sai a leitura mais antiga. Recusa, estouro de prazo, OCR, montagem, âncoras e conferência de carta não ficam guardados: se refazem sempre. Reiniciar o servidor esvazia a memória.
- **Dois leitores de PDF já abertos.** Quase todo o custo de uma leitura é abrir o programa e importar o pypdf. Com o servidor no ar, dois programas ficam à espera (uns 45 MB de memória cada, sem gastar processador); cada um lê um PDF e sai, e outro nasce por trás no lugar. O que protege o servidor não mudou: programa separado, 10 s de prazo (contados da entrega do PDF), no máximo 2 leituras simultâneas e a morte ao estourar. Sem nenhum pronto, o programa abre na hora, com o custo de antes; o leitor que não responde em 5 s é morto e trocado (soma até 7 s ao pior caso acima). Só para texto e número de páginas; OCR, montagem, âncoras e conferência de carta abrem o seu. **Desligar**: `DASH_SEM_LEITOR_PRONTO=1` no nível da máquina e reiniciar a tarefa. No `dashboard.log`, "leitor de PDF nao nasceu" ou "nao ficou pronto" quer dizer que as leituras voltaram ao custo de antes, sem parar nada. Todo programa de leitura sai com o servidor, inclusive o servidor morto à força (provado no Mac, não no Windows). **Conferir no primeiro deploy**: com o servidor no ar, `Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object CommandLine -match 'multiprocessing-fork'` traz dois (três ou quatro no instante de uma leitura); com o servidor parado, nenhum. Parar a tarefa não mata o uvicorn (issue #480): enquanto ele escutar a porta, os dois continuam, e saem com ele. Se sobrar algum com a porta livre, `Stop-Process` no PID dele antes de trocar os arquivos.
- O backup roda como thread do processo do servidor (não há worker separado); com `--workers` maior que 1 cada processo faria a sua rodada. Hoje é processo único.

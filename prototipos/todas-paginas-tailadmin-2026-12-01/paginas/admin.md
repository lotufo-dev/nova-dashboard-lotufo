# Administração

## Hoje
Só o administrador chega aqui. Cinco abas no endereço (`/admin`, `/admin/usuarios`...):
- Saúde (a padrão): cinco situações (Último backup, Última cópia externa dos arquivos, Sincronização com o RM, Monitor
  do SIGA, Radar de licitações), cada uma com a hora, o selo e a nota quando há falha ou atraso; "Sincronizar agora"
  com a trava quando o RM não está configurado; a tabela das rodadas do RM (Início, Disparo, Duração, Resultado, NFs,
  Baixas, Alocadas, Ambíguas, Recebidas, Custo por tarefa, Baixa de estoque); Reconciliação RM × dashboard em seis
  contagens que levam ao grupo; Backup (selo, falhas de cada cópia, Cópia do dono com "Gerar cópia do dono agora" e
  "Reenviar cópia do dono", a reserva presa a liberar); Segurança (selo "nenhum alerta" ou os alertas agrupados).
- Reconciliação: filtro de grupo e de obra; seis grupos em tabela (NFs sem medição, Medições sem NF do RM,
  Divergências de valor, Alocações desfeitas, Notas de medições recebidas sem baixa no RM, Títulos baixados no RM por
  valor menor), dez linhas por grupo sem filtro, "Ver as N linhas" e "Carregar mais"; grupo vazio numa faixa só.
- Usuários: tabela (Nome e e-mail, Perfil editável, Situação com Bloqueado e Desbloquear, Conta Microsoft, e as ações
  Últimos acessos, Redefinir senha, Desativar com confirmação na linha, Reativar) e o cartão Novo usuário.
- Auditoria: selo da cadeia (íntegra ou violada), filtros Ação, Pessoa e Desde, tabela Data e hora, Quem, Ação,
  Objeto (link), "Carregar mais".
- Pendências de cadastro: tabela Obra, O que falta, Desde; e "Sem data" (Obra, Aviso).
Depende do RM: as rodadas, a reconciliação e a situação "Sincronização com o RM".
Origem: `frontend/src/Admin.tsx`, `administracao.ts`, `admin.css`, `Acessos.tsx`.

## Referência
`/api-keys` para o cartão de tabela (cabeçalho com 24 px em cima e 16 embaixo sob risco claro, título 18/600, botão
cheio de 44 px à direita; cabeçalho de coluna 12/500 cinza, células com 16 px, linhas sob risco cinza 100). É o
padrão de "lista de coisas do sistema com ação por linha", que é o que Usuários, Rodadas, Auditoria e cada grupo da
Reconciliação são. Do `/ai-settings/general` veio o bloco de linhas (rótulo e valor numa linha sob risco), usado no
Backup; do `/form-layout`, o campo e a lista de opções.
Considerada e deixada: a casca do `/ai-settings/*` com o menu de seções à esquerda. Ele ocupa 250 px, e a 1440 px a
tabela das rodadas (onze colunas) e a linha de Usuários passariam a rolar de lado; as abas em linha do kit já põem a
aba no endereço, como hoje.

## O protótipo
- Abas em linha (`.abas-linha` do kit); a aba vai no endereço (`#admin?aba=usuarios`), Saúde sem nada.
- Saúde: os cinco cartões de situação (cinco na fila a partir de 1400 px, três abaixo); o cartão das rodadas com
  "Sincronizar agora" no cabeçalho e uma rodada que falhou com o erro embaixo do selo; embaixo, Reconciliação
  (contagens que são porta para a aba), Backup (Cópia do dono e os dois botões) e Segurança (um alerta, no aviso
  amarelo do kit).
- Reconciliação: filtros Grupo e Obra; os seis grupos, com o contador no título; NFs sem medição com "Ver as 12
  linhas"; Alocações desfeitas vazia, numa faixa.
- Usuários: as cinco situações de linha (a própria conta, bloqueado, ativo, diretoria sem conta Microsoft, inativo
  com Reativar); a linha que abre embaixo para Últimos acessos (captura `admin-usuarios-aberta-1440.png`), senha nova
  ou confirmação da desativação; Novo usuário com os quatro campos e o botão na mesma linha a 1280 px ou mais.
- Auditoria e Pendências como hoje, no cartão de tabela.
Capturas das abas: `capturas/admin-<aba>-1440.png`.

## Diferenças da referência
- Os cinco cartões de situação são o `.numero` do kit sem o ícone: com o ícone, a data e a hora não cabem com cinco
  na fila. Valor em 18/600 (o kit usa 24/600 para um número curto).
- Ações da linha de Usuários em ícone de 32 px (a coluna "Action" de API Keys), com o nome no `title` e no
  `aria-label`: com os três botões escritos, a linha passava de 1100 px. "Desbloquear" e "Reativar" seguem escritos.
- Grupo da Reconciliação em lista de opções (`select`), não em fileira de escolhas: com os seis nomes longos, a fileira
  não cabe numa linha. A quantidade de cada grupo está nas contagens da Saúde e no contador do título.
- O protótipo mostra três linhas por grupo; a tela de hoje mostra dez.
- Selo no tamanho do kit (12 px, 22 de altura); o de API Keys tem 14 px e 24.
- Texto da célula em cinza 700 (o kit não tem o cinza 600 da referência).
- A tabela das rodadas cabe sem rolar a 1440 px; a 1280 e a 1024 ela rola dentro do cartão.
- Peças próprias desta página (no CSS dela): cartão de tabela de API Keys, cartão de situação, contagens, bloco de
  linhas, campo e lista de opções, botão de ícone, linha aberta, faixa do grupo vazio, contador e os selos ruim,
  alerta e neutro.
- Estados que só aparecem às vezes e não estão desenhados: RM não configurado (trava ao lado do botão), rodada em
  andamento, falhas de cada cópia do backup, reserva presa a liberar, cadeia violada, "Carregando…" e erros de
  leitura. Usam o aviso do kit e o selo vermelho, nos mesmos lugares de hoje.

## Para o dono decidir
Nada.

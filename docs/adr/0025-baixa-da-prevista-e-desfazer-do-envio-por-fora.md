# A baixa da medição prevista são três colunas, e o desfazer do envio por fora tem folga no servidor

A página da medição no kit (04/12/2026) trouxe do protótipo aprovado dois atos que o sistema não tinha: "Dar baixa"
na medição prevista que não vai acontecer, e o "Desfazer" depois de registrar um envio feito por fora (planilha e
carta, espelho ao faturamento).

## A baixa da prevista

A prevista do cronograma que a obra não vai medir (a competência passou, a obra parou) ficava na Fila de Medições e
na Início para sempre, e cancelar não servia: "cancelada" é medição que existiu. Decidimos:

1. **Três colunas em `medicoes`, sem estado novo** (migração 105): `baixa_em` (data e hora UTC do banco,
   `AAAA-MM-DD HH:MM:SS`; nula sem baixa), `baixa_por` (o usuário) e `baixa_motivo`. A medição continua `prevista`:
   nenhuma transição de `medicoes.TRANSICOES` muda, nenhuma leitura que conta estados precisa aprender um estado
   novo, e a tabela não é reconstruída (só `ALTER TABLE ... ADD COLUMN`, que não toca as linhas).
2. **Toda leitura que esconde a baixa usa a mesma condição** (`medicoes.SQL_COM_BAIXA`: prevista e com `baixa_em`).
   A prevista com baixa sai da Fila de Medições, da Início e do "sem medição" da competência. Se a medição seguir
   depois (alguém a inicia), a condição deixa de valer e ela volta a contar.
3. **Só a administração dá baixa**, com motivo, e o ato vai para a auditoria (`medicao.baixa`, com o antes e o
   depois). A página mostra a baixa nos pares do passo 1 e o motivo na dica do selo da faixa; a diretoria só lê.
4. **A prevista com nota fiscal ligada não recebe baixa.** O vínculo ativo da nota (`nf_alocacoes` sem
   `desfeita_em`) já é dinheiro a receber; a baixa a tiraria da Início e da fila junto com a medição. O servidor
   recusa com o porquê ("desfaça o vínculo da nota antes"); o vínculo desfeito não trava. Pelo mesmo motivo não
   recebe baixa a prevista já enviada ao órgão (`planilha_enviada_em`, o reajuste com o pedido congelado pelo envio
   da execução).
5. **A baixa só vale enquanto a medição está prevista.** A medição que segue depois da baixa (alguém registra a
   planilha nela) volta a contar em tudo, e a leitura dela (`/api/medicoes/{id}` e a lista da obra) vem com
   `baixa_em`, `baixa_por` e `baixa_motivo` nulos; o registro do ato fica na auditoria. Toda leitura que esconde a
   baixada usa `medicoes.SQL_COM_BAIXA` ou `medicoes.ids_com_baixa`, nunca `baixa_em IS NOT NULL` sozinho
   (a sugestão da próxima medição também: a prevista baixada não é a próxima). Um gatilho da migração 105 limpa as
   três colunas quando a medição sai da prevista, por qualquer caminho (a planilha, o espelho, a correção): se ela
   voltar à prevista por um desfazer, a baixa antiga não reaparece.

### O que a baixa tira de cada soma

Nada de dinheiro. O medido do Fechamento, o Resumo das medições e a Início (que lê os dois) já deixam a prevista de
fora, e o a receber soma notas, não medições. Como a baixa só existe na prevista e a prevista com nota não a recebe,
a medição baixada nunca entrou numa soma, e a nota já protocolada continua a receber até a baixa do RM, com ou sem
baixa de medição. O que a baixa muda são as contagens de obras: a obra cuja prevista do mês tem baixa não fica "sem
medição" no mês (`medicoes.baixadas_na_competencia`: o "Iniciar" da fila, o quadro do mês, as obras ativas da Início
e o "sem medição" do Resumo) e a prevista baixada não abre pelo "Iniciar".

## O desfazer do envio por fora: 15 s na tela, 60 s no servidor

Registrar o envio por fora não manda nada para fora, mas é um registro que a pessoa erra (a medição errada, o dia
errado). A tela mostra a mensagem "Envio registrado." com **Desfazer por 15 s** (`useMensagem` com `desfazer`), como
o resto do kit. O servidor aceita o desfazer até **60 s** depois do registro (`desfazer.JANELA`).

Os 60 s não são um prazo que a pessoa vê: são folga para o clique dado no 15º segundo que chega atrasado (rede lenta,
servidor ocupado). Se o servidor cortasse em 15 s, o clique dado a tempo na tela poderia ser recusado.

A contagem de 15 s para enquanto a aba está escondida ou o foco está dentro da mensagem, então ela sozinha não
garante nada. Por isso a mensagem do registro leva também um prazo no relógio (`prazoAbsoluto`, 55 s depois do
registro, 5 s antes dos 60 do servidor): nele o Desfazer sai, mesmo com a contagem parada, e quem volta à aba depois
do prazo não clica para receber recusa. Pela tela, ninguém desfaz depois de 55 s.

O desfazer da planilha/carta e o do espelho mandam de volta o id do evento do envio que o registro devolveu
(`envio_auditoria_id`): se outra pessoa registrou outro envio da mesma medição (ou do mesmo espelho) no meio, o servidor
recusa (409) em vez de desfazer o envio dela. A evidência `.eml` que o registro gravou sai junto (a linha; o arquivo, só se nenhuma outra
linha o cita).

O desfazer só vale para quem registrou (ou o administrador) e só se nada aconteceu depois do registro (403 de outra
pessoa; 409 do prazo vencido ou do que já seguiu). Ele é um evento novo na auditoria com o antes completo: nada se
apaga da auditoria.

A falha do desfazer aparece no passo, e não na mensagem flutuante, enquanto o passo (ou a página dele) está na tela. Se a
pessoa já foi para outra página, ela aparece numa mensagem no canto, que diz de qual obra e medição (ou de qual anexo e
ofício) se trata e fica até ser fechada: o silêncio seria entendido como feito (26/12/2026). O mesmo com uma janela aberta
por cima do passo: no alto da página a falha ficaria atrás dela e sumiria quando a janela fechasse.

O clique já diz "Desfazendo…" no canto, até a resposta chegar.

O desfazer aceito com o passo já fechado só faz a página daquela medição ler de novo, sem apagar o que se digita nela. A
página de outra medição fica como está: a pessoa pode estar preenchendo a medição certa (26/12/2026).

Se foi a rede que falhou (o servidor não respondeu), a tela confere se ele chegou a desfazer. Se não chegou, o recado
oferece "Tentar novamente" até os 55 s do registro. Se a conferência também falhar, a tela não nega: diz que não dá para
saber, e o "Tentar novamente" segue valendo depois do prazo, quando só confere. A recusa que vem depois de um pedido sem
resposta também se confere antes de aparecer ("já foi desfeito" é o desfazer que deu certo). A recusa do servidor não tem
segunda chance (26/12/2026).

**O registro que encerrou um envio retido não se desfaz** (26/12/2026). Quando o sistema não sabe se o e-mail dele saiu e
a pessoa o acha nos Enviados, o registro por fora encerra a reserva; desfeito, o envio reabriria sem trava e o e-mail
poderia sair outra vez. O mesmo vale para o espelho cujo registro já levou a medição à nota emitida. Como o desfazer seria
sempre recusado, a resposta do registro diz se ele cabe (`desfaz`) e a mensagem sai sem o botão; antes de gravar, a tela
avisa que o registro encerra o envio retido e não se desfaz.

A nota registrada por fora ainda não tem desfazer (falta a rota): está no `docs/backlog.md`.

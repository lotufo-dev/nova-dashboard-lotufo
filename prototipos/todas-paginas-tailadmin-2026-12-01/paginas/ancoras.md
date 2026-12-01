# Âncoras DocuSign

## Hoje
Responde "em que páginas do pacote entra âncora, e para quem". A pessoa solta os PDFs do pacote, digita o nome de
quem assina e baixa um PDF juntado com um texto invisível por signatário em cada ponto de assinatura. Nada é gravado:
cada pedido leva os PDFs de novo. Não depende do RM.
Blocos: Pacote (área de soltar com o botão "Escolher PDFs" e a lista dos PDFs na ordem, cada um com "Tirar"); Quem
assina (Fiscal do órgão, Supervisor, Responsável técnico da executora, Superior imediato do fiscal, todos opcionais);
Páginas (selos "N com âncora" e "N sem âncora", "Ver as páginas com âncora", "Baixar PDF com âncoras", a caixa
"Mostrar âncoras (versão de conferência, em vermelho)" e a tabela Página, Âncora, Para quem, Pôr âncora). Mudar arquivo
ou nome apaga a leitura das páginas. Engenharia e administrador usam; a diretoria não tem a tela.
Origem: `frontend/src/AncorasDocusign.tsx`, `ancorasDocusign.css`.

## Referência
`/form-layout` (cartão de formulário: cabeçalho de 64 px, corpo sob risco claro com 24 px de recuo, rótulo 14/500 e
campo de 44 px com canto de 10), com a Dropzone de `/form-elements` (fundo cinza 50, tracejado, canto 12, círculo de
68 px com o ícone, título 20/600, link azul sublinhado) e a tabela de `/api-keys` para as páginas. É uma ferramenta
de entregar arquivos e nomes e receber uma resposta, que é o que o Form Layout desenha.
Consideradas: `/data-tables` (só a tabela, sem lugar para a entrada) e `/api-keys` como página inteira (a lista
seria o centro, e aqui o centro é o pacote).

## O protótipo
- Pacote: Dropzone com "Solte os PDFs aqui" e o link "Escolher PDFs"; embaixo, os PDFs numerados com ícone e "Tirar".
- Quem assina: os quatro campos, com "Como está impresso nos documentos" como placeholder.
- Páginas: título com os dois selos; os dois botões e a caixa de marcar; a tabela de 12 páginas, com a página sem
  âncora em cinza claro e a caixa da coluna "Pôr âncora" marcada onde há âncora.
- 1280 px ou mais: duas colunas, entrada à esquerda e páginas à direita. Abaixo, uma coluna.

## Diferenças da referência
- Colunas em 5 por 7, como a tela de hoje, e não meio a meio: com a metade, "Fiscal, Supervisor, Executora" quebrava
  em duas linhas em quase toda página. Na coluna estreita os quatro campos ficam um embaixo do outro (lado a lado só
  entre 640 e 1279 px).
- A legenda "Nome como está impresso nos documentos (todos opcionais)" virou placeholder dos campos (regra do texto
  na tela: formato que ninguém adivinharia vai no placeholder); "opcionais" saiu.
- "Solte os PDFs aqui" é o rótulo da área de soltar; a Dropzone de referência tem também uma frase de apoio, que saiu.
- A linha da tabela tem 52 px (a de API Keys tem 99 px porque leva um campo na linha).
- A 390 px a tabela rola dentro do cartão, com recuo de 12 px nas células.
- Peças próprias desta página (no CSS dela): cartão do Form Layout, área de soltar, lista de arquivos, campo, caixa de
  marcar, selo neutro e a tabela de API Keys.

## Para o dono decidir
Nada.

Ícone do menu: hoje Âncoras e Administração usam o mesmo ícone (os controles deslizantes). Proposta para Âncoras, uma
âncora no mesmo traço de 24 px: `M12 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M12 8v13 M8 11h8 M4.5 14a7.5 7.5 0 0015 0`
(entra em `I` de `kit/casca.js` e no `SISTEMA`, por quem cuida do kit).

# A moldura do kit vale em todas as telas, e as páginas antigas entram nela

Em 03/12/2026 o dono aprovou o kit de peças e a moldura da identidade TA (menu lateral, barra do topo com busca,
sino e conta), medidos contra o protótipo dele. O `docs/adr/0019` tinha deixado a casca nova só nas telas já
redesenhadas (a Início, a lista de Medições e a página da medição). Com duas cascas, quem passava da Início para Obras
trocava de menu, de busca e de lugar da conta a cada clique.

Perguntado se a moldura nova entrava só nas telas redesenhadas ou em todas, o dono respondeu: **em todas**.

Decidimos quatro coisas.

1. **Uma moldura só, em toda rota logada** (`Moldura.tsx`, `moldura.css`). Menu de 240 px, recolhido em 90 px a partir
   de 1280 px; abaixo disso, gaveta com o X, de no máximo 85% da largura. A barra do topo tem a busca, o sino (menos
   para a diretoria, que só consulta) e o menu da conta. `Casca.tsx`, `CascaNova.tsx` e o aviso flutuante
   `AvisoRespostas.tsx` saíram; a resposta do órgão passou para o sino.
2. **A página antiga entra na moldura sem ser redesenhada.** Ela fica na ilha `.ta-legado`, onde a fundação antiga
   (`tokens.css`) continua valendo. Em cima dela, o `Caminho` de hoje (o título das telas de lista) e, nas áreas com
   mais de uma vista, as abas provisórias (`abasDe`, `menuMoldura.ts`). Abas e caminho provisórios saem quando cada
   tela for redesenhada no kit.
3. **O kit é a folha única de variáveis.** `kit.css` traz no `:root` as `--ta-*` e as `--k-*`; `ta-tokens.css` ficou só
   com a letra Outfit. A ordem de entrada é `ta-tokens.css`, `ta-casca.css` (a reposição dos elementos sob `.ta`),
   `kit.css` e `moldura.css`: a reposição vem antes do kit e não alcança peça com classe `k-`.
4. **Endereço fora do perfil leva à Início com um aviso azul** no alto da página, que fecha no X e sai ao navegar.
   Dois textos, do vocabulário aprovado: "Acesso restrito à Administração." (as Licitações, hoje só do admin) e "Essa
   página não está liberada para o seu perfil." (o SIGA sem `ver_siga`, as Âncoras DocuSign na diretoria e, desde o
   protótipo da Administração aprovado em 03/12/2026, a Administração). Nas abas Envios e Conferência da
   Administração, o aviso ganha uma segunda linha com onde ver aquilo na página da medição e o link ("Abrir
   Medições", ou "Abrir a obra" quando o endereço trazia `?obra=`; `docs/adr/0026`).

## Opções consideradas

- **Moldura só nas telas redesenhadas** (o 0019): mantinha duas cascas por meses, uma tela de cada vez.
- **Esperar o redesenho de todas as telas**: deixaria a moldura aprovada fora do ar até o último marco.

## Consequências

- **O sino junta o que pede ação** (`GET /api/sino`, `sino.py`): a falha de envio retido, a conta Microsoft
  desconectada, a resposta do órgão e, só para o admin, a saúde do servidor. Exige `editar_cadastros`; a diretoria não
  o chama.
- **A busca do topo acha também notas** (pelo número exato, só a alocação viva) **e entidades** (pelo nome ou por 4
  dígitos ou mais do CNPJ, só as ativas). De 4 a 7 dígitos sem pontuação, o pedaço casa só com o começo do CNPJ: o número
  curto é também ano, nota e contrato ("2025"), e no meio do CNPJ só traria ruído. Com a pontuação do CNPJ ("0001-61")
  ou com 8 dígitos ou mais, casa em qualquer ponto (acabamento da moldura, 04/12/2026).
- **O menu segue o mapa aprovado em 02/12/2026** (`menuMoldura.ts`): oito itens sem subitens, com a Início no alto e os
  grupos Operação, Gestão e Sistema; Avisos e Âncoras DocuSign saíram do menu, e a Minha conta foi para o menu da conta. O `Caminho` ainda
  escreve as áreas antigas de `AREAS` (`navegacao.ts`), até cada tela ganhar o seu cabeçalho no kit.
- **A moldura não vai sozinha para a produção** (decisão do dono de 03/12/2026, "esperar as telas"): o deploy só
  acontece quando as 14 telas aprovadas estiverem no sistema. Enquanto isso, o que está na `master` com a moldura não é
  o que roda no `<servidor>`; um deploy por outro motivo levaria a moldura junto, então correção urgente da produção sai
  de um ramo a partir do commit que está no ar, com `deploy.ps1 -Ref <ramo>` (`docs/runbook.md`).
- **Ficaram para depois**, em `docs/backlog.md`: os estados do sino que dependem de o servidor guardar a falha
  (protocolo recusado pela conta Microsoft, cobrança de certidões não enviada, "precisa reconectar") e a leitura das
  respostas a cada 15 minutos no servidor.

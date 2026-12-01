# Nova medição

## Hoje
A medição que ainda não existe: o primeiro passo da página da medição, o formulário "Nova planilha/carta". Registrá-lo
cria a medição e abre a página dela. Chega-se pela janela "Iniciar" de Medições ou pela obra; número, competência e
série vêm no endereço (`?numero=&competencia=&tipo=`). Arquivos: `MedicaoNova.tsx` e `NovaPlanilhaCarta` em
`PlanilhaCarta.tsx` (`iniciarMedicao.css` só tem a espera pela regra da obra). Perfis engenharia e administrador
editam; os outros veem a página sem o formulário.

- Cabeçalho: "Nova medição", a obra, o órgão, o instrumento e, em consórcio, a cota ("cota 60%").
- A barra dos passos da medição (os da obra), com o primeiro aberto; os outros dizem "Libera depois do passo N".
- Formulário: Tipo (Execução ou Projeto), Nº da medição, Nº no órgão, Competência, Período de/até, Valor pedido, Ofício
  assinado (PDF) e Planilha (.xlsx ou PDF), cada um com área de soltar e "Escolher"/"Trocar"; na execução, o reajuste
  da mesma competência (valor e data-base). Acumulado anterior, Saldo e Saldo depois do pedido (vermelho se negativo).
  Avisos do servidor enquanto se digita (período sobreposto, pulando dias, competência anterior). Botão "Registrar
  planilha/carta".
- Na obra sem planilha/carta, no lugar do formulário: o link "Lançar a medição à mão".

## Referência
`/add-product` (Add Product): os campos (rótulo 14/500, campo de 44 px com canto 10, colunas a 20 px) e a área de soltar
arquivo tracejada com o ícone num círculo. O saldo usa o "Order summary" de `/create-invoice`. A casca (faixa, barra
de passos, grade 8/4) é a da página da medição já aprovada. Considerada `/create-invoice` inteira (a tabela de itens
não tem equivalente aqui).
Medidas em `referencias/ref-nova-medicao-1440.txt` e `referencias/ref-nova-medicao-resumo-1440.txt`; fotos
`referencias/ref-nova-medicao-1440.png` e `referencias/ref-nova-medicao-resumo-1440.png`.

## O protótipo
- Título com a obra ("082/2025 · Rodovia MT-388") e o caminho Medições › Nova medição; o item Medições acende no menu.
- Faixa: "Nova medição" e "SINFRA · Contrato 082/2025" (obra de 100%: sem a cota).
- Cartão do passo com as cinco abas da medição; "Planilha e carta" aberta, as outras com "Libera depois de Planilha
  e carta."
- O formulário em três blocos (Medição, Reajuste da mesma competência, Arquivos): três colunas de campos; o valor com
  "R$" dentro do campo e os dígitos entrando pela direita; o ofício já escolhido (cartão do arquivo com "Trocar") e a
  planilha vazia (área de soltar). O aviso de período sobreposto, como exemplo. "Registrar planilha/carta" à direita;
  sem a planilha, o erro aparece embaixo do campo.
- Ao lado, "Saldo do contrato": acumulado anterior, saldo e o saldo depois do pedido em destaque, que acompanha o
  valor digitado.
- 390 px: os campos em uma coluna; o saldo desce para baixo do formulário.

## Diferenças da referência
- Os blocos ficam dentro do cartão do passo, com o título de bloco da página da medição (14/500), e não em cartões
  separados com cabeçalho de 18/500 como em Add Product: a página da medição já tem o passo como cartão.
- Área de soltar com 160 px de altura (referência 200): são duas lado a lado.
- O arquivo escolhido vira o cartão de arquivo dos anexos (canto 12, ícone de 40 px em azul claro), não a área
  tracejada com o nome.
- O saldo fica no cartão do lado, não sob o formulário como o "Order summary".
- Peças da página (prefixo `#pg-nova-medicao`): `.nmd-campo`/`.nmd-linha` (campos de formulário), `.nmd-select`,
  `.nmd-moeda`, `.nmd-soltar` (área de soltar), `.nmd-resumo` (linhas do saldo). Faltam no kit: campo, seleção e
  área de soltar.

## Para o dono decidir

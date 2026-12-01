# Empresa (Documentos)

## Hoje
A página de uma empresa (`DocumentosEmpresa.tsx`, peças em `documentosComum.tsx`). Cabeçalho: nome, CNPJ com
"Copiar", a pílula da situação geral ("1 vencida · regularidade atrasada…") e o ZIP (data e "Baixar ZIP"). Três abas
com endereço e contador de pendências: Certidões (tabela Certidão, Emissão, Válida até com o selo "digitada",
Situação com a nota "positiva c/ efeito de negativa", Ações Emitir, Anexar, Ver PDF; o Emitir fica em destaque só na
que pede ação; no consórcio, a lista das consorciadas com CNPJ, pílula e o sinal de cada certidão; a área de arrastar
os PDFs e a fila de leitura), Regularidade do mês (Situação com competência anexada e esperada; "Anexar
regularidade" com PDF, competência, Gravar e Limpar; tabela das anexadas com Ver PDF) e Garantia por obra (obra com
link e o selo com a nota "até … · apólice …"). A diretoria vê sem Anexar, sem a área de arrastar e sem gravar.

## Referência
`/profile`: o cartão "Personal Information" (círculo de 80 px, nome 18/28, a linha cinza com o risco de 1×14 e o
botão contornado à direita) para o cabeçalho da empresa. As abas são as abas de linha da página da medição; as
tabelas, a "Recent Files" do File Manager. Considerada `/single-transaction` (faixa com ações): a empresa não tem
passo nem situação de processo, e o Profile é a página "de uma entidade" do TailAdmin. Medidas em
`referencias/ref-empresa-1440.txt`, imagem em `referencias/ref-empresa-1440.png`.

## O protótipo
- Título com o nome e o caminho para a página da área da aba aberta (Certidões, Regularidade mensal ou Garantias).
- Cartão da empresa: sigla no círculo, nome, "consórcio | CNPJ … Copiar" e a pílula; à direita, "Certidões vigentes
  em" e "Baixar ZIP".
- Cartão das abas com contador vermelho. A aba vem do endereço (`#empresa?aba=regularidade`), como o aviso da
  regularidade e a página Regularidade levam direto a ela.
- Certidões: a tabela com Emitir cheio nas duas que pedem ação, "digitada" em selo cinza, a Falência não exigida
  sem Emitir e com Ver PDF apagado; Consorciadas com os pontos coloridos; a área de arrastar.
- Regularidade: Situação (selo "atrasada" e as duas competências), o formulário de anexar e a tabela das anexadas.
- Garantia por obra: tabela com o selo e a nota.

## Diferenças da referência
- A empresa não tem foto: o círculo leva a sigla em azul-claro.
- A pílula da situação vai abaixo da linha do CNPJ; na referência, ali não há nada.
- O cartão do Profile tem canto de 12 e recuo de 28 (é um cartão dentro de outro); aqui é o cartão comum (16 e 24),
  porque está solto na página.

## Para o dono decidir

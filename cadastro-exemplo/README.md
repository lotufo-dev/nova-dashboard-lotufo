# Cadastro de exemplo

Cadastro 100% fictício, só para os testes, a CI e o primeiro contato com o sistema. Nenhum nome, valor,
e-mail, CNPJ ou texto aqui vem do cadastro real: o órgão, as empresas e as obras não existem, os e-mails são
`@exemplo.gov.br` e `@exemplo.com.br`, e os CNPJs são inventados (só o dígito verificador é válido).

O cadastro real mora fora do repositório (repositório privado `lotufo-cadastro`, clonado em
`C:\DashboardLotufo\cadastro` na produção). O sistema lê a pasta indicada por `DASH_CADASTRO_DIR`; sem a
variável, lê esta.

```
cd backend
.venv\Scripts\python -m app.cli cadastro validar
$env:DASH_DB_PATH = "<banco de teste>"; .venv\Scripts\python -m app.cli cadastro aplicar --usuario <e-mail> --ensaio
```

Estrutura (a mesma do cadastro real): `geral.yaml`, `orgaos.yaml`, `entidades.yaml`, `cartas.yaml`,
`frc.yaml`, `emissores-nfse.yaml` (arredondamento do emissor da NFS-e por empresa e município, `docs/adr/0032`),
`contratos/<slug>.yaml`, `espelho/<slug>.yaml` e `modelos/` (modelos Word do espelho, planilha do
QDOP e logo da FRC). Os modelos `.docx` e `.xlsx` são neutros, sem logotipo; o logo da FRC é um retângulo cinza.

- Secretaria de Exemplo: a memória de cálculo da medição está marcada `no_oficio: true` (vai dentro do PDF
  assinado do ofício da planilha/carta: não vira pendência e não se anexa). `pecas_no_oficio: [tipo, …]` num
  contrato substitui essa marca só nele (`[]` desliga todas); tipo que o órgão não pede é erro no `cadastro aplicar`.
  `na_planilha: true` numa peça diz que ela é a própria planilha impressa: onde o sistema monta a carta (issue
  #953), o PDF da planilha a leva, e ela não se anexa nem falta.
- Obra Própria: contrato da empresa sozinha (100%), com espelho de medição e reajuste.
- Obra Consórcio: contrato do Consórcio Exemplo (empresa própria 50% e Engenharia Beta 50%), em dois
  municípios, com espelho de medição que rateia entre as duas empresas e os dois municípios. Declara
  `tipos_cobranca_extras_rm: ['2.2.03']`: nela, e só nela, a nota do RM desse tipo de movimento também é cobrança
  ao órgão (`docs/adr/0015`). Declara também `centro_custo_empresa_rm`: o centro de custo em que a empresa lança
  a nota da cota dela nesta obra, para essa nota ligar sozinha à medição (`docs/adr/0005`).
- Obra Encerrada: contrato que já entra no cadastro encerrado, com a data do encerramento em `status_desde`
  (a página da obra diz "encerrada desde"). Sem espelho e sem fluxo de medição (`passos_medicao: []`).

`medicoes/obra-propria.csv` é o histórico de medições de exemplo da Obra Própria, no formato de
`cadastro carregar-medicoes <obra>.csv --ensaio` (o nome do arquivo é o slug da obra, como em `contratos/`).
Separador `;`, valores em reais com vírgula, competência AAAA-MM, datas DD/MM/AAAA, período
`DD/MM/AAAA a DD/MM/AAAA`, meio `e-mail`, `SMO`, `ofício`, `carimbo` (ou `protocolo físico`), `CI` ou `outro`.
Sem `--ensaio` e com `--usuario`, o comando cria as medições que faltam (protocoladas, com o aprovado como
evento de atesto e a NF vinculada quando está no RM; recebida se o RM já tem a baixa). Linha com erro ou
conflito recusa o arquivo inteiro. Medição que já existe não é sobrescrita: aprovado diferente vira evento novo
de atesto (o último vale), o pedido congelado fica como está, a coluna opcional `cancelar` (nº da medição que a
substitui) cancela a duplicata com o motivo, e a coluna opcional `corrige competência` (`sim`) corrige a
competência errada do banco, com o antes e o depois na auditoria.

# Protótipo de todas as páginas na identidade TailAdmin

Pasta de rascunho, fora do código. Cada página é um pedaço; `montar.sh` junta tudo num HTML só, com o menu lateral e a
troca de página pelo endereço (`index.html#obras`).

## Arquivos

- `kit/`: casca (menu, topo), `menu.css`, `comum.css` (peças comuns) e `casca.js` (ícones, `brl`, `esc`, menu, troca
  de página). **Não editar o kit.** Peça que faltar mora no CSS da sua página, e o `.md` dela diz qual é.
- `paginas/<id>.html`: um `<section class="pg" id="pg-<id>" data-titulo="Título da aba" hidden>` com a página inteira.
  Página de detalhe (fora do menu) leva `data-menu="<id do item do menu que acende>"`, ex.: a obra leva
  `data-menu="obras"`. Todo `id` interno começa por `<id>-`.
- `paginas/<id>.css`: todo seletor começa por `#pg-<id>`.
- `paginas/<id>.js`: o `montar.sh` embrulha em `(() => { ... })()`. Use só elementos dentro de `#pg-<id>` e ids com o
  seu prefixo. Pode usar `ico`, `brl`, `esc` e registrar `AO_ABRIR["<id>"] = () => {...}`. Link para outra página:
  `href="#<id>"`.
- `paginas/<id>.md`: a análise da página (modelo abaixo).
- `paginas/medicao.*`: exemplo pronto (página da medição, desenho já feito com o dono). Leia antes de começar.
- `ordem.txt`: a ordem das páginas no arquivo final (quem monta é a sessão principal).

## Ferramentas

- Montar uma prévia só das suas páginas: `./montar.sh prototipo/previa-<grupo>.html <id> <id> ...`
- Capturar: `node capturar.mjs "prototipo/previa-<grupo>.html#<id>" 1440 capturas/<id>-1440.png` (diz os erros do
  console e se a página estourou de lado). Conferir 1440, 1280, 1024 e 390.
- Medir: `node medir.mjs <url> <seletor-raiz> 1440 > referencias/ref-<id>-1440.txt` (caixa e estilo computado de cada
  elemento). Serve para a referência (`https://react-demo.tailadmin.com/<rota>`, seletor `main` ou `body`) e para o
  protótipo (`file:///<pasta do repositório>/prototipos/todas-paginas-tailadmin-2026-12-01/prototipo/previa-<grupo>.html#<id>`).
- Rotas do TailAdmin que existem: `/` `/analytics` `/marketing` `/crm` `/stocks` `/saas` `/logistics` `/finance` `/hr`
  `/sales` `/calendar` `/profile` `/task-list` `/task-kanban` `/form-elements` `/form-layout` `/basic-tables`
  `/data-tables` `/file-manager` `/pricing-tables` `/faq` `/api-keys` `/integrations` `/blank` `/invoices`
  `/single-invoice` `/create-invoice` `/transactions` `/single-transaction` `/support-tickets` `/support-ticket-reply`
  `/inbox` `/inbox-details` `/chat` `/products-list` `/add-product` `/billing` `/ai-settings/general` (e as outras
  `/ai-settings/*`), `/empty-state-01`..`05`, e as peças: `/alerts` `/avatars` `/badge` `/breadcrumb` `/buttons`
  `/buttons-group` `/cards` `/dropdowns` `/list` `/modals` `/notifications` `/pagination` `/popovers` `/progress-bar`
  `/tabs` `/tooltips`.

## Regras (do dono, não negociar)

- **Medir, não imitar.** A aparência vem das medidas da página de referência (Playwright), não do olho. O dono reprova
  o que foi feito de olho.
- **Conteúdo de hoje, sem frase de apoio.** A página mostra o que a de hoje mostra (blocos, colunas, ações), menos as
  frases que só explicam (`.claude/rules/texto-na-tela.md`). Não inventar função nova nem cortar função em silêncio:
  o que você acha que devia sair ou mudar vai para o `.md`, como proposta.
- **Texto técnico e curto**, em português. Título de bloco é substantivo. Sem saudação, sem "Bem-vindo".
- **Dado fictício.** Nome de obra e de órgão público pode (ex.: "082/2025 · Rodovia MT-388", SINFRA, DNIT, SEINFRA).
  Pessoa, CNPJ, NF, e-mail e valor reais, não. Pessoa vira papel ("Fiscal do contrato", "Faturamento"). Obra se escreve
  "nº do contrato curto · tipo + nome", com o número em cinza (`.n`/`.obra__n`), como na lista de Medições.
- Gráfico é SVG escrito à mão, nunca ApexCharts.
- Perfil: o protótipo mostra a visão do administrador. Se a diretoria vê a página sem botões, diga no `.md`.
- Não mexer no código do repositório, não usar git, não publicar nada.

## Modelo do `.md` de cada página

```
# <Nome da página>
## Hoje
O que a página responde, os blocos, as colunas, as ações, quem vê, o que depende do RM. Arquivo de origem.
## Referência
A página do TailAdmin escolhida, por quê, e as outras que foram consideradas.
## O protótipo
O que mostra, bloco a bloco.
## Diferenças da referência
O que mudou e por quê (medida que não coube, rótulo em português mais longo...).
## Para o dono decidir
Só o que é decisão dele: o que é, opções, recomendação. Vazio se não houver.
```

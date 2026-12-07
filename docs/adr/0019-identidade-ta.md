# Identidade TA: a Início muda de aparência, as outras telas esperam o redesenho

Em 30/11/2026 o dono rejeitou a identidade de papel, tinta e laranja (`docs/identidade-visual.md`), ainda em produção,
e escolheu o TailAdmin como referência para redesenhar do zero a aparência e o fluxo das telas. A Início foi a primeira:
o protótipo aprovado (`prototipos/inicio-tailadmin/index.html`) foi medido contra a referência, e o código o reproduz.
As outras telas dependem da casca antiga (caminho na barra do topo, largura mínima de 1024 px, cantos retos, Archivo)
e não podem mudar de identidade antes de cada uma ser redesenhada.

Decidimos três coisas.

1. **Duas identidades convivem até a última tela ser redesenhada.** A antiga segue como está, com as regras de
   `docs/identidade-visual.md` e de `.claude/rules/frontend.md`. A TA vale só dentro da raiz `.ta`
   (`data-identidade="ta"`), e as regras dela estão em `docs/identidade-ta.md`.
2. **CSS puro, sem Tailwind.** O protótipo já reproduz a referência em CSS puro, então portar é copiar e renomear. A
   camada nova são as variáveis `--ta-*` (`frontend/src/ta-tokens.css`) e folhas com classes `ta-*`. Motivo: o
   Tailwind zeraria botão, tabela, título e link de todas as telas antigas, e utilitário com cor escrita passaria por
   fora do `literais.test.ts`.
3. **A casca nova só na rota Início** (superado em 03/12/2026 pelo `docs/adr/0021`: a moldura do kit vale em todas as
   telas). `CascaNova` (menu de 290 px, ou 90 recolhido, a partir de 1280 px; gaveta abaixo
   disso) usa o mesmo menu por perfil e a mesma conta da casca antiga. A casca antiga atende as demais rotas sem mudança.

## Opções consideradas

- **Tailwind 4 com os componentes React do TailAdmin**: exigiria React 19 e medir tudo de novo depois de adaptar ao
  nosso dado e ao português. Sem ganho para a Início.
- **Trocar a casca de todas as telas já**: obrigaria a redesenhar o menu e o caminho, o que o dono deixou para depois.
- **Dois modos de tema na mesma identidade**: o dono quer a aparência nova, não uma segunda opção da antiga.

## Consequências

- **O que a TA impõe de si.** Letra Outfit; tamanhos 12, 14, 16, 18, 24 e 36 px; cantos de 6, 8, 10, 12 e 16 px, a
  pílula e o redondo; o azul `--ta-marca` é ação e item ativo, nunca situação; o laranja `--ta-logo` só pinta o L do
  logo. A Outfit é servida pelo app (`frontend/public/fonts/outfit-var.woff2`), como a Archivo e a Barlow.
- **As guardas valem para as duas.** `literais.test.ts` aceita o literal no `:root` de `tokens.css` e de `ta-tokens.css`
  e em mais nenhum lugar. `pecasBase.test.tsx` confere o uso do laranja, do azul e a reposição, dentro de `.ta`, de cada
  elemento que `tokens.css` pinta. A auditoria da prova das telas escolhe a escala pela raiz `data-identidade="ta"`.
- **A troca de aparência aparece ao sair da Início.** É aceitável num rascunho que só vai ao ar quando o dono pedir.
- **Depois da Início** (30/11/2026, issue #923): a lista de Medições entrou na casca nova; o quadro do mês
  (`/medicoes/quadro`) segue na antiga. A escala ganhou o tamanho de 20 px (a linha do título da página) e o selo, o
  tom de informação em azul-claro. O estado corrente fica em `docs/identidade-ta.md`.
- **A exceção do sino** (decisão do dono de 05/12/2026, issue #957): o pulso laranja do sino (`.k-sino__pulso`),
  enquanto houver notificação que a pessoa ainda não viu no painel, é o único outro lugar do laranja do logo. É um sinal
  de chegada, não uma situação: some quando a pessoa abre o painel e volta só com item novo.
- **Este ADR fica como a ponte.** Quando a última tela passar para a TA, a fundação antiga, `tokens.css` e as regras
  de `docs/identidade-visual.md` saem, e a TA vira a identidade única.

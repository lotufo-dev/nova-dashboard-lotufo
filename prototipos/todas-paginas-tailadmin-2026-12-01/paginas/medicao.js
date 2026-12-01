const PASSOS = [
  { nome: "Planilha e carta", feito: "13/11" },
  { nome: "Análise do órgão", atual: true },
  { nome: "Espelhos" },
  { nome: "Notas" },
  { nome: "Envio da nota" },
];
const ATUAL = PASSOS.findIndex(p => p.atual);
const SVG = {
  feito: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M5.5 8.2l1.8 1.8 3.2-3.5"/></svg>',
  atual: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.8V8l2.2 1.4"/></svg>',
  espera: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/></svg>',
};

const corpoAnalise = `
  <div class="bloco">
    <dl class="fatos">
      <div><dt>Com o órgão há</dt><dd>12 dias úteis</dd></div>
      <div><dt>Enviada em</dt><dd>13/11/2026</dd></div>
      <div><dt>Ofício</dt><dd>245/2026</dd></div>
    </dl>
  </div>
  <div class="bloco">
    <div class="bloco__cab">
      <h3>Onde está o processo</h3>
      <div class="botoes"><span class="bloco__lido">Lido do SIGA às 07:45</span>
        <button class="btn btn--contorno btn--peq" type="button">Abrir no SIGA
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.667 3.333h5v5M16.667 3.333L9.167 10.833M14.167 11.667v4.166c0 .46-.373.834-.834.834H4.167a.833.833 0 01-.834-.834V6.667c0-.46.373-.834.834-.834h4.166"/></svg></button></div>
    </div>
    <dl class="fatos">
      <div><dt>Setor atual</dt><dd>Gerência de Medições</dd></div>
      <div><dt>Com quem</dt><dd>Fiscal do contrato</dd></div>
      <div><dt>Desde</dt><dd>24/11/2026</dd></div>
    </dl>
    <div class="mini">
      <table>
        <caption class="so-leitor">Últimas movimentações</caption>
        <thead><tr><th scope="col">Data</th><th scope="col">De</th><th scope="col">Para</th></tr></thead>
        <tbody>
          <tr><td>24/11/2026</td><td>Protocolo Geral</td><td class="forte">Gerência de Medições</td></tr>
          <tr><td>17/11/2026</td><td>Superintendência de Obras</td><td class="forte">Protocolo Geral</td></tr>
          <tr><td>14/11/2026</td><td>Protocolo Geral</td><td class="forte">Superintendência de Obras</td></tr>
        </tbody>
      </table>
    </div>
  </div>
  <div class="bloco">
    <div class="bloco__cab"><h3>Resposta do órgão</h3></div>
    <p class="espera">Aguardando a resposta do órgão</p>
    <div class="botoes">
      <button class="btn btn--contorno btn--peq" type="button">Aprovou a medição</button>
      <button class="btn btn--contorno btn--peq" type="button">Pediu revisão</button>
    </div>
  </div>`;

const corpoFeito = `
  <div class="de-volta">Você está vendo Planilha e carta, passo já feito.<button type="button" data-ir-passo="${ATUAL}">Voltar ao passo atual</button></div>
  <div class="bloco">
    <dl class="fatos">
      <div><dt>Enviada ao órgão em</dt><dd>13/11/2026</dd></div>
      <div><dt>Ofício</dt><dd>245/2026</dd></div>
      <div><dt>Versão</dt><dd>1</dd></div>
    </dl>
    <div class="botoes">
      <button class="btn btn--contorno btn--peq" type="button">Baixar a carta</button>
      <button class="btn btn--contorno btn--peq" type="button">Baixar a planilha</button>
    </div>
  </div>`;

const corpoFuturo = () => `<p class="espera">Libera depois de ${PASSOS[ATUAL].nome}.</p>`;

const abas = document.getElementById("medicao-abas"), corpos = document.getElementById("medicao-corpos");
abas.innerHTML = PASSOS.map((p, i) => {  /* a data do passo feito fica na linha do tempo: com ela na aba, os cinco passos nao cabem a 1440 px */
  const tipo = p.feito ? "feito" : p.atual ? "atual" : "espera";
  const lido = p.feito ? ", feito" : p.atual ? ", passo atual" : "";
  return '<button type="button" role="tab" id="medicao-aba-' + i + '" class="' + tipo + '" aria-controls="medicao-corpo-' + i + '" aria-selected="false" tabindex="-1">' +
    (p.feito ? SVG.feito : "") + p.nome + '<span class="so-leitor">' + lido + "</span>" + "</button>";
}).join("");
corpos.innerHTML = PASSOS.map((p, i) => '<div class="passo__corpo" role="tabpanel" id="medicao-corpo-' + i + '" aria-labelledby="medicao-aba-' + i + '" hidden>' +
  (p.feito ? corpoFeito : p.atual ? corpoAnalise : corpoFuturo()) + "</div>").join("");

function abrir(i, foco) {
  abas.querySelectorAll("button").forEach((b, j) => { b.setAttribute("aria-selected", String(j === i)); b.tabIndex = j === i ? 0 : -1; });
  corpos.querySelectorAll(".passo__corpo").forEach((c, j) => { c.hidden = j !== i; });
  if (foco) document.getElementById("medicao-aba-" + i).focus();
}
abas.addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) abrir(+b.id.slice(11)); });
abas.addEventListener("keydown", ev => {
  const i = [...abas.children].indexOf(document.activeElement);
  if (ev.key === "ArrowRight") abrir((i + 1) % PASSOS.length, true);
  if (ev.key === "ArrowLeft") abrir((i + PASSOS.length - 1) % PASSOS.length, true);
});
document.addEventListener("click", ev => {
  const a = ev.target.closest("#pg-medicao [data-ir-passo]"); if (!a) return;
  ev.preventDefault(); abrir(+a.dataset.irPasso, true);
});
abrir(ATUAL);

/* linha do tempo: do mais recente para o mais antigo */
const ICO = {
  siga: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4z M4 9h16 M9 9v11"/></svg>',
  envio: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L3 10l7 3 3 7z M10 13l5-5"/></svg>',
  planilha: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"/></svg>',
};
const TEMPO = [
  ["siga", "Movimentação no SIGA", "Para Gerência de Medições", "24/11/2026", "10:12"],
  ["siga", "Processo aberto no SIGA", "MT-PRO-2026/41873", "14/11/2026", "09:30"],
  ["envio", "Enviada ao órgão", "Ofício 245/2026, por e-mail", "13/11/2026", "16:48"],
  ["planilha", "Planilha e carta registradas", "Versão 1", "12/11/2026", "11:05"],
];
document.getElementById("medicao-tempo").innerHTML = TEMPO.map(([i, ev, det, dia, hora]) =>
  '<li><div class="tempo__marca"><div class="tempo__bola"><span>' + ICO[i] + '</span></div><div class="tempo__fio"></div></div>' +
  '<div class="tempo__texto"><div class="tempo__linha"><p class="tempo__evento">' + ev + "</p><span>" + hora + "</span></div>" +
  '<div class="tempo__linha"><p class="tempo__detalhe">' + det + "</p><span>" + dia + "</span></div></div></li>").join("");

/* "Mais acoes" */
const abreAcoes = document.getElementById("medicao-abre-acoes"), listaAcoes = document.getElementById("medicao-lista-acoes");
function acoes(aberto) { listaAcoes.hidden = !aberto; abreAcoes.setAttribute("aria-expanded", String(aberto)); }
abreAcoes.addEventListener("click", () => acoes(listaAcoes.hidden));
document.addEventListener("mousedown", ev => { if (!listaAcoes.hidden && !ev.target.closest(".menu-acoes")) acoes(false); });
document.addEventListener("keydown", ev => {
  if (ev.key !== "Escape") return;
  if (!listaAcoes.hidden) { acoes(false); abreAcoes.focus(); } else menu(false);
});

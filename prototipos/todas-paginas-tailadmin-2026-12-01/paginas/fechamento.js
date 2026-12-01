/* Fechamento: medido, aprovado, protocolado, recebido e em aberto por mes de competencia, na cota da Lotufo. Tres abas
   (mes a mes, os dois anos, por contratante). Referencia: Finance (cartoes de numero, grafico "Cashflow Overview").
   Valores fictícios, gerados aqui; no sistema vem prontos do servidor. */
const RAIZ = document.getElementById("pg-fechamento");
const NOMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const COLUNAS = [["medido", "Medido"], ["aprovado", "Aprovado"], ["protocolado", "Protocolado"], ["recebido", "Recebido"], ["aberto", "Em aberto"]];
const cent = x => Math.round(x * 100) / 100;

/* os meses: o avanco de cada etapa cai nos meses mais novos (a medicao de novembro ainda esta' quase toda em analise) */
function ano(medidos, avanco) {
  return medidos.map((m, i) => {
    const [a, p, r] = avanco[i] || [0.985, 1, 1];
    const medido = cent(m * 1e6), aprovado = cent(medido * a), protocolado = cent(aprovado * p), recebido = cent(protocolado * r);
    return { i, medido, aprovado, protocolado, recebido, aberto: cent(protocolado - recebido) };
  });
}
const DADOS = {
  2026: ano([9.84, 11.21, 12.63, 10.92, 13.47, 14.08, 12.81, 15.22, 13.95, 14.63, 15.76],
    { 7: [0.985, 1, 0.92], 8: [0.982, 0.96, 0.71], 9: [0.97, 0.78, 0.31], 10: [0.41, 0.12, 0.02] }),
  2025: ano([8.12, 9.04, 10.41, 9.73, 11.02, 12.24, 11.56, 12.93, 12.07, 13.18, 14.31, 13.02],
    { 10: [0.985, 1, 0.97], 11: [0.98, 1, 0.94] }),
};
const DIFERENCA = { 2026: { 4: [0.8, 108230.40], 8: [2.4, 334812.90] }, 2025: { 6: [0.6, 70120.00] } };   // o corte do aprovado; acima de 2% e' critico
const soma = (ms, k) => cent(ms.reduce((s, m) => s + m[k], 0));
const total = a => Object.fromEntries(COLUNAS.map(([k]) => [k, soma(DADOS[a], k)]));

const OBRAS = [["082/2025", "Rodovia MT-388", 0.24], ["207/2023", "Duplicação BR-163", 0.27], ["114/2024", "Ponte do Rio Cuiabá", 0.21], ["031/2025", "Hospital Regional de Sinop", 0.16], ["045/2025", "Terminal BRT Várzea Grande", 0.12]];
const CONTRATANTES = [["SINFRA", 482], ["DNIT", 189], ["SES-MT", 141], ["Pref. VG", 86], ["Pref. Cuiabá", 60], ["SEDUC", 42]];   // participacao em milesimos

const SETA_CIMA = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5l3.5 4H7v3H5v-3H2.5z"/></svg>';
const SETA_BAIXO = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 9.5l-3.5-4H5v-3h2v3h2.5z"/></svg>';
const CHEVRON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 5l5 5-5 5"/></svg>';
const pct = (x, sinal) => (sinal ? (x > 0 ? "+" : "−") : "") + Math.abs(x).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
const valor = v => (v ? brl(v) : '<span class="traco">—</span>');
const ICONES = {
  medido: "M9 4h6v3H9z M9 5H5v16h14V5h-4 M9 12h6 M9 16h4",
  aprovado: "M12 21a9 9 0 100-18 9 9 0 000 18z M8.5 12l2.5 2.5 4.5-5",
  protocolado: "M21 3L3 10l7 3 3 7z M10 13l5-5",
  recebido: "M17 7L7 17 M7 9v8h8",
  aberto: "M12 21a9 9 0 100-18 9 9 0 000 18z M12 7v5l3 2",
};

const estado = { aba: "meses", ano: "2026", abertos: new Set(), medida: "medido" };

/* ---------------------------------------------------------------- os cinco numeros do ano */
function numeros() {
  const t = total(estado.ano);
  document.getElementById("fechamento-t-numeros").textContent = "Totais de " + estado.ano;
  document.getElementById("fechamento-grade").innerHTML = COLUNAS.map(([k, rot]) =>
    '<div class="fch-numero fch-numero--' + k + '"><dt><span>' + rot + '</span><span class="fch-numero__icone"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICONES[k] + '"/></svg></span></dt>' +
    '<dd class="fch-numero__valor">' + brl(t[k]) + "</dd>" +
    (k === "aberto" ? '<dd class="fch-numero__porta"><a href="#em-aberto">Nota a nota</a></dd>' : "") + "</div>").join("");
}

/* ---------------------------------------------------------------- as cinco celulas de uma linha */
const OPC = new Set(["aprovado", "protocolado", "aberto"]);   // no celular, a tabela fica com o medido e o recebido (como hoje)
function celulas(x, ref, dif, parte) {
  return COLUNAS.map(([k, rot]) => {
    let extra = "";
    if (k === "medido" && ref) {
      const v = (x.medido / ref.medido - 1) * 100;
      extra = '<span class="fch-var"><span class="selo seta ' + (v >= 0 ? "bom" : "ruim") + '">' + (v >= 0 ? SETA_CIMA : SETA_BAIXO) + pct(v, true) + '</span><span>× ' + ref.rot + "</span></span>";
    }
    if (k === "medido" && parte !== undefined) extra = '<span class="fch-apoio">' + pct(parte / 10) + " do total</span>";
    if (k === "aprovado" && dif) extra = '<span class="fch-var"><span class="selo seta ' + (dif[0] > 2 ? "ruim" : "fch-neutro") + '" tabindex="0">' + SETA_BAIXO + "−" + pct(dif[0]) +
      '<span class="dica">' + brl(dif[1]) + ' abaixo do pedido</span></span><span>do pedido</span></span>';
    return '<td class="num' + (OPC.has(k) ? " fch-opc" : "") + (k === "aberto" && x[k] ? " fch-aberto" : "") + '" data-rotulo="' + rot + '">' + valor(x[k]) + extra + "</td>";
  }).join("");
}
const cabecalho = primeira => '<thead><tr><th scope="col">' + primeira + "</th>" + COLUNAS.map(([k, rot]) => '<th scope="col" class="num' + (OPC.has(k) ? " fch-opc" : "") + '">' +
  (k === "medido" ? "" : '<span class="fch-marca fch-marca--' + k + '" aria-hidden="true"></span>') + rot + "</th>").join("") + "</tr></thead>";

/* ---------------------------------------------------------------- mes a mes: o mes abre as obras, a obra abre a medicao */
const NOTAS = [["2318", "recebida", "bom"], ["2331", "em aberto", "info"], ["2340", "paga em parte", "alerta"]];
function linhasDoMes(m) {
  const k = estado.ano + "-" + m.i;
  if (!estado.abertos.has(k)) return "";
  return OBRAS.map(([n, o, f], j) => {
    const ko = k + ":" + j, x = Object.fromEntries(COLUNAS.map(([c]) => [c, cent(m[c] * f)]));
    const med = '<tr class="fch-medicao"><th scope="row"><a href="#medicao">' + (12 - (10 - m.i) + j) + 'ª medição</a><ul class="fch-notas"><li>Nota ' + (2300 + m.i * 7 + j) + ' <span class="selo ' +
      (x.aberto ? (j === 2 ? "alerta" : "info") : "bom") + '">' + (x.aberto ? (j === 2 ? "paga em parte" : "em aberto") : "recebida") + "</span></li></ul></th>" + celulas(x) + "</tr>";
    return '<tr class="fch-obra"><th scope="row"><button class="fch-abre" type="button" data-abre="' + ko + '" aria-expanded="' + estado.abertos.has(ko) + '">' + CHEVRON +
      '<span><span class="obra__n">' + n + "</span> · " + o + "</span></button></th>" + celulas(x) + "</tr>" + (estado.abertos.has(ko) ? med : "");
  }).join("");
}
function mesAMes() {
  const ms = DADOS[estado.ano], anterior = DADOS[String(+estado.ano - 1)];
  const corpo = ms.map(m => {
    const k = estado.ano + "-" + m.i, ref = anterior && m.i < 10 ? { medido: anterior[m.i].medido, rot: CURTOS[m.i] + "/" + String(+estado.ano - 1).slice(2) } : null;
    return '<tr class="fch-mes"><th scope="row"><button class="fch-abre" type="button" data-abre="' + k + '" aria-expanded="' + estado.abertos.has(k) + '" aria-label="' + NOMES[m.i] + " de " + estado.ano + ', por obra">' +
      CHEVRON + '<span class="fch-longo">' + NOMES[m.i] + '</span><span class="fch-curto" aria-hidden="true">' + CURTOS[m.i] + "</span></button></th>" + celulas(m, ref, (DIFERENCA[estado.ano] || {})[m.i]) + "</tr>" + linhasDoMes(m);
  }).join("");
  return tabela("Mês a mês", cabecalho("Mês"), corpo, '<tr><th scope="row">Total de ' + estado.ano + "</th>" + celulas(total(estado.ano)) + "</tr>");
}
const tabela = (rotulo, cab, corpo, pe) => '<section class="lista fch-lista" aria-label="' + rotulo + '"><div class="rolagem"><table class="fila fch-tabela">' +
  '<caption class="so-leitor">' + rotulo + ", na cota da Lotufo</caption>" + cab + "<tbody>" + corpo + "</tbody><tfoot>" + pe + "</tfoot></table></div></section>";

/* ---------------------------------------------------------------- os dois anos lado a lado: o grafico (Cashflow Overview) e a tabela */
function grafico(chave, largura) {
  const a = DADOS[2025], b = DADOS[2026];
  /* o desenho tem a largura do cartao em pixels: o texto do eixo fica em 12 px, como na referencia */
  const max = 20e6, L = 64, T = 12, W = Math.max(300, largura - L - 8), H = 200, passo = W / 12, bw = Math.min(16, Math.floor(passo / 2) - 4);
  const y = v => T + H - (v / max) * H;
  const grade = [0, 5, 10, 15, 20].map(t => '<line x1="' + L + '" x2="' + (L + W) + '" y1="' + y(t * 1e6) + '" y2="' + y(t * 1e6) + '"/>' +
    '<text x="' + (L - 10) + '" y="' + (y(t * 1e6) + 4) + '" text-anchor="end">' + (t ? "R$ " + t + " mi" : "0") + "</text>").join("");
  const barra = (x, v, cls) => { const h = (v / max) * H; return h > 0 ? '<path class="' + cls + '" d="M' + x + "," + (T + H) + "v" + (-(h - 4)) + "a4,4 0 0 1 4,-4h" + (bw - 8) + "a4,4 0 0 1 4,4v" + (h - 4) + 'z"/>' : ""; };
  const barras = CURTOS.map((m, i) => {
    const cx = L + passo * i + passo / 2;
    return barra(cx - bw - 2, a[i][chave], "fch-b25") + (b[i] ? barra(cx + 2, b[i][chave], "fch-b26") : "") +
      '<text x="' + cx + '" y="' + (T + H + 22) + '" text-anchor="middle">' + m + "</text>";
  }).join("");
  return '<svg class="fch-grafico" viewBox="0 0 ' + (L + W + 8) + " " + (T + H + 32) + '" role="img" aria-label="' + chave + ' de 2025 e 2026, mês a mês; os valores estão na tabela abaixo"><g class="fch-grade">' + grade + "</g>" + barras + "</svg>";
}
function comparacao() {
  const rot = COLUNAS.find(c => c[0] === estado.medida)[1];
  const escolhas = COLUNAS.slice(0, 4).map(([k, r]) => '<button type="button" data-medida="' + k + '" aria-pressed="' + (estado.medida === k) + '">' + r + "</button>").join("");
  const corpo = NOMES.map((n, i) => {
    const x = DADOS[2025][i], z = DADOS[2026][i];
    const v = z && estado.medida === "medido" && i < 10 ? (z.medido / x.medido - 1) * 100 : null;
    return '<tr><th scope="row">' + n + '</th><td class="num">' + valor(x[estado.medida]) + '</td><td class="num">' + (z ? valor(z[estado.medida]) : '<span class="traco">—</span>') +
      (v !== null ? '<span class="fch-var"><span class="selo seta ' + (v >= 0 ? "bom" : "ruim") + '">' + (v >= 0 ? SETA_CIMA : SETA_BAIXO) + pct(v, true) + "</span><span>× " + CURTOS[i] + "/25</span></span>" : "") + "</td></tr>";
  }).join("");
  const ate = k => soma(DADOS[k].slice(0, 11), estado.medida);
  return '<section class="cartao fch-grafico-cartao" aria-label="' + rot + ' de 2026 e de 2025"><div class="fch-grafico__cab"><h2>' + rot + ' mês a mês</h2><div class="abas" role="group" aria-label="Número comparado" id="fechamento-medidas">' + escolhas +
    '</div></div><ul class="fch-legenda"><li><span class="fch-marca fch-marca--b25"></span>2025</li><li><span class="fch-marca fch-marca--b26"></span>2026</li></ul>' + '<div id="fechamento-grafico"></div></section>' +
    '<section class="lista fch-lista" aria-label="' + rot + ' por mês"><div class="rolagem"><table class="fila fch-tabela fch-tabela--tres"><caption class="so-leitor">' + rot + " por mês de competência, 2025 e 2026, na cota da Lotufo</caption>" +
    '<thead><tr><th scope="col">Mês</th><th scope="col" class="num">2025</th><th scope="col" class="num">2026</th></tr></thead><tbody>' + corpo + "</tbody><tfoot>" +
    '<tr><th scope="row">Até novembro</th><td class="num">' + brl(ate(2025)) + '</td><td class="num">' + brl(ate(2026)) + "</td></tr>" +
    '<tr><th scope="row">Ano</th><td class="num">' + brl(soma(DADOS[2025], estado.medida)) + '</td><td class="num">' + brl(soma(DADOS[2026], estado.medida)) + "</td></tr></tfoot></table></div></section>";
}

/* ---------------------------------------------------------------- por contratante */
function porContratante() {
  const t = total(estado.ano);
  const corpo = CONTRATANTES.map(([c, p]) => {
    const x = Object.fromEntries(COLUNAS.map(([k]) => [k, cent(t[k] * p / 1000)]));
    return '<tr><th scope="row"><a class="obra" href="#contratante">' + c + "</a></th>" + celulas(x, null, null, p) + "</tr>";
  }).join("");
  return tabela("Por contratante", cabecalho("Contratante"), corpo, '<tr><th scope="row">Total de ' + estado.ano + "</th>" + celulas(t) + "</tr>");
}

function desenhar() {
  RAIZ.querySelectorAll("#fechamento-abas button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.aba === estado.aba)));
  RAIZ.querySelectorAll("#fechamento-anos button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.ano === estado.ano)));
  const comp = estado.aba === "comparacao";
  document.getElementById("fechamento-anos").hidden = comp;
  document.getElementById("fechamento-numeros").hidden = comp;
  document.getElementById("fechamento-avisos").hidden = comp || estado.ano !== "2026";
  if (!comp) numeros();
  document.getElementById("fechamento-corpo").innerHTML = comp ? comparacao() : estado.aba === "contratantes" ? porContratante() : mesAMes();
  if (comp) desenharGrafico();
}
function desenharGrafico() {
  const lugar = document.getElementById("fechamento-grafico");
  if (lugar && lugar.clientWidth) lugar.innerHTML = grafico(estado.medida, lugar.clientWidth);
}
addEventListener("resize", desenharGrafico);
AO_ABRIR["fechamento"] = desenharGrafico;
RAIZ.addEventListener("click", ev => {
  const b = ev.target.closest("button");
  if (!b) return;
  if (b.dataset.aba) estado.aba = b.dataset.aba;
  else if (b.dataset.ano) estado.ano = b.dataset.ano;
  else if (b.dataset.medida) estado.medida = b.dataset.medida;
  else if (b.dataset.abre) { const k = b.dataset.abre; if (!estado.abertos.delete(k)) estado.abertos.add(k); }
  else return;
  desenhar();
  if (b.dataset.abre) RAIZ.querySelector('[data-abre="' + b.dataset.abre + '"]').focus();
});
/* o prototipo abre outubro por obra, como quem chega do numero do mes (?mes=2026-10) */
estado.abertos.add("2026-9"); estado.abertos.add("2026-9:0");
desenhar();

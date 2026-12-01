/* Resumo das medicoes: onde esta' o dinheiro do mes. Quadro por etapa (Task Kanban da referencia), vista Tabela, meses
   anteriores e a matriz dos ultimos 12 meses. Valores fictícios, na cota da Lotufo. */
const RAIZ = document.getElementById("pg-resumo-medicoes");
const ETAPAS = [["em_analise", "Em análise"], ["boletim", "Boletim"], ["nota", "Nota"], ["protocolado", "Protocolado"], ["recebido", "Recebido"]];
const ORDEM = ETAPAS.map(e => e[0]);

/* p: o tempo parado (dias uteis, tom do servidor: neutro, alerta, ruim); dif: o aprovado abaixo do pedido */
const MES = [
  { n: "082/2025", o: "Rodovia MT-388", c: "SINFRA", m: "13ª medição", e: "em_analise", v: 1284650.40, p: [8, "neutro"], desde: "18/11" },
  { n: "031/2025", o: "Hospital Regional de Sinop", c: "SES-MT", m: "6ª medição", e: "em_analise", v: 1940220.00, p: [14, "alerta"], desde: "10/11" },
  { n: "207/2023", o: "Duplicação BR-163", c: "DNIT", m: "28ª medição", e: "em_analise", v: 4118900.62, p: [21, "ruim"], desde: "31/10" },
  { n: "019/2026", o: "Escola Estadual de Cáceres", c: "SEDUC", m: "2ª medição", e: "em_analise", v: 598004.50, p: [2, "neutro"], desde: "27/11" },
  { n: "066/2024", o: "Contorno Viário de Sorriso", c: "SINFRA", m: "21ª medição", e: "boletim", v: 2106334.18, p: [3, "neutro"], desde: "26/11", dif: [1.5, 31950.00] },
  { n: "093/2025", o: "Centro de Saúde do CPA", c: "Pref. Cuiabá", m: "5ª medição", e: "boletim", v: 418770.90, p: [5, "neutro"], desde: "24/11" },
  { n: "114/2024", o: "Ponte do Rio Cuiabá", c: "SINFRA", m: "9ª medição", e: "nota", v: 3452118.90, p: [2, "neutro"], desde: "27/11" },
  { n: "128/2024", o: "Restauração MT-130", c: "SINFRA", m: "17ª medição e reajuste", e: "protocolado", v: 876402.33, p: [4, "neutro"], desde: "25/11" },
  { n: "045/2025", o: "Terminal BRT Várzea Grande", c: "Pref. VG", m: "8ª medição", e: "protocolado", v: 655300.00, p: [6, "neutro"], desde: "21/11" },
  { n: "012/2025", o: "UBS de Rondonópolis", c: "SES-MT", m: "4ª medição", e: "recebido", v: 312880.15, rec: "27/11", aposNota: 22 },
];
const ANTERIORES = [
  ["Outubro de 2026", [
    { n: "082/2025", o: "Rodovia MT-388", c: "SINFRA", m: "12ª medição", e: "em_analise", v: 1284650.40, p: [12, "alerta"], desde: "13/11" },
    { n: "114/2024", o: "Ponte do Rio Cuiabá", c: "SINFRA", m: "8ª medição", e: "protocolado", v: 3210400.00, p: [18, "neutro"], desde: "03/11" },
    { n: "031/2025", o: "Hospital Regional de Sinop", c: "SES-MT", m: "5ª medição", e: "nota", v: 1702115.30, p: [9, "alerta"], desde: "17/11" },
  ]],
  ["Setembro de 2026", [
    { n: "207/2023", o: "Duplicação BR-163", c: "DNIT", m: "27ª medição", e: "protocolado", v: 3988120.44, p: [34, "ruim"], desde: "06/10" },
    { n: "045/2025", o: "Terminal BRT Várzea Grande", c: "Pref. VG", m: "7ª medição", e: "protocolado", v: 612900.00, p: [22, "neutro"], desde: "23/10" },
  ]],
  ["Agosto de 2026", [
    { n: "066/2024", o: "Contorno Viário de Sorriso", c: "SINFRA", m: "19ª medição", e: "protocolado", v: 1980442.75, p: [41, "ruim"], desde: "25/09" },
    { n: "012/2025", o: "UBS de Rondonópolis", c: "SES-MT", m: "3ª medição", e: "boletim", v: 298300.00, p: [27, "ruim"], desde: "16/10", dif: [3.2, 9860.00] },
  ]],
];
const VARIACAO = {   // a referencia de cada variacao vem do servidor; aqui, fixa
  protocolado: { acumulado: 6284120.50, pct: 4.2, rot: "out até 01/11" },
  recebido: { pct: -18.0, rot: "out até 01/11" },
};
const MEDIDO_VAR = [[6.8, "out"], [12.1, "nov/25"]];

const ANTES = [{ n: "033/2026", o: "Ponte sobre o Rio Teles Pires", m: "1ª medição", dias: 3 }];
const SEM = [
  { n: "077/2024", o: "Pavimentação MT-251", ultima: "set" },
  { n: "054/2023", o: "Drenagem da Av. das Torres", ultima: "ago" },
  { n: "101/2025", o: "Hospital Municipal de Juína", ultima: null },
];

const SETA_CIMA = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5l3.5 4H7v3H5v-3H2.5z"/></svg>';
const SETA_BAIXO = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 9.5l-3.5-4H5v-3h2v3h2.5z"/></svg>';
const VISTO = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M5.5 8.2l1.8 1.8 3.2-3.5"/></svg>';
const RELOGIO = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.8V8l2.2 1.4"/></svg>';
const pct = x => (x > 0 ? "+" : "−") + Math.abs(x).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
const variacao = (x, rot) => '<span class="selo seta ' + (x >= 0 ? "bom" : "ruim") + '" tabindex="0">' + (x >= 0 ? SETA_CIMA : SETA_BAIXO) + pct(x) +
  '<span class="so-leitor"> contra ' + rot + '</span></span><span class="rdm-ref">× ' + rot + "</span>";
const marca = e => '<span class="rdm-marca rdm-cor--' + e + '" aria-hidden="true"></span>';
const nomeEtapa = e => (ETAPAS.find(x => x[0] === e) || [e, e])[1];
const obra = l => '<span class="rdm-obra__n">' + l.n + "</span> · " + esc(l.o).replace(/-/g, "‑");   /* o hifen nao quebra "MT-388" */
const contar = (n, um, varios) => n.toLocaleString("pt-BR") + " " + (n === 1 ? um : varios);
const tom = t => (t === "neutro" ? "rdm-neutro" : t);
const parada = l => l.p ? '<span class="selo ' + tom(l.p[1]) + '">há ' + contar(l.p[0], "dia útil", "dias úteis") + "</span>" : "";

const estado = { aba: "mes", vista: "quadro", contratante: null, mes: 0 };

function linhasDaAba() {
  const filtra = ls => ls.filter(l => !estado.contratante || l.c === estado.contratante);
  return estado.aba === "anteriores" ? ANTERIORES.map(([t, ls]) => [t, filtra(ls)]).filter(([, ls]) => ls.length) : filtra(MES);
}
const todas = () => (estado.aba === "anteriores" ? linhasDaAba().flatMap(g => g[1]) : linhasDaAba());

/* ---------------------------------------------------------------- a faixa das etapas */
function faixa() {
  const el = document.getElementById("resumo-medicoes-faixa");
  if (estado.aba === "doze") { el.hidden = true; return; }
  el.hidden = false;
  const ls = todas();
  const celulas = ETAPAS.map(([e, rot]) => {
    const xs = ls.filter(l => l.e === e), soma = xs.reduce((s, l) => s + l.v, 0);
    const v = estado.aba === "mes" && VARIACAO[e] && xs.length ? VARIACAO[e] : null;
    return '<div class="rdm-faixa__item"><dt>' + marca(e) + rot + '</dt><dd class="rdm-faixa__valor">' + (xs.length ? brl(soma) : '<span class="rdm-traco">—</span>') + "</dd>" +
      (xs.length ? '<dd class="rdm-faixa__apoio">' + contar(xs.length, "medição", "medições") + "</dd>" : "") +
      (v ? '<dd class="rdm-faixa__var">' + (v.acumulado ? '<span class="rdm-acum">acumulado ' + brl(v.acumulado) + "</span>" : "") + variacao(v.pct, v.rot) + "</dd>" : "") + "</div>";
  });
  if (estado.aba === "mes") {
    const total = ls.reduce((s, l) => s + l.v, 0);
    celulas.push('<div class="rdm-faixa__item rdm-faixa__item--medido"><dt>Medido em novembro</dt><dd class="rdm-faixa__valor">' + brl(total) + "</dd>" +
      (estado.contratante ? "" : '<dd class="rdm-faixa__var rdm-faixa__var--duas">' + MEDIDO_VAR.map(([x, r]) => '<span class="rdm-par">' + variacao(x, r) + "</span>").join("") + "</dd>") + "</div>");
  }
  el.classList.toggle("rdm-faixa--seis", estado.aba === "mes");
  el.innerHTML = celulas.join("");
}

/* ---------------------------------------------------------------- o quadro (uma coluna por etapa) */
function cartao(l) {
  const rodape = l.e === "recebido"
    ? '<span class="selo bom">' + VISTO + "em " + l.rec + '</span><span class="rdm-desde">' + l.aposNota + " dias após a nota</span>"
    : parada(l) + '<span class="rdm-desde">desde ' + l.desde + "</span>";
  const dif = l.dif ? '<span class="selo seta ' + (l.dif[0] >= 1 ? "ruim" : "alerta") + ' rdm-dif" tabindex="0">' + SETA_BAIXO + "−" + l.dif[0].toLocaleString("pt-BR", { minimumFractionDigits: 1 }) +
    '% do pedido<span class="dica">' + brl(l.dif[1]) + " abaixo do pedido</span></span>" : "";
  return '<li class="rdm-card"><a class="rdm-card__obra" href="#obra">' + obra(l) + "</a>" +
    '<p class="rdm-card__sub">' + l.c + ' · <a href="#medicao">' + l.m + "</a></p>" +
    '<p class="rdm-card__valor">' + brl(l.v) + "</p>" +
    '<div class="rdm-card__tempo">' + rodape + "</div>" + dif + "</li>";
}
function quadro(ls) {
  return '<div class="rdm-quadro" role="group" aria-label="Medições de novembro, uma coluna por etapa">' + ETAPAS.map(([e, rot]) => {
    const xs = ls.filter(l => l.e === e).sort((a, b) => b.v - a.v);
    return '<section class="rdm-coluna" aria-labelledby="resumo-medicoes-col-' + e + '"><div class="rdm-coluna__cab"><h3 id="resumo-medicoes-col-' + e + '">' + marca(e) + rot +
      '<span class="rdm-pilula">' + xs.length + "</span></h3>" + (xs.length ? '<span class="rdm-coluna__total">' + brl(xs.reduce((s, l) => s + l.v, 0)) + "</span>" : "") + "</div>" +
      (xs.length ? '<ul class="rdm-cards">' + xs.map(cartao).join("") + "</ul>" : '<p class="rdm-coluna__vazia">—</p>') + "</section>";
  }).join("") + "</div>";
}

/* ---------------------------------------------------------------- a tabela (uma linha por medicao, uma coluna por etapa) */
function dataDe(l, i) {   // datas ficticias: cada etapa feita uns dias antes da atual
  const [d, m] = l.desde ? l.desde.split("/").map(Number) : [27, 11];
  const k = ORDEM.indexOf(l.e) - i;
  const dia = d - 6 * k;
  return dia > 0 ? String(dia).padStart(2, "0") + "/" + String(m).padStart(2, "0") : String(30 + dia).padStart(2, "0") + "/" + String(m - 1).padStart(2, "0");
}
function celula(l, i) {
  const k = ORDEM.indexOf(l.e);
  if (i > k) return '<td class="rdm-etapa rdm-etapa--futuro"><span class="rdm-etapa__barra"></span><span class="so-leitor">ainda não</span></td>';
  const atual = i === k && l.e !== "recebido";
  const dia = l.e === "recebido" && i === k ? l.rec : dataDe(l, i);
  return '<td class="rdm-etapa' + (atual ? " rdm-etapa--atual" : "") + '"' + (atual ? ' aria-current="step"' : "") + '><span class="rdm-etapa__barra rdm-cor--' + ORDEM[i] + '"></span>' +
    '<span class="rdm-etapa__dado">' + (atual ? RELOGIO : VISTO) + '<span class="so-leitor">' + (atual ? "etapa atual, desde " : "feito em ") + "</span>" + dia + "</span></td>";
}
function tabela(grupos) {
  const cab = '<thead><tr><th scope="col">Obra</th>' + ETAPAS.map(([e, rot]) => '<th scope="col">' + marca(e) + rot + "</th>").join("") + '<th scope="col" class="rdm-num">Medido</th></tr></thead>';
  const corpo = grupos.map(([titulo, ls]) => '<tbody><tr class="rdm-grupo"><th scope="rowgroup" colspan="6">' + titulo + '<span class="rdm-grupo__n">' + contar(ls.length, "medição", "medições") +
    '</span></th><td class="rdm-num">' + brl(ls.reduce((s, l) => s + l.v, 0)) + "</td></tr>" +
    ls.map(l => '<tr><th scope="row"><a class="obra" href="#obra">' + obra(l) + '</a><a class="rdm-med" href="#medicao">' + l.m + "</a></th>" + ETAPAS.map((e, i) => celula(l, i)).join("") +
      '<td class="rdm-num">' + brl(l.v) + (l.dif ? '<span class="rdm-num__dif">−' + l.dif[0].toLocaleString("pt-BR", { minimumFractionDigits: 1 }) + "% do pedido</span>" : "") + "</td></tr>").join("") + "</tbody>").join("");
  return '<div class="rolagem rdm-rolagem"><table class="rdm-tabela"><caption class="so-leitor">Etapa de cada medição, com a data registrada e o medido na cota da Lotufo</caption>' + cab + corpo + "</table></div>";
}

/* ---------------------------------------------------------------- a matriz dos ultimos 12 meses */
const MESES12 = ["dez", "jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov"];
const MATRIZ = [
  ["SINFRA", [["082/2025", "Rodovia MT-388", "--rrrrrrrxae"], ["114/2024", "Ponte do Rio Cuiabá", "rrrrrrrrrrpn"], ["066/2024", "Contorno Viário de Sorriso", "rrrrrrrxrrrb"], ["128/2024", "Restauração MT-130", "rrrrr-rrrrrp"]]],
  ["SES-MT", [["031/2025", "Hospital Regional de Sinop", "------rrrrne"], ["012/2025", "UBS de Rondonópolis", "--------rbrr"]]],
  ["DNIT", [["207/2023", "Duplicação BR-163", "rrrrrrrrrxxe"]]],
  ["Pref. VG", [["045/2025", "Terminal BRT Várzea Grande", "----rrrrrrpp"]]],
  ["Pref. Cuiabá", [["093/2025", "Centro de Saúde do CPA", "-------rrrrb"]]],
];
const CEL = { r: ["recebido", "Recebido"], p: ["protocolado", "Protocolado"], n: ["nota", "Nota"], b: ["boletim", "Boletim"], e: ["em_analise", "Em análise"], a: ["em_analise", "Em análise"], x: ["atrasado", "Atrasado"] };
function matriz() {
  const legenda = [...ETAPAS, ["atrasado", "Atrasado"]].map(([e, r]) => "<li>" + marca(e) + r + "</li>").join("");
  const meses = '<div class="rdm-mz__linha rdm-mz__linha--meses" aria-hidden="true"><span></span>' + MESES12.map((m, i) => "<span>" + m + (i === 0 ? "<small>2025</small>" : i === 1 ? "<small>2026</small>" : "") + "</span>").join("") + "</div>";
  const linhas = MATRIZ.map(([c, obras]) => '<p class="rdm-mz__grupo">' + c + "</p>" + obras.map(([n, o, cs]) => '<div class="rdm-mz__linha"><span class="rdm-mz__obra"><span class="rdm-obra__n">' + n + "</span> · " + o + "</span>" +
    [...cs].map((x, i) => x === "-" ? '<span class="rdm-mz__cel"></span>' : '<a class="rdm-mz__cel rdm-cor--' + CEL[x][0] + '" href="#medicao" title="' + o + ", " + MESES12[i] + ": " + CEL[x][1] + '" aria-label="' + o + ", " + MESES12[i] + ": " + CEL[x][1] + '">' + (x === "x" ? "!" : "") + "</a>").join("") + "</div>").join("")).join("");
  return '<div class="rdm-mz"><div class="rdm-mz__cab"><h3>Dezembro de 2025 a novembro de 2026</h3><ul class="rdm-mz__legenda" aria-label="Legenda das etapas">' + legenda + '</ul></div><div class="rolagem"><div class="rdm-mz__grade">' + meses + linhas + "</div></div></div>";
}

/* ---------------------------------------------------------------- blocos curtos e o filtro */
document.getElementById("resumo-medicoes-antes-lista").innerHTML = ANTES.map(l => '<li><span class="rdm-itens__obra">' + obra(l) + '</span><a href="#medicao">' + l.m + '</a><span class="selo rdm-neutro">há ' + contar(l.dias, "dia útil", "dias úteis") + "</span></li>").join("");
document.getElementById("resumo-medicoes-sem-lista").innerHTML = SEM.map(l => '<li><a class="rdm-itens__obra" href="#obra">' + obra(l) + '</a><span class="rdm-itens__apoio">' +
  (l.ultima ? 'última em <a href="#medicao">' + l.ultima + "</a>" : "nunca mediu") + "</span></li>").join("");

function opcoes() {
  const base = estado.aba === "anteriores" ? ANTERIORES.flatMap(g => g[1]) : MES;
  const nomes = [...new Set(base.map(l => l.c))];
  document.getElementById("resumo-medicoes-opcoes").innerHTML = [["", "Todos", base.length], ...nomes.map(c => [c, c, base.filter(l => l.c === c).length])]
    .map(([v, r, n]) => '<label class="opcao rdm-opcao"><input type="radio" name="resumo-medicoes-contratante" value="' + v + '"' + ((estado.contratante || "") === v ? " checked" : "") + ">" + r + '<span class="rdm-opcao__n">' + n + "</span></label>").join("");
}

function desenhar() {
  RAIZ.querySelectorAll("#resumo-medicoes-abas button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.aba === estado.aba)));
  RAIZ.querySelectorAll("#resumo-medicoes-vistas button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.vista === estado.vista)));
  document.getElementById("resumo-medicoes-controles").hidden = estado.aba === "doze";
  document.getElementById("resumo-medicoes-vistas").hidden = estado.aba !== "mes";
  document.getElementById("resumo-medicoes-base").hidden = estado.aba === "doze";
  document.getElementById("resumo-medicoes-blocos").hidden = estado.aba !== "mes";
  document.getElementById("resumo-medicoes-filtro-rotulo").textContent = estado.contratante || "Todos os contratantes";
  faixa();
  const corpo = document.getElementById("resumo-medicoes-corpo");
  if (estado.aba === "doze") corpo.innerHTML = matriz();
  else if (estado.aba === "anteriores") corpo.innerHTML = tabela(linhasDaAba());
  else if (estado.vista === "tabela") {
    const ls = linhasDaAba(), cs = [...new Set(ls.map(l => l.c))];
    corpo.innerHTML = tabela(cs.map(c => [c, ls.filter(l => l.c === c)]));
  } else corpo.innerHTML = quadro(linhasDaAba());
  opcoes();
}

RAIZ.addEventListener("click", ev => {
  const aba = ev.target.closest("#resumo-medicoes-abas button");
  if (aba) { estado.aba = aba.dataset.aba; estado.contratante = null; desenhar(); return; }
  const vista = ev.target.closest("#resumo-medicoes-vistas button");
  if (vista) { estado.vista = vista.dataset.vista; desenhar(); return; }
  if (ev.target.closest("#resumo-medicoes-csv")) ev.preventDefault();
});
const abreFiltro = document.getElementById("resumo-medicoes-abre-filtro"), painel = document.getElementById("resumo-medicoes-filtro");
function filtro(aberto) { painel.hidden = !aberto; abreFiltro.setAttribute("aria-expanded", String(aberto)); }
abreFiltro.addEventListener("click", () => filtro(painel.hidden));
painel.addEventListener("change", ev => { estado.contratante = ev.target.value || null; filtro(false); desenhar(); });
document.addEventListener("mousedown", ev => { if (!painel.hidden && !ev.target.closest("#pg-resumo-medicoes .filtro")) filtro(false); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !painel.hidden) { filtro(false); abreFiltro.focus(); } });

/* a troca de competencia: so' o nome muda no prototipo */
const NOMES = ["Novembro de 2026", "Outubro de 2026", "Setembro de 2026", "Agosto de 2026"];
function trocarMes(d) {
  estado.mes = Math.max(0, Math.min(NOMES.length - 1, estado.mes + d));
  document.getElementById("resumo-medicoes-mes").textContent = NOMES[estado.mes];
  document.getElementById("resumo-medicoes-volta").hidden = estado.mes === 0;
  document.getElementById("resumo-medicoes-aba-mes").textContent = estado.mes === 0 ? "Novembro em trabalho" : NOMES[estado.mes];
}
document.getElementById("resumo-medicoes-antes").addEventListener("click", () => trocarMes(1));
document.getElementById("resumo-medicoes-depois").addEventListener("click", () => trocarMes(-1));
document.getElementById("resumo-medicoes-volta").addEventListener("click", () => trocarMes(-estado.mes));

desenhar();

/* Resultados (LicitacoesResultados.tsx): como fomos nas que participamos. O quadro e' do radar (le os dossies); a tela
   so' formata. Referencia: Basic Tables. Dado ficticio. */
const FUNIL = [
  ["Favoritadas", 38, '<path d="M6 3h12v18l-6-4-6 4z"/>'],
  ["Analisadas", 27, '<path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"/>'],
  ["Participadas", 19, '<path d="M21 3L3 10l7 3 3 7z M10 13l5-5"/>'],
  ["Vencidas", 5, '<circle cx="12" cy="12" r="10"/><path d="M16 9l-5.5 5.5L8 12"/>'],
];
const POR_TIPO = [["Rodovia", 9, 3], ["Ponte", 3, 1], ["Edificação", 5, 1], ["Urbanização", 2, 0]];
const POR_MOD = [["Concorrência", 12, 3], ["Pregão eletrônico", 4, 1], ["RDC", 3, 1]];
const PERDAS = [
  ["SEDUC-MT · CC 021/2026", "Preço", "18/11/2026"],
  ["Prefeitura de Tangará da Serra · CC 007/2026", "Inabilitação: atestado de pavimentação", "02/10/2026"],
  ["DNIT · PE 0241/2026", "Preço", "15/09/2026"],
  ["SINFRA-MT · CC 029/2026", "Recurso provido a outra licitante", "21/08/2026"],
];
/* descontos em centesimos de ponto; vencedor nulo e' o traco */
const DESCONTOS = [
  ["Prefeitura de Rondonópolis · CC 027/2026", 1405, 1405, true],
  ["SEDUC-MT · CC 021/2026", 812, 1140, false],
  ["DNIT · PE 0241/2026", 630, 987, false],
  ["SINFRA-MT · CC 029/2026", 1022, 1090, false],
  ["Prefeitura de Sorriso · CC 004/2026", 915, null, false],
];
const pct = (v, casas) => v.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas }) + "%";
const nome = t => { const i = t.lastIndexOf(" · "); return esc(t.slice(0, i)) + ' · <span class="res-fim">' + esc(t.slice(i + 3)) + "</span>"; };

document.getElementById("resultados-funil").innerHTML = FUNIL.map(([r, n, ico], i) =>
  '<div class="numero res-numero' + (i === FUNIL.length - 1 ? " res-numero--fim" : "") + '"><div class="numero__icone"><svg viewBox="0 0 24 24" aria-hidden="true">' + ico + "</svg></div>" +
  '<div class="res-numero__texto"><dt class="numero__rotulo">' + r + '</dt><dd class="numero__valor">' + n + "</dd></div></div>").join("");

const grupos = g => g.map(([nomeG, p, v]) => '<tr><th scope="row">' + nomeG + '</th><td class="res-n">' + p + '</td><td class="res-n">' + v + '</td><td class="res-n res-forte">' +
  (p ? pct(Math.round(v / p * 1000) / 10, 1) : '<span class="res-traco">—</span>') + "</td></tr>").join("");
document.getElementById("resultados-tipo").innerHTML = grupos(POR_TIPO);
document.getElementById("resultados-mod").innerHTML = grupos(POR_MOD);
document.getElementById("resultados-perdas").innerHTML = PERDAS.map(([l, m, d]) =>
  '<tr><th scope="row">' + nome(l) + "</th><td>" + esc(m) + '</td><td class="res-data">' + d + "</td></tr>").join("");
document.getElementById("resultados-desc").innerHTML = DESCONTOS.map(([l, e, v, ganhou]) =>
  '<tr><th scope="row">' + nome(l) + (ganhou ? ' <span class="selo bom">Vencida</span>' : "") + '</th><td class="res-n res-forte">' + pct(e / 100, 2) + '</td><td class="res-n">' +
  (v === null ? '<span class="res-traco">—</span>' : pct(v / 100, 2)) + "</td></tr>").join("");

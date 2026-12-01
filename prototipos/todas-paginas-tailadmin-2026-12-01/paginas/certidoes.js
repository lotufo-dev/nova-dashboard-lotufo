/* Certidoes: o que vence antes do proximo protocolo e a matriz empresa x certidao. Dado ficticio; hoje = 01/12/2026. */
const DOC = '<svg class="ct-doc" viewBox="0 0 20 20" aria-hidden="true"><path d="M11.667 2.5H5.833c-.46 0-.833.373-.833.833v13.334c0 .46.373.833.833.833h8.334c.46 0 .833-.373.833-.833V5.833z M11.667 2.5v3.333H15 M7.5 10.833h5 M7.5 13.333h5"/></svg>';
const FORA = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667l-6 6M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>';
/* [empresa, papel, certidao, validade, situacao, tom] */
const RENOVAR = [
  ["Consórcio Via Leste", "consórcio", "Estadual", "28/11/2026", "vencida", "ruim"],
  ["Construtora Parceira", "consorciada", "Federal", "—", "sem registro", "ruim"],
  ["Lotufo Engenharia", "própria", "FGTS", "06/12/2026", "em 5 dias", "alerta"],
  ["Lotufo Engenharia", "própria", "Municipal", "19/12/2026", "em 18 dias", "alerta"],
  ["Consórcio Via Leste", "consórcio", "CNDT", "29/12/2026", "em 28 dias", "alerta"],
];
/* cada certidao: [valor, data, tom] ou null (nao exigida) */
const EMPRESAS = [
  ["Lotufo Engenharia", "própria", [["45 d", "15/01/2027", "bom"], ["5 d", "06/12/2026", "alerta"], ["120 d", "31/03/2027", "bom"], ["32 d", "02/01/2027", "bom"], ["18 d", "19/12/2026", "alerta"], null]],
  ["Consórcio Via Leste", "consórcio", [["60 d", "30/01/2027", "bom"], ["22 d", "23/12/2026", "bom"], ["28 d", "29/12/2026", "alerta"], ["vencida", "28/11/2026", "ruim"], ["40 d", "10/01/2027", "bom"], null]],
  ["Construtora Parceira", "consorciada", [["sem registro", "", "ruim"], ["15 d", "16/12/2026", "bom"], ["70 d", "09/02/2027", "bom"], ["50 d", "20/01/2027", "bom"], null, ["12 d", "13/12/2026", "bom"]]],
  ["Consórcio Ponte Nova", "consórcio", [["38 d", "08/01/2027", "bom"], ["26 d", "27/12/2026", "bom"], ["90 d", "01/03/2027", "bom"], ["44 d", "14/01/2027", "bom"], ["61 d", "31/01/2027", "bom"], null]],
];
const NOMES = ["Federal", "FGTS", "CNDT", "Estadual", "Municipal", "Falência"];

document.getElementById("certidoes-renovar").innerHTML = RENOVAR.map(([emp, papel, cert, val, sit, tom]) =>
  '<tr><td><span class="ct-nome">' + DOC + '<span><a href="#empresa">' + esc(emp) + '</a><span class="ct-papel">' + papel + "</span></span></span></td>" +
  '<td class="ct-forte">' + cert + '</td><td class="ct-num">' + (val === "—" ? '<span class="traco">—</span>' : val) + "</td>" +
  '<td><span class="selo ' + tom + '">' + sit + "</span></td>" +
  '<td class="ct-c-acoes"><div class="ct-acoes"><a class="acao" href="#" aria-label="Emitir ' + cert + " de " + esc(emp) + ' (abre o site do órgão)">' + FORA + "Emitir</a>" +
  '<button class="acao" type="button" data-anexar aria-label="Anexar ' + cert + " de " + esc(emp) + '">Anexar</button></div></td></tr>').join("");

document.getElementById("certidoes-matriz").innerHTML = EMPRESAS.map(([emp, papel, certs], i) =>
  '<tr><th scope="row"><a href="#empresa">' + esc(emp) + '</a><span class="ct-papel">' + papel + "</span></th>" +
  certs.map((c, j) => "<td>" + (c === null ? '<span class="traco">—</span>'
    : '<a class="ct-cel" href="#" aria-label="' + NOMES[j] + ": " + c[0] + (c[1] ? ", " + c[1] : "") + ' (abre o PDF)"><span class="selo ' + c[2] + '">' + c[0] + "</span>" +
      (c[1] ? '<span class="ct-data">' + c[1] + "</span>" : "") + "</a>") + "</td>").join("") +
  '<td class="ct-c-acoes"><button class="acao" type="button" data-zip="' + i + '" aria-label="ZIP das certidões vigentes de ' + esc(emp) + '">ZIP das vigentes</button></td></tr>').join("");

/* o ZIP: a data vale para a empresa da linha; a janela abre junto do botao */
const pg = document.getElementById("pg-certidoes"), zip = document.getElementById("certidoes-zip");
let deQuem = null;
pg.addEventListener("click", ev => {
  if (ev.target.closest("a.ct-cel, .ct-acoes a")) ev.preventDefault();
  const b = ev.target.closest("[data-zip]");
  if (b) {
    const r = b.getBoundingClientRect(), base = pg.getBoundingClientRect();
    zip.hidden = false; deQuem = b;
    zip.style.top = (r.bottom - base.top + 8) + "px";
    zip.style.left = Math.max(0, Math.min(r.right - base.left - zip.offsetWidth, base.width - zip.offsetWidth)) + "px";
    zip.querySelector("input").focus();
    return;
  }
  if (ev.target.closest("[data-fecha]")) { zip.hidden = true; deQuem?.focus(); return; }
  if (ev.target.closest("[data-anexar], #certidoes-anexar")) document.getElementById("certidoes-arquivo").click();
});
document.addEventListener("mousedown", ev => { if (!zip.hidden && !ev.target.closest("#certidoes-zip, [data-zip]")) zip.hidden = true; });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !zip.hidden) { zip.hidden = true; deQuem?.focus(); } });

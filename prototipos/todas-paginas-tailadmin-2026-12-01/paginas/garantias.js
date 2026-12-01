/* Garantias: a garantia de cada obra ativa cobre a execucao? Um bloco por orgao, o maior primeiro; oito obras por bloco
   e o resto a um clique. Dado ficticio; hoje = 01/12/2026. */
const POR_GRUPO = 8;
const OK = (n, ap, ate) => [n, ap, [ate, "bom"], ["sim", "bom"], ["registrado", "bom"]];
const ORGAOS = [
  ["SINFRA", [
    ["082/2025 · Rodovia MT-388", "0457.21.0001", ["03/12/2026", "alerta"], ["não, até 03/12/2026", "alerta"], ["registrado", "bom"]],
    ["019/2026 · Terminal BRT CPA", null, ["sem registro", "ruim"], ["sem registro", "ruim"], ["sem registro", "ruim"]],
    ["090/2025 · Ponte sobre o Rio Teles Pires", "0457.21.0120", ["18/08/2027", "bom"], ["sim", "bom"], ["sem registro", "ruim"]],
    OK("031/2026 · Terminal BRT Várzea Grande", "0457.21.0144", "30/06/2027"),
    OK("066/2025 · Rodovia MT-130", "0457.21.0092", "15/09/2027"),
    OK("071/2025 · Rodovia MT-251", "0457.21.0101", "20/04/2027"),
    OK("102/2025 · Rodovia MT-010", "0457.21.0133", "10/10/2027"),
    OK("012/2026 · Rodovia MT-320", "0457.21.0150", "05/12/2027"),
    OK("025/2026 · Rodovia MT-208", "0457.21.0161", "28/02/2028"),
  ]],
  ["DNIT", [
    ["114/2024 · Ponte sobre o Rio Cuiabá", "0982.11.0033", ["Último registro: 10/05/2026", "neutro"], ["—", "neutro"], ["registrado", "bom"]],
    OK("120/2024 · Rodovia BR-163", "0982.11.0041", "31/07/2027"),
  ]],
  ["SEDUC", [OK("059/2025 · Escola Estadual de Tangará", "0311.05.0007", "12/03/2027")]],
  ["SES", [["047/2025 · Hospital Regional de Sinop", "0311.05.0002", ["Último registro: 29/11/2026", "neutro"], ["—", "neutro"], ["registrado", "bom"]]]],
];
const tudo = new Set();
const nomeObra = o => { const i = o.indexOf(" · "); return '<span class="gr-n">' + esc(o.slice(0, i)) + "</span> · " + esc(o.slice(i + 3)); };
const selo = ([v, tom]) => '<span class="selo ' + tom + '">' + esc(v) + "</span>";
function desenhar() {
  document.getElementById("garantias-orgaos").innerHTML = ORGAOS.map(([orgao, obras], g) => {
    const vistas = tudo.has(g) ? obras : obras.slice(0, POR_GRUPO), resto = obras.length - POR_GRUPO;
    return '<section class="gr-caixa" aria-labelledby="garantias-o-' + g + '"><div class="gr-barra"><h3 id="garantias-o-' + g + '">' + orgao +
      '<span class="gr-conta">' + obras.length + (obras.length === 1 ? " obra" : " obras") + "</span></h3>" +
      (resto > 0 ? '<button type="button" class="gr-mais" data-grupo="' + g + '">' + (tudo.has(g) ? "Mostrar menos" : "+" + resto + (resto === 1 ? " obra" : " obras")) + "</button>" : "") +
      '</div><div class="gr-rolagem"><table class="gr-tabela"><caption class="so-leitor">Garantias de ' + orgao + "</caption>" +
      '<colgroup><col><col class="gr-c-ap"><col class="gr-c-val"><col class="gr-c-cob"><col class="gr-c-cno"></colgroup><thead><tr><th scope="col">Obra</th><th scope="col">Apólice</th><th scope="col">Válida até</th><th scope="col">Cobre a execução</th><th scope="col">CNO</th></tr></thead><tbody>' +
      vistas.map(([obra, ap, val, cob, cno]) => '<tr><th scope="row"><a href="#obra">' + nomeObra(obra) + "</a></th>" +
        "<td>" + (ap ? '<span class="gr-num">' + ap + "</span>" : selo(["sem registro", "ruim"])) + "</td><td>" + selo(val) + "</td><td>" + selo(cob) + "</td><td>" + selo(cno) + "</td></tr>").join("") +
      "</tbody></table></div></section>";
  }).join("");
}
document.getElementById("garantias-orgaos").addEventListener("click", ev => {
  const b = ev.target.closest("[data-grupo]"); if (!b) return;
  const g = +b.dataset.grupo; if (tudo.has(g)) tudo.delete(g); else tudo.add(g);
  desenhar(); document.querySelector('#pg-garantias [data-grupo="' + g + '"]').focus();
});
desenhar();

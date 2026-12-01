/* Regularidade mensal: de quem falta a folha do DP, nos seis ultimos meses. Dado ficticio; hoje = 01/12/2026. */
const MESES = [["jun/26", "junho de 2026"], ["jul/26", "julho de 2026"], ["ago/26", "agosto de 2026"], ["set/26", "setembro de 2026"], ["out/26", "outubro de 2026"], ["nov/26", "novembro de 2026"]];
const TEXTO = { a: "anexada", g: "aguardando o DP", f: "faltando", s: "sem registro" };
const CLASSE = { a: "anexada", g: "aguardando", f: "faltando" };
/* a = anexada (abre o PDF), g = aguardando o DP, f = faltando, s = mes antes do primeiro PDF da empresa */
const EMPRESAS = [
  ["Lotufo Engenharia", "própria", "aaaaag", "outubro, 08/11"],
  ["Consórcio Via Leste", "consórcio", "aaaafg", "setembro, 09/10"],
  ["Construtora Parceira", "consorciada", "saaafg", "setembro, 14/10"],
];
document.getElementById("regularidade-cabeca").innerHTML = '<th scope="col">Empresa</th>' + MESES.map(([c]) => '<th scope="col" class="rg-mes">' + c + "</th>").join("") + '<th scope="col">Última</th>';
document.getElementById("regularidade-linhas").innerHTML = EMPRESAS.map(([nome, papel, estados, ultima]) =>
  '<tr><th scope="row"><a href="#empresa?aba=regularidade">' + esc(nome) + '</a><span class="rg-papel">' + papel + "</span></th>" +
  [...estados].map((e, i) => {
    const rot = MESES[i][1] + ": " + TEXTO[e];
    if (e === "s") return '<td class="rg-mes"><span class="rg-traco" role="img" aria-label="' + rot + '">—</span></td>';
    const ico = '<span class="rg-ico rg-ico--' + CLASSE[e] + '" role="img" aria-label="' + rot + '"></span>';
    return '<td class="rg-mes">' + (e === "a" ? '<a class="rg-pdf" href="#" title="Abrir o PDF">' + ico + "</a>" : ico) + "</td>";
  }).join("") +
  '<td class="rg-ultima">' + ultima + "</td></tr>").join("");
document.getElementById("pg-regularidade").addEventListener("click", ev => { if (ev.target.closest("a.rg-pdf")) ev.preventDefault(); });

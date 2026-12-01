/* Fontes (LicitacoesFontes.tsx): o radar leu tudo hoje? A situacao de cada fonte na ultima leitura, os alertas do dia
   por regra e a conferencia "e' o mesmo / e' outro". Referencia: API Keys. Dado ficticio; hoje e' 01/12/2026. */
const SV = {
  ext: '<svg class="fon-ext" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667L7.333 8.667M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>',
};
const SITUACAO = { feito: ["bom", "Lida"], breve: ["alerta", "Aguardando"], critico: ["ruim", "Com problema"] };
const SELO = { critico: "ruim", breve: "alerta" };
/* [nome, situacao, lidos, hora, observacao] */
const FONTES = [
  ["PNCP", "feito", 1284, "07:12"], ["Agregador", "feito", 2310, "07:20"], ["Compras.gov.br", "feito", 412, "07:14"], ["Portal da SINFRA-MT", "feito", 38, "07:15"],
  ["Diário Oficial de MT", "feito", 96, "07:16"], ["Diário Oficial da União", "feito", 154, "07:18"], ["Diário Oficial de Contas (TCE-MT)", "feito", 71, "07:19"],
  ["Diário Oficial dos Municípios (AMM)", "critico", null, "07:21", "Página fora do ar: tempo esgotado"],
  ["Prefeitura de Cuiabá", "feito", 12, "07:22"], ["Prefeitura de Várzea Grande", "feito", 7, "07:23"], ["Prefeitura de Rondonópolis", "feito", 9, "07:24"],
  ["Prefeitura de Sinop", "feito", 6, "07:25"], ["Prefeitura de Sorriso", "feito", 4, "07:26"], ["Prefeitura de Lucas do Rio Verde", "feito", 3, "07:27"],
  ["DNIT – editais", "feito", 22, "07:28"], ["SEDUC-MT", "feito", 5, "07:29"], ["Licitações-e", "breve", null, null, "Robô aguarda a janela das 12:00"],
  ["BNC Compras", "feito", 58, "07:31"],
];
/* licitacao: [orgao, edital, objeto, valor, sessao, dias, situacao] */
const ALERTAS = [
  ["Grande vulto em MT", [
    ["DNIT", "RDC 0204/2026", "Adequação de capacidade da BR-364/MT, segmento Rondonópolis – Cuiabá, lote 2", "R$ 148.900.000,00", "22/12 10:00", "em 15 dias úteis", "breve"],
    ["SINFRA-MT", "CC 052/2026", "Pavimentação da MT-417, trecho Juína – Castanheira", "R$ 58.700.000,00", "07/01/2027 09:00", "em 24 dias úteis", null]]],
  ["Órgãos de interesse", [
    ["SINFRA-MT", "CC 051/2026", "Construção de ponte de concreto sobre o rio Teles Pires na MT-320", "R$ 32.480.115,62", "18/12 09:00", "em 13 dias úteis", "breve"],
    ["Prefeitura de Cuiabá", "CC 011/2026", "Drenagem de águas pluviais no bairro Pedra 90", "R$ 9.410.200,00", "10/12 09:00", "em 7 dias úteis", "breve"],
    ["SEDUC-MT", "CC 035/2026", "Construção de quadra coberta em escola de Tangará da Serra", "R$ 1.960.000,00", "11/12 09:00", "em 8 dias úteis", "breve"]]],
];
const PARES = [
  ["Mesmo objeto e valor, editais diferentes",
    ["SINFRA-MT", "CC 051/2026", "Construção de ponte de concreto sobre o rio Teles Pires na MT-320", "R$ 32.480.115,62", "18/12 09:00", "em 13 dias úteis", "breve"],
    ["SINFRA-MT", "CC 51/2026", "Ponte de concreto sobre o rio Teles Pires, rodovia MT-320", "R$ 32.480.115,62", "18/12 09:00", "em 13 dias úteis", "breve"]],
  ["Mesmo edital, valores diferentes",
    ["DNIT", "PE 0312/2026", "Manutenção rodoviária (conservação) da BR-163/MT, do km 507 ao km 651", "R$ 41.302.554,80", "17/12 10:00", "em 12 dias úteis", "breve"],
    ["DNIT", "PE 312/2026", "Conservação rodoviária da BR-163/MT", "R$ 41.302.554,00", "17/12 10:00", "em 12 dias úteis", "breve"]],
];
const RESPONDIDOS = [
  ["É outro", "Administrador · 30/11/2026 16:05",
    ["Prefeitura de Sinop", "CC 018/2026", "Pavimentação e drenagem de vias urbanas no bairro Jardim Botânico", "R$ 9.870.412,33", "15/12 14:00", "em 10 dias úteis", "breve"],
    ["Prefeitura de Sinop", "CC 019/2026", "Pavimentação de vias urbanas no bairro Jardim Primaveras", "R$ 6.410.000,00", "16/12 14:00", "em 11 dias úteis", "breve"]],
];

const lic = ([o, e, ob]) => '<a class="fon-lic" href="#" target="_blank" rel="noopener">' + esc(o) + ' · <span class="fon-lic__fim">' + esc(e) + SV.ext +
  '</span><span class="so-leitor"> (abre em outra aba)</span></a><span class="fon-objeto">' + esc(ob) + "</span>";
const sessao = l => '<span class="fon-data">' + l[4] + "</span>" + (l[6] ? '<span class="selo ' + SELO[l[6]] + '">' + l[5] + "</span>" : '<span class="fon-sub">' + l[5] + "</span>");
const lado = (l, rot) => '<td data-rotulo="' + rot + '">' + lic(l) + '<span class="fon-lado">' + '<span class="fon-valor">' + l[3] + "</span>" + sessao(l) + "</span></td>";
const nomePar = (a, b) => esc(a[0] + " · " + a[1] + " e " + b[0] + " · " + b[1]);

document.getElementById("fontes-n-fontes").textContent = FONTES.length;
document.getElementById("fontes-fontes").innerHTML = FONTES.map(([n, s, lidos, hora, obs]) =>
  '<tr><th scope="row">' + esc(n) + '</th><td><span class="selo ' + SITUACAO[s][0] + '">' + SITUACAO[s][1] + "</span></td>" +
  '<td class="fon-n">' + (lidos === null ? '<span class="fon-traco">—</span>' : lidos.toLocaleString("pt-BR")) + "</td>" +
  '<td class="fon-num">' + (hora || '<span class="fon-traco">—</span>') + "</td><td>" + (obs ? esc(obs) : '<span class="fon-traco">—</span>') + "</td></tr>").join("");

document.getElementById("fontes-n-alertas").textContent = ALERTAS.reduce((t, [, ls]) => t + ls.length, 0);
document.getElementById("fontes-alertas").insertAdjacentHTML("beforeend", ALERTAS.map(([regra, ls]) =>
  '<tbody><tr class="fon-grupo"><th scope="rowgroup" colspan="3"><span class="fon-grupo__nome">' + esc(regra) + '</span><span class="fon-conta">' + ls.length + "</span></th></tr>" +
  ls.map(l => '<tr><th scope="row">' + lic(l) + '</th><td class="fon-valor">' + l[3] + "</td><td>" + sessao(l) + "</td></tr>").join("") + "</tbody>").join(""));

document.getElementById("fontes-n-pares").textContent = PARES.length;
document.getElementById("fontes-pares").innerHTML = PARES.map(([motivo, a, b]) =>
  '<tr><th scope="row" class="fon-motivo">' + esc(motivo) + "</th>" + lado(a, "Um registro") + lado(b, "Outro registro") +
  '<td class="fon-decisao"><div class="fon-acoes"><button class="acao" type="button" aria-label="É o mesmo: ' + nomePar(a, b) + '">É o mesmo</button>' +
  '<button class="acao" type="button" aria-label="É outro: ' + nomePar(a, b) + '">É outro</button></div></td></tr>').join("");
document.getElementById("fontes-n-resp").textContent = RESPONDIDOS.length;
document.getElementById("fontes-resp").innerHTML = RESPONDIDOS.map(([resp, quem, a, b]) =>
  '<tr><th scope="row" class="fon-motivo"><span class="fon-selo">' + resp + '</span><span class="fon-sub">' + esc(quem) + "</span></th>" + lado(a, "Um registro") + lado(b, "Outro registro") +
  '<td class="fon-decisao"><div class="fon-acoes"><button class="acao" type="button" aria-label="Refazer: ' + nomePar(a, b) + '">Refazer</button></div></td></tr>').join("");

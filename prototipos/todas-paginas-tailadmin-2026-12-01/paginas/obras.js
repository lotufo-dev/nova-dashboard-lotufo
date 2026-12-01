/* Obras: dado ficticio, na cota da Lotufo. `and`: a leitura do andamento (l = devagar | atencao | adiantada, pct do
   necessario, ritmo e necessario por mes) ou o motivo de estar fora da regua (fora). `mm`: o medido em outubro e o
   de setembro. `farol`: verde | atencao | acao | vermelho, com o primeiro motivo. */
const OBRAS = [
  { n: "082/2025", nome: "Rodovia MT-388", c: "SINFRA", vig: 48320115.40, med: 21904330.10, rec: 1284650.40, fim: "31/03/2027", vigencia: "30/06/2027",
    and: { l: "devagar", pct: 46, ritmo: 1210000, nec: 2630000 }, mm: [1284650.40, 1567210.00], farol: "acao", motivo: "Prorrogação pedida sem instrumento há 41 dias", empreita: "Consórcio (40%)" },
  { n: "041/2024", nome: "Ponte sobre o Rio Cuiabá", c: "SINFRA", vig: 31870400.00, med: 27115902.35, rec: 0, fim: "15/02/2027", vigencia: "15/05/2027",
    and: { l: "adiantada", pct: 118, ritmo: 640000, nec: 542000 }, mm: [612400.00, 540100.00], farol: "verde", empreita: "Empreitada global" },
  { n: "117/2025", nome: "Rodovia MT-130", c: "SINFRA", vig: 62104880.90, med: 9420115.72, rec: 2310400.15, fim: "30/11/2027", vigencia: "28/02/2028",
    and: { l: "atencao", pct: 88, ritmo: 3880000, nec: 4410000 }, mm: [2310400.15, 1980000.00], farol: "verde", empreita: "Empreitada global" },
  { n: "009/2026", nome: "Terminal BRT Porto", c: "SINFRA", vig: 18540000.00, med: 3102774.80, rec: 845300.00, fim: "20/09/2027", vigencia: "20/12/2027",
    and: { l: "devagar", pct: 52, ritmo: 680000, nec: 1310000 }, mm: [845300.00, 0], farol: "atencao", motivo: "Certidão estadual vence em 9 dias", empreita: "Empreitada global" },
  { n: "12/2024", nome: "Rodovia BR-163 lote 2", c: "DNIT", vig: 94210560.00, med: 71880430.44, rec: 3912000.00, fim: "31/12/2026", vigencia: "31/03/2027",
    and: { fora: "Prazo no fim · prorrogação pedida" }, mm: [3912000.00, 4400120.00], farol: "vermelho", motivo: "Execução vence em 30 dias sem aditivo", empreita: "Empreitada global" },
  { n: "31/2025", nome: "Rodovia BR-070", c: "DNIT", vig: 57900000.00, med: 12340880.00, rec: null, fim: "30/06/2028", vigencia: "30/09/2028",
    and: { l: "adiantada", pct: 104, ritmo: 1650000, nec: 1590000 }, mm: [1104300.00, 1250000.00], farol: "verde", empreita: "Empreitada global" },
  { n: "054/2025", nome: "Escola Parque Cuiabá", c: "Prefeitura de Cuiabá", vig: 8940220.10, med: 4612008.93, rec: 412900.00, fim: "28/02/2027", vigencia: "31/05/2027",
    and: { fora: "Sem medição desde 08/2026" }, mm: [0, 388000.00], farol: "acao", motivo: "Medição de setembro sem protocolo", empreita: "Empreitada global" },
  { n: "077/2025", nome: "Drenagem Av. Fernando Corrêa", c: "Prefeitura de Cuiabá", vig: 12450000.00, med: 6020115.00, rec: 0, fim: null, vigencia: "31/01/2027",
    and: null, mm: [0, 0], farol: "atencao", motivo: "Paralisada desde 12/08/2026", empreita: "Empreitada global", paralisada: true },
  { n: "023/2025", nome: "Hospital Regional de Sinop", c: "SES-MT", vig: 71300000.00, med: 18904660.25, rec: 2640000.00, fim: "31/05/2028", vigencia: "31/08/2028",
    and: { l: "devagar", pct: 61, ritmo: 1640000, nec: 2690000 }, mm: [2640000.00, 2120000.00], farol: "verde", empreita: "Empreitada global" },
];
const ENCERRADAS = [
  { n: "088/2022", nome: "Rodovia MT-251", c: "SINFRA", vig: 22180000.00, med: 22180000.00, rec: 0, fim: "30/04/2026", and: null, encerrada: true },
  { n: "19/2021", nome: "Rodovia BR-364", c: "DNIT", vig: 40250000.00, med: 39874120.60, rec: 0, fim: "31/01/2026", and: null, encerrada: true },
];
const PRAZO_PAGAMENTO = { SINFRA: 38, DNIT: 24, "Prefeitura de Cuiabá": 61, "SES-MT": null };
const REAJUSTES = [["082/2025", "Rodovia MT-388", 4, 1842300.55], ["117/2025", "Rodovia MT-130", 2, 610420.10], ["12/2024", "Rodovia BR-163 lote 2", 3, 2290880.00]];

const soma = (l, f) => l.reduce((t, o) => t + (f(o) ?? 0), 0);
const piso = (a, b) => (b > 0 ? Math.floor((a / b) * 100) : null);
const pctTxt = (p, casas = 0) => p.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas }) + "%";
const traco = '<span class="traco">—</span>';
const nomeHtml = o => '<span class="obra__n">' + esc(o.n) + "</span> · " + esc(o.nome);
const curtos = v => "R$ " + (v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " mi";
const SOBE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5l3.5 4h-7z"/></svg>';
const DESCE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 9.5l-3.5-4h7z"/></svg>';

/* a variacao do medido do mes contra setembro: o selo com a seta e o percentual */
function variacao(atual, ref) {
  if (!ref) return "";
  const p = (atual - ref) / ref * 100, sobe = p >= 0;
  return '<span class="selo ' + (sobe ? "bom" : "ruim") + '">' + (sobe ? SOBE : DESCE) + pctTxt(Math.abs(p), 1) + '</span><span class="sobre">sobre set</span>';
}
const executado = p => '<span class="exec"><span class="exec__trilho"><span style="width:' + Math.min(100, p ?? 0) + '%"></span></span><span class="exec__pct">' + (p === null ? "—" : p + "%") + "</span></span>";
const PALAVRA = { devagar: ["Devagar", "ruim"], atencao: ["Atenção", "alerta"], adiantada: ["Adiantada", "bom"] };
/* o ritmo contra o necessario: o trilho vai a 130% do necessario e o risco marca o necessario */
function andamento(a, detalhe = "percentual") {
  if (!a) return traco;
  if (a.fora) return '<span class="and and--fora">' + esc(a.fora) + "</span>";
  const [palavra, tom] = PALAVRA[a.l];
  const texto = detalhe === "palavra" ? "" : detalhe === "valores" ? " · " + a.pct + "% do necessário" : " · mede " + a.pct + "% do necessário";
  return '<span class="and and--' + tom + '"><span class="and__trilho" aria-hidden="true"><span class="and__barra" style="width:' + Math.min(100, a.pct * 100 / 130) + '%"></span>' +
    '<span class="and__nec"></span></span><span class="and__texto"><span class="and__palavra">' + palavra + "</span>" + texto + "</span>" +
    (detalhe === "valores" ? '<span class="and__valores">' + curtos(a.ritmo) + "/mês de " + curtos(a.nec) + "</span>" : "") + "</span>";
}
const FAROL = { verde: ["Em dia", ""], atencao: ["Atenção", "alerta"], acao: ["Ação", "ruim"], vermelho: ["Crítico", "ruim"] };
function situacao(o) {
  if (o.farol === "verde") return "";
  const [rot, tom] = FAROL[o.farol];
  return '<span class="situ"><span class="selo ' + tom + '">' + rot + '</span><span class="situ__motivo">' + esc(o.motivo) + "</span></span>";
}
const aReceber = v => (v === null || v === undefined ? traco : '<span class="' + (v > 0 ? "em-aberto" : "") + '">' + brl(v) + "</span>");

/* ------------------------------------------------------------ numeros do alto (mudam com a vista) */
function numerosHtml(itens) {
  return itens.map(([rot, valor, apoio]) => '<div><dt>' + rot + '</dt><dd class="nums__v">' + valor + "</dd>" + (apoio ? '<dd class="nums__apoio">' + apoio + "</dd>" : "") + "</div>").join("");
}
function resumo(l) {
  const vig = soma(l, o => o.vig), med = soma(l, o => o.med);
  const comLeitura = l.filter(o => o.and && o.and.l), devagar = comLeitura.filter(o => o.and.l === "devagar").length;
  const semLeitura = l.filter(o => o.and && o.and.fora).length;
  return { vig, med, saldo: vig - med, rec: soma(l, o => o.rec), mm: soma(l, o => o.mm?.[0]), ref: soma(l, o => o.mm?.[1]), comLeitura: comLeitura.length, devagar, semLeitura,
    paralisadas: l.filter(o => o.paralisada).length, criticos: l.filter(o => o.farol === "vermelho").length };
}
const CARTEIRA = resumo(OBRAS);
function numerosDaCarteira() {
  const r = CARTEIRA;
  return [["Contratado", brl(r.vig)], ["Medido (" + piso(r.med, r.vig) + "%)", brl(r.med)], ["Medido em outubro", brl(r.mm), variacao(r.mm, r.ref)],
    ["A receber", '<span class="em-aberto">' + brl(r.rec) + "</span>"],
    ["Andamento", r.devagar + " de " + r.comLeitura, '<span class="selo ruim">obras devagar</span><span class="sobre">' + r.semLeitura + " sem leitura</span>"]];
}
function numerosDaLista(l) {
  const r = resumo(l);
  return [["Contratado", brl(r.vig)], ["Medido (" + piso(r.med, r.vig) + "%)", brl(r.med)], ["Saldo a executar", brl(r.saldo)],
    ["A receber", '<span class="em-aberto">' + brl(r.rec) + "</span>"], ["Medido em 2026", brl(118430226.71)]];
}

/* ------------------------------------------------------------ Por contratante */
function porContratante(l) {
  const g = new Map();
  l.forEach(o => { if (!g.has(o.c)) g.set(o.c, []); g.get(o.c).push(o); });
  return [...g.entries()].map(([c, obras]) => ({ c, obras })).sort((a, b) => soma(b.obras, o => o.vig) - soma(a.obras, o => o.vig));
}
function etiquetas(r) {
  const e = [];
  if (r.paralisadas) e.push('<span class="selo neutro">' + r.paralisadas + (r.paralisadas === 1 ? " paralisada" : " paralisadas") + "</span>");
  if (r.criticos) e.push('<span class="selo ruim">' + r.criticos + (r.criticos === 1 ? " aviso crítico" : " avisos críticos") + "</span>");
  return e.length ? '<ul class="etiquetas" aria-label="O que pede atenção">' + e.map(x => "<li>" + x + "</li>").join("") + "</ul>" : '<p class="em-dia">Em dia</p>';
}
document.getElementById("obras-blocos").innerHTML = porContratante(OBRAS).map(({ c, obras }) => {
  const r = resumo(obras);
  const prazo = PRAZO_PAGAMENTO[c];
  return '<li class="cartao bloco-c"><div class="bloco-c__cab"><div class="bloco-c__nome"><h2><a href="#contratante">' + esc(c) + '</a></h2><span class="bloco-c__n">' +
    obras.length + (obras.length === 1 ? " obra" : " obras") + "</span></div>" + etiquetas(r) + "</div>" +
    '<dl class="fatos-c">' +
    "<div><dt>Contratado</dt><dd>" + brl(r.vig) + '<span class="apoio">' + pctTxt(r.vig / CARTEIRA.vig * 100, 1) + " da carteira</span></dd></div>" +
    "<div><dt>Executado</dt><dd>" + executado(piso(r.med, r.vig)) + "</dd></div>" +
    '<div><dt>Medido em outubro</dt><dd><span class="com-selo">' + (r.mm > 0 ? brl(r.mm) : "—") + variacao(r.mm, r.ref) + "</span></dd></div>" +
    "<div><dt>A receber</dt><dd>" + aReceber(r.rec) + "</dd></div>" +
    "<div><dt>Prazo de pagamento</dt><dd>" + (prazo === null || prazo === undefined ? "—" : prazo + " dias") + "</dd></div>" +
    "</dl></li>";
}).join("");

/* ------------------------------------------------------------ Todas as obras */
document.getElementById("obras-lupa").innerHTML = ico("busca");
document.getElementById("obras-reaj").innerHTML = REAJUSTES.map(([n, nome, comp, v]) =>
  '<tr><td class="forte"><a class="obra" href="#obra"><span class="obra__n">' + n + "</span> · " + esc(nome) + '</a></td><td class="dir">' + comp + '</td><td class="dir">' + brl(v) + "</td></tr>").join("");
document.getElementById("obras-reaj-total").textContent = brl(soma(REAJUSTES, x => x[3]));
const est = { busca: "", comEncerradas: false, farol: "todas" };
function linhaObra(o) {
  const sub = o.encerrada ? "encerrada" : o.fim ? "execução até " + o.fim : o.paralisada ? "paralisada" : "";
  return '<tr><td><a class="obra" href="#obra">' + nomeHtml(o) + "</a>" + (sub ? '<span class="apoio">' + sub + "</span>" : "") + (o.encerrada ? "" : situacao(o)) + "</td>" +
    '<td class="num dir">' + brl(o.vig) + '</td><td class="num dir">' + brl(o.med) + '</td><td class="num dir">' + brl(o.vig - o.med) + "</td>" +
    "<td>" + executado(piso(o.med, o.vig)) + "</td><td>" + andamento(o.and) + '</td><td class="num dir">' + aReceber(o.rec) + "</td></tr>";
}
function desenharTodas() {
  const todas = OBRAS.concat(est.comEncerradas ? ENCERRADAS : []);
  const q = est.busca.trim().toLowerCase();
  const l = todas.filter(o => !q || (o.n + " " + o.nome + " " + o.c).toLowerCase().includes(q));
  document.getElementById("obras-todas").innerHTML = l.length === 0 ? '<tr><td colspan="7" class="vazio">Nenhuma obra.</td></tr>' :
    porContratante(l).map(({ c, obras }) => {
      const r = resumo(obras);
      return '<tr class="grp"><th scope="rowgroup"><a href="#contratante">' + esc(c) + '</a><span class="grp__n">' + obras.length + (obras.length === 1 ? " obra" : " obras") + "</span></th>" +
        '<td class="num dir">' + brl(r.vig) + '</td><td class="num dir">' + brl(r.med) + '</td><td class="num dir">' + brl(r.saldo) + "</td><td>" + executado(piso(r.med, r.vig)) +
        '</td><td></td><td class="num dir">' + brl(r.rec) + "</td></tr>" + obras.map(linhaObra).join("");
    }).join("");
  document.getElementById("obras-mostrando").textContent = "Mostrando " + l.length + " de " + (OBRAS.length + ENCERRADAS.length) + " obras";
  document.getElementById("obras-ver-todas").textContent = est.comEncerradas ? "Só em andamento" : "Ver todas";
  if (vista === "todas") document.getElementById("obras-numeros").innerHTML = numerosHtml(numerosDaLista(l));
}
document.getElementById("obras-busca").addEventListener("input", ev => { est.busca = ev.target.value; desenharTodas(); });
document.getElementById("obras-ver-todas").addEventListener("click", () => { est.comEncerradas = !est.comEncerradas; desenharTodas(); });

/* ------------------------------------------------------------ Andamento */
const comPrazo = OBRAS.filter(o => o.and);
const ordem = o => (o.and.l ? o.and.pct : 1000);
document.getElementById("obras-andamento").innerHTML = [...comPrazo].sort((a, b) => ordem(a) - ordem(b)).map(o =>
  '<tr><td><a class="obra" href="#obra">' + nomeHtml(o) + '</a><span class="apoio">' + esc(o.c) + "</span></td>" +
  '<td class="num dir">' + (o.and.l ? o.and.pct + "%" : traco) + "</td><td>" + andamento(o.and, "palavra") + "</td>" +
  '<td class="num dir">' + (o.and.l ? brl(o.and.ritmo) : traco) + '</td><td class="num dir">' + (o.and.l ? brl(o.and.nec) : traco) + '</td><td class="num">' + (o.fim ?? "—") + "</td></tr>").join("");

/* ------------------------------------------------------------ QDOP */
const FILTROS = [["todas", "Todas"], ["problema", "Com problema"], ["vermelho", "Crítico"], ["acao", "Ação"], ["atencao", "Atenção"], ["verde", "Em dia"]];
const noFiltro = (o, f) => f === "todas" || (f === "problema" ? o.farol !== "verde" : o.farol === f);
const PESO = { vermelho: 0, acao: 1, atencao: 2, verde: 3 };
function desenharQdop() {
  document.getElementById("obras-farois").innerHTML = FILTROS.map(([id, rot]) => '<button type="button" data-farol="' + id + '" aria-pressed="' + (est.farol === id) + '">' + rot +
    '<span class="conta">' + OBRAS.filter(o => noFiltro(o, id)).length + "</span></button>").join("");
  const l = OBRAS.filter(o => noFiltro(o, est.farol)).sort((a, b) => PESO[a.farol] - PESO[b.farol]);
  document.getElementById("obras-qdop").innerHTML = l.length === 0 ? '<tr><td colspan="6" class="vazio">Nenhuma obra neste farol.</td></tr>' : l.map(o => {
    const [rot, tom] = FAROL[o.farol];
    return '<tr><td><a class="obra" href="#obra">' + nomeHtml(o) + '</a><span class="apoio">' + esc(o.empreita) + " · " + (o.paralisada ? "Paralisada" : "Em andamento") + "</span></td>" +
      '<td class="num dir">' + brl(o.vig) + '</td><td class="num dir">' + brl(o.med) + '</td><td class="num dir">' + brl(o.vig - o.med) + "</td>" +
      '<td class="num">' + (o.fim ?? "—") + '<span class="apoio">vigência ' + o.vigencia + "</span></td>" +
      "<td>" + (o.farol === "verde" ? "Em dia" : '<span class="selo ' + tom + '">' + rot + '</span><span class="apoio">' + esc(o.motivo) + "</span>") + "</td></tr>";
  }).join("");
  document.getElementById("obras-qdop-total").innerHTML = '<tr><th scope="row">Total</th><td class="num dir">' + brl(soma(l, o => o.vig)) + '</td><td class="num dir">' + brl(soma(l, o => o.med)) +
    '</td><td class="num dir">' + brl(soma(l, o => o.vig - o.med)) + '</td><td colspan="2"></td></tr>';
}
document.getElementById("obras-farois").addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) { est.farol = b.dataset.farol; desenharQdop(); } });

/* ------------------------------------------------------------ vistas */
let vista = "contratantes";
function abrirVista(v) {
  vista = v;
  document.querySelectorAll("#obras-vistas button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.vista === v)));
  ["contratantes", "todas", "andamento", "qdop"].forEach(id => { document.getElementById("obras-v-" + id).hidden = id !== v; });
  document.querySelector("#pg-obras .nums-cartao").hidden = v === "qdop";
  if (v === "todas") desenharTodas();
  else document.getElementById("obras-numeros").innerHTML = numerosHtml(numerosDaCarteira());
}
document.getElementById("obras-vistas").addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) abrirVista(b.dataset.vista); });
document.querySelectorAll("#pg-obras [data-vista-ir]").forEach(a => a.addEventListener("click", ev => { ev.preventDefault(); abrirVista(a.dataset.vistaIr); }));
desenharTodas(); desenharQdop(); abrirVista("contratantes");
/* a captura abre uma vista pelo endereco: #obras?vista=todas */
AO_ABRIR["obras"] = () => { const m = /vista=(\w+)/.exec(location.hash); if (m) abrirVista(m[1]); };

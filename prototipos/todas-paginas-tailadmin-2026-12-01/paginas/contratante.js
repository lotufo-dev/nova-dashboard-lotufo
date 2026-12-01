/* A pagina de um contratante (SINFRA), dado ficticio na cota da Lotufo: os mesmos numeros da lista de Obras. */
const OBRAS = [
  { n: "082/2025", nome: "Rodovia MT-388", vig: 48320115.40, med: 21904330.10, rec: 1284650.40, fim: "31/03/2027", mm: [1284650.40, 1567210.00],
    and: { l: "devagar", pct: 46, ritmo: 1210000, nec: 2630000 }, farol: "acao", motivo: "Prorrogação pedida sem instrumento há 41 dias" },
  { n: "041/2024", nome: "Ponte sobre o Rio Cuiabá", vig: 31870400.00, med: 27115902.35, rec: 0, fim: "15/02/2027", mm: [612400.00, 540100.00],
    and: { l: "adiantada", pct: 118, ritmo: 640000, nec: 542000 }, farol: "verde" },
  { n: "117/2025", nome: "Rodovia MT-130", vig: 62104880.90, med: 9420115.72, rec: 2310400.15, fim: "30/11/2027", mm: [2310400.15, 1980000.00],
    and: { l: "atencao", pct: 88, ritmo: 3880000, nec: 4410000 }, farol: "verde" },
  { n: "009/2026", nome: "Terminal BRT Porto", vig: 18540000.00, med: 3102774.80, rec: 845300.00, fim: "20/09/2027", mm: [845300.00, 0],
    and: { l: "devagar", pct: 52, ritmo: 680000, nec: 1310000 }, farol: "atencao", motivo: "Certidão estadual vence em 9 dias" },
];
const ENCERRADA = { n: "088/2022", nome: "Rodovia MT-251", vig: 22180000.00, med: 22180000.00, rec: 0, fim: null, mm: null, and: null, encerrada: true };
const CARTEIRA = 405636176.40;

const soma = (l, f) => l.reduce((t, o) => t + (f(o) ?? 0), 0);
const piso = (a, b) => (b > 0 ? Math.floor((a / b) * 100) : null);
const pct1 = p => p.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
const traco = '<span class="traco">—</span>';
const nomeHtml = o => '<span class="obra__n">' + esc(o.n) + "</span> · " + esc(o.nome);
const curtos = v => "R$ " + (v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " mi";
const SOBE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.5l3.5 4h-7z"/></svg>';
const DESCE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 9.5l-3.5-4h7z"/></svg>';
function variacao(atual, ref) {
  if (!ref) return "";
  const p = (atual - ref) / ref * 100, sobe = p >= 0;
  return '<span class="selo ' + (sobe ? "bom" : "ruim") + '" title="sobre setembro">' + (sobe ? SOBE : DESCE) + pct1(Math.abs(p)) + "</span>";
}
const executado = p => '<span class="exec"><span class="exec__trilho"><span style="width:' + Math.min(100, p ?? 0) + '%"></span></span><span class="exec__pct">' + (p === null ? "—" : p + "%") + "</span></span>";
const PALAVRA = { devagar: ["Devagar", "ruim"], atencao: ["Atenção", "alerta"], adiantada: ["Adiantada", "bom"] };
/* a peca Andamento com os valores (a tabela do contratante nao tem coluna para o ritmo e o necessario) */
function andamento(a) {
  if (!a) return traco;
  const [palavra, tom] = PALAVRA[a.l];
  return '<span class="and and--' + tom + '"><span class="and__trilho" aria-hidden="true"><span class="and__barra" style="width:' + Math.min(100, a.pct * 100 / 130) + '%"></span><span class="and__nec"></span></span>' +
    '<span class="and__texto"><span class="and__palavra">' + palavra + "</span> · " + a.pct + '% do necessário</span><span class="and__texto">' + curtos(a.ritmo) + "/mês de " + curtos(a.nec) + "</span></span>";
}
const FAROL = { atencao: ["Atenção", "alerta"], acao: ["Ação", "ruim"], vermelho: ["Crítico", "ruim"] };
function situacao(o) {
  if (o.encerrada) return "Encerrada";
  if (o.farol === "verde") return o.and?.l === "devagar" ? '<span class="situ"><span class="selo ruim">Devagar</span><span class="situ__motivo">mede ' + o.and.pct + "% do necessário</span></span>" : "Em dia";
  const [rot, tom] = FAROL[o.farol];
  return '<span class="situ"><span class="selo ' + tom + '">' + rot + '</span><span class="situ__motivo">' + esc(o.motivo) + "</span></span>";
}

/* o alto */
const vig = soma(OBRAS, o => o.vig), med = soma(OBRAS, o => o.med), mm = soma(OBRAS, o => o.mm[0]), ref = soma(OBRAS, o => o.mm[1]);
const FATOS = [
  ["Contratado", brl(vig) + '<span class="apoio">' + pct1(vig / CARTEIRA * 100) + " da carteira</span>"],
  ["Medido (" + piso(med, vig) + "%)", brl(med)],
  ["Medido em outubro", '<span class="com-selo">' + brl(mm) + variacao(mm, ref) + "</span>"],
  ["A receber", '<span class="em-aberto">' + brl(soma(OBRAS, o => o.rec)) + "</span>"],
  ["Prazo de pagamento", "38 dias"],
  ["Andamento", '2 de 4<span class="apoio">obras devagar</span>'],
];
document.getElementById("contratante-fatos").innerHTML = FATOS.map(([dt, dd]) => "<div><dt>" + dt + "</dt><dd>" + dd + "</dd></div>").join("");

/* aba Obras */
let comEncerradas = false;
function desenharObras() {
  const l = OBRAS.concat(comEncerradas ? [ENCERRADA] : []);
  document.getElementById("contratante-obras").innerHTML = l.map(o =>
    '<tr><td><a class="obra" href="#obra">' + nomeHtml(o) + "</a>" + (o.fim ? '<span class="apoio">execução até ' + o.fim + "</span>" : "") + "</td>" +
    "<td>" + executado(piso(o.med, o.vig)) + "</td><td>" + andamento(o.and) + "</td>" +
    '<td class="num dir">' + (o.mm ? '<span class="com-selo dir">' + (o.mm[0] > 0 ? brl(o.mm[0]) : "—") + variacao(o.mm[0], o.mm[1]) + "</span>" : traco) + "</td>" +
    '<td class="num dir">' + (o.rec > 0 ? '<span class="em-aberto">' + brl(o.rec) + "</span>" : brl(o.rec)) + "</td><td>" + situacao(o) + "</td></tr>").join("");
  document.getElementById("contratante-mostrando").textContent = "Mostrando " + l.length + " de 5 obras";
  document.getElementById("contratante-ver-todas").textContent = comEncerradas ? "Só em andamento" : "Ver todas";
}
document.getElementById("contratante-ver-todas").addEventListener("click", () => { comEncerradas = !comEncerradas; desenharObras(); });
desenharObras();

/* aba Medicoes: a fila da competencia em trabalho, pela vez de quem age */
const MEDICOES = [
  ["082/2025", "Rodovia MT-388", "12ª medição", 1, 5, 1284650.40, null, ["Enviada", "info"], "Abrir"],
  ["117/2025", "Rodovia MT-130", "8ª medição", 3, 5, 2310400.15, 2298120.40, ["Aprovada", "bom"], "Continuar"],
  ["117/2025", "Rodovia MT-130", "3ª medição de reajuste", 0, 5, 186330.20, null, ["Pendente", "alerta"], "Continuar"],
  ["009/2026", "Terminal BRT Porto", "2ª medição", 0, 5, null, null, ["Pendente", "alerta"], "Continuar"],
];
const passos = (feitos, total) => '<span class="passos" aria-label="' + feitos + " de " + total + ' passos">' +
  Array.from({ length: total }, (_, i) => "<i" + (i < feitos ? ' class="feito"' : i === feitos ? ' class="atual"' : "") + "></i>").join("") + "</span>";
document.getElementById("contratante-medicoes").innerHTML = MEDICOES.map(([n, nome, med, feitos, total, ped, apr, [sit, tom], acao]) =>
  '<tr><td><a class="obra" href="#obra"><span class="obra__n">' + n + "</span> · " + esc(nome) + '</a></td><td><a class="med" href="#medicao">' + med + "</a></td>" +
  "<td>" + passos(feitos, total) + '</td><td class="num dir">' + (ped === null ? traco : brl(ped)) + '</td><td class="num dir">' + (apr === null ? traco : brl(apr)) + "</td>" +
  '<td><span class="selo ' + tom + '">' + sit + '</span></td><td class="c-acao"><a class="acao' + (acao === "Continuar" ? " forte" : "") + '" href="#medicao">' + acao + "</a></td></tr>").join("");

/* aba A receber: nota a nota, pela data do protocolo */
const RECEBER = [
  ["082/2025", "Rodovia MT-388", "11ª medição · 09/2026", "NF 4.812", "02/10/2026", ["58 dias", "ruim"], 1284650.40],
  ["117/2025", "Rodovia MT-130", "7ª medição · 09/2026", "NF 4.820", "08/10/2026", ["52 dias", "alerta"], 1120400.15],
  ["117/2025", "Rodovia MT-130", "2ª medição de reajuste · 08/2026", "NF 4.791", "15/10/2026", ["45 dias", "alerta"], 1190000.00],
  ["009/2026", "Terminal BRT Porto", "1ª medição · 09/2026", "NF 4.833", "04/11/2026", ["26 dias", ""], 845300.00]
];
document.getElementById("contratante-receber").innerHTML = RECEBER.map(([n, nome, med, nota, prot, [parada, tom], v]) =>
  '<tr><td><a class="obra" href="#obra"><span class="obra__n">' + n + "</span> · " + esc(nome) + '</a><a class="apoio" href="#medicao">' + med + "</a></td>" +
  '<td class="num">' + nota + '</td><td class="num">' + prot + "</td><td>" + (tom ? '<span class="selo ' + tom + '">' + parada + "</span>" : parada) + "</td>" +
  '<td class="num dir em-aberto">' + (v > 0 ? brl(v) : traco) + "</td></tr>").join("");

/* aba Processos no SIGA */
const SIGA = [
  ["MT-PRO-2026/41873", "082/2025 · Rodovia MT-388", "Gerência de Medições", "Fiscal do contrato", ["12 dias", "alerta"], "24/11/2026 · Tramitação"],
  ["MT-PRO-2026/40112", "117/2025 · Rodovia MT-130", "Superintendência de Obras", "Superintendente", ["6 dias", ""], "25/11/2026 · Despacho"],
  ["MT-PRO-2026/39004", "009/2026 · Terminal BRT Porto", "Protocolo Geral", "—", ["2 dias", ""], "29/11/2026 · Abertura"],
];
document.getElementById("contratante-siga").innerHTML = SIGA.map(([proc, obra, setor, quem, [dias, tom], ult]) => {
  const [n, ...resto] = obra.split(" · ");
  return '<tr><td><span class="forte num">' + proc + '</span><a class="apoio" href="#obra">' + n + " · " + esc(resto.join(" · ")) + "</a></td><td>" + setor + "</td><td>" + quem + "</td>" +
    '<td class="dir">' + (tom ? '<span class="selo ' + tom + '">' + dias + "</span>" : dias) + '</td><td class="num">' + ult + '</td><td class="c-acao"><a class="acao" href="#siga-processo">Abrir</a></td></tr>';
}).join("");

/* as abas (o padrao da pagina da medicao: setas trocam de aba) */
const abas = document.getElementById("contratante-abas");
const ids = ["obras", "medicoes", "receber", "siga"];
function abrir(id, foco) {
  ids.forEach(i => {
    const b = document.getElementById("contratante-aba-" + i);
    b.setAttribute("aria-selected", String(i === id)); b.tabIndex = i === id ? 0 : -1;
    document.getElementById("contratante-p-" + i).hidden = i !== id;
  });
  if (foco) document.getElementById("contratante-aba-" + id).focus();
}
abas.addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) abrir(b.id.replace("contratante-aba-", "")); });
abas.addEventListener("keydown", ev => {
  const i = ids.indexOf(document.activeElement.id.replace("contratante-aba-", ""));
  if (ev.key === "ArrowRight") abrir(ids[(i + 1) % ids.length], true);
  if (ev.key === "ArrowLeft") abrir(ids[(i + ids.length - 1) % ids.length], true);
});
/* a captura abre uma aba pelo endereco: #contratante?aba=medicoes */
AO_ABRIR["contratante"] = () => { const m = /aba=(\w+)/.exec(location.hash); abrir(m ? m[1] : "obras"); };

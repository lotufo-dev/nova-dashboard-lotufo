/* Em aberto: o em aberto do Fechamento nota a nota, por contratante e pela data do protocolo (a mais antiga primeiro).
   Referencia: Invoices (as celulas da "Overview" e a lista). O menu de cada linha leva a' medicao e, como PROPOSTA (o
   passo Pagamento saiu da pagina da medicao), ao "Registrar recebimento a' mao". Valores fictícios. */
const RAIZ = document.getElementById("pg-em-aberto");
/* t: nota | repasse | sem_nota; p: [dias uteis, tom, prazo, venceu]; ano: o da competencia */
const GRUPOS = [
  { c: "SINFRA", prazo: 30, linhas: [
    { n: "066/2024", o: "Contorno Viário de Sorriso", m: "19ª medição", comp: "08/2026", nf: "2287", parte: true, prot: "25/09/2026", p: [41, "ruim", "25/10", true], v: 640120.30 },
    { n: "082/2025", o: "Rodovia MT-388", m: "11ª medição", comp: "09/2026", nf: "2302", t: "repasse", prot: "07/10/2026", pagou: "18/11", v: 512300.00 },
    { n: "114/2024", o: "Ponte do Rio Cuiabá", m: "7ª medição", comp: "09/2026", t: "sem_nota", prot: "08/10/2026", p: [37, "ruim", "07/11", true], v: 1120000.00 },
    { n: "114/2024", o: "Ponte do Rio Cuiabá", m: "8ª medição", comp: "10/2026", nf: "2331", prot: "03/11/2026", p: [18, "neutro", "03/12"], v: 3210400.00 },
    { n: "128/2024", o: "Restauração MT-130", m: "17ª medição e reajuste", comp: "11/2026", nf: "2349", prot: "25/11/2026", p: [4, "neutro", "25/12"], v: 876402.33 },
  ] },
  { c: "DNIT", prazo: 30, linhas: [
    { n: "207/2023", o: "Duplicação BR-163", m: "24ª medição", comp: "12/2025", nf: "2198", parte: true, prot: "14/01/2026", p: [221, "ruim", "13/02", true], v: 210330.00 },
    { n: "207/2023", o: "Duplicação BR-163", m: "27ª medição", comp: "09/2026", nf: "2296", prot: "06/10/2026", p: [34, "ruim", "05/11", true], v: 3988120.44 },
  ] },
  { c: "Pref. VG", prazo: 45, linhas: [
    { n: "045/2025", o: "Terminal BRT Várzea Grande", m: "7ª medição", comp: "09/2026", nf: "2301", prot: "23/10/2026", p: [26, "neutro", "07/12"], v: 612900.00 },
    { n: "045/2025", o: "Terminal BRT Várzea Grande", m: "8ª medição", comp: "11/2026", nf: "2352", prot: "21/11/2026", p: [6, "neutro", "05/01/2027"], v: 655300.00 },
  ] },
  { c: "Pref. Cuiabá", prazo: 30, linhas: [
    { n: "093/2025", o: "Centro de Saúde do CPA", m: "4ª medição", comp: "10/2026", nf: "2329", prot: "31/10/2026", p: [20, "alerta", "30/11", true], v: 401220.00 },
  ] },
  { c: "SES-MT", prazo: null, linhas: [
    { n: "031/2025", o: "Hospital Regional de Sinop", m: "4ª medição", comp: "09/2026", nf: "2305", prot: "09/10/2026", p: [36, "neutro"], v: 1655480.90 },
  ] },
];
const SOLTAS = [
  { n: "207/2023", o: "Duplicação BR-163", nf: "2210", emissao: "12/08/2026", parte: true, v: 145200.00 },
  { n: "033/2026", o: "Ponte sobre o Rio Teles Pires", nf: "2355", emissao: "28/11/2026", ligada: true, v: 980000.00 },
];

const contar = (n, um, varios) => n.toLocaleString("pt-BR") + " " + (n === 1 ? um : varios);
const alem = g => g.linhas.filter(l => l.p && l.p[3]).length;
const somaDe = ls => Math.round(ls.reduce((s, l) => s + l.v, 0) * 100) / 100;
const CHEVRON = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 5l5 5-5 5"/></svg>';
const PONTOS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';

const estado = { contratante: null, abertos: new Set(["SINFRA"]), linha: null };

function celulas() {
  const gs = estado.contratante ? GRUPOS.filter(g => g.c === estado.contratante) : GRUPOS;
  const ls = gs.flatMap(g => g.linhas), n26 = somaDe(ls.filter(l => l.comp.endsWith("2026"))), n25 = somaDe(ls.filter(l => l.comp.endsWith("2025")));
  const nAlem = gs.reduce((s, g) => s + alem(g), 0);
  document.getElementById("em-aberto-celulas").innerHTML =
    '<div class="arc-celula"><dt><span class="arc-marca" aria-hidden="true"></span>Em aberto</dt><dd>' + brl(somaDe(ls)) + "</dd></div>" +
    '<div class="arc-celula"><dt>De 2026</dt><dd>' + (n26 ? brl(n26) : '<span class="traco">—</span>') + "</dd></div>" +
    '<div class="arc-celula"><dt>De 2025</dt><dd>' + (n25 ? brl(n25) : '<span class="traco">—</span>') + "</dd></div>" +
    '<div class="arc-celula"><dt>Além do prazo do órgão</dt><dd' + (nAlem ? ' class="arc-ruim"' : "") + ">" + nAlem + '<span class="arc-unidade">' + (nAlem === 1 ? "medição" : "medições") + "</span></dd></div>";
}

function abas() {
  const total = GRUPOS.reduce((s, g) => s + g.linhas.length, 0);
  document.getElementById("em-aberto-contratantes").innerHTML = [[null, "Todos", total], ...GRUPOS.map(g => [g.c, g.c, g.linhas.length])]
    .map(([v, r, n]) => '<button type="button" data-contratante="' + (v || "") + '" aria-pressed="' + (estado.contratante === v) + '">' + r + '<span class="conta">' + n + "</span></button>").join("");
}

function nota(l) {
  if (l.t === "sem_nota") return '<span class="selo arc-neutro">sem nota ligada</span>';
  return '<span class="arc-nf">' + l.nf + "</span>" + (l.t === "repasse" ? '<span class="selo info">repasse sem baixa</span>' : l.parte ? '<span class="selo info">paga em parte</span>' : "");
}
function parada(l) {
  if (l.t === "repasse") return '<span class="selo bom">órgão pagou em ' + l.pagou + "</span>";
  const [d, tom, prazo, venceu] = l.p;
  return '<span class="selo ' + (tom === "neutro" ? "arc-neutro" : tom) + '">' + contar(d, "dia útil", "dias úteis") + "</span>" +
    (prazo ? '<span class="arc-prazo' + (venceu ? " arc-prazo--venceu" : "") + '">' + (venceu ? "prazo do órgão venceu em " : "prazo do órgão: ") + prazo + "</span>" : "");
}
function linhas() {
  const gs = estado.contratante ? GRUPOS.filter(g => g.c === estado.contratante) : GRUPOS;
  const recolhe = !estado.contratante && gs.length > 1;
  document.getElementById("em-aberto-linhas").innerHTML = gs.map((g, gi) => {
    const aberto = !recolhe || estado.abertos.has(g.c), a = alem(g);
    const nome = recolhe ? '<button class="arc-abre" type="button" data-grupo="' + g.c + '" aria-expanded="' + aberto + '">' + CHEVRON + g.c + "</button>" : '<span class="arc-grupo__nome">' + g.c + "</span>";
    return '<tr class="arc-grupo"><th scope="rowgroup" colspan="4"><span class="arc-grupo__cab">' + nome + '<span class="arc-grupo__meta">' + contar(g.linhas.length, "em aberto", "em aberto") + " · " +
      (g.prazo ? "prazo do órgão: " + g.prazo + " dias" : "sem previsão de pagamento") + "</span>" + (a ? '<span class="selo ruim">' + a + " além do prazo</span>" : "") + "</span></th>" +
      '<td class="arc-valor">' + brl(somaDe(g.linhas)) + "</td><td></td></tr>" +
      (aberto ? g.linhas.map((l, i) => '<tr><th scope="row"><a class="obra" href="#obra"><span class="obra__n">' + l.n + "</span> · " + l.o + '</a><span class="apoio"><a href="#medicao">' + l.m + "</a> · " + l.comp + "</span></th>" +
        '<td><span class="arc-nota">' + nota(l) + '</span></td><td class="num">' + l.prot + '</td><td><span class="arc-parada">' + parada(l) + '</span></td><td class="arc-valor arc-ambar">' + brl(l.v) + "</td>" +
        '<td class="arc-acoes"><div class="arc-menu"><button class="arc-pontos" type="button" aria-haspopup="true" aria-expanded="false" data-menu="' + gi + "-" + i + '" aria-label="Ações de ' + l.m + ", " + l.o + '">' + PONTOS + "</button>" +
        '<ul class="menu-acoes__lista arc-menu__lista" hidden><li><a href="#medicao">Abrir a medição</a></li><li><button type="button" data-receber="' + gi + "-" + i + '">Registrar recebimento à mão</button></li></ul></div></td></tr>').join("") : "");
  }).join("");
}

function soltas() {
  document.getElementById("em-aberto-soltas").innerHTML = SOLTAS.map(s => '<tr><td class="forte"><span class="arc-cinza">' + s.n + "</span> · " + s.o + '</td><td><span class="arc-nota"><span class="arc-nf">' + s.nf + "</span>" +
    (s.ligada ? '<span class="selo arc-neutro">ligada a medição ainda não enviada</span>' : "") + (s.parte ? '<span class="selo info">paga em parte</span>' : "") + "</span></td><td>" + s.emissao + '</td><td class="arc-valor">' + brl(s.v) + "</td></tr>").join("");
  document.getElementById("em-aberto-soltas-total").textContent = brl(somaDe(SOLTAS));
}

function desenhar() { celulas(); abas(); linhas(); }

/* o menu de cada linha */
function fecharMenus(exceto) {
  RAIZ.querySelectorAll(".arc-menu__lista").forEach(u => { if (u !== exceto) { u.hidden = true; u.previousElementSibling.setAttribute("aria-expanded", "false"); } });
}
RAIZ.addEventListener("click", ev => {
  const c = ev.target.closest("[data-contratante]");
  if (c) { estado.contratante = c.dataset.contratante || null; desenhar(); return; }
  const g = ev.target.closest("[data-grupo]");
  if (g) { const k = g.dataset.grupo; if (!estado.abertos.delete(k)) estado.abertos.add(k); linhas(); RAIZ.querySelector('[data-grupo="' + k + '"]').focus(); return; }
  const m = ev.target.closest("[data-menu]");
  if (m) { const u = m.nextElementSibling; fecharMenus(u); u.hidden = !u.hidden; m.setAttribute("aria-expanded", String(!u.hidden)); return; }
  const r = ev.target.closest("[data-receber]");
  if (r) { fecharMenus(); abrirJanela(r.dataset.receber, r.closest("td").querySelector("[data-menu]")); return; }
  if (ev.target.closest("[data-fecha]") || ev.target.id === "em-aberto-veu") fecharJanela();
});
document.addEventListener("mousedown", ev => { if (!ev.target.closest("#pg-em-aberto .arc-menu")) fecharMenus(); });

/* a janela do recebimento a' mao: data obrigatoria e motivo com pelo menos 10 caracteres (a regra de hoje, so' admin) */
const janela = document.getElementById("em-aberto-janela"), veu = document.getElementById("em-aberto-veu");
let deOnde = null;
function abrirJanela(chave, botao) {
  const [gi, i] = chave.split("-").map(Number), gs = estado.contratante ? GRUPOS.filter(x => x.c === estado.contratante) : GRUPOS, l = gs[gi].linhas[i];
  document.getElementById("em-aberto-janela-sub").textContent = l.m + " · " + l.n + " · " + l.o + " · " + brl(l.v);
  ["data", "motivo"].forEach(c => { document.getElementById("em-aberto-erro-" + c).hidden = true; });
  deOnde = botao; janela.hidden = false; veu.hidden = false; document.getElementById("em-aberto-data").focus();
}
function fecharJanela() { janela.hidden = true; veu.hidden = true; if (deOnde) deOnde.focus(); }
document.getElementById("em-aberto-form").addEventListener("submit", ev => {
  ev.preventDefault();
  const falha = (c, texto) => { const e = document.getElementById("em-aberto-erro-" + c); e.textContent = texto; e.hidden = false; document.getElementById("em-aberto-" + c).focus(); };
  ["data", "motivo"].forEach(c => { document.getElementById("em-aberto-erro-" + c).hidden = true; });
  if (!document.getElementById("em-aberto-data").value) { falha("data", "Informe a data em que o dinheiro entrou."); return; }
  if ([...document.getElementById("em-aberto-motivo").value.trim()].length < 10) { falha("motivo", "Escreva o motivo, com pelo menos 10 caracteres."); return; }
  fecharJanela();
});
document.addEventListener("keydown", ev => {
  if (ev.key !== "Escape") return;
  if (!janela.hidden) fecharJanela(); else fecharMenus();
});

soltas();
desenhar();

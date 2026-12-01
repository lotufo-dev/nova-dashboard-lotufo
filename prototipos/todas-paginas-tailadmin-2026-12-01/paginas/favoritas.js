/* Favoritas (LicitacoesFavoritas.tsx, LicitacoesQuadro.tsx, LicitacoesCalendario.tsx): em que etapa esta' cada uma e o
   que vence. Tres vistas no endereco: #favoritas (lista), #favoritas?quadro, #favoritas?calendario. Referencia: Task
   Kanban (barra com as abas, colunas por etapa), Calendar na vista do calendario. Dado ficticio; hoje e' 01/12/2026. */
const SV = {
  ext: '<svg class="fav-ext" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667L7.333 8.667M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>',
  estrela: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l2.318 4.696 5.182.754-3.75 3.655.885 5.162L10 14.33l-4.635 2.437.885-5.162L2.5 7.95l5.182-.754L10 2.5z"/></svg>',
  cal: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.667 4.667c0-.737.597-1.334 1.333-1.334h8c.736 0 1.333.597 1.333 1.334v8c0 .736-.597 1.333-1.333 1.333H4a1.333 1.333 0 01-1.333-1.333v-8zM2.667 6.667h10.666M5.333 2v2.667M10.667 2v2.667"/></svg>',
};
const SELO = { critico: "ruim", breve: "alerta" };
const ETAPAS = [["acompanhando", "Acompanhando"], ["em_analise", "Em análise"], ["proposta_enviada", "Proposta enviada"], ["vencida", "Vencida"],
  ["perdida", "Perdida"], ["desistida", "Desistida"], ["encerrada", "Encerrada"]];
const ROTULO = Object.fromEntries(ETAPAS);

/* prazo: [rotulo, data, hora, dias, situacao]; mudanca: [rotulo, data, vista] */
const FAV = [
  { orgao: "SINFRA-MT", edital: "CC 045/2026", objeto: "Restauração da rodovia MT-130, trecho Primavera do Leste – Paranatinga", etapa: "em_analise", dossie: true,
    selos: ["Diretoria: interesse"], valor: "R$ 24.760.900,00",
    prazos: [["Visita técnica", "02/12", "09:00", "em 1 dia útil", "critico"], ["Sessão", "04/12", "09:00", "em 3 dias úteis", "critico"]],
    mudancas: [["Nova data de sessão", "30/11"], ["Edital retificado", "27/11"], ["Anexo incluído", "21/11", true], ["Publicação", "10/11", true]] },
  { orgao: "DNIT", edital: "PE 0312/2026", objeto: "Manutenção rodoviária (conservação) da BR-163/MT, do km 507 ao km 651", etapa: "acompanhando", selos: [],
    valor: "R$ 41.302.554,80", prazos: [["Impugnação", "10/12", null, "em 7 dias úteis", "breve"], ["Sessão", "17/12", "10:00", "em 12 dias úteis", "breve"]],
    mudancas: [["Esclarecimento publicado", "29/11"], ["Publicação", "18/11", true]] },
  { orgao: "Prefeitura de Rondonópolis", edital: "CC 027/2026", objeto: "Drenagem e pavimentação do Córrego Arareau, 1ª etapa", etapa: "vencida", dossie: true, selos: [],
    valor: "R$ 14.988.002,10", prazos: [["Assinatura do contrato", "11/12", null, "em 8 dias úteis", "breve"]], mudancas: [["Homologação", "26/11", true]] },
  { orgao: "Prefeitura de Sinop", edital: "CC 018/2026", objeto: "Pavimentação e drenagem de vias urbanas no bairro Jardim Botânico", etapa: "proposta_enviada", selos: [],
    valor: "R$ 9.870.412,33", prazos: [["Sessão", "15/12", "14:00", "em 10 dias úteis", "breve"]], mudancas: [["Ata publicada", "20/11", true], ["Publicação", "03/11", true]] },
  { orgao: "DNIT", edital: "RDC 0187/2026", objeto: "Construção de viaduto no entroncamento da BR-070 com a BR-163, em Cuiabá", etapa: "em_analise", dossie: true, selos: ["Suspensa"],
    valor: "R$ 63.400.000,00", prazos: [["Sessão", "08/01/2027", "09:00", "em 25 dias úteis", null]], mudancas: [["Suspensão publicada", "25/11", true]] },
  { orgao: "SINFRA-MT", edital: "CC 038/2026", objeto: "Implantação e pavimentação da MT-010, trecho Diamantino – São José do Rio Claro", etapa: "acompanhando", selos: [],
    valor: "R$ 87.115.230,00", prazos: [["Sessão", "20/01/2027", "09:00", "em 33 dias úteis", null]], mudancas: [] },
  { orgao: "SEDUC-MT", edital: "CC 021/2026", objeto: "Construção de escola padrão em Lucas do Rio Verde", etapa: "perdida", dossie: true, selos: [], encerrada: true,
    valor: "R$ 7.400.982,00", prazos: [["Sessão", "06/11", "09:00"]], mudancas: [["Resultado publicado", "18/11", true], ["Sessão realizada", "06/11", true]] },
  { orgao: "Prefeitura de Várzea Grande", edital: "CC 012/2026", objeto: "Recapeamento asfáltico de vias centrais", etapa: "desistida", selos: [], encerrada: true,
    valor: "R$ 5.120.000,00", prazos: [["Sessão", "24/11", "08:30"]], mudancas: [["Sessão realizada", "24/11", true]] },
];
const MUDANCAS_A_VISTA = 3;

const nomeTxt = f => f.orgao + " · " + f.edital;
const nome = (f, cls) => '<a class="' + (cls || "fav-lic") + '" href="#" target="_blank" rel="noopener">' + esc(f.orgao) + ' · <span class="fav-lic__fim">' + esc(f.edital) + SV.ext +
  '</span><span class="so-leitor"> (abre em outra aba)</span></a>';
const prazo = ([rot, data, hora, dias, sit], corre) => '<span class="fav-prazo"><span class="fav-prazo__rot">' + rot + '</span> <span class="fav-num">' + data + (hora ? " " + hora : "") + "</span>" +
  (corre && dias ? (sit ? ' <span class="selo ' + SELO[sit] + '">' + dias + "</span>" : ' <span class="fav-dias">' + dias + "</span>") : "") + "</span>";

/* ---------------- lista */
function etapaCelula(f, i) {
  const selos = f.selos.map(s => '<span class="fav-selo">' + esc(s) + "</span>").join("");
  if (f.dossie) return '<div class="fav-etapa"><span class="fav-selo">' + ROTULO[f.etapa] + "</span>" + selos + '</div><span class="fav-sub">do dossiê</span>';
  return '<div class="fav-etapa"><select class="fav-escolha" id="favoritas-etapa-' + i + '" data-etapa="' + f.etapa + '" aria-label="Etapa: ' + esc(nomeTxt(f)) + '">' +
    ETAPAS.map(([c, r]) => '<option value="' + c + '"' + (c === f.etapa ? " selected" : "") + ">" + r + "</option>").join("") + "</select>" +
    '<button class="acao" type="button" hidden aria-label="Gravar a etapa: ' + esc(nomeTxt(f)) + '">Gravar</button>' + selos + "</div>";
}
function linha(f, i) {
  const resto = f.mudancas.length - MUDANCAS_A_VISTA;
  return '<tr><th scope="row"><div class="fav-nome-linha"><button class="fav-estrela" type="button" title="Tirar a favorita" aria-label="Tirar a favorita: ' + esc(nomeTxt(f)) + '">' + SV.estrela + '</button><div><span class="fav-nome">' + nome(f) + '</span><span class="fav-objeto">' + esc(f.objeto) + "</span></div></div></th>" +
    "<td>" + etapaCelula(f, i) + "</td>" +
    '<td><ul class="fav-lista">' + f.prazos.map(p => "<li>" + prazo(p, !f.encerrada) + "</li>").join("") + "</ul></td>" +
    '<td class="num">' + f.valor + "</td>" +
    "<td>" + (f.mudancas.length ? '<ul class="fav-lista fav-lista--mud">' + f.mudancas.slice(0, MUDANCAS_A_VISTA).map(([r, d, vista]) =>
      '<li class="' + (vista ? "fav-fraco" : "fav-nova") + '">' + r + ' <span class="fav-num">' + d + "</span>" + (vista ? '<span class="so-leitor"> (vista)</span>' : "") + "</li>").join("") +
      (resto > 0 ? '<li class="fav-fraco">e mais ' + resto + "</li>" : "") + "</ul>" : '<span class="traco">—</span>') + "" +
    "</td></tr>";
}
const abertas = FAV.filter(f => !f.encerrada), encerradas = FAV.filter(f => f.encerrada);
document.getElementById("favoritas-n").textContent = FAV.length;
document.getElementById("favoritas-abertas").innerHTML = abertas.map((f, i) => linha(f, i)).join("");
document.getElementById("favoritas-encerradas").innerHTML = encerradas.map((f, i) => linha(f, 100 + i)).join("");
document.getElementById("favoritas-n-enc").textContent = encerradas.length;
/* a etapa nao grava sozinha: o Gravar aparece enquanto a escolha for outra que a gravada */
document.getElementById("favoritas-lista").addEventListener("change", ev => {
  const s = ev.target.closest(".fav-escolha"); if (!s) return;
  s.nextElementSibling.hidden = s.value === s.dataset.etapa;
});

/* ---------------- quadro: uma coluna por etapa, na ordem; a etapa vazia fica com o traco */
document.getElementById("favoritas-quadro").innerHTML = ETAPAS.map(([c, r]) => {
  const daqui = FAV.filter(f => f.etapa === c);
  return '<li class="fav-coluna"><h2 class="fav-coluna__cab">' + r + '<span class="fav-conta">' + daqui.length + "</span></h2>" +
    (daqui.length ? '<ul class="fav-cartoes">' + daqui.map(f => {
      const p = f.encerrada ? f.prazos[f.prazos.length - 1] : f.prazos[0];
      return '<li class="fav-cartao"><h3 class="fav-cartao__nome">' + nome(f) + '</h3><p class="fav-cartao__objeto">' + esc(f.objeto) + "</p>" +
        (p ? '<p class="fav-cartao__prazo">' + SV.cal + prazo(p, !f.encerrada) + "</p>" : "") +
        (f.selos.length ? '<div class="fav-cartao__selos">' + f.selos.map(s => '<span class="fav-selo">' + esc(s) + "</span>").join("") + "</div>" : "") + "</li>";
    }).join("") + "</ul>" : '<p class="fav-coluna__vazia"><span class="traco">—</span></p>') + "</li>";
}).join("");

/* ---------------- calendario de dezembro de 2026 (semanas de domingo a sabado; 01/12 e' terca) */
const SEMANA = [["dom", "domingo"], ["seg", "segunda-feira"], ["ter", "terça-feira"], ["qua", "quarta-feira"], ["qui", "quinta-feira"], ["sex", "sexta-feira"], ["sáb", "sábado"]];
document.getElementById("favoritas-semana").innerHTML = SEMANA.map(([c, e]) => '<th scope="col"><abbr title="' + e + '">' + c + "</abbr></th>").join("");
const PRAZOS = {};
abertas.forEach(f => f.prazos.forEach(p => { if (/^\d\d\/12$/.test(p[1])) (PRAZOS[+p[1].slice(0, 2)] ||= []).push([p, f]); }));
const dias = [];
for (let d = 29; d <= 30; d++) dias.push({ n: d, fora: true, data: d + "/11" });
for (let d = 1; d <= 31; d++) dias.push({ n: d, data: String(d).padStart(2, "0") + "/12" });
for (let d = 1; d <= 2; d++) dias.push({ n: d, fora: true, data: "0" + d + "/01" });
const celula = (d, col) => {
  const ps = d.fora ? [] : PRAZOS[d.n] || [];
  const cls = "fav-dia" + (d.fora ? " fav-dia--fora" : "") + (d.n === 1 && !d.fora ? " fav-dia--hoje" : "") + (ps.length ? "" : " fav-dia--vazio");
  return '<td class="' + cls + '"' + (d.n === 1 && !d.fora ? ' aria-current="date"' : "") + '><span class="fav-dia__data"><span class="fav-dia__numero">' + d.n + "</span>" +
    '<span class="fav-dia__extenso">' + SEMANA[col][0] + ' <span class="fav-num">' + d.data + "</span></span>" + (d.n === 1 && !d.fora ? '<span class="so-leitor"> hoje</span>' : "") + "</span>" +
    (ps.length ? '<ul class="fav-dia__prazos">' + ps.map(([p, f]) => '<li class="fav-evento fav-evento--' + (p[4] || "nada") + '"><span class="fav-evento__rot">' + p[0] +
      (p[2] ? ' <span class="fav-num">' + p[2] + "</span>" : "") + '</span><span class="fav-evento__lic">' + esc(f.orgao) + ' · <span class="fav-num fav-inteiro">' + esc(f.edital) + "</span></span>" +
      (p[4] ? '<span class="so-leitor">, ' + p[3] + "</span>" : "") + "</li>").join("") + "</ul>" : "") + "</td>";
};
let corpo = "";
for (let s = 0; s < dias.length; s += 7) corpo += "<tr>" + dias.slice(s, s + 7).map((d, c) => celula(d, c)).join("") + "</tr>";
document.getElementById("favoritas-dias").innerHTML = corpo;

/* ---------------- as vistas, pelo endereco */
const abas = document.getElementById("favoritas-abas");
function vista(v) {
  abas.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.vista === v)));
  ["lista", "quadro", "calendario"].forEach(x => { document.getElementById("favoritas-" + x).hidden = x !== v; });
  document.title = (v === "lista" ? "Favoritas" : "Favoritas · " + (v === "quadro" ? "Quadro" : "Calendário")) + " · protótipo TailAdmin";
}
abas.addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  location.hash = b.dataset.vista === "lista" ? "favoritas" : "favoritas?" + b.dataset.vista;
});
AO_ABRIR["favoritas"] = () => {
  const v = location.hash.split("?")[1];
  vista(v === "quadro" || v === "calendario" ? v : "lista");
};

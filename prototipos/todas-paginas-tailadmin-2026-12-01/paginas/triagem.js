/* Triagem (LicitacoesTriagem.tsx): o que pede decisao agora. Referencia: Task List (grupos com contagem, um cartao por
   item, metadados a' direita). Dado ficticio; hoje e' 01/12/2026. */
const SV = {
  ext: '<svg class="tri-ext" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667L7.333 8.667M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>',
  cal: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.667 4.667c0-.737.597-1.334 1.333-1.334h8c.736 0 1.333.597 1.333 1.334v8c0 .736-.597 1.333-1.333 1.333H4a1.333 1.333 0 01-1.333-1.333v-8zM2.667 6.667h10.666M5.333 2v2.667M10.667 2v2.667"/></svg>',
  pino: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14s4.667-4.12 4.667-7.667a4.667 4.667 0 10-9.334 0C3.333 9.88 8 14 8 14z M8 8a1.667 1.667 0 100-3.333A1.667 1.667 0 008 8z"/></svg>',
  muda: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.333 8A5.333 5.333 0 113.79 4.667M2.667 2v2.667h2.666"/></svg>',
  dinheiro: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.667h12v6.666H2z M8 9.333a1.333 1.333 0 100-2.666 1.333 1.333 0 000 2.666z"/></svg>',
  estrela: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l2.318 4.696 5.182.754-3.75 3.655.885 5.162L10 14.33l-4.635 2.437.885-5.162L2.5 7.95l5.182-.754L10 2.5z"/></svg>',
  pontos: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
};
const SELO = { critico: "ruim", breve: "alerta" };

const NUMEROS = [
  { rotulo: "Recomendadas a decidir", n: 4, tom: "rec", ico: '<path d="M12 3l2.6 5.3 5.9.8-4.3 4.1 1 5.8L12 16.3 6.8 19l1-5.8L3.5 9.1l5.9-.8z"/>' },
  { rotulo: "Favoritas", n: 8, tom: "fav", href: "#favoritas", ico: '<path d="M6 3h12v18l-6-4-6 4z"/>' },
  { rotulo: "Novas", n: 23, apoio: "+5 desde 28/11", tom: "novas", ico: '<path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"/>' },
  { rotulo: "Fontes com problema", n: 1, tom: "problema", ico: '<path d="M12 9v4 M12 17h.01 M10.3 3.9L2.4 17.5A2 2 0 004.1 20.5h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/>' },
];
const ORGAOS = [["SINFRA-MT", 9], ["DNIT", 4], ["Prefeitura de Cuiabá", 3], ["SEDUC-MT", 2]];

const FAVORITAS = [
  { orgao: "SINFRA-MT", edital: "CC 045/2026", objeto: "Restauração da rodovia MT-130, trecho Primavera do Leste – Paranatinga",
    etapas: ["Em análise", "Diretoria: interesse"], prazo: ["Sessão", "04/12 09:00", "em 3 dias úteis", "critico"],
    mudancas: [["Nova data de sessão", "30/11"], ["Edital retificado", "27/11"]], novas: 2 },
  { orgao: "DNIT", edital: "PE 0312/2026", objeto: "Manutenção rodoviária (conservação) da BR-163/MT, do km 507 ao km 651",
    etapas: ["Acompanhando"], prazo: ["Impugnação", "10/12", "em 7 dias úteis", "breve"],
    mudancas: [["Esclarecimento publicado", "29/11"]], novas: 1 },
  { orgao: "Prefeitura de Sinop", edital: "CC 018/2026", objeto: "Pavimentação e drenagem de vias urbanas no bairro Jardim Botânico",
    etapas: ["Proposta enviada"], prazo: ["Sessão", "15/12 14:00", "em 10 dias úteis", "breve"],
    mudancas: [["Ata publicada", "20/11"]], novas: 0 },
];
const RECOMENDADAS = [
  { nota: 92, orgao: "SINFRA-MT", edital: "CC 051/2026", objeto: "Construção de ponte de concreto sobre o rio Teles Pires na MT-320",
    motivo: "Ponte em concreto com acervo da empresa; valor na faixa de 10 a 50 mi", tipo: "Ponte", local: "Sorriso", km: "410 km",
    valor: "R$ 32.480.115,62", sessao: ["18/12 09:00", "em 13 dias úteis", "breve"] },
  { nota: 87, orgao: "DNIT", edital: "RDC 0204/2026", objeto: "Adequação de capacidade da BR-364/MT, segmento Rondonópolis – Cuiabá, lote 2",
    motivo: "Rodovia federal em MT; grande vulto", tipo: "Rodovia", local: "Rondonópolis", km: "215 km",
    valor: "R$ 148.900.000,00", sessao: ["22/12 10:00", "em 15 dias úteis", "breve"] },
  { nota: 81, orgao: "Prefeitura de Cuiabá", edital: "CC 009/2026", objeto: "Requalificação da Avenida Beira Rio, 2ª etapa",
    motivo: "Órgão de interesse; obra a 12 km", tipo: "Urbanização", local: "Cuiabá", km: "12 km",
    valor: "Sigiloso", sessao: ["12/01/2027 09:00", "em 28 dias úteis", null] },
  { nota: 74, orgao: "SEDUC-MT", edital: "CC 033/2026", objeto: "Reforma e ampliação de escola estadual em Várzea Grande",
    motivo: "Edificação na região metropolitana", tipo: "Edificação", local: "Várzea Grande", km: "8 km",
    valor: "R$ 6.215.430,18", sessao: ["09/12 08:30", "em 6 dias úteis", "breve"] },
];

const nome = l => '<a class="tri-lic" href="#" target="_blank" rel="noopener">' + esc(l.orgao) + ' · <span class="tri-lic__fim">' + esc(l.edital) + SV.ext +
  '</span><span class="so-leitor"> (abre em outra aba)</span></a>';
const prazoHtml = (rotulo, data, dias, sit) => '<span class="tri-meta__i">' + SV.cal + '<span>' + (rotulo ? rotulo + " " : "") + '<span class="tri-num">' + data + "</span></span>" +
  (sit ? '<span class="selo ' + SELO[sit] + '">' + dias + "</span>" : '<span class="tri-dias">' + dias + "</span>") + "</span>";

document.getElementById("triagem-numeros").innerHTML = NUMEROS.map(c =>
  '<div class="numero tri-numero tri-numero--' + c.tom + '"><div class="numero__icone"><svg viewBox="0 0 24 24" aria-hidden="true">' + c.ico + "</svg></div>" +
  '<div class="tri-numero__texto"><dt class="numero__rotulo">' + c.rotulo + '</dt><dd class="numero__valor">' + (c.href ? '<a class="tri-porta" href="' + c.href + '">' + c.n + "</a>" : c.n) +
  (c.apoio ? '<span class="tri-apoio">' + c.apoio + "</span>" : "") + "</dd></div></div>").join("");

document.getElementById("triagem-orgaos").innerHTML = ORGAOS.map(([o, n]) => "<li>" + esc(o) + '<span class="conta">' + n + "</span></li>").join("");

document.getElementById("triagem-n-fav").textContent = FAVORITAS.length;
document.getElementById("triagem-fav").innerHTML = FAVORITAS.map(f => {
  const vistas = f.novas === 0;
  const mud = f.mudancas.map(([r, d]) => r + ' <span class="tri-num">' + d + "</span>").join(", ");
  return '<li class="tri-item"><div class="tri-item__alto"><div class="tri-item__nome"><span class="tri-estrela" title="Favorita">' + SV.estrela +
    '<span class="so-leitor">Favorita: </span></span>' + nome(f) + "</div>" +
    (f.novas ? '<div class="tri-item__acoes"><button class="acao" type="button" aria-label="' + (f.novas > 1 ? "Marcar como vistas" : "Marcar como vista") + ": " + esc(f.orgao + " · " + f.edital) + '">' +
      (f.novas > 1 ? "Marcar como vistas" : "Marcar como vista") + "</button></div>" : "") + "</div>" +
    '<p class="tri-item__objeto">' + esc(f.objeto) + "</p>" +
    '<div class="tri-meta">' + f.etapas.map(e => '<span class="tri-etapa">' + esc(e) + "</span>").join("") +
    prazoHtml(f.prazo[0], f.prazo[1], f.prazo[2], f.prazo[3]) +
    '<span class="tri-meta__i' + (vistas ? " tri-fraco" : "") + '">' + SV.muda + "<span>" + mud + (vistas ? '<span class="so-leitor"> (vista)</span>' : "") + "</span></span></div></li>";
}).join("");

document.getElementById("triagem-n-rec").textContent = RECOMENDADAS.length;
document.getElementById("triagem-rec").innerHTML = RECOMENDADAS.map((r, i) =>
  '<li class="tri-item"><div class="tri-item__alto"><div class="tri-item__nome"><span class="tri-nota"><span class="so-leitor">Nota </span>' + r.nota + "</span>" + nome(r) + "</div>" +
  '<div class="tri-item__acoes"><button class="acao forte" type="button" aria-label="Favoritar: ' + esc(r.orgao + " · " + r.edital) + '">' + SV.estrela + "Favoritar</button>" +
  '<div class="menu-acoes"><button class="tri-mais" type="button" id="triagem-mais-' + i + '" aria-haspopup="true" aria-expanded="false" aria-controls="triagem-menu-' + i +
  '" aria-label="Mais decisões: ' + esc(r.orgao + " · " + r.edital) + '">' + SV.pontos + "</button>" +
  '<ul class="menu-acoes__lista tri-menu" id="triagem-menu-' + i + '" hidden><li><button type="button">Analisar o edital</button></li><li><button type="button">Descartar</button></li></ul></div></div></div>' +
  '<p class="tri-item__objeto">' + esc(r.objeto) + "</p>" +
  '<p class="tri-item__motivo"><span class="so-leitor">Motivo: </span>' + esc(r.motivo) + "</p>" +
  '<div class="tri-meta"><span class="tri-tipo">' + esc(r.tipo) + "</span>" +
  '<span class="tri-meta__i">' + SV.pino + "<span>" + esc(r.local) + ' <span class="tri-num">' + r.km + "</span></span></span>" +
  '<span class="tri-meta__i tri-valor">' + SV.dinheiro + '<span class="tri-num">' + r.valor + "</span></span>" +
  prazoHtml("Sessão", r.sessao[0], r.sessao[1], r.sessao[2]) + "</div></li>").join("");

/* menu "mais decisoes" de cada recomendada */
const pg = document.getElementById("pg-triagem");
function fecharMenus(exceto) {
  pg.querySelectorAll(".tri-menu").forEach(m => { if (m !== exceto) { m.hidden = true; document.getElementById(m.id.replace("menu", "mais")).setAttribute("aria-expanded", "false"); } });
}
pg.addEventListener("click", ev => {
  const b = ev.target.closest(".tri-mais"); if (!b) return;
  const m = document.getElementById(b.getAttribute("aria-controls"));
  fecharMenus(m); m.hidden = !m.hidden; b.setAttribute("aria-expanded", String(!m.hidden));
});
document.addEventListener("mousedown", ev => { if (!ev.target.closest("#pg-triagem .menu-acoes")) fecharMenus(null); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") fecharMenus(null); });

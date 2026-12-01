/* Avisos: o que vence quando e onde ja' venceu. Hoje = 01/12/2026. Dado ficticio. */
const ASSUNTOS = [["prazos", "Prazos"], ["reajustes", "Reajustes"], ["garantias", "Garantias"], ["certidoes", "Certidões"], ["medicoes", "Medições"], ["siga", "SIGA"]];
const ROT = Object.fromEntries(ASSUNTOS);
/* [dias (negativo = venceu), obra ("n · nome") ou empresa, fato, assunto, data, destino] */
const AVISOS = [
  [-41, "082/2025 · Rodovia MT-388", "Vigência venceu em 21/10/2026 sem aditivo de prazo registrado", "prazos", "21/10/2026", "#obra"],
  [-18, "082/2025 · Rodovia MT-388", "11ª medição aprovada abaixo do pedido", "medicoes", "13/11/2026", "#medicao"],
  [-5, "082/2025 · Rodovia MT-388", "Espelho da 12ª medição não conferido", "medicoes", "26/11/2026", "#medicao"],
  [-33, "114/2024 · Ponte sobre o Rio Cuiabá", "Pleito de reajuste da data-base 06/2026 sem resposta", "reajustes", "28/10/2026", "#obra"],
  [-14, "114/2024 · Ponte sobre o Rio Cuiabá", "Aditivo de prazo sem movimentação há 14 dias úteis", "siga", "17/11/2026", "#siga-processo"],
  [-3, "Consórcio Via Leste", "Certidão Estadual vencida em 28/11/2026", "certidoes", "28/11/2026", "#empresa"],
  [-2, "047/2025 · Hospital Regional de Sinop", "Garantia vencida em 29/11/2026", "garantias", "29/11/2026", "#empresa?aba=garantia"],
  [0, "031/2026 · Terminal BRT Várzea Grande", "Planilha da 3ª medição não enviada", "medicoes", "01/12/2026", "#medicao"],
  [2, "082/2025 · Rodovia MT-388", "Garantia vence em 03/12/2026", "garantias", "03/12/2026", "#empresa?aba=garantia"],
  [5, "Lotufo Engenharia", "Certidão FGTS vence em 06/12/2026", "certidoes", "06/12/2026", "#empresa"],
  [12, "114/2024 · Ponte sobre o Rio Cuiabá", "Prazo de execução termina em 13/12/2026", "prazos", "13/12/2026", "#obra"],
  [19, "059/2025 · Escola Estadual de Tangará", "Pleito de reajuste da data-base 12/2026", "reajustes", "20/12/2026", "#obra"],
  [28, "Consórcio Via Leste", "CNDT vence em 29/12/2026", "certidoes", "29/12/2026", "#empresa"],
  [45, "047/2025 · Hospital Regional de Sinop", "Vigência termina em 15/01/2027", "prazos", "15/01/2027", "#obra"],
  [62, "031/2026 · Terminal BRT Várzea Grande", "Prazo de execução termina em 01/02/2027", "prazos", "01/02/2027", "#obra"],
  [81, "082/2025 · Rodovia MT-388", "Pleito de reajuste da data-base 02/2027", "reajustes", "20/02/2027", "#obra"],
].map(([dias, quem, fato, assunto, data, para]) => ({ dias, quem, fato, assunto, data, para }));

const SECOES = [
  ["vencido", "Vencidos por obra", a => a.dias < 0, "ruim"],
  ["semana", "Esta semana", a => a.dias >= 0 && a.dias <= 7, "alerta"],
  ["mes", "Este mês", a => a.dias > 7 && a.dias <= 30, "alerta"],
  ["depois", "Próximos 90 dias", a => a.dias > 30 && a.dias <= 90, "neutro"],
];
const ROT_NUMERO = { vencido: "Vencidos", semana: "Esta semana", mes: "Este mês", depois: "Próximos 90 dias" };
const ICO_NUM = {
  vencido: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.9 2.5h8.2l5.4 5.4v8.2l-5.4 5.4H7.9l-5.4-5.4V7.9z M12 8v5 M12 16.5v.5"/></svg>',
  semana: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l9.5 16.5h-19z M12 10v4 M12 17v.5"/></svg>',
  mes: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l9.5 16.5h-19z M12 10v4 M12 17v.5"/></svg>',
  depois: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v15H4z M4 10h16 M8 3v4 M16 3v4"/></svg>',
};
const CAL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.667 4h10.666v9.333H2.667z M2.667 6.667h10.666 M5.333 2.667v2.666 M10.667 2.667v2.666"/></svg>';
const SETA = '<svg class="avs-seta" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5"/></svg>';

const n = v => v.toLocaleString("pt-BR");
const diasExtenso = d => { const k = Math.abs(d), t = n(k) + (k === 1 ? " dia" : " dias"); return d < 0 ? "há " + t : d === 0 ? "hoje" : "em " + t; };
const quemHtml = q => { const i = q.indexOf(" · "); return i > 0 && /^\d/.test(q) ? '<span class="n">' + esc(q.slice(0, i)) + "</span> · " + esc(q.slice(i + 3)) : esc(q); };
const ehEmpresa = q => !/^\d/.test(q);

/* os numeros do alto: do recorte inteiro, sem o filtro de assunto */
function numeros() {
  const vencidos = AVISOS.filter(SECOES[0][2]);
  const obras = new Set(vencidos.filter(a => !ehEmpresa(a.quem)).map(a => a.quem)).size;
  const empresas = new Set(vencidos.filter(a => ehEmpresa(a.quem)).map(a => a.quem)).size;
  const onde = "em " + [obras && n(obras) + (obras === 1 ? " obra" : " obras"), empresas && n(empresas) + (empresas === 1 ? " empresa" : " empresas")].filter(Boolean).join(" e ");
  document.getElementById("avisos-numeros").innerHTML = SECOES.map(([id, , f]) => {
    const k = AVISOS.filter(f).length;
    return '<section class="numero avs-n--' + id + (k ? "" : " avs-n--zero") + '" aria-labelledby="avisos-n-' + id + '"><div class="numero__icone">' + ICO_NUM[id] + "</div><div>" +
      '<p class="numero__valor">' + n(k) + '</p><p class="numero__rotulo" id="avisos-n-' + id + '">' + ROT_NUMERO[id] + "</p>" +
      (id === "vencido" && k ? '<p class="avs-n__apoio">' + onde + "</p>" : "") + "</div></section>";
  }).join("");
}

let assunto = null;
const abas = document.getElementById("avisos-abas");
function desenharAbas() {
  const itens = [[null, "Tudo", AVISOS.length], ...ASSUNTOS.map(([id, r]) => [id, r, AVISOS.filter(a => a.assunto === id).length]).filter(x => x[2] > 0)];
  abas.innerHTML = itens.map(([id, r, k]) => '<button type="button" data-assunto="' + (id ?? "") + '" aria-pressed="' + (assunto === id) + '">' + r +
    '<span class="conta">' + n(k) + "</span></button>").join("");
}

function linha(a, semQuem) {
  const tom = a.dias < 0 ? "ruim" : a.dias <= 30 ? "alerta" : "neutro";
  return '<li><a class="avs-item" href="' + a.para + '">' +
    '<span class="selo ' + tom + ' avs-dias">' + diasExtenso(a.dias) + "</span>" +
    '<span class="avs-item__texto">' + (semQuem ? "" : '<span class="avs-item__quem">' + quemHtml(a.quem) + "</span>") +
    '<span class="avs-item__fato">' + esc(a.fato) + "</span></span>" +
    '<span class="avs-item__fim"><span class="avs-assunto">' + ROT[a.assunto] + "</span>" +
    '<span class="avs-data">' + CAL + a.data + "</span>" + SETA + "</span></a></li>";
}

/* os vencidos agrupados pela obra (ou pela empresa), do mais antigo ao mais novo; o grupo abre os avisos dele */
const abertos = new Set(["082/2025 · Rodovia MT-388"]);
function grupoVencido(quem, itens, i) {
  const antigo = Math.min(...itens.map(a => a.dias)), aberto = abertos.has(quem);
  const temas = ASSUNTOS.filter(([id]) => itens.some(a => a.assunto === id)).map(([, r]) => r).join(" · ");
  return '<li class="avs-grupo' + (aberto ? " aberto" : "") + '">' +
    '<button type="button" class="avs-item avs-grupo__cab" aria-expanded="' + aberto + '" aria-controls="avisos-v-' + i + '" data-quem="' + esc(quem) + '">' +
    '<span class="selo ruim avs-dias">' + diasExtenso(antigo) + "</span>" +
    '<span class="avs-item__texto"><span class="avs-item__quem">' + quemHtml(quem) + '</span><span class="avs-item__fato">' + temas + "</span></span>" +
    '<span class="avs-item__fim"><span class="avs-quantos">' + n(itens.length) + (itens.length === 1 ? " aviso" : " avisos") + "</span>" +
    '<svg class="avs-abre" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.792 7.396L10 12.604l5.208-5.208"/></svg></span></button>' +
    '<ul class="avs-grupo__itens" id="avisos-v-' + i + '"' + (aberto ? "" : " hidden") + ">" + itens.sort((x, y) => x.dias - y.dias).map(a => linha(a, true)).join("") + "</ul></li>";
}

function desenhar() {
  const lista = AVISOS.filter(a => assunto === null || a.assunto === assunto);
  const html = SECOES.map(([id, titulo, f, tom]) => {
    const itens = lista.filter(f).sort((x, y) => x.dias - y.dias);
    if (!itens.length) return "";
    let corpo;
    if (id === "vencido") {
      const grupos = new Map();
      itens.forEach(a => grupos.set(a.quem, [...(grupos.get(a.quem) || []), a]));
      corpo = [...grupos].sort((x, y) => Math.min(...x[1].map(a => a.dias)) - Math.min(...y[1].map(a => a.dias))).map(([q, its], i) => grupoVencido(q, its, i)).join("");
    } else corpo = itens.map(a => linha(a, false)).join("");
    return '<section class="avs-secao" aria-labelledby="avisos-s-' + id + '"><h3 id="avisos-s-' + id + '">' + titulo +
      '<span class="avs-conta ' + tom + '">' + n(itens.length) + '</span></h3><ul class="avs-itens">' + corpo + "</ul></section>";
  }).join("");
  document.getElementById("avisos-grupos").innerHTML = html || '<p class="avs-vazio">Nenhum aviso com esse filtro.</p>';
}

abas.addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  assunto = b.dataset.assunto || null; desenharAbas(); desenhar();
});
document.getElementById("avisos-grupos").addEventListener("click", ev => {
  const b = ev.target.closest("button[data-quem]"); if (!b) return;
  const q = b.dataset.quem; if (abertos.has(q)) abertos.delete(q); else abertos.add(q);
  desenhar();
  document.querySelector('#pg-avisos button[data-quem="' + CSS.escape(q) + '"]').focus();
});
numeros(); desenharAbas(); desenhar();

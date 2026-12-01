/* Todas (LicitacoesTodas.tsx): existe a licitacao que procuro? A lista das novas (ou das de grande vulto) com busca,
   filtros e ordem. Referencia: Products List. Dado ficticio; hoje e' 01/12/2026. As vistas vao no endereco
   (#todas e #todas?grande-vulto). */
const SV = {
  ext: '<svg class="tod-ext" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667L7.333 8.667M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>',
};
const SELO = { critico: "ruim", breve: "alerta" };
const MODALIDADE = { CC: "Concorrência", PE: "Pregão eletrônico", RDC: "RDC" };
/* [orgao, edital, objeto, tipo, cidade, km, valor (numero ou rotulo), sessao, dias uteis, situacao do prazo, encerrada, nota, decisao, esfera, portal] */
const L = (o, e, ob, t, c, km, v, s, d, sit, enc, nota, dec, esf, por) => ({ orgao: o, edital: e, objeto: ob, tipo: t, cidade: c, km, valor: v, sessao: s, dias: d, sit, encerrada: enc,
  nota, dec, esfera: esf, portal: por, modalidade: MODALIDADE[e.split(" ")[0]] });
const NOVAS = [
  L("SINFRA-MT", "CC 051/2026", "Construção de ponte de concreto sobre o rio Teles Pires na MT-320", "Ponte", "Sorriso", 410, 32480115.62, "18/12 09:00", 13, "breve", false, 92, null, "Estadual", "PNCP"),
  L("DNIT", "RDC 0204/2026", "Adequação de capacidade da BR-364/MT, segmento Rondonópolis – Cuiabá, lote 2", "Rodovia", "Rondonópolis", 215, 148900000, "22/12 10:00", 15, "breve", false, 87, null, "Federal", "Compras.gov.br"),
  L("Prefeitura de Cuiabá", "CC 009/2026", "Requalificação da Avenida Beira Rio, 2ª etapa", "Urbanização", "Cuiabá", 12, "Sigiloso", "12/01/2027 09:00", 28, null, false, 81, null, "Municipal", "PNCP"),
  L("SEDUC-MT", "CC 033/2026", "Reforma e ampliação de escola estadual em Várzea Grande", "Edificação", "Várzea Grande", 8, 6215430.18, "09/12 08:30", 6, "breve", false, 74, null, "Estadual", "PNCP"),
  L("SINFRA-MT", "CC 045/2026", "Restauração da rodovia MT-130, trecho Primavera do Leste – Paranatinga", "Rodovia", "Primavera do Leste", 240, 24760900, "04/12 09:00", 3, "critico", false, null, ["fav", "Em análise"], "Estadual", "PNCP"),
  L("Prefeitura de Cuiabá", "PE 087/2026", "Reforma de unidades básicas de saúde", "Edificação", "Cuiabá", 12, 2180000, "08/12 08:00", 5, "critico", false, null, ["desc", "Tipo de obra", "26/11/2026"], "Municipal", "Portal próprio"),
  L("SINFRA-MT", "PE 112/2026", "Sinalização horizontal da MT-246", "Rodovia", "Barra do Bugres", 165, 1210400, "03/12 09:00", 2, "critico", false, null, ["desc", "Valor", "25/11/2026"], "Estadual", "PNCP"),
  L("Prefeitura de Cuiabá", "CC 011/2026", "Drenagem de águas pluviais no bairro Pedra 90", "Drenagem", "Cuiabá", 12, 9410200, "10/12 09:00", 7, "breve", false, null, null, "Municipal", "PNCP"),
  L("SEDUC-MT", "CC 035/2026", "Construção de quadra coberta em escola de Tangará da Serra", "Edificação", "Tangará da Serra", 240, 1960000, "11/12 09:00", 8, "breve", false, null, null, "Estadual", "PNCP"),
  L("Prefeitura de Rondonópolis", "CC 031/2026", "Pavimentação urbana no bairro Jardim Atlântico", "Pavimentação urbana", "Rondonópolis", 215, 12640000, "15/12 09:00", 10, "breve", false, null, null, "Municipal", "Portal próprio"),
  L("Prefeitura de Sinop", "CC 018/2026", "Pavimentação e drenagem de vias urbanas no bairro Jardim Botânico", "Pavimentação urbana", "Sinop", 500, 9870412.33, "15/12 14:00", 10, "breve", false, null, ["fav", "Proposta enviada"], "Municipal", "PNCP"),
  L("SINFRA-MT", "CC 050/2026", "Recuperação de pontes de madeira na MT-208", "Ponte", "Alta Floresta", 790, 2950000, "16/12 09:00", 11, "breve", false, null, null, "Estadual", "PNCP"),
  L("DNIT", "PE 0312/2026", "Manutenção rodoviária (conservação) da BR-163/MT, do km 507 ao km 651", "Rodovia", "Sinop", 500, 41302554.8, "17/12 10:00", 12, "breve", false, null, ["fav", "Acompanhando"], "Federal", "Compras.gov.br"),
  L("DNIT", "PE 0331/2026", "Manutenção de pontes na BR-070/MT", "Ponte", "Barra do Garças", 510, 7780000, "18/12 10:00", 13, "breve", false, null, null, "Federal", "Compras.gov.br"),
  L("SINFRA-MT", "CC 049/2026", "Conservação rodoviária da MT-251, Chapada dos Guimarães", "Rodovia", "Chapada dos Guimarães", 65, 4380120, "21/12 09:00", 14, "breve", false, null, null, "Estadual", "PNCP"),
  L("Prefeitura de Várzea Grande", "CC 016/2026", "Ponte de concreto sobre o córrego Formigueiro", "Ponte", "Várzea Grande", 8, 3300000, "22/12 09:00", 15, "breve", false, null, null, "Municipal", "PNCP"),
  L("Prefeitura de Lucas do Rio Verde", "CC 015/2026", "Construção de centro de eventos", "Edificação", "Lucas do Rio Verde", 350, 11230000, "14/12 09:00", 9, "breve", false, null, null, "Municipal", "Portal próprio"),
  L("Prefeitura de Barra do Garças", "PE 044/2026", "Manutenção predial de unidades de saúde", "Edificação", "Barra do Garças", 510, 1840000, "07/12 08:00", 4, "critico", false, null, ["desc", "Tipo de obra", "26/11/2026"], "Municipal", "Portal próprio"),
  L("SINFRA-MT", "CC 052/2026", "Pavimentação da MT-417, trecho Juína – Castanheira", "Rodovia", "Juína", 735, 58700000, "07/01/2027 09:00", 24, null, false, null, null, "Estadual", "PNCP"),
  L("SINFRA-MT", "CC 053/2026", "Contenção de encosta na MT-251", "Contenção", "Chapada dos Guimarães", 65, "Sigiloso", "14/01/2027 09:00", 30, null, false, null, null, "Estadual", "PNCP"),
  L("SINFRA-MT", "CC 038/2026", "Implantação e pavimentação da MT-010, trecho Diamantino – São José do Rio Claro", "Rodovia", "Diamantino", 210, 87115230, "20/01/2027 09:00", 33, null, false, null, ["fav", "Acompanhando"], "Estadual", "PNCP"),
  L("SINFRA-MT", "CC 047/2026", "Restauração da MT-100 em Alto Araguaia", "Rodovia", "Alto Araguaia", 420, 21940000, "27/11 09:00", null, null, true, null, null, "Estadual", "PNCP"),
  L("DNIT", "PE 0298/2026", "Supervisão das obras na BR-158/MT", "Rodovia", "Água Boa", 730, 3950200, "26/11 10:00", null, null, true, null, null, "Federal", "Compras.gov.br"),
];
const GRANDE = [
  NOVAS[1], NOVAS[20], NOVAS[18],
  L("DNIT", "RDC 0187/2026", "Construção de viaduto no entroncamento da BR-070 com a BR-163, em Cuiabá", "Viaduto", "Cuiabá", 12, 63400000, "08/01/2027 09:00", 25, null, false, null, ["fav", "Em análise"], "Federal", "Compras.gov.br"),
  L("DNIT", "RDC 0150/2026", "Duplicação da BR-163/MT, segmento Sinop – Sorriso", "Rodovia", "Sinop", 500, 412600000, "03/11 09:00", null, null, true, null, null, "Federal", "Compras.gov.br"),
];

const FAIXAS_VALOR = [["ate-1mi", "Até R$ 1 mi", 1e6], ["1-10mi", "De R$ 1 a 10 mi", 1e7], ["10-50mi", "De R$ 10 a 50 mi", 5e7], ["50-150mi", "De R$ 50 a 150 mi", 1.5e8],
  ["150mi", "R$ 150 mi ou mais", Infinity]];
const FAIXAS_KM = [["ate-100", "Até 100 km", 100], ["100-300", "De 100 a 300 km", 300], ["300-600", "De 300 a 600 km", 600], ["acima-600", "Acima de 600 km", Infinity]];
const faixa = (v, fx, sem) => typeof v !== "number" ? sem : fx.find(([, , teto]) => v < teto || (fx === FAIXAS_KM && v <= teto))[0];
const FILTROS = [
  ["tipo", "Tipo de obra", l => l.tipo], ["modalidade", "Modalidade", l => l.modalidade], ["orgao", "Órgão", l => l.orgao], ["esfera", "Esfera", l => l.esfera],
  ["valor", "Valor", l => faixa(l.valor, FAIXAS_VALOR, "sem-valor"), [...FAIXAS_VALOR.map(([c, r]) => [c, r]), ["sem-valor", "Sem valor"]]],
  ["km", "Distância", l => faixa(l.km, FAIXAS_KM, "sem-km"), [...FAIXAS_KM.map(([c, r]) => [c, r]), ["sem-km", "Sem distância"]]],
  ["situacao", "Situação", l => l.encerrada ? "encerrada" : "em-aberto", [["em-aberto", "Em aberto"], ["encerrada", "Encerrada"]]],
  ["decisao", "Decisão", l => !l.dec ? "sem-decisao" : l.dec[0] === "fav" ? "favorita" : "descartada", [["favorita", "Favorita"], ["descartada", "Descartada"], ["sem-decisao", "Sem decisão"]]],
  ["portal", "Portal", l => l.portal],
];

const estado = { vista: "novas", q: "", ordem: "padrao", f: {} };
const brlv = v => typeof v === "number" ? brl(v) : v;
const semAcento = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const linhasDaVista = () => estado.vista === "novas" ? NOVAS : GRANDE;

function filtradas(menos) {
  const palavras = semAcento(estado.q).split(/\s+/).filter(Boolean);
  return linhasDaVista().filter(l => {
    const texto = semAcento([l.orgao, l.edital, l.objeto, l.cidade].join(" "));
    if (!palavras.every(p => texto.includes(p))) return false;
    return FILTROS.every(([nome, , val]) => nome === menos || !estado.f[nome] || val(l) === estado.f[nome]);
  });
}
function ordenadas(ls) {
  const r = [...ls], chave = d => d === null ? 9999 : d;
  if (estado.ordem === "prazo") r.sort((a, b) => a.encerrada - b.encerrada || chave(a.dias) - chave(b.dias));
  if (estado.ordem === "valor") r.sort((a, b) => a.encerrada - b.encerrada || (typeof b.valor === "number" ? b.valor : -1) - (typeof a.valor === "number" ? a.valor : -1));
  return r;
}

function campos() {
  document.getElementById("todas-campos").innerHTML = FILTROS.map(([nome, rotulo, val, fixas]) => {
    const conta = {}; filtradas(nome).forEach(l => { conta[val(l)] = (conta[val(l)] || 0) + 1; });
    const opcoes = fixas || [...new Set(linhasDaVista().map(val))].sort((a, b) => a.localeCompare(b, "pt-BR")).map(v => [v, v]);
    return '<label class="tod-campo"><span>' + rotulo + '</span><select data-filtro="' + nome + '"><option value="">Todos</option>' +
      opcoes.map(([v, r]) => '<option value="' + esc(v) + '"' + (estado.f[nome] === v ? " selected" : "") + ">" + esc(r) + " (" + (conta[v] || 0) + ")</option>").join("") + "</select></label>";
  }).join("") +
  '<label class="tod-campo"><span>Sessão de</span><input type="date" data-filtro="sessao_de"></label><label class="tod-campo"><span>Sessão até</span><input type="date" data-filtro="sessao_ate"></label>';
}

function decisao(l) {
  const nomeTxt = esc(l.orgao + " · " + l.edital);
  if (l.dec && l.dec[0] === "fav") return '<span class="tod-selo">Favorita</span><span class="tod-sub">' + l.dec[1] + "</span>";
  if (l.dec) return '<span class="tod-selo">Descartada</span><span class="tod-sub">' + l.dec[1] + ' · <span class="tod-num">' + l.dec[2] + "</span></span>" +
    '<button class="acao tod-acao" type="button" aria-label="Desfazer o descarte: ' + nomeTxt + '">Desfazer o descarte</button>';
  if (l.encerrada) return '<span class="traco">—</span>';
  return '<button class="acao forte" type="button" aria-label="Favoritar: ' + nomeTxt + '">Favoritar</button>';
}
function desenhar() {
  const ls = ordenadas(filtradas()), total = linhasDaVista().length;
  const nf = Object.values(estado.f).filter(Boolean).length, filtrou = nf > 0 || estado.q.trim() !== "" || estado.ordem !== "padrao";
  const palavra = n => n === 1 ? "licitação" : "licitações";
  document.getElementById("todas-n").textContent = filtrou && ls.length !== total ? ls.length + " de " + total + " " + palavra(total) : ls.length + " " + palavra(ls.length);
  document.getElementById("todas-limpar").hidden = !filtrou;
  const n = document.getElementById("todas-n-filtros"); n.hidden = nf === 0; n.textContent = nf;
  document.getElementById("todas-tabela").setAttribute("aria-label", estado.vista === "novas" ? "Licitações novas" : "Licitações de grande vulto");
  document.getElementById("todas-linhas").innerHTML = ls.length === 0
    ? '<tr><td class="tod-vazio" colspan="6">' + (total === 0 ? "Nenhuma licitação." : "Nenhuma licitação com esses filtros.") + "</td></tr>"
    : ls.map(l => '<tr' + (l.encerrada ? ' class="tod-encerrada"' : "") + '>' +
      '<th scope="row"><div class="tod-nome">' + (l.nota ? '<span class="tod-nota"><span class="so-leitor">Nota </span>' + l.nota + '</span>' : '') + '<a class="tod-lic" href="#" target="_blank" rel="noopener">' + esc(l.orgao) + ' · <span class="tod-lic__fim">' + esc(l.edital) + SV.ext +
      '</span><span class="so-leitor"> (abre em outra aba)</span></a></div><span class="tod-objeto">' + esc(l.objeto) + "</span></th>" +
      "<td>" + esc(l.tipo) + "</td>" +
      '<td><span class="tod-cidade">' + esc(l.cidade) + '/MT</span><span class="tod-sub tod-num">' + l.km.toLocaleString("pt-BR") + " km</span></td>" +
      '<td class="' + (typeof l.valor === "number" ? "tod-valor" : "tod-sem-valor") + '">' + brlv(l.valor) + "</td>" +
      '<td><span class="tod-data tod-num">' + l.sessao + "</span>" + (l.encerrada || l.dias === null ? "" : l.sit
        ? '<span class="selo ' + SELO[l.sit] + '">em ' + l.dias + " dias úteis</span>" : '<span class="tod-sub">em ' + l.dias + " dias úteis</span>") + "</td>" +
      '<td class="tod-c-decisao">' + decisao(l) + "</td></tr>").join("");
}

/* eventos: busca (espera a pessoa parar de digitar), filtros, ordem, vistas e o painel do filtro */
let espera;
document.getElementById("todas-busca").addEventListener("input", ev => { clearTimeout(espera); espera = setTimeout(() => { estado.q = ev.target.value; campos(); desenhar(); }, 300); });
document.getElementById("todas-campos").addEventListener("change", ev => {
  const s = ev.target.closest("select[data-filtro]"); if (!s) return;
  estado.f[s.dataset.filtro] = s.value; campos(); desenhar();
});
document.getElementById("todas-ordem").addEventListener("change", ev => { estado.ordem = ev.target.value; desenhar(); });
document.getElementById("todas-limpar").addEventListener("click", () => {
  estado.q = ""; estado.ordem = "padrao"; estado.f = {};
  document.getElementById("todas-busca").value = ""; document.getElementById("todas-ordem").value = "padrao"; campos(); desenhar();
});
const abre = document.getElementById("todas-abre-filtro"), painel = document.getElementById("todas-painel-filtro");
function filtro(aberto) { painel.hidden = !aberto; abre.setAttribute("aria-expanded", String(aberto)); }
abre.addEventListener("click", () => filtro(painel.hidden));
document.addEventListener("mousedown", ev => { if (!painel.hidden && !ev.target.closest("#pg-todas .filtro")) filtro(false); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !painel.hidden) { filtro(false); abre.focus(); } });
document.getElementById("todas-vistas").addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  location.hash = b.dataset.vista === "novas" ? "todas" : "todas?grande-vulto";
});
/* o recorte nao passa de uma vista para a outra: as listas sao outras */
AO_ABRIR["todas"] = () => {
  const v = location.hash.split("?")[1] === "grande-vulto" ? "grande-vulto" : "novas";
  if (v !== estado.vista) { estado.vista = v; estado.q = ""; estado.f = {}; estado.ordem = "padrao"; document.getElementById("todas-busca").value = ""; document.getElementById("todas-ordem").value = "padrao"; }
  document.querySelectorAll("#todas-vistas button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.vista === v)));
  document.getElementById("todas-caminho").textContent = v === "novas" ? "Todas" : "Grande vulto";
  document.title = (v === "novas" ? "Todas" : "Todas · Grande vulto") + " · protótipo TailAdmin";
  campos(); desenhar();
};
campos(); desenhar();

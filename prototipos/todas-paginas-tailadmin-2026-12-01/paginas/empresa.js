/* A pagina de uma empresa em Documentos: o cabecalho (nome, CNPJ, situacao e o ZIP) e tres abas. A aba vem do endereco
   (#empresa?aba=regularidade), como o aviso da regularidade leva direto a ela. Dado ficticio; hoje = 01/12/2026. */
const FORA = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.333 2.667h4v4M13.333 2.667l-6 6M11.333 9.333v3.334c0 .368-.298.666-.666.666H3.333a.667.667 0 01-.666-.666V5.333c0-.368.298-.666.666-.666h3.334"/></svg>';
/* [certidao, emissao, validade, selo [texto, tom], nota, digitada, pede acao, exigida] */
const CERTIDOES = [
  ["Estadual (SEFAZ/PGE-MT)", "30/09/2026", "28/11/2026", ["vencida", "ruim"], "", false, true, true],
  ["Trabalhista (CNDT)", "02/07/2026", "29/12/2026", ["vence em 28 dias", "alerta"], "", false, true, true],
  ["Federal (RFB/PGFN)", "03/08/2026", "30/01/2027", ["em dia", "bom"], "", false, false, true],
  ["FGTS (CRF)", "24/11/2026", "23/12/2026", ["em dia", "bom"], "", false, false, true],
  ["Municipal (Cuiabá)", "12/11/2026", "10/01/2027", ["em dia", "bom"], "positiva c/ efeito de negativa", true, false, true],
  ["Falência (TJMT)", "—", "—", ["não exigida", "neutro"], "", false, false, false],
];
document.getElementById("empresa-certidoes").innerHTML = CERTIDOES.map(([nome, em, val, [txt, tom], nota, digitada, pede, exigida]) => {
  const curto = nome.split(" (")[0], tem = em !== "—";
  return '<tr><th scope="row">' + nome + '</th><td class="em-num">' + (tem ? em : '<span class="em-traco">—</span>') + "</td>" +
    '<td class="em-num">' + (tem ? val : '<span class="em-traco">—</span>') + (digitada ? ' <span class="selo neutro">digitada</span>' : "") + "</td>" +
    '<td><span class="selo ' + tom + '">' + txt + "</span>" + (nota ? '<span class="em-nota">' + nota + "</span>" : "") + "</td>" +
    '<td class="em-c-acoes"><div class="em-acoes">' +
    (exigida ? '<a class="acao' + (pede ? " forte" : "") + '" href="#" aria-label="Emitir ' + curto + ' (abre o site do órgão)">' + FORA + "Emitir</a>" : "") +
    '<button class="acao" type="button" aria-label="Anexar certidão ' + curto + '">Anexar</button>' +
    (tem ? '<a class="acao" href="#" aria-label="Ver PDF da certidão ' + curto + '">Ver PDF</a>' : '<button class="acao" type="button" disabled aria-label="Ver PDF da certidão ' + curto + '">Ver PDF</button>') +
    "</div></td></tr>";
}).join("");

/* consorciadas: a situacao de cada uma e o sinal de cada certidao (forma e cor) */
const PONTO = { b: "bom", a: "alerta", r: "ruim", n: "neutro" };
const SIT = { b: "em dia", a: "vence em breve", r: "vencida ou falta", n: "não exigida" };
const CONSORCIADAS = [
  ["Lotufo Engenharia", "98.765.432/0001-10", ["1 vence em 5 dias", "alerta"], "bababn"],
  ["Construtora Parceira", "11.222.333/0001-44", ["1 falta", "ruim"], "rbbbnb"],
];
const CERTS = ["Federal", "FGTS", "CNDT", "Estadual", "Municipal", "Falência"];
document.getElementById("empresa-consorciadas").innerHTML = CONSORCIADAS.map(([nome, cnpj, [txt, tom], pts]) =>
  '<li><div class="em-cons__nome"><a href="#empresa">' + nome + '</a><span class="em-nota em-num">CNPJ ' + cnpj + "</span></div>" +
  '<span class="selo ' + tom + '">' + txt + "</span>" +
  '<ul class="em-pontos" aria-label="Certidões de ' + nome + '">' + [...pts].map((p, i) => '<li><i class="' + PONTO[p] + '" aria-hidden="true"></i>' + CERTS[i] +
    '<span class="so-leitor">: ' + SIT[p] + "</span></li>").join("") + "</ul></li>").join("");

/* abas */
const ABAS = ["certidoes", "regularidade", "garantia"];
const MAE = { certidoes: ["#certidoes", "Certidões"], regularidade: ["#regularidade", "Regularidade mensal"], garantia: ["#garantias", "Garantias"] };
function abrir(aba, foco) {
  ABAS.forEach(a => {
    const b = document.getElementById("empresa-aba-" + a);
    b.setAttribute("aria-selected", String(a === aba)); b.tabIndex = a === aba ? 0 : -1;
    document.getElementById("empresa-corpo-" + a).hidden = a !== aba;
  });
  /* o caminho volta para a pagina da area da aba */
  const mae = document.getElementById("empresa-mae"); mae.href = MAE[aba][0]; mae.textContent = MAE[aba][1];
  if (foco) document.getElementById("empresa-aba-" + aba).focus();
}
const abas = document.getElementById("empresa-abas");
abas.addEventListener("click", ev => { const b = ev.target.closest("button[data-aba]"); if (b) abrir(b.dataset.aba); });
abas.addEventListener("keydown", ev => {
  const i = ABAS.indexOf(document.activeElement.dataset.aba); if (i < 0) return;
  if (ev.key === "ArrowRight") abrir(ABAS[(i + 1) % 3], true);
  if (ev.key === "ArrowLeft") abrir(ABAS[(i + 2) % 3], true);
});
AO_ABRIR["empresa"] = () => {
  const aba = new URLSearchParams(location.hash.split("?")[1] || "").get("aba");
  abrir(ABAS.includes(aba) ? aba : "certidoes");
};
abrir("certidoes");

const pg = document.getElementById("pg-empresa");
pg.addEventListener("click", ev => { if (ev.target.closest(".em-acoes a, a.em-pdf")) ev.preventDefault(); });
document.getElementById("empresa-reg-form").addEventListener("submit", ev => ev.preventDefault());
document.getElementById("empresa-copiar").addEventListener("click", () => {
  navigator.clipboard?.writeText("12.345.678/0001-90").catch(() => {});
  document.getElementById("empresa-copiado").textContent = "CNPJ copiado";
});

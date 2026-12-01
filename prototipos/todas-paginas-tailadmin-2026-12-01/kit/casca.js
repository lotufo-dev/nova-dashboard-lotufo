/* ================= casca: menu por areas (o de hoje, navegacao.ts) e troca de pagina pelo endereco (#id) */
const I = {
  medicoes: "M9 4h6v3H9z M9 5H5v16h14V5h-4 M9 14l2 2 4-4",
  obras: "M4 21V9l8-6 8 6v12 M9 21v-7h6v7 M2 21h20",
  financeiro: "M5 20V11 M11 20V4 M17 20v-7 M2 20h20",
  prazos: "M4 6h16v15H4z M4 10h16 M8 3v4 M16 3v4",
  orgaos: "M3 21h18 M6 21V11 M10 21V11 M14 21V11 M18 21V11 M3 11l9-7 9 7z",
  licitacoes: "M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6",
  documentos: "M3 6h6l2 2h10v11H3z",
  admin: "M4 6h9 M17 6h3 M4 12h3 M11 12h9 M4 18h11 M19 18h1 M15 4v4 M9 10v4 M17 16v4",
  conta: "M12 12a4 4 0 100-8 4 4 0 000 8z M4 21c0-4 4-6 8-6s8 2 8 6",
  ancora: "M12 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M12 8v13 M8 11h8 M4.5 14a7.5 7.5 0 0015 0",
};
const I20 = { inicio: "M3.333 4.583c0-.69.56-1.25 1.25-1.25H7.5c.69 0 1.25.56 1.25 1.25V7.5c0 .69-.56 1.25-1.25 1.25H4.583c-.69 0-1.25-.56-1.25-1.25V4.583zM3.333 12.5c0-.69.56-1.25 1.25-1.25H7.5c.69 0 1.25.56 1.25 1.25v2.917c0 .69-.56 1.25-1.25 1.25H4.583c-.69 0-1.25-.56-1.25-1.25V12.5zM11.25 4.583c0-.69.56-1.25 1.25-1.25h2.917c.69 0 1.25.56 1.25 1.25V7.5c0 .69-.56 1.25-1.25 1.25H12.5c-.69 0-1.25-.56-1.25-1.25V4.583zM11.25 12.5c0-.69.56-1.25 1.25-1.25h2.917c.69 0 1.25.56 1.25 1.25v2.917c0 .69-.56 1.25-1.25 1.25H12.5c-.69 0-1.25-.56-1.25-1.25V12.5z", busca: "M14.382 14.383l3.325 3.326m-1.249-8.334a7.082 7.082 0 01-7.083 7.081 7.082 7.082 0 110-14.163 7.082 7.082 0 017.083 7.082z",
  sino: "M9.861 1.876v1.25m0 0a5.625 5.625 0 015.625 5.625v6.041H4.236V8.751a5.625 5.625 0 015.625-5.625zm-1.25 14.166h2.5m-7.917-2.5h13.334", seta: "M4.792 7.396L10 12.604l5.208-5.208" };
const ico = (n, cls) => '<svg class="i' + (cls ? " " + cls : "") + '" viewBox="' + (I20[n] ? "0 0 20 20" : "0 0 24 24") + '" aria-hidden="true"><path d="' + (I20[n] || I[n]) + '"/></svg>';
const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* As areas e paginas do menu de hoje (navegacao.ts, perfil administrador). Pagina com endereco "http..." e' um prototipo
   aprovado que mora em outro artifact. */
const AREAS = [
  ["inicio", "Início", [["https://claude.ai/artifact/UD98p8S9crzS3wU4KYNNRF", "Início"]]],
  ["medicoes", "Medições", [["https://claude.ai/artifact/BFbh39tSN82MhDZKGsa8XA", "Medições"], ["resumo-medicoes", "Resumo das medições"]]],
  ["obras", "Obras", [["obras", "Obras"]]],
  ["financeiro", "Financeiro", [["fechamento", "Fechamento"], ["em-aberto", "Em aberto"]]],
  ["prazos", "Prazos e avisos", [["avisos", "Avisos"]]],
  ["orgaos", "Órgãos", [["siga", "SIGA"]]],
  ["licitacoes", "Licitações", [["triagem", "Triagem"], ["favoritas", "Favoritas"], ["todas", "Todas"], ["resultados", "Resultados"], ["fontes", "Fontes"]]],
  ["documentos", "Documentos", [["certidoes", "Certidões"], ["regularidade", "Regularidade mensal"], ["garantias", "Garantias"]]],
];
const SISTEMA = [["ancora", "Âncoras DocuSign", "ancoras"], ["admin", "Administração", "admin"], ["conta", "Minha conta", "conta"]];

const ehFora = id => id.startsWith("http");
function areaHtml([icone, nome, paginas]) {
  if (paginas.length === 1 && paginas[0][1] === nome) {
    const [id] = paginas[0];
    return '<li><a class="item" data-pg="' + id + '" href="' + (ehFora(id) ? id + '" target="_blank" rel="noopener' : "#" + id) + '">' + ico(icone) + "<span>" + nome + "</span></a></li>";
  }
  return '<li><button class="item" type="button" aria-expanded="false" data-area="' + icone + '">' + ico(icone) + "<span>" + nome + "</span>" + ico("seta", "seta") + "</button>" +
    '<ul class="sub" hidden>' + paginas.map(([id, rot]) => '<li><a class="sub__item" data-pg="' + id + '" href="' + (ehFora(id) ? id + '" target="_blank" rel="noopener' : "#" + id) + '">' + rot + "</a></li>").join("") + "</ul></li>";
}
document.getElementById("itens-menu").innerHTML = AREAS.map(areaHtml).join("");
document.getElementById("itens-sistema").innerHTML = SISTEMA.map(([icone, nome, id]) => '<li><a class="item" data-pg="' + id + '" href="#' + id + '">' + ico(icone) + "<span>" + nome + "</span></a></li>").join("");
document.getElementById("abre-menu").innerHTML = '<svg width="16" height="12" viewBox="0 0 16 12" fill="none" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M0.583 1C0.583 0.586 0.919 0.25 1.333 0.25H14.667C15.081 0.25 15.417 0.586 15.417 1C15.417 1.414 15.081 1.75 14.667 1.75L1.333 1.75C0.919 1.75 0.583 1.414 0.583 1ZM0.583 11C0.583 10.586 0.919 10.25 1.333 10.25L14.667 10.25C15.081 10.25 15.417 10.586 15.417 11C15.417 11.414 15.081 11.75 14.667 11.75L1.333 11.75C0.919 11.75 0.583 11.414 0.583 11ZM1.333 5.25C0.919 5.25 0.583 5.586 0.583 6C0.583 6.414 0.919 6.75 1.333 6.75L8 6.75C8.414 6.75 8.75 6.414 8.75 6C8.75 5.586 8.414 5.25 8 5.25L1.333 5.25Z" fill="currentColor"/></svg>';
document.getElementById("ico-busca").innerHTML = ico("busca");
document.getElementById("sino").innerHTML = ico("sino");
document.getElementById("sino").addEventListener("click", () => { location.hash = "avisos"; });
document.getElementById("pessoa-nome").insertAdjacentHTML("beforeend", ico("seta"));

const largo = () => matchMedia("(min-width: 1280px)").matches;
const botaoMenu = document.getElementById("abre-menu"), veu = document.getElementById("veu");
function menu(aberto) { document.body.classList.toggle("menu-aberto", aberto); veu.hidden = !aberto; botaoMenu.setAttribute("aria-expanded", String(aberto)); }
botaoMenu.addEventListener("click", () => { if (largo()) document.body.classList.toggle("recolhido"); else menu(!document.body.classList.contains("menu-aberto")); });
veu.addEventListener("click", () => menu(false));
document.getElementById("menu").addEventListener("click", ev => {
  const area = ev.target.closest("button[data-area]");
  if (area) { const sub = area.nextElementSibling; sub.hidden = !sub.hidden; area.setAttribute("aria-expanded", String(!sub.hidden)); return; }
  if (ev.target.closest("a[data-pg]") && !largo()) menu(false);
});
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && document.body.classList.contains("menu-aberto")) menu(false); });

/* Troca de pagina. Cada pagina e' <section class="pg" id="pg-ID" data-menu="ITEM-DO-MENU"> (data-menu so' na pagina de
   detalhe, que acende o item da lista de onde se chega a ela). A pagina que precisa redesenhar ao abrir registra
   AO_ABRIR["ID"] = () => {...}. */
const AO_ABRIR = {};
function abrirPagina() {
  const secoes = [...document.querySelectorAll("section.pg")];
  const id = location.hash.slice(1).split("?")[0];
  const alvo = secoes.find(s => s.id === "pg-" + id) || secoes[0];
  secoes.forEach(s => { s.hidden = s !== alvo; });
  const item = alvo.dataset.menu || alvo.id.slice(3);
  document.querySelectorAll("#menu [data-pg]").forEach(a => { if (a.dataset.pg === item) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  document.querySelectorAll("#menu button[data-area]").forEach(b => {
    const tem = !!b.nextElementSibling.querySelector('[aria-current="page"]');
    b.classList.toggle("ativa", tem);
    if (tem) { b.nextElementSibling.hidden = false; b.setAttribute("aria-expanded", "true"); }
  });
  document.title = (alvo.dataset.titulo || "Lotufo") + " · protótipo TailAdmin";
  AO_ABRIR[alvo.id.slice(3)]?.();
  window.scrollTo(0, 0);
}
addEventListener("hashchange", abrirPagina);

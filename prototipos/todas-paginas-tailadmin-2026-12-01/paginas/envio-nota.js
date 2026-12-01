/* Envio da nota: o ultimo passo da medicao, o e-mail ao orgao (SINFRA: medicao e reajuste no mesmo e-mail, sem carta).
   Referencia: Ticket Reply (o cartao da conversa e o de detalhes ao lado) e os anexos de Inbox Details. Dados fictícios;
   destinatario aparece pelo papel, nunca pelo e-mail. */
const ANEXOS = [
  ["NFS-e 2318 medição.pdf", "PDF", "182 KB"], ["NFS-e 2319 reajuste.pdf", "PDF", "176 KB"], ["Certidões Lotufo.pdf", "PDF", "1,2 MB"],
  ["Boletim de medição 12.pdf", "PDF", "640 KB"], ["Relatório de medição assinado.zip", "ZIP", "1,9 MB"],
];
const JUNTO = [
  ["Notas fiscais", [["NF 2318 · medição", "Cuiabá", "R$ 1.184.650,40", "ok"], ["NF 2319 · reajuste", "Cuiabá", "R$ 228.229,70", "ok"]]],
  ["Certidões", [["CND Federal", "vence 14/01/2027", null, "ok"], ["CND Estadual", "vence 02/02/2027", null, "ok"], ["CND Municipal", "vence 19/12/2026", null, "aviso"], ["FGTS", "vence 21/12/2026", null, "ok"], ["CNDT", "vence 30/04/2027", null, "ok"]]],
  ["Documentos", [["Relatório de medição assinado", null, null, "ok"], ["Regularidade fiscal de novembro de 2026", null, null, "falta"]]],
];
const ICONE_ARQ = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7z M14 3v4h4 M9 13h6 M9 17h6"/></svg>';
const BAIXAR = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.3v9.2 M6.2 8.8L10 12.5l3.8-3.7 M3.3 13.3v2.5c0 .5.4.9.9.9h11.6c.5 0 .9-.4.9-.9v-2.5"/></svg>';
const GLIFO = {
  ok: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M5.5 8.2l1.8 1.8 3.2-3.5"/></svg>',
  aviso: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.8V8l2.2 1.4"/></svg>',
  falta: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 5v3.5 M8 11h.01"/></svg>',
};
const LIDO = { ok: "pronto", aviso: "vence em breve", falta: "falta" };

document.getElementById("envio-nota-anexos").innerHTML = ANEXOS.map(([n, t, s]) => '<li class="env-anexo"><span class="env-anexo__icone">' + ICONE_ARQ + '</span><span class="env-anexo__texto"><span class="env-anexo__nome" title="' + n + '">' + n +
  '</span><span class="env-anexo__tam">' + t + " · " + s + '</span></span><a class="env-anexo__baixar" href="#envio-nota" aria-label="Baixar ' + n + '">' + BAIXAR + "</a></li>").join("");

document.getElementById("envio-nota-junto").innerHTML = JUNTO.map(([t, itens]) => {
  const ok = itens.filter(i => i[3] !== "falta").length, tudo = ok === itens.length;
  return '<div class="env-grupo"><div class="env-grupo__cab"><h3>' + t + '</h3><span class="selo ' + (tudo ? "bom" : "alerta") + '">' + ok + " de " + itens.length + "</span></div><ul>" +
    itens.map(([r, apoio, v, e]) => '<li class="env-item env-item--' + e + '">' + GLIFO[e] + '<span class="so-leitor">' + LIDO[e] + ': </span><span class="env-item__texto">' + r +
      (apoio ? "<small>" + apoio + "</small>" : "") + "</span>" + (v ? '<span class="env-item__valor">' + v + "</span>" : "") +
      (e === "falta" ? '<label class="btn btn--contorno btn--peq env-item__anexar">Anexar<input type="file" class="so-leitor" accept="application/pdf" aria-label="Anexar ' + r + '"></label>' : "") + "</li>").join("") + "</ul></div>";
}).join("");

/* juntar outra nota da obra; Cco; o assunto cresce com o texto; o envio pede o "Para" e o assunto */
const juntar = document.getElementById("envio-nota-juntar"), outras = document.getElementById("envio-nota-outras");
juntar.addEventListener("click", () => { outras.hidden = !outras.hidden; juntar.setAttribute("aria-expanded", String(!outras.hidden)); });
document.querySelector("#pg-envio-nota [data-fecha-outras]").addEventListener("click", () => { outras.hidden = true; juntar.setAttribute("aria-expanded", "false"); juntar.focus(); });
document.getElementById("envio-nota-abre-cco").addEventListener("click", ev => { document.getElementById("envio-nota-linha-cco").hidden = false; ev.currentTarget.hidden = true; });
document.querySelectorAll("#pg-envio-nota .env-chip button").forEach(b => b.addEventListener("click", () => b.parentElement.remove()));
const assunto = document.getElementById("envio-nota-assunto");
function crescer() { assunto.style.height = "auto"; assunto.style.height = assunto.scrollHeight + "px"; }
assunto.addEventListener("input", () => { assunto.value = assunto.value.replace(/[\r\n]+/g, " "); crescer(); });
assunto.addEventListener("keydown", ev => { if (ev.key === "Enter") ev.preventDefault(); });
AO_ABRIR["envio-nota"] = crescer;
document.getElementById("envio-nota-compor").addEventListener("submit", ev => ev.preventDefault());
document.getElementById("envio-nota-link").addEventListener("submit", ev => ev.preventDefault());

// Auditoria visual de uma tela aberta (acabamento do redesenho, #717): o que o olho acharia numa captura, achado
// pela conta. `capturar.mjs` chama em cada tela e largura; sai como aviso (com `--estrito`, como problema).
//
// Acha: texto cortado por uma caixa; texto fora da vista (passa da borda da janela sem caixa que role); texto fora do
// cartao (passa da borda esquerda ou direita do .k-cartao em que esta', #994: embaixo de uma coluna presa); um texto
// por cima de outro; letra fora da familia ou dos tamanhos das variaveis de `frontend/src/tokens.css`; e canto
// arredondado (a fundacao so' tem o avatar redondo). A tela na identidade TA (raiz com `data-identidade="ta"`, docs/adr/0019)
// e' auditada pela escala dela: Outfit, os tamanhos e os raios de `frontend/src/ta-tokens.css`. Texto com reticencias e' corte de proposito e sai a parte,
// menos o que perde o comeco (#994: as reticencias so' cortam o fim; o que sobra pela esquerda e' texto cortado).
// Com uma janela aberta (<dialog>), olha so' a janela: o resto esta' atras do veu. Desde a #1012, tambem o acabamento:
// texto abaixo do contraste minimo, mais de um botao cheio na mesma area e italico sem motivo.

// Os tamanhos de letra de `tokens.css` em px (1rem = 16): mini, meta, corpo, titulo de bloco e valor menor, marca,
// valor, numero e titulo da pagina. O que usa clamp() (os valores do Inicio) fica entre dois deles e entra em
// TAMANHO_LIVRE, com o motivo.
const TAMANHOS = [12, 14, 16, 19.2, 22, 23.04, 27.648, 33.184];
const FAMILIAS = ["Archivo", "Barlow Condensed", "Barlow Semi Condensed"];
// seletores cujo tamanho de letra e' calculado pela largura da caixa (clamp com cqi) ou relativo ao texto em volta
// A identidade TA (ta-tokens.css): Outfit; 12, 14, 16, 18, 20 e 24 px, o L do logo (1,2 rem = 19,2) e o valor de 36 do grafico;
// cantos de 6, 8, 10, 12 e 16 px, a pilula (999 px) e o redondo (50%).
const FAMILIAS_TA = ["Outfit"];
const TAMANHOS_TA = [12, 14, 16, 18, 19.2, 20, 24, 36];
const RAIOS_TA = [6, 8, 10, 12, 16];
const TAMANHO_LIVRE = ".pag-numeros__valor, code";
const TAMANHO_LIVRE_TA = "code";

export async function auditar(pagina) {
  return pagina.evaluate(({ TAMANHOS, FAMILIAS, TAMANHO_LIVRE, FAMILIAS_TA, TAMANHOS_TA, RAIOS_TA, TAMANHO_LIVRE_TA }) => {
    const ta = !!document.querySelector('[data-identidade="ta"]');
    const familias = ta ? FAMILIAS_TA : FAMILIAS, tamanhos = ta ? TAMANHOS_TA : TAMANHOS, livre = ta ? TAMANHO_LIVRE_TA : TAMANHO_LIVRE;
    const achados = [];
    const vistos = new Set();
    const classeDe = el => (typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\s+/).join(".") : "");
    const achar = (tipo, el, texto, detalhe) => {
      const onde = el.tagName.toLowerCase() + classeDe(el);
      const chave = `${tipo}|${onde}|${detalhe ?? ""}`;
      if (vistos.has(chave)) return;
      vistos.add(chave);
      achados.push({ tipo, onde, texto: (texto ?? "").replace(/\s+/g, " ").trim().slice(0, 60), detalhe: detalhe ?? "" });
    };
    const larguraDaJanela = document.documentElement.clientWidth;
    const raiz = document.querySelector("dialog[open]") ?? document.body;
    const estilos = new Map();
    const estilo = el => { let s = estilos.get(el); if (!s) { s = getComputedStyle(el); estilos.set(el, s); } return s; };

    // caixa que rola de lado (tabela larga dentro da propria caixa): permitido, mas fica dito para quem confere
    for (const el of raiz.querySelectorAll("*")) {
      const s = estilo(el);
      if (/auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && el.tagName !== "MAIN") {
        achar("caixa rolando de lado", el, "", `${el.scrollWidth} px de conteúdo em ${el.clientWidth} px`);
      }
    }

    // cantos: na fundacao antiga so' o avatar e' redondo (--raio-avatar); a caixa de opcao (radio) e' do navegador.
    // Na TA vale a escala de raios, mais a pilula e o redondo.
    for (const el of raiz.querySelectorAll("*")) {
      const s = estilo(el), b = el.getBoundingClientRect();
      if (b.width < 2 || b.height < 2 || s.visibility === "hidden") continue;
      if (ta) {
        const raio = s.borderTopLeftRadius, px = parseFloat(raio);
        if (px > 0 && el.type !== "radio" && !raio.includes("%") && px < 999 && !RAIOS_TA.some(r => Math.abs(r - px) < 0.5)) {
          achar("canto fora da escala", el, "", raio);
        }
      } else if (parseFloat(s.borderTopLeftRadius) > 0 && !/avatar/.test(String(el.className)) && el.type !== "radio") {
        achar("canto arredondado", el, "", s.borderTopLeftRadius);
      }
    }

    const caminhante = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
    const caixas = [];
    for (let no = caminhante.nextNode(); no; no = caminhante.nextNode()) {
      const texto = no.textContent.trim();
      const pai = no.parentElement;
      if (!texto || !pai || ["SCRIPT", "STYLE", "OPTION", "TITLE", "NOSCRIPT"].includes(pai.tagName) || pai.closest("svg")) continue;
      // dentro de <details> fechado o texto tem caixa mas nao aparece
      if (typeof pai.checkVisibility === "function" && !pai.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const faixa = document.createRange();
      faixa.selectNodeContents(no);
      const linhas = [...faixa.getClientRects()].filter(r => r.width > 1 && r.height > 1);
      if (!linhas.length) continue;
      // O que os ancestrais deixam ver: caixa que corta (hidden, clip) ou que rola (auto, scroll). Fixo e grudado
      // ficam fora da comparacao de sobreposicao (aviso flutuante, cabecalho preso).
      let invisivel = false, flutua = false, reticencias = false;
      const cortes = [];
      for (let a = pai; a && a !== document.documentElement; a = a.parentElement) {
        const s = estilo(a);
        if (s.visibility === "hidden" || s.opacity === "0") { invisivel = true; break; }
        if (s.position === "fixed" || s.position === "sticky") flutua = true;
        if (s.textOverflow === "ellipsis") reticencias = true;
        const x = s.overflowX, y = s.overflowY;
        if (x !== "visible" || y !== "visible") {
          cortes.push({ el: a, caixa: a.getBoundingClientRect(), cortaX: /hidden|clip/.test(x), cortaY: /hidden|clip/.test(y),
            rolaX: /auto|scroll/.test(x), rolaY: /auto|scroll/.test(y) });
        }
      }
      if (invisivel) continue;
      let aVista = false;
      for (const linha of linhas) {
        const v = { e: linha.left, d: linha.right, t: linha.top, b: linha.bottom };
        let some = false, rolando = false;
        for (const c of cortes) {
          const antes = { ...v };
          if (c.cortaX || c.rolaX) { v.e = Math.max(v.e, c.caixa.left); v.d = Math.min(v.d, c.caixa.right); }
          if (c.cortaY || c.rolaY) { v.t = Math.max(v.t, c.caixa.top); v.b = Math.min(v.b, c.caixa.bottom); }
          // sr-only, rotulo do menu recolhido, linha rolada para fora: escondido de proposito
          if (v.d - v.e < 2 || v.b - v.t < 2) { some = true; break; }
          const cortouX = antes.d - v.d > 1.5 || v.e - antes.e > 1.5;
          const cortouY = antes.b - v.b > 3 || v.t - antes.t > 3;
          if ((cortouX && c.rolaX) || (cortouY && c.rolaY)) rolando = true;
          else if ((cortouX && c.cortaX) || (cortouY && c.cortaY)) {
            achar(reticencias && !(v.e - antes.e > 1.5) ? "texto com reticências" : "texto cortado", pai, texto,
              "pela caixa " + c.el.tagName.toLowerCase() + classeDe(c.el).split(".").slice(0, 2).join("."));
          }
        }
        if (some) continue;
        aVista = true;
        if (!rolando && !flutua && (v.d > larguraDaJanela + 1 || v.e < -1)) {
          achar("texto fora da vista", pai, texto, `de ${Math.round(v.e)} a ${Math.round(v.d)} px numa janela de ${larguraDaJanela}`);
        }
        const cartao = rolando || flutua ? null : pai.closest(".k-cartao")?.getBoundingClientRect();
        if (cartao && (v.d > cartao.right + 1 || v.e < cartao.left - 1)) {
          achar("texto fora do cartão", pai, texto, `de ${Math.round(v.e)} a ${Math.round(v.d)} px num cartão de ${Math.round(cartao.left)} a ${Math.round(cartao.right)}`);
        }
        if (!flutua) caixas.push({ ...v, no, pai, texto });
      }
      if (!aVista) continue;
      const s = estilo(pai);
      const familia = s.fontFamily.split(",")[0].replace(/["']/g, "").trim();
      const tamanho = parseFloat(s.fontSize);
      if (!familias.includes(familia)) achar("letra fora da família", pai, texto, familia);
      if (!tamanhos.some(t => Math.abs(t - tamanho) < 0.2) && !pai.closest(livre)) {
        achar("tamanho de letra solto", pai, texto, `${Math.round(tamanho * 100) / 100}px`);
      }
    }
    // Acabamento por tela (#1012): contraste do texto, uma acao principal por area e itálico solto.
    // Contraste: a cor do texto contra o primeiro fundo pintado de baixo dele, pela conta da WCAG 2.1 (4,5:1; 3:1 no
    // texto grande, de 24 px ou de 18,66 px em negrito). Texto desligado e o glifo decorativo (aria-hidden) ficam fora.
    const rgb = cor => { const m = cor.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const luz = ({ r, g, b }) => { const c = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b); };
    const fundoDe = el => {
      for (let a = el; a; a = a.parentElement) {
        const f = rgb(estilo(a).backgroundColor);
        if (f && f.a >= 0.99) return f;
        if (estilo(a).backgroundImage !== "none") return null;   // gradiente ou imagem: a conta nao vale
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    for (const { pai, texto } of caixas) {
      if (pai.closest("[aria-hidden='true'], :disabled, [aria-disabled='true'], [contenteditable]")) continue;
      if (pai.closest("label")?.querySelector(":disabled")) continue;   // rotulo de opcao desligada (WCAG 1.4.3 a isenta)
      const s = estilo(pai), cor = rgb(s.color), fundo = fundoDe(pai);
      if (!cor || !fundo || cor.a < 0.99 || parseFloat(s.opacity) < 1) continue;
      const [l1, l2] = [luz(cor), luz(fundo)].sort((x, y) => y - x), razao = (l1 + 0.05) / (l2 + 0.05);
      const px = parseFloat(s.fontSize), grande = px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700);
      if (razao < (grande ? 3 : 4.5)) achar("contraste baixo", pai, texto, `${razao.toFixed(2)}:1 (${s.color} sobre rgb(${fundo.r}, ${fundo.g}, ${fundo.b}))`);
      if (s.fontStyle === "italic" && !pai.closest("[contenteditable], i, em, cite")) achar("itálico solto", pai, texto);
    }
    // Uma so' acao principal (botao cheio) por area: cartao, janela ou o alto da pagina. O botao cheio de linha de
    // tabela e o desligado nao contam.
    const areas = new Map();
    for (const b of raiz.querySelectorAll(".k-botao--cheio, .btn--primario")) {
      const r = b.getBoundingClientRect();
      if (r.width < 2 || b.disabled || b.getAttribute("aria-disabled") === "true" || b.closest("tr")) continue;
      if (typeof b.checkVisibility === "function" && !b.checkVisibility({ checkVisibilityCSS: true })) continue;
      const area = b.closest("dialog, .k-cartao, .cartao, .k-cabeca-pagina, form, main") ?? raiz;
      areas.set(area, [...(areas.get(area) ?? []), b]);
    }
    for (const [area, botoes] of areas) {
      if (botoes.length > 1) achar("mais de uma ação principal", area, botoes.map(b => b.textContent.trim()).join(" | "), `${botoes.length} botões cheios`);
    }
    // Cantos concentricos (#1012): a caixa arredondada encostada no canto de outra arredondada tem o raio de fora menos
    // a folga entre as duas (com 1 px de tolerancia). Folga de metade do raio de fora ou mais deixa o de dentro livre
    // (o olho ja' nao liga os dois cantos), e a caixa que flutua (dica, lista solta) nao esta' dentro de verdade.
    if (ta) {
      for (const el of raiz.querySelectorAll("*")) {
        const rIn = parseFloat(estilo(el).borderTopLeftRadius), b = el.getBoundingClientRect();
        if (!(rIn > 0) || rIn >= 999 || b.width < 2 || b.height < 2 || estilo(el).borderTopLeftRadius.includes("%")) continue;
        let fora = null;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const r = parseFloat(estilo(a).borderTopLeftRadius);
          // a caixa de fora so' conta se o canto dela aparece: borda ou fundo pintado
          const sa = estilo(a), pintada = parseFloat(sa.borderTopWidth) > 0 || !/transparent|rgba\(.*, 0\)$/.test(sa.backgroundColor);
          if (r > 0 && r < 999 && pintada) { fora = a; break; }
        }
        if (!fora) continue;
        const f = fora.getBoundingClientRect(), rOut = parseFloat(estilo(fora).borderTopLeftRadius);
        const folga = Math.max(b.left - f.left, b.top - f.top);
        if (folga < 0 || folga >= rOut / 2 || /absolute|fixed/.test(estilo(el).position) || Math.abs(b.left - f.left - (b.top - f.top)) > 2) continue;
        const certo = rOut - folga;
        if (Math.abs(rIn - certo) > 1) achar("canto não concêntrico", el, "", `${rIn}px dentro de ${rOut}px com ${Math.round(folga)}px de folga: pede ${Math.round(certo)}px`);
      }
    }
    // Um sistema so' de botoes: na tela da TA, o botao da fundacao antiga (.btn) so' vale dentro da ilha .ta-legado
    if (ta) {
      for (const b of raiz.querySelectorAll(".btn")) {
        if (b.closest(".ta-legado") || b.getBoundingClientRect().width < 2) continue;
        achar("botão fora do kit", b, b.textContent);
      }
    }
    // Uma caixa com fundo proprio que cobre a outra (menu aberto, lista suspensa) nao e' texto sobreposto: o de
    // baixo esta' tampado de proposito. Sobe do texto ate' o ancestral comum procurando fundo pintado.
    const tampa = (deCima, deBaixo) => {
      for (let a = deCima; a && !a.contains(deBaixo); a = a.parentElement) {
        const cor = estilo(a).backgroundColor;
        if (cor && cor !== "transparent" && !/rgba\(.*, 0\)$/.test(cor)) return true;
      }
      return false;
    };
    // um texto por cima de outro: duas linhas de texto, de nos diferentes, que se cruzam
    for (let i = 0; i < caixas.length; i++) {
      const a = caixas[i];
      for (let j = i + 1; j < caixas.length; j++) {
        const b = caixas[j];
        if (a.no === b.no) continue;
        const x = Math.min(a.d, b.d) - Math.max(a.e, b.e), y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (x <= 3 || y <= 4 || tampa(a.pai, b.pai) || tampa(b.pai, a.pai)) continue;
        achar("texto sobreposto", a.pai, a.texto, `com "${b.texto.slice(0, 40)}"`);
      }
    }
    return achados;
  }, { TAMANHOS, FAMILIAS, TAMANHO_LIVRE, FAMILIAS_TA, TAMANHOS_TA, RAIOS_TA, TAMANHO_LIVRE_TA });
}

/** Os achados que reprovam com `--estrito`. As reticencias sao corte de proposito e so' entram no resumo. */
export const REPROVA = ["texto cortado", "texto fora da vista", "texto fora do cartão", "texto sobreposto", "letra fora da família",
  "tamanho de letra solto", "canto arredondado", "canto fora da escala", "contraste baixo", "mais de uma ação principal",
  "itálico solto", "botão fora do kit"];

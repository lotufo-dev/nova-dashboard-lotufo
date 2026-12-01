#!/usr/bin/env bash
# Monta o prototipo: kit + paginas. uso: ./montar.sh [saida.html] [id ...]  (sem ids: todas as paginas de paginas/)
set -e
cd "$(dirname "$0")"
saida=${1:-prototipo/index.html}; shift || true
ids=("$@")
if [ ${#ids[@]} -eq 0 ]; then ids=($(cat ordem.txt 2>/dev/null)); for f in paginas/*.html; do b=$(basename "$f" .html); [[ " ${ids[*]} " == *" $b "* ]] || ids+=("$b"); done; fi
mkdir -p "$(dirname "$saida")"
{
  echo '<title>Lotufo · protótipo TailAdmin</title>'
  echo '<meta name="claude:viewport-fit-sides" content="cover">'
  echo '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&display=swap">'
  echo '<style>'
  cat kit/casca.css kit/menu.css kit/comum.css
  for i in "${ids[@]}"; do [ -f "paginas/$i.css" ] && { echo "/* ---------------- pagina $i */"; cat "paginas/$i.css"; }; done
  cat kit/casca-media.css
  echo '</style>'
  cat kit/topo.html
  for i in "${ids[@]}"; do [ -f "paginas/$i.html" ] && { cat "paginas/$i.html"; echo; }; done
  echo '  </main>'
  echo '</div>'
  echo '<script>'
  cat kit/casca.js
  for i in "${ids[@]}"; do [ -f "paginas/$i.js" ] && { echo "/* ---------------- pagina $i */"; echo "(() => {"; cat "paginas/$i.js"; echo "})();"; }; done
  echo 'abrirPagina();'
  echo '</script>'
} > "$saida"
echo "montado: $saida (${ids[*]})"

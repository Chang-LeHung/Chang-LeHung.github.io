// Auto-fit overflowing slides by scaling --slide-scale down smoothly so text
// reflows across the full width rather than clipping at the 4:3 frame edge.
(function () {
  function fits(sec, maxH, maxW) {
    if (sec.scrollHeight > maxH + 1 || sec.scrollWidth > maxW + 1) return false;
    var pres = sec.querySelectorAll('pre.code-body');
    for (var i = 0; i < pres.length; i++) {
      if (pres[i].scrollWidth > pres[i].clientWidth + 2) return false;
    }
    return true;
  }

  window.bellpressFitSlide = function (deck, root) {
    if (!deck || !root) return;
    if (root.dataset.autoFit === 'false' || root.classList.contains('pdf')) return;
    var sec = deck.getCurrentSlide && deck.getCurrentSlide();
    if (!sec || sec.classList.contains('deck-cover')) return;
    var cfg = (deck.getConfig && deck.getConfig()) || {};
    var maxH = cfg.height || 768;
    var maxW = cfg.width || 1024;

    sec.style.removeProperty('--slide-scale');
    if (fits(sec, maxH, maxW)) return;

    var base = parseFloat(getComputedStyle(root).getPropertyValue('--deck-font-scale')) || 1;
    var lo = 0.58;
    var hi = base;
    var best = lo;
    for (var step = 0; step < 8; step++) {
      var mid = (lo + hi) / 2;
      sec.style.setProperty('--slide-scale', mid.toFixed(3));
      if (fits(sec, maxH, maxW)) {
        best = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    sec.style.setProperty('--slide-scale', best.toFixed(3));
  };
})();

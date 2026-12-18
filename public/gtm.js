/* Google Tag Manager loader (external file so Content-Security-Policy can ban inline scripts).
 * Loads GTM-P4ZXJNPJ ONLY on the verified consumer production domain (radaa.app / www.radaa.app)
 * so staging, preview, and local deployments never contaminate production analytics. */
(function (w, d, s, l, i) {
  var host = (w.location && w.location.hostname ? w.location.hostname : '').toLowerCase();
  if (host !== 'radaa.app' && host !== 'www.radaa.app') return;
  if (w['__radaa_gtm_loaded_' + i]) return;
  if (d.querySelector && d.querySelector('script[src*="googletagmanager.com/gtm.js?id=' + i + '"]')) return;
  w['__radaa_gtm_loaded_' + i] = true;
  w[l] = w[l] || [];
  w[l].push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
  var f = d.getElementsByTagName(s)[0],
    j = d.createElement(s),
    dl = l !== 'dataLayer' ? '&l=' + l : '';
  j.async = true;
  j.src = 'https://www.googletagmanager.com/gtm.js?id=' + i + dl;
  if (f && f.parentNode) {
    f.parentNode.insertBefore(j, f);
  } else if (d.head) {
    d.head.appendChild(j);
  }
})(window, document, 'script', 'dataLayer', 'GTM-P4ZXJNPJ');

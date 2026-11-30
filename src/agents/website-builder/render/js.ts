/**
 * Script des sites générés : NOTRE code, fixe, sans donnée de prospect. Il ne fait que trois choses : ouvrir le menu mobile,
 * révéler les blocs au défilement, et expliquer que le formulaire est démonstratif (aucune requête réseau n'est jamais émise).
 */
export const SITE_JS = `(function () {
  var root = document.documentElement;
  root.classList.add('js');
  var toggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('menu');
  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.classList.contains('open')) { nav.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); }
    });
  }
  var items = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach(function (el) { io.observe(el); });
  } else {
    items.forEach(function (el) { el.classList.add('in'); });
  }
  var form = document.querySelector('form[data-demo]');
  if (form) {
    var status = document.getElementById('form-status');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (status) { status.hidden = false; status.textContent = "Formulaire de démonstration : aucun message n'a été envoyé. Utilisez les coordonnées ci-contre."; }
    });
  }
})();
`;
